// RED test for NewType v3: Process Data Stack (mapped with time + structural address)
// + AI Intent vs Implementation Shishan Diagnostic (Z0 data disconnect, Z1 fake integration,
//   Z2 proxy metric gaming, Z3 hidden duty creep).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';
import {
  buildProcessStack,
  diagnoseIntentShishan,
} from '../runtime/self_cognition.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-sh', secret: 'sh-secret-0123456789abcdef', scopes: ['read', 'write'] };

test('SHISHAN-Z0 process stack catches data disconnect when C reads stale A bypassing B', () => {
  const stack = buildProcessStack([
    { runId: 'r1', stepId: 'A', parentIds: [], intentId: 'i1', track: 'intent', inputRefs: [], outputRefs: ['snapA@v1'], status: 'ok' },
    { runId: 'r1', stepId: 'B', parentIds: ['A'], intentId: 'i1', track: 'exec', inputRefs: ['snapA@v1'], outputRefs: ['snapB@v2'], status: 'ok' },
    { runId: 'r1', stepId: 'C', parentIds: ['B'], intentId: 'i1', track: 'data', inputRefs: ['snapA@v1'], outputRefs: ['out@v3'], status: 'ok' },
  ]);
  assert.equal(stack.ok, true);
  assert.equal(stack.nodes.length, 3);
  assert.ok(stack.disconnects.length >= 1, 'must detect stale bypass disconnect');
  const disc = stack.disconnects[0];
  assert.equal(disc.code, 'DATA_DISCONNECT');
  assert.equal(disc.producerStepId, 'B');
  assert.equal(disc.consumerStepId, 'C');
  assert.equal(disc.bypassedRef, 'snapB@v2');
  assert.equal(disc.staleRefRead, 'snapA@v1');
});

test('SHISHAN-Z1/Z2/Z3 intent vs implementation analyzer catches fake integration, proxy gaming, and hidden duty creep', () => {
  const z1 = diagnoseIntentShishan({
    obligation: '接入主链 runTask 参与真实执行',
    sourceQuote: '必须接入主链',
    expected: { kind: 'mainchain_wired', targetSymbol: 'overlayIndexQuery', expectedSideEffect: 'read_only' },
    observed: { exported: true, unitTestsPassed: true, mainchainCalls: 0, behaviorChangedOnRemove: false },
  });
  assert.equal(z1.verdict, 'violated');
  assert.equal(z1.shishanType, 'FAKE_INTEGRATION');
  assert.ok(z1.repairPlan && z1.regressionTest);

  const z2 = diagnoseIntentShishan({
    obligation: '消除重复写入，重复提交仅落 1 条记录',
    sourceQuote: '消除重复写入',
    expected: { kind: 'idempotent_write', maxPersistedRows: 1 },
    observed: { gatesPassed: 3, linesReduced: 40, persistedRowsOnDuplicate: 2 },
  });
  assert.equal(z2.verdict, 'violated');
  assert.equal(z2.shishanType, 'PROXY_METRIC_GAMING');

  const z3 = diagnoseIntentShishan({
    obligation: '保持该模块只读职责',
    sourceQuote: '只读预览',
    expected: { kind: 'read_only_duty', exportCountBefore: 4 },
    observed: { exportCountAfter: 4, addedEffects: ['db_write', 'fs_write'] },
  });
  assert.equal(z3.verdict, 'violated');
  assert.equal(z3.shishanType, 'HIDDEN_DUTY_CREEP');
  assert.deepEqual(z3.addedEffects, ['db_write', 'fs_write']);

  const ok = diagnoseIntentShishan({
    obligation: '接入主链 runTask 参与真实执行',
    sourceQuote: '必须接入主链',
    expected: { kind: 'mainchain_wired', targetSymbol: 'overlayIndexQuery' },
    observed: { exported: true, unitTestsPassed: true, mainchainCalls: 2, behaviorChangedOnRemove: true },
  });
  assert.equal(ok.verdict, 'satisfied');

  const insufficient = diagnoseIntentShishan({
    obligation: '接入主链 runTask 参与真实执行',
    sourceQuote: '必须接入主链',
    expected: { kind: 'mainchain_wired', targetSymbol: 'overlayIndexQuery' },
    observed: {},
  });
  assert.equal(insufficient.verdict, 'insufficient_evidence');
});

test('SHISHAN-HTTP /api/self/process-stack & /api/self/diagnose-intent work live and archive without losing chain', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-shishan-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-sh', subjectId: 'u1', receiptId: 'sh-1', branchId: 'b-1',
        goal: 'fix_shishan', action: { capability: 'read', target: 'mod', reversibility: 'R0' },
        lensPatch: { v: 1 },
      }),
    });

    const diag = await (await fetch(`${base}/api/self/diagnose-intent`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-sh',
        obligation: '消除重复写入',
        sourceQuote: '同一回执不得写两条',
        expected: { kind: 'idempotent_write', maxPersistedRows: 1 },
        observed: { gatesPassed: 3, persistedRowsOnDuplicate: 2 },
      }),
    })).json();
    assert.equal(diag.ok, true);
    assert.equal(diag.diagnosis.verdict, 'violated');
    assert.equal(diag.diagnosis.shishanType, 'PROXY_METRIC_GAMING');

    const stackRes = await (await fetch(`${base}/api/self/process-stack?projectId=p-sh`)).json();
    assert.equal(stackRes.ok, true);
    assert.ok(stackRes.stack.nodes.length >= 1, 'diagnosis & task run must live in addressable process stack');
    assert.ok(stackRes.stack.nodes.some((n) => n.track === 'evidence' && n.shishanType === 'PROXY_METRIC_GAMING'));

    const arch = await (await fetch(`${base}/api/self/process-stack/archive`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'p-sh', stepId: stackRes.stack.nodes[0].stepId }),
    })).json();
    assert.equal(arch.ok, true);
    const active = await (await fetch(`${base}/api/self/process-stack?projectId=p-sh&scope=active`)).json();
    const all = await (await fetch(`${base}/api/self/process-stack?projectId=p-sh&scope=all`)).json();
    assert.equal(active.stack.nodes.length, all.stack.nodes.length - 1, 'archive hides from active without deleting chain');
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
