// Tests for Frontline Engineer Global+Local Impact & Root-Cause Locator (runtime/impact_locator.mjs)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { locateImpactAndRootCause } from '../runtime/impact_locator.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-imp', secret: 'impact-locator-test-secret-0123456', scopes: ['read', 'write'] };

test('IMPACT-1 locates exact prod file, upstream callers, downstream deps, and linked tests', () => {
  const empty = locateImpactAndRootCause(ROOT, { target: '   ' });
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'EMPTY_TARGET');

  const res = locateImpactAndRootCause(ROOT, { target: 'runtime/scoped_learning_loop.mjs' });
  assert.equal(res.ok, true);
  assert.equal(res.schema, 'newtype.impact_locator.v1');
  assert.ok(res.directMatches.some((m) => m.rel === 'runtime/scoped_learning_loop.mjs'));
  assert.ok(res.upstreamCallers.some((u) => u.rel === 'runtime/learning_spine.mjs'));
  assert.ok(res.linkedTests.some((t) => t.includes('scoped_learning_and_brain')));
  assert.equal(res.checklist.length, 4);

  const sym = locateImpactAndRootCause(ROOT, { target: 'reframeContradiction' });
  assert.equal(sym.ok, true);
  assert.ok(sym.directMatches.some((m) => m.rel === 'runtime/contradiction_reframer.mjs' && m.hits.length >= 1));
});

test('IMPACT-2 HTTP GET/POST /api/ego/impact serves blast radius and rejects empty target', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-imp-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const bad = await fetch(`${base}/api/ego/impact?target=`);
    assert.equal(bad.status, 400);
    const getRes = await (await fetch(`${base}/api/ego/impact?target=learning_spine.mjs`)).json();
    assert.equal(getRes.ok, true);
    assert.ok(getRes.upstreamCallers.some((u) => u.rel === 'runtime/cognitive_spine.mjs'));
    const postRes = await (await fetch(`${base}/api/ego/impact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'contradiction_reframer.mjs', maxHops: 2 }),
    })).json();
    assert.equal(postRes.ok, true);
    assert.ok(postRes.linkedTests.some((t) => t.includes('contradiction_reframer')));
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
