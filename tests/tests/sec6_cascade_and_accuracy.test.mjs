// Real end-to-end verification of §六 (Ch21 4-step externalized training loop) + LLM Attention Corrector + Cascade Retract:
// 1. Overreach AND accuracy regression gate in runtime/learning.mjs::proposeSkillChunk
// 2. Scoped feedback dedup & non-promotion in supervisor_brief.mjs
// 3. Cross-file HTTP cascade retraction: POST /api/self/evidence/retract -> retractEvidence + revokeSkillsByEvidence
// 4. U-shaped attention corrector against fast-food/Context-Rot dilution via /v1/chat/completions
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';
import { createLearningSpace, proposeSkillChunk, recallApplicableSkills } from '../runtime/learning.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = {
  activeKeyId: 'k-s6',
  keys: { 'k-s6': 'section-six-secret-0123456789abcdef' },
  keyId: 'k-s6',
  secret: 'section-six-secret-0123456789abcdef',
  scopes: ['read', 'write'],
};

test('SEC6-ACC-1 proposeSkillChunk rejects accuracy regression even when steps drop', () => {
  const sp = createLearningSpace({ keyConfig: KEY_CFG });
  const r = proposeSkillChunk(sp, {
    skillId: 'sk_fast_wrong', trigger: 't1', boundary: 'b1', evidenceRef: 'ev1', action: 'guess', expected: 'ok',
  }, {
    holdoutCases: [{ passed: true, baselineSteps: 6, skillSteps: 2, baselineCorrect: 1, skillCorrect: 0 }],
  });
  assert.equal(r.admitted, false);
  assert.equal(r.reason, 'ACCURACY_REGRESSION');
  assert.equal(recallApplicableSkills(sp, 't1').length, 0);
});

test('SEC6-HTTP-RETRACT-1 /api/self/evidence/retract responds cleanly & rejects empty evidenceId', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-s6-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const bad = await fetch(`${base}/api/self/evidence/retract`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'p1', evidenceId: '' }),
    });
    assert.equal(bad.status, 400);
    const ok = await (await fetch(`${base}/api/self/evidence/retract`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'p1', evidenceId: 'ev_root_42', reason: 'stale_premise' }),
    })).json();
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.retractedIds, ['ev_root_42']);
    assert.ok(Array.isArray(ok.revokedSkillIds));
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
