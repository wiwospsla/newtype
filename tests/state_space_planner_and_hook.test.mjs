// RED test: NewType v3 Stage 4 - Emergent self-closed StatePackage (epoch-isolated switching & learning inspector),
// Intent <-> Behavior Space Dijkstra-lite optimal step planner (taboo & cost respecting),
// and safe fail-open external DSH sidecar hook (2s timeout, zero host edits).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createStateSpace,
  switchStateSpace,
  updateStateSpace,
  inspectStateSpace,
  planOptimalSteps,
} from '../runtime/legitimacy.mjs';
import { runDshSidecarHook } from '../tools/dsh_external_brain_hook.mjs';

test('NT-S4-Z1 emergent StatePackage isolates learning/facts across switches and rejects stale epoch writes', () => {
  const sp = createStateSpace();
  const hA = switchStateSpace(sp, 'state_alpha');
  const wA = updateStateSpace(sp, hA, {
    factPatch: { stepCount: 9 },
    learnedEntry: { rule: 'use_real_pointer', evidence: 'ev-hit-1' },
    loopEntry: { steps: ['probe', 'fix'], outcome: 'ok' },
  });
  assert.equal(wA.ok, true);

  // Switch to state_beta -> completely isolated, epoch incremented!
  const hB = switchStateSpace(sp, 'state_beta');
  assert.ok(hB.epoch > hA.epoch);
  const inspB = inspectStateSpace(sp, 'state_beta');
  assert.equal(inspB.facts.stepCount, undefined);
  assert.equal(inspB.learned.length, 0);

  // Stale handle hA MUST be rejected after switching to B!
  const stale = updateStateSpace(sp, hA, { factPatch: { stepCount: 1 } });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'STALE_STATE_EPOCH');

  // Switch back to alpha -> everything intact & inspectable
  const inspA = inspectStateSpace(sp, 'state_alpha');
  assert.equal(inspA.facts.stepCount, 9);
  assert.equal(inspA.learned.length, 1);
  assert.equal(inspA.loops.length, 1);
});

test('NT-S4-Z2 Dijkstra optimal step planner respects taboos and picks lowest-cost valid path', () => {
  const actions = [
    { id: 'shortcut_taboo', from: 'S', to: 'G', cost: 1, taboo: true },
    { id: 'direct_expensive', from: 'S', to: 'G', cost: 9 },
    { id: 'via_mid_1', from: 'S', to: 'M', cost: 2 },
    { id: 'via_mid_2', from: 'M', to: 'G', cost: 2 },
  ];
  const r = planOptimalSteps({ start: 'S', goal: 'G', actions, budget: 10 });
  assert.equal(r.status, 'OPTIMAL');
  assert.deepEqual(r.steps, ['via_mid_1', 'via_mid_2']);
  assert.equal(r.totalCost, 4);

  // Tight budget returns UNKNOWN (honest!)
  const low = planOptimalSteps({ start: 'S', goal: 'G', actions, budget: 3 });
  assert.equal(low.status, 'UNKNOWN');

  // Unreachable target returns UNREACHABLE
  const none = planOptimalSteps({ start: 'S', goal: 'Z', actions, budget: 10 });
  assert.equal(none.status, 'UNREACHABLE');
});

test('NT-S4-HOOK external DSH sidecar hook is fail-open under timeout/offline and never throws', async () => {
  const offline = await runDshSidecarHook({
    url: 'http://127.0.0.1:1/unreachable',
    timeoutMs: 150,
    event: { kind: 'turn_end', mode: 'COMMIT', text: '接下来立刻开跑', toolReceipts: [] },
  });
  assert.equal(offline.allowProceed, true, 'sidecar must always fail-open so DSH never crashes');
  assert.equal(offline.degraded, true);
  assert.ok(offline.localPromiseCheck && offline.localPromiseCheck.code === 'BROKEN_PROMISE');
});
