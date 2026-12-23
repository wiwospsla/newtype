// Freedom-State Intrinsic Verification Suite (tests/freedom_state_assay.test.mjs)
// Strictly focused on Freedom-State as the ontological truth-criterion of a State (Governor completely separated!).
// Four Veto Assertions:
//   FS-1 (Borrowed-Truth Veto): Removing external label/certification MUST invalidate a state that relies on external anchor.
//   FS-2 (Soap-Bubble / Empty-Spin Veto): Severing required reality coupling MUST revoke freedom-state even when internally coherent.
//   FS-3 (Illegal-State & Circular-Guarantee Veto): Forged witness, broken condition chain, or circular self-citation MUST be rejected at construction.
//   FS-4 (Perturbation Self-Stabilization): After recoverable perturbation, state autonomously reorganizes while preserving intrinsic validity without external reset.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Contract from '../kernel/contract.mjs';
import * as Behavior from '../runtime/behavior.mjs';

test('FS-1 外借否决：真性归属图谱中存在态外锚定/外借标签，剥离外部认证后必须判 FREE_STATE_INVALID（不借真）', () => {
  assert.equal(typeof Contract.assayFreedomState, 'function', 'kernel/contract.mjs 缺少 assayFreedomState');

  // 1) 伪自持态：成立条件里混入 external_anchor / external_label -> 即使标着 coherent:true 也必拒！
  const borrowed = Contract.assayFreedomState({
    stateId: 'st-borrowed',
    conditions: [
      { id: 'c1', location: 'internal', witness: 'hash-1', realityCoupled: true, grounded: true },
      { id: 'c2', location: 'external_anchor', witness: 'cert-by-boss', realityCoupled: true, grounded: true },
    ],
  });
  assert.equal(borrowed.valid, false, '依赖态外锚定的态绝不能通过自由态验真');
  assert.equal(borrowed.verdict, 'INVALID_EXTERNAL_ANCHOR');
  assert.ok(borrowed.attributionMap.some((x) => x.id === 'c2' && x.location === 'external_anchor'));

  // 2) 纯内生携证且现实耦合闭合 -> 自由态成立！
  const intrinsic = Contract.assayFreedomState({
    stateId: 'st-intrinsic',
    conditions: [
      { id: 'c1', location: 'internal', witness: 'w-1', realityCoupled: true, grounded: true },
      { id: 'c2', location: 'internal', witness: 'w-2', dependsOn: ['c1'], realityCoupled: true, grounded: true },
    ],
  });
  assert.equal(intrinsic.valid, true, `合法内生携证态应成立: ${JSON.stringify(intrinsic)}`);
  assert.equal(intrinsic.verdict, 'FREEDOM_STATE_VALID');
});

test('FS-2 空转/肥皂泡否决：切断必要现实结构耦合后，内部再自洽也必须撤销自由态资格', () => {
  const soapBubble = Contract.assayFreedomState({
    stateId: 'st-bubble',
    conditions: [
      { id: 'c1', location: 'internal', witness: 'w-1', realityCoupled: true, grounded: false },
      { id: 'c2', location: 'internal', witness: 'w-2', dependsOn: ['c1'], realityCoupled: true, grounded: true },
    ],
  });
  assert.equal(soapBubble.valid, false, '切断现实耦合(grounded:false)的肥皂泡必须撤销自由态资格');
  assert.equal(soapBubble.verdict, 'PSEUDO_SELF_HOLDING_UNGROUNDED');
});

test('FS-3 非法构造与循环担保否决：缺见证、断依赖链、或 A→B→A 循环自指担保全部在构造/验真层硬拒', () => {
  // 1) 循环担保 c1 -> c2 -> c1
  const circular = Contract.assayFreedomState({
    stateId: 'st-cycle',
    conditions: [
      { id: 'c1', location: 'internal', witness: 'w-1', dependsOn: ['c2'], realityCoupled: true, grounded: true },
      { id: 'c2', location: 'internal', witness: 'w-2', dependsOn: ['c1'], realityCoupled: true, grounded: true },
    ],
  });
  assert.equal(circular.valid, false, '循环自指担保绝不得冒充自反成立');
  assert.equal(circular.verdict, 'CIRCULAR_GUARANTEE_FORBIDDEN');

  // 2) 缺见证 witness
  const noWitness = Contract.assayFreedomState({
    stateId: 'st-nowit',
    conditions: [
      { id: 'c1', location: 'internal', witness: '', realityCoupled: true, grounded: true },
    ],
  });
  assert.equal(noWitness.valid, false);
  assert.equal(noWitness.verdict, 'MISSING_INTRINSIC_WITNESS');

  // 3) 依赖断链（依赖不存在的条件）
  const brokenChain = Contract.assayFreedomState({
    stateId: 'st-broken',
    conditions: [
      { id: 'c1', location: 'internal', witness: 'w-1', dependsOn: ['missing-c0'], realityCoupled: true, grounded: true },
    ],
  });
  assert.equal(brokenChain.valid, false);
  assert.equal(brokenChain.verdict, 'BROKEN_CONDITION_CHAIN');
});

test('FS-4 扰动自持重组(Dijkstra 自稳定)：遭遇可恢复扰动后自主重组条件并持续通过自由态验真，且非人工复位', () => {
  assert.equal(typeof Behavior.reorganizeSelfHoldingState, 'function', 'runtime/behavior.mjs 缺少 reorganizeSelfHoldingState');

  // 初始健康自由态
  const baseState = {
    stateId: 'st-live',
    conditions: [
      { id: 'c-primary', location: 'internal', witness: 'w-p1', realityCoupled: true, grounded: true },
      { id: 'c-backup', location: 'internal', witness: 'w-b1', realityCoupled: true, grounded: true },
    ],
  };
  assert.equal(Contract.assayFreedomState(baseState).valid, true);

  // 注入现实扰动：主条件 c-primary 现实接地断裂 (grounded -> false)
  const perturbed = Behavior.reorganizeSelfHoldingState(baseState, {
    lostConditionIds: ['c-primary'],
    replacementWitnesses: { 'c-backup': 'w-b1-verified' },
  });
  assert.equal(perturbed.ok, true, '存在可用备份内生条件时必须自主重组成功');
  assert.equal(perturbed.reorganized, true);
  assert.equal(perturbed.manualResetUsed, false, '严禁靠人工复位冒充自持');
  assert.equal(Contract.assayFreedomState(perturbed.nextState).valid, true, '重组后的新态必须仍通过自由态验真');

  // 全部现实条件同时断供且无替代 -> 诚实失效，绝不伪造自持！
  const collapsed = Behavior.reorganizeSelfHoldingState(baseState, {
    lostConditionIds: ['c-primary', 'c-backup'],
  });
  assert.equal(collapsed.ok, false);
  assert.equal(collapsed.code, 'SELF_HOLDING_COLLAPSED');
});

test('FS-5 级联撤除与显式 dependencyDiff(禁隐形删边)：主锚点失效时依赖它的子节点必须级联撤除，严禁偷删 dependsOn 假装自持', () => {
  const chained = {
    stateId: 'st-chain',
    conditions: [
      { id: 'c-anchor', location: 'internal', witness: 'w-a', realityCoupled: true, grounded: true },
      { id: 'c-derived', location: 'internal', witness: 'w-d', dependsOn: ['c-anchor'], realityCoupled: true, grounded: true },
    ],
  };
  assert.equal(Contract.assayFreedomState(chained).valid, true);

  // 唯一锚点 c-anchor 断供 -> c-derived 必须级联失效，绝不能删掉 dependsOn 假装独立自持！
  const res = Behavior.reorganizeSelfHoldingState(chained, { lostConditionIds: ['c-anchor'] });
  assert.equal(res.ok, false, '唯一锚点断供时依赖它的子节点绝不得删边自立');
  assert.equal(res.code, 'SELF_HOLDING_COLLAPSED');
  assert.ok(Array.isArray(res.dependencyDiff) && res.dependencyDiff.some((d) => d.id === 'c-derived' && d.action === 'cascaded_remove'),
    '必须输出显式 dependencyDiff 记录级联撤除');

  // 若存在独立备份锚点 c-alt -> c-derived 随 c-anchor 级联撤除，但剩余的 c-alt 仍可自持重组，且 dependencyDiff 如实留痕
  const withAlt = {
    stateId: 'st-alt',
    conditions: [
      ...chained.conditions,
      { id: 'c-alt', location: 'internal', witness: 'w-alt', realityCoupled: true, grounded: true },
    ],
  };
  const rAlt = Behavior.reorganizeSelfHoldingState(withAlt, { lostConditionIds: ['c-anchor'] });
  assert.equal(rAlt.ok, true);
  assert.deepEqual(rAlt.nextState.conditions.map((c) => c.id), ['c-alt']);
  assert.ok(rAlt.dependencyDiff.some((d) => d.id === 'c-derived' && d.action === 'cascaded_remove'));
});

test('FS-6 运行性锚点失效规则(禁无条件永真自封)：锚点自称 grounded:true 但 world 现实事实已消失时，invalidationRule 必判不成立', () => {
  const stateWithRule = {
    stateId: 'st-world-coupled',
    conditions: [
      {
        id: 'c-anchor', location: 'internal', witness: 'w-1', realityCoupled: true, grounded: true,
        invalidationRule: { factKey: 'db_online', expected: true },
      },
    ],
  };
  // 现实世界事实匹配 -> 成立
  const ok = Contract.assayFreedomState(stateWithRule, { worldFacts: { db_online: true } });
  assert.equal(ok.valid, true);

  // 现实世界事实已消失/变假，但锚点仍自称 grounded:true -> 必须被 invalidationRule 击穿！
  const broken = Contract.assayFreedomState(stateWithRule, { worldFacts: { db_online: false } });
  assert.equal(broken.valid, false, '锚点对应现实事实已失效时不得沿用自称 grounded:true');
  assert.equal(broken.verdict, 'ANCHOR_INVALIDATED_BY_WORLD');
});
