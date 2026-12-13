// Batch 5I：3 条意图 HTTP 生产接口 + mental_simulator / five_d_compass 真实接线的反假绿验收（I-01 ~ I-04）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCageApp } from '../cage-app/proxy.mjs';
import { compileNaturalIntent, runNeuralIntentGovernance, createLongHorizonIntentChain, evaluateLongHorizonStep } from '../cage-app/compute_space_plan.mjs';
import { run91CoresRuntimeAudit } from '../tools/audit_91cores_runtime_hits.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGINAL_16 = ['belief_digest', 'blueprint_reconciler', 'closure_ledger', 'commonsense_frame', 'effect_bus', 'goodview_ops_algebra', 'logical_mind_kernel', 'microkernel_board',
  'safe_io', 'spec_alignment_loop', 'truth_grounding_gate', 'verified_seal', 'verify_gate', 'view_boundary', 'vsm_channels', 'world_model_bt'];
const tmpDir = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test('I-01 三条意图接口经真实本地端口返回 200 业务字段，非法入参 400', async () => {
  const d = tmpDir('b5i-http-');
  const app = createCageApp({ upstream: 'http://127.0.0.1:1/v1', dataDir: d, port: 0 });
  try {
    const { port } = await app.start();
    const call = async (p, body) => { const r = await fetch(`http://127.0.0.1:${port}/api/intent/${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
    const c = await call('compile', { sentence: '我想做一个本地记账应用，数据不能上传，要能导出账单' });
    assert.equal(c.status, 200); assert.ok(c.json.rootIntent?.id && Array.isArray(c.json.slots) && c.json.slots.length === 11); assert.ok(c.json.compass?.quadrant);
    assert.equal((await call('compile', { sentence: '' })).status, 400); assert.equal((await call('compile', { sentence: 42 })).status, 400);
    const graph = { edges: [['addEntry', 'src/ledger.mjs'], ['src/ledger.mjs', c.json.rootIntent.id]] };
    const a = await call('anchor', { localTarget: 'addEntry', rootIntent: c.json.rootIntent, graph });
    assert.equal(a.status, 200); assert.notEqual(a.json.status, 'UNANCHORED'); assert.ok(a.json.paths.length > 0);
    const orphan = await call('anchor', { localTarget: 'orphan.mjs', rootIntent: c.json.rootIntent, graph }); assert.equal(orphan.status, 200); assert.equal(orphan.json.status, 'UNANCHORED');
    assert.equal((await call('anchor', { rootIntent: c.json.rootIntent })).status, 400);
    assert.equal((await call('anchor', { localTarget: 'x', rootDir: '../..' })).status, 400, 'rootDir 逃出仓库应 400');
    const cr = await call('long-horizon', { op: 'create', rootGoal: '本地记账应用', constraints: ['数据不上传'], acceptance: ['可导出账单'], requiredPoints: ['export'] });
    assert.equal(cr.status, 200); assert.equal(cr.json.created, true); assert.match(cr.json.rootIntentDigest, /^[0-9a-f]{64}$/);
    const ok = await call('long-horizon', { op: 'step', stepIndex: 1, actionSummary: '本地记账应用导出账单', touchedPoints: ['export'], constraintsSatisfied: ['数据不上传'] });
    assert.equal(ok.status, 200); assert.equal(ok.json.go, true);
    const pruned = await call('long-horizon', { op: 'step', stepIndex: 2, actionSummary: '本地记账应用导出账单', touchedPoints: ['export'], constraintsSatisfied: ['数据不上传'], tabooPatterns: ['导出账单'] });
    assert.equal(pruned.status, 200); assert.equal(pruned.json.go, false); assert.equal(pruned.json.blockedAt, 'LONG_HORIZON_COUNTERFACTUAL_PRUNE');
    for (const body of [{ op: 'bogus' }, { op: 'create' }, { op: 'step' }, {}, { op: 'create', rootGoal: 'x', dataDir: '../../escape' }]) assert.equal((await call('long-horizon', body)).status, 400, JSON.stringify(body));
  } finally { await app.stop(); fs.rmSync(d, { recursive: true, force: true }); }
});

test('I-02 覆盖真增长：>=18 个 ACTIVE_CALLED，原 16 核零回退，mental_simulator / five_d_compass 真晋升', async () => {
  const r = await run91CoresRuntimeAudit({ rootDir: ROOT });
  assert.equal(r.exitCode, 0); assert.ok(r.scenarios.every((s) => s.ok), JSON.stringify(r.scenarios.filter((s) => !s.ok)));
  assert.ok(r.scenarios.length >= 11); assert.ok(r.activeCalledCount >= 18, `ACTIVE_CALLED=${r.activeCalledCount}`);
  const by = (n) => r.perCore.find((x) => x.file === `core/${n}.mjs`);
  for (const n of ORIGINAL_16) assert.equal(by(n).status, 'ACTIVE_CALLED', `${n} 回退`);
  for (const [n, fn] of [['mental_simulator', 'simulatePathsCounterfactual'], ['five_d_compass', 'locateOnFiveD']]) {
    assert.equal(by(n).status, 'ACTIVE_CALLED', n); assert.ok(by(n).exportCallCount > 0); assert.ok(by(n).calledFunctions.some((f) => f.name === fn && f.callCount > 0), `${n}.${fn}`);
  }
});

test('I-03 决策真改变：同一动作有无 taboo / 罗盘死路，下游决策与 executor 调用次数不同', async () => {
  const act = { id: 'act1', intention: '修复登录', goalContribution: '解除阻塞', permission: { allowed: true, grantId: 'g1' }, consistency: '不违背既有约束', verification: 'node --test', traceability: 'quote#1' };
  const FULL = { X: ['object', 'role', 'scene'], Y: ['motive', 'goal', 'task', 'evidence'], Z: ['premise', 'boundary', 'exception', 'acceptance'] };
  const run = (extra) => { let calls = 0; const out = runNeuralIntentGovernance({ goal: '修复登录', utterance: '把登录修好', intentPoints: FULL, candidateAction: act, expectedEntities: ['act1'], executor: () => { calls += 1; return { actualEntities: ['act1'] }; }, verifier: () => ({ ok: true, evidence: 'node --test exit 0' }), ...extra }); return { out, calls }; };
  const pass = run({}); const hit = run({ taboos: ['修复登录'] }); const irr = run({ candidateAction: { ...act, intention: 'git reset --hard 修复登录' } });
  assert.equal(pass.out.status, 'DONE'); assert.equal(pass.calls, 1);
  assert.equal(hit.out.blockedAt, 'L3_MENTAL_SIMULATOR'); assert.equal(hit.out.gate, 'NoGo'); assert.equal(hit.calls, 0); assert.ok(hit.out.pruned.length > 0);
  assert.equal(irr.out.blockedAt, 'L3_MENTAL_SIMULATOR'); assert.equal(irr.calls, 0);

  const d = tmpDir('b5i-lh-'); try {
    createLongHorizonIntentChain({ dataDir: d, rootGoal: '本地记账应用', constraints: ['数据不上传'], acceptance: ['可导出账单'], requiredPoints: ['export'] });
    let n = 0; const base = { dataDir: d, actionSummary: '本地记账应用导出账单', touchedPoints: ['export'], constraintsSatisfied: ['数据不上传'], executor: async () => { n += 1; return { ok: true }; } };
    const blocked = await evaluateLongHorizonStep({ ...base, stepIndex: 1, tabooPatterns: ['导出账单'] });
    assert.equal(blocked.go, false); assert.equal(blocked.blockedAt, 'LONG_HORIZON_COUNTERFACTUAL_PRUNE'); assert.equal(n, 0);
    const passed = await evaluateLongHorizonStep({ ...base, stepIndex: 1 });
    assert.equal(passed.go, true); assert.equal(passed.status, 'CONTINUE'); assert.equal(n, 1);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }

  const s = '我想做一个本地记账应用，数据不能上传，要能导出账单';
  const plain = compileNaturalIntent(s); const dead = compileNaturalIntent(s, { negativeHints: ['导出账单'] });
  assert.notEqual(plain.status, 'BLOCKED'); assert.equal(plain.compass.quadrant === 'DEAD_END', false);
  assert.equal(dead.status, 'BLOCKED'); assert.equal(dead.compass.quadrant, 'DEAD_END'); assert.ok(dead.compass.warnings.length > 0);
  assert.ok(plain.compass.probe && plain.questions.length > 0, '罗盘 VoI 探针应对应首问');
});

test('I-04 静态红线：core 恒为 91、审计零 ../core/ 导入、改动文件零 split 换行', () => {
  assert.equal(fs.readdirSync(path.join(ROOT, 'core')).filter((n) => n.endsWith('.mjs')).length, 91);
  const rd = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  assert.equal(/(?:from\s+|import\s*\(\s*)['"][^'"]*\.\.\/core\//.test(rd('tools/audit_91cores_runtime_hits.mjs')), false);
  const bad = new RegExp(String.raw`\.split\(\s*['"\x60]\\n['"\x60]`);
  for (const p of ['cage-app/exoskeleton_routes.mjs', 'cage-app/compute_space_plan.mjs', 'tools/audit_91cores_runtime_hits.mjs', 'tests/batch5i_intent_runtime.test.mjs']) assert.equal(bad.test(rd(p)), false, p);
});
