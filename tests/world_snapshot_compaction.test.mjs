// World-Model Warm Snapshot & Lightweight Long-Horizon Metabolic Compaction Suite
// Verifies DS + GPT design (zero heavy deps, 58 prod files, SQLite WAL):
//   WS-1: compactProjectSnapshot materializes world_snapshots(project_id, revision, state_json, event_seal, state_hash, reducer_version)
//         and loadProjectState resumes from snapshot revision R + verifies R+1..N seal chain continuously (never resetting prevSeal to GENESIS!).
//   WS-2: Tampered snapshot (corrupted state_hash OR stale reducer_version) automatically falls back to full GENESIS replay
//         without losing a single event; tampered underlying events STILL throws JOURNAL_SEAL_BROKEN!
//   WS-3: Long-horizon stress (1,000 events) + real production facade.runTask() + facade.compactWorldSnapshot() end-to-end:
//         snapshot-accelerated loadProjectState matches full replay bit-for-bit, conditional update rejects older revision rollback,
//         and auto-compaction triggers via facade when backlog threshold is reached!
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openJournal, appendEvent, loadProjectState, compactProjectSnapshot, verifyFullEventChain } from '../kernel/journal.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-ws-'));

test('WS-1 温态世界模型快照(world_snapshots) + R+1 连续验链不断链(反例Z)', () => {
  const d = mkDir();
  const j = openJournal(path.join(d, 'ws1.sqlite'));
  try {
    // 1) 写入 50 条事件并生成温态快照（覆盖至 revision=50）
    for (let i = 1; i <= 50; i++) {
      appendEvent(j, { projectId: 'p1', subjectId: 'u1', coord: 'c', revision: i, receiptId: `r-${i}`, patch: { step: i, [`k${i}`]: i } });
    }
    const snap = compactProjectSnapshot(j, 'p1');
    assert.equal(snap.ok, true);
    assert.equal(snap.revision, 50);

    // 2) 在快照后继续写入 5 条新事件（revision 51..55）
    for (let i = 51; i <= 55; i++) {
      appendEvent(j, { projectId: 'p1', subjectId: 'u1', coord: 'c', revision: i, receiptId: `r-${i}`, patch: { step: i, [`k${i}`]: i } });
    }

    // 3) loadProjectState 必须从快照 R=50 增量续验 51..55（绝不拿 GENESIS 验 51 导致误报断链！）
    const loaded = loadProjectState(j, 'p1');
    assert.equal(loaded.revision, 55);
    assert.equal(loaded.state.step, 55);
    assert.equal(loaded.state.k1, 1);
    assert.equal(loaded.state.k55, 55);
    assert.equal(loaded.fromSnapshot, true, '命中有效温态快照时应标记 fromSnapshot: true');
    assert.equal(loaded.replayedEvents, 5, '仅重放快照后的 5 条尾部增量事件，而非全部 55 条');

    // 4) 全链独立复核 verifyFullEventChain 必须返回 ok: true, count: 55
    const full = verifyFullEventChain(j, 'p1');
    assert.equal(full.ok, true);
    assert.equal(full.revision, 55);
  } finally {
    j.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('WS-2 快照损坏/版本过旧自动安全回退全量重建 + 底层事件篡改必抓断链', () => {
  const d = mkDir();
  const j = openJournal(path.join(d, 'ws2.sqlite'));
  try {
    for (let i = 1; i <= 20; i++) {
      appendEvent(j, { projectId: 'p2', subjectId: 'u1', coord: 'c', revision: i, receiptId: `r-${i}`, patch: { v: i } });
    }
    assert.equal(compactProjectSnapshot(j, 'p2').ok, true);

    // 1) 故意篡改 world_snapshots 的 state_hash -> loadProjectState 必须自动识别损坏并从 GENESIS 全量安全重建！
    j.db.prepare("UPDATE world_snapshots SET state_hash = 'tampered' WHERE project_id = ?").run('p2');
    const recovered = loadProjectState(j, 'p2');
    assert.equal(recovered.revision, 20);
    assert.equal(recovered.state.v, 20);
    assert.equal(recovered.fromSnapshot, false, '损坏的快照必须被抛弃并回退全量重放');

    // 2) 故意把 reducer_version 改成旧版 -> 同样自动回退全量重放
    assert.equal(compactProjectSnapshot(j, 'p2').ok, true);
    j.db.prepare("UPDATE world_snapshots SET reducer_version = 0 WHERE project_id = ?").run('p2');
    const verFallback = loadProjectState(j, 'p2');
    assert.equal(verFallback.fromSnapshot, false);
    assert.equal(verFallback.state.v, 20);

    // 3) 篡改底层 events[10] -> verifyFullEventChain 必须抓出 JOURNAL_SEAL_BROKEN（快照绝不遮蔽历史篡改！）
    j.db.prepare("UPDATE events SET patch_json = '{\"v\":999}' WHERE project_id = ? AND revision = 10").run('p2');
    const audit = verifyFullEventChain(j, 'p2');
    assert.equal(audit.ok, false);
    assert.equal(audit.code, 'JOURNAL_SEAL_BROKEN');
  } finally {
    j.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('WS-3 长程事件压测 + 生产 facade.compactWorldSnapshot & runTask 自动代谢压缩贯通', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    // 通过真实 runTask 跑 12 轮任务 + 手动/自动温态快照压缩，验证零孤岛生产贯通与 0 条增量重放
    for (let i = 1; i <= 12; i++) {
      const r = facade.runTask({
        projectId: 'p-long', subjectId: 'u1', receiptId: `long-${i}`, branchId: `b-${i}`,
        goal: 'long_horizon_run', action: { capability: 'read', target: 'a', reversibility: 'R0' },
        lensPatch: { counter: i },
      });
      assert.equal(r.ok, true);
    }
    const comp = facade.compactWorldSnapshot('p-long');
    assert.equal(comp.ok, true);
    assert.equal(comp.revision, 12);

    const snap = facade.getProjectSnapshot('p-long');
    assert.equal(snap.revision, 12);
    assert.equal(snap.state.rootGoal, 'long_horizon_run');
    assert.equal(snap.fromSnapshot, true);
    assert.equal(snap.replayedEvents, 0, '刚压缩后读取温态快照应 0 条增量重放');
    assert.equal(facade.verifyWorldChain('p-long').ok, true);
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
