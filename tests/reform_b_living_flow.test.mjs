// Reform B Blue-Team Falsification Suite: Living Flow, Multi-Scale Will Branching & Feedback Efficacy
// Verifies:
//   RB-1: Dual-track Will Branching (referential + task track) & Structured Concurrency Reclaim:
//         revoking a branch under root intent IMMEDIATELY blocks further extension/renewal even with high local KPI!
//   RB-2: Lateral Resistance Blackboard (Stigmergy): sibling branches share reality resistances directly without central relay.
//   RB-3: Feedback -> Routing Efficacy: evaluateRoute consumes real historical outcomes so repeated failure repels & repeated success wins!
//   RB-4: Feedback -> Action Efficacy: enforceReplan blocks unchanged stale action after REPLAN/gather_evidence advice.
//   RB-5: Dual-Loop Decoupling (Tool Swap Without Distorting Will Flow): swapping tool A -> tool B on force deviation keeps rootGoal & flow intact.
//   RB-6: Facade Feedback Loop: recordRouteOutcome flips evaluateRoute choice; runTask with prevAction under five-hearts intervention blocks stale action.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as FT from '../kernel/fractal_tree.mjs';
import * as FH from '../runtime/facade_helpers.mjs';
import * as B from '../runtime/behavior.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-rb-'));

test('RB-1 意志侧面双轨分流 + 反官僚一票否决：撤销根意志需求后，高KPI分支立即禁止续租/派生且自动回收', () => {
  const t0 = FT.createFractalTree({ rootGoal: 'build_shop_app', gate: ['read', 'local_write'] });
  const b1 = FT.extendBranch(t0, {
    id: 'br-urgent-focused', parentId: 'root', rootGoal: 'build_shop_app', gate: ['read', 'local_write'],
    scaleAspect: { time: 'urgent', precision: 'focused', risk: 'backup' },
    whyIndependent: 'isolate_fast_probe',
    reconvergeAt: Date.now() + 60_000,
    retireWhen: 'root_intent_changed',
  });
  assert.equal(b1.ok, true);
  const node = b1.tree.nodes['br-urgent-focused'];
  assert.equal(node.rootIntentRef, 'build_shop_app', '分支必须携带不可覆盖的指涉态 rootIntentRef');
  assert.deepEqual(node.scaleAspect, { time: 'urgent', precision: 'focused', risk: 'backup' });
  assert.equal(node.whyIndependent, 'isolate_fast_probe');

  // 撤销该分支（哪怕它局部 KPI 极高！）-> 必须立刻失效且禁止继续派生子分支或续租
  assert.equal(typeof FT.revokeBranch, 'function', 'fractal_tree.mjs 缺少 revokeBranch');
  const rev = FT.revokeBranch(b1.tree, 'br-urgent-focused', { reason: 'root_no_longer_needs_it', localKpi: 99.9 });
  assert.equal(rev.ok, true);
  assert.equal(FT.listActiveBranches(rev.tree).includes('br-urgent-focused'), false, '已撤销分支不得留在活跃列表');

  const zombieChild = FT.extendBranch(rev.tree, {
    id: 'br-zombie-child', parentId: 'br-urgent-focused', rootGoal: 'build_shop_app', gate: ['read'],
  });
  assert.equal(zombieChild.ok, false, '失效分支绝不能继续派生僵尸子分支');
  assert.equal(zombieChild.code, 'BRANCH_REVOKED');
});

test('RB-2 横向现实阻力黑板(Stigmergy)：兄弟分支直接共享阻力与已证事实，不经中心官僚转述', () => {
  const t0 = FT.createFractalTree({ rootGoal: 'sync_data', gate: ['read'] });
  const t1 = FT.extendBranch(t0, { id: 'br-A', parentId: 'root', rootGoal: 'sync_data', gate: ['read'] }).tree;
  const t2 = FT.extendBranch(t1, { id: 'br-B', parentId: 'root', rootGoal: 'sync_data', gate: ['read'] }).tree;

  assert.equal(typeof FT.postResistance, 'function', 'fractal_tree.mjs 缺少 postResistance');
  assert.equal(typeof FT.readResistances, 'function', 'fractal_tree.mjs 缺少 readResistances');

  const p = FT.postResistance(t2, {
    fromBranch: 'br-A', kind: 'RATE_LIMIT', detail: 'upstream_429', evidenceRef: 'ev-429',
  });
  assert.equal(p.ok, true);
  const seenByB = FT.readResistances(p.tree, { excludeBranch: 'br-B' });
  assert.equal(seenByB.length, 1);
  assert.equal(seenByB[0].fromBranch, 'br-A');
  assert.equal(seenByB[0].kind, 'RATE_LIMIT');
});

test('RB-3 反馈→选路真实生效：历史真实成败必须改变 evaluateRoute 下一轮的实际选路（对照组证伪静态写死）', () => {
  // 对照组 1：无历史反馈时，A1_FRAME 在 understand 视角下领先
  const base = FH.evaluateRoute({ viewpoint: 'understand' });
  const defaultWinner = base.chosen;
  assert.equal(defaultWinner, 'A1_FRAME');

  // 对照组 2：A1_FRAME 连续真实失败 3 次，A2_COMPILE 连续真实成功 3 次 -> 下一轮选路必须真实切换！
  const otherId = 'A2_COMPILE';
  const adapted = FH.evaluateRoute({
    viewpoint: 'understand',
    historyOutcomes: [
      { routeId: defaultWinner, ok: false },
      { routeId: defaultWinner, ok: false },
      { routeId: defaultWinner, ok: false },
      { routeId: otherId, ok: true },
      { routeId: otherId, ok: true },
      { routeId: otherId, ok: true },
    ],
  });
  assert.equal(adapted.chosen, otherId, `历史真实失败后应切换路线到 ${otherId}，实际仍选 ${adapted.chosen}`);
});

test('RB-4 反馈→动作真实生效：REPLAN / gather_evidence 建议后若原动作未改，enforceReplan 必须硬拦截 STALE_ACTION_AFTER_REPLAN', () => {
  assert.equal(typeof B.enforceReplan, 'function', 'behavior.mjs 缺少 enforceReplan');
  const blocked = B.enforceReplan({
    advisedAction: 'gather_evidence',
    prevAction: 'write_file',
    nextAction: 'write_file',
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'STALE_ACTION_AFTER_REPLAN');

  const ok = B.enforceReplan({
    advisedAction: 'gather_evidence',
    prevAction: 'write_file',
    nextAction: 'gather_evidence',
  });
  assert.equal(ok.ok, true);
});

test('RB-5 双回路解耦·换手不断流：工具 A 发生力偏差被拒后无缝切工具 B，根意志与表达流保持完整不断裂', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    // 1) 工具 A（禁忌/越界力偏差）被 L3 快回路精准拦截
    const toolA = facade.runTask({
      projectId: 'p-swap', subjectId: 'u1', receiptId: 'sw-1', branchId: 'b-toolA',
      goal: 'deliver_report',
      action: { capability: 'read', target: 'rm_rf', reversibility: 'R0' },
      lensPatch: { draft: 'bad' },
    });
    assert.equal(toolA.ok, false);
    assert.equal(toolA.failedStage, 'gate');
    // 快回路拦截工具偏差不得污染/降级主链 commit
    assert.equal(facade.getScorecardBoard().commit.status, 'ACTIVE');

    // 2) 同一意志流无缝切工具 B（合法工具）-> 立即成功，根意志未变、零重新申请意志！
    const toolB = facade.runTask({
      projectId: 'p-swap', subjectId: 'u1', receiptId: 'sw-2', branchId: 'b-toolB',
      goal: 'deliver_report',
      action: { capability: 'read', target: 'safe_report', reversibility: 'R0' },
      lensPatch: { draft: 'good' },
    });
    assert.equal(toolB.ok, true);
    assert.equal(facade.getProjectSnapshot('p-swap').revision, 1);
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('RB-6 facade 反馈闭环：recordRouteOutcome 改变 evaluateRoute 选路；runTask 带 prevAction 触发 STALE_ACTION_AFTER_REPLAN', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    // 1) facade.recordRouteOutcome 落账的历史成败必须真实改变 facade.evaluateRoute 的下一轮选路
    assert.equal(facade.evaluateRoute({ viewpoint: 'understand' }).chosen, 'A1_FRAME');
    for (let i = 0; i < 3; i++) {
      const fail = facade.recordRouteOutcome({ routeId: 'A1_FRAME', ok: false });
      const win = facade.recordRouteOutcome({ routeId: 'A2_COMPILE', ok: true });
      assert.equal(fail.ok, true);
      assert.equal(win.ok, true);
    }
    const after = facade.evaluateRoute({ viewpoint: 'understand' });
    assert.equal(after.chosen, 'A2_COMPILE', `facade 反馈落账后应切换路线，实际仍选 ${after.chosen}`);

    // 2) 治理轨迹写满重复 BLOCK 判决 -> 五心自省介入(gather_evidence) -> 未改旧动作被硬拦截
    for (let i = 0; i < 3; i++) {
      facade.observeProxyExchange({ projectId: 'p-rb6', mode: 'json', toolProposals: ['write_file'], verdict: 'BLOCK' });
    }
    const blocked = facade.runTask({
      projectId: 'p-rb6', subjectId: 'u1', receiptId: 'rb6-1', branchId: 'b-rb6',
      goal: 'deliver_report', prevAction: 'write_file',
      action: { capability: 'read', target: 'write_file', reversibility: 'R0' },
      lensPatch: { draft: 'stale' },
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'STALE_ACTION_AFTER_REPLAN');
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
