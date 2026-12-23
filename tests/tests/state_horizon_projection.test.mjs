// RED test: Stage 4B - StatePackage axis projection (horizon h + preserved latent residual r = s \ h + switchable axes)
// grounded in 《全部_大包》《高维低维_精神与量子的统一_v1.md》 & 《事件流_视界与主观动势能_v1.md》.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createStateSpace,
  switchStateSpace,
  updateStateSpace,
  inspectStateSpace,
  projectStateAxis,
} from '../runtime/legitimacy.mjs';

test('NT-S4B-HORIZON projectStateAxis splits high-dim state s into horizon h and explicit latent residual r without losing s', () => {
  const sp = createStateSpace();
  const h = switchStateSpace(sp, 's_creative');
  updateStateSpace(sp, h, {
    factPatch: { goal: 'ship', cost: 4, emotion: 'tense', unvoicedRisk: 'migration' },
    learnedEntry: { rule: 'keep_residual_r', evidence: 'ev-1' },
  });

  // Project onto ['goal', 'cost'] -> horizon has only those 2 keys, residual preserves ['emotion', 'unvoicedRisk']!
  const p1 = projectStateAxis(sp, 's_creative', ['goal', 'cost']);
  assert.equal(p1.ok, true);
  assert.deepEqual(p1.horizon, { goal: 'ship', cost: 4 });
  assert.deepEqual(p1.residualKeys.sort(), ['emotion', 'unvoicedRisk']);
  assert.equal(p1.coverageRatio, 0.5);
  assert.equal(p1.collapsedWarning, true);
  assert.equal(p1.switchable, true);

  // Switch axis to ['emotion', 'unvoicedRisk'] -> full state s must be untouched & newly illuminated!
  const p2 = projectStateAxis(sp, 's_creative', ['emotion', 'unvoicedRisk']);
  assert.deepEqual(p2.horizon, { emotion: 'tense', unvoicedRisk: 'migration' });
  assert.deepEqual(p2.residualKeys.sort(), ['cost', 'goal']);

  // Original state package remains completely intact after multiple projections
  const full = inspectStateSpace(sp, 's_creative');
  assert.equal(Object.keys(full.facts).length, 4);
  assert.equal(full.learned.length, 1);

  // Unknown state fails cleanly
  const bad = projectStateAxis(sp, 'nonexistent', ['goal']);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'UNKNOWN_STATE');
});
