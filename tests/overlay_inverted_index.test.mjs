// RED test: Multi-feature overlay inverted index + order-tagged residual diagnostics in runtime/learning.mjs.
// Honors GPT anti-fake-pattern counterexamples:
//   Z1: Intersection matches plain logical AND (no magical claims).
//   Z2: Logical overlay order vs physical optimizer order is explicitly declared; residual records orderApplied.
//   Z3: Residual diagnostic distinguishes two datasets with IDENTICAL hits & global distribution (conditional distribution).
//   Z4: Duplicate features are deduplicated and revoked/expired items are excluded properly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createLearningSpace,
  proposeSkillChunk,
  revokeLearnedSkill,
  overlayIndexQuery,
} from '../runtime/learning.mjs';

function seedSkill(space, { skillId, trigger, boundary, expected, tags = [] }) {
  return proposeSkillChunk(space, {
    skillId, trigger, boundary, action: `act:${skillId}`, expected, evidenceRef: `ev:${skillId}`, tags,
  }, {
    holdoutCases: [{ passed: true, baselineSteps: 5, skillSteps: 2 }],
  });
}

test('OVERLAY-Z1 multi-feature intersection matches exact logical AND and excludes revoked skills', () => {
  const space = createLearningSpace({ keyConfig: { activeKeyId: 'k1', keys: { k1: 's1' } } });
  seedSkill(space, { skillId: 's1', trigger: 't_fix', boundary: 'read', expected: 'ok', tags: ['safe', 'fast'] });
  seedSkill(space, { skillId: 's2', trigger: 't_fix', boundary: 'read', expected: 'ok', tags: ['safe', 'slow'] });
  seedSkill(space, { skillId: 's3', trigger: 't_fix', boundary: 'write', expected: 'ok', tags: ['safe', 'fast'] });
  seedSkill(space, { skillId: 's4', trigger: 't_other', boundary: 'read', expected: 'ok', tags: ['safe', 'fast'] });

  const q1 = overlayIndexQuery(space, [
    { feature: 'trigger', value: 't_fix' },
    { feature: 'boundary', value: 'read' },
    { feature: 'tag', value: 'fast' },
  ], { mode: 'lookup' });
  assert.equal(q1.ok, true);
  assert.deepEqual(q1.hitIds, ['s1']);
  assert.equal(q1.layers, undefined, 'lookup mode stays lightweight without residual trace');

  // Revoke s1 -> must drop out cleanly
  revokeLearnedSkill(space, 's1', { reason: 'regressed' });
  const q2 = overlayIndexQuery(space, [
    { feature: 'trigger', value: 't_fix' },
    { feature: 'boundary', value: 'read' },
    { feature: 'tag', value: 'fast' },
  ], { mode: 'lookup' });
  assert.deepEqual(q2.hitIds, []);
});

test('OVERLAY-Z2/Z3 explain & analyze expose order-tagged eliminated sets and conditional distribution of unobserved feature', () => {
  const space = createLearningSpace({ keyConfig: { activeKeyId: 'k1', keys: { k1: 's1' } } });
  // Dataset X: hits=[1,2], A-eliminated=[5,6] (both 'blue'), B-eliminated=[3,4] (both 'red')
  seedSkill(space, { skillId: 'id1', trigger: 'A', boundary: 'B', expected: 'red' });
  seedSkill(space, { skillId: 'id2', trigger: 'A', boundary: 'B', expected: 'blue' });
  seedSkill(space, { skillId: 'id3', trigger: 'A', boundary: 'noB', expected: 'red' });
  seedSkill(space, { skillId: 'id4', trigger: 'A', boundary: 'noB', expected: 'red' });
  seedSkill(space, { skillId: 'id5', trigger: 'noA', boundary: 'B', expected: 'blue' });
  seedSkill(space, { skillId: 'id6', trigger: 'noA', boundary: 'B', expected: 'blue' });

  const expAB = overlayIndexQuery(space, [
    { feature: 'trigger', value: 'A' },
    { feature: 'boundary', value: 'B' },
    { feature: 'trigger', value: 'A' }, // duplicate feature must be deduplicated
  ], { mode: 'analyze', groupByFeature: 'expected' });

  assert.equal(expAB.ok, true);
  assert.deepEqual(expAB.hitIds, ['id1', 'id2']);
  assert.equal(expAB.layers.length, 2, 'duplicate condition deduplicated');
  assert.deepEqual(expAB.orderApplied, ['trigger=A', 'boundary=B']);
  assert.equal(expAB.orderSensitiveWarning, true, 'must declare residual sequence depends on query order');
  assert.deepEqual(expAB.layers[0].removedDistribution, { blue: 2 });
  assert.deepEqual(expAB.layers[1].removedDistribution, { red: 2 });
  assert.deepEqual(expAB.hitsDistribution, { red: 1, blue: 1 });

  // Reversing order gives IDENTICAL hits but different intermediate residual sets
  const expBA = overlayIndexQuery(space, [
    { feature: 'boundary', value: 'B' },
    { feature: 'trigger', value: 'A' },
  ], { mode: 'analyze', groupByFeature: 'expected' });
  assert.deepEqual(expBA.hitIds, expAB.hitIds);
  assert.notDeepEqual(expBA.layers[0].removedIds, expAB.layers[0].removedIds);
  assert.deepEqual(expBA.layers[0].removedDistribution, { red: 2 });
});
