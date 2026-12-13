// tests/batch5c_shape_extension_loop.test.mjs — Batch 5C：主体思维 → 形状 → 活行为树 → 世界反馈 → 回灌主体（C1-C4 反假绿）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as K from '../core/logical_mind_kernel.mjs';
import { createWorldModel, executeShapeExtension, compileShapeToBehaviorTree } from '../core/world_model_bt.mjs';
import { runShapeExtensionLoop } from '../cage-app/compute_space_plan.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// A(基础证据) -> B(r1) ；C(基础证据) -> D(r2)。两条互不依赖的路径，r1 排在 r2 之前
function mind() {
  const M = K.createLogicalMind();
  for (const id of ['A', 'B', 'C', 'D', 'X', 'Z']) {
    K.represent(M, { id, predicate: id, isBaseEvidence: id === 'A' || id === 'C' || id === 'X' });
  }
  K.relate(M, { id: 'r1', from: 'A', to: 'B' });
  K.relate(M, { id: 'r2', from: 'C', to: 'D' });
  K.registerAction(M, { id: 'r1', utility: 2, cost: 0 });
  K.registerAction(M, { id: 'r2', utility: 1, cost: 0 });
  K.deduce(M);
  return M;
}
function world() {
  return createWorldModel({ A: true, C: true })
    .defineRule('r1', { pre: { A: true }, effect: { B: true } })
    .defineRule('r2', { pre: { C: true }, effect: { D: true } });
}
const names = (s) => s.nodes.map((n) => n.id);

test('C1 真接线：生产路径 runShapeExtensionLoop 消费形状；shape=null 断开必失败', () => {
  const ok = runShapeExtensionLoop({ mind: mind(), worldModel: world() });
  assert.equal(ok.ok, true);
  assert.equal(ok.execution.chosenBranch, 'branch:r1');
  assert.deepEqual(ok.execution.executedActions, ['r1']);
  assert.equal(ok.execution.shapeDigest, ok.shape.shapeDigest);
  const cut = runShapeExtensionLoop({ mind: mind(), worldModel: world(), shape: null });
  assert.equal(cut.ok, false);
  assert.equal(cut.execution.error, 'INVALID_THOUGHT_SHAPE');
  for (const bad of [null, undefined, {}, { nodes: [], edges: [] }, { nodes: [], edges: [], constraints: [] }]) {
    assert.equal(executeShapeExtension(bad, { worldModel: world() }).error, 'INVALID_THOUGHT_SHAPE');
    assert.equal(compileShapeToBehaviorTree(bad).ok, false);
  }
});

test('C2 真变换：节点名称不变，仅改拓扑/约束，摘要与行为树选择必变；原 shape 不被改', () => {
  const shape = K.exportThoughtShape(mind());
  const frozen = JSON.stringify(shape);
  const base = executeShapeExtension(shape, { worldModel: world() });
  assert.equal(base.chosenBranch, 'branch:r1');
  const ops = [
    { op: 'prune_edge', edgeId: 'r1' },
    { op: 'rewire', edgeId: 'r1', premises: ['Z'] },
    { op: 'lift_constraint', type: 'conflict', targets: ['A', 'B'], id: 'c:AB' },
  ];
  const seen = new Set([shape.shapeDigest]);
  for (const op of ops) {
    const t = K.transformThoughtShape(shape, op);
    assert.equal(t.ok, true, op.op);
    assert.deepEqual(names(t.shape), names(shape), '概念名称 100% 不变');
    assert.notEqual(t.shapeDigest, shape.shapeDigest, `${op.op} 摘要必变`);
    seen.add(t.shapeDigest);
    const run = executeShapeExtension(t.shape, { worldModel: world() });
    assert.notDeepEqual([run.chosenBranch, run.executedActions], [base.chosenBranch, base.executedActions], `${op.op} 行为必改`);
  }
  assert.equal(seen.size, ops.length + 1, '变换摘要两两不同');
  // invert：链 A→B→E 中，反转 r1 得探索性假设边（validInference:false），P0-3 起必须被隔离、不得抢先执行
  const chain = K.createLogicalMind();
  for (const id of ['A', 'B', 'E']) K.represent(chain, { id, predicate: id, isBaseEvidence: id === 'A' });
  K.relate(chain, { id: 'r1', from: 'A', to: 'B' });
  K.relate(chain, { id: 'r4', from: 'B', to: 'E' });
  K.registerAction(chain, { id: 'r1', utility: 5 });
  K.deduce(chain);
  const cs = K.exportThoughtShape(chain);
  const inv = K.transformThoughtShape(cs, { op: 'invert', edgeId: 'r1' });
  assert.notEqual(inv.shapeDigest, cs.shapeDigest);
  assert.deepEqual(names(inv.shape), names(cs));
  const hs = { handlers: { r1: () => true, r4: () => true } };
  assert.equal(executeShapeExtension(cs, hs).chosenBranch, 'branch:r4');
  const invRun = executeShapeExtension(inv.shape, hs);
  assert.deepEqual(invRun.ignoredExploratoryEdges, ['r1']);
  assert.equal(invRun.chosenBranch, 'branch:r4');
  assert.equal(invRun.executedActions.includes('r1'), false, '探索性假设边绝不执行');
  assert.equal(JSON.stringify(shape), frozen, '纯函数：原 shape 绝不被修改');
  assert.equal(K.transformThoughtShape(shape, { op: 'prune_edge', edgeId: 'nope' }).ok, false);
  assert.equal(K.transformThoughtShape(null, { op: 'invert', edgeId: 'r1' }).ok, false);
  const pruned = K.transformThoughtShape(shape, { op: 'prune_edge', edgeId: 'r1' }).shape;
  assert.equal(executeShapeExtension(pruned, { worldModel: world() }).chosenBranch, 'branch:r2');
  const guarded = K.transformThoughtShape(shape, { op: 'lift_constraint', type: 'conflict', targets: ['A', 'B'] }).shape;
  const run = executeShapeExtension(guarded, { worldModel: world() });
  assert.deepEqual(run.blocked, ['r1'], '被冲突约束阻断的路径转入备选');
  assert.equal(run.chosenBranch, 'branch:r2');
});

test('C3 真反馈：观测与预测冲突 → reconcile 出 modelDiff → 回灌撤回前提 → 下一轮摘要与决策改道', () => {
  const M = mind();
  const wm = world();
  const prevB = M.K.get('B').accepted;
  assert.equal(prevB, true);
  const observer = () => ({ A: true, C: true, B: false });
  const out = runShapeExtensionLoop({ mind: M, worldModel: wm, actualObserver: observer });
  const fb = out.execution.feedback;
  assert.equal(fb.match, false);
  assert.equal(fb.action, 'r1');
  assert.ok(fb.modelDiff && fb.modelDiff.action === 'r1', 'reconcile 产出真实 modelDiff');
  assert.equal(fb.contradictedPremiseId, 'A');
  const r = out.feedbackResult;
  assert.equal(r.revised, true);
  assert.equal(r.shapeChanged, true);
  assert.notEqual(r.nextShapeDigest, r.prevShapeDigest);
  assert.equal(M.K.get('A').accepted, false, '主体真实撤回被证伪前提');
  assert.equal(M.K.get('B').accepted, false, 'TMS 联动撤回下游结论');
  assert.equal(out.execution.chosenBranch, 'branch:r1');
  assert.equal(out.nextExecution.chosenBranch, 'branch:r2', '下一轮行为树真实改道');
  assert.deepEqual(out.nextExecution.executedActions, ['r2']);
  const ok = runShapeExtensionLoop({ mind: mind(), worldModel: world(), actualObserver: () => ({ A: true, C: true, B: true }) });
  assert.equal(ok.execution.feedback.match, true);
  assert.equal(ok.feedbackResult, null, '预测命中不回灌');
  const noop = K.ingestWorldFeedback(mind(), { match: true });
  assert.equal(noop.revised, false);
  assert.equal(noop.shapeChanged, false);
  assert.equal(K.ingestWorldFeedback(mind(), { match: false, contradictedPremiseId: 'ghost' }).ok, false);
  const viaEvidence = mind();
  const e = K.ingestWorldFeedback(viaEvidence, { match: false, contradictedPremiseId: 'A', newEvidenceId: 'notA' });
  assert.equal(e.method, 'reviseAGM');
  assert.equal(viaEvidence.K.get('notA').accepted, true, '反证新事实被接纳');
});

test('C4 源码纪律：core 数量 91、零相对 import、每行 <= 140、零 .split 换行字面量', () => {
  const coreFiles = fs.readdirSync(path.join(ROOT, 'core')).filter((n) => n.endsWith('.mjs'));
  assert.equal(coreFiles.length, 91);
  const banned = `.split(${String.fromCharCode(39)}\\n${String.fromCharCode(39)})`;
  for (const f of ['core/logical_mind_kernel.mjs', 'core/world_model_bt.mjs']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const long = src.split(/\r?\n/).map((l, i) => [i + 1, [...l].length]).filter(([, n]) => n > 140);
    assert.deepEqual(long, [], `${f} 存在超长行`);
    assert.equal(/from\s+['"]\.{1,2}\//.test(src), false, `${f} 不得有相对 import`);
    assert.equal(src.includes(banned), false);
  }
});

// ───────── Batch 5C 复审整改：6 组专项硬验收 ─────────
function abMind() {
  const M = K.createLogicalMind();
  for (const id of ['A', 'B', 'C']) K.represent(M, { id, predicate: id, isBaseEvidence: id !== 'C' });
  K.relate(M, { id: 'r', premises: ['A', 'B'], conclusion: 'C' });
  K.deduce(M);
  return M;
}
const abWorld = () => createWorldModel({ A: true, B: true }).defineRule('r', { pre: { A: true, B: true }, effect: { C: true } });

test('P0-1 错误归因：A∧B→C 观测 ¬C 不撤 A/B，产出竞争溯因假设；单前提/明确反证才精准撤回', () => {
  const M = abMind();
  const out = runShapeExtensionLoop({ mind: M, worldModel: abWorld(), actualObserver: () => ({ A: true, B: true, C: false }) });
  const fb = out.execution.feedback;
  assert.equal(fb.match, false);
  assert.equal(fb.ambiguousCause, true);
  assert.equal(fb.contradictedPremiseId, null);
  assert.deepEqual(fb.candidateCauses, ['A', 'B', 'rule_invalid', 'execution_error']);
  const r = out.feedbackResult;
  assert.equal(r.revised, false);
  assert.equal(r.reason, 'AMBIGUOUS_CAUSE_NEED_DISCRIMINATING_PROBE');
  assert.equal(r.abducedHypotheses.length, 4);
  assert.ok(r.abducedHypotheses.every((id) => M.H.has(id)), '主体真实登记了竞争溯因假设');
  assert.equal(M.K.get('A').accepted, true, 'A 未被错误撤回');
  assert.equal(M.K.get('B').accepted, true, 'B 未被错误撤回');
  assert.equal(out.stopReason, 'AMBIGUOUS_CAUSE_NEED_DISCRIMINATING_PROBE');
  const M2 = abMind();
  const e = K.ingestWorldFeedback(M2, { match: false, contradictedPremiseId: 'A', newEvidenceId: 'notA', ambiguousCause: true });
  assert.equal(e.method, 'reviseAGM');
  assert.equal(M2.K.get('A').accepted, false, '有显式反证 ¬A 才撤 A');
  assert.equal(M2.K.get('B').accepted, true);
  const fbk = { match: false, contradictedPremiseId: null, ambiguousCause: true, candidateCauses: ['A', 'B'] };
  const amb = K.ingestWorldFeedback(abMind(), fbk);
  assert.equal(amb.revised, false);
  const keep = K.ingestWorldFeedback(abMind(), { match: false, ambiguousCause: true, candidateCauses: ['A', 'B'], goal: 'G1' });
  assert.equal(keep.nextShape.goal, 'G1', 'goal 随反馈保留');
});

function dynMind() {
  const M = K.createLogicalMind();
  for (const id of ['A', 'B', 'C', 'D', 'E', 'Z']) K.represent(M, { id, predicate: id, isBaseEvidence: id === 'A' || id === 'C' });
  K.relate(M, { id: 'r1', from: 'A', to: 'B' });
  K.relate(M, { id: 'r3', from: 'B', to: 'D' });
  K.relate(M, { id: 'r2', from: 'C', to: 'E' });
  K.registerAction(M, { id: 'r3', utility: 3 });
  K.registerAction(M, { id: 'r2', utility: 1 });
  return M;
}

test('P0-2 运行时动态重检：编译期无冲突，上游动作新产生冲突事实 → 下游被阻断并切向真实备选', () => {
  const base = K.exportThoughtShape(dynMind());
  const shape = K.transformThoughtShape(base, { op: 'lift_constraint', type: 'conflict', targets: ['D', 'Z'], id: 'c:DZ' }).shape;
  assert.deepEqual(compileShapeToBehaviorTree(shape).blocked, [], '编译期无冲突');
  const ran = [];
  const handlers = {
    r1: () => { ran.push('r1'); return { ok: true, state: { B: true, Z: true } }; },
    r3: () => { ran.push('r3'); return { ok: true, state: { D: true } }; },
    r2: () => { ran.push('r2'); return { ok: true, state: { E: true } }; },
  };
  const run = executeShapeExtension(shape, { handlers });
  assert.equal(run.ok, true);
  assert.equal(run.chosenBranch, 'branch:r2', '切向真实备选');
  assert.deepEqual(run.dynamicBlocked, ['r3']);
  assert.deepEqual(ran, ['r1', 'r2'], '被阻断的下游动作从未执行');
  assert.equal(run.executionMode, 'EXTERNAL_EXECUTED');
  const prot = K.transformThoughtShape(base, { op: 'lift_constraint', type: 'protected', targets: ['D'], id: 'p:D' }).shape;
  const pr = executeShapeExtension(prot, { handlers: { ...handlers, r1: () => ({ ok: true, state: { B: true } }) } });
  assert.equal(pr.chosenBranch, 'branch:r2', 'protected 禁改：不得写入受保护事实');
  assert.deepEqual(pr.dynamicBlocked, ['r3']);
});

test('P0-3 逆变换语义保真：保留 A,B 全前提，标探索性假设，不污染原 shape 与主体', () => {
  const M = abMind();
  const shape = K.exportThoughtShape(M);
  const frozen = JSON.stringify(shape);
  const inv = K.transformThoughtShape(shape, { op: 'invert', edgeId: 'r' });
  assert.equal(inv.ok, true);
  const e = inv.shape.edges.find((x) => x.id === 'r');
  assert.deepEqual(e.premises, ['C']);
  assert.deepEqual(e.candidateTargets, ['A', 'B']);
  assert.deepEqual(e.originalPremises, ['A', 'B']);
  assert.equal(e.epistemicStatus, 'EXPLORATORY_HYPOTHESIS');
  assert.equal(e.validInference, false);
  assert.equal(e.defeasible, true);
  assert.equal(JSON.stringify(shape), frozen);
  assert.deepEqual(['A', 'B', 'C'].map((id) => M.K.get(id).accepted), [true, true, true]);
});

test('P0-4 无 handler 且无世界规则必失败；区分外部执行 / 内部推演 / 无执行器', () => {
  const shape = K.exportThoughtShape(mind());
  const none = executeShapeExtension(shape, { worldModel: createWorldModel({ A: true, C: true }) });
  assert.equal(none.ok, false);
  assert.equal(none.status, 'FAILURE');
  assert.equal(none.reason, 'NO_HANDLER_OR_RULE');
  assert.equal(none.executionMode, 'NO_EXECUTOR_BLOCKED');
  assert.deepEqual(none.executedActions, []);
  assert.equal(executeShapeExtension(shape, {}).ok, false, '连 worldModel 都没有也不假绿');
  const loop = runShapeExtensionLoop({ mind: mind(), worldModel: createWorldModel({ A: true, C: true }) });
  assert.equal(loop.ok, false);
  assert.equal(loop.stage, 'execute');
  assert.equal(loop.error, 'NO_HANDLER_OR_RULE');
  assert.equal(executeShapeExtension(shape, { worldModel: world() }).executionMode, 'SIMULATED_WORLD_RULE');
  const ext = executeShapeExtension(shape, { handlers: { r1: () => ({ ok: true, state: { B: true } }) } });
  assert.equal(ext.executionMode, 'EXTERNAL_EXECUTED');
});

test('P1-5 out_guard / protected 契约：新增约束真实生效，protectedIds 随导出携带', () => {
  const shape = K.exportThoughtShape(mind());
  assert.equal(K.transformThoughtShape(shape, { op: 'lift_constraint', type: 'out_guard', targets: ['C'] }).ok, false);
  const g = K.transformThoughtShape(shape, { op: 'lift_constraint', type: 'out_guard', edgeId: 'r1', targets: ['C'] });
  assert.equal(g.ok, true);
  assert.ok(g.shape.constraints.some((c) => c.id === 'out_guard:r1'));
  const run = executeShapeExtension(g.shape, { worldModel: world() });
  assert.deepEqual(run.blocked, ['r1'], 'out_guard 真实阻断');
  assert.equal(run.chosenBranch, 'branch:r2');
  const p = K.transformThoughtShape(shape, { op: 'lift_constraint', type: 'protected', targets: ['B'] });
  assert.deepEqual(p.shape.constraints.find((c) => c.type === 'protected').protectedIds, ['B']);
  const M = mind();
  M.K.get('A').protected = true;
  const exported = K.exportThoughtShape(M).constraints.find((c) => c.id === 'protected:A');
  assert.deepEqual(exported.protectedIds, ['A']);
});

function threeMind() {
  const M = K.createLogicalMind();
  for (const id of ['A', 'B', 'C', 'D', 'X', 'Y']) K.represent(M, { id, predicate: id, isBaseEvidence: ['A', 'C', 'X'].includes(id) });
  [['r1', 'A', 'B', 3], ['r2', 'C', 'D', 2], ['r3', 'X', 'Y', 1]].forEach(([id, from, to, u]) => {
    K.relate(M, { id, from, to });
    K.registerAction(M, { id, utility: u });
  });
  K.deduce(M);
  return M;
}

test('P1-6 连续 3 轮闭环：每轮保留 goal 与 observer，记录完整轨迹；失败穿透 ok:false', () => {
  const M = threeMind();
  const wm = createWorldModel({ A: true, C: true, X: true });
  for (const [id, pre, eff] of [['r1', 'A', 'B'], ['r2', 'C', 'D'], ['r3', 'X', 'Y']]) {
    wm.defineRule(id, { pre: { [pre]: true }, effect: { [eff]: true } });
  }
  const seen = [];
  const observer = (action) => {
    seen.push(action);
    return { A: true, C: true, X: true, [{ r1: 'B', r2: 'D', r3: 'Y' }[action]]: false };
  };
  const out = runShapeExtensionLoop({ mind: M, worldModel: wm, goal: 'G', actualObserver: observer, maxRounds: 3 });
  assert.equal(out.ok, true);
  assert.deepEqual(seen, ['r1', 'r2', 'r3'], '每轮都用同一 observer');
  assert.equal(out.rounds.length, 3);
  assert.deepEqual(out.rounds.map((r) => r.execution.chosenBranch), ['branch:r1', 'branch:r2', 'branch:r3']);
  assert.ok(out.rounds.every((r) => r.goal === 'G' && r.feedbackResult.nextShape.goal === 'G'));
  assert.deepEqual(['A', 'C', 'X'].map((id) => M.K.get(id).accepted), [false, false, false]);
  const bad = runShapeExtensionLoop({
    mind: threeMind(), goal: 'G', actualObserver: observer, maxRounds: 3,
    worldModel: createWorldModel({ A: true, C: true, X: true }).defineRule('r1', { pre: { A: true }, effect: { B: true } }),

  });
  assert.equal(bad.ok, false);
  assert.equal(bad.stage, 'execute');
  assert.equal(bad.failedRound, 2);
  assert.equal(bad.rounds.length, 2);
  assert.equal(runShapeExtensionLoop({ mind: M, maxRounds: 0 }).ok, false);
});

function bigDag(layer0Accepted) {
  const M = K.createLogicalMind();
  const id = (k, j) => `L${k}_${j}`;
  for (let k = 0; k < 10; k++) {
    for (let j = 0; j < 5; j++) K.represent(M, { id: id(k, j), predicate: id(k, j), isBaseEvidence: k === 0 && layer0Accepted });
  }
  for (let k = 1; k < 10; k++) {
    for (let j = 0; j < 5; j++) {
      K.relate(M, { id: `a${k}_${j}`, premises: [id(k - 1, j), id(k - 1, (j + 1) % 5)], conclusion: id(k, j) });
      K.relate(M, { id: `b${k}_${j}`, premises: [id(k - 1, (j + 2) % 5)], conclusion: id(k, j) });
    }
  }
  return M;
}
const anyHandler = new Proxy({}, { get: () => (ws, e) => ({ ok: true, state: { [e.conclusion]: true } }) });

test('P1-7 大型 50 节点 DAG：成功与全失败两种形态均 < 100ms 完成编译与执行', () => {
  for (const accepted of [true, false]) {
    const shape = K.exportThoughtShape(bigDag(accepted));
    assert.equal(shape.nodes.length, 50);
    const t0 = performance.now();
    const compiled = compileShapeToBehaviorTree(shape, { handlers: anyHandler });
    const run = executeShapeExtension(shape, { handlers: anyHandler });
    const ms = performance.now() - t0;
    assert.equal(compiled.ok, true);
    assert.ok(ms < 100, `accepted=${accepted} 耗时 ${ms.toFixed(1)}ms`);
    assert.equal(run.ok, accepted, '种子证据存在才可能成功，绝不假绿');
  }
});

test('P1-7b 备选真实可执行：主根路径失败后，非恒失败的备选边接手', () => {
  const M = K.createLogicalMind();
  for (const id of ['A', 'B', 'N', 'T']) K.represent(M, { id, predicate: id, isBaseEvidence: id === 'A' });
  K.relate(M, { id: 'bad', premises: ['N'], conclusion: 'T' });
  K.relate(M, { id: 'good', premises: ['A'], conclusion: 'B' });
  K.registerAction(M, { id: 'bad', utility: 9 });
  const run = executeShapeExtension(K.exportThoughtShape(M), { handlers: anyHandler });
  assert.equal(run.ok, true);
  assert.equal(run.chosenBranch, 'branch:good');
});

// C11 夹具：A→B(r1)、B→Goal(r2，out_guard:X)；r1 执行后把 X 置真，使 r2 运行时动态冲突
function c11Shape(withAlt) {
  const M = K.createLogicalMind();
  for (const id of ['A', 'B', 'X', 'Goal']) K.represent(M, { id, predicate: id, isBaseEvidence: id === 'A' });
  K.relate(M, { id: 'r1', premises: ['A'], conclusion: 'B' });
  K.relate(M, { id: 'r2', premises: ['B'], conclusion: 'Goal' });
  if (withAlt) K.relate(M, { id: 'r3', premises: ['A'], conclusion: 'Goal' });
  K.registerAction(M, { id: 'r2', utility: 9 });
  const base = K.exportThoughtShape(M, { goal: 'Goal' });
  const t = K.transformThoughtShape(base, { op: 'lift_constraint', type: 'out_guard', edgeId: 'r2', targets: ['X'] });
  assert.equal(t.ok, true);
  return t.shape;
}
function c11Handlers(counts) {
  const run = (id, state) => () => { counts[id] = (counts[id] ?? 0) + 1; return { ok: true, state }; };
  return { r1: run('r1', { B: true, X: true }), r2: run('r2', { Goal: true }), r3: run('r3', { Goal: true }) };
}

test('C11 P0-2 同目标备选防假成功：无真正产 Goal 的备选边时必 FAILURE，绝不重跑上游 A→B', () => {
  const counts = {};
  const run = executeShapeExtension(c11Shape(false), { handlers: c11Handlers(counts) });
  assert.equal(run.ok, false);
  assert.equal(run.status, 'FAILURE');
  assert.equal(counts.r1, 1, '上游 A→B 只能执行一次，备选分支不得重复执行它');
  assert.equal(counts.r2 ?? 0, 0);
  const compiled = compileShapeToBehaviorTree(c11Shape(false), { handlers: c11Handlers({}) });
  const fb = compiled.tree.children.find((c) => c.name === 'fallback');
  assert.deepEqual(fb.children, [], '非同目标的非根自由边不得进入顶层备选 Selector');
});

test('C11b 成功对照：存在无冲突同目标备选边 A→Goal 时真实达成 ws[Goal]===true', () => {
  const counts = {};
  const run = executeShapeExtension(c11Shape(true), { handlers: c11Handlers(counts) });
  assert.equal(run.ok, true);
  assert.equal(run.status, 'SUCCESS');
  assert.equal(run.chosenBranch, 'branch:r3');
  assert.equal(counts.r3, 1);
});

test('C11c 后置条件：子树成功但 ws[goal] 未达成 → GOAL_POSTCONDITION_NOT_MET', () => {
  const handlers = { r1: () => ({ ok: true, state: { B: true } }), r2: () => ({ ok: true, state: {} }) };
  const run = executeShapeExtension(c11Shape(false), { handlers });
  assert.equal(run.ok, false);
  assert.equal(run.status, 'FAILURE');
  assert.equal(run.error, 'GOAL_POSTCONDITION_NOT_MET');
});

test('C12 P0-3 探索性假设边隔离：invert 边进 ignoredExploratoryEdges，执行次数严格为 0', () => {
  const M = K.createLogicalMind();
  for (const id of ['A', 'B', 'C']) K.represent(M, { id, predicate: id, isBaseEvidence: id === 'C' });
  K.relate(M, { id: 'r', premises: ['A', 'B'], conclusion: 'C' });
  const base = K.exportThoughtShape(M, { goal: 'A' });
  const t = K.transformThoughtShape(base, { op: 'invert', edgeId: 'r' });
  assert.equal(t.ok, true);
  const bad = t.shape.edges.find((e) => e.id === 'r');
  assert.equal(bad.validInference, false);
  assert.equal(bad.epistemicStatus, 'EXPLORATORY_HYPOTHESIS');
  let calls = 0;
  const handlers = { r: () => { calls++; return { ok: true, state: { A: true } }; } };
  const compiled = compileShapeToBehaviorTree(t.shape, { handlers });
  assert.deepEqual(compiled.ignoredExploratoryEdges, ['r']);
  assert.equal(JSON.stringify(compiled.tree).includes('act:r'), false, '探索性边不得出现在任何可执行节点');
  const run = executeShapeExtension(t.shape, { handlers });
  assert.equal(run.ok, false);
  assert.equal(run.status, 'FAILURE');
  assert.deepEqual(run.ignoredExploratoryEdges, ['r']);
  assert.equal(calls, 0);
  assert.deepEqual(run.executedActions, []);
});

// C11d 夹具：A 为基础证据，rX 为高分干扰边 A→X；goal=G
function c11dMind(multiHop) {
  const M = K.createLogicalMind();
  for (const id of ['A', 'B', 'X', 'G']) K.represent(M, { id, predicate: id, isBaseEvidence: id === 'A' });
  K.relate(M, { id: 'rX', premises: ['A'], conclusion: 'X' });
  if (multiHop) {
    K.relate(M, { id: 'rB', premises: ['A'], conclusion: 'B' });
    K.relate(M, { id: 'rG', premises: ['B'], conclusion: 'G' });
  } else {
    K.relate(M, { id: 'rG', premises: ['A'], conclusion: 'G' });
  }
  K.registerAction(M, { id: 'rX', utility: 10 });
  K.registerAction(M, { id: 'rG', utility: 1 });
  if (multiHop) K.registerAction(M, { id: 'rB', utility: 1 });
  return K.exportThoughtShape(M, { goal: 'G' });
}
function c11dHandlers(counts, ids) {
  const out = {};
  for (const id of ids) {
    const target = id.slice(1);
    out[id] = () => { counts[id] = (counts[id] ?? 0) + 1; return { ok: true, state: { [target]: true } }; };
  }
  return out;
}

test('C11d P0-2 有明确 goal 时绝不被非目标根边短路：roots 仅含 rG，rX 执行 0 次', () => {
  const shape = c11dMind(false);
  const counts = {};
  const handlers = c11dHandlers(counts, ['rX', 'rG']);
  const compiled = compileShapeToBehaviorTree(shape, { handlers });
  assert.deepEqual(compiled.roots, ['rG']);
  assert.equal(compiled.roots.includes('rX'), false);
  const run = executeShapeExtension(shape, { handlers });
  assert.equal(run.ok, true);
  assert.equal(run.status, 'SUCCESS');
  assert.equal(run.chosenBranch, 'branch:rG');
  assert.equal(counts.rX ?? 0, 0);
  assert.equal(counts.rG, 1);
  assert.deepEqual(run.executedActions, ['rG']);
});

test('C11d 多跳对照：A→B→G 与高分干扰边 A→X，跳过 rX 并经 rB、rG 达成 G', () => {
  const shape = c11dMind(true);
  const counts = {};
  const handlers = c11dHandlers(counts, ['rX', 'rB', 'rG']);
  const compiled = compileShapeToBehaviorTree(shape, { handlers });
  assert.deepEqual(compiled.roots, ['rG']);
  const run = executeShapeExtension(shape, { handlers });
  assert.equal(run.ok, true);
  assert.equal(run.status, 'SUCCESS');
  assert.equal(counts.rX ?? 0, 0);
  assert.equal(counts.rB, 1);
  assert.equal(counts.rG, 1);
});

test('C11d 无直达 goal 的自由边时 roots 为空，不乱执行无关边', () => {
  const M = K.createLogicalMind();
  for (const id of ['A', 'X', 'G']) K.represent(M, { id, predicate: id, isBaseEvidence: id === 'A' });
  K.relate(M, { id: 'rX', premises: ['A'], conclusion: 'X' });
  const shape = K.exportThoughtShape(M, { goal: 'G' });
  const counts = {};
  const handlers = c11dHandlers(counts, ['rX']);
  assert.deepEqual(compileShapeToBehaviorTree(shape, { handlers }).roots, []);
  const run = executeShapeExtension(shape, { handlers });
  assert.equal(run.ok, false);
  assert.equal(counts.rX ?? 0, 0);
});

// C11e / C13 夹具
function twoGoalShape(baseIds, protectedIds = []) {
  const M = K.createLogicalMind();
  for (const id of ['A', 'B', 'P', 'G']) {
    K.represent(M, { id, predicate: id, isBaseEvidence: baseIds.includes(id), protected: protectedIds.includes(id) });
  }
  K.relate(M, { id: 'r1', premises: [baseIds.includes('A') ? 'A' : 'B'], conclusion: 'G' });
  K.relate(M, { id: 'r2', premises: [baseIds.includes('P') ? 'P' : 'B'], conclusion: 'G' });
  K.registerAction(M, { id: 'r1', utility: 9 });
  K.registerAction(M, { id: 'r2', utility: 1 });
  return K.exportThoughtShape(M, { goal: 'G' });
}
const counted = (counts, id, r) => () => { counts[id] = (counts[id] ?? 0) + 1; return typeof r === 'function' ? r() : r; };

test('C11e-1 P0-2b 同目标后置条件防短路：r1 返回 G:false 不得短路，r2 达成 G', () => {
  const counts = {};
  const handlers = {
    r1: counted(counts, 'r1', { ok: true, state: { G: false } }),
    r2: counted(counts, 'r2', { ok: true, state: { G: true } }),
  };
  const run = executeShapeExtension(twoGoalShape(['A', 'B']), { handlers });
  assert.equal(run.ok, true);
  assert.equal(run.status, 'SUCCESS');
  assert.equal(run.chosenBranch, 'branch:r2');
  assert.equal(counts.r1, 1);
  assert.equal(counts.r2, 1);
});

test('C11e-2 所有同目标候选均未建立 G → GOAL_POSTCONDITION_NOT_MET', () => {
  const handlers = { r1: () => ({ ok: true, state: {} }), r2: () => ({ ok: true, state: {} }) };
  const run = executeShapeExtension(twoGoalShape(['A', 'B']), { handlers });
  assert.equal(run.ok, false);
  assert.equal(run.status, 'FAILURE');
  assert.equal(run.reason, 'GOAL_POSTCONDITION_NOT_MET');
  assert.equal(run.error, 'GOAL_POSTCONDITION_NOT_MET');
});

test('C11e-3 多跳 A→B(r1)→G(r2)：r1 未建立 B 时下游 r2 执行 0 次且最终失败', () => {
  const M = K.createLogicalMind();
  for (const id of ['A', 'B', 'G']) K.represent(M, { id, predicate: id, isBaseEvidence: id === 'A' });
  K.relate(M, { id: 'r1', premises: ['A'], conclusion: 'B' });
  K.relate(M, { id: 'r2', premises: ['B'], conclusion: 'G' });
  const counts = {};
  const handlers = {
    r1: counted(counts, 'r1', { ok: true, state: {} }),
    r2: counted(counts, 'r2', { ok: true, state: { G: true } }),
  };
  const run = executeShapeExtension(K.exportThoughtShape(M, { goal: 'G' }), { handlers });
  assert.equal(counts.r2 ?? 0, 0);
  assert.equal(run.ok, false);
  assert.equal(run.status, 'FAILURE');
  assert.equal(run.error, 'GOAL_POSTCONDITION_NOT_MET');
});

test('C13-1 P0-4 失败 Action 返回 {ok:false,state:{P:false}} 不得污染受保护 P，r2 仍达成 G', () => {
  const counts = {};
  const handlers = {
    r1: counted(counts, 'r1', { ok: false, state: { P: false } }),
    r2: counted(counts, 'r2', { ok: true, state: { G: true } }),
  };
  const run = executeShapeExtension(twoGoalShape(['A', 'P'], ['P']), { handlers });
  assert.equal(run.ok, true);
  assert.equal(run.chosenBranch, 'branch:r2');
  assert.ok(run.dynamicBlocked.includes('r1'));
  assert.equal(counts.r2, 1);
});

test('C13-2 外部 handler 直接改写传入 ws.P=false 并返回 false → 不影响 P，r2 仍成功', () => {
  const seen = {};
  const handlers = {
    r1: (ws) => { ws.P = false; return false; },
    r2: (ws) => { seen.P = ws.P; return { ok: true, state: { G: true } }; },
  };
  const run = executeShapeExtension(twoGoalShape(['A', 'P'], ['P']), { handlers });
  assert.equal(seen.P, true, 'handler 拿到的是隔离副本，live ws.P 未被改写');
  assert.equal(run.ok, true);
  assert.equal(run.chosenBranch, 'branch:r2');
});

test('C13-3 失败 handler 返回 {ok:false,state:{G:true}} 且无成功候选 → G 未被污染，最终失败', () => {
  const seen = {};
  const handlers = {
    r1: () => ({ ok: false, state: { G: true } }),
    r2: (ws) => { seen.G = ws.G; return false; },
  };
  const run = executeShapeExtension(twoGoalShape(['A', 'B']), { handlers });
  assert.equal(seen.G, false, '失败返回值 state.G=true 未进入 live ws');
  assert.equal(run.ok, false);
  assert.equal(run.status, 'FAILURE');
  assert.deepEqual(run.executedActions, []);
});

test('C13-4 P0-4 失败 handler 不得通过嵌套引用污染 live worldState', () => {
  const seen = {};
  const worldModel = createWorldModel({ context: { ready: true } });
  const handlers = {
    r1: (ws) => { ws.context.ready = false; return false; },
    r2: (ws) => { seen.ready = ws.context.ready; return { ok: ws.context.ready === true, state: { G: true } }; },
  };
  const run = executeShapeExtension(twoGoalShape(['A', 'B']), { handlers, worldModel });
  assert.equal(seen.ready, true);
  assert.equal(run.ok, true);
  assert.equal(run.chosenBranch, 'branch:r2');
});

// C13-5 夹具：A→X、A→G，goal=G；uX/uG 决定边排序（uX>uG 即 A→X 排首位）
function c13GoalShape(uX, uG, withG = true) {
  const M = K.createLogicalMind();
  for (const id of ['A', 'X', 'G']) K.represent(M, { id, predicate: id, isBaseEvidence: id === 'A' });
  K.relate(M, { id: 'rX', premises: ['A'], conclusion: 'X' });
  K.registerAction(M, { id: 'rX', utility: uX });
  if (withG) {
    K.relate(M, { id: 'rG', premises: ['A'], conclusion: 'G' });
    K.registerAction(M, { id: 'rG', utility: uG });
  }
  return K.exportThoughtShape(M, { goal: 'G' });
}

test('C13-5 P0-2 终封：A→X 排首位且可成功，goal=G 仍真实抵达 G，交换边顺序结果一致', () => {
  for (const [uX, uG] of [[10, 1], [1, 10]]) {
    const counts = {};
    const handlers = c11dHandlers(counts, ['rX', 'rG']);
    const run = executeShapeExtension(c13GoalShape(uX, uG), { handlers });
    assert.equal(run.ok, true);
    assert.equal(run.status, 'SUCCESS');
    assert.equal(run.chosenBranch, 'branch:rG');
    assert.deepEqual(run.executedActions, ['rG']);
    assert.equal(counts.rX ?? 0, 0);
    assert.equal(counts.rG, 1);
  }
});

test('C13-5b 目标不可达（仅 A→X, goal=G）返回 FAILURE，绝不假报达成', () => {
  const counts = {};
  const handlers = c11dHandlers(counts, ['rX']);
  const run = executeShapeExtension(c13GoalShape(10, 1, false), { handlers });
  assert.equal(run.ok, false);
  assert.equal(run.status, 'FAILURE');
  assert.equal(run.chosenBranch, null);
  assert.equal(counts.rX ?? 0, 0);
});
