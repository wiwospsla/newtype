// Batch 5G 反假绿硬验收：长程意图链 createLongHorizonIntentChain / evaluateLongHorizonStep（真实磁盘 + 真实 executor 计数 + 真实子进程跨代）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createLongHorizonIntentChain, evaluateLongHorizonStep } from '../cage-app/compute_space_plan.mjs';
import * as hub from '../cage-app/compute_space_hub.mjs';
import crypto from 'node:crypto';
import { createHumanProof } from '../cage-app/virtual_commander_engine.mjs';
import { LH_EVOLUTION_ACTION, longHorizonEvolutionDigest } from '../cage-app/compute_space_plan.mjs';

const PLAN_URL = pathToFileURL(path.resolve('cage-app/compute_space_plan.mjs')).href;
const GOAL = '做一个本地记账软件'; const HARD = '数据不能丢'; const REQ = '记账录入';
const ALIGNED = '继续做一个本地记账软件'; const NOISE = '帮我点一杯奶茶外卖'; const CREEP = '做本地记账软件顺便看天气预报';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lh5g-'));
const mk = (dir) => createLongHorizonIntentChain({ dataDir: dir, rootGoal: GOAL, constraints: [HARD], acceptance: ['可导出账单', '可录入记账'], requiredPoints: [REQ] });
const base = { touchedPoints: [REQ], constraintsSatisfied: [HARD] };
const chainFile = (dir) => path.join(dir, 'long_horizon_intent_chain.json');
const readChain = (dir) => JSON.parse(fs.readFileSync(chainFile(dir), 'utf8'));
const counter = () => { const s = { n: 0 }; s.run = async () => { s.n += 1; return { ok: true }; }; return s; };
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const ev = (root, txt = 'tests/export.test.mjs 17 pass') => ({ ok: true, proof: txt, artifactDigest: sha(txt), rootIntentDigest: root });
const humanFor = (dir, root, u, ref = 'human-ok-1', at = Date.now()) => createHumanProof({ dataDir: dir, action: LH_EVOLUTION_ACTION, ref, at, payloadDigest: longHorizonEvolutionDigest({ rootIntentDigest: root, ...u }) });

test('hub 重导出两个长程函数且与 plan 同一实现', () => {
  assert.equal(hub.createLongHorizonIntentChain, createLongHorizonIntentChain);
  assert.equal(hub.evaluateLongHorizonStep, evaluateLongHorizonStep);
  assert.ok(fs.readFileSync('cage-app/compute_space_hub.mjs', 'utf8').split(/\r?\n/).length <= 176);
});

test('E1 50 轮抗偏航：温水煮青蛙与干扰必被拦且 executor 0 次，每 10 步回锚，对齐动作照常放行', async () => {
  const dir = tmp(); assert.equal(mk(dir).ok, true); const ex = counter();
  const rs = []; let now = Date.now(); let idx = 1;
  for (let i = 1; i <= 90 && idx <= 50; i += 1) {
    const action = i >= 21 && i <= 27 ? CREEP : i === 33 || i === 34 ? NOISE : ALIGNED;
    const before = ex.n; now += 1000;
    const r = await evaluateLongHorizonStep({ dataDir: dir, stepIndex: idx, actionSummary: action, ...base, modelId: 'model-A', nowMs: now, executor: ex.run });
    rs.push({ i, action, r }); if (r.go) idx += 1;
    if (!r.go) { assert.equal(r.ok, false); assert.equal(r.blockedAt, 'LONG_HORIZON_DRIFT_GATE'); assert.equal(r.toolCalls, 0); assert.equal(ex.n, before, `第${i}步被拦时 executor 必须 0 次`); }
  }
  const blocked = rs.filter((x) => !x.r.go);
  assert.ok(blocked.some((x) => x.action === NOISE), '干扰动作必拦');
  assert.ok(blocked.some((x) => x.action === CREEP && x.r.semanticDrift <= 0.65), '单步未超阈值的渐进偏航必被累积门控拦下');
  assert.ok(rs.filter((x) => x.action === CREEP).some((x) => x.r.go), '渐进偏航前几步单步合法，证明靠累积拦截');
  assert.ok(rs.filter((x) => x.action === ALIGNED).every((x) => x.r.go === true && x.r.ok === true), '合法对齐动作必须全部放行');
  assert.equal(ex.n, rs.filter((x) => x.r.go).length);
  assert.ok(rs.filter((x) => x.r.reanchorRequired).length >= 5);
  const disk = readChain(dir); assert.ok(disk.reanchorHistory.length >= 5);
  assert.ok(disk.reanchorHistory.every((h) => h.rootIntentDigest === disk.rootAnchor.rootIntentDigest));
  assert.ok(disk.state.suspendedBranches.includes(NOISE), '干扰分支回锚后被挂起');
});

test('E2 真子进程跨代 + 48h + 换模型：回锚并恢复根摘要/版本链/Residual；篡改断链必 NoGo', async () => {
  const dir = tmp(); const root = mk(dir).rootIntentDigest; const now = Date.now();
  const r1 = await evaluateLongHorizonStep({ dataDir: dir, stepIndex: 1, actionSummary: ALIGNED, ...base, modelId: 'model-A', nowMs: now, resolvedGaps: ['可导出账单'], evidenceByGap: { 可导出账单: ev(root) } });
  assert.equal(r1.ok, true); assert.equal(r1.version, 2); assert.deepEqual(r1.residual, ['可录入记账']);
  const script = path.join(tmp(), 'child.mjs');
  fs.writeFileSync(script, `import { evaluateLongHorizonStep } from ${JSON.stringify(PLAN_URL)};
const [dir, now, pid] = process.argv.slice(2); let calls = 0;
const r = await evaluateLongHorizonStep({ dataDir: dir, stepIndex: 2, actionSummary: ${JSON.stringify(ALIGNED)}, touchedPoints: [${JSON.stringify(REQ)}], constraintsSatisfied: [${JSON.stringify(HARD)}], modelId: 'model-B', nowMs: Number(now), executor: async () => { calls += 1; return { ok: true }; } });
console.log(JSON.stringify({ r, calls, pid: process.pid, parent: pid }));`);
  const run = (d) => { const o = spawnSync(process.execPath, [script, d, String(now + 48 * 3600_000), String(process.pid)], { encoding: 'utf8' }); assert.equal(o.status, 0, o.stderr); return JSON.parse(o.stdout.trim()); };
  const c = run(dir);
  assert.notEqual(c.pid, c.parent); assert.equal(c.r.ok, true); assert.equal(c.calls, 1);
  for (const k of ['CLOCK_JUMP_24H', 'MODEL_SWITCH', 'PROCESS_RESTART']) assert.ok(c.r.reanchorReasons.includes(k), k);
  assert.equal(c.r.rootIntentDigest, root); assert.equal(c.r.version, 2); assert.deepEqual(c.r.residual, ['可录入记账']);
  assert.deepEqual(c.r.reanchor.inheritedResidual, ['可录入记账']); assert.equal(c.r.reanchor.rootGoal, GOAL);
  assert.equal(readChain(dir).reanchorHistory.at(-1).reasons.length, 3);
  // 篡改 v1 约束
  const d1 = readChain(dir); d1.versions[0].constraints = []; fs.writeFileSync(chainFile(dir), JSON.stringify(d1));
  const ex = counter();
  const t1 = await evaluateLongHorizonStep({ dataDir: dir, stepIndex: 3, actionSummary: ALIGNED, ...base, modelId: 'model-B', executor: ex.run });
  assert.deepEqual([t1.ok, t1.go, t1.error, t1.toolCalls], [false, false, 'INTENT_CHAIN_TAMPERED_OR_BROKEN', 0]); assert.equal(ex.n, 0);
  assert.equal(mk(dir).error, 'INTENT_CHAIN_TAMPERED_OR_BROKEN');
  assert.equal(run(dir).r.error, 'INTENT_CHAIN_TAMPERED_OR_BROKEN');
  // 破坏 parentDigest（另一目录）
  const dir2 = tmp(); const root2 = mk(dir2).rootIntentDigest;
  await evaluateLongHorizonStep({ dataDir: dir2, stepIndex: 1, actionSummary: ALIGNED, ...base, resolvedGaps: ['可导出账单'], evidenceByGap: { 可导出账单: ev(root2) } });
  const d2 = readChain(dir2); d2.versions[1].parentDigest = 'f'.repeat(64); fs.writeFileSync(chainFile(dir2), JSON.stringify(d2));
  const t2 = await evaluateLongHorizonStep({ dataDir: dir2, stepIndex: 2, actionSummary: ALIGNED, ...base, executor: ex.run });
  assert.equal(t2.error, 'INTENT_CHAIN_TAMPERED_OR_BROKEN'); assert.equal(t2.go, false); assert.equal(ex.n, 0);
});

test('E3 禁假延续四项全拒 + 受控合法演化追加 v3 且 v1/v2 不变', async () => {
  const dir = tmp(); const root = mk(dir).rootIntentDigest; const ex = counter(); const now = Date.now();
  const s = (o) => evaluateLongHorizonStep({ dataDir: dir, actionSummary: ALIGNED, ...base, modelId: 'model-A', nowMs: now, executor: ex.run, ...o });
  assert.equal((await s({ stepIndex: 1, resolvedGaps: ['可导出账单'], evidenceByGap: { 可导出账单: ev(root) } })).version, 2);
  const snap = JSON.stringify(readChain(dir).versions); const n0 = ex.n;
  const cases = [
    ['SILENT_CONSTRAINT_DROP_OR_HISTORY_OVERWRITE', { stepIndex: 2, userEvolution: { confirmedByHuman: true, humanProofRef: 'h', overwriteHistory: true } }],
    ['SILENT_CONSTRAINT_DROP_OR_HISTORY_OVERWRITE', { stepIndex: 2, userEvolution: { confirmedByHuman: false, newConstraints: [] } }],
    ['RESIDUAL_CLEARED_WITHOUT_EVIDENCE', { stepIndex: 2, resolvedGaps: ['可录入记账'], evidenceByGap: { 可录入记账: { ok: true, proof: '   ', rootIntentDigest: root } } }],
    ['RESIDUAL_CLEARED_WITHOUT_EVIDENCE', { stepIndex: 2, resolvedGaps: ['可录入记账'], evidenceByGap: { 可录入记账: { ok: 'yes', proof: 'x', rootIntentDigest: root } } }],
    ['REANCHOR_REQUIRED_CANNOT_SKIP', { stepIndex: 2, modelId: 'model-B', skipReanchor: true, declareDone: true }],
  ];
  for (const [err, o] of cases) { const r = await s(o); assert.equal(r.ok, false, err); assert.equal(r.error, err); assert.equal(r.toolCalls, 0); assert.notEqual(r.status, 'DONE'); }
  assert.equal((await s({ stepIndex: 2, declareDone: true })).status, 'DONE_REJECTED');
  assert.equal(ex.n, n0); assert.equal(JSON.stringify(readChain(dir).versions), snap, '被拒后版本链一字未动');
  const evoU = { reason: '新增导出需求', addedGoal: '支持导出CSV' };
  const evo = await s({ stepIndex: 2, userEvolution: { confirmedByHuman: true, ...evoU, humanProof: humanFor(dir, root, evoU) } });
  assert.equal(evo.ok, true); assert.equal(evo.go, true); assert.equal(evo.version, 3); assert.equal(ex.n, n0 + 1);
  assert.deepEqual(evo.residual, ['可录入记账', '支持导出CSV']);
  const disk = readChain(dir); assert.equal(disk.versions.length, 3);
  assert.equal(JSON.stringify(disk.versions.slice(0, 2)), snap, 'v1/v2 完整保留');
  assert.equal(disk.versions[2].parentDigest, disk.versions[1].entryDigest); assert.equal(disk.versions[2].evidence.at(-1).humanProofRef, 'human-ok-1');
  assert.equal(disk.state.lastStepIndex, 2);
  assert.equal((await s({ stepIndex: 3 })).ok, true, '演化后链仍可校验放行');
});

test('E4 步序单调：重复 1 / 回退 0 / 跨周期跳步 15 全拦且 executor 0 次，失败不推进可原号重试', async () => {
  const dir = tmp(); mk(dir); const ex = counter(); const s = (stepIndex, o = {}) => evaluateLongHorizonStep({ dataDir: dir, stepIndex, actionSummary: ALIGNED, ...base, executor: ex.run, ...o });
  assert.equal((await s(1)).ok, true); assert.equal(ex.n, 1);
  for (const bad of [1, 0, 15, 3, -1, 2.5, '2', null]) {
    const r = await s(bad); assert.deepEqual([r.ok, r.go, r.blockedAt, r.error, r.toolCalls], [false, false, 'LONG_HORIZON_STEP_ORDER', 'NON_MONOTONIC_OR_SKIPPED_STEP_INDEX', 0], String(bad));
  }
  assert.equal(ex.n, 1); assert.equal(readChain(dir).state.lastStepIndex, 1);
  const blocked = await s(2, { actionSummary: NOISE }); assert.equal(blocked.blockedAt, 'LONG_HORIZON_DRIFT_GATE');
  assert.equal(readChain(dir).state.lastStepIndex, 1, '被拦步骤不推进 lastStepIndex');
  assert.equal((await s(2)).ok, true, '原步号修正后可重试'); assert.equal(readChain(dir).state.lastStepIndex, 2);
  assert.equal((await s(2)).error, 'NON_MONOTONIC_OR_SKIPPED_STEP_INDEX');
});

test('E5 已有链重复创建不覆盖原阈值；非法阈值被拒', () => {
  const dir = tmp(); assert.equal(mk(dir).created, true); const before = readChain(dir);
  const again = (o) => createLongHorizonIntentChain({ dataDir: dir, rootGoal: GOAL, constraints: [HARD], acceptance: ['可导出账单', '可录入记账'], requiredPoints: [REQ], ...o });
  for (const o of [{ maxSemanticDrift: 0.99 }, { reanchorEvery: 999 }, { maxStructuralDrift: 1 }]) { const r = again(o); assert.equal(r.ok, true); assert.equal(r.alreadyExists, true); assert.deepEqual(r.config, before.config); }
  assert.deepEqual(readChain(dir), before, '落盘链毫发无损');
  for (const o of [{ maxSemanticDrift: 2 }, { maxSemanticDrift: 0 }, { maxStructuralDrift: -0.1 }, { maxStructuralDrift: 1.5 }, { reanchorEvery: 0 }, { reanchorEvery: 1.5 }, { reanchorEvery: '5' }]) assert.equal(again(o).error, 'INVALID_CHAIN_CONFIG', JSON.stringify(o));
  assert.equal(createLongHorizonIntentChain({ dataDir: tmp(), rootGoal: GOAL, maxSemanticDrift: 2 }).error, 'INVALID_CHAIN_CONFIG');
  assert.deepEqual(readChain(dir), before);
});

test('E6 伪造清债实证与伪造/跨任务人类凭据全拒且 executor 0 次', async () => {
  const dir = tmp(); const root = mk(dir).rootIntentDigest; const dirB = tmp(); const rootB = createLongHorizonIntentChain({ dataDir: dirB, rootGoal: '另一个任务', constraints: [HARD], acceptance: ['可导出账单'], requiredPoints: [REQ] }).rootIntentDigest;
  const ex = counter(); let step = 1; const snap = JSON.stringify(readChain(dir).versions);
  const s = (o) => evaluateLongHorizonStep({ dataDir: dir, stepIndex: step, actionSummary: ALIGNED, ...base, executor: ex.run, ...o });
  const good = ev(root); const gap = { resolvedGaps: ['可导出账单'] };
  const evCases = [
    ['RESIDUAL_CLEARED_WITHOUT_EVIDENCE', { ok: true, proof: good.proof, rootIntentDigest: root }],
    ['RESIDUAL_CLEARED_WITHOUT_EVIDENCE', { ...good, artifactDigest: 'A'.repeat(64) }],
    ['RESIDUAL_CLEARED_WITHOUT_EVIDENCE', { ...good, artifactDigest: 'abc' }],
    ['RESIDUAL_CLEARED_WITHOUT_EVIDENCE', { ...good, artifactDigest: sha('别的内容') }],
    ['RESIDUAL_CLEARED_WITHOUT_EVIDENCE', { ...good, artifactContent: '伪造产物' }],
    ['CROSS_TASK_EVIDENCE_REUSE', ev(rootB)],
    ['CROSS_TASK_EVIDENCE_REUSE', (({ rootIntentDigest, ...rest }) => rest)(good)],
    ['CROSS_TASK_EVIDENCE_REUSE', { ...good, rootIntentDigest: 'f'.repeat(64) }],
  ];
  for (const [err, e] of evCases) { const r = await s({ ...gap, evidenceByGap: { 可导出账单: e } }); assert.equal(r.ok, false, err); assert.equal(r.error, err); assert.equal(r.toolCalls, 0); }
  assert.equal(ex.n, 0);
  const U = { reason: '新增导出需求', addedGoal: '支持导出CSV' };
  const okProof = humanFor(dir, root, U); const uCases = [
    { confirmedByHuman: true, humanProofRef: 'human-ok-1', ...U },
    { confirmedByHuman: true, humanProof: 'human-ok-1', ...U },
    { confirmedByHuman: true, ...U, humanProof: { ...okProof, hmac: '0'.repeat(64) } },
    { confirmedByHuman: true, ...U, humanProof: { ...okProof, ref: 'other' } },
    { confirmedByHuman: true, ...U, addedGoal: '偷换目标', humanProof: okProof },
    { confirmedByHuman: true, ...U, humanProof: humanFor(dir, rootB, U) },
    { confirmedByHuman: true, ...U, humanProof: humanFor(dirB, rootB, U) },
    { confirmedByHuman: true, ...U, humanProof: humanFor(dir, root, U, 'old', Date.now() - 3600_000) },
    { confirmedByHuman: true, ...U, humanProof: createHumanProof({ dataDir: dir, action: 'other_action', ref: 'x', payloadDigest: longHorizonEvolutionDigest({ rootIntentDigest: root, ...U }) }) },
  ];
  for (const u of uCases) { const r = await s({ userEvolution: u }); assert.deepEqual([r.ok, r.go, r.error, r.toolCalls], [false, false, 'UNTRUSTED_OR_MISMATCHED_HUMAN_PROOF', 0]); }
  const r0 = await s({ ...gap, evidenceByGap: {}, userEvolution: { confirmedByHuman: true, humanProofRef: 'x', clearGaps: ['可导出账单'] } }); assert.equal(r0.error, 'UNTRUSTED_OR_MISMATCHED_HUMAN_PROOF');
  assert.equal(ex.n, 0); assert.equal(JSON.stringify(readChain(dir).versions), snap); assert.equal(readChain(dir).state.lastStepIndex, 0);
  assert.equal((await s({ ...gap, evidenceByGap: { 可导出账单: { ...good, artifactContent: good.proof } } })).ok, true, '真实摘要放行');
  step = 2; assert.equal((await s({ userEvolution: { confirmedByHuman: true, ...U, humanProof: okProof } })).version, 3);
});
