// Tests for Experience Schema v1 validation, idempotent seeding of all 18 canonical lessons, & auto-recall proof
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  validateExperienceEntry,
  loadSeedExperiences,
  ingestExperiencesIntoStore,
  seedDefaultExperiencesIfEmpty,
} from '../runtime/experience_ingest.mjs';
import { createScopedLearningStore } from '../runtime/scoped_learning_loop.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-exp', secret: 'experience-ingest-secret-0123456789', scopes: ['read', 'write'] };

test('EXP-SCHEMA-1 validates all 26 seeded lessons cleanly & rejects incomplete venting', () => {
  const seeds = loadSeedExperiences(ROOT);
  assert.equal(seeds.length, 26);
  for (const s of seeds) {
    const v = validateExperienceEntry(s);
    assert.equal(v.ok, true, `seed failed validation: ${s.ruleId} ${JSON.stringify(v)}`);
  }

  // Raw incomplete venting without boundary/evidence MUST be rejected
  const bad = validateExperienceEntry({ ruleId: 'bad_vent', rule: '随便骂两句' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'SCHEMA_MISSING_FIELDS');
  assert.ok(bad.missing.includes('boundary'));
  assert.ok(bad.missing.includes('evidenceRef'));
  assert.ok(bad.missing.includes('counterexamples'));

  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-exp-'));
  try {
    const out1 = ingestExperiencesIntoStore({ dataDir: d, entries: seeds });
    assert.equal(out1.acceptedCount, 26);
    assert.equal(out1.rejectedCount, 0);
    assert.equal(out1.totalRules, 26);

    // Re-seeding on non-empty store is a clean no-op skip (idempotent)
    const skip = seedDefaultExperiencesIfEmpty({ dataDir: d, repoRoot: ROOT });
    assert.equal(skip.skipped, true);
    assert.equal(skip.totalRules, 26);

    // Auto-recall hits matching domain & global P0 redlines, blocks wrong-domain bleed
    const store = createScopedLearningStore(d);
    const uiRecall = store.recall({ text: 'UI 首屏太密而且右边缘遮挡了弹窗', boundary: 'ui_layout' });
    assert.ok(uiRecall.recalled.some((r) => r.ruleId === 'exp_single_screen_focus_ui' || r.ruleId === 'exp_real_viewport_visual_audit'));

    const dbBlock = store.recall({ text: 'sqlite 数据库迁移截断字段', boundary: 'persistence_db' });
    assert.ok(dbBlock.blockedCrossContext.some((b) => b.ruleId === 'exp_real_viewport_visual_audit'));
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('EXP-SCHEMA-2 HTTP POST /api/ego/learning-seed & GET /api/ego/learning-loop expose canonical entries', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-exp-http-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  const { port } = await srv.start(0);
  try {
    const base = `http://127.0.0.1:${port}`;
    const seedRes = await (await fetch(`${base}/api/ego/learning-seed`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })).json();
    assert.equal(seedRes.ok, true);
    assert.equal(seedRes.acceptedCount, 26);
    assert.equal(seedRes.rejectedCount, 0);

    const loopRes = await (await fetch(`${base}/api/ego/learning-loop`)).json();
    assert.equal(loopRes.ok, true);
    assert.equal(loopRes.rules.length, 26);
    assert.ok(loopRes.rules.every((r) => r.symptom && r.rootCause && r.antiPattern && r.boundary && r.evidenceRefs?.length));
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
