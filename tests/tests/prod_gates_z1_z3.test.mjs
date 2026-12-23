// RED test for NewType v3 Z1-Z3 production hardening:
// Z1: Coupling gate contract (below / equal / above maxLoss + reject bad input loudly).
// Z2: Single-transaction atomicity of growthHistories + processStacks persistence inside afterRunCommit.
// Z3: Duplicate receipt replay does NOT double-count commitReceipts or netVerifiedCapabilities.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { evaluateCouplingGate } from '../runtime/institution_pulse.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-z13', secret: 'z13-secret-0123456789abcdef', scopes: ['read', 'write'] };

test('NT-Z1 coupling gate 3-point contract (below / equal / above maxLoss) & reject malformed inputs', () => {
  const slip = { id: 's1', maxLoss: 10, invalidationCondition: 'ok' };
  const below = evaluateCouplingGate({ slip, loss: 7.9, repeatErrors: 0, consecutiveClean: 0 });
  assert.equal(below.ok, true);
  assert.equal(below.color, 'STEADY');
  const warn = evaluateCouplingGate({ slip, loss: 8, repeatErrors: 0, consecutiveClean: 0 });
  assert.equal(warn.ok, true);
  assert.equal(warn.color, 'YELLOW');
  const equal = evaluateCouplingGate({ slip, loss: 10, repeatErrors: 0, consecutiveClean: 0 });
  assert.equal(equal.ok, true);
  assert.equal(equal.color, 'YELLOW');
  const over = evaluateCouplingGate({ slip, loss: 10.01, repeatErrors: 0, consecutiveClean: 0 });
  assert.equal(over.ok, true);
  assert.equal(over.color, 'RED');
  assert.equal(over.route, 'CALIBRATION_ZONE');

  const badPos = evaluateCouplingGate({ slip, loss: -1 });
  assert.equal(badPos.ok, false);
  assert.equal(badPos.code, 'INVALID_GATE_INPUT');
  const badNaN = evaluateCouplingGate({ slip, loss: Number.NaN });
  assert.equal(badNaN.ok, false);
  const badSlip = evaluateCouplingGate({ slip: { id: 's1', maxLoss: 0 }, loss: 1 });
  assert.equal(badSlip.ok, false);
});

test('NT-Z2/Z3 afterRunCommit persists growth+stack atomically and duplicate receipt replay never doubles ledger', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-z23-'));
  const boundFile = path.join(dir, 'ev.txt');
  fs.writeFileSync(boundFile, 'proof-z23', 'utf8');
  const boundFileHash = crypto.createHash('sha256').update(fs.readFileSync(boundFile)).digest('hex');

  const f1 = createRuntimeFacade({ dataDir: dir, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const payload = {
      projectId: 'p-z23', subjectId: 'u1', receiptId: 'rcpt-dup-1', branchId: 'b1',
      goal: 'idempotent_growth', action: { capability: 'read', target: 'ev', reversibility: 'R0' },
      lensPatch: { v: 1 },
      capabilityVerifications: [
        { capabilityId: 'cap_idem', verifiedBy: 'indep_test', passed: true, evidenceRef: 'ev-1', boundFile, boundFileHash },
      ],
    };
    const r1 = f1.runTask(payload);
    assert.equal(r1.ok, true);
    // Replay the exact same receiptId -> must be rejected and NOT double-count ledger or stack!
    const r2 = f1.runTask(payload);
    assert.equal(r2.ok, false);
    const led = f1.getGrowthLedger('p-z23');
    assert.equal(led.commitReceipts, 1, 'duplicate receipt must never increment commitReceipts');
    assert.equal(led.netVerifiedCapabilities, 1, 'duplicate receipt must never double netVerifiedCapabilities');

    // Verify both inst_kv buckets exist at matching logical commit count
    const stackAll = f1.getProcessStack('p-z23', { scope: 'all' });
    assert.equal(stackAll.nodes.filter((n) => n.stepId === 'commit_rcpt-dup-1').length, 1,
      'duplicate receipt must not append a duplicate commit stack node');

    // Verify transactional helper source: afterRunCommit wraps growth + stack writes inside BEGIN IMMEDIATE ... COMMIT
    const src = fs.readFileSync(path.join(ROOT, 'runtime', 'facade_institution.mjs'), 'utf8');
    assert.ok(src.includes('BEGIN IMMEDIATE'), 'inst_kv writes in afterRunCommit must be atomic via BEGIN IMMEDIATE');
  } finally {
    f1.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
