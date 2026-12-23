// RED test: NewType v3 Maturity Gate (anti-demo / derived L0-L4 level / Z1-Z4 falsification).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { evaluateMaturityGate } from '../runtime/quarantine.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const BASELINE = JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts', 'product_baseline.json'), 'utf8'));

test('MATURITY-Z1/Z2/Z3/Z4 rejects self-claimed level, missing evidence, hollow benchmark, hidden gaps, and broken seams', () => {
  // Forbid self-claimed maturityLevel / complete / noGaps inputs!
  const selfClaim = evaluateMaturityGate(BASELINE, { maturityLevel: 4, complete: true, noGaps: true, attestations: {} });
  assert.equal(selfClaim.ok, false);
  assert.equal(selfClaim.code, 'SELF_CLAIMED_LEVEL_FORBIDDEN');

  // Z1: missing evidence artifact hash on a required dimension
  const z1 = evaluateMaturityGate(BASELINE, {
    attestations: {
      correctness: { passed: true, evidenceRef: 't1', artifactHash: 'abc123' },
      persistence_recovery: { passed: true, evidenceRef: 't2', artifactHash: '' }, // missing!
    },
  });
  assert.equal(z1.ok, true);
  assert.equal(z1.derivedLevel, 1, 'missing L2 evidence must cap derived level at L1');
  assert.ok(z1.gaps.some((g) => g.id === 'persistence_recovery' && g.code === 'E_EVIDENCE_MISSING'));

  // Z2: hollow benchmark (missing concrete observable behavior) rejected
  const badBase = structuredClone(BASELINE);
  badBase.dimensions[0].benchmark.behavior = '';
  const z2 = evaluateMaturityGate(badBase, { attestations: {} });
  assert.equal(z2.ok, false);
  assert.equal(z2.code, 'E_BENCHMARK_UNPROVEN');

  // Z3: deleting a required dimension from attestations still shows up in gaps (baseline is independent!)
  const z3 = evaluateMaturityGate(BASELINE, {
    attestations: {
      correctness: { passed: true, evidenceRef: 't1', artifactHash: 'h1' },
      persistence_recovery: { passed: true, evidenceRef: 't2', artifactHash: 'h2' },
      dual_manuals: { passed: true, evidenceRef: 't3', artifactHash: 'h3' },
      security_isolation: { passed: true, evidenceRef: 't4', artifactHash: 'h4' },
      // ux_real_pointer intentionally omitted!
    },
  });
  assert.equal(z3.derivedLevel, 1, 'omitted L2 dimension must cap level at L1');
  assert.ok(z3.gaps.some((g) => g.id === 'ux_real_pointer' && g.code === 'E_REQUIRED_DIMENSION'));

  // Z4: honest current NewType v3 snapshot (L2 satisfied, L3/L4 explicitly reported as gaps -> derivedLevel === 2!)
  const realL2 = evaluateMaturityGate(BASELINE, {
    attestations: {
      correctness: { passed: true, evidenceRef: '66/66', artifactHash: 'h1' },
      persistence_recovery: { passed: true, evidenceRef: 'pwsh-113 kill-restart', artifactHash: 'h2' },
      dual_manuals: { passed: true, evidenceRef: 'AI_MANUAL+USER_GUIDE', artifactHash: 'h3' },
      security_isolation: { passed: true, evidenceRef: 'SECRET_SCAN=CLEAN', artifactHash: 'h4' },
      ux_real_pointer: { passed: true, evidenceRef: 'CUA+Edge hit test', artifactHash: 'h5' },
      extension_seams: { passed: false, seamVerified: false, rollbackVerified: false },
    },
  });
  assert.equal(realL2.derivedLevel, 2, 'honest L2 passes L1+L2 and honestly stops below L3');
  assert.ok(realL2.gaps.some((g) => g.id === 'schema_migration'));
  assert.ok(realL2.gaps.some((g) => g.id === 'concurrency_isolation'));
  assert.ok(realL2.gaps.some((g) => g.id === 'extension_seams' && g.code === 'E_SEAM_BROKEN'));
});
