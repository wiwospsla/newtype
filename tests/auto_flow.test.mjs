import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { autoRecordUserWords, autoFinishAndReport } from '../src/auto_flow.mjs';

test('全自动流水线：自动贴用户原话进黑板+用户层、自动跑测试+过桥验真、自动贴四行复盘并出汇报', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-flow-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const boardPath = path.join(tmpDir, '黑板.md');
  const userFile = path.join(tmpDir, 'user_data.json');
  const sampleTest = path.join(tmpDir, 'sample.test.mjs');

  fs.writeFileSync(
    boardPath,
    `# 黑板\n\n## 0. 活儿清单\n| **T9** | 测试自动流 | 跑通 | 🔄 测试员 | 测试员 |\n\n## 1. 用户原话\n- “旧原话”\n\n## 2. 踩过的坑\n\n## 4. 做到哪了\n`,
    'utf8'
  );
  fs.writeFileSync(
    sampleTest,
    `import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => assert.equal(1 + 1, 2));\n`,
    'utf8'
  );

  // 1. 自动记录用户原话到黑板 + user_data.json
  const rec = autoRecordUserWords('汇报和贴黑板必须全自动，不准靠嘴记', { boardPath, userFile });
  assert.equal(rec.recorded, true);
  assert.equal(rec.isTaboo, true);

  // 2. 自动跑测试 + 过泡桥 + 自动更新 T9 状态 + 自动贴四行复盘 + 生成汇报
  const rep = autoFinishAndReport({
    boardPath,
    taskId: 'T9',
    changed: '打通了自动贴原话和自动汇报流程',
    maintenanceAndGaps: '目前需要调用 autoFinishAndReport 或 stdin 喂 JSON 触发',
    nextStep: '直接把要记录的 JSON 喂给 node auto_flow.mjs',
    testFiles: [sampleTest],
    evidenceFile: boardPath,
    evidenceQuote: '汇报和贴黑板必须全自动',
  });

  assert.equal(rep.ok, true);
  assert.equal(rep.bridgeStatus, 'GREEN');

  const finalBoard = fs.readFileSync(boardPath, 'utf8');
  assert.match(finalBoard, /汇报和贴黑板必须全自动，不准靠嘴记/);
  assert.match(finalBoard, /\*\*T9\*\*.*✅ 完成（自动验真）/);
  assert.match(finalBoard, /1\/1 全部通过/);

  const userJson = JSON.parse(fs.readFileSync(userFile, 'utf8'));
  assert.ok(userJson.taboos.some((x) => x.includes('汇报和贴黑板必须全自动')));
});

test('硬门禁：触犯已存禁忌（比如把问题留给下一个人/以后再整理）时直接打回拦截，不准汇报', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-flow-block-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const boardPath = path.join(tmpDir, '黑板.md');
  const userFile = path.join(tmpDir, 'user_data.json');
  fs.writeFileSync(boardPath, '# 黑板\n## 1. 用户原话\n', 'utf8');
  fs.writeFileSync(
    userFile,
    JSON.stringify({ profile: {}, taboos: ['不准把问题轻飘飘留给下一个人'], preferences: [] }),
    'utf8'
  );

  assert.throws(
    () =>
      autoFinishAndReport({
        boardPath,
        userFile,
        changed: '写了个初版',
        maintenanceAndGaps: '目录有点乱，以后再整理，留给下一个人处理',
        nextStep: '下一个人接着干',
        evidenceFile: boardPath,
        evidenceQuote: '黑板',
      }),
    /触犯已存用户禁忌，禁止汇报/
  );
});
