// tests/core_handoff.test.mjs —— P3 独立测试：core/handoff.mjs + cli.mjs
// 测试1：在 os.tmpdir() 临时目录里跑 cli.mjs quote/rule，再跑 handoff，验证禁忌和定制规则准确出现
// 测试2：node cli.mjs handoff 在正式根目录（兼容 data/ 与 黑板.md）能正常跑通并输出非空交接包

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');
const CLI_PATH = path.join(PROJECT_ROOT, 'cli.mjs');

function runCli(args) {
  return execFileSync('node', [CLI_PATH, ...args], {
    encoding: 'utf-8',
    cwd: PROJECT_ROOT,
  });
}

test('临时目录：quote 识别禁忌 + rule 添加定制规则，handoff 准确输出两者', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'core-handoff-test-'));
  try {
    const quoteOutput = runCli(['quote', '不准说谎', '--dir', tmpDir]);
    assert.match(quoteOutput, /禁忌/);

    const ruleOutput = runCli(['rule', '别用表格', '--dir', tmpDir]);
    assert.match(ruleOutput, /定制规则/);

    const handoffOutput = runCli(['handoff', '--dir', tmpDir]);

    assert.match(handoffOutput, /不准说谎/, '交接包里应准确出现刚存入的禁忌原话');
    assert.match(handoffOutput, /别用表格/, '交接包里应准确出现刚存入的定制规则原话');
    assert.match(handoffOutput, /绝对禁忌/);
    assert.match(handoffOutput, /启用中的定制规则/);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('正式根目录：handoff 兼容现有 data/ 和 黑板.md，正常跑通并输出非空交接包', () => {
  const output = runCli(['handoff', '--dir', PROJECT_ROOT]);

  assert.ok(output.trim().length > 0, '交接包不应为空');
  assert.match(output, /交接包/);
  assert.match(output, /绝对禁忌/);
  assert.match(output, /历史避雷经验/);
});
