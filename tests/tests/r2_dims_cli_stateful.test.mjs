// R2 Stone-Mountain Refactor Falsification Suite: Stateful C / L / I Operators & Real Retraction
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../dims/C.mjs';
import * as L from '../dims/L.mjs';
import * as I from '../dims/I.mjs';
import { runRetractExperiment } from '../runtime/facade_helpers.mjs';

test('R2-1 dims/C asCOperator carries cross-round store, links derivedFrom, and retracts dependent beliefs', () => {
  const op = C.asCOperator();
  const r1 = op.run({
    existence_state: {
      state: {
        events: [
          { id: 'P1', contextKey: 'sc_P1', cue: 'c', action: 'a', outcome: 'ok', verbatimRef: 'ref-p1', derivedFrom: [] },
          { id: 'Dep', contextKey: 'sc_Dep', cue: 'c', action: 'a', outcome: 'ok', verbatimRef: 'ref-d', derivedFrom: ['c-P1'] },
          { id: 'Indep', contextKey: 'sc_Indep', cue: 'c', action: 'a', outcome: 'ok', verbatimRef: 'ref-i', derivedFrom: [] },
        ],
      },
    },
  });
  const store1 = r1.confirmation_state.store;
  assert.ok(store1.active.sc_P1 && store1.active.sc_Dep && store1.active.sc_Indep);

  // Round 2: pass prior confirmation_state + retract c-P1 -> c-Dep must be invalidated while c-Indep remains intact
  const r2 = op.run({
    confirmation_state: { store: store1 },
    existence_state: { state: { events: [], retractedIds: ['c-P1'] } },
  });
  const store2 = r2.confirmation_state.store;
  assert.equal(Boolean(store2.active.sc_P1), false, 'retracted premise must leave active set');
  assert.equal(Boolean(store2.active.sc_Dep), false, 'dependent belief must be invalidated on premise retraction');
  assert.equal(Boolean(store2.active.sc_Indep), true, 'independent belief must stay intact');
});

test('R2-2 dims/L asLOperator preserves cross-round conduit graph edges instead of rebuilding empty graph', () => {
  const op = L.asLOperator();
  const g0 = L.createConduitGraph();
  L.addConduitEdge(g0, { id: 'persist-edge', from: 'A', to: 'B', weight: 0.9 });

  const r = op.run({
    topology_connectivity: { graph: g0 },
    existence_state: { complex: { points: { B: {}, C: {} } } },
  });
  const edges = r.topology_connectivity.graph.edges;
  assert.ok(edges['persist-edge'], 'cross-round edge from prior graph must be preserved');
  assert.ok(Object.values(edges).some((e) => e.from === 'B' && e.to === 'C'), 'new edge must be added');
});

test('R2-3 dims/I asIOperator carries cross-round UCB state and returns ucb handle so settled decisions persist', () => {
  const op = I.asIOperator();
  const ucb0 = I.createDelayedUcb();
  const d = I.chooseAction(ucb0, { contextBucket: 'default', actions: ['hold', 'advance'] });
  const settled = I.settleDelayedReward(ucb0, { decisionId: d.decisionId, receiptId: 'rcpt-1', reward: 1.0 });
  assert.equal(settled.ok, true);

  const r = op.run({
    attention_allocation: { ucb: ucb0 },
    operation_flux: { reynolds: { re: 0.5 } },
    topology_connectivity: { graph: L.createConduitGraph() },
  });
  assert.ok(r.attention_allocation.ucb, 'asIOperator must return ucb for cross-round carry-over');
  const settledMetric = r.attention_allocation.metrics.find((m) => m.metric === 'settled');
  assert.equal(settledMetric?.value, 1, 'settled UCB decisions from round 1 must persist into round 2 metrics');
});

test('R2-4 runRetractExperiment accepts real claims/retractId while keeping zero-arg compatibility', () => {
  const compat = runRetractExperiment();
  assert.equal(compat.dependentRetracted, true);
  assert.equal(compat.independentIntact, true);

  const real = runRetractExperiment({
    claims: [
      { id: 'E1', claim: 'evidence', scope: 'sc_E1', verbatimRef: 'r1' },
      { id: 'B1', claim: 'belief', scope: 'sc_B1', verbatimRef: 'r2', derivedFrom: ['E1'] },
      { id: 'X1', claim: 'other', scope: 'sc_X1', verbatimRef: 'r3' },
    ],
    retractId: 'E1',
  });
  assert.equal(real.dependentRetracted, true);
  assert.equal(real.independentIntact, true);
  assert.deepEqual(real.retractedId, 'E1');
});
