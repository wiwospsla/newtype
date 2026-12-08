import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadMemory,
  addQuote,
  addRule,
  toggleRule,
  addExperience,
  lookupExperience,
} from '../core/memory.mjs';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'core-memory-'));
}

test('loadMemory：目录/文件不存在时返回空结构', () => {
  const dir = tmpDir();
  const memory = loadMemory(dir);
  assert.deepEqual(memory, { quotes: [], taboos: [], rules: [], experiences: [] });
});

test('addQuote：普通原话只进 quotes，不进 taboos', () => {
  const dir = tmpDir();
  const result = addQuote(dir, '今天天气不错');
  assert.equal(result.isTaboo, false);
  assert.deepEqual(result.memory.quotes, ['今天天气不错']);
  assert.deepEqual(result.memory.taboos, []);

  // 落盘后重新加载一致
  const reloaded = loadMemory(dir);
  assert.deepEqual(reloaded.quotes, ['今天天气不错']);
});

test('addQuote：含强约束词自动分拣进 taboos，且去重', () => {
  const dir = tmpDir();
  const r1 = addQuote(dir, '不准第二遍犯同样的错');
  assert.equal(r1.isTaboo, true);
  assert.deepEqual(r1.memory.quotes, ['不准第二遍犯同样的错']);
  assert.deepEqual(r1.memory.taboos, ['不准第二遍犯同样的错']);

  // 重复写入同一句话，quotes 和 taboos 都不应重复
  const r2 = addQuote(dir, '不准第二遍犯同样的错');
  assert.equal(r2.memory.quotes.length, 1);
  assert.equal(r2.memory.taboos.length, 1);

  // 覆盖其余关键词
  const words = ['不要形式主义', '别糊弄', '禁止瞎猜', '不能偷懒', '不许乱改', '必须核实'];
  for (const w of words) {
    const r = addQuote(dir, w);
    assert.equal(r.isTaboo, true, `${w} 应被判定为禁忌`);
  }
});

test('addRule / toggleRule：原样存入，分配递增 ID，可一键开关', () => {
  const dir = tmpDir();
  const raw1 = '写代码必须先看现有约定，再动手';
  const { rule: rule1 } = addRule(dir, raw1);
  assert.equal(rule1.id, 'R-001');
  assert.equal(rule1.raw, raw1); // 原样存入，不做任何正则改写
  assert.equal(rule1.enabled, true);
  assert.equal(typeof rule1.createdAt, 'string');

  const raw2 = '测试必须跑绿才能收口';
  const { rule: rule2 } = addRule(dir, raw2);
  assert.equal(rule2.id, 'R-002');

  // 关闭 R-001
  const { rule: toggled } = toggleRule(dir, 'R-001', false);
  assert.equal(toggled.id, 'R-001');
  assert.equal(toggled.enabled, false);

  // R-002 不受影响
  const memory = loadMemory(dir);
  const r2 = memory.rules.find((r) => r.id === 'R-002');
  assert.equal(r2.enabled, true);

  // 重新打开 R-001
  const { rule: reopened } = toggleRule(dir, 'R-001', true);
  assert.equal(reopened.enabled, true);
});

test('toggleRule：规则不存在时抛错', () => {
  const dir = tmpDir();
  assert.throws(() => toggleRule(dir, 'R-999', false), /找不到规则/);
});

test('addExperience：缺少必填字段直接抛错', () => {
  const dir = tmpDir();
  assert.throws(() => addExperience(dir, { trap: 't', howToSucceed: 'h' }), /scene/);
  assert.throws(() => addExperience(dir, { scene: 's', howToSucceed: 'h' }), /trap/);
  assert.throws(() => addExperience(dir, { scene: 's', trap: 't' }), /howToSucceed/);
  assert.throws(() => addExperience(dir, {}), /scene/);
});

test('addExperience：正常存入并分配递增 EXP ID，重复条目不重复追加', () => {
  const dir = tmpDir();
  const exp1 = {
    scene: '在 Windows 解压带中文文件名的压缩包',
    trap: '系统自带 tar 会静默丢文件',
    howToSucceed: '用 MSYS tar.exe 解压并核对数量',
    source: '实测',
  };
  const { experience: e1, duplicated: d1 } = addExperience(dir, exp1);
  assert.equal(e1.id, 'EXP-001');
  assert.equal(d1, false);

  const exp2 = {
    scene: '给客户配置微信小程序支付回调验签',
    trap: '签名字段顺序不对导致验签失败',
    howToSucceed: '按官方文档字典序拼接参数再签名',
    source: '文档',
  };
  const { experience: e2 } = addExperience(dir, exp2);
  assert.equal(e2.id, 'EXP-002');

  // 重复追加同一条经验，不应产生新 ID
  const { experience: e1dup, duplicated: d2 } = addExperience(dir, exp1);
  assert.equal(e1dup.id, 'EXP-001');
  assert.equal(d2, true);

  const memory = loadMemory(dir);
  assert.equal(memory.experiences.length, 2);
});

test('lookupExperience：命中本地经验可直接避雷', () => {
  const dir = tmpDir();
  addExperience(dir, {
    scene: '在 Windows 解压带中文文件名的 tar.gz 压缩包',
    trap: '用系统自带 tar.exe 会静默丢文件并报错',
    howToSucceed: '把 Git usr/bin 加到 PATH 后调用 MSYS tar.exe 解压',
    source: '实测',
  });

  const hit = lookupExperience(dir, '我要在 Windows 解压一个中文 tar.gz 文件');
  assert.equal(hit.found, true);
  assert.equal(hit.needSearch, false);
  assert.equal(hit.matched.length, 1);
  assert.match(hit.matched[0].howToSucceed, /MSYS tar\.exe/);
});

test('lookupExperience：未命中时明确要求外部搜索', () => {
  const dir = tmpDir();
  addExperience(dir, {
    scene: '在 Windows 解压带中文文件名的 tar.gz 压缩包',
    trap: '用系统自带 tar.exe 会静默丢文件并报错',
    howToSucceed: '把 Git usr/bin 加到 PATH 后调用 MSYS tar.exe 解压',
    source: '实测',
  });

  const miss = lookupExperience(dir, '给客户配置微信小程序支付回调验签');
  assert.equal(miss.found, false);
  assert.equal(miss.needSearch, true);
  assert.deepEqual(miss.matched, []);
});

test('lookupExperience：英文场景也能按单词匹配', () => {
  const dir = tmpDir();
  addExperience(dir, {
    scene: 'deploy nodejs app to production server',
    trap: 'env variables missing causes crash',
    howToSucceed: 'use dotenv and verify all required keys before deploy',
    source: 'prod incident',
  });

  const hit = lookupExperience(dir, 'how to deploy nodejs safely');
  assert.equal(hit.found, true);
  assert.equal(hit.needSearch, false);
});
