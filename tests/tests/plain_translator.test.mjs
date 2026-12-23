// Verify plain-language truth translator end-to-end (unit + live HTTP route)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { translateToPlainTruth } from '../runtime/plain_translator.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-pt', secret: 'plain-translator-secret-0123456789abc', scopes: ['read', 'write'] };

test('PLAIN-TRANS-1 translates backend/repo/401/404/screenshot-translator questions into honest 4-part Chinese', () => {
  const br = translateToPlainTruth('后端和仓库是什么，为什么还要接 SQLite');
  assert.equal(br.ok, true);
  assert.ok(br.whatHappened.includes('仓库'));
  assert.ok(br.matchedTerms.some((t) => t.term.includes('后端')));
  assert.ok(br.matchedTerms.some((t) => t.term.includes('数据库')));
  assert.ok(br.integrationsNeeded.length >= 2);

  const e401 = translateToPlainTruth('HTTP_401 unauthorized API key');
  assert.ok(e401.whatHappened.includes('通行证'));
  assert.ok(e401.nextAction.includes('Key'));

  const mob = translateToPlainTruth('手机自动截屏 AI 翻译器适合用 NewType 吗');
  assert.ok(mob.whyNeeded.includes('不要把 NewType 硬塞进手机'));
});

test('PLAIN-TRANS-2 POST /api/plain/translate attaches live brief context honestly', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-pt-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'https://api.codekey.ai', dataDir: d });
  const { port } = await srv.start(0);
  try {
    const r = await (await fetch(`http://127.0.0.1:${port}/api/plain/translate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'demo', text: '404 not found' }),
    })).json();
    assert.equal(r.ok, true);
    assert.ok(r.whatHappened.includes('404'));
    assert.ok(r.whatHappened.includes('成熟度'));
    assert.ok(r.nextAction.includes('重启'));
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
