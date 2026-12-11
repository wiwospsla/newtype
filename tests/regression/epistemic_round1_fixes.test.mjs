// tests/regression/epistemic_round1_fixes.test.mjs — data/claude_auto_fix_round_1.md 的 D2/D3/D4/D6/D7/D11/D12/D15 回归（修前必红，修后必绿）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRefineryStore, refineExternalItem, applySourceDecay, refinerySnapshot } from '../../core/epistemic_refinery.mjs';
import { loadEntrenchmentStore, createEntrenchmentStore, recordBeliefOutcome, evaluateChallenge, entrenchmentStatus } from '../../core/epistemic_entrenchment.mjs';
import { loadBeliefStore } from '../../core/belief_digest.mjs';

const base = { sourceRef: 'r', boundary: 'b', topicKey: 't' };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r1fix-'));

test('D2 多个 AI 转述同一官方文档不得凑成三角验证', () => {
  const s = createRefineryStore(); let r;
  for (const id of ['ai1', 'ai2', 'ai3']) r = refineExternalItem(s, { ...base, origin: 'ai_generated', endorsedBy: ['official_doc'], sourceId: id, claim: 'must use X' });
  assert.equal(r.independentSources, 1);
  assert.notEqual(r.status, 'TRIANGULATED_VERIFIED');
});

test('D3 只有反例、没有支持 => DISPUTED', () => {
  const r = refineExternalItem(createRefineryStore(), { ...base, origin: 'community', sourceId: 'c1', claim: 'must use X', counterExample: true });
  assert.equal(r.status, 'DISPUTED'); assert.equal(r.counterExamples, 1);
});

test('D4 衰减同时下调 confidence 且 uncertainty = 1 - confidence', () => {
  const s = createRefineryStore();
  for (const id of ['a', 'b', 'c']) refineExternalItem(s, { ...base, origin: 'official_doc', sourceId: id, claim: 'must use X', now: 1000 });
  const e = s.refined.t; const before = e.confidence;
  applySourceDecay(s, { now: 1000 + 90 * 86400000, halfLifeMs: 30 * 86400000 });
  assert.ok(e.confidence < before);
  assert.equal(e.uncertainty, Math.round((1 - e.confidence) * 100) / 100);
  assert.equal(refinerySnapshot(s).entries[0].confidence, e.confidence);
});

test('D6 反例与确认同时传入时不得既确认又反驳', () => {
  const r = recordBeliefOutcome(createEntrenchmentStore(), { id: 'b', claim: 'c', verbatimRef: 'v', verifiedByUser: true, matchedExpectation: true, counterExample: true });
  assert.equal(r.belief.refuteCount, 1); assert.equal(r.belief.confirmCount, 0);
  assert.ok(r.belief.weight < 0.2);
});

test('D7 声称有反证但缺出处 => 不得 HOLD_AND_ADVANCE 也不得翻转（锁定行为）', () => {
  const s = createEntrenchmentStore();
  for (let i = 0; i < 2; i++) recordBeliefOutcome(s, { id: 'b', claim: 'c', verbatimRef: 'v', verifiedByUser: true, matchedExpectation: true });
  for (const ref of ['', '   ', undefined]) {
    const r = evaluateChallenge(s, 'b', { hasCounterEvidence: true, counterEvidenceRef: ref, isEmotionalPressure: true });
    assert.equal(r.action, 'CHECK_EVIDENCE_FIRST'); assert.equal(r.allowFlip, false); assert.equal(r.strippedEmotion, undefined);
  }
  assert.equal(evaluateChallenge(s, 'b', { isEmotionalPressure: true }).action, 'HOLD_AND_ADVANCE');
  assert.equal(evaluateChallenge(s, 'b', { hasCounterEvidence: true, counterEvidenceRef: 'ev#1' }).allowFlip, true);
});

test('D11 active 的 scope 与键不一致 => BELIEF_STORE_BAD_SHAPE', () => {
  const d = tmp(); const f = path.join(d, 'b.json');
  try {
    fs.writeFileSync(f, JSON.stringify({ beliefs: {}, active: { s1: { id: 'x', scope: 's2', claim: 'c', validTo: null, validFrom: 0, recordedAt: 0, verbatimRef: 'v', derivedFrom: [] } }, quarantine: [], rejected: [] }));
    assert.throws(() => loadBeliefStore(f), /BELIEF_STORE_BAD_SHAPE/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('D12 快照优先展示 DISPUTED，并标明截断与总数', () => {
  const s = createRefineryStore();
  for (let i = 0; i < 60; i++) refineExternalItem(s, { ...base, origin: 'community', sourceId: 's' + i, claim: 'must c' + i, topicKey: 't' + i });
  refineExternalItem(s, { ...base, origin: 'community', sourceId: 'd', claim: 'must d', topicKey: 'td', counterExample: true });
  refineExternalItem(s, { ...base, origin: 'community', sourceId: 'd2', claim: 'must d', topicKey: 'td' });
  const snap = refinerySnapshot(s);
  assert.ok(snap.entries.some((e) => e.status === 'DISPUTED'));
  assert.equal(snap.entries.length, 50); assert.equal(snap.total, 61); assert.equal(snap.truncated, true);
});

test('D15 空 dataDir 抛 TypeError；坏盘抛错；缺文件才是空库', () => {
  const d = tmp(); const cwd = process.cwd();
  try {
    process.chdir(d);
    fs.writeFileSync('entrenchment.json', JSON.stringify({ version: 1, beliefs: [{ id: 'x', claim: 'c', weight: 0.9 }] }));
    for (const bad of ['', '  ', undefined, null]) assert.throws(() => entrenchmentStatus(bad), TypeError);
    fs.writeFileSync('entrenchment.json', '{坏');
    const c = entrenchmentStatus(d); assert.deepEqual([c.persisted, c.corrupt, c.total], [true, true, 0]); assert.match(c.error, /ENTRENCHMENT_STORE_CORRUPT/);
    fs.rmSync('entrenchment.json');
    assert.deepEqual([entrenchmentStatus(d).persisted, entrenchmentStatus(d).corrupt, entrenchmentStatus(d).total], [false, false, 0]);
    fs.writeFileSync(path.join(d, 'entrenchment.json'), '{坏'); assert.throws(() => loadEntrenchmentStore(path.join(d, 'entrenchment.json')), /ENTRENCHMENT_STORE_CORRUPT/);
  } finally { process.chdir(cwd); fs.rmSync(d, { recursive: true, force: true }); }
});
