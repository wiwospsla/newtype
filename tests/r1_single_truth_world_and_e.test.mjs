// R1 Stone-Mountain Refactor Falsification Suite: Single-Truth World & Real Journal Events in E/T
//   R1-1: dims/E.mjs gateEvents NEVER fabricates malformed raw0 events when coord/subjectId are absent;
//         asEOperator returns clean 0-event projection instead of MALFORMED_JOURNAL_EVENT.
//   R1-2: kernel/pipeline.mjs planStage feeds real SQLite listProjectEvents(journal, projectId) into opCtx.events
//         so dim-E & dim-T project authoritative journal events (trace.eventsProjected matches real SQLite count).
//   R1-3: Clearing all in-memory facade state (cold restart) and replaying from journal yields 100% identical
//         worldState, Euler projection, Lagrange projection, and ET conservation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gateEvents, asEOperator } from '../dims/E.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';

const ROOT = 'D:/newtype_v3';
const KEY_CFG = { keyId: 'k-r1', secret: 'r1-test-secret-0123456789' };
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nt-r1-'));

test('R1-1 dims/E gateEvents 绝不伪造缺 coord/subjectId 的假事件，asEOperator 零事件时干净可测', () => {
  const fabricated = gateEvents({ raw_input: { receiptId: 'r-no-coord', goal: 'audit' }, gate_verdict: { allow: true } });
  assert.deepEqual(fabricated, [], '缺 coord 或 subjectId 时严禁伪造含 undefined 的假事件');

  const op = asEOperator();
  const out = op.run({ raw_input: { receiptId: 'r-no-coord', goal: 'audit' }, gate_verdict: { allow: true } });
  assert.equal(out.euler_field.projection.ok, true, '无合法事件时 E 投影应为 0 事件而非 MALFORMED_JOURNAL_EVENT');
  assert.equal(out.euler_field.projection.totalEvents, 0);

  const valid = gateEvents({ raw_input: { receiptId: 'r-ok', coord: 'zone:a', subjectId: 'u1' }, gate_verdict: { allow: true } });
  assert.equal(valid.length, 1);
  assert.equal(valid[0].coord, 'zone:a');
});

test('R1-2/R1-3 唯一事实源(journal) + pipeline 真实事件投影 + 清空内存冷重启后 worldState 与 E/T 投影完全一致', () => {
  const d = mkDir();
  const f1 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  let snap1;
  try {
    for (let i = 1; i <= 3; i++) {
      const r = f1.runTask({
        projectId: 'p-r1', subjectId: 'u1', receiptId: `r1-${i}`, branchId: `b1-${i}`,
        goal: 'single_truth_goal', action: { capability: 'read', target: `f${i}.mjs`, reversibility: 'R0' },
        lensPatch: { [`k${i}`]: i * 10 },
      });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.trace.eventsProjected, i - 1, `第 ${i} 轮 planStage 必须投影真实 SQLite 事件数 ${i - 1}`);
    }
    snap1 = f1.getProjectSnapshot('p-r1');
    assert.equal(snap1.revision, 3);
    assert.deepEqual(snap1.state.worldState, { k1: 10, k2: 20, k3: 30 });
    assert.equal(snap1.euler.totalEvents, 3);
    assert.equal(snap1.etConservation.ok, true);
  } finally {
    f1.close();
  }

  // 彻底清空内存：新建独立 facade 实例从同一 SQLite 账本冷启重放
  const f2 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const snap2 = f2.getProjectSnapshot('p-r1');
    assert.deepEqual(snap2.state.worldState, snap1.state.worldState, '清空内存重放后 worldState 必须完全一致');
    assert.deepEqual(snap2.euler, snap1.euler, '清空内存重放后 E 投影必须完全一致');
    assert.deepEqual(snap2.lagrange, snap1.lagrange, '清空内存重放后 T 投影必须完全一致');
    assert.equal(snap2.etConservation.ok, true);

    const r4 = f2.runTask({
      projectId: 'p-r1', subjectId: 'u1', receiptId: 'r1-4', branchId: 'b1-4',
      goal: 'single_truth_goal', action: { capability: 'read', target: 'f4.mjs', reversibility: 'R0' },
      lensPatch: { k4: 40 },
    });
    assert.equal(r4.ok, true, JSON.stringify(r4));
    assert.equal(r4.trace.eventsProjected, 3, '冷重启后第 4 轮 runTask 必须直接投影账本中已有的 3 条真实事件');
    assert.deepEqual(f2.getProjectSnapshot('p-r1').state.worldState, { k1: 10, k2: 20, k3: 30, k4: 40 });
  } finally {
    f2.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
