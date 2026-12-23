// R4 Stone-Mountain Refactor Falsification Suite:
//   R4-1: node_scorecard_engine.mjs provides authoritative compareNodes(aId, bId) scoring authority;
//   R4-2: legitimacy.mjs delegates scoring tie-break/authority to scorecard without duplicating score math;
//   R4-3: precedent_book.mjs records immutable evidenceRefs/counterexampleRefs and exports read-only refs;
//   R4-4: learning.mjs imports shared precedent refs & exposes them without mutating precedent_book.jsonl.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNodeScorecard } from '../runtime/node_scorecard_engine.mjs';
import { createLegitimacyChain } from '../runtime/legitimacy.mjs';
import { createPrecedentBook } from '../runtime/precedent_book.mjs';
import { createLearningSpace, distillCandidateRule, syncPrecedentRefs, recallSharedRefs } from '../runtime/learning.mjs';

const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-r4-'));
const shaFile = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

test('R4-1 & R4-2 scorecard is sole scoring authority and legitimacy delegates tie-break to scorecard', () => {
  const d = mkDir();
  try {
    const sc = createNodeScorecard({ dataDir: d });
    assert.equal(typeof sc.compareNodes, 'function', 'scorecard must expose authoritative compareNodes');
    sc.emit({ nodeId: 'commit', metric: 'success', value: 4 });
    sc.emit({ nodeId: 'facade', metric: 'failure', value: 2 });

    const cmp = sc.compareNodes('commit', 'facade');
    assert.equal(cmp.winner, 'commit');
    assert.equal(cmp.authority, 'node_scorecard_engine');
    assert.ok(cmp.scores.commit > cmp.scores.facade);

    const leg = createLegitimacyChain({ dataDir: d, scorecard: sc });
    // Equal on hard legitimacy tiers (seal, tour, granary) -> delegates scoring to scorecard
    const tiedHard = leg.arbitrate(
      { bodyId: 'commit', sealValid: true, tourGreen: true, granarySize: 10 },
      { bodyId: 'facade', sealValid: true, tourGreen: true, granarySize: 10 },
    );
    assert.equal(tiedHard.winner, 'commit');
    assert.equal(tiedHard.basis, 'scorecard');
    assert.equal(tiedHard.status, 'decided');

    // Hard legitimacy tier (sealValid) still takes precedence over scorecard score
    const hardSeal = leg.arbitrate(
      { bodyId: 'commit', sealValid: false, tourGreen: true, granarySize: 10 },
      { bodyId: 'facade', sealValid: true, tourGreen: true, granarySize: 10 },
    );
    assert.equal(hardSeal.winner, 'facade');
    assert.equal(hardSeal.basis, 'seal');
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('R4-3 & R4-4 precedent_book and learning share evidence/counterexample refs without tampering old precedents', () => {
  const d = mkDir();
  try {
    const pb = createPrecedentBook({ dataDir: d });
    const p1 = pb.recordDecision({
      caseId: 'case-1', category: 'routing', facts: 'high resistance', lawRef: 'L-1',
      verdict: 'REROUTE', owner: 'judge-a', isFirstCase: true,
      evidenceRefs: ['ev-disk-1', 'ev-trace-2'], counterexampleRefs: ['cx-demo-hardcode'],
    });
    assert.equal(p1.ok, true);
    const p2 = pb.recordDecision({
      caseId: 'case-2', category: 'routing', facts: 'bad retry', lawRef: 'L-1',
      verdict: 'ALLOW', owner: 'judge-a', citedPrecedentId: 'case-1',
      deviation: { reasonType: 'FACTS_MATERIALLY_DIFFERENT', approvedBy: 'council' },
      evidenceRefs: ['ev-disk-3'],
    });
    assert.equal(p2.ok, true);
    const ov = pb.overturn({ caseId: 'case-2', reviewer: 'judge-b', basis: 'NEW_FACTS', newVerdict: 'DENY' });
    assert.equal(ov.ok, true);

    const pbFile = path.join(d, 'precedent_book.jsonl');
    const hashBefore = shaFile(pbFile);
    const exported = pb.exportRefs({ category: 'routing' });
    assert.ok(exported.evidenceRefs.includes('ev-disk-1'));
    assert.ok(exported.counterexampleRefs.includes('cx-demo-hardcode'));
    assert.ok(exported.overturnedCases.some((c) => c.caseId === 'case-2'));

    const space = createLearningSpace();
    const dist = distillCandidateRule(space, {
      ruleId: 'r-routing-guard', phenomenon: 'resistance_spike', mechanismHypothesis: 'branch_blocked',
      structuralRule: 'prefer_low_resistance_branch', boundary: 'routing',
      evidenceRefs: ['ev-disk-1'], precedentRef: 'case-1', ablationDelta: 0.4,
    });
    assert.equal(dist.ok, true);

    const synced = syncPrecedentRefs(space, pb, { category: 'routing' });
    assert.equal(synced.ok, true);
    assert.ok(synced.evidenceCount >= 2);
    assert.ok(synced.counterexampleCount >= 1);

    const shared = recallSharedRefs(space, { category: 'routing' });
    assert.ok(shared.evidenceRefs.includes('ev-disk-1'));
    assert.ok(shared.counterexampleRefs.includes('cx-demo-hardcode'));
    assert.ok(shared.overturnedCases.some((c) => c.caseId === 'case-2'));

    // Historical precedent_book.jsonl MUST remain byte-for-byte identical (zero tampering!)
    assert.equal(shaFile(pbFile), hashBefore, 'syncing refs into learning MUST NOT tamper precedent_book.jsonl');
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
