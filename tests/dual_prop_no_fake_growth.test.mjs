// tests/dual_prop_no_fake_growth.test.mjs — tests Z2/Z0 no fake growth and growth ledger view
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { evaluateDualProposition } from '../runtime/behavior.mjs';
import { createGrowthLedgerView } from '../runtime/self_cognition.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-z2', secret: 'z2-secret-0123456789abcdef', scopes: ['read', 'write'] };
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-z2-'));

test('Z2-COMMIT-RECEIPT commit:* ids must NOT count as Prop B independentGrowth', () => {
  const res = evaluateDualProposition({
    boundary: {},
    growth: {
      verifiedCapabilities: ['commit:1', 'commit:2', 'commit:3'],
      unlockedPaths: [],
      compensated: 0,
    },
  });
  assert.equal(res.b.growing, false, 'commit:* event ids must never register as growth');
  assert.equal(res.b.independentGrowth, 0, 'commit receipts contribute zero capability growth');
  assert.equal(res.b.verifiedCapabilities.length, 0, 'commit:* must not enter verifiedCapabilities');
  assert.equal(res.b.unverifiedRejected, 3);
});

test('Z2-DEDUP-PREFIX duplicate, self-verified, or revoked capability items yield accurate Prop B', () => {
  const bare = evaluateDualProposition({
    boundary: {},
    growth: {
      verifiedCapabilities: ['capability:ok-1', 'capability:ok-2'],
      unlockedPaths: [],
      compensated: 0,
    },
  });
  assert.equal(bare.b.independentGrowth, 0, 'bare unverified string ids must not grant growth');

  const verified = evaluateDualProposition({
    boundary: {},
    growth: {
      capabilityVerifications: [
        { capabilityId: 'idempotent_commit', verifiedBy: 'independent_test', passed: true, evidenceRef: 'ev-1' },
        { capabilityId: 'idempotent_commit', verifiedBy: 'independent_test', passed: true, evidenceRef: 'ev-2' },
        { capabilityId: 'reject_bad_input', verifiedBy: 'self', passed: true, evidenceRef: 'ev-self' },
        { capabilityId: 'old_cap', verifiedBy: 'independent_test', passed: true, evidenceRef: 'ev-old' },
      ],
      revokedCapabilities: ['old_cap'],
      unlockedPaths: [],
      compensated: 0,
    },
  });
  assert.equal(verified.b.independentGrowth, 1, 'same capabilityId counts once; self/revoked count zero');
  assert.deepEqual(verified.b.verifiedCapabilities, ['idempotent_commit']);
  assert.deepEqual(verified.b.revokedCapabilities, ['old_cap']);
});

test('Z0-RUNTASK five ordinary commits across branches report 0 growth; real verification reports 1; ledger tracks honestly', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const history = [];
  try {
    for (let i = 1; i <= 5; i++) {
      const r = facade.runTask({
        projectId: 'p-z0', subjectId: 'u1', receiptId: `z0-${i}`, branchId: `b-${i}`,
        goal: 'keep_stable', action: { capability: 'read', target: `f-${i}`, reversibility: 'R0' },
        lensPatch: { counter: i },
      });
      assert.equal(r.ok, true);
      assert.equal(r.dualProposition.b.growing, false, `commit #${i} must not fabricate growth`);
      assert.equal(r.dualProposition.b.independentGrowth, 0, `commit #${i} growth must stay 0`);
      assert.ok(r.dualProposition.commitReceipt, 'commit fact stays recorded honestly in commitReceipt');
      assert.equal(r.dualProposition.commitReceipt.kind, 'commit-receipt');
      history.push(r);
    }

    const withVerified = facade.runTask({
      projectId: 'p-z0', subjectId: 'u1', receiptId: 'z0-cap-1', branchId: 'b-cap-1',
      goal: 'keep_stable', action: { capability: 'read', target: 'cap', reversibility: 'R0' },
      lensPatch: { counter: 6 },
      capabilityVerifications: [
        { capabilityId: 'guard_stale_base', verifiedBy: 'independent_test', passed: true, evidenceRef: 't-stale-1' },
      ],
    });
    assert.equal(withVerified.ok, true);
    assert.equal(withVerified.dualProposition.b.growing, true);
    assert.equal(withVerified.dualProposition.b.independentGrowth, 1);
    assert.deepEqual(withVerified.dualProposition.b.verifiedCapabilities, ['guard_stale_base']);
    history.push(withVerified);

    const ledger = createGrowthLedgerView(history);
    assert.equal(ledger.commitReceipts, 6);
    assert.deepEqual(ledger.activeCapabilities, ['guard_stale_base']);
    assert.equal(ledger.netVerifiedCapabilities, 1);
    assert.equal(ledger.score, undefined);

    const regressed = facade.runTask({
      projectId: 'p-z0', subjectId: 'u1', receiptId: 'z0-reg-1', branchId: 'b-reg-1',
      goal: 'keep_stable', action: { capability: 'read', target: 'reg', reversibility: 'R0' },
      lensPatch: { counter: 7 },
      revokedCapabilities: ['guard_stale_base'],
    });
    history.push(regressed);
    const ledgerAfterReg = createGrowthLedgerView(history);
    assert.equal(ledgerAfterReg.commitReceipts, 7);
    assert.equal(ledgerAfterReg.netVerifiedCapabilities, 0, 'regression reduces net active capability count');
    assert.deepEqual(ledgerAfterReg.revokedCapabilities, ['guard_stale_base']);
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
