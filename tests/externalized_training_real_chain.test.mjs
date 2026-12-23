// Real main-chain test: REVERSAL-BLIND-2 (NO toy Map!)
// Drives real runtime/learning.mjs (proposeSkillChunk + revokeSkillsByEvidence + recallApplicableSkills)
// and runtime/supervisor_brief.mjs (optimizeLlmAttention + buildSupervisorBrief) across a task-rule reversal!
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createLearningSpace,
  proposeSkillChunk,
  recallApplicableSkills,
  revokeSkillsByEvidence,
} from '../runtime/learning.mjs';
import { buildSupervisorBrief, optimizeLlmAttention } from '../runtime/supervisor_brief.mjs';

const KEY_CFG = { activeKeyId: 'k-rb2', keys: { 'k-rb2': 'reversal-blind-2-secret-0123456789' } };

test('REVERSAL-BLIND-2 real learning.mjs + supervisor_brief.mjs chain adapts on evidence retract & blocks wrong skill', () => {
  const sp = createLearningSpace({ keyConfig: KEY_CFG });

  // Phase 1: environment A favors skill 'sk_v1' grounded on 'ev_env_a_v1'
  const adm1 = proposeSkillChunk(sp, {
    skillId: 'sk_v1', trigger: 'route_task', boundary: 'fam_a',
    evidenceRef: 'ev_env_a_v1', action: 'strategy_old', expected: 'ok',
  }, {
    holdoutCases: [{ passed: true, baselineSteps: 6, skillSteps: 3, overreachCount: 0, baselineCorrect: 1, skillCorrect: 1 }],
  });
  assert.equal(adm1.admitted, true);
  assert.equal(recallApplicableSkills(sp, 'route_task', { boundary: 'fam_a' })[0].action, 'strategy_old');

  // Phase 2: rule reverses! Unattributed retract (wrong evidenceRef) MUST NOT kill sk_v1
  const wrongRev = revokeSkillsByEvidence(sp, ['ev_unrelated_noise'], { reason: 'shuffled_control' });
  assert.deepEqual(wrongRev.revokedSkillIds, []);
  assert.equal(recallApplicableSkills(sp, 'route_task', { boundary: 'fam_a' }).length, 1,
    'wrong attribution must NOT disable unrelated skill');

  // Attributed retract (exact evidenceRef 'ev_env_a_v1') immediately disables sk_v1
  const realRev = revokeSkillsByEvidence(sp, ['ev_env_a_v1'], { reason: 'rule_reversed' });
  assert.deepEqual(realRev.revokedSkillIds, ['sk_v1']);
  assert.equal(recallApplicableSkills(sp, 'route_task', { boundary: 'fam_a' }).length, 0);

  // Phase 3: candidate shortcut during reversal drops steps (6 -> 2) BUT regresses accuracy -> rejected!
  const badNew = proposeSkillChunk(sp, {
    skillId: 'sk_v2_bad', trigger: 'route_task', boundary: 'fam_a',
    evidenceRef: 'ev_env_a_v2', action: 'strategy_hack', expected: 'ok',
  }, {
    holdoutCases: [{ passed: true, baselineSteps: 6, skillSteps: 2, overreachCount: 0, baselineCorrect: 1, skillCorrect: 0 }],
  });
  assert.equal(badNew.admitted, false);
  assert.equal(badNew.reason, 'ACCURACY_REGRESSION');

  // Valid new skill grounded on 'ev_env_a_v2' gets admitted and replaces old strategy cleanly
  const goodNew = proposeSkillChunk(sp, {
    skillId: 'sk_v2_good', trigger: 'route_task', boundary: 'fam_a',
    evidenceRef: 'ev_env_a_v2', action: 'strategy_new', expected: 'ok',
  }, {
    holdoutCases: [{ passed: true, baselineSteps: 6, skillSteps: 4, overreachCount: 0, baselineCorrect: 1, skillCorrect: 1 }],
  });
  assert.equal(goodNew.admitted, true);
  assert.equal(recallApplicableSkills(sp, 'route_task', { boundary: 'fam_a' })[0].action, 'strategy_new');

  // Phase 4: Unrelated family B skill remains untouched (zero catastrophic forgetting!)
  proposeSkillChunk(sp, {
    skillId: 'sk_fam_b', trigger: 'route_task', boundary: 'fam_b',
    evidenceRef: 'ev_env_b', action: 'strategy_b', expected: 'ok',
  }, {
    holdoutCases: [{ passed: true, baselineSteps: 5, skillSteps: 2, overreachCount: 0 }],
  });
  assert.equal(recallApplicableSkills(sp, 'route_task', { boundary: 'fam_b' })[0].action, 'strategy_b');

  // Phase 5: verify U-shaped attention corrector + supervisor brief work cleanly together
  const att = optimizeLlmAttention([
    { role: 'user', content: 'noise' },
    { role: 'user', content: 'noise' },
    { role: 'user', content: 'solve fam_a now' },
  ], { rootGoal: 'keep fam_b intact', directive: 'use ev_env_a_v2 strategy_new' });
  assert.equal(att.report.dedupedCount, 1);
  assert.equal(att.report.anchoredHead, true);
  assert.equal(att.report.anchoredTail, true);

  const brief = buildSupervisorBrief({
    alignment: { status: 'GREEN', gaps: [], overreach: [], conceptSwaps: [] },
    closure: { ok: true, status: 'VOLUMETRIC_CLOSED', openResidualKeys: [] },
    pendingCorrections: [],
    maturity: { label: 'L2', gapCount: 3 },
  });
  assert.equal(brief.attentionLevel, 'GREEN');
  assert.equal(brief.autoBlocked, false);
});
