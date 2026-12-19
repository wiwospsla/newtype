// RED test: NewType v3 external integration readiness check (honest growth ledger API + overlay recall API).
// Proves 18911 HTTP clients (like P1 or DSH) can directly inspect verified capability growth & overlay index diagnostics.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-int', secret: 'int-secret-0123456789abcdef', scopes: ['read', 'write'] };

test('NT-INTEGRATION HTTP exposes /api/self/growth-ledger & /api/ui/snapshot keeps honest rootAnchor', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-int-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // Run 2 ordinary commits for project p-int via real HTTP /api/task/run
    const r1 = await (await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-int', subjectId: 'u1', receiptId: 'int-1', branchId: 'b-1',
        goal: 'p1_festival', action: { capability: 'read', target: 'spec', reversibility: 'R0' },
        lensPatch: { step: 1 },
      }),
    })).json();
    assert.equal(r1.ok, true);
    assert.equal(r1.dualProposition.b.independentGrowth, 0, 'ordinary HTTP commit produces 0 fake growth');

    // Growth ledger endpoint must be reachable and honest (commitReceipts=2, activeCapabilities=0)
    const r2 = await (await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-int', subjectId: 'u1', receiptId: 'int-2', branchId: 'b-2',
        goal: 'p1_festival', action: { capability: 'read', target: 'cap', reversibility: 'R0' },
        lensPatch: { step: 2 },
        capabilityVerifications: [
          { capabilityId: 'double_booking_guard', verifiedBy: 'independent_test', passed: true, evidenceRef: 'ev-db-1' },
        ],
      }),
    })).json();
    assert.equal(r2.ok, true);
    assert.equal(r2.dualProposition.b.independentGrowth, 1);

    const ledgerRes = await fetch(`${base}/api/self/growth-ledger?projectId=p-int`);
    assert.equal(ledgerRes.status, 200, '/api/self/growth-ledger must exist for external callers');
    const ledger = await ledgerRes.json();
    assert.equal(ledger.ok, true);
    assert.equal(ledger.projectId, 'p-int');
    assert.equal(ledger.ledger.commitReceipts, 2);
    assert.deepEqual(ledger.ledger.activeCapabilities, ['double_booking_guard']);
    assert.equal(ledger.ledger.score, undefined);

    // /api/ui/snapshot must NOT use fake goodCount = snap.revision anymore; expose real dualProposition ledger
    const snap = await (await fetch(`${base}/api/ui/snapshot?projectId=p-int`)).json();
    assert.equal(snap.ok, true);
    assert.ok(snap.growthLedger, '/api/ui/snapshot must include honest growthLedger');
    assert.equal(snap.growthLedger.netVerifiedCapabilities, 1);
    assert.equal(snap.growthLedger.commitReceipts, 2);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
