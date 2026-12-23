// RED test: Long-Horizon Multi-Task Attention (OS-style Focus/Park/Resume stack + anti-early-closure debts)
// + Full-Surface Fail-Open DSH Sidecar Bridge (one call fetches brief, debts, ai-map, vault, mode & NEVER throws)
// + Forward/Down Schema Migration rollback check (kernel/journal.mjs::rollbackSchemaTo).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openJournal, getSchemaStatus, rollbackSchemaTo } from '../kernel/journal.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';
import { createDshBrainClient } from '../tools/dsh_external_brain_hook.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-mt', secret: 'multitask-attention-secret-0123456789', scopes: ['read', 'write'] };

test('MULTITASK-1 OS-style Focus/Park/Resume preserves parked debts, blocks premature finish, and survives cold restart', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-mt-'));
  const boot = async () => {
    const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
    const srv = createV3Server({ facade, upstream: 'https://api.codekey.ai', dataDir: d });
    const { port } = await srv.start(0);
    return { facade, srv, base: `http://127.0.0.1:${port}` };
  };
  let ctx = await boot();
  try {
    const post = (p, b) => fetch(`${ctx.base}${p}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b),
    }).then((r) => r.json());

    // 1. Focus Task A with 2 concrete promises
    const tA = await post('/api/attention/task', {
      projectId: 'p-mt', op: 'focus', taskId: 'task_a', title: '打通 DSH 外置全功能桥',
      nextDebt: '写好 fail-open client',
    });
    assert.equal(tA.ok, true);
    assert.equal(tA.stack.activeTaskId, 'task_a');

    // 2. Interrupt! Focus Task B -> Task A MUST auto-park with its exact debt intact (zero drop!)
    const tB = await post('/api/attention/task', {
      projectId: 'p-mt', op: 'focus', taskId: 'task_b', title: '修复 schema down 迁移',
      nextDebt: '验证 rollbackSchemaTo',
    });
    assert.equal(tB.stack.activeTaskId, 'task_b');
    const parkedA = tB.stack.tasks.find((x) => x.taskId === 'task_a');
    assert.equal(parkedA.status, 'parked');
    assert.equal(parkedA.nextDebt, '写好 fail-open client');

    // 3. Premature close guard: closing Task B without closing evidence MUST fail!
    const badClose = await fetch(`${ctx.base}/api/attention/task`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'p-mt', op: 'close', taskId: 'task_b' }),
    });
    assert.equal(badClose.status, 400);
    assert.equal((await badClose.json()).code, 'PREMATURE_CLOSE_MISSING_EVIDENCE');

    // 4. Close Task B with real evidence -> auto-resumes parked Task A!
    const goodClose = await post('/api/attention/task', {
      projectId: 'p-mt', op: 'close', taskId: 'task_b', evidence: 'L3-DOWN-MIG PASS',
    });
    assert.equal(goodClose.ok, true);
    assert.equal(goodClose.stack.activeTaskId, 'task_a', 'closing B must auto-resume parked A');

    // 5. Cold restart verifies focus stack & parked debts survive untouched
    await ctx.srv.stop({ drainTimeoutMs: 500 });
    ctx.facade.close();
    ctx = await boot();

    const snap = await (await fetch(`${ctx.base}/api/attention/stack?projectId=p-mt`)).json();
    assert.equal(snap.ok, true);
    assert.equal(snap.activeTaskId, 'task_a');
    assert.equal(snap.openDebts.length, 1);

    // 6. Full-surface DSH sidecar client pulls brief + attention + ai-map + vault in ONE fail-open snapshot
    const dsh = createDshBrainClient({ baseUrl: ctx.base, projectId: 'p-mt', timeoutMs: 1500 });
    const ctxSnap = await dsh.syncContext();
    assert.equal(ctxSnap.degraded, false);
    assert.equal(ctxSnap.attention.activeTaskId, 'task_a');
    assert.ok(ctxSnap.aiMap.departments.length === 4);
    assert.ok(ctxSnap.supervisor.ok === true);
    assert.ok(ctxSnap.compiledWakeupHeader.includes('task_a'), 'wakeup header must anchor active task');

    // 7. Offline fail-open guarantee: dead port NEVER throws & still returns local promise check!
    const dead = createDshBrainClient({ baseUrl: 'http://127.0.0.1:1', projectId: 'p-mt', timeoutMs: 150 });
    const offSnap = await dead.syncContext();
    assert.equal(offSnap.degraded, true);
    assert.equal(offSnap.allowProceed, true);
  } finally {
    await ctx.srv.stop({ drainTimeoutMs: 500 });
    ctx.facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('L3-DOWN-MIG-1 journal rollbackSchemaTo rolls back schema_migrations version cleanly and re-migrates idempotently', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-down-'));
  const dbPath = path.join(d, 'j.sqlite');
  let j = openJournal(dbPath);
  try {
    assert.equal(getSchemaStatus(j).currentVersion, 3);
    const rb = rollbackSchemaTo(j, 2);
    assert.equal(rb.ok, true);
    assert.deepEqual(rb.rolledBack, [3]);
    assert.equal(getSchemaStatus(j).currentVersion, 2);
    j.close();

    // Reopening migrates cleanly back up to 3!
    j = openJournal(dbPath);
    assert.equal(getSchemaStatus(j).currentVersion, 3);
  } finally {
    j.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
