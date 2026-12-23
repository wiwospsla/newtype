// Tests for incremental experience miner over user_data.json (coverage + DRAFT_PENDING_REVIEW queue)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mineUncoveredExperiences } from '../runtime/experience_miner.mjs';
import { seedDefaultExperiencesIfEmpty } from '../runtime/experience_ingest.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-min', secret: 'experience-miner-secret-0123456789ab', scopes: ['read', 'write'] };

test('MINER-1 reports honest coverage across real user_data.json & emits only DRAFT_PENDING_REVIEW drafts', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-miner-'));
  try {
    seedDefaultExperiencesIfEmpty({ dataDir: d, repoRoot: ROOT });
    const out = mineUncoveredExperiences({ dataDir: d, repoRoot: ROOT, maxDrafts: 8 });
    assert.equal(out.ok, true);
    assert.equal(out.schema, 'newtype.experience_miner.v1');
    assert.ok(out.totalUniqueItems >= 1000);
    assert.equal(out.activeRuleCount, 26);
    assert.ok(out.coveredCount >= 700, `expected higher coverage after 26 rules, got ${out.coveredCount}`);
    assert.ok(out.drafts.length > 0 && out.drafts.length <= 8);
    assert.ok(out.drafts.every((dr) => dr.status === 'DRAFT_PENDING_REVIEW' && dr.boundary && dr.evidenceRef));
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('MINER-2 GET /api/ego/learning-mine does not pollute ACTIVE rule count', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-miner-http-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  const { port } = await srv.start(0);
  try {
    const base = `http://127.0.0.1:${port}`;
    await fetch(`${base}/api/ego/learning-seed`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    const m = await (await fetch(`${base}/api/ego/learning-mine?maxDrafts=6`)).json();
    assert.equal(m.ok, true);
    assert.ok(m.draftCount <= 6);
    const l = await (await fetch(`${base}/api/ego/learning-loop`)).json();
    assert.equal(l.rules.length, 26, 'miner MUST never auto-promote drafts into ACTIVE rules');
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
