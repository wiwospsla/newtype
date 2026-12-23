// CH27 test: NewType v3 Decision Profiler (strategy inference from experience) + Lightweight Plugin Slot Registry
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-ch27', secret: 'ch27-profile-plugin-secret-012345678', scopes: ['read', 'write'] };

test('CH27-PROFILE-PLUGIN-1 infers strategy from vault+feedback and persists plugin slots cleanly', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-ch27-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'https://api.codekey.ai', dataDir: d });
  const { port } = await srv.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    // Seed real vault taboos + lessons + repeated feedback
    await fetch(`${base}/api/memory/import`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p27',
        taboos: ['blind_rewrite', 'fake_green'],
        preferences: ['bilingual_en_zh'],
        lessons: [{ id: 'l1', text: 'auth rewrite broke old contract' }],
      }),
    });
    await fetch(`${base}/api/supervisor/feedback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'p27', eventId: 'e1', kind: 'scold', context: 'rewrite', text: '不要盲重写' }),
    });
    await fetch(`${base}/api/supervisor/feedback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'p27', eventId: 'e2', kind: 'reject_plan', context: 'rewrite', text: '禁止重写' }),
    });

    const prof = await (await fetch(`${base}/api/profile/infer?projectId=p27&facet=rewrite`)).json();
    assert.equal(prof.ok, true);
    assert.equal(prof.recommendedStrategy, 'SURGICAL_VERIFY_FIRST');
    assert.ok(prof.expectedRequirements.some((r) => r.includes('最小外科融合')));
    assert.ok(prof.sampleCount >= 3);
    assert.ok(prof.experienceDraft.suggestedApproach === 'SURGICAL_VERIFY_FIRST');

    // Sparse unknown facet stays honest LOW_SAMPLE
    const sparse = await (await fetch(`${base}/api/profile/infer?projectId=p27&facet=quantum_xyz`)).json();
    assert.equal(sparse.confidenceLevel, 'LOW_SAMPLE');

    // Plugin registry CRUD
    const reg = await (await fetch(`${base}/api/plugins/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'guard.audit', name: 'Audit Guard', version: '1.0.0',
        hooks: ['onFeedback', 'onBrief', 'invalid_hook_ignored'], params: { strict: true },
      }),
    })).json();
    assert.equal(reg.ok, true);
    assert.deepEqual(reg.plugin.hooks, ['onFeedback', 'onBrief']);

    const bad = await fetch(`${base}/api/plugins/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'x' }),
    });
    assert.equal(bad.status, 400);

    const tog = await (await fetch(`${base}/api/plugins/toggle`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'guard.audit', enabled: false }),
    })).json();
    assert.equal(tog.ok, true);
    assert.equal(tog.plugin.enabled, false);

    const list = await (await fetch(`${base}/api/plugins`)).json();
    assert.equal(list.plugins.length, 1);
    assert.equal(list.plugins[0].enabled, false);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
