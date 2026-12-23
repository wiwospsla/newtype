import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scheduleOperators } from '../kernel/scheduler.mjs';
import * as S from '../dims/S.mjs';
import * as C from '../dims/C.mjs';
import * as G from '../dims/G.mjs';

test('M2BC-1 dims/P.mjs：显式 5D 极性表 + 缺 C 强制进 needConfirm + 绝不加总换算', async () => {
  const P = await import('../dims/P.mjs');
  assert.deepEqual(P.PARETO_DIRECTIONS, { P: 'max', C: 'max', O: 'min', L: 'max', I: 'min' });
  assert.ok(P.P_META && P.P_META.propertySeed === 20261215);

  const grad = P.computePotentialGradient({ target: { x: 10, y: 0 }, current: { x: 4, y: 0 } });
  assert.equal(grad.ok, true);
  assert.equal(grad.distance, 6);

  const res = P.paretoFrontier5D([
    { id: 'best_low_cost', P: 0.9, C: 0.9, O: 0.1, L: 0.9, I: 0.1 },
    { id: 'dominated_high_cost', P: 0.8, C: 0.8, O: 0.5, L: 0.7, I: 0.5 },
    { id: 'low_confirm', P: 1.0, C: 0.3, O: 0.0, L: 1.0, I: 0.0 },
    { id: 'missing_C', P: 0.95, O: 0.1, L: 0.9, I: 0.1 },
    { id: 'unknown_L', P: 0.7, C: 0.8, O: 0.3, L: 'UNKNOWN', I: 0.3 },
  ]);
  assert.deepEqual(res.needConfirm.map((x) => x.id).sort(), ['low_confirm', 'missing_C']);
  assert.equal(res.frontier.some((x) => x.id === 'best_low_cost'), true);
  assert.equal(res.frontier.some((x) => x.id === 'dominated_high_cost'), false);
  assert.equal(res.frontier.some((x) => x.id === 'unknown_L'), true, '缺维 UNKNOWN 不可被支配淘汰');
});

test('M2BC-2 dims/O.mjs：Exner 河床演化 + 雷诺数 Re 严格拒 damping<=0 + 转移表预测误差对账', async () => {
  const O = await import('../dims/O.mjs');
  assert.equal(O.computeReynolds({ driveI: 1, inertia: 2, damping: 0, criticalRe: 2 }).code, 'INVALID_DAMPING');
  assert.equal(O.computeReynolds({ driveI: 1, inertia: 2, damping: -1, criticalRe: 2 }).code, 'INVALID_DAMPING');
  const lam = O.computeReynolds({ driveI: 0.5, inertia: 1, damping: 1, criticalRe: 2 });
  const turb = O.computeReynolds({ driveI: 1.5, inertia: 2, damping: 1, criticalRe: 2 });
  assert.equal(lam.ok && lam.regime === 'LAMINAR', true);
  assert.equal(turb.ok && turb.regime === 'TURBULENT', true);

  const tm = O.createTransitionModel();
  O.predictTransition(tm, 's0', 'a1', 's1');
  const rec = O.reconcileTransition(tm, 's0', 'a1', 's2');
  assert.equal(rec.ok, true);
  assert.equal(rec.matched, false, '真实后态与预测不符必须检出预测误差');
  assert.equal(rec.updatedPredictedPost, 's2');
});

test('M2BC-3 dims/L.mjs：Sheaf 胶合冲突/无重叠 UNCERTAIN + 可塑性导管拒负 dt 与权重钳制 + 可达性', async () => {
  const L = await import('../dims/L.mjs');
  const conflict = L.checkSheafGlue([{ id: 'u', values: { mode: 'local' } }, { id: 'e', values: { mode: 'cloud' } }]);
  assert.equal(conflict.verdict, 'CONFLICT');
  const uncert = L.checkSheafGlue([{ id: 'u', values: { a: 1 } }, { id: 'e', values: { b: 2 } }]);
  assert.equal(uncert.verdict, 'UNCERTAIN');
  const okGlue = L.checkSheafGlue([{ id: 'u', values: { mode: 'local', a: 1 } }, { id: 'e', values: { mode: 'local', b: 2 } }]);
  assert.equal(okGlue.verdict, 'CONSISTENT');

  const g = L.createConduitGraph({ minW: 0.1, maxW: 1.0 });
  L.addConduitEdge(g, { id: 'e1', from: 'A', to: 'B', weight: 0.5, trace: 1.0 });
  assert.equal(L.applyConduitPlasticity(g, { edgeId: 'e1', dt: -5, reward: 1 }).code, 'INVALID_DT');
  const up = L.applyConduitPlasticity(g, { edgeId: 'e1', dt: 10, tau: 10, reward: 5 });
  assert.equal(up.ok, true);
  assert.ok(up.weight <= 1.0 && up.weight >= 0.1, '边权必须受硬边界钳制');

  const reach = L.analyzeReachability({ A: ['B'], B: ['C'], C: [] }, 'A', 'C');
  assert.equal(reach.reachable, true);
  assert.equal(reach.pathCount >= 1, true);
});

test('M2BC-4 dims/I.mjs：ECAN 焦点容量守恒 + 两阶段延迟奖励 UCB（未知 decisionId / 已结算 / 重复 receiptId 拒收）', async () => {
  const I = await import('../dims/I.mjs');
  const bank = I.createAttentionBank({ capacity: 2 });
  I.allocateAttention(bank, 'n1', 10);
  I.allocateAttention(bank, 'n2', 20);
  I.allocateAttention(bank, 'n3', 30);
  assert.ok(bank.focus.length <= 2, '焦点容量不得超限');
  assert.deepEqual(bank.focus, ['n3', 'n2']);

  const ucb = I.createDelayedUcb();
  const pick = I.chooseAction(ucb, { contextBucket: 'save_audit', actions: ['A1', 'A2'] });
  assert.equal(pick.ok, true);
  assert.ok(pick.decisionId);
  assert.equal(I.settleDelayedReward(ucb, { decisionId: 'ghost-id', receiptId: 'r0', reward: 1 }).code, 'UNKNOWN_DECISION_ID');
  const s1 = I.settleDelayedReward(ucb, { decisionId: pick.decisionId, receiptId: 'rcpt-u1', reward: 1 });
  assert.equal(s1.ok, true);
  assert.equal(I.settleDelayedReward(ucb, { decisionId: pick.decisionId, receiptId: 'rcpt-u2', reward: 1 }).code, 'DECISION_ALREADY_SETTLED');
  const pick2 = I.chooseAction(ucb, { contextBucket: 'save_audit', actions: ['A1', 'A2'] });
  assert.equal(I.settleDelayedReward(ucb, { decisionId: pick2.decisionId, receiptId: 'rcpt-u1', reward: 1 }).code, 'REPLAYED_REWARD_RECEIPT');
});

test('M2BC-5 dims/E.mjs & dims/T.mjs：同源双账守恒 + 缺 coord/subjectId 显式报错 + 全部 9 维算子逆序自动拓扑', async () => {
  const E = await import('../dims/E.mjs');
  const T = await import('../dims/T.mjs');
  const P = await import('../dims/P.mjs');
  const O = await import('../dims/O.mjs');
  const L = await import('../dims/L.mjs');
  const I = await import('../dims/I.mjs');

  const badEvents = [{ eventId: 'e1', coord: 'z1' }]; // missing subjectId
  assert.equal(E.projectEulerFromEvents(badEvents).code, 'MALFORMED_JOURNAL_EVENT');
  assert.equal(T.projectLagrangeFromEvents(badEvents).code, 'MALFORMED_JOURNAL_EVENT');

  const events = [
    { eventId: 'e1', coord: 'zone:save', subjectId: 'sub-A', value: 1 },
    { eventId: 'e2', coord: 'zone:save', subjectId: 'sub-B', value: 2 },
    { eventId: 'e3', coord: 'zone:net', subjectId: 'sub-A', value: 3 },
  ];
  const euler = E.projectEulerFromEvents(events);
  const lag = T.projectLagrangeFromEvents(events);
  const check = T.verifyETConservation(euler, lag, events);
  assert.equal(check.ok, true);
  assert.equal(euler.totalEvents, 3);
  assert.equal(lag.totalSteps, 3);

  // 全部 9 个物理维度算子逆序输入 -> scheduler 自动按读写契约排出合法无环拓扑
  const all9 = [
    T.asTOperator(), E.asEOperator(), I.asIOperator(), O.asOOperator(),
    P.asPOperator(), L.asLOperator(), G.asGOperator(), C.asCOperator(), S.asSOperator(),
  ];
  const plan = scheduleOperators(all9);
  assert.equal(plan.ok, true, JSON.stringify(plan));
  assert.equal(plan.order.length, 9);
  const idx = (id) => plan.order.findIndex((x) => x.id === id);
  assert.ok(idx('dim-S') < idx('dim-C') && idx('dim-C') < idx('dim-P') && idx('dim-P') < idx('dim-O') && idx('dim-O') < idx('dim-I'));
  assert.ok(idx('dim-S') < idx('dim-L') && idx('dim-L') < idx('dim-I'));
  assert.ok(idx('dim-C') < idx('dim-G') && idx('dim-G') < idx('dim-E') && idx('dim-G') < idx('dim-T'));
});
