// Batch 5D 反假绿硬验收：真实入口 + 真实 executor 副作用计数 + 真实磁盘账本 + 真实子进程重启恢复
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { runNeuralIntentGovernance, routeNeuralAnomaly } from '../cage-app/compute_space_hub.mjs';
import { diagnoseMessAndContinue } from '../cage-app/mess_to_clarity_engine.mjs';

const FULL = { X: ['object', 'role', 'scene'], Y: ['motive', 'goal', 'task', 'evidence'], Z: ['premise', 'boundary', 'exception', 'acceptance'] };
const ACTION = { id: 'act1', intention: '修复登录', goalContribution: '解除阻塞', permission: { allowed: true, grantId: 'grant-repo-write' }, consistency: '不违背既有约束', verification: 'node --test', traceability: 'quote#1' };
const mk = (over = {}) => { const calls = { n: 0 }; const executor = () => { calls.n++; return { actualEntities: ['act1'] }; };
  return { calls, args: { goal: '修复登录', utterance: '把登录修好', intentPoints: FULL, candidateAction: ACTION, executor, verifier: () => ({ ok: true, evidence: 'node --test exit 0' }), expectedEntities: ['act1'], ...over } }; };

test('D1 六要素逐项删除必 NoGo 且 executor=0；齐全 Go 且 executor=1', () => {
  for (const [k, f] of [['I', 'intention'], ['G', 'goalContribution'], ['P', 'permission'], ['C', 'consistency'], ['V', 'verification'], ['T', 'traceability']]) {
    const { calls, args } = mk(); const r = runNeuralIntentGovernance({ ...args, candidateAction: { ...ACTION, [f]: k === 'P' ? '' : undefined } });
    assert.equal(r.ok, false); assert.equal(r.gate, 'NoGo'); assert.equal(r.blockedAt, 'L3_BASAL_GANGLIA'); assert.deepEqual(r.missingFactors, [k]); assert.equal(calls.n, 0);
  }
  const { calls, args } = mk(); const r = runNeuralIntentGovernance(args);
  assert.equal(r.gate, 'Go'); assert.equal(calls.n, 1); assert.equal(r.ok, true); assert.equal(r.status, 'DONE');
});

test('D1b 执行结果与预测不符或验收未过 → 不得 DONE', () => {
  const { calls, args } = mk({ executor: () => ({ actualEntities: [] }) }); const r = runNeuralIntentGovernance(args);
  assert.equal(r.ok, false); assert.notEqual(r.status, 'DONE'); assert.ok(r.Residual.includes('MISSING:act1')); assert.equal(r.anomaly.handledBy, 'L2'); assert.ok(calls.n === 0);
  const m = mk({ verifier: () => ({ ok: false }) }); const r2 = runNeuralIntentGovernance(m.args); assert.equal(r2.ok, false); assert.ok(r2.Residual.includes('UNVERIFIED_ACCEPTANCE')); assert.equal(m.calls.n, 1);
});

test('D2 H=B-P：分别删 X/Y/Z 必需点精确检出并阻断；补齐放行 DONE', () => {
  const B = ['X:object', 'X:role', 'Y:goal', 'Y:evidence', 'Z:boundary', 'Z:acceptance'];
  for (const ax of ['X', 'Y', 'Z']) {
    const pts = { ...FULL, [ax]: FULL[ax].filter((n) => !B.includes(`${ax}:${n}`)) }; const { calls, args } = mk({ intentPoints: pts, requiredBoundaryPoints: B });
    const r = runNeuralIntentGovernance(args);
    assert.equal(r.ok, false); assert.equal(r.blockedAt, 'L4_VOID_CHECK'); assert.equal(r.error, 'INTENT_SPACE_HOLES_UNFILLED');
    assert.deepEqual([...r.holes].sort(), B.filter((p) => p.startsWith(ax + ':')).sort()); assert.equal(calls.n, 0);
  }
  const { calls, args } = mk({ requiredBoundaryPoints: B }); const r = runNeuralIntentGovernance(args);
  assert.equal(r.status, 'DONE'); assert.equal(calls.n, 1); assert.deepEqual(r.holes, []);
});

test('D3 烂摊子逆向推意 + 真实子进程重启恢复 Residual + 用户明示优先 + 禁假 DONE', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'b5d-')); const explicit = { text: '修复登录超时问题', goals: ['修复登录超时问题'] };
  const messy = [{ kind: 'intent_trace', text: '重构整个渲染引擎并更换配色' }, { kind: 'code', path: 'a.mjs', content: 'function login(){ /* TODO */ }' },
    { kind: 'promise', text: '补回归测试', status: 'open' }, { kind: 'test', name: 'login.test', passed: false, passedBefore: true }];
  const r1 = diagnoseMessAndContinue({ dataDir, explicitUserIntent: explicit, artifacts: messy, previousClaims: [{ claim: '已修复，全绿' }], constraints: [{ id: 'no-todo', forbid: 'TODO' }] });
  const types = new Set(r1.deviations.map((d) => d.type));
  for (const t of ['FAKE_DONE', 'DRIFTED', 'FLATTENED', 'ABANDONED', 'REGRESSED']) assert.ok(types.has(t), t);
  assert.notEqual(r1.status, 'DONE'); assert.equal(r1.adoptedIntent.text, explicit.text); assert.ok(r1.residual.length >= 3);
  const ledger = path.join(dataDir, 'intent_continuity_ledger.json'); assert.ok(fs.existsSync(ledger));
  const url = pathToFileURL(path.resolve('cage-app/mess_to_clarity_engine.mjs')).href;
  const code = `import(${JSON.stringify(url)}).then(m=>{const r=m.diagnoseMessAndContinue({dataDir:${JSON.stringify(dataDir)},explicitUserIntent:{text:'修复登录超时问题',goals:['修复登录超时问题']},artifacts:[]});console.log(JSON.stringify({status:r.status,recovered:r.recovered,residual:r.residual}))})`;
  const p = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' }); assert.equal(p.status, 0, p.stderr);
  const c = JSON.parse(p.stdout); assert.deepEqual([...c.recovered].sort(), [...r1.residual].sort()); assert.notEqual(c.status, 'DONE');
  const fixed = [{ kind: 'verified', goal: explicit.goals[0], evidence: 'node --test exit 0', resolves: r1.residual.filter((x) => !x.startsWith('GOAL:')) }, { kind: 'code', path: 'a.mjs', content: 'function login(){ return 1; }' }];
  const r3 = diagnoseMessAndContinue({ dataDir, explicitUserIntent: explicit, artifacts: fixed });
  assert.deepEqual(r3.residual, []); assert.equal(r3.status, 'DONE');
  assert.equal(diagnoseMessAndContinue({ dataDir, explicitUserIntent: explicit, artifacts: [{ kind: 'verified', goal: explicit.goals[0], evidence: '' }] }).status, 'NEEDS_WORK'); // 空证据不算验证
});

test('D4 5 级异常逐级上行 + L5 禁越级直调 L1', () => {
  const want = { timeout: ['L1', false], prediction_error: ['L2', false], permission_changed: ['L3', false], plan_invalidated: ['L4', false], irreversible_risk: ['L5', true] };
  for (const [kind, [lvl, esc]] of Object.entries(want)) { const r = routeNeuralAnomaly({ kind }); assert.equal(r.handledBy, lvl); assert.equal(r.escalatedToHuman, esc); }
  assert.equal(routeNeuralAnomaly({ kind: 'goal_conflict' }).escalatedToHuman, true);
  const { calls, args } = mk({ callerLevel: 'L5', directL1ToolCall: true }); const r = runNeuralIntentGovernance(args);
  assert.deepEqual([r.ok, r.blockedAt, r.error, r.toolCalls], [false, 'L5_VIOLATION', 'L5_CANNOT_CALL_L1_DIRECTLY', 0]); assert.equal(calls.n, 0);
});

test('D5 executor 异常按真实语义分级：权限→L3，未知→L5 上交人类，绝不降 L1 timeout', () => {
  const thrown = (e) => runNeuralIntentGovernance(mk({ executor: () => { throw e; } }).args);
  const perm = thrown(Object.assign(new Error('EACCES: denied'), { code: 'EACCES' })); assert.equal(perm.anomaly.kind, 'permission_changed'); assert.equal(perm.anomaly.handledBy, 'L3');
  const unk = thrown(new Error('weird boom')); assert.equal(unk.anomaly.handledBy, 'L5'); assert.equal(unk.anomaly.escalatedToHuman, true); assert.notEqual(unk.anomaly.handledBy, 'L1');
  assert.equal(thrown(new Error('irreversible delete')).anomaly.handledBy, 'L5');
  assert.equal(thrown(new Error('plan_invalid')).anomaly.handledBy, 'L4');
  assert.equal(thrown(new Error('ETIMEDOUT')).anomaly.handledBy, 'L1');
  const mixed = thrown(Object.assign(new Error('timeout'), { kind: 'unknown', code: 'EACCES' })); assert.equal(mixed.anomaly.kind, 'permission_changed'); assert.equal(mixed.anomaly.handledBy, 'L3');
  const plain = thrown({ kind: 'unknown', code: 'EACCES', message: 'timeout' }); assert.equal(plain.anomaly.handledBy, 'L3'); assert.notEqual(plain.anomaly.handledBy, 'L1');
});

test('D6 调用方缩水 requiredBoundaryPoints 不能绕过标准 X/Y/Z 基线', () => {
  const { calls, args } = mk({ requiredBoundaryPoints: ['X:object'], intentPoints: { X: ['object'] } }); const r = runNeuralIntentGovernance(args);
  assert.equal(r.ok, false); assert.equal(r.blockedAt, 'L4_VOID_CHECK');
  for (const h of ['Y:goal', 'Z:acceptance']) assert.ok(r.holes.includes(h), h);
  assert.equal(calls.n, 0);
});

test('D7 permission.allowed=false 必 NoGo 且 executor=0；verifier 空壳 {ok:true} 无 evidence 拒 DONE', () => {
  for (const permission of [{ allowed: false }, { allowed: true, revoked: true }]) { const { calls, args } = mk({ candidateAction: { ...ACTION, permission } }); const r = runNeuralIntentGovernance(args); assert.equal(r.gate, 'NoGo'); assert.deepEqual(r.missingFactors, ['P']); assert.equal(calls.n, 0); }
  for (const permission of ['denied', [false], ['x'], 'repo:write']) { const { calls, args } = mk({ candidateAction: { ...ACTION, permission } }); const r = runNeuralIntentGovernance(args); assert.equal(r.gate, 'NoGo'); assert.equal(r.blockedAt, 'L3_BASAL_GANGLIA'); assert.deepEqual(r.missingFactors, ['P']); assert.equal(calls.n, 0); }
  for (const permission of [Object.assign(new Date(), { allowed: true }), Object.assign(new Map(), { allowed: true })]) { const { calls, args } = mk({ candidateAction: { ...ACTION, permission } }); const r = runNeuralIntentGovernance(args); assert.equal(r.gate, 'NoGo'); assert.equal(r.blockedAt, 'L3_BASAL_GANGLIA'); assert.deepEqual(r.missingFactors, ['P']); assert.equal(calls.n, 0); }
  { const { calls, args } = mk({ candidateAction: { ...ACTION, permission: true } }); assert.equal(runNeuralIntentGovernance(args).status, 'DONE'); assert.equal(calls.n, 1); }
  const c = mk({ candidateAction: { ...ACTION, consistency: { ok: false } } }); assert.deepEqual(runNeuralIntentGovernance(c.args).missingFactors, ['C']);
  for (const v of [{ ok: true }, { ok: true, evidence: '  ' }, { ok: true, receipt: {} }]) { const m = mk({ verifier: () => v }); const r = runNeuralIntentGovernance(m.args); assert.notEqual(r.status, 'DONE'); assert.ok(r.Residual.includes('UNVERIFIED_ACCEPTANCE')); }
  assert.equal(runNeuralIntentGovernance(mk({ verifier: () => ({ ok: true, receipt: 'r#1' }) }).args).status, 'DONE');
});

test('D8 首次失败测试（无 passedBefore/无历史声明）即使目标已 verified 也入 Residual 且不 DONE', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'b5d8-')); const g = '修复登录超时问题';
  const r = diagnoseMessAndContinue({ dataDir, explicitUserIntent: { text: g, goals: [g] }, artifacts: [{ kind: 'verified', goal: g, evidence: 'node --test exit 0' }, { kind: 'test', name: 'first.test', passed: false }] });
  assert.ok(r.residual.includes('failed_test:first.test')); assert.notEqual(r.status, 'DONE');
  const r2 = diagnoseMessAndContinue({ dataDir, explicitUserIntent: { text: g, goals: [g] }, artifacts: [{ kind: 'verified', goal: g, evidence: 'ok', resolves: ['failed_test:first.test'] }, { kind: 'test', name: 'first.test', status: 'failed', exitCode: 1 }] });
  assert.ok(r2.residual.includes('failed_test:first.test')); assert.equal(r2.status, 'NEEDS_WORK');
});
