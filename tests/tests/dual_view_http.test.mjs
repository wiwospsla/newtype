// RED test: NewType v3 live HTTP endpoints for Facet Routing + AI/User Dual Projection (Z1-Z3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-dv', secret: 'dual-view-secret-0123456789abcdef', scopes: ['read', 'write'] };

test('DUAL-HTTP /api/self/facets/{split,claim,handoff} and /api/self/dual-view work live and reconcile SHA256', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-dual-http-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    const sp = await (await fetch(`${base}/api/self/facets/split`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-dv', intentId: 'int_live',
        facets: [
          { facetId: 'f_ui', writeSet: ['public/index.html'], acceptance: 'ui ok' },
          { facetId: 'f_fix', writeSet: ['public/index.html'], acceptance: 'fix ok' },
        ],
      }),
    })).json();
    assert.equal(sp.ok, true);

    const cl1 = await (await fetch(`${base}/api/self/facets/claim`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'p-dv', facetId: 'f_ui', owner: 'agent_a', idemKey: 'k1', now: 100, leaseMs: 60000 }),
    })).json();
    assert.equal(cl1.ok, true);
    assert.equal(cl1.task.fencingToken, 1);

    // Same writeSet conflict must return 409
    const conf = await fetch(`${base}/api/self/facets/claim`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'p-dv', facetId: 'f_fix', owner: 'agent_b', idemKey: 'k2', now: 110, leaseMs: 60000 }),
    });
    assert.equal(conf.status, 409);

    const dual = await (await fetch(`${base}/api/self/dual-view?projectId=p-dv`)).json();
    assert.equal(dual.ok, true);
    assert.equal(dual.alignment.ok, true);
    assert.equal(dual.ai.stackSHA256, dual.user.stackSHA256);
    assert.deepEqual(dual.ai.view.openFacets, ['f_fix']);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
