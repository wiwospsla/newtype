// tests/world_state_no_ghost_docs.test.mjs — 世界状态门禁：无幽灵文档
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW = 'NEWTYPE_4ROLE_WORKFLOW.md';
const REQUIRED = ['AUDITOR_CHARTER_V1.md', 'PROGRAMMER_IRON_LAWS.md', 'ANTI_GOODHART_LAWS.md'];

/** 提取反引号包裹的顶层 .md 引用（不含路径分隔符） */
export function extractTopLevelMdRefs(text) {
  const refs = new Set();
  for (const m of text.matchAll(/`([^`\/\\\s]+\.md)`/g)) refs.add(m[1]);
  return [...refs];
}

/** 校验 dir 下 WORKFLOW 引用的每个 .md 都存在且非空；返回问题列表 */
export function findGhostDocs(dir) {
  const wf = path.join(dir, WORKFLOW);
  if (!fs.existsSync(wf)) return [`${WORKFLOW} 不存在`];
  const problems = [];
  for (const ref of extractTopLevelMdRefs(fs.readFileSync(wf, 'utf8'))) {
    const p = path.join(dir, ref);
    if (!fs.existsSync(p)) problems.push(`${ref} 不存在`);
    else if (fs.statSync(p).size <= 0) problems.push(`${ref} 为空`);
  }
  return problems;
}

test('NEWTYPE_4ROLE_WORKFLOW.md 引用的顶层 .md 全部真实存在且非空', () => {
  const refs = extractTopLevelMdRefs(fs.readFileSync(path.join(root, WORKFLOW), 'utf8'));
  assert.ok(refs.length > 0, '未提取到任何引用');
  for (const ref of refs) {
    const p = path.join(root, ref);
    assert.ok(fs.existsSync(p), `幽灵文档: ${ref}`);
    assert.ok(fs.statSync(p).size > 0, `空文档: ${ref}`);
  }
  assert.deepEqual(findGhostDocs(root), []);
});

test('反伪造：三个关键规则文件必须存在且被工作流文档引用', () => {
  const refs = extractTopLevelMdRefs(fs.readFileSync(path.join(root, WORKFLOW), 'utf8'));
  for (const f of REQUIRED) {
    assert.ok(fs.existsSync(path.join(root, f)), `缺失关键文件: ${f}`);
    assert.ok(fs.statSync(path.join(root, f)).size > 0, `关键文件为空: ${f}`);
    assert.ok(refs.includes(f), `${WORKFLOW} 未引用 ${f}`);
  }
});

test('验证能红：临时目录缺失/为空被引用文档时校验必定失败', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ghost-docs-'));
  try {
    fs.writeFileSync(path.join(tmp, WORKFLOW), '见 `GHOST_A.md` 与 `EMPTY_B.md` 与 `OK_C.md`\n');
    fs.writeFileSync(path.join(tmp, 'EMPTY_B.md'), '');
    fs.writeFileSync(path.join(tmp, 'OK_C.md'), 'x');
    const problems = findGhostDocs(tmp);
    assert.equal(problems.length, 2);
    assert.ok(problems.some((s) => s.includes('GHOST_A.md')));
    assert.ok(problems.some((s) => s.includes('EMPTY_B.md')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ───────── 发布门禁 A2/A3/E1：打包白名单 + 核心文件冻结 + 行数上限 ─────────
const PACK = 'tools/pack_release.mjs';
const FACADE_SHA256 = JSON.parse(fs.readFileSync(path.join(root, 'gates', 'frozen.json'), 'utf8')).files['core/world_facade.mjs'].sha256; // 唯一真源 gates/frozen.json，只能经 FROZEN_UPDATE=1 更新
const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const lineCount = (f) => fs.readFileSync(f, 'utf8').split('\n').length - (fs.readFileSync(f, 'utf8').endsWith('\n') ? 1 : 0);

/** 从 pack_release.mjs 源码取 FILES 白名单（该文件有副作用，不 import，只读源码） */
export function extractPackFiles(src) {
  const m = src.match(/const FILES = \[([\s\S]*?)\];/);
  return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : [];
}
/** 返回被引用但不在白名单里的顶层 .md */
export function findUnpackedDocs(refs, files) { return refs.filter((r) => !files.includes(r)); }

test('A2 发布包白名单：WORKFLOW 引用的每个顶层 .md 都在 pack_release FILES 里（防“本地有、发布包没有”）', () => {
  const refs = extractTopLevelMdRefs(fs.readFileSync(path.join(root, WORKFLOW), 'utf8'));
  const files = extractPackFiles(fs.readFileSync(path.join(root, PACK), 'utf8'));
  assert.ok(files.length > 5, '未解析到 pack_release FILES 白名单');
  assert.ok(files.includes(WORKFLOW), '白名单必须包含 WORKFLOW 本身');
  assert.deepEqual(findUnpackedDocs(refs, files), []);
});

test('A3 核心冻结：core/world_facade.mjs 哈希未变；storage_runtime ≤ 220 行；proxy < 1730 行', () => {
  assert.equal(sha256(path.join(root, 'core/world_facade.mjs')), FACADE_SHA256, 'core/world_facade.mjs 被改动');
  assert.ok(lineCount(path.join(root, 'core/storage_runtime.mjs')) <= 220, 'core/storage_runtime.mjs 超 220 行');
  assert.ok(lineCount(path.join(root, 'cage-app/proxy.mjs')) < 1730, 'cage-app/proxy.mjs 达到 1730 行');
});

test('E1 验证能红：白名单漏掉被引用文档 / 篡改文件哈希 / 行数超限，门禁必定报错', () => {
  assert.deepEqual(findUnpackedDocs(['A.md', 'B.md'], ['A.md']), ['B.md']);
  assert.deepEqual(extractPackFiles("const FILES = ['x.md', 'y.md'];"), ['x.md', 'y.md']);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ghost-gate-'));
  try {
    const f = path.join(tmp, 'facade.mjs'); fs.writeFileSync(f, 'export const a = 1;\n');
    const h = sha256(f); fs.writeFileSync(f, 'export const a = 2;\n');
    assert.notEqual(sha256(f), h, '内容被改后哈希必须不同');
    fs.writeFileSync(f, 'x\n'.repeat(300));
    assert.ok(lineCount(f) > 220, '300 行文件必须被判超限');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
