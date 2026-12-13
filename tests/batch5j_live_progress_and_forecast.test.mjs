// Batch 5J：立体进度条 × 后果预测 × 四段论 × GO 令牌（J-01 ~ J-04 反假绿验收）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCageApp } from '../cage-app/proxy.mjs';
import { evaluateLiveProgressSegment, executeWithLiveGoToken } from '../cage-app/compute_space_hub.mjs';
import { createFactSpaceApi } from '../cage-app/smart_context_engine.mjs';
import { createLongHorizonIntentChain, evaluateLongHorizonStep } from '../cage-app/compute_space_plan.mjs';

const tmpDir = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const obligations = Array.from({ length: 10 }, (_, i) => ({ id: `ob${i}`, weight: 1 }));
const goodEv = (n) => Object.fromEntries(obligations.slice(0, n).map((o) => [o.id, { ok: true, proof: `proof-${o.id}` }]));

test('J-01 事实进度不可伪造，撤销实证必倒退', () => {
  const logs = Array.from({ length: 100 }, () => 'ok');
  const r = evaluateLiveProgressSegment({ segmentId: 's1', rootIntentId: 'r', obligations, evidenceById: { ...goodEv(6), ob6: { ok: true, proof: '  ' }, ob7: { ok: true }, ob8: 'ok' }, logs });
  assert.equal(r.liveProgress.verifiedCount, 6); assert.equal(r.liveProgress.ratio, 0.6); assert.equal(r.liveProgress.residual.length, 4);
  const ev = goodEv(6); ev.ob5 = { ...ev.ob5, revoked: true };
  const b = evaluateLiveProgressSegment({ segmentId: 's1', rootIntentId: 'r', obligations, evidenceById: ev, logs });
  assert.equal(b.liveProgress.ratio, 0.5); assert.equal(b.liveProgress.residual.length, 5); assert.equal(b.liveProgress.label, '5/10');
});

test('J-02 二阶灾难提前拦截，破坏性 executor 调用 0 次', async () => {
  const cand = { id: 'drop-v1', summary: '移除旧协议 v1 适配层', destructive: true, removesLegacy: true };
  const run = async (alternatives) => {
    const r = evaluateLiveProgressSegment({ segmentId: 's2', rootIntentId: 'r', obligations, evidenceById: goodEv(10), candidateAction: { ...cand, alternatives }, downstreamConsumers: ['billing.mjs', 'report.mjs'] });
    let calls = 0; const x = await executeWithLiveGoToken({ goToken: r.commanderDecision.goToken, currentEvidenceById: goodEv(10), obligations, executor: () => { calls += 1; } });
    return { r, x, calls };
  };
  const a = await run([{ id: 'dual_format_transition' }]);
  assert.ok(a.r.forecast.secondOrder.length === 2 && a.r.forecast.secondOrder.every((s) => s.severity === 'HIGH'));
  assert.equal(a.r.commanderDecision.action, 'REPLAN'); assert.equal(a.calls, 0); assert.equal(a.x.ok, false); assert.equal(a.r.commanderDecision.goToken, null);
  const b = await run([]); assert.equal(b.r.commanderDecision.action, 'BLOCKED'); assert.equal(b.calls, 0);
  assert.ok(a.r.consumedCoreOutputs.includes('mental_simulator.simulatePathsCounterfactual') && a.r.consumedCoreOutputs.includes('five_d_compass.locateOnFiveD'));
});

test('J-03 上游真实改动使旧 GO 失效，无关段仍有效', async () => {
  const d = tmpDir('b5j-env-');
  try {
    fs.mkdirSync(path.join(d, 'cage-app'));
    fs.writeFileSync(path.join(d, 'cage-app', 'upstream.mjs'), 'export const u = 1;\n');
    fs.writeFileSync(path.join(d, 'cage-app', 'target.mjs'), "import { u } from './upstream.mjs';\nexport const t = u + 1;\n");
    fs.writeFileSync(path.join(d, 'cage-app', 'unrelated.mjs'), 'export const z = 0;\n');
    const space = createFactSpaceApi({ rootDir: d }).openFactSpace({ rootDir: d });
    const mk = (node) => evaluateLiveProgressSegment({ segmentId: `seg-${node}`, rootIntentId: 'r', obligations, evidenceById: goodEv(10), factSpace: space, targetNodeId: node, candidateAction: { summary: '小改动' } });
    const t = mk('cage-app/target.mjs'); const u = mk('cage-app/unrelated.mjs');
    assert.equal(t.commanderDecision.action, 'GO'); assert.equal(u.commanderDecision.action, 'GO'); assert.ok(t.surroundingDynamics.upstream.includes('repo:cage-app/upstream.mjs'));
    fs.writeFileSync(path.join(d, 'cage-app', 'upstream.mjs'), 'export const u = 999;\n');
    let tc = 0; let uc = 0;
    const rt = await executeWithLiveGoToken({ goToken: t.commanderDecision.goToken, factSpace: space, currentEvidenceById: goodEv(10), obligations, executor: () => { tc += 1; } });
    const ru = await executeWithLiveGoToken({ goToken: u.commanderDecision.goToken, factSpace: space, currentEvidenceById: goodEv(10), obligations, executor: () => { uc += 1; return 'done'; } });
    assert.equal(rt.ok, false); assert.equal(rt.error, 'STALE_GO_TOKEN_ENV_CHANGED'); assert.equal(rt.toolCalls, 0); assert.equal(tc, 0);
    assert.equal(ru.ok, true); assert.equal(uc, 1);
    const forged = { payload: { ...u.commanderDecision.goToken.payload, segmentId: 'x' }, sig: u.commanderDecision.goToken.sig };
    assert.equal((await executeWithLiveGoToken({ goToken: forged, factSpace: space, currentEvidenceById: goodEv(10), obligations, executor: () => { uc += 1; } })).error, 'INVALID_GO_TOKEN'); assert.equal(uc, 1);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('J-04 四段论不虚构 + 真 HTTP /api/intent/progress', async () => {
  const r = evaluateLiveProgressSegment({ segmentId: 's4', rootIntentId: 'r', obligations, evidenceById: goodEv(6), claimedDoneIds: ['ob0', 'ob1'] });
  assert.deepEqual(r.fourSlotAudit.explicitlyNotDone, r.liveProgress.residual); assert.equal(r.fourSlotAudit.auditIntegrityOk, true); assert.equal(r.commanderDecision.action, 'GO');
  const bad = evaluateLiveProgressSegment({ segmentId: 's4', rootIntentId: 'r', obligations, evidenceById: goodEv(6), claimedDoneIds: ['ob0', 'ob9'] });
  assert.equal(bad.fourSlotAudit.closureRejected, true); assert.equal(bad.fourSlotAudit.auditIntegrityOk, false); assert.equal(bad.commanderDecision.action, 'BLOCKED');
  const d = tmpDir('b5j-http-'); const app = createCageApp({ upstream: 'http://127.0.0.1:1/v1', dataDir: d, port: 0 });
  try {
    const { port } = await app.start();
    const call = async (body) => { const x = await fetch(`http://127.0.0.1:${port}/api/intent/progress`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: x.status, json: await x.json() }; };
    const ok = await call({ segmentId: 's4', obligations, evidenceById: goodEv(6), logs: ['ok', 'ok'] });
    assert.equal(ok.status, 200); assert.equal(ok.json.liveProgress.verifiedCount, 6); assert.deepEqual(ok.json.fourSlotAudit.explicitlyNotDone, ok.json.liveProgress.residual); assert.equal(ok.json.commanderDecision.action, 'GO');
    assert.equal((await call({ obligations })).status, 400); assert.equal((await call({ segmentId: 's' })).status, 400); assert.equal((await call({ segmentId: 's', obligations: [], rootDir: '../..' })).status, 400);
  } finally { await app.stop(); fs.rmSync(d, { recursive: true, force: true }); }
});

test('J-05 envChanged 时无 observedRev 的旧实证必判过期', () => {
  const d = tmpDir('b5j-stale-');
  try {
    fs.mkdirSync(path.join(d, 'cage-app'));
    fs.writeFileSync(path.join(d, 'cage-app', 'upstream.mjs'), 'export const u = 1;\n');
    fs.writeFileSync(path.join(d, 'cage-app', 'target.mjs'), "import { u } from './upstream.mjs';\nexport const t = u + 1;\n");
    const api = createFactSpaceApi({ rootDir: d }); const space = api.openFactSpace({ rootDir: d });
    fs.writeFileSync(path.join(d, 'cage-app', 'upstream.mjs'), 'export const u = 999;\n'); api.refreshFactSpace(space);
    const ev = { ob0: { ok: true, proof: 'old-no-rev' }, ob1: { ok: true, proof: 'fresh', observedRev: 2 }, ob2: { ok: true, proof: 'old', observedRev: 1 }, ob3: { ok: true, proof: 'bad', observedRev: 'x' } };
    const r = evaluateLiveProgressSegment({ segmentId: 's5', rootIntentId: 'r', obligations: obligations.slice(0, 4), evidenceById: ev, factSpace: space, targetNodeId: 'cage-app/target.mjs' });
    assert.equal(r.surroundingDynamics.envRevision, 2);
    assert.deepEqual(r.liveProgress.verifiedIds, ['ob1']); assert.ok(!r.liveProgress.verifiedIds.includes('ob0'));
    assert.deepEqual(r.liveProgress.residual, ['ob0', 'ob2', 'ob3']);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('J-06 evaluateLongHorizonStep 主链先过统御官，高危二阶破坏 executor 0 次', async () => {
  const d = tmpDir('b5j-lh-');
  try {
    createLongHorizonIntentChain({ dataDir: d, rootGoal: '本地记账应用', constraints: ['数据不上传'], acceptance: ['可导出账单'], requiredPoints: ['export'] });
    let n = 0; const base = { dataDir: d, actionSummary: '本地记账应用导出账单', touchedPoints: ['export'], constraintsSatisfied: ['数据不上传'], executor: async () => { n += 1; return { ok: true }; } };
    const seg = { segmentId: 's6', obligations, evidenceById: goodEv(10), candidateAction: { summary: '移除旧协议', removesLegacy: true, destructive: true }, downstreamConsumers: ['legacy_reader'] };
    const out = await evaluateLongHorizonStep({ ...base, stepIndex: 1, liveSegment: seg });
    assert.equal(out.go, false); assert.equal(out.ok, false); assert.equal(out.blockedAt, 'LIVE_COMMANDER_DECISION'); assert.ok(['REPLAN', 'BLOCKED'].includes(out.commanderDecision.action)); assert.equal(out.toolCalls, 0); assert.equal(n, 0);
    const ok = await evaluateLongHorizonStep({ ...base, stepIndex: 1, liveSegment: { ...seg, candidateAction: { summary: '小改动' }, downstreamConsumers: [] } });
    assert.equal(ok.go, true); assert.equal(ok.commanderDecision.action, 'GO'); assert.equal(n, 1);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
