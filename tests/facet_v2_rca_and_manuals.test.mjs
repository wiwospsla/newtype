// RED test: NewType v3 FacetLedger v2 + RCA 5-step gate + Lesson Guard + Single-source Dual Manuals (Z1-Z7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createFacetLedgerV2,
  splitFacetsV2,
  claimFacetV2,
  handoffFacetV2,
  acceptFacetV2,
  verifyFacetV2,
  recordUserDecisionV2,
  runRcaGate,
  checkLessonGuards,
  buildDualManualsFromRegistry,
} from '../runtime/invariant_sentinel.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

test('FACET-V2-Z1/Z2/Z3/Z5/Z7 dependsOn blocking, DFS cycle reject, explicit Accept, independent Verify, UserDecision replay guard', () => {
  let l = createFacetLedgerV2();

  // Z2: cycle A -> B -> C -> A rejected with zero write
  const cyc = splitFacetsV2(l, {
    intentId: 'cyc',
    facets: [
      { facetId: 'A', writeSet: ['a.js'], dependsOn: ['C'] },
      { facetId: 'B', writeSet: ['b.js'], dependsOn: ['A'] },
      { facetId: 'C', writeSet: ['c.js'], dependsOn: ['B'] },
    ],
  });
  assert.equal(cyc.ok, false);
  assert.equal(cyc.code, 'DEP_CYCLE');
  assert.equal(Object.keys(l.facets).length, 0, 'cycle must leave ledger untouched');

  // Unknown dependency rejected
  const unk = splitFacetsV2(l, {
    intentId: 'unk',
    facets: [{ facetId: 'A', writeSet: ['a.js'], dependsOn: ['GHOST'] }],
  });
  assert.equal(unk.ok, false);
  assert.equal(unk.code, 'DEP_UNKNOWN');

  // Valid DAG: A -> B
  const sp = splitFacetsV2(l, {
    intentId: 'ok',
    facets: [
      { facetId: 'A', writeSet: ['a.js'], dependsOn: [] },
      { facetId: 'B', writeSet: ['b.js'], dependsOn: ['A'] },
    ],
  });
  assert.equal(sp.ok, true);
  l = sp.ledger;

  // Z1: claiming B before A is verified MUST fail DEP_UNMET
  const earlyB = claimFacetV2(l, { facetId: 'B', owner: 'worker_b', now: 10, leaseMs: 100 });
  assert.equal(earlyB.ok, false);
  assert.equal(earlyB.code, 'DEP_UNMET');

  // Claim A -> handoff to qa_u -> Z5: verify before Accept fails NOT_ACCEPTED
  const cA = claimFacetV2(l, { facetId: 'A', owner: 'worker_a', now: 10, leaseMs: 100 });
  assert.equal(cA.ok, true);
  const hoA = handoffFacetV2(cA.ledger, { facetId: 'A', fromOwner: 'worker_a', toOwner: 'qa_u', fencingToken: 1, evidenceRef: 'ev-a' });
  assert.equal(hoA.ok, true);
  const noAcc = verifyFacetV2(hoA.ledger, { facetId: 'A', verifier: 'qa_u', evidenceRef: 'ev-a' });
  assert.equal(noAcc.ok, false);
  assert.equal(noAcc.code, 'NOT_ACCEPTED');

  // Accept A by qa_u -> Z3: self-verify by worker_a MUST fail SELF_VERIFY!
  const accA = acceptFacetV2(hoA.ledger, { facetId: 'A', actor: 'qa_u' });
  assert.equal(accA.ok, true);
  const selfVer = verifyFacetV2(accA.ledger, { facetId: 'A', verifier: 'worker_a', evidenceRef: 'ev-a' });
  assert.equal(selfVer.ok, false);
  assert.equal(selfVer.code, 'SELF_VERIFY');

  // Independent verify by qa_u succeeds and unlocks B!
  const okVer = verifyFacetV2(accA.ledger, { facetId: 'A', verifier: 'qa_u', evidenceRef: 'ev-a' });
  assert.equal(okVer.ok, true);
  const claimB = claimFacetV2(okVer.ledger, { facetId: 'B', owner: 'worker_b', now: 20, leaseMs: 100 });
  assert.equal(claimB.ok, true);

  // Z7: UserDecision written into same event stream + duplicate decisionId rejected
  const dec1 = recordUserDecisionV2(claimB.ledger, {
    decisionId: 'dec-1', facetId: 'B', choice: 'cancel', reason: 'scope cut', actor: 'human',
  });
  assert.equal(dec1.ok, true);
  assert.equal(dec1.ledger.facets.B.state, 'cancelled');
  assert.ok(dec1.ledger.events.some((e) => e.type === 'USER_DECISION' && e.decisionId === 'dec-1'));
  const decDup = recordUserDecisionV2(dec1.ledger, {
    decisionId: 'dec-1', facetId: 'B', choice: 'cancel', reason: 'replay', actor: 'human',
  });
  assert.equal(decDup.ok, false);
  assert.equal(decDup.code, 'DECISION_REPLAY');
});

test('RCA-AND-GUARDS 5-step RCA gate blocks missing probe/self-verify & Lesson Guards catch real anti-patterns', () => {
  const noProbe = runRcaGate({
    incident: { intent: 'fix ui', expected: 'open', actual: 'blocked' },
    repro: null, cause: { firstViolation: 'fixed overlay' },
    patch: { diff: 'css' }, verdict: { runner: 'other', passed: true },
  });
  assert.equal(noProbe.ok, false);
  assert.equal(noProbe.failedStep, 'S2_REPRO');

  const selfVerify = runRcaGate({
    incident: { intent: 'fix ui', expected: 'open', actual: 'blocked', owner: 'agent_x' },
    repro: { command: 'edge hit', exitCode: 1 },
    cause: { firstViolation: 'position:fixed', counterTest: 'hit_test' },
    patch: { diff: 'relative', ruleId: 'R-HIT', guardId: 'G-HIT', regression: 'pass' },
    verdict: { runner: 'agent_x', passed: true },
  });
  assert.equal(selfVerify.ok, false);
  assert.equal(selfVerify.code, 'SELF_VERIFY');

  const goodRca = runRcaGate({
    incident: { intent: 'fix ui', expected: 'open', actual: 'blocked', owner: 'agent_x' },
    repro: { command: 'edge hit', exitCode: 1 },
    cause: { firstViolation: 'position:fixed', counterTest: 'hit_test' },
    patch: { diff: 'relative', ruleId: 'R-HIT', guardId: 'G-HIT', regression: 'pass' },
    verdict: { runner: 'independent_cua', passed: true },
  });
  assert.equal(goodRca.ok, true);

  // Structural guard catches empty check rule & missing [hidden] CSS
  const badGuards = checkLessonGuards({
    rule: { id: 'r1', structuralRule: 'be careful', check: '' },
    html: '<style>.track{display:grid}</style><div hidden></div>',
  });
  assert.equal(badGuards.ok, false);
  assert.ok(badGuards.violations.some((v) => v.code === 'RULE_WITHOUT_CHECK'));
  assert.ok(badGuards.violations.some((v) => v.code === 'MISSING_HIDDEN_CSS_GUARD'));
});

test('MANUALS-Z4 single-source capability_registry generates separated AI_MANUAL and USER_GUIDE with zero contamination', () => {
  const regPath = path.join(ROOT, 'contracts', 'capability_registry.json');
  const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
  const { aiManual, userGuideMd, audit } = buildDualManualsFromRegistry(reg);
  assert.equal(audit.ok, true);
  assert.equal(aiManual.actions.length, reg.actions.length);
  assert.ok(aiManual.actions.every((a) => a.actionId && a.path && a.preconditions && a.errors && a.selfRescue));
  // USER_GUIDE MUST NOT leak raw JSON schema, internal HTTP paths, or error codes!
  assert.equal(/\/api\/|inputSchema|DEP_UNMET|SELF_VERIFY/.test(userGuideMd), false,
    'USER_GUIDE must stay pure human language without raw API paths or error codes');
  assert.ok(userGuideMd.includes('撤回') && userGuideMd.includes('风险'));
});
