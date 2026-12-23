// RED test: Portable Agent Brain Vault (persona, taboos, preferences, scold lessons, experiences,
// historical imports from D:\DeepSeekHarness\data & D:\newtype) + SHA256-verified export/import
// + ready-to-use client adapter presets (OpenAI/Claude/Dify/DSH) + complete bilingual track labels.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-pv', secret: 'portable-vault-secret-0123456789abcdef', scopes: ['read', 'write'] };

test('VAULT-1 persona/memory/lessons/experiences persist, export with SHA256, reject tampered import, and re-import cleanly', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-vault-'));
  const boot = async () => {
    const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
    const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
    const { port } = await srv.start(0);
    return { facade, srv, base: `http://127.0.0.1:${port}` };
  };

  let ctx = await boot();
  try {
    // 1. Update persona & personalization
    const pUp = await (await fetch(`${ctx.base}/api/memory/persona`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-v1',
        persona: {
          name: 'User-Main',
          language: 'zh',
          style: 'direct_no_fluff',
          priorities: ['anti_blackbox', 'root_cause', 'portable_memory'],
          taboos: ['blind_rewrite', 'fake_green'],
        },
      }),
    })).json();
    assert.equal(pUp.ok, true);
    assert.equal(pUp.persona.style, 'direct_no_fluff');

    // 2. Import experiences & scold lessons (deduplicated by id/fingerprint!)
    const imp = await (await fetch(`${ctx.base}/api/memory/import`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-v1',
        experiences: [
          { id: 'exp_1', scene: 'UI验收', trap: '只用JS .click()', fix: '必须真指针命中测试' },
          { id: 'exp_1', scene: 'UI验收', trap: '只用JS .click()', fix: '必须真指针命中测试' }, // dup ignored
        ],
        lessons: [
          { id: 'lsn_1', category: 'anti_skip', text: '不许把概念讨论冒充已落盘功能', severity: 'high' },
        ],
      }),
    })).json();
    assert.equal(imp.ok, true);
    assert.equal(imp.addedExperiences, 1);
    assert.equal(imp.addedLessons, 1);

    // 3. Export portable signed bundle
    const exp = await (await fetch(`${ctx.base}/api/memory/export?projectId=p-v1`)).json();
    assert.equal(exp.ok, true);
    assert.equal(exp.bundle.schema, 'newtype.portable_memory.v1');
    assert.equal(exp.bundle.sha256.length, 64);

    // 4. Reject tampered bundle fail-closed
    const tampered = structuredClone(exp.bundle);
    tampered.payload.persona.style = 'sycophant';
    const badImp = await fetch(`${ctx.base}/api/memory/import-bundle`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'p-v2', bundle: tampered }),
    });
    assert.equal(badImp.status, 400);
    assert.equal((await badImp.json()).code, 'BUNDLE_HASH_MISMATCH');

    // 5. Valid bundle imports cleanly into a brand-new isolated project p-v2
    const goodImp = await (await fetch(`${ctx.base}/api/memory/import-bundle`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'p-v2', bundle: exp.bundle }),
    })).json();
    assert.equal(goodImp.ok, true);

    // 6. Cold restart preserves everything in SQLite
    await ctx.srv.stop({ drainTimeoutMs: 500 });
    ctx.facade.close();
    ctx = await boot();

    const snap = await (await fetch(`${ctx.base}/api/memory/vault?projectId=p-v2&q=${encodeURIComponent('真指针')}`)).json();
    assert.equal(snap.ok, true);
    assert.equal(snap.persona.name, 'User-Main');
    assert.equal(snap.experiences.length, 1);
    assert.equal(snap.lessons.length, 0, 'lesson does not contain 真指针');
    const snapAll = await (await fetch(`${ctx.base}/api/memory/vault?projectId=p-v2`)).json();
    assert.equal(snapAll.experiences.length, 1);
    assert.equal(snapAll.lessons.length, 1);

    // 7. Adapter presets endpoint returns ready-to-paste configs for OpenAI/Claude/Dify/DSH
    const adp = await (await fetch(`${ctx.base}/api/adapters/presets?baseUrl=http://127.0.0.1:18911`)).json();
    assert.equal(adp.ok, true);
    assert.ok(adp.presets.some((x) => x.id === 'openai_compat'));
    assert.ok(adp.presets.some((x) => x.id === 'dsh_sidecar'));
    assert.ok(adp.presets.some((x) => x.id === 'dify_agent'));
    assert.ok(adp.presets.some((x) => x.id === 'claude_mcp'));
  } finally {
    await ctx.srv.stop({ drainTimeoutMs: 500 });
    ctx.facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
