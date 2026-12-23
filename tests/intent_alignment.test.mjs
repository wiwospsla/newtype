// RED test: User Intent vs AI Self-Intent Structured Alignment & Diff (anti-black-box, anti-bluffing).
// Mechanically computes 5 explicit categories: aligned, gaps, overreach, conceptSwaps, stanceDrift.
// Forbids AI self-dismissal ("looks mostly aligned"); requires explicit user adjustment/resolution.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-ia', secret: 'intent-align-secret-0123456789abcdef', scopes: ['read', 'write'] };

test('INTENT-ALIGN detects aligned, gap, overreach, conceptSwap, stanceDrift and persists over HTTP', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-ia-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    const r = await (await fetch(`${base}/api/steer/align`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-align',
        userIntent: {
          goals: ['keep_old_module', 'add_bilingual_ui'],
          taboos: ['blind_rewrite'],
          concepts: { simple: 'clear_structure_keep_features' },
          stance: 'challenge_and_verify',
        },
        aiIntent: {
          goals: ['keep_old_module', 'rewrite_scheduler'],
          taboos: [],
          concepts: { simple: 'delete_features' },
          stance: 'agree_and_rush',
        },
      }),
    })).json();

    assert.equal(r.ok, true);
    assert.equal(r.alignment.status, 'RED');
    assert.deepEqual(r.alignment.aligned, ['keep_old_module']);
    assert.deepEqual(r.alignment.gaps, ['add_bilingual_ui', 'taboo:blind_rewrite']);
    assert.deepEqual(r.alignment.overreach, ['rewrite_scheduler']);
    assert.equal(r.alignment.conceptSwaps.length, 1);
    assert.equal(r.alignment.conceptSwaps[0].term, 'simple');
    assert.equal(r.alignment.stanceDrift.matched, false);
    assert.equal(r.alignment.userDispositionRequired, true);

    // Also verify aligned case returns GREEN
    const okR = await (await fetch(`${base}/api/steer/align`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-align',
        userIntent: { goals: ['a'], taboos: ['x'], concepts: { k: 'v' }, stance: 'strict' },
        aiIntent: { goals: ['a'], taboos: ['x'], concepts: { k: 'v' }, stance: 'strict' },
      }),
    })).json();
    assert.equal(okR.alignment.status, 'GREEN');
    assert.equal(okR.alignment.userDispositionRequired, false);

    // Verify GET /api/steer/align retrieves last persisted comparison
    const getLast = await (await fetch(`${base}/api/steer/align?projectId=p-align`)).json();
    assert.equal(getLast.ok, true);
    assert.equal(getLast.alignment.status, 'GREEN');
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
