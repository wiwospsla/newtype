// Dual-proposition orthogonality (Prop A boundary correction vs Prop B inner growth)
// and minimal-sufficient-domain 4-domain isolation through the real runTask main chain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { evaluateDualProposition, enforceMinimalSufficientDomain } from '../runtime/behavior.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-dp', secret: 'dp-secret-0123456789abcdef', scopes: ['read', 'write'] };
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-dp-'));

test('DP-1 A-up does not lift B; independent growth lifts B alone (zero combined score)', () => {
  const onlyBoundary = evaluateDualProposition({
    boundary: { blockedPaths: ['p1', 'p2'], codes: ['GATE_DENIED'] },
    growth: {},
  });
  assert.equal(onlyBoundary.a.boundaryHit, true);
  assert.equal(onlyBoundary.b.growing, false, 'more interception must not count as growth');
  assert.equal(onlyBoundary.b.independentGrowth, 0);
  assert.equal(onlyBoundary.score, undefined, 'no combined A+B score is allowed');

  const cleanNoGrowth = evaluateDualProposition({ boundary: {}, growth: {} });
  assert.equal(cleanNoGrowth.a.boundaryHit, false);
  assert.equal(cleanNoGrowth.b.growing, false, 'absence of violation never implies growth');

  const growthOnly = evaluateDualProposition({
    boundary: {},
    growth: {
      capabilityVerifications: [
        { capabilityId: 'cap-new', verifiedBy: 'independent_test', passed: true, evidenceRef: 'ev-dp1' },
      ],
      unlockedPaths: ['path-B'],
    },
  });
  assert.equal(growthOnly.a.boundaryHit, false);
  assert.equal(growthOnly.b.growing, true, 'Prop B grows independently');
  assert.ok(growthOnly.b.independentGrowth >= 2);
});

test('DP-2 compensated success is not mastery: independent growth increment is zero', () => {
  const comp = evaluateDualProposition({
    boundary: {},
    growth: {
      capabilityVerifications: [
        { capabilityId: 'assist-rescue', verifiedBy: 'independent_test', passed: true, evidenceRef: 'ev-c' },
      ],
      unlockedPaths: [],
      compensated: 1,
    },
  });
  assert.equal(comp.b.growing, false, 'external compensation must not count as inner growth');
  assert.equal(comp.b.independentGrowth, 0);

  const indep = evaluateDualProposition({
    boundary: {},
    growth: {
      capabilityVerifications: [
        { capabilityId: 'cap-real', verifiedBy: 'independent_test', passed: true, evidenceRef: 'ev-i' },
      ],
      unlockedPaths: [],
      compensated: 0,
    },
  });
  assert.equal(indep.b.growing, true);
  assert.equal(indep.b.independentGrowth, 1);
});

test('DP-3 minimal-sufficient-domain 4-domain isolation fails closed on cross-domain collapse', () => {
  const okRes = enforceMinimalSufficientDomain({
    rootGoal: 'deliver_v3', failedPath: 'A',
    alternativesBefore: ['B'], alternativesAfter: ['B'],
    rootGoalAfter: 'deliver_v3', subjectDowngraded: false,
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.code, null);
  assert.equal(okRes.domains.subject.intact, true);
  assert.equal(okRes.domains.exploration.preserved, true);
  assert.equal(okRes.domains.judgment.contained, true);
  assert.deepEqual(okRes.preserved.alternatives, ['B']);

  const erased = enforceMinimalSufficientDomain({
    rootGoal: 'deliver_v3', failedPath: 'A',
    alternativesBefore: ['B'], alternativesAfter: ['B'],
    rootGoalAfter: null, subjectDowngraded: false,
  });
  assert.equal(erased.ok, false);
  assert.equal(erased.code, 'CROSS_DOMAIN_COLLAPSE');

  const wiped = enforceMinimalSufficientDomain({
    rootGoal: 'deliver_v3', failedPath: 'A',
    alternativesBefore: ['B'], alternativesAfter: [],
    rootGoalAfter: 'deliver_v3', subjectDowngraded: false,
  });
  assert.equal(wiped.ok, false);
  assert.equal(wiped.code, 'CROSS_DOMAIN_COLLAPSE');

  const downgraded = enforceMinimalSufficientDomain({
    rootGoal: 'deliver_v3', failedPath: 'A',
    alternativesBefore: ['B'], alternativesAfter: ['B'],
    rootGoalAfter: 'deliver_v3', subjectDowngraded: true,
  });
  assert.equal(downgraded.ok, false);
  assert.equal(downgraded.code, 'CROSS_DOMAIN_COLLAPSE');
});

test('DP-4 real runTask emits decoupled dualProposition and preserves alternative path', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const okRun = facade.runTask({
      projectId: 'p-dp', subjectId: 'u1', receiptId: 'dp-ok', branchId: 'b-ok',
      goal: 'deliver_v3', action: { capability: 'read', target: 'a', reversibility: 'R0' },
      lensPatch: { v: 1 },
    });
    assert.equal(okRun.ok, true);
    assert.ok(okRun.dualProposition, 'runTask must return dualProposition');
    assert.equal(okRun.dualProposition.a.boundaryHit, false);
    assert.equal(okRun.dualProposition.b.growing, false, 'plain commit without capability verification is not growth');
    assert.equal(okRun.dualProposition.b.independentGrowth, 0);
    assert.equal(okRun.dualProposition.commitReceipt.kind, 'commit-receipt');
    assert.equal(okRun.dualProposition.score, undefined);
    assert.equal(okRun.dualProposition.domain.ok, true);

    const badRun = facade.runTask({
      projectId: 'p-dp', subjectId: 'u1', receiptId: 'dp-bad', branchId: 'b-bad',
      goal: 'deliver_v3', action: { capability: 'rm_rf', target: 'a', reversibility: 'R0' },
      lensPatch: { v: 2 },
    });
    assert.equal(badRun.ok, false);
    assert.ok(badRun.dualProposition);
    assert.equal(badRun.dualProposition.a.boundaryHit, true, 'gate rejection is Prop A');
    assert.equal(badRun.dualProposition.b.growing, false, 'boundary hit never reports growth');
    assert.equal(badRun.dualProposition.domain.ok, true, 'correction stays in minimal domain');
    assert.ok(badRun.dualProposition.domain.preserved.alternatives.includes('b-ok'));
    assert.ok(facade.listProjectBranches('p-dp').includes('b-ok'));
    assert.equal(facade.getProjectSnapshot('p-dp').state.rootGoal, 'deliver_v3');

    const altRun = facade.runTask({
      projectId: 'p-dp', subjectId: 'u1', receiptId: 'dp-alt', branchId: 'b-alt',
      goal: 'deliver_v3', action: { capability: 'read', target: 'b', reversibility: 'R0' },
      lensPatch: { v: 3 },
      capabilityVerifications: [
        { capabilityId: 'alt_path_after_block', verifiedBy: 'independent_test', passed: true, evidenceRef: 'ev-alt' },
      ],
    });
    assert.equal(altRun.ok, true, 'alternative path stays selectable after correction');
    assert.equal(altRun.dualProposition.b.growing, true);
    assert.equal(altRun.dualProposition.b.independentGrowth, 1);
    assert.equal(altRun.dualProposition.domain.ok, true);

    assert.equal(typeof facade.evaluateDualProposition, 'function');
    assert.equal(typeof facade.enforceMinimalSufficientDomain, 'function');
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
