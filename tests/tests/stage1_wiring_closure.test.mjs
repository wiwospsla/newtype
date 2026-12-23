// RED test: Stage 1B - zero prodCallers=0 for maturity gate, 6-mode transitions,
// promise check, lifecycle contract, lesson guards, and v2 dualView deep facts check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-s1', secret: 'stage1-wiring-secret-0123456789abcdef', scopes: ['read', 'write'] };

test('S1-HTTP /api/self/maturity, /api/self/mode-status, /api/self/lifecycle-check work live on real server', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-s1-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // 1. GET /api/self/maturity derives honest level from contracts/product_baseline.json
    const mat = await (await fetch(`${base}/api/self/maturity`)).json();
    assert.equal(mat.ok, true);
    assert.equal(mat.derivedLevel, 3, 'current baseline must derive honest L3 (L4 extension_seams still open)');
    assert.ok(Array.isArray(mat.gaps) && mat.gaps.some((g) => g.id === 'extension_seams'));

    // 2. POST /api/self/maturity rejects self-claimed maturityLevel
    const badMat = await fetch(`${base}/api/self/maturity`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ maturityLevel: 4, attestations: {} }),
    });
    assert.equal(badMat.status, 400);
    assert.equal((await badMat.json()).code, 'SELF_CLAIMED_LEVEL_FORBIDDEN');

    // 3. GET/POST /api/self/mode-status exposes 6 modes incl. CORRECT + detectModeTransition + BROKEN_PROMISE check
    const ms = await (await fetch(`${base}/api/self/mode-status`)).json();
    assert.equal(ms.ok, true);
    assert.equal(ms.modes.length, 6);
    assert.ok(ms.modes.includes('CORRECT'));

    const msBad = await (await fetch(`${base}/api/self/mode-status`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prev: { mode: 'AUDIT' }, cur: { failed: true },
        text: '接下来我立刻开跑全部修复', toolReceipts: [],
      }),
    })).json();
    assert.equal(msBad.nextMode, 'CORRECT');
    assert.equal(msBad.promiseCheck.ok, false);
    assert.equal(msBad.promiseCheck.code, 'BROKEN_PROMISE');

    // 4. GET /api/self/lifecycle-check verifies contracts/lifecycle_contract.json + lesson guard on public/index.html
    const lc = await (await fetch(`${base}/api/self/lifecycle-check`)).json();
    assert.equal(lc.ok, true);
    assert.equal(lc.contract.ok, true);
    assert.equal(lc.contract.version, 6);
    assert.equal(lc.lessonGuards.ok, true);

    // 5. v2 dualView verifies both stackSHA256 AND deep facts alignment
    const dv = await (await fetch(`${base}/api/self/dual-view?projectId=p-s1`)).json();
    assert.equal(dv.ok, true);
    assert.equal(dv.alignment.ok, true);
    assert.equal(dv.alignment.factsMatched, true);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('S1-ALIGN v2 verifyDualViewAlignmentV2 catches facts tampering even when stackSHA256 is unchanged', async () => {
  const { createFacetLedgerV2, splitFacetsV2, projectDualViewV2, verifyDualViewAlignmentV2 } =
    await import('../runtime/invariant_sentinel.mjs');
  let l = createFacetLedgerV2();
  l = splitFacetsV2(l, { intentId: 'i1', facets: [{ facetId: 'f1', writeSet: ['a.js'], dependsOn: [] }] }).ledger;
  const ai = projectDualViewV2(l, 'ai');
  const user = projectDualViewV2(l, 'user');
  assert.equal(verifyDualViewAlignmentV2(ai, user).ok, true);

  const tampered = structuredClone(user);
  tampered.facts.f1.state = 'verified';
  const bad = verifyDualViewAlignmentV2(ai, tampered);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'DUAL_VIEW_DIVERGENCE');
});
