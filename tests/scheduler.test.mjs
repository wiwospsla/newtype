import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateTimedReport, startReportScheduler } from '../src/scheduler.mjs';

test('定时自动汇报：生成 latest_report.md + 追加 history.log，并能按定时器触发多次', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-test-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const boardPath = path.join(tmpDir, '黑板.md');
  const userFile = path.join(tmpDir, 'data', 'user_data.json');
  const expFile = path.join(tmpDir, 'data', 'experiences_data.json');
  const outFile = path.join(tmpDir, 'data', 'latest_report.md');
  const historyFile = path.join(tmpDir, 'data', 'report_history.log');
  const sampleTest = path.join(tmpDir, 'ok.test.mjs');

  fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
  fs.writeFileSync(boardPath, '# 黑板\n## 1. 用户原话\n- “测试”\n| **T1** | 活 | 验 | ✅ 完成 | A |\n', 'utf8');
  fs.writeFileSync(userFile, JSON.stringify({ profile: {}, taboos: ['不准偷懒'], preferences: [] }), 'utf8');
  fs.writeFileSync(expFile, JSON.stringify([{ id: 'EXP-001' }]), 'utf8');
  fs.writeFileSync(sampleTest, `import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => assert.equal(1, 1));\n`, 'utf8');

  let count = 0;
  const ctrl = startReportScheduler({
    rootDir: tmpDir,
    boardPath,
    userFile,
    expFile,
    outFile,
    historyFile,
    testFiles: [sampleTest],
    intervalMs: 60,
    onReport: () => {
      count += 1;
    },
  });

  await new Promise((r) => setTimeout(r, 160));
  ctrl.stop();

  assert.ok(count >= 2, `定时器应至少触发 2 次，实际 ${count} 次`);
  assert.equal(fs.existsSync(outFile), true);
  assert.equal(fs.existsSync(historyFile), true);

  const reportMd = fs.readFileSync(outFile, 'utf8');
  assert.match(reportMd, /定时自动汇报/);
  assert.match(reportMd, /✅ 正常/);
  assert.match(reportMd, /1\/1 通过/);
  assert.match(reportMd, /GREEN/);

  const historyLines = fs.readFileSync(historyFile, 'utf8').trim().split('\n');
  assert.ok(historyLines.length >= 2);
});
