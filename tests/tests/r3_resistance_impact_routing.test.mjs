// R3 Stone-Mountain Refactor Falsification Suite: Real Branch Resistance & Reverse Impact Drive Routing
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFractalTree, extendBranch, postResistance, readResistances, listActiveBranches } from '../kernel/fractal_tree.mjs';
import { computeReverseImpact } from '../runtime/ingest.mjs';
import { evaluateRoute } from '../runtime/facade_helpers.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-r3', secret: 'r3-secret', epoch: 1 };
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nt-r3-'));

test('R3-1 evaluateRoute uses live activeBranches & real fractal_tree resistance instead of fixed demo candidates', () => {
  let tree = createFractalTree({ rootGoal: 'r3_goal', gate: ['read'] });
  const e1 = extendBranch(tree, { id: 'branch-a', parentId: tree.rootId, rootGoal: 'r3_goal', gate: ['read'] });
  assert.equal(e1.ok, true); tree = e1.tree;
  const e2 = extendBranch(tree, { id: 'branch-b', parentId: tree.rootId, rootGoal: 'r3_goal', gate: ['read'] });
  assert.equal(e2.ok, true); tree = e2.tree;

  const pr = postResistance(tree, { fromBranch: 'branch-a', kind: 'RUNTIME_ERROR', detail: 'disk locked', evidenceRef: 'ev-1' });
  assert.equal(pr.ok, true); tree = pr.tree;

  const res = evaluateRoute({
    viewpoint: 'understand',
    activeBranches: listActiveBranches(tree),
    resistances: readResistances(tree),
  });
  assert.equal(res.candidateSource, 'LIVE_BRANCHES');
  assert.equal(res.resistanceApplied, true);
  assert.equal(res.chosen, 'branch-b', `resisted branch-a should lose to clean branch-b, got ${res.chosen}`);
});

test('R3-2 evaluateRoute consumes real computeReverseImpact blast radius to prefer lower-impact route', () => {
  const adjacency = {
    'a.mjs': ['hub.mjs'],
    'b.mjs': ['hub.mjs'],
    'c.mjs': ['a.mjs'],
    'hub.mjs': [],
    'leaf.mjs': [],
  };
  const hubImpact = computeReverseImpact(adjacency, 'hub.mjs');
  const leafImpact = computeReverseImpact(adjacency, 'leaf.mjs');
  assert.equal(hubImpact.length, 3);
  assert.equal(leafImpact.length, 0);

  const res = evaluateRoute({
    viewpoint: 'frugal',
    activeBranches: ['hub.mjs', 'leaf.mjs'],
    impactByRoute: { 'hub.mjs': hubImpact, 'leaf.mjs': leafImpact },
  });
  assert.equal(res.impactApplied, true);
  assert.equal(res.chosen, 'leaf.mjs', `high blast-radius hub.mjs should lose to leaf.mjs, got ${res.chosen}`);
});

test('R3-3 production facade.runTask(mode:explore) routes via live branch resistances with zero side effects', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const r1 = facade.runTask({
      projectId: 'p-r3', subjectId: 'u1', receiptId: 'r3-1', branchId: 'branch-alpha',
      goal: 'ship_r3', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { step: 1 },
    });
    assert.equal(r1.ok, true);
    const r2 = facade.runTask({
      projectId: 'p-r3', subjectId: 'u1', receiptId: 'r3-2', branchId: 'branch-beta',
      goal: 'ship_r3', action: { capability: 'read', target: 'b', reversibility: 'R0' }, lensPatch: { step: 2 },
    });
    assert.equal(r2.ok, true);

    const pr = facade.postBranchResistance('p-r3', {
      fromBranch: 'branch-alpha', kind: 'EXTERNAL_BLOCK', detail: 'port 18911 busy', evidenceRef: 'ev-r3-port',
    });
    assert.equal(pr.ok, true);

    const exp = facade.runTask({ projectId: 'p-r3', subjectId: 'u1', goal: 'ship_r3', mode: 'explore' });
    assert.equal(exp.ok, true);
    assert.equal(exp.exploreProof.provedZeroSideEffects, true);
    assert.equal(exp.routePlan.candidateSource, 'LIVE_BRANCHES');
    assert.equal(exp.routePlan.resistanceApplied, true);
    assert.equal(exp.routePlan.chosen, 'branch-beta');
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
