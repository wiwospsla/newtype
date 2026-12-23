// Tests for Out-of-Frame Contradiction Reframer (TRIZ separation: time/space/condition/super_system)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  reframeContradiction,
  reframeContradictionSet,
  listKnownContradictionCodes,
} from '../runtime/contradiction_reframer.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-ref', secret: 'contradiction-reframer-secret-01234', scopes: ['read', 'write'] };

test('REFRAME-1 converts known & novel contradictions into out-of-frame shifts without fake closure', () => {
  const knownCodes = listKnownContradictionCodes();
  assert.ok(knownCodes.includes('HISTORIC_FILE_CAP_VS_LIVE_MODULES'));
  assert.ok(knownCodes.includes('L4_SEAM_SELFTEST_VS_REAL_HOST_SEAM'));
  assert.ok(knownCodes.includes('DEMO_YELLOW_DEBT_HONEST_OPEN'));

  const r1 = reframeContradiction('HISTORIC_FILE_CAP_VS_LIVE_MODULES');
  assert.equal(r1.ok, true);
  assert.equal(r1.matchedKnown, true);
  assert.equal(r1.separation, 'super_system');
  assert.ok(r1.concreteMove.includes('deadFiles=0'));

  const novel = reframeContradiction({ code: 'SPEED_VS_SAFETY', tensionPair: ['快速迭代', '零回归事故'] });
  assert.equal(novel.ok, true);
  assert.equal(novel.matchedKnown, false);
  assert.equal(novel.candidates.length, 4);
  assert.ok(novel.candidates.every((c) => c.operator && c.hypothesis.length > 5));

  const set = reframeContradictionSet([
    'HISTORIC_FILE_CAP_VS_LIVE_MODULES',
    'PASS_THROUGH_BYTE_EXACT_VS_ALWAYS_ON_EGO_DIRECTIVE',
  ], { onlyActionable: true });
  assert.equal(set.total, 1, 'already-resolved reframe should filter out when onlyActionable=true');
});

test('REFRAME-2 HTTP GET/POST /api/ego/reframe & /api/ego/context-pack expose reframes cleanly', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-ref-http-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  const { port } = await srv.start(0);
  try {
    const base = `http://127.0.0.1:${port}`;
    await fetch(`${base}/api/attention/task`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'ref-p', op: 'focus', taskId: 't_ref',
        title: '验证矛盾重框', nextDebt: '待落地结构改动', contradiction: 'L4_SEAM_SELFTEST_VS_REAL_HOST_SEAM',
      }),
    });
    const g = await (await fetch(`${base}/api/ego/reframe?projectId=ref-p`)).json();
    assert.equal(g.ok, true);
    assert.equal(g.total, 1);
    assert.equal(g.items[0].separation, 'space');

    const post = await (await fetch(`${base}/api/ego/reframe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'NEW_A_VS_B', tensionPair: ['简洁', '完备'] }),
    })).json();
    assert.equal(post.ok, true);
    assert.equal(post.candidates.length, 4);

    const ctx = await (await fetch(`${base}/api/ego/context-pack?projectId=ref-p&q=plugin`)).json();
    assert.equal(ctx.ok, true);
    assert.ok(Array.isArray(ctx.reframes) && ctx.reframes.length === 1);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
