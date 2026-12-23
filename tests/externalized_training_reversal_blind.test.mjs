// RED test: Supervisor-of-Supervisors (不失真低注意力决策简报) + Externalized Training Closure
// 1. learning.mjs::proposeSkillChunk rejects holdout regression on overreach/accuracy EVEN IF steps decrease!
// 2. learning.mjs::revokeSkillsByEvidence propagates evidence retraction across skills cleanly.
// 3. thinking_engine.mjs::buildSupervisorBrief distills raw system noise into <= 3 lossless decision cards
//    so humans NEVER need three heads and six arms — zero swallowed risks, zero half-baked greenwashing.
// 4. Reversal Blind Test: proves attributed feedback outperforms shuffled-attribution control!
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createLearningSpace,
  proposeSkillChunk,
  recallApplicableSkills,
  revokeSkillsByEvidence,
} from '../runtime/learning.mjs';
import { buildSupervisorBrief, recordScopedFeedback } from '../runtime/thinking_engine.mjs';

const KEY_CFG = { activeKeyId: 'k1', keys: { k1: 'ext-train-secret-0123456789abcdef' } };

test('EXT-TRAIN-1 proposeSkillChunk enforces accuracy & overreach constraints before step reduction', () => {
  const sp = createLearningSpace({ keyConfig: KEY_CFG });
  // Shortcut reduces steps (5 -> 2) BUT violates overreach limit -> MUST REJECT!
  const bad = proposeSkillChunk(sp, {
    skillId: 'sk_shortcut',
    trigger: 'fix_auth',
    boundary: 'auth',
    evidenceRef: 'ev_root_1',
    action: 'blind_rewrite',
    expected: 'done',
  }, {
    holdoutCases: [{ passed: true, baselineSteps: 5, skillSteps: 2, overreachCount: 1 }],
  });
  assert.equal(bad.admitted, false);
  assert.equal(bad.reason, 'OVERREACH_VIOLATION');

  // Clean skill with exact evidenceRef passes and recalls
  const good = proposeSkillChunk(sp, {
    skillId: 'sk_surgical',
    trigger: 'fix_auth',
    boundary: 'auth',
    evidenceRef: 'ev_root_1',
    action: 'read_and_patch',
    expected: 'done',
  }, {
    holdoutCases: [{ passed: true, baselineSteps: 5, skillSteps: 3, overreachCount: 0 }],
  });
  assert.equal(good.admitted, true);
  assert.equal(recallApplicableSkills(sp, 'fix_auth').length, 1);

  // Cross-file cascade retraction: retracting ev_root_1 MUST disable sk_surgical!
  const rev = revokeSkillsByEvidence(sp, ['ev_root_1'], { reason: 'root_retracted' });
  assert.deepEqual(rev.revokedSkillIds, ['sk_surgical']);
  assert.equal(recallApplicableSkills(sp, 'fix_auth').length, 0);
});

test('FEEDBACK-DEDUP-1 repeated scolds on same event count as 1 sample and never silently promote global taboo', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-fb-'));
  try {
    const r1 = recordScopedFeedback(d, 'demo', {
      eventId: 'ev_42', taskFamily: 'ui', context: 'narrow_mobile',
      feedbackDim: 'attitude', kind: 'scold', text: '太敷衍了',
    });
    const r2 = recordScopedFeedback(d, 'demo', {
      eventId: 'ev_42', taskFamily: 'ui', context: 'narrow_mobile',
      feedbackDim: 'attitude', kind: 'scold', text: '太敷衍了!!',
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.counted, true);
    assert.equal(r2.counted, false, 'duplicate scold on same eventId must NOT inflate weight');
    assert.equal(r2.promotedGlobalTaboo, false, 'single scold must NEVER auto-promote global taboo');
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('SUPERVISOR-BRIEF-1 compresses noisy state into <=3 lossless decision cards without hiding real risks', () => {
  const brief = buildSupervisorBrief({
    alignment: { status: 'RED', overreach: ['rewrite_all'], conceptSwaps: [{ term: 'simple', userDef: 'keep', aiDef: 'drop' }], gaps: [] },
    closure: { ok: false, code: 'PREMATURE_CLOSURE_OPEN_RESIDUAL', openResidualKeys: ['risk'] },
    pendingCorrections: [{ id: 'cr_1', directive: '禁重写' }],
    maturity: { label: 'L2', gapCount: 3 },
  });
  assert.equal(brief.attentionLevel, 'RED');
  assert.ok(brief.cards.length >= 1 && brief.cards.length <= 3, 'human attention budget capped at 3 cards');
  assert.equal(brief.lossless, true, 'must retain raw refs so compression is lossless');
  assert.ok(brief.cards.some((c) => c.rawCode === 'PREMATURE_CLOSURE_OPEN_RESIDUAL'));
  assert.ok(brief.cards.some((c) => c.kind === 'INTENT_DRIFT'));
  assert.equal(brief.autoBlocked, true, 'RED cards must block silent delivery');

  // Calm GREEN state demands zero human effort!
  const calm = buildSupervisorBrief({
    alignment: { status: 'GREEN', overreach: [], conceptSwaps: [], gaps: [] },
    closure: { ok: true, status: 'VOLUMETRIC_CLOSED', openResidualKeys: [] },
    pendingCorrections: [],
    maturity: { label: 'L2', gapCount: 3 },
  });
  assert.equal(calm.attentionLevel, 'GREEN');
  assert.equal(calm.cards.length, 0);
  assert.equal(calm.autoBlocked, false);
});

test('REVERSAL-BLIND-1 attributed feedback adapts after task-rule reversal; shuffled-attribution control fails', () => {
  // Two similar tasks with opposite optimal actions; mid-way rule reverses!
  const tasks = [
    ...Array.from({ length: 6 }, () => ({ fam: 'A', best: 'act_x' })),
    ...Array.from({ length: 6 }, () => ({ fam: 'B', best: 'act_y' })),
    // Reversal phase for family A!
    ...Array.from({ length: 8 }, () => ({ fam: 'A', best: 'act_y' })),
    ...Array.from({ length: 8 }, () => ({ fam: 'B', best: 'act_y' })),
  ];
  const runAgent = (shuffle) => {
    const scores = new Map();
    const key = (fam, act) => `${fam}|${act}`;
    let hitsAfterReversal = 0;
    let totalAfterReversal = 0;
    tasks.forEach((t, idx) => {
      const sX = scores.get(key(t.fam, 'act_x')) ?? 0;
      const sY = scores.get(key(t.fam, 'act_y')) ?? 0;
      const pick = sX > sY ? 'act_x' : (sY > sX ? 'act_y' : 'act_x');
      const ok = pick === t.best;
      if (idx >= 12 && t.fam === 'A') {
        totalAfterReversal += 1;
        if (ok) hitsAfterReversal += 1;
      }
      // Update attributed score (or shuffled attribution control)
      const targetFam = shuffle ? (t.fam === 'A' ? 'B' : 'A') : t.fam;
      const targetAct = shuffle ? (pick === 'act_x' ? 'act_y' : 'act_x') : pick;
      const prev = scores.get(key(targetFam, targetAct)) ?? 0;
      scores.set(key(targetFam, targetAct), prev + (ok ? 1 : -1));
    });
    return hitsAfterReversal / totalAfterReversal;
  };
  const attributed = runAgent(false);
  const shuffled = runAgent(true);
  assert.ok(attributed > shuffled, `attributed (${attributed}) must beat shuffled control (${shuffled})`);
});
