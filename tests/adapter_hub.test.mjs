import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAdapterHub } from '../src/adapter_hub.mjs';

function makeTmpLedgerPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adapter-hub-test-'));
  return path.join(dir, 'ledger.jsonl');
}

function readLedgerLines(ledgerPath) {
  if (!fs.existsSync(ledgerPath)) return [];
  const raw = fs.readFileSync(ledgerPath, 'utf8');
  return raw
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

test('注册 mcp/openapi/cli 三种工具，契约全过后用同一套 hub.call 调用，账本记录全部调用', async () => {
  const ledgerPath = makeTmpLedgerPath();
  const hub = createAdapterHub({ ledgerPath });

  // --- mcp 工具：模拟一个 echo 风格的 MCP 工具 ---
  const mcpHandler = async (input) => ({ role: 'mcp', echo: input.text });
  const mcpResult = await hub.register({
    id: 'mcp-echo',
    protocol: 'mcp',
    handler: mcpHandler,
    contractTests: [
      { input: { text: 'hello' }, expect: { role: 'mcp', echo: 'hello' } },
      { input: { text: 'world' }, expect: { role: 'mcp', echo: 'world' } },
    ],
  });
  assert.equal(mcpResult.status, 'GREEN');

  // --- openapi 工具：模拟一个返回状态码+body 的 REST 接口 ---
  const openapiHandler = async (input) => ({
    status: 200,
    body: { sum: input.a + input.b },
  });
  const openapiResult = await hub.register({
    id: 'openapi-add',
    protocol: 'openapi',
    handler: openapiHandler,
    contractTests: [
      { input: { a: 1, b: 2 }, expect: { status: 200, body: { sum: 3 } } },
      { input: { a: 10, b: 5 }, expect: { status: 200, body: { sum: 15 } } },
    ],
  });
  assert.equal(openapiResult.status, 'GREEN');

  // --- cli 工具：模拟一个命令行工具（同步返回） ---
  const cliHandler = (input) => `exit=0 output=${input.cmd.toUpperCase()}`;
  const cliResult = await hub.register({
    id: 'cli-upper',
    protocol: 'cli',
    handler: cliHandler,
    contractTests: [
      { input: { cmd: 'ls' }, expect: 'exit=0 output=LS' },
      { input: { cmd: 'pwd' }, expect: 'exit=0 output=PWD' },
    ],
  });
  assert.equal(cliResult.status, 'GREEN');

  // 同一套 hub.call(id, input) 调用三种协议
  const r1 = await hub.call('mcp-echo', { text: 'kiro' });
  assert.equal(r1.ok, true);
  assert.equal(r1.protocol, 'mcp');
  assert.deepEqual(r1.output, { role: 'mcp', echo: 'kiro' });
  assert.equal(typeof r1.durationMs, 'number');

  const r2 = await hub.call('openapi-add', { a: 7, b: 8 });
  assert.equal(r2.ok, true);
  assert.equal(r2.protocol, 'openapi');
  assert.deepEqual(r2.output, { status: 200, body: { sum: 15 } });

  const r3 = await hub.call('cli-upper', { cmd: 'whoami' });
  assert.equal(r3.ok, true);
  assert.equal(r3.protocol, 'cli');
  assert.equal(r3.output, 'exit=0 output=WHOAMI');

  // 账本应记录全部 3 条调用（注意 register 阶段跑契约测试不经过 call()，不落账本）
  const lines = readLedgerLines(ledgerPath);
  assert.equal(lines.length, 3);

  const ids = lines.map((l) => l.id);
  assert.deepEqual(ids, ['mcp-echo', 'openapi-add', 'cli-upper']);

  for (const line of lines) {
    assert.ok(line.ts, '每条账本需要时间戳');
    assert.ok(['mcp', 'openapi', 'cli'].includes(line.protocol));
    assert.equal(line.outcome, 'OK');
    assert.ok('inputSummary' in line);
    assert.ok('outputSummary' in line);
    assert.equal(typeof line.durationMs, 'number');
  }
});

test('契约测试不过的工具直接被拒绝注册（RED），且无法被 call', async () => {
  const ledgerPath = makeTmpLedgerPath();
  const hub = createAdapterHub({ ledgerPath });

  const brokenHandler = async (input) => ({ value: input.n + 1 }); // 故意算错契约期望

  const result = await hub.register({
    id: 'broken-tool',
    protocol: 'openapi',
    handler: brokenHandler,
    contractTests: [
      { input: { n: 1 }, expect: { value: 100 } }, // 期望值和实现不符 -> 漂移
    ],
  });

  assert.equal(result.status, 'RED');
  assert.ok(Array.isArray(result.drifts));
  assert.ok(result.drifts.length >= 1);
  assert.equal(result.drifts[0].reason, '实际输出与契约期望不一致（漂移）');
  assert.deepEqual(result.drifts[0].expected, { value: 100 });
  assert.deepEqual(result.drifts[0].actual, { value: 2 });

  // 工具目录里查不到它
  assert.equal(hub.getStatus('broken-tool'), null);
  assert.deepEqual(hub.list(), []);

  // call 应该被拒绝
  const callResult = await hub.call('broken-tool', { n: 1 });
  assert.equal(callResult.ok, false);
  assert.match(callResult.error, /未注册或已被拒绝注册/);
});

test('已注册工具底层行为漂移后，checkDrift 检出 DRIFTED，后续 hub.call 自动拦截', async () => {
  const ledgerPath = makeTmpLedgerPath();
  const hub = createAdapterHub({ ledgerPath });

  // 用一个可变的闭包状态模拟「外部接口改版」
  let behaviorVersion = 'v1';
  const handler = async (input) => {
    if (behaviorVersion === 'v1') {
      return { version: 'v1', doubled: input.n * 2 };
    }
    // v2 改版：字段名变了，输出结构漂移
    return { version: 'v2', result: input.n * 2 };
  };

  const contractTests = [
    { input: { n: 3 }, expect: { version: 'v1', doubled: 6 } },
    { input: { n: 5 }, expect: { version: 'v1', doubled: 10 } },
  ];

  const registerResult = await hub.register({
    id: 'flaky-cli',
    protocol: 'cli',
    handler,
    contractTests,
  });
  assert.equal(registerResult.status, 'GREEN');

  // 改版前能正常调用
  const beforeDrift = await hub.call('flaky-cli', { n: 4 });
  assert.equal(beforeDrift.ok, true);
  assert.deepEqual(beforeDrift.output, { version: 'v1', doubled: 8 });

  // 模拟外部接口改版
  behaviorVersion = 'v2';

  const driftResult = await hub.checkDrift('flaky-cli');
  assert.equal(driftResult.status, 'DRIFTED');
  assert.ok(driftResult.drifts.length >= 1);
  assert.equal(hub.getStatus('flaky-cli'), 'DRIFTED');

  // 之后 call 必须被自动拦截，不再盲调
  const afterDrift = await hub.call('flaky-cli', { n: 4 });
  assert.equal(afterDrift.ok, false);
  assert.match(afterDrift.error, /DRIFTED/);

  // 账本里应能看到调用成功记录 + DRIFT_DETECTED 记录 + 拦截记录
  const lines = readLedgerLines(ledgerPath);
  const outcomes = lines.map((l) => l.outcome);
  assert.ok(outcomes.includes('OK'));
  assert.ok(outcomes.includes('DRIFT_DETECTED'));
  assert.ok(outcomes.includes('REJECTED_DRIFTED'));
});
