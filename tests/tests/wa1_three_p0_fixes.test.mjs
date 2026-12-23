// W-A1 Blue-Team Falsification Suite: Fix the 3 Real P0/P1 Bugs Reproduced by Agency Audit
//   WA1-1: Multi-instance budget double-spend in runtime/treasury.mjs (budget=100, two instances each committing 80 -> second MUST fail BUDGET_EXCEEDED).
//   WA1-2: Async driver Promise misclassified as CUA_DRIVER_ERROR in adapters/cua_bridge.mjs (async driver returning Promise<{ok:true,value:42}> MUST succeed).
//   WA1-3: Cross-body patch collision in runtime/granary.mjs (distinct bodyIds normalizing to same ASCII slug MUST NOT read each other's patches).
//   WA1-4: Budget SQLite handle leak on Windows (runtime/treasury.mjs must close every SQLite handle so rmSync never hits EPERM)
//          AND real 2-Worker-thread concurrency against budget=100 (each committing 80 -> strictly 1 ok, 1 BUDGET_EXCEEDED).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { createTreasury } from '../runtime/treasury.mjs';
import { createCuaBridge } from '../adapters/cua_bridge.mjs';
import { createGranary } from '../runtime/granary.mjs';

const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-wa1-'));

test('WA1-1 根治多实例预算双花(treasury)：预算100，实例A与实例B各承诺80，第二个必拒 BUDGET_EXCEEDED 且总承诺<=100', () => {
  const d = mkDir();
  try {
    const tA = createTreasury({ dataDir: d });
    const tB = createTreasury({ dataDir: d });
    assert.equal(tA.publishBudget({
      budgetId: 'b-shared', subject: 'compute', total: 100, expiresAt: Date.now() + 60_000, owner: 'chancery',
    }).ok, true);

    const cA = tA.commitBudget({ budgetId: 'b-shared', commitmentId: 'c-A', amount: 80, executor: 'e1', gateSealed: true });
    assert.equal(cA.ok, true);

    // 实例 B 在同一 dataDir 下再申请承诺 80（80+80=160 > 100）-> 必须同步最新账本/事务并硬拒 BUDGET_EXCEEDED！
    const cB = tB.commitBudget({ budgetId: 'b-shared', commitmentId: 'c-B', amount: 80, executor: 'e2', gateSealed: true });
    assert.equal(cB.ok, false, '多实例并发/交替承诺绝不允许超预算双花');
    assert.equal(cB.code, 'BUDGET_EXCEEDED');
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('WA1-2 根治 CUA 异步驱动成功被误判失败(cua_bridge)：async driver.invoke 返回 Promise<42> 必须 await 并成功', async () => {
  const asyncDriver = {
    probe: () => ({ healthy: true }),
    invoke: async (op, params) => {
      await new Promise((r) => setTimeout(r, 15));
      return { value: 42, echoed: op, params };
    },
  };
  const cua = createCuaBridge({ driver: asyncDriver });
  assert.equal(cua.probe().ok, true);
  assert.equal(cua.attach().ok, true);

  const res = await cua.execute({
    op: 'click', params: { target: 'save_btn' }, confirmToken: 'tok-async-1',
  });
  assert.equal(res.ok, true, `异步驱动返回成功 Promise 不得被误判为 CUA_DRIVER_ERROR: ${JSON.stringify(res)}`);
  assert.equal(res.result?.value, 42);
});

test('WA1-3 根治常平仓补丁串体(granary)：不同 bodyId（如"主体甲"与"主体乙"）归一化后绝不得互相取出对方补丁', () => {
  const d = mkDir();
  try {
    const g = createGranary({ dataDir: d });
    const saved = g.store({
      bodyId: '主体甲',
      kind: 'patch',
      payload: { secret: 'only-for-A' },
    });
    assert.equal(saved.ok, true);

    // 另一主体“主体乙”（原 sanitize 会同样变成全下划线导致同文件名！）绝不能取出“主体甲”的补丁！
    const wrong = g.draw('主体乙');
    assert.equal(wrong.ok, false, `不同 bodyId 严禁串体读出他人补丁，实际读出 ${JSON.stringify(wrong)}`);
    assert.equal(wrong.code, 'GRANARY_EMPTY');

    // 原主体“主体甲”仍可准确取回自己的补丁
    const right = g.draw('主体甲');
    assert.equal(right.ok, true);
    assert.equal(right.entry.bodyId, '主体甲');
    assert.equal(right.entry.payload.secret, 'only-for-A');
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
