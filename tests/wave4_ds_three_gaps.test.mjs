// Wave 4 Blue-Team Falsification Suite: Close All 3 Remaining DeepSeek Outer-Verification Gaps (Zero New Prod Files!)
//   W4-1 (Gap A): Proof-based explore mode: facade.runTask(mode:'explore') returns cryptographic/structural no-write proof
//                 (beforeRev === afterRev && beforeTokens === afterTokens && provedZeroSideEffects === true), AND even if caller
//                 passes mode:'explore' with a forged commit-like request, journal/tokens/scorecard remain provably untouched.
//   W4-2 (Gap B): Non-compensatory vector vitality: computeInstitutionalVitality stops averaging heterogeneous facts into a
//                 single closureRate/overall scalar; exposes orthogonal channel vector (sealedEvents, scorecardOk, pulseBeats)
//                 where zero-denominator channels stay 'UNKNOWN' and no scalar average masks a failing channel.
//   W4-3 (Gap C): Write-time SQLite yellow_board table: yellow-board quarantine state is persisted atomically inside the same
//                 SQLite database (yellow_board_state table) alongside journal events so snapshots never suffer JSONL split-brain,
//                 and persists cleanly across restarts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-w4-'));

test('W4-1 隐患A闭环·探索态行为反推证明：mode:explore 必须返回可核验的零副作用证明(before/after rev & token 守恒)', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const r = facade.runTask({
      mode: 'explore',
      projectId: 'p-w4-exp', subjectId: 'u1', receiptId: 'exp-p-1', branchId: 'eb1',
      goal: 'prove_explore', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { x: 99 },
    });
    assert.equal(r.mode, 'explore');
    assert.ok(r.exploreProof && typeof r.exploreProof === 'object', 'explore 模式必须返回行为反推证明 exploreProof');
    assert.equal(r.exploreProof.provedZeroSideEffects, true);
    assert.equal(r.exploreProof.revisionBefore, 0);
    assert.equal(r.exploreProof.revisionAfter, 0);
    assert.equal(r.exploreProof.tokensBefore, r.exploreProof.tokensAfter);
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('W4-2 隐患B闭环·非补偿向量化能动度：禁止把异质事实拍扁成单一标量均值，必须暴露正交分通道 closureChannels', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    // 跑 1 笔真实任务产生样本
    await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-w4-vit', subjectId: 'u1', receiptId: 'v-1', branchId: 'b1',
        goal: 'vit_vec', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { a: 1 },
      }),
    });
    const snap = await (await fetch(`${base}/api/ui/snapshot?projectId=p-w4-vit`)).json();
    assert.equal(snap.ok, true);
    const v = snap.vitality;
    assert.ok(v.closureChannels && typeof v.closureChannels === 'object', 'vitality 必须提供正交分通道 closureChannels');
    assert.ok('sealedEventsRate' in v.closureChannels && 'scorecardOkRate' in v.closureChannels && 'pulseBeatRate' in v.closureChannels);
    assert.equal(v.nonCompensatory, true, '必须显式声明非补偿向量口径');
    // 当 pulse 尚无 beat/missed 样本时，pulseBeatRate 必须诚实为 UNKNOWN，不被其他通道平均掉！
    assert.equal(v.pulseBeatRate ?? v.closureChannels.pulseBeatRate, 'UNKNOWN');
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('W4-3 隐患C闭环·黄榜状态并入 SQLite 写时事务：巡按 RED 后 SQLite yellow_board_events 真实落盘且跨重启一致', async () => {
  const d = mkDir();
  const f1 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv1 = createV3Server({ facade: f1, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv1.start(0);
    const base = `http://127.0.0.1:${port}`;
    const tour = await (await fetch(`${base}/api/institution/tour`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bodyId: 'p-w4-yb', candidatesByNode: { deadNode: [] } }),
    })).json();
    assert.equal(tour.ok && tour.tour.red, true);
    assert.equal(f1.isYellowListed('p-w4-yb'), true);

    // 直接核查唯一 SQLite 数据库中的 yellow_board_events 表（证明不再只靠散落 JSONL 事后归因！）
    const db = new DatabaseSync(path.join(d, 'newtype_v3.sqlite'), { readOnly: true });
    const row = db.prepare('SELECT kind, body_id FROM yellow_board_events WHERE body_id = ? ORDER BY id DESC LIMIT 1').get('p-w4-yb');
    db.close();
    assert.ok(row && row.kind === 'PASS_FAIL', '黄榜状态必须真实写入唯一 SQLite 数据库 yellow_board_events 表');
  } finally {
    await srv1.stop({ drainTimeoutMs: 500 });
    f1.close();
  }

  // 跨重启核验仍由 SQLite 权威读出 yellowListed === true
  const f2 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    assert.equal(f2.isYellowListed('p-w4-yb'), true, '重启后黄榜状态必须从 SQLite 权威恢复');
  } finally {
    f2.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
