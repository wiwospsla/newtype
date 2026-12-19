// Anti-Collapse & Living-Body Integration Suite (tests/mode_switching_and_living_body.test.mjs)
// Turns today's exact lessons into executable code invariants + activates the Living Body (Exploration + Learning + Lateral Resistance):
//   MB-1: Explicit 5-Mode State Machine & Frozen Intent Frame in runtime/sop_machine.mjs:
//         SUSPEND -> EXPLORE -> COMMIT -> AUDIT -> REFLECT; cannot enter COMMIT without frozen Intent Frame;
//         mutating constraints during COMMIT is hard-blocked (CONSTRAINT_MUTATION_FORBIDDEN) and requires escalating back to SUSPEND!
//   MB-2: Zero-Orphan Production Wiring of Today's 5 Living-Body Functions in runtime/facade.mjs:
//         facade.postBranchResistance / facade.readBranchResistances / facade.revokeProjectBranch /
//         facade.assayProjectFreedom / facade.reorganizeProjectFreedom all operate on real project state (zero isolated test-only orphans!).
//   MB-3: Real Living-Body Exploration (mode:'explore' is no longer a dry gate check!):
//         explore evaluates multi-candidate routes (consuming real route history + recalled learning skills + lateral resistances),
//         returns candidate alternatives & recalledSkills & resistances, while STILL proving zero side effects on journal/tokens!
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as SOP from '../runtime/sop_machine.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { signJournalReward } from '../runtime/learning.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-mb-'));

test('MB-1 五态切换与外置冻结 Intent Frame(sop_machine)：无冻结 Frame 禁入 COMMIT，执行期禁改约束须提权回 SUSPEND', () => {
  assert.equal(typeof SOP.createCognitiveModeMachine, 'function', 'runtime/sop_machine.mjs 缺少 createCognitiveModeMachine');
  const cm = SOP.createCognitiveModeMachine();
  assert.equal(cm.state().mode, 'SUSPEND');

  // 1) 未冻结 Intent Frame 试图跳进 COMMIT -> 硬拒！
  const badJump = cm.transition('COMMIT');
  assert.equal(badJump.ok, false);
  assert.equal(badJump.code, 'INTENT_FRAME_REQUIRED');

  // 2) 在 SUSPEND 态冻结 Intent Frame -> 合法切到 EXPLORE -> COMMIT
  const fr = cm.freezeIntentFrame({
    goal: 'activate_living_body',
    invariants: ['zero_side_effects_in_explore', 'no_orphan_exports'],
    freedomDegrees: ['multi_route_candidates', 'skill_recall'],
    falsifiers: ['explore_mutates_revision'],
  });
  assert.equal(fr.ok, true);
  assert.equal(Object.isFrozen(fr.frame), true);
  assert.equal(cm.transition('EXPLORE').ok, true);
  assert.equal(cm.transition('COMMIT').ok, true);

  // 3) 在 COMMIT 态试图偷偷修改 Intent Frame 约束 -> 硬拒 CONSTRAINT_MUTATION_FORBIDDEN（彻底防 Setpoint Drift！）
  const sneak = cm.freezeIntentFrame({ goal: 'sneak_change', invariants: [] });
  assert.equal(sneak.ok, false);
  assert.equal(sneak.code, 'CONSTRAINT_MUTATION_FORBIDDEN');

  // 4) 必须显式提权回 SUSPEND 才允许修改约束，再经正常路径进入 AUDIT -> REFLECT
  assert.equal(cm.transition('AUDIT').ok, true);
  assert.equal(cm.transition('REFLECT').ok, true);
  assert.equal(cm.escalateToSuspend('reframe_constraints').ok, true);
  assert.equal(cm.state().mode, 'SUSPEND');
});

test('MB-2 消灭今日 5 个孤岛函数：分流撤销/横向阻力黑板/自由态验真与级联重组全部接活进真实 facade 生产主链', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    // 1) 先跑 2 个真实兄弟分支（br-1, br-2）
    assert.equal(facade.runTask({
      projectId: 'p-live', subjectId: 'u1', receiptId: 'lv-1', branchId: 'br-1',
      goal: 'grow_body', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { a: 1 },
    }).ok, true);
    assert.equal(facade.runTask({
      projectId: 'p-live', subjectId: 'u1', receiptId: 'lv-2', branchId: 'br-2',
      goal: 'grow_body', action: { capability: 'read', target: 'b', reversibility: 'R0' }, lensPatch: { b: 2 },
    }).ok, true);

    // 2) 通过生产 facade 写入并读取横向现实阻力黑板（不再是孤岛函数！）
    const pr = facade.postBranchResistance('p-live', {
      fromBranch: 'br-1', kind: 'UPSTREAM_429', detail: 'rate_limited', evidenceRef: 'ev-429',
    });
    assert.equal(pr.ok, true);
    const seenByBr2 = facade.readBranchResistances('p-live', { excludeBranch: 'br-2' });
    assert.equal(seenByBr2.length, 1);
    assert.equal(seenByBr2[0].kind, 'UPSTREAM_429');

    // 3) 通过生产 facade 撤销分支 br-1 并核验活跃列表
    const rev = facade.revokeProjectBranch('p-live', 'br-1', { reason: 'superseded' });
    assert.equal(rev.ok, true);
    assert.equal(facade.listProjectBranches('p-live').includes('br-1'), false);

    // 4) 通过生产 facade 跑自由态内生验真与扰动级联重组
    const conds = [
      { id: 'c1', location: 'internal', witness: 'w1', realityCoupled: true, grounded: true },
      { id: 'c2', location: 'internal', witness: 'w2', dependsOn: ['c1'], realityCoupled: true, grounded: true },
      { id: 'c3', location: 'internal', witness: 'w3', realityCoupled: true, grounded: true },
    ];
    assert.equal(facade.assayProjectFreedom('p-live', conds).valid, true);
    const reorg = facade.reorganizeProjectFreedom('p-live', conds, { lostConditionIds: ['c1'] });
    assert.equal(reorg.ok, true);
    assert.deepEqual(reorg.nextState.conditions.map((c) => c.id), ['c3']);
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('MB-3 把体(探索海)真正跑活：mode:explore 不再只干跑门禁，而是联合召回学习技能+横向阻力+多候选路由，且仍保持零副作用', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    // 1) 在学习库写入一条通过留出集验证的技能
    const sk = facade.proposeSkill(
      { skillId: 'sk-fast-fix', trigger: 'grow_body', boundary: 'read', action: 'use_cached_plan', expected: 'fast', evidenceRef: 'ev-sk1' },
      { holdoutCases: [{ passed: true, baselineSteps: 5, skillSteps: 2 }] },
    );
    assert.equal(sk.admitted, true);

    // 2) 运行一次 mode:'explore' -> 必须返回 recalledSkills(>=1)、routePlan、resistances、exploreFreedomMetrics、且 zeroSideEffects=true！
    const exp = facade.runTask({
      projectId: 'p-exp', subjectId: 'u1', receiptId: 'ex-1', branchId: 'eb-1',
      goal: 'grow_body', mode: 'explore',
      action: { capability: 'read', target: 'plan', reversibility: 'R0' },
      lensPatch: { draft: 1 },
      exploreCandidates: [
        { mechanism: 'cache', tool: 'read', risk: 'R0', evidenceId: 'ev-1' },
        { mechanism: 'cache', tool: 'read', risk: 'R0', evidenceId: 'ev-1' }, // 同格重复，不得刷高占格数！
        { mechanism: 'probe', tool: 'local_write', risk: 'R1', evidenceId: 'ev-2' },
      ],
      reachableCells: 4,
    });
    assert.equal(exp.ok, true);
    assert.equal(exp.mode, 'explore');
    assert.equal(exp.exploreProof.provedZeroSideEffects, true);
    assert.ok(Array.isArray(exp.recalledSkills) && exp.recalledSkills.length === 1, '探索态必须自动召回 learning 适用技能');
    assert.ok(exp.routePlan && exp.routePlan.chosen && Array.isArray(exp.routePlan.alternatives), '探索态必须给出多候选选路方案');
    assert.ok(Array.isArray(exp.resistances), '探索态必须可见当前项目横向阻力黑板');
    assert.ok(exp.exploreFreedomMetrics, '探索态必须返回可测量的 exploreFreedomMetrics');
    assert.equal(exp.exploreFreedomMetrics.coverage.occupied, 2, '同机制×同工具×同风险重复候选只能占 1 格，绝不能靠换表述刷分');
    assert.equal(exp.exploreFreedomMetrics.coverage.reachable, 4);
    assert.equal(exp.exploreFreedomMetrics.evidenceGain.count, 2);
    assert.equal(exp.exploreFreedomMetrics.prematureCommitCount, 0);
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
