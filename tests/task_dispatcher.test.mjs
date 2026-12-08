import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  createDispatchPlan,
  buildWorkerBrief,
  collectAndVerifyResult,
} from '../src/task_dispatcher.mjs';

function makeTmpRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-dispatcher-'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });

  fs.writeFileSync(
    path.join(dir, 'data', 'user_data.json'),
    JSON.stringify(
      {
        profile: {},
        taboos: ['不准并发直写黑板.md', '同一个坑踩过一次不准再踩第二次'],
        preferences: ['每件事四行交接：改了什么 / 为什么 / 下次注意 / 证据'],
      },
      null,
      2
    ),
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'data', 'experiences_data.json'),
    JSON.stringify(
      [
        {
          id: 'EXP-001',
          scene: '多个 Agent 并发写文件路径契约不一致',
          trap: 'C1 写 data/models/<id>，C2 写 models/<id>，联调才发现对不上',
          howToSucceed: '派活前先用 sharedContract 统一路径约定，写进交接包',
          bridgeStatus: 'GREEN',
        },
      ],
      null,
      2
    ),
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'data', 'broadcast.jsonl'),
    [
      JSON.stringify({ ts: '2026-12-03T00:00:00.000Z', type: 'LESSON_FIXED', lesson: '广播1' }),
      JSON.stringify({ ts: '2026-12-03T00:00:01.000Z', type: 'LESSON_FIXED', lesson: '广播2' }),
    ].join('\n') + '\n',
    'utf8'
  );

  // 黑板.md 本身存在于 tmp root，但测试绝不会去修改它，只用来验证“禁止声明为 ownFiles”
  fs.writeFileSync(path.join(dir, '黑板.md'), '# 黑板\n\n占位内容\n', 'utf8');

  return dir;
}

test('测试1：两个任务抢同一个文件 -> createDispatchPlan 直接报错拦死', () => {
  const tasks = [
    {
      id: 'T1',
      owner: 'Agent-A',
      title: '写模块A',
      ownFiles: ['src/moduleA.mjs', 'src/shared_utils.mjs'],
      sharedContract: {},
      testCmd: 'node --test tests/moduleA.test.mjs',
    },
    {
      id: 'T2',
      owner: 'Agent-B',
      title: '写模块B',
      ownFiles: ['src/moduleB.mjs', 'src/shared_utils.mjs'], // 和 T1 抢 shared_utils.mjs
      sharedContract: {},
      testCmd: 'node --test tests/moduleB.test.mjs',
    },
  ];

  assert.throws(
    () => createDispatchPlan(tasks),
    /文件归属冲突/,
    '应该因为 shared_utils.mjs 重叠而抛错'
  );
});

test('测试1b：任一任务试图把 黑板.md 声明为 ownFiles -> 直接报错拦死', () => {
  const tasks = [
    {
      id: 'T1',
      owner: 'Agent-A',
      title: '写模块A',
      ownFiles: ['src/moduleA.mjs'],
      sharedContract: {},
      testCmd: 'node --test tests/moduleA.test.mjs',
    },
    {
      id: 'T2',
      owner: 'Agent-B',
      title: '顺手改黑板',
      ownFiles: ['黑板.md'], // 不准任何任务直接并发写黑板
      sharedContract: {},
      testCmd: 'node --test tests/moduleB.test.mjs',
    },
  ];

  assert.throws(
    () => createDispatchPlan(tasks),
    /全局共享文件/,
    '应该因为试图并发写黑板.md 而抛错'
  );
});

test('测试2：文件互不重叠 -> createDispatchPlan 放行，buildWorkerBrief 自动带上禁忌/经验/广播', () => {
  const tmpRoot = makeTmpRoot();

  const tasks = [
    {
      id: 'C1',
      owner: 'Agent-C1',
      title: '写模型存储模块',
      ownFiles: ['src/model_store.mjs'],
      sharedContract: { modelPathPattern: 'data/models/<id>' },
      testCmd: 'node --test tests/model_store.test.mjs',
    },
    {
      id: 'C2',
      owner: 'Agent-C2',
      title: '写模型读取模块',
      ownFiles: ['src/model_reader.mjs'],
      sharedContract: { modelPathPattern: 'data/models/<id>' },
      testCmd: 'node --test tests/model_reader.test.mjs',
    },
  ];

  const plan = createDispatchPlan(tasks);
  assert.equal(plan.tasks.length, 2);
  assert.ok(plan.fileOwnerMap.get('src/model_store.mjs'));
  assert.ok(plan.fileOwnerMap.get('src/model_reader.mjs'));

  const brief = buildWorkerBrief({ rootDir: tmpRoot, task: tasks[0] });

  assert.equal(brief.taskId, 'C1');
  assert.equal(brief.owner, 'Agent-C1');
  assert.deepEqual(brief.ownFiles, ['src/model_store.mjs']);
  assert.deepEqual(brief.sharedContract, { modelPathPattern: 'data/models/<id>' });

  assert.ok(Array.isArray(brief.taboos) && brief.taboos.length === 2, '应带上 taboos');
  assert.ok(brief.taboos.includes('不准并发直写黑板.md'));

  assert.ok(Array.isArray(brief.relevantExperiences) && brief.relevantExperiences.length === 1, '应带上经验');
  assert.equal(brief.relevantExperiences[0].id, 'EXP-001');

  assert.ok(Array.isArray(brief.recentBroadcasts) && brief.recentBroadcasts.length === 2, '应带上广播');
  assert.equal(brief.recentBroadcasts[0].lesson, '广播1');

  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('测试3a：collectAndVerifyResult 在 testPassed=false 时拦死', () => {
  const task = { id: 'C1', owner: 'Agent-C1' };
  const verdict = collectAndVerifyResult({
    task,
    result: { claim: '完成了模型存储模块' },
    testPassed: false,
    evidenceFile: undefined,
    evidenceQuote: undefined,
  });

  assert.equal(verdict.verdict, 'REJECTED');
  assert.match(verdict.reason, /测试未通过/);
});

test('测试3b：collectAndVerifyResult 在假原文证据（引文对不上）时拦死', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-dispatcher-ev-'));
  const evidenceFile = path.join(tmpRoot, 'proof.txt');
  fs.writeFileSync(evidenceFile, '模型存储模块已经写好，支持 CRUD。', 'utf8');

  const task = { id: 'C1', owner: 'Agent-C1' };
  const verdict = collectAndVerifyResult({
    task,
    result: { claim: '完成了模型存储模块并且还支持分布式锁' },
    testPassed: true,
    evidenceFile,
    evidenceQuote: '支持分布式锁', // 原文里根本没有这句话，是编的
  });

  assert.equal(verdict.verdict, 'REJECTED');
  assert.match(verdict.reason, /泡桥未放行/);
  assert.equal(verdict.bridge.status, 'YELLOW');

  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('测试3c：collectAndVerifyResult 在真原文证据 + 测试通过时放行', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-dispatcher-ev-ok-'));
  const evidenceFile = path.join(tmpRoot, 'proof.txt');
  const realQuote = '模型存储模块已经写好，支持 CRUD，测试 5/5 通过。';
  fs.writeFileSync(evidenceFile, realQuote, 'utf8');

  const task = { id: 'C1', owner: 'Agent-C1' };
  const verdict = collectAndVerifyResult({
    task,
    result: { claim: '完成了模型存储模块' },
    testPassed: true,
    evidenceFile,
    evidenceQuote: '测试 5/5 通过',
  });

  assert.equal(verdict.verdict, 'PASS');
  assert.equal(verdict.bridge.status, 'GREEN');

  fs.rmSync(tmpRoot, { recursive: true, force: true });
});
