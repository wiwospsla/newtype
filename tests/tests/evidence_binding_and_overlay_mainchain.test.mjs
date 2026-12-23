// RED test: File-hash grounded capability evidence binding (stale evidence auto-downgrades on file change)
// + facade.runTask(mode='explore') live wiring of overlayIndexQuery (no isolated dead export).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { evaluateDualProposition, hashFileContent } from '../runtime/self_cognition.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-ev', secret: 'ev-secret-0123456789abcdef', scopes: ['read', 'write'] };
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-ev-'));

test('EV-BIND stale boundFileHash invalidates old capability verification when file content changes', () => {
  const dir = mkDir();
  try {
    const file = path.join(dir, 'target.mjs');
    fs.writeFileSync(file, 'export const ok = true;\n', 'utf8');
    const hashV1 = hashFileContent(file);
    assert.match(hashV1, /^[0-9a-f]{64}$/);

    // Fresh hash matches disk -> accepted as verified capability
    const fresh = evaluateDualProposition({
      boundary: {},
      growth: {
        capabilityVerifications: [
          {
            capabilityId: 'validate_target', verifiedBy: 'independent_test', passed: true,
            evidenceRef: 'test-1', boundFile: file, boundFileHash: hashV1,
          },
        ],
      },
    });
    assert.equal(fresh.b.independentGrowth, 1);
    assert.deepEqual(fresh.b.verifiedCapabilities, ['validate_target']);
    assert.equal(fresh.b.staleEvidenceCount, 0);

    // Mutate file on disk -> old evidence MUST auto-invalidate as stale (pending re-verification)
    fs.writeFileSync(file, 'export const ok = false;\n', 'utf8');
    const stale = evaluateDualProposition({
      boundary: {},
      growth: {
        capabilityVerifications: [
          {
            capabilityId: 'validate_target', verifiedBy: 'independent_test', passed: true,
            evidenceRef: 'test-1', boundFile: file, boundFileHash: hashV1,
          },
        ],
      },
    });
    assert.equal(stale.b.growing, false, 'stale evidence must not report growth');
    assert.equal(stale.b.independentGrowth, 0, 'changed file invalidates old capability proof');
    assert.equal(stale.b.staleEvidenceCount, 1);
    assert.deepEqual(stale.b.pendingReverification, ['validate_target']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('OVERLAY-MAINCHAIN facade runTask(mode=explore) returns overlayRecall & residual diagnosis with zero side effects', () => {
  const dir = mkDir();
  const facade = createRuntimeFacade({ dataDir: dir, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    facade.proposeSkill({
      skillId: 'sk_a', trigger: 'fix_bug', boundary: 'read', action: 'inspect',
      expected: 'diag', evidenceRef: 'ev-a', tags: ['safe', 'fast'],
    }, { holdoutCases: [{ passed: true, baselineSteps: 5, skillSteps: 2 }] });
    facade.proposeSkill({
      skillId: 'sk_b', trigger: 'fix_bug', boundary: 'write', action: 'patch',
      expected: 'edit', evidenceRef: 'ev-b', tags: ['safe', 'slow'],
    }, { holdoutCases: [{ passed: true, baselineSteps: 5, skillSteps: 2 }] });

    const exp = facade.runTask({
      projectId: 'p-ov', subjectId: 'u1', goal: 'fix_bug', mode: 'explore',
      action: { capability: 'read', target: 'a', reversibility: 'R0' },
      overlayConditions: [
        { feature: 'trigger', value: 'fix_bug' },
        { feature: 'boundary', value: 'read' },
        { feature: 'tag', value: 'fast' },
      ],
      overlayMode: 'explain',
    });
    assert.equal(exp.ok, true);
    assert.equal(exp.exploreProof.provedZeroSideEffects, true);
    assert.ok(exp.overlayRecall, 'explore must return overlayRecall from main chain');
    assert.deepEqual(exp.overlayRecall.hitIds, ['sk_a']);
    assert.equal(exp.overlayRecall.orderSensitiveWarning, true);
    assert.equal(exp.overlayRecall.layers.length, 3);

    // Empty intersection exposes WHICH layer killed candidates
    const empty = facade.runTask({
      projectId: 'p-ov', subjectId: 'u1', goal: 'fix_bug', mode: 'explore',
      action: { capability: 'read', target: 'a', reversibility: 'R0' },
      overlayConditions: [
        { feature: 'trigger', value: 'fix_bug' },
        { feature: 'boundary', value: 'read' },
        { feature: 'tag', value: 'nonexistent' },
      ],
      overlayMode: 'explain',
    });
    assert.deepEqual(empty.overlayRecall.hitIds, []);
    assert.equal(empty.overlayRecall.layers[2].key, 'tag=nonexistent');
    assert.equal(empty.overlayRecall.layers[2].removedCount, 1);
  } finally {
    facade.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
