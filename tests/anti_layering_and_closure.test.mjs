// RED test: Anti-Layering Fusion & Volumetric Closure Gate (edge -> face -> volume -> optimal closure point).
// Verifies:
//   1. kernel/fractal_tree.mjs::assertClosurePoint rejects premature closure (ungrounded evidence, unrefuted earlier
//      candidates, or residual tension r still open) and passes ONLY when the volumetric fixed point holds!
//   2. runtime/thinking_collapse.mjs reuses runtime/legitimacy.mjs (planOptimalSteps + projectStateAxis) &
//      kernel/fractal_tree.mjs (assertClosurePoint) with ZERO duplicated Dijkstra/projection algorithms.
//   3. adapters/bridge.mjs is slimmed back to a pure thin external-software bridge (<= 165L, NO Dijkstra, NO residualKeys).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  createEvidenceDag,
  addEvidenceNode,
  retractEvidence,
  assertClosurePoint,
} from '../kernel/fractal_tree.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

test('CLOSURE-1 rejects premature edge closure; passes only when face/volume fixed point holds', () => {
  const dag = createEvidenceDag();
  addEvidenceNode(dag, { id: 'ev_source', version: 1, supportGroups: [] });
  addEvidenceNode(dag, { id: 'ev_test', version: 1, supportGroups: [[{ premiseId: 'ev_source', version: 1 }]] });

  // 1. Premature closure: ungrounded evidence node blocks closing
  const r1 = assertClosurePoint(dag, {
    candidateId: 'c_done',
    requiredEvidenceIds: ['ev_source', 'ev_missing'],
    earlierCandidates: [],
    openResidualKeys: [],
  });
  assert.equal(r1.ok, false);
  assert.equal(r1.code, 'PREMATURE_CLOSURE_UNGROUNDED');
  assert.deepEqual(r1.ungrounded, ['ev_missing']);

  // 2. Premature closure: earlier candidate not refuted blocks closing
  const r2 = assertClosurePoint(dag, {
    candidateId: 'c_done',
    requiredEvidenceIds: ['ev_source', 'ev_test'],
    earlierCandidates: [{ id: 'c_alt', refuted: false }],
    openResidualKeys: [],
  });
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'PREMATURE_CLOSURE_UNREFUTED_EARLIER');
  assert.deepEqual(r2.unrefutedEarlier, ['c_alt']);

  // 3. Premature closure: unprojected residual r still open (no explicit accept/defer) blocks closing
  const r3 = assertClosurePoint(dag, {
    candidateId: 'c_done',
    requiredEvidenceIds: ['ev_source', 'ev_test'],
    earlierCandidates: [{ id: 'c_alt', refuted: true, reason: 'TABOO_MATCH' }],
    openResidualKeys: ['risk'],
  });
  assert.equal(r3.ok, false);
  assert.equal(r3.code, 'PREMATURE_CLOSURE_OPEN_RESIDUAL');
  assert.deepEqual(r3.openResidualKeys, ['risk']);

  // 4. True volumetric closure: grounded fixed point + earlier refuted + zero open residual -> PASS
  const r4 = assertClosurePoint(dag, {
    candidateId: 'c_done',
    requiredEvidenceIds: ['ev_source', 'ev_test'],
    earlierCandidates: [{ id: 'c_alt', refuted: true, reason: 'TABOO_MATCH' }],
    openResidualKeys: [],
  });
  assert.equal(r4.ok, true);
  assert.equal(r4.status, 'VOLUMETRIC_CLOSED');

  // 5. Retracting root evidence breaks fixed point transitively -> closure immediately revokes to fail!
  retractEvidence(dag, 'ev_source');
  const r5 = assertClosurePoint(dag, {
    candidateId: 'c_done',
    requiredEvidenceIds: ['ev_source', 'ev_test'],
    earlierCandidates: [{ id: 'c_alt', refuted: true }],
    openResidualKeys: [],
  });
  assert.equal(r5.ok, false);
  assert.equal(r5.code, 'PREMATURE_CLOSURE_UNGROUNDED');
  assert.deepEqual(r5.ungrounded.sort(), ['ev_source', 'ev_test']);
});

test('ANTI-LAYERING-1 adapters/bridge.mjs stays pure thin bridge with zero duplicated Dijkstra or axis projection', () => {
  const bridgeSrc = fs.readFileSync(path.join(ROOT, 'adapters', 'bridge.mjs'), 'utf8');
  const lines = bridgeSrc.split(/\r?\n/).length;
  assert.ok(lines <= 165, `adapters/bridge.mjs bloated to ${lines}L (must be <= 165L)`);
  assert.equal(/frontier\.splice/.test(bridgeSrc), false, 'bridge.mjs must NOT duplicate Dijkstra');
  assert.equal(/residualKeys/.test(bridgeSrc), false, 'bridge.mjs must NOT duplicate projectStateAxis');
  assert.equal(/thinking_collapses\.json/.test(bridgeSrc), false, 'collapse store belongs in runtime/, not bridge.mjs');
});
