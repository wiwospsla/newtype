// Facet Routing v2 (writeSet mutex + fencingToken + explicit handoff + dependsOn + Accept + Verify)
// + AI / User Dual Projection over the SAME event prefix with SHA256 & facts reconciliation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createFacetLedgerV2,
  splitFacetsV2,
  claimFacetV2,
  handoffFacetV2,
  projectDualViewV2,
  verifyDualViewAlignmentV2,
} from '../runtime/invariant_sentinel.mjs';
import { computeTrajectoryHash } from '../runtime/chain_auditor.mjs';

test('DUAL-Z1 facet routing v2 prevents writeSet conflict and stale fencingToken writes', () => {
  let led = createFacetLedgerV2();
  led = splitFacetsV2(led, {
    intentId: 'int_1',
    facets: [
      { facetId: 'f_ui', writeSet: ['src/ui.js'], dependsOn: [] },
      { facetId: 'f_fix', writeSet: ['src/ui.js'], dependsOn: [] },
      { facetId: 'f_doc', writeSet: ['docs/a.md'], dependsOn: [] },
    ],
  }).ledger;

  const cA = claimFacetV2(led, { facetId: 'f_ui', owner: 'agent_a', now: 100, leaseMs: 50 });
  assert.equal(cA.ok, true);
  assert.equal(cA.task.fencingToken, 1);

  const cConflict = claimFacetV2(cA.ledger, { facetId: 'f_fix', owner: 'agent_b', now: 120, leaseMs: 50 });
  assert.equal(cConflict.ok, false);
  assert.equal(cConflict.code, 'WRITESET_CONFLICT');

  const cDoc = claimFacetV2(cA.ledger, { facetId: 'f_doc', owner: 'agent_c', now: 120, leaseMs: 50 });
  assert.equal(cDoc.ok, true);

  const cTake = claimFacetV2(cDoc.ledger, { facetId: 'f_fix', owner: 'agent_b', now: 200, leaseMs: 100 });
  assert.equal(cTake.ok, true);
  assert.equal(cTake.task.fencingToken, 3);

  const staleHo = handoffFacetV2(cTake.ledger, {
    facetId: 'f_ui', fromOwner: 'agent_a', toOwner: 'reviewer', fencingToken: 1, evidenceRef: 'ev-1', summary: 'zombie write',
  });
  assert.equal(staleHo.ok, false);
  assert.equal(staleHo.code, 'STALE_FENCING_TOKEN');

  const okHo = handoffFacetV2(cTake.ledger, {
    facetId: 'f_fix', fromOwner: 'agent_b', toOwner: 'reviewer', fencingToken: 3, evidenceRef: 'ev-2', summary: 'ready',
  });
  assert.equal(okHo.ok, true);
  assert.equal(okHo.task.state, 'offered');
});

test('DUAL-Z2/Z3 AI & User v2 projections share identical SHA256 facts, catch tampered view, and preserve history hash', () => {
  let led = createFacetLedgerV2();
  led = splitFacetsV2(led, {
    intentId: 'int_2',
    facets: [{ facetId: 'f_core', writeSet: ['core.mjs'], dependsOn: [] }],
  }).ledger;
  const r1 = claimFacetV2(led, { facetId: 'f_core', owner: 'agent_a', now: 10, leaseMs: 50 });
  const rHo = handoffFacetV2(r1.ledger, {
    facetId: 'f_core', fromOwner: 'agent_a', toOwner: 'qa', fencingToken: 1, evidenceRef: 'ev-core', summary: 'handoff',
  });
  assert.equal(rHo.ok, true);

  const aiView = projectDualViewV2(rHo.ledger, 'ai');
  const userView = projectDualViewV2(rHo.ledger, 'user');
  assert.equal(aiView.stackSHA256, userView.stackSHA256);
  assert.ok(Array.isArray(aiView.view.openFacets) && Array.isArray(aiView.view.facets));
  assert.ok(typeof userView.view.progressSummary === 'string');
  assert.equal(verifyDualViewAlignmentV2(aiView, userView).ok, true);

  const tamperedUser = structuredClone(userView);
  tamperedUser.facts.f_core.state = 'verified';
  const mismatch = verifyDualViewAlignmentV2(aiView, tamperedUser);
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, 'DUAL_VIEW_DIVERGENCE');

  const fullHash = computeTrajectoryHash(rHo.ledger.events);
  const erasedHash = computeTrajectoryHash(rHo.ledger.events.filter((e) => e.type !== 'TASK_HANDOFF'));
  assert.notEqual(fullHash, erasedHash);
});
