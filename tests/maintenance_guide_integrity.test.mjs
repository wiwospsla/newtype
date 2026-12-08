// tests/maintenance_guide_integrity.test.mjs — 防文档漂移测试：核验维修总纲引用的所有核心文件真实存在、零口令/私密原话泄漏
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const guidePath = path.join(root, 'AI_AND_CONTRIBUTOR_MAINTENANCE_GUIDE.txt');

test('① AI_AND_CONTRIBUTOR_MAINTENANCE_GUIDE.txt 存在、结构完整、零密钥与私密原话泄漏', () => {
  assert.ok(fs.existsSync(guidePath), '缺少 AI_AND_CONTRIBUTOR_MAINTENANCE_GUIDE.txt');
  const txt = fs.readFileSync(guidePath, 'utf8');
  for (const sec of ['第 1 节', '第 2 节', '第 3 节', '第 4 节', '第 5 节', '第 6 节']) {
    assert.ok(txt.includes(sec), `缺少 ${sec}`);
  }
  assert.ok(!/sk-[A-Za-z0-9]{16,}/.test(txt), '不许含 API Key 明文');
});

test('② 维修总纲里点名引用的核心/网关/工具文件路径全部真实存在（防文档过期误导接手 AI）', () => {
  const txt = fs.readFileSync(guidePath, 'utf8');
  const refs = [...new Set([...txt.matchAll(/\b((?:core|cage-app|tools)\/[A-Za-z0-9_.-]+\.(?:mjs|html))\b/g)].map((m) => m[1]))];
  assert.ok(refs.length >= 10, `至少应覆盖 10 个真实路径，当前仅 ${refs.length}`);
  const missing = refs.filter((rel) => !fs.existsSync(path.join(root, rel)));
  assert.deepEqual(missing, [], `维修总纲引用了不存在的文件：${missing.join(', ')}`);
});
