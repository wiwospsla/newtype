// RED test: L2 -> L3 Real Maturity Upgrades + Closed-Loop Overlap Intersection
// 1. kernel/journal.mjs::openJournal tracks explicit schema_migrations versions (v1..v3), idempotent re-open,
//    and rollback-safe getSchemaStatus().
// 2. Dual-connection concurrent write race on same (project_id, revision) yields EXACTLY 1 winner & 1 conflict.
// 3. runtime/supervisor_brief.mjs::computeLoopOverlap finds the GCD intersection across multiple closed loops
//    (single-loop claims stay 'EDGE_HYPOTHESIS'; multi-loop overlap promotes to 'FACE_OVERLAP').
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openJournal, appendEvent, getSchemaStatus } from '../kernel/journal.mjs';
import { computeLoopOverlap } from '../runtime/supervisor_brief.mjs';

test('L3-SCHEMA-MIG-1 journal records versioned schema_migrations idempotently across reopen', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-l3-mig-'));
  const dbPath = path.join(d, 'j.sqlite');
  let j = openJournal(dbPath);
  try {
    const s1 = getSchemaStatus(j);
    assert.equal(s1.ok, true);
    assert.ok(s1.currentVersion >= 3, `expected >=3 got ${s1.currentVersion}`);
    assert.ok(s1.applied.some((m) => m.version === 1));
    assert.ok(s1.applied.some((m) => m.version === 2));
    assert.ok(s1.applied.some((m) => m.version === 3));
    const count1 = s1.applied.length;
    j.close();

    // Reopen must be strictly idempotent (zero duplicate migration rows!)
    j = openJournal(dbPath);
    const s2 = getSchemaStatus(j);
    assert.equal(s2.applied.length, count1);
    assert.equal(s2.currentVersion, s1.currentVersion);
  } finally {
    j.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('L3-CONC-1 dual-connection race on same (project_id, revision) produces strictly 1 winner and 1 conflict', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-l3-conc-'));
  const dbPath = path.join(d, 'j.sqlite');
  const j1 = openJournal(dbPath);
  const j2 = openJournal(dbPath);
  try {
    let wins = 0;
    let conflicts = 0;
    for (const [j, rid] of [[j1, 'r-a'], [j2, 'r-b']]) {
      try {
        appendEvent(j, { projectId: 'race', subjectId: 's', coord: 'c', revision: 1, receiptId: rid, patch: { who: rid } });
        wins += 1;
      } catch (err) {
        if (/UNIQUE constraint/i.test(String(err.message))) conflicts += 1;
        else throw err;
      }
    }
    assert.equal(wins, 1, 'exactly 1 winner allowed');
    assert.equal(conflicts, 1, 'loser must fail with UNIQUE conflict');
  } finally {
    j1.close();
    j2.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('GCD-OVERLAP-1 closed-loop learning promotes only assertions corroborated across >=2 independent loops', () => {
  const res = computeLoopOverlap([
    { loopId: 'source_scan', claims: ['keep_legacy', 'need_test'] },
    { loopId: 'intent_align', claims: ['keep_legacy', 'bilingual'] },
    { loopId: 'user_feedback', claims: ['keep_legacy', 'need_test'] },
  ]);
  assert.equal(res.ok, true);
  assert.deepEqual(res.gcdAllLoops, ['keep_legacy']);
  assert.deepEqual(res.faceOverlap.sort(), ['keep_legacy', 'need_test']);
  assert.deepEqual(res.edgeHypotheses, ['bilingual']);
});
