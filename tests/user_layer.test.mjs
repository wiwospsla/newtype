// user_layer.test.mjs —— user_layer.mjs 的最小测试。
// 黑板第2节坑4：测试必须用临时目录，不准污染正式目录。所以这里每个测试都在
// os.tmpdir() 下建一个独立随机子目录，测完删掉。

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  loadUserLayer,
  rememberPreference,
  rememberTaboo,
  setProfileField,
  formatPromptHint,
} from '../src/user_layer.mjs';

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'user-layer-test-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('文件不存在时 loadUserLayer 返回空结构，不报错', () => {
  withTempDir((dir) => {
    const fp = join(dir, 'nonexistent.json');
    const data = loadUserLayer(fp);
    assert.deepEqual(data, { profile: {}, taboos: [], preferences: [] });
  });
});

test('rememberTaboo 存了之后能读回来，重复记不重复', () => {
  withTempDir((dir) => {
    const fp = join(dir, 'user.json');
    rememberTaboo(fp, '别用表格');
    rememberTaboo(fp, '别用表格'); // 重复记一次
    const data = loadUserLayer(fp);
    assert.deepEqual(data.taboos, ['别用表格']);
  });
});

test('rememberPreference 存了之后能读回来', () => {
  withTempDir((dir) => {
    const fp = join(dir, 'user.json');
    rememberPreference(fp, '喜欢简短回答');
    const data = loadUserLayer(fp);
    assert.deepEqual(data.preferences, ['喜欢简短回答']);
  });
});

test('setProfileField 能存基本信息', () => {
  withTempDir((dir) => {
    const fp = join(dir, 'user.json');
    setProfileField(fp, 'name', '张三');
    const data = loadUserLayer(fp);
    assert.equal(data.profile.name, '张三');
  });
});

test('三类数据互不覆盖，能同时存在同一个文件', () => {
  withTempDir((dir) => {
    const fp = join(dir, 'user.json');
    setProfileField(fp, 'role', '产品经理');
    rememberTaboo(fp, '别用表格');
    rememberPreference(fp, '要人话');
    const data = loadUserLayer(fp);
    assert.equal(data.profile.role, '产品经理');
    assert.deepEqual(data.taboos, ['别用表格']);
    assert.deepEqual(data.preferences, ['要人话']);
  });
});

test('formatPromptHint 把禁忌放最前面', () => {
  const data = {
    profile: { name: '张三' },
    taboos: ['别用表格'],
    preferences: ['要人话'],
  };
  const hint = formatPromptHint(data);
  const tabooIndex = hint.indexOf('禁忌');
  const prefIndex = hint.indexOf('喜好');
  const profileIndex = hint.indexOf('是谁');
  assert.ok(tabooIndex >= 0 && tabooIndex < prefIndex);
  assert.ok(prefIndex < profileIndex);
  assert.ok(hint.includes('别用表格'));
  assert.ok(hint.includes('要人话'));
  assert.ok(hint.includes('张三'));
});

test('formatPromptHint 空数据不报错，给出提示', () => {
  const hint = formatPromptHint({ profile: {}, taboos: [], preferences: [] });
  assert.equal(typeof hint, 'string');
  assert.ok(hint.length > 0);
});
