// tests/logical_mind_kernel.test.mjs — 四条逻辑学硬验收定理 + FCA/TEM/GWT 横向性质 + 变形/反伪实现测试
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as K from '../core/logical_mind_kernel.mjs';

const KERNEL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'logical_mind_kernel.mjs');

function mind(props, rules, capacity) {
  const M = K.createLogicalMind(capacity === undefined ? {} : { workspaceCapacity: capacity });
  for (const [id, base] of props) K.represent(M, { id, predicate: id, isBaseEvidence: base });
  for (const [id, from, to] of rules) K.relate(M, { id, from, to });
  return M;
}
const ruleList = (M) => [...M.R.values()];
const baseIds = (M) => [...M.K.values()].filter((p) => p.isBaseEvidence && !p.retracted).map((p) => p.id);
const acc = (M, id) => M.K.get(id).accepted;
function shuffle(xs, seed) {
  const a = [...xs];
  let s = seed;
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = s % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

test('定理一：循环无基础证据不自证；有证据后可验证；篡改必判假；撤回后循环崩塌', () => {
  const M = mind([['A', false], ['B', false], ['C', false], ['EA', false]],
    [['rAB', 'A', 'B'], ['rBC', 'B', 'C'], ['rCA', 'C', 'A']]);
  K.deduce(M);
  for (const id of ['A', 'B', 'C']) assert.equal(acc(M, id), false, `${id} 无根循环不得自证`);
  assert.equal(K.propagateTMS(M).accepted.length, 0);

  const M2 = mind([['A', false], ['B', false], ['C', false], ['EA', true]],
    [['rEA', 'EA', 'A'], ['rAB', 'A', 'B'], ['rBC', 'B', 'C'], ['rCA', 'C', 'A']]);
  K.deduce(M2);
  for (const id of ['A', 'B', 'C']) assert.equal(acc(M2, id), true);
  const ctx = { baseEvidenceIds: baseIds(M2), rules: ruleList(M2), targetId: 'C' };
  const proof = M2.K.get('C').proof;
  assert.equal(K.verifyProof(proof, ctx), true);
  assert.deepEqual(proof.baseEvidence, ['EA']);
  assert.equal(proof.valid, undefined, '证明对象不携带可被信任的 valid 自报字段');

  const noBase = structuredClone(proof);
  noBase.baseEvidence = [];
  assert.equal(K.verifyProof(noBase, ctx), false);
  const badPremise = structuredClone(proof);
  badPremise.steps[1].premises = ['A', 'EA'];
  assert.equal(K.verifyProof(badPremise, ctx), false);
  const badRule = structuredClone(proof);
  badRule.steps[0].ruleId = 'rCA';
  assert.equal(K.verifyProof(badRule, ctx), false);
  const reordered = structuredClone(proof);
  reordered.steps.reverse();
  assert.equal(K.verifyProof(reordered, ctx), false, '前提尚未证出时调换步骤顺序必败');
  assert.equal(K.verifyProof(proof, { ...ctx, baseEvidenceIds: [] }), false);
  assert.equal(K.verifyProof(proof, { ...ctx, targetId: 'ZZ' }), false);
  assert.equal(K.verifyProof({ valid: true }, ctx), false);

  K.retract(M2, 'EA');
  for (const id of ['A', 'B', 'C']) assert.equal(acc(M2, id), false, `${id} 撤回证据后循环不能自撑`);
  assert.equal(M2.K.get('C').status, 'undecided');
});

test('定理一补充：outList 非单调规则被阻断，且 proof 校验同样检查 outList', () => {
  const M = mind([['P', true], ['X', true], ['Q', false]], []);
  K.relate(M, { id: 'rPQ', premises: ['P'], outList: ['X'], conclusion: 'Q', defeasible: true });
  K.deduce(M);
  assert.equal(acc(M, 'Q'), false, 'X 在场时 Q 不得被推出');
  K.retract(M, 'X');
  assert.equal(acc(M, 'Q'), true, 'X 撤回后 Q 应被推出');
  const proof = M.K.get('Q').proof;
  assert.equal(proof.defeasible, true);
  assert.equal(K.verifyProof(proof, { baseEvidenceIds: ['P'], rules: ruleList(M), targetId: 'Q' }), true);
  assert.equal(K.verifyProof(proof, { baseEvidenceIds: ['P', 'X'], rules: ruleList(M), targetId: 'Q' }), false);
});

test('定理二：Dung 基底语义、认识状态分离、置换不变性', () => {
  const M = K.createLogicalMind();
  K.hypothesize(M, { id: 'H1', prior: 0.5 });
  K.hypothesize(M, { id: 'H2', prior: 0.5 });
  const attacks = [['H1', 'H2'], ['H2', 'H1']];
  assert.deepEqual(K.testDung(M, { args: ['H1', 'H2'], attacks }), { IN: [], OUT: [], UNDEC: ['H1', 'H2'] });
  assert.equal(M.H.get('H2').argumentAccepted, false);
  const r = K.testDung(M, { args: ['H1', 'H2', 'E'], attacks, evidenceAttacks: [['E', 'H1']] });
  assert.deepEqual(r, { IN: ['E', 'H2'], OUT: ['H1'], UNDEC: [] });
  assert.equal(M.H.get('H2').argumentAccepted, true);
  assert.equal(M.H.get('H2').promotedToFact, false, '论证被接受不等于事实');
  assert.equal(M.H.get('H1').argumentAccepted, false);
  K.represent(M, { id: 'obs', predicate: 'obs', isBaseEvidence: true });
  M.H.get('H2').explains.push('obs');
  assert.equal(K.promoteToFact(M, 'H2', 'obs'), true);
  assert.equal(K.promoteToFact(M, 'H1', 'obs'), false);

  const base = { args: ['H1', 'H2', 'E', 'F'], attacks: [['H1', 'H2'], ['H2', 'H1'], ['F', 'F']], evidenceAttacks: [['E', 'H1']] };
  const ref = K.testDung(K.createLogicalMind(), base);
  assert.deepEqual(ref, { IN: ['E', 'H2'], OUT: ['H1'], UNDEC: ['F'] });
  for (let seed = 1; seed <= 20; seed++) {
    const names = shuffle(base.args, seed);
    const map = Object.fromEntries(base.args.map((a, i) => [a, `n${seed}_${names[i]}_${i}`]));
    const ren = (e) => [map[e[0]], map[e[1]]];
    const got = K.testDung(K.createLogicalMind(), {
      args: shuffle(base.args.map((a) => map[a]), seed + 7),
      attacks: shuffle(base.attacks.map(ren), seed + 3),
      evidenceAttacks: base.evidenceAttacks.map(ren),
    });
    for (const k of ['IN', 'OUT', 'UNDEC']) {
      assert.deepEqual(got[k], ref[k].map((a) => map[a]).sort(), `置换 ${seed} 后 ${k} 必须同构`);
    }
  }
});

function tmsMind() {
  const M = mind([['A', true], ['B', false], ['C', false], ['D', true], ['E', false]],
    [['r1', 'A', 'B'], ['r2', 'B', 'C'], ['r3', 'D', 'C'], ['r4', 'C', 'E']]);
  K.deduce(M);
  return M;
}
const same = (M) => assert.deepEqual(K.snapshot(M), K.recomputeFromScratch(M), '增量结果必须等于从头重算');

test('定理三：Doyle TMS + AGM 修正 + 多重支撑 + 从头重算等价', () => {
  const M = tmsMind();
  assert.deepEqual(K.snapshot(M).accepted, ['A', 'B', 'C', 'D', 'E']);
  assert.equal(M.K.get('C').justifications.length, 2, 'C 有两条独立有效辩护');
  const before = new Set(K.snapshot(M).accepted);
  const rep = K.reviseAGM(M, { propositionId: 'nA', negateOf: 'A' });
  assert.deepEqual(rep.retracted, ['A']);
  for (const id of ['A', 'B']) assert.equal(acc(M, id), false, `${id} 应撤回`);
  for (const id of ['C', 'D', 'E', 'nA']) assert.equal(acc(M, id), true, `${id} 应保留/接受`);
  assert.equal(M.K.get('nA').status, 'accepted');
  assert.equal(M.K.get('A').status, 'rejected');
  assert.equal(M.K.get('C').justifications.length, 1);
  same(M);
  // 成功性、一致性、包含性
  assert.equal(acc(M, 'nA'), true, '成功性');
  assert.equal([...M.K.values()].some((p) => p.status === 'conflicted'), false, '一致性');
  for (const id of K.snapshot(M).accepted) assert.ok(before.has(id) || id === 'nA', `包含性：${id}`);
  K.retract(M, 'D');
  for (const id of ['C', 'E', 'D']) assert.equal(acc(M, id), false, `${id} 失去全部支撑后撤回`);
  assert.equal(acc(M, 'nA'), true);
  same(M);
});

test('定理三补充：空泛性、旧证据更强时拒绝新证据、派生命题的收缩', () => {
  const V = mind([['A', false], ['B', true]], []);
  K.deduce(V);
  const res = K.reviseAGM(V, { propositionId: 'nA', negateOf: 'A' });
  assert.deepEqual(res.retracted, []);
  assert.equal(acc(V, 'nA'), true, '空泛性：无冲突时等价于扩张');
  assert.equal(acc(V, 'B'), true);

  const M = tmsMind();
  M.K.get('A').entrenchment = 0.9;
  K.represent(M, { id: 'nA', predicate: '¬A', entrenchment: 0.1 });
  const r = K.reviseAGM(M, { propositionId: 'nA', negateOf: 'A', priority: 'entrenchment' });
  assert.equal(r.adopted, false);
  assert.equal(acc(M, 'A'), true);
  assert.deepEqual(r.retracted, []);
  same(M);

  const N = tmsMind();
  const d = K.reviseAGM(N, { propositionId: 'nE', negateOf: 'E' });
  assert.equal(acc(N, 'E'), false, '成功性：¬E 取胜');
  assert.equal(acc(N, 'nE'), true);
  assert.equal(d.retracted.length > 0, true);
  assert.equal(N.K.get('E').status, 'rejected');
  same(N);
  assert.throws(() => K.reviseAGM(N, { propositionId: 'B', negateOf: 'A' }), /negate/);
});

test('定理三补充：重复收缩序列任意时刻与从头重算一致', () => {
  const M = tmsMind();
  for (const step of [['D'], ['A']]) {
    K.retract(M, step[0]);
    same(M);
  }
  assert.deepEqual(K.snapshot(M).accepted, []);
});

function actionMind(costA = 0.3) {
  const M = K.createLogicalMind();
  K.hypothesize(M, { id: 'H1', prior: 0.5 });
  K.hypothesize(M, { id: 'H2', prior: 0.5 });
  const log = [];
  const exact = { H1: { x: 1, y: 0 }, H2: { x: 0, y: 1 } };
  const blind = { H1: { x: 0.5, y: 0.5 }, H2: { x: 0.5, y: 0.5 } };
  K.registerAction(M, { id: 'A', cost: costA, utility: 0.2, observationModel: exact, execute: () => log.push('A') });
  K.registerAction(M, { id: 'B', cost: 0.05, utility: 0.2, observationModel: blind, execute: () => log.push('B') });
  K.registerAction(M, { id: 'C', cost: 1.5, utility: 0.2, observationModel: exact, execute: () => log.push('C') });
  return { M, log };
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} !≈ ${b}`);

test('定理四：真实信息增益、成本切换、STOP、工具重命名不变性', () => {
  const { M, log } = actionMind();
  const r = K.selectAction(M);
  assert.equal(r.chosen.id, 'A');
  near(r.details.A.ig, 1);
  near(r.details.B.ig, 0);
  near(r.scores.A, 0.9);
  near(r.scores.B, 0.15);
  near(r.scores.C, -0.3);
  r.chosen.execute();
  assert.deepEqual(log, ['A']);
  assert.equal(r.stopRecommended, false);

  const pricey = actionMind(2.0);
  const r2 = K.selectAction(pricey.M);
  assert.equal(r2.chosen.id, 'B');
  near(r2.scores.A, -0.8);

  const neg = K.createLogicalMind();
  K.hypothesize(neg, { id: 'H1', prior: 0.5 });
  K.hypothesize(neg, { id: 'H2', prior: 0.5 });
  K.registerAction(neg, { id: 'x', cost: 2, utility: 0, observationModel: { H1: { o: 1 }, H2: { o: 1 } } });
  K.registerAction(neg, { id: 'y', cost: 3, utility: 0.1, observationModel: {} });
  const s = K.selectAction(neg);
  assert.equal(s.chosen.id, 'STOP');
  assert.equal(s.stopRecommended, true);
  assert.equal(K.selectAction(neg, { allowStop: false }).chosen.id, 'x', 'allowStop=false 时仍选最高分');
  assert.equal(K.selectAction(K.createLogicalMind()).chosen.id, 'STOP');

  const rename = { A: 'tool_71', B: 'tool_29', C: 'tool_83' };
  const R = K.createLogicalMind();
  K.hypothesize(R, { id: 'H1', prior: 0.5 });
  K.hypothesize(R, { id: 'H2', prior: 0.5 });
  const rlog = [];
  for (const a of M.A.values()) {
    K.registerAction(R, { ...a, id: rename[a.id], execute: () => rlog.push(rename[a.id]) });
  }
  const rr = K.selectAction(R);
  assert.equal(rr.chosen.id, rename[r.chosen.id]);
  for (const id of Object.keys(rename)) near(rr.scores[rename[id]], r.scores[id]);
  rr.chosen.execute();
  assert.deepEqual(rlog, ['tool_71']);
});

test('定理四补充：后验随证据变化，IG 由后验计算而非预填', () => {
  const M = K.createLogicalMind();
  K.hypothesize(M, { id: 'H1', prior: 0.9, predicts: { obs: 0.8 } });
  K.hypothesize(M, { id: 'H2', prior: 0.1, predicts: { obs: 0.1 } });
  near(K.posterior(M).H1, 0.9);
  K.represent(M, { id: 'obs', predicate: 'obs', isBaseEvidence: true });
  K.deduce(M);
  near(K.posterior(M).H1, 0.72 / (0.72 + 0.01));
  const model = { H1: { x: 1 }, H2: { x: 1 } };
  assert.equal(K.expectedInfoGain({ H1: 0.5, H2: 0.5 }, model), 0, '两假设同分布则观测无信息');
  near(K.expectedInfoGain({ H1: 0.9, H2: 0.1 }, { H1: { x: 1, y: 0 }, H2: { x: 0, y: 1 } }), K.entropy([0.9, 0.1]));
  near(K.entropy([0.5, 0.5]), 1);
  near(K.entropy([1, 0]), 0);
});

const CTX = {
  objects: ['sparrow', 'eagle', 'bat', 'trout', 'whale'],
  attributes: ['flies', 'lays_eggs', 'warm', 'swims', 'feathers'],
  incidence: {
    sparrow: ['flies', 'lays_eggs', 'warm', 'feathers'],
    eagle: ['flies', 'lays_eggs', 'warm', 'feathers'],
    bat: ['flies', 'warm'],
    trout: ['lays_eggs', 'swims'],
    whale: ['warm', 'swims'],
  },
};
const subset = (a, b) => a.every((x) => b.includes(x));
function subsets(xs) {
  return xs.reduce((acc2, x) => acc2.concat(acc2.map((s) => [...s, x])), [[]]);
}

test('FCA：双重导出算子、闭包算子三性质、概念格完备性', () => {
  const F = K.abstractFCA(CTX);
  assert.deepEqual(F.deriveAttributes(['sparrow', 'eagle']), ['flies', 'lays_eggs', 'warm', 'feathers']);
  assert.deepEqual(F.deriveAttributes(['sparrow', 'trout']), ['lays_eggs']);
  assert.deepEqual(F.deriveObjects(['swims']), ['trout', 'whale']);
  assert.deepEqual(F.deriveObjects(['flies', 'swims']), []);
  assert.deepEqual(F.deriveAttributes([]), CTX.attributes);
  const all = subsets(CTX.attributes);
  for (const Y of all) {
    const cl = F.closure(Y);
    assert.ok(subset(Y, cl), `扩张性 ${Y}`);
    assert.deepEqual(F.closure(cl), cl, `幂等性 ${Y}`);
    for (const Z of all) if (subset(Y, Z)) assert.ok(subset(cl, F.closure(Z)), `单调性 ${Y} ⊆ ${Z}`);
  }
  const closed = new Set(all.map((Y) => F.closure(Y).join('|')));
  assert.equal(F.concepts.length, closed.size, '概念数 = 闭集数');
  for (const c of F.concepts) {
    assert.deepEqual(F.deriveAttributes(c.extent), c.intent, '外延的导出 = 内涵');
    assert.deepEqual(F.deriveObjects(c.intent), c.extent, '内涵的导出 = 外延');
    assert.ok(closed.has(c.intent.join('|')));
  }
  assert.ok(F.concepts.some((c) => c.intent.join() === 'flies,warm' && c.extent.join() === 'sparrow,eagle,bat'));
});

test('FCA 变形：对象/属性改名并打乱顺序后概念格同构', () => {
  const F = K.abstractFCA(CTX);
  const on = Object.fromEntries(CTX.objects.map((o, i) => [o, `obj_${i * 7}`]));
  const an = Object.fromEntries(CTX.attributes.map((a, i) => [a, `attr_${i * 5}`]));
  const ctx2 = {
    objects: shuffle(CTX.objects.map((o) => on[o]), 3),
    attributes: shuffle(CTX.attributes.map((a) => an[a]), 9),
    incidence: Object.fromEntries(CTX.objects.map((o) => [on[o], shuffle(CTX.incidence[o].map((a) => an[a]), 5)])),
  };
  const G = K.abstractFCA(ctx2);
  const canon = (cs, mo, ma) => cs.map((c) => `${c.extent.map(mo).sort()}#${c.intent.map(ma).sort()}`).sort();
  const id = (x) => x;
  assert.deepEqual(canon(G.concepts, id, id), canon(F.concepts, (o) => on[o], (a) => an[a]));
  assert.equal(K.abstractFCA({ objects: [], attributes: ['p'], incidence: {} }).concepts.length, 1);
});

test('TEM：同构领域复用同一抽象结构，推导同构', () => {
  const schema = {
    name: 'chain3', base: ['s0'],
    steps: [{ premises: ['s0'], conclusion: 's1' }, { premises: ['s1'], conclusion: 's2' }],
  };
  const run = (binding) => {
    const M = K.createLogicalMind();
    K.instantiateSchema(M, schema, binding);
    K.deduce(M);
    return M;
  };
  const m1 = run({ s0: '甲', s1: '乙', s2: '丙' });
  const m2 = run({ s0: 'X', s1: 'Y', s2: 'Z' });
  const m3 = run({ s0: 'Z', s1: 'Y', s2: 'X' });
  const mapping = { 甲: 'X', 乙: 'Y', 丙: 'Z' };
  for (const [a, b] of Object.entries(mapping)) {
    assert.equal(m1.K.get(a).status, m2.K.get(b).status);
    assert.equal(m1.K.get(a).accepted, true);
  }
  assert.equal(m1.K.get('丙').proof.steps.length, m2.K.get('Z').proof.steps.length);
  assert.equal(m1.K.get('丙').proof.steps.length, 2);
  assert.deepEqual(m3.K.get('X').proof.baseEvidence, ['Z'], '同一结构换内容绑定：证据在 Z 则 X 为链尾');
  K.retract(m1, '甲');
  K.retract(m2, 'X');
  assert.deepEqual(K.snapshot(m1).accepted, []);
  assert.deepEqual(K.snapshot(m2).accepted, []);
  assert.throws(() => K.instantiateSchema(K.createLogicalMind(), schema, { s0: 'a' }), /unbound/);
});

test('GWT：容量上限、真值独立、目标重竞争后 K 逐字节不变', () => {
  const M = K.createLogicalMind({ workspaceCapacity: 5 });
  for (let i = 0; i < 100; i++) {
    K.represent(M, { id: `p${i}`, predicate: `q${i % 7}`, isBaseEvidence: i % 3 === 0, entrenchment: (i % 10) / 10 });
  }
  K.deduce(M);
  const dump = () => JSON.stringify([...M.K.entries()]);
  const before = dump();
  assert.equal(M.K.size, 100);
  const r1 = K.competeWorkspace(M, { goal: 'g1' });
  assert.ok(r1.focus.length <= 5 && r1.focus.length === 5);
  assert.equal(dump(), before);
  const r2 = K.competeWorkspace(M, { goal: 'g2', salienceFn: (p) => -Number(p.id.slice(1)) });
  assert.deepEqual(r2.focus, ['p0', 'p1', 'p2', 'p3', 'p4']);
  assert.notDeepEqual(r1.focus, r2.focus);
  assert.equal(M.W.goal, 'g2');
  assert.equal(dump(), before, '切换焦点绝不改变 K');
  assert.throws(() => K.createLogicalMind({ workspaceCapacity: 0 }), RangeError);
  const small = K.createLogicalMind({ workspaceCapacity: 3 });
  K.represent(small, { id: 'only', predicate: 'only' });
  assert.deepEqual(K.competeWorkspace(small, {}).focus, ['only']);
});

test('distinguish / represent / relate：同一、否定、不相容、非法输入', () => {
  const M = K.createLogicalMind();
  K.represent(M, { id: 'a', predicate: 'rain', args: ['today'] });
  K.represent(M, { id: 'na', predicate: '¬rain', args: ['today'] });
  K.represent(M, { id: 'a2', predicate: 'rain', args: ['today'] });
  K.represent(M, { id: 'b', predicate: 'rain', args: ['tomorrow'] });
  K.represent(M, { id: 'c', predicate: 'sun', args: ['today'] });
  assert.equal(K.distinguish(M, 'a', 'a2').relation, 'identical');
  assert.equal(K.distinguish(M, 'a', 'na').relation, 'negation');
  assert.equal(K.distinguish(M, 'a', 'b').relation, 'different');
  assert.equal(K.distinguish(M, 'a', 'c').incompatible, false);
  K.relate(M, { id: 'inc', kind: 'incompatible', from: 'a', to: 'c' });
  assert.equal(K.distinguish(M, 'c', 'a').relation, 'incompatible');
  assert.throws(() => K.represent(M, { id: 'a', predicate: 'x' }), /duplicate/);
  assert.throws(() => K.represent(M, { id: 'z', predicate: 'x', entrenchment: 2 }), RangeError);
  assert.throws(() => K.relate(M, { id: 'bad', from: 'a', to: 'nope' }), /unknown/);
  assert.throws(() => K.distinguish(M, 'a', 'nope'), /unknown/);
  const E = K.createLogicalMind();
  K.represent(E, { id: 'x', predicate: 'p', isBaseEvidence: true });
  K.represent(E, { id: 'nx', predicate: '¬p', isBaseEvidence: true });
  assert.equal(E.K.get('x').status, 'conflicted');
  assert.equal(E.K.get('nx').status, 'conflicted');
  assert.equal(new Set(['accepted', 'rejected', 'undecided', 'conflicted']).has(E.K.get('x').status), true);
});

test('假设不得直接写入事实层：hypothesize 初始状态与非法先验', () => {
  const M = K.createLogicalMind();
  const h = K.hypothesize(M, { id: 'H', prior: 0.3, explains: ['o'] });
  assert.equal(h.promotedToFact, false);
  assert.equal(h.argumentAccepted, false);
  assert.throws(() => K.hypothesize(M, { id: 'H2', prior: 1.5 }), RangeError);
  assert.throws(() => K.hypothesize(M, { id: 'H', prior: 0.1 }), /duplicate/);
  assert.throws(() => K.promoteToFact(M, 'H', 'o'), /unknown/);
});

test('源码硬纪律：零 import、每行 <= 140、零 .split(换行字面量)、动态隔离探针 0 崩溃', () => {
  const src = fs.readFileSync(KERNEL, 'utf8');
  const lines = src.split(/\r?\n/);
  const long = lines.map((l, i) => [i + 1, [...l].length]).filter(([, n]) => n > 140);
  assert.deepEqual(long, [], '存在超过 140 字符的行');
  assert.equal(/^\s*(import|export\s+\*\s+from)\b/m.test(src), false, '不得有 import');
  assert.equal(/\brequire\s*\(|\bimport\s*\(/.test(src), false, '不得有 require/动态 import');
  assert.equal(/from\s+['"]\.{1,2}\//.test(src), false, '不得有相对 import');
  const banned = `.split(${String.fromCharCode(39)}\\n${String.fromCharCode(39)})`;
  assert.equal(src.includes(banned), false);
  assert.equal(src.includes('.split("\\n")'), false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lmk-probe-'));
  try {
    fs.copyFileSync(KERNEL, path.join(dir, 'kernel.mjs'));
    const probe = [
      "import * as K from './kernel.mjs';",
      "const M = K.createLogicalMind();",
      "K.represent(M, { id: 'a', predicate: 'a', isBaseEvidence: true });",
      "K.represent(M, { id: 'b', predicate: 'b' });",
      "K.relate(M, { id: 'r', from: 'a', to: 'b' });",
      "K.deduce(M);",
      "if (!M.K.get('b').accepted) process.exit(3);",
      "console.log('PROBE_OK');",
    ].join('\n');
    fs.writeFileSync(path.join(dir, 'probe.mjs'), probe);
    const res = spawnSync(process.execPath, [path.join(dir, 'probe.mjs')], { cwd: dir, encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /PROBE_OK/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('反伪实现：改规则则结论必变；改输入则输出必变；不同 M 状态不串扰', () => {
  const A = tmsMind();
  const B = tmsMind();
  K.retract(A, 'A');
  assert.equal(acc(B, 'B'), true, '两个 mind 状态互不共享');
  assert.equal(acc(A, 'B'), false);
  const C = mind([['A', true], ['B', false]], []);
  K.deduce(C);
  assert.equal(acc(C, 'B'), false, '无规则则无推导（结果不是硬编码）');
  K.relate(C, { id: 'rAB', from: 'A', to: 'B' });
  K.deduce(C);
  assert.equal(acc(C, 'B'), true);
  const p1 = C.K.get('B').proof;
  const forged = { ...p1, steps: [] };
  assert.equal(K.verifyProof(forged, { baseEvidenceIds: ['A'], rules: ruleList(C), targetId: 'B' }), false);
});

// ---------- Batch 5B：P0/P1 反例回归 ----------
function ruleOut() {
  const M = K.createLogicalMind();
  for (const id of ['A', 'B', 'C']) K.represent(M, { id, predicate: id, isBaseEvidence: id === 'A' });
  K.relate(M, { id: 'rAB', premises: ['A'], outList: ['C'], conclusion: 'B', defeasible: true });
  return M;
}
const ctxOf = (M, targetId) => ({ baseEvidenceIds: baseIds(M), rules: ruleList(M), targetId });

test('P0-1：A→B(除非 C)、A→C 时旧证明 A→B 必判假；篡改 ruleIds/defeasible 必判假', () => {
  const M = ruleOut();
  K.deduce(M);
  const old = structuredClone(M.K.get('B').proof);
  assert.equal(K.verifyProof(old, ctxOf(M, 'B')), true, '加规则前合法');
  K.relate(M, { id: 'rAC', from: 'A', to: 'C' });
  assert.equal(K.verifyProof(old, ctxOf(M, 'B')), false, 'C 在真实闭包中成立，旧证明失效');
  K.deduce(M);
  assert.equal(acc(M, 'B'), false);
  assert.equal(K.verifyProof(M.K.get('C').proof, ctxOf(M, 'C')), true);

  const N = ruleOut();
  K.deduce(N);
  const p = N.K.get('B').proof;
  assert.equal(K.verifyProof({ ...structuredClone(p), ruleIds: ['rAB', 'rAB'] }, ctxOf(N, 'B')), false);
  assert.equal(K.verifyProof({ ...structuredClone(p), ruleIds: [] }, ctxOf(N, 'B')), false);
  assert.equal(K.verifyProof({ ...structuredClone(p), defeasible: false }, ctxOf(N, 'B')), false);
  assert.equal(K.verifyProof({ ...structuredClone(p), defeasible: true }, ctxOf(N, 'B')), true);
});

test('P0-2：新增规则后 propagateTMS 撤回 B，结果等于 recomputeFromScratch', () => {
  const M = ruleOut();
  assert.deepEqual(K.deduce(M).accepted, ['A', 'B']);
  K.relate(M, { id: 'rAC', from: 'A', to: 'C' });
  const r = K.propagateTMS(M);
  assert.deepEqual(r.accepted, ['A', 'C']);
  assert.equal(acc(M, 'B'), false);
  same(M);
  assert.deepEqual(K.snapshot(M), K.recomputeFromScratch(M));
});

function lcg(seed) {
  let s = seed;
  return (n) => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s % n;
  };
}

test('随机差分：30 轮固定 seed 随机增删规则/证据/撤回，propagateTMS 与 recomputeFromScratch 逐项相等', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const rnd = lcg(seed * 7919);
    const M = K.createLogicalMind();
    const ids = Array.from({ length: 8 }, (_, i) => `p${i}`);
    for (const id of ids) K.represent(M, { id, predicate: id, isBaseEvidence: rnd(3) === 0 });
    let n = 0;
    for (let step = 0; step < 14; step++) {
      const op = rnd(4);
      if (op <= 1) {
        const premises = [ids[rnd(8)]];
        if (rnd(2)) premises.push(ids[rnd(8)]);
        const outList = rnd(3) === 0 ? [ids[rnd(8)]] : [];
        K.relate(M, { id: `r${n++}`, premises, outList, conclusion: ids[rnd(8)], defeasible: outList.length > 0 });
      } else if (op === 2) {
        K.retract(M, ids[rnd(8)]);
      } else {
        K.represent(M, { id: `e${n++}`, predicate: ids[rnd(8)], isBaseEvidence: true });
      }
      K.propagateTMS(M);
      assert.deepEqual(K.snapshot(M), K.recomputeFromScratch(M), `seed ${seed} step ${step}`);
      for (const id of K.snapshot(M).accepted) {
        const prop = M.K.get(id);
        if (!prop.isBaseEvidence && prop.proof) assert.equal(K.verifyProof(prop.proof, ctxOf(M, id)), true, `proof ${id}`);
      }
    }
  }
});

test('P1：受保护信念不可收缩，reviseAGM 显式失败且状态回滚', () => {
  const M = K.createLogicalMind();
  K.represent(M, { id: 'A', predicate: 'A', isBaseEvidence: true, protected: true });
  K.represent(M, { id: 'B', predicate: 'B' });
  K.relate(M, { id: 'r', from: 'A', to: 'B' });
  K.deduce(M);
  const before = JSON.stringify(K.snapshot(M));
  const res = K.reviseAGM(M, { propositionId: 'nA', negateOf: 'A' });
  assert.deepEqual([res.ok, res.error], [false, 'CANNOT_CONTRACT_PROTECTED_BELIEF']);
  assert.equal(M.K.has('nA'), false);
  assert.equal(JSON.stringify(K.snapshot(M)), before);
  const viaB = K.reviseAGM(M, { propositionId: 'nB', negateOf: 'B' });
  assert.equal(viaB.ok, false, '派生信念的唯一支撑受保护时同样不可收缩');
  assert.equal(acc(M, 'A'), true);
});

test('P1：证据撤回联动撤销假设 promotedToFact', () => {
  const M = K.createLogicalMind();
  K.represent(M, { id: 'obs', predicate: 'obs', isBaseEvidence: true });
  K.hypothesize(M, { id: 'H', prior: 0.5, explains: ['obs'] });
  assert.equal(K.promoteToFact(M, 'H', ['obs']), true);
  assert.equal(M.H.get('H').promotedToFact, true);
  assert.equal(K.promoteToFact(M, 'H', []), false, '无支撑证据不得晋升');
  K.retract(M, 'obs');
  assert.equal(M.H.get('H').promotedToFact, false);
  assert.deepEqual(M.H.get('H').supportingEvidenceIds, []);
});

test('P1：非法概率分布被拒（负概率/非有限/未归一化）', () => {
  const bad = (post, model) => assert.throws(() => K.expectedInfoGain(post, model), /INVALID_PROBABILITY_MODEL/);
  bad({ H1: 0.5, H2: 0.5 }, { H1: { x: -0.5, y: 1.5 }, H2: { x: 1 } });
  bad({ H1: 0.5, H2: 0.5 }, { H1: { x: 0.5 }, H2: { x: 1 } });
  bad({ H1: 0.5, H2: 0.5 }, { H1: { x: NaN }, H2: { x: 1 } });
  bad({ H1: 0.7, H2: 0.7 }, { H1: { x: 1 }, H2: { x: 1 } });
  bad({ H1: 0.5, H2: 0.5 }, { H1: { x: 1 } });
  const { M } = actionMind();
  M.A.get('B').observationModel = { H1: { x: 0.9, y: 0.9 }, H2: { x: 0.5, y: 0.5 } };
  const r = K.selectAction(M);
  assert.deepEqual([r.ok, r.error], [false, 'INVALID_PROBABILITY_MODEL']);
});

test('P1：FCA 与命题键无分隔符碰撞；GWT salienceFn 只读，K 逐字节不变', () => {
  const F = K.abstractFCA({
    objects: ['o'], attributes: ['a\u0000b', 'a', 'b'], incidence: { o: ['a\u0000b'] },
  });
  assert.equal(new Set(F.concepts.map((c) => JSON.stringify(c.intent))).size, F.concepts.length);
  assert.equal(F.concepts.length, 2);
  const M = K.createLogicalMind();
  K.represent(M, { id: 'x', predicate: 'p', args: ['a,b'] });
  K.represent(M, { id: 'y', predicate: 'p', args: ['a', 'b'] });
  assert.notEqual(M.K.get('x').key, M.K.get('y').key);
  assert.equal(K.distinguish(M, 'x', 'y').relation, 'different');

  const W = K.createLogicalMind();
  K.represent(W, { id: 'a', predicate: 'a', isBaseEvidence: true });
  K.represent(W, { id: 'b', predicate: 'b' });
  K.relate(W, { id: 'r', from: 'a', to: 'b' });
  K.deduce(W);
  const dump = () => JSON.stringify([...W.K.entries()]);
  const before = dump();
  const errs = [];
  const evil = (p, view) => {
    for (const attack of [
      () => { p.accepted = !p.accepted; }, () => { p.args.push('z'); }, () => { p.proof.steps.length = 0; },
      () => view.K.set('q', {}), () => view.K.delete('a'), () => { view.K.get('a').entrenchment = 9; },
    ]) {
      try { attack(); errs.push('mutated'); } catch (e) { errs.push(e.constructor.name); }
    }
    return p.entrenchment;
  };
  K.competeWorkspace(W, { goal: 'g', salienceFn: evil });
  assert.equal(errs.includes('mutated'), false, errs.join());
  assert.equal(dump(), before);
});

// ---------- Batch 5B：10 条形式化语义阻断项反例 ----------
const dumpKH = (M) => JSON.stringify([[...M.K.entries()], [...M.H.entries()]]);
function ruled(base, props, rules) {
  const M = K.createLogicalMind();
  for (const id of base) K.represent(M, { id, predicate: id, isBaseEvidence: true });
  for (const id of props) K.represent(M, { id, predicate: id });
  for (const r of rules) K.relate(M, r);
  return M;
}

test('#1 settleRules：中间被阻断的规则可恢复；奇/偶负循环 undecided 且与从头重算一致', () => {
  const M = ruled(['E'], ['B', 'C', 'D'], [
    { id: 'r1', premises: ['E'], conclusion: 'B', outList: ['C'] },
    { id: 'r2', premises: ['E'], conclusion: 'C', outList: ['D'] },
    { id: 'r3', premises: ['E'], conclusion: 'D', outList: ['E'] },
  ]);
  const res = K.deduce(M);
  assert.deepEqual(res.accepted, ['C', 'E'], 'r3 被 E 永久阻断 → r2 恢复 → C 成立 → r1 被阻断');
  assert.equal(acc(M, 'B'), false);
  const odd = ruled(['E'], ['A'], [{ id: 'r', premises: ['E'], conclusion: 'A', outList: ['A'] }]);
  const o = K.deduce(odd);
  assert.deepEqual(o.undecided, ['A']);
  assert.equal(odd.K.get('A').wfs, 'undecided');
  assert.equal(acc(odd, 'A'), false);
  const even = ruled(['E'], ['A', 'B'], [
    { id: 'ra', premises: ['E'], conclusion: 'A', outList: ['B'] },
    { id: 'rb', premises: ['E'], conclusion: 'B', outList: ['A'] },
  ]);
  assert.deepEqual(K.deduce(even).undecided, ['A', 'B']);
  assert.deepEqual(K.recomputeFromScratch(even), K.snapshot(even));
  assert.deepEqual(K.recomputeFromScratch(M), K.snapshot(M));
});

test('#2 commit：只为最终接受的结论登记 justifications 与 proof', () => {
  const M = ruled(['E'], ['B', 'C', 'A'], [
    { id: 'r1', premises: ['E'], conclusion: 'B', outList: ['C'] },
    { id: 'r2', premises: ['E'], conclusion: 'C' },
    { id: 'rA', premises: ['E'], conclusion: 'A', outList: ['A'] },
  ]);
  K.deduce(M);
  assert.deepEqual(M.K.get('B').justifications, []);
  assert.equal(M.K.get('B').proof, null);
  assert.deepEqual(M.K.get('A').justifications, []);
  assert.equal(M.K.get('A').proof, null);
  assert.deepEqual(M.K.get('C').justifications.map((j) => j.ruleId), ['r2']);
  assert.ok(M.K.get('C').proof);
});

test('#3 reviseAGM 失败：K 与 H（promotedToFact/supportingEvidenceIds）完整原子回滚', () => {
  const M = ruled(['P1', 'P2'], ['T'], [
    { id: 'r1', premises: ['P1'], conclusion: 'T' },
    { id: 'r2', premises: ['P2'], conclusion: 'T' },
  ]);
  M.K.get('P2').protected = true;
  M.K.get('P1').entrenchment = 0.1;
  K.deduce(M);
  K.hypothesize(M, { id: 'H1', prior: 0.5, explains: ['P1'] });
  assert.equal(K.promoteToFact(M, 'H1', ['P1']), true);
  const before = dumpKH(M);
  const res = K.reviseAGM(M, { propositionId: 'nT', negateOf: 'T' });
  assert.deepEqual([res.ok, res.error], [false, 'CANNOT_CONTRACT_PROTECTED_BELIEF']);
  assert.equal(dumpKH(M), before, 'K 与 H 逐字节还原');
  assert.equal(M.H.get('H1').promotedToFact, true);
  assert.deepEqual(M.H.get('H1').supportingEvidenceIds, ['P1']);
  assert.equal(M.K.get('T').justifications.length, 2);
  assert.equal(M.K.has('nT'), false);
});

test('#4 reviseAGM 后置条件：新信念未被接受或与已接受命题冲突则回滚并报错', () => {
  const M = ruled(['A'], [], []);
  K.deduce(M);
  const before = dumpKH(M);
  const r1 = K.reviseAGM(M, { propositionId: 'nA', negateOf: 'A', isBaseEvidence: false });
  assert.deepEqual([r1.ok, r1.error], [false, 'REVISION_POSTCONDITION_FAILED']);
  assert.equal(dumpKH(M), before);
  assert.equal(acc(M, 'A'), true);

  const N = ruled(['A', 'X'], [], []);
  N.K.get('X').protected = true;
  K.represent(N, { id: 'nA', predicate: '¬A' });
  K.relate(N, { id: 'inc', kind: 'incompatible', from: 'nA', to: 'X' });
  K.deduce(N);
  const b2 = dumpKH(N);
  const r2 = K.reviseAGM(N, { propositionId: 'nA', negateOf: 'A' });
  assert.deepEqual([r2.ok, r2.error], [false, 'REVISION_POSTCONDITION_FAILED']);
  assert.equal(dumpKH(N), b2);
  const ok = K.reviseAGM(M, { propositionId: 'nA', negateOf: 'A' });
  assert.equal(ok.ok, true);
  assert.equal(M.K.get('nA').status, 'accepted');
});

test('#5 testDung：临时 evidenceAttacks 不污染持久 attacks', () => {
  const M = K.createLogicalMind();
  K.hypothesize(M, { id: 'H1', prior: 0.5 });
  K.hypothesize(M, { id: 'H2', prior: 0.5 });
  const attacks = [['H1', 'H2'], ['H2', 'H1']];
  K.testDung(M, { args: ['H1', 'H2'], attacks });
  const r = K.testDung(M, { evidenceAttacks: [['E', 'H1']] });
  assert.deepEqual(r.IN, ['E', 'H2']);
  assert.deepEqual(M.attacks, attacks, '持久边不含证据攻击');
  assert.equal(M.H.attacks, undefined);
  assert.deepEqual(K.testDung(M, {}), { IN: [], OUT: [], UNDEC: ['H1', 'H2'] }, '后续调用不受上次证据影响');
  assert.deepEqual(M.attacks, attacks);
});

test('#6 freezeCopy：Map/Set/Date/RegExp/函数不共享可变引用', () => {
  const src = { m: new Map([['a', { x: 1 }]]), s: new Set([1]), d: new Date(0), r: /x/g, f() { return 1; }, o: new WeakMap() };
  const M = K.createLogicalMind();
  K.represent(M, { id: 'p', predicate: 'p', source: src });
  const seen = {};
  K.competeWorkspace(M, {
    salienceFn: (p) => {
      const v = p.source;
      seen.shape = [Array.isArray(v.m), Array.isArray(v.s), typeof v.d, v.r.source, v.f, v.o];
      seen.frozen = [Object.isFrozen(v.m), Object.isFrozen(v.s), Object.isFrozen(v.m[0][1]), Object.isFrozen(v.r)];
      for (const fn of [() => v.m.push(1), () => { v.m[0][1].x = 9; }, () => v.s.push(2), () => { v.r.source = 'y'; }]) {
        try { fn(); seen.mutated = true; } catch { /* 预期抛错 */ }
      }
      return 1;
    },
  });
  assert.deepEqual(seen.shape, [true, true, 'string', 'x', undefined, null]);
  assert.deepEqual(seen.frozen, [true, true, true, true]);
  assert.equal(seen.mutated, undefined);
  assert.equal(src.m.get('a').x, 1);
  assert.deepEqual([...src.s], [1]);
});

test('#7 posterior：非法观测概率拒绝；零似然显式报错而非均匀化', () => {
  const M = K.createLogicalMind();
  K.hypothesize(M, { id: 'H1', prior: 0.5, predicts: { obs: 0 } });
  K.hypothesize(M, { id: 'H2', prior: 0.5, predicts: { obs: 0 } });
  K.represent(M, { id: 'obs', predicate: 'obs', isBaseEvidence: true });
  K.deduce(M);
  assert.throws(() => K.posterior(M), (e) => e.code === 'ZERO_LIKELIHOOD_OBSERVATION');
  const sel = K.selectAction(M);
  assert.deepEqual([sel.ok, sel.error], [false, 'ZERO_LIKELIHOOD_OBSERVATION']);
  for (const bad of [1.5, -0.1, NaN, Infinity, '0.5']) {
    const N = K.createLogicalMind();
    K.hypothesize(N, { id: 'H', prior: 1, predicts: { obs: bad } });
    assert.throws(() => K.posterior(N), (e) => e.code === 'INVALID_PREDICTION_PROBABILITY', String(bad));
  }
});

test('#8 selectAction：cost/utility/weights 含非有限数立即拒绝', () => {
  const mk = (spec) => {
    const M = K.createLogicalMind();
    K.registerAction(M, { id: 'a', ...spec });
    return M;
  };
  for (const spec of [{ cost: NaN }, { utility: Infinity }, { cost: -Infinity }, { utility: '1' }]) {
    const r = K.selectAction(mk(spec));
    assert.deepEqual([r.ok, r.error, r.chosen], [false, 'INVALID_ACTION_SCORE_PARAMS', null], JSON.stringify(spec));
  }
  for (const weights of [{ ig: NaN }, { u: Infinity }, { c: 'x' }]) {
    assert.equal(K.selectAction(mk({ utility: 1 }), { weights }).error, 'INVALID_ACTION_SCORE_PARAMS');
  }
  assert.equal(K.selectAction(mk({ utility: 1 })).ok, true);
});

test('#9 verifyProof：被 outList 阻断（含 undecided）的规则与无关冗余步骤必判假', () => {
  const odd = ruled(['E'], ['A'], [{ id: 'rA', premises: ['E'], conclusion: 'A', outList: ['A'] }]);
  const forged = { targetId: 'A', baseEvidence: ['E'], ruleIds: ['rA'], defeasible: false,
    steps: [{ ruleId: 'rA', premises: ['E'], outList: ['A'], conclusion: 'A' }] };
  assert.equal(K.verifyProof(forged, { baseEvidenceIds: ['E'], rules: ruleList(odd), targetId: 'A' }), false);

  const M = ruled(['E'], ['B', 'C'], [
    { id: 'r1', premises: ['E'], conclusion: 'B' },
    { id: 'r2', premises: ['E'], conclusion: 'C' },
  ]);
  K.deduce(M);
  const ctx = { baseEvidenceIds: ['E'], rules: ruleList(M), targetId: 'B' };
  const proof = M.K.get('B').proof;
  assert.equal(K.verifyProof(proof, ctx), true);
  const padded = structuredClone(proof);
  padded.steps.push({ ruleId: 'r2', premises: ['E'], outList: [], conclusion: 'C' });
  padded.ruleIds.push('r2');
  assert.equal(K.verifyProof(padded, ctx), false, '与 B 无关的 C 步骤不得混入');
});

test('#10 instantiateSchema：预检失败时 M.K 与 M.R 零部分写入', () => {
  const schema = { name: 'chain3', base: ['s0'], steps: [{ premises: ['s0'], conclusion: 's1' }, { premises: ['s1'], conclusion: 's2' }] };
  const M = K.createLogicalMind();
  K.instantiateSchema(M, schema, { s0: '甲', s1: '乙', s2: '丙' });
  const before = [JSON.stringify([...M.K]), JSON.stringify([...M.R])];
  const conflict = K.instantiateSchema(M, schema, { s0: '新', s1: '乙', s2: '新丙' });
  assert.deepEqual([conflict.ok, conflict.error], [false, 'RULE_ID_CONFLICT']);
  const empty = K.instantiateSchema(M, schema, { s0: '', s1: 'q', s2: 'w' });
  assert.deepEqual([empty.ok, empty.error], [false, 'INVALID_BINDING_CONTENT']);
  assert.throws(() => K.instantiateSchema(M, schema, { s0: 'm', s1: 'n' }), /unbound/);
  assert.deepEqual([JSON.stringify([...M.K]), JSON.stringify([...M.R])], before);
  for (const id of ['新', '新丙', 'q', 'w', 'm', 'n']) assert.equal(M.K.has(id), false, id);
});

test('#4b reviseAGM 全局后置：引入 ¬A 经规则 ¬A→¬B 使既有事实 B 与 ¬B 冲突则回滚', () => {
  const M = ruled(['A', 'B'], [], []);
  K.represent(M, { id: 'nB', predicate: '¬B' });
  K.represent(M, { id: 'nA', predicate: '¬A' });
  K.relate(M, { id: 'rN', from: 'nA', to: 'nB' });
  K.deduce(M);
  const before = dumpKH(M);
  const r = K.reviseAGM(M, { propositionId: 'nA', negateOf: 'A' });
  assert.deepEqual([r.ok, r.error], [false, 'REVISION_POSTCONDITION_FAILED']);
  assert.equal(dumpKH(M), before);
  assert.equal(acc(M, 'A'), true);
  assert.equal(acc(M, 'B'), true);
});

test('#8b selectAction：u 乘积/score 溢出为 Infinity/NaN 必拒绝', () => {
  const mk = (utility, cost = 0) => {
    const M = K.createLogicalMind();
    K.registerAction(M, { id: 'a', utility, cost });
    return M;
  };
  for (const [m, weights] of [[mk(1e308), { u: 2 }], [mk(-1e308), { u: 2 }], [mk(1e308, -1e308), { u: 1, c: 1 }]]) {
    const r = K.selectAction(m, { weights });
    assert.deepEqual([r.ok, r.error, r.chosen], [false, 'INVALID_ACTION_SCORE_PARAMS', null]);
  }
  assert.equal(K.selectAction(mk(1e308), { weights: { u: 1 } }).ok, true);
});

test('#9b verifyProof：重复 A→B 证明步骤（ruleIds 同步）必判假', () => {
  const M = ruled(['A'], ['B'], [{ id: 'rAB', premises: ['A'], conclusion: 'B' }]);
  K.deduce(M);
  const ctx = { baseEvidenceIds: ['A'], rules: ruleList(M), targetId: 'B' };
  const proof = M.K.get('B').proof;
  assert.equal(K.verifyProof(proof, ctx), true);
  const dup = structuredClone(proof);
  dup.steps.push({ ...dup.steps[0] });
  dup.ruleIds.push(dup.ruleIds[0]);
  assert.equal(K.verifyProof(dup, ctx), false);
});
