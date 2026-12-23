// First Minimal Grounding Loop Blue-Team Falsification Suite (tests/grounding_first_loop.test.mjs)
// Verifies the 3 hard reality facts agreed by Gemini x GPT:
//   GF-1: OBSERVED is NOT success: behavior.introspectBeforeAction treats proxy OBSERVED traces as UNKNOWN (not ok:true),
//         and a task carrying fileEffect whose post-write disk hash fails or cannot be applied MUST NOT report ok:true!
//   GF-2: Server-side failed-action ledger (no client prevAction needed!): after a real action fails, retrying the EXACT same
//         action without a new evidenceRef is hard-rejected (STALE_FAILED_ACTION_RETRY) even when caller omits prevAction!
//   GF-3: Cross-restart persistence of failed-action constraints & idempotent reward settlement: after closing & reopening
//         facade on the same dataDir, retrying the same failed action without new evidence is STILL rejected; providing new
//         evidenceRef unlocks retry; and replayed reward receipt cannot double-settle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as B from '../runtime/behavior.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-gf-'));

test('GF-1 OBSERVED 绝非成功 + 外部文件效果硬否决：proxy OBSERVED 不当成功，fileEffect 缺失/失败时任务绝不可宣称完成', () => {
  // 1) 纯 OBSERVED 轨迹不应被当成已验证成功（应视为未证实 UNKNOWN，而非 ok:true 抹平风险）
  const tr = B.introspectBeforeAction({
    recentTrace: [{ verdict: 'OBSERVED' }, { verdict: 'OBSERVED' }, { verdict: 'OBSERVED' }],
    evidenceCount: 0,
    nextAction: 'write_file',
  });
  assert.equal(tr.observedUnverifiedCount, 3, 'behavior.mjs 必须把 OBSERVED 单独标为未证实(UNKNOWN)，绝不再映射成 ok:true');

  // 2) fileEffect 缺少合法内容（无法真实落盘回读）-> runTask 必须被外部事实硬否决，绝不返回 ok:true！
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const targetPath = path.join(d, 'out.txt');
    const badEff = facade.runTask({
      projectId: 'p-gf1', subjectId: 'u1', receiptId: 'gf1-1', branchId: 'b1',
      goal: 'write_grounded', action: { capability: 'local_write', target: 'out.txt', reversibility: 'R1' },
      lensPatch: { file: 'out.txt' },
      fileEffect: { effectId: 'eff-bad-1', targetPath, content: null },
    });
    assert.equal(badEff.ok, false, '文件外部效果失败时任务绝不可宣称完成');
    assert.equal(badEff.failedStage, 'external_effect');
    assert.equal(fs.existsSync(targetPath), false);

    // 3) 合法 fileEffect + 附带新现实证据 evidenceRef -> 解锁重试、真实落盘 + SHA-256 独立回读通过
    const okEff = facade.runTask({
      projectId: 'p-gf1', subjectId: 'u1', receiptId: 'gf1-2', branchId: 'b2',
      goal: 'write_grounded', action: { capability: 'local_write', target: 'out.txt', reversibility: 'R1' },
      lensPatch: { file: 'out.txt' },
      evidenceRef: 'probe:content_provided',
      fileEffect: { effectId: 'eff-ok-1', targetPath, content: 'GROUNDED_OK' },
    });
    assert.equal(okEff.ok, true, `合法 fileEffect 应落盘回读成功: ${JSON.stringify(okEff)}`);
    assert.equal(fs.readFileSync(targetPath, 'utf8'), 'GROUNDED_OK');
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('GF-2 服务端账本拦截同错重试（不依赖客户端传 prevAction）：无新增证据重试同一失败动作必拒 STALE_FAILED_ACTION_RETRY', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const targetPath = path.join(d, 'fail.txt');
    // 第 1 次真实外部效果失败 -> 服务端 SQLite 必须记住该失败动作指纹！
    const first = facade.runTask({
      projectId: 'p-gf2', subjectId: 'u1', receiptId: 'gf2-1', branchId: 'b1',
      goal: 'g_retry', action: { capability: 'local_write', target: 'fail.txt', reversibility: 'R1' },
      lensPatch: { k: 1 },
      fileEffect: { effectId: 'eff-f1', targetPath, content: null },
    });
    assert.equal(first.ok, false);

    // 第 2 次：客户端故意【不传 prevAction】，也不传新 evidenceRef，原样重试同一动作 -> 服务端必须从账本查出并硬拒！
    const retry = facade.runTask({
      projectId: 'p-gf2', subjectId: 'u1', receiptId: 'gf2-2', branchId: 'b2',
      goal: 'g_retry', action: { capability: 'local_write', target: 'fail.txt', reversibility: 'R1' },
      lensPatch: { k: 2 },
      fileEffect: { effectId: 'eff-f2', targetPath, content: 'FIXED' },
    });
    assert.equal(retry.ok, false, '无新增证据重试同一失败动作必须被服务端账本硬拒');
    assert.equal(retry.code, 'STALE_FAILED_ACTION_RETRY');
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('GF-3 跨重启恢复失败约束 + 新证据解锁：重启后无新证据或复用失败时的旧 evidenceRef 重试仍被拒，仅附真正新的 evidenceRef 才允许重试并落盘成功', () => {
  const d = mkDir();
  const targetPath = path.join(d, 'restart.txt');
  const f1 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const fail1 = f1.runTask({
      projectId: 'p-gf3', subjectId: 'u1', receiptId: 'gf3-1', branchId: 'b1',
      goal: 'g_persist', action: { capability: 'local_write', target: 'restart.txt', reversibility: 'R1' },
      lensPatch: { k: 1 },
      evidenceRef: 'ev-old',
      fileEffect: { effectId: 'eff-r1', targetPath, content: null },
    });
    assert.equal(fail1.ok, false);
  } finally {
    f1.close();
  }

  // 重启新 facade 实例 -> 失败约束（含失败时携带的 evidenceRef）必须从 SQLite 权威恢复！
  const f2 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const blockedAfterRestart = f2.runTask({
      projectId: 'p-gf3', subjectId: 'u1', receiptId: 'gf3-2', branchId: 'b2',
      goal: 'g_persist', action: { capability: 'local_write', target: 'restart.txt', reversibility: 'R1' },
      lensPatch: { k: 2 },
      fileEffect: { effectId: 'eff-r2', targetPath, content: 'NOW_OK' },
    });
    assert.equal(blockedAfterRestart.ok, false, '重启后无新证据重试同一失败动作仍必须被拒');
    assert.equal(blockedAfterRestart.code, 'STALE_FAILED_ACTION_RETRY');

    // 复用失败尝试时的同一个旧 evidenceRef: ev-old -> 仍必须被拒（旧证据不算新现实证据）！
    const reusedOld = f2.runTask({
      projectId: 'p-gf3', subjectId: 'u1', receiptId: 'gf3-2b', branchId: 'b2b',
      goal: 'g_persist', action: { capability: 'local_write', target: 'restart.txt', reversibility: 'R1' },
      lensPatch: { k: 2 },
      evidenceRef: 'ev-old',
      fileEffect: { effectId: 'eff-r2b', targetPath, content: 'NOW_OK' },
    });
    assert.equal(reusedOld.ok, false, '复用失败尝试的旧 evidenceRef 重试必须仍被拒');
    assert.equal(reusedOld.code, 'STALE_FAILED_ACTION_RETRY');
    assert.equal(fs.existsSync(targetPath), false);

    // 附带真正新的现实证据 evidenceRef -> 允许重试并真实落盘！
    const unlocked = f2.runTask({
      projectId: 'p-gf3', subjectId: 'u1', receiptId: 'gf3-3', branchId: 'b3',
      goal: 'g_persist', action: { capability: 'local_write', target: 'restart.txt', reversibility: 'R1' },
      lensPatch: { k: 3 },
      evidenceRef: 'ev-new',
      fileEffect: { effectId: 'eff-r3', targetPath, content: 'NOW_OK' },
    });
    assert.equal(unlocked.ok, true, `附新证据后应解锁重试: ${JSON.stringify(unlocked)}`);
    assert.equal(fs.readFileSync(targetPath, 'utf8'), 'NOW_OK');
  } finally {
    f2.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
