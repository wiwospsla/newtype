// RED test: NewType v3 growthHistories & processStacks must survive facade close + reopen (no wipe on restart!).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRuntimeFacade } from '../runtime/facade.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-ps', secret: 'persist-secret-0123456789abcdef', scopes: ['read', 'write'] };

test('PERSIST-LEDGER-STACK growthHistories & processStacks survive close and reopen', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-persist-ls-'));
  const boundFile = path.join(dir, 'proof.txt');
  fs.writeFileSync(boundFile, 'independent-proof-v1', 'utf8');
  const boundFileHash = crypto.createHash('sha256').update(fs.readFileSync(boundFile)).digest('hex');

  const f1 = createRuntimeFacade({ dataDir: dir, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const run = f1.runTask({
      projectId: 'p-persist', subjectId: 'u1', receiptId: 'rcpt-p1', branchId: 'b1',
      goal: 'keep_state_across_restart', action: { capability: 'read', target: 'proof', reversibility: 'R0' },
      lensPatch: { v: 1 },
      capabilityVerifications: [
        { capabilityId: 'cap_persist_ok', verifiedBy: 'independent_test', passed: true,
          evidenceRef: 'ev-1', boundFile, boundFileHash },
      ],
    });
    assert.equal(run.ok, true);
    const diag = f1.recordIntentDiagnosis('p-persist', {
      obligation: '消除重复写入', sourceQuote: '不得写两条',
      expected: { kind: 'idempotent_write', maxPersistedRows: 1 },
      observed: { persistedRowsOnDuplicate: 2 },
    });
    assert.equal(diag.ok, true);
    const beforeStack = f1.getProcessStack('p-persist', { scope: 'all' });
    const targetStep = beforeStack.nodes[0].stepId;
    assert.equal(f1.archiveProcessStep('p-persist', targetStep).ok, true);
    assert.equal(f1.getGrowthLedger('p-persist').netVerifiedCapabilities, 1);
  } finally {
    f1.close();
  }

  // Reopen brand new facade on the same dataDir!
  const f2 = createRuntimeFacade({ dataDir: dir, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const ledger = f2.getGrowthLedger('p-persist');
    assert.equal(ledger.commitReceipts, 1, 'commitReceipts must persist across restart');
    assert.equal(ledger.netVerifiedCapabilities, 1, 'verified capability must persist across restart');
    assert.deepEqual(ledger.activeCapabilities, ['cap_persist_ok']);

    const all = f2.getProcessStack('p-persist', { scope: 'all' });
    const active = f2.getProcessStack('p-persist', { scope: 'active' });
    assert.equal(all.nodes.length, 2, 'commit + diagnosis nodes must persist across restart');
    assert.equal(active.nodes.length, 1, 'archived flag must persist across restart');
    assert.equal(active.nodes[0].shishanType, 'PROXY_METRIC_GAMING');
  } finally {
    f2.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
