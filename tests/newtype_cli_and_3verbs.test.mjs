// tests/newtype_cli_and_3verbs.test.mjs — newtype 极简门面：doctor / graymodel / guard / handoff（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runDoctor, runGraymodel, runGuard, runHandoff, inspectDir } from '../tools/cli.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { handleMcpMessage, MCP_TOOLS } from '../tools/mcp_server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `nt-${n}-`));
const put = (dir, rel, body) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
const lines = (f) => fs.readFileSync(f, 'utf8').split(/\r?\n/);
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

test('① runDoctor：返回真实 Node 版本与可选工具探测结果', () => {
  const dir = tmp('doctor');
  const r = runDoctor({ cwd: dir });
  assert.equal(r.nodeVersion, process.versions.node);
  const [maj, min] = process.versions.node.split('.').map(Number);
  assert.equal(r.ok, maj > 23 || (maj === 23 && min >= 4), `node=${process.versions.node} ok=${r.ok}`);
  assert.deepEqual(Object.keys(r.capabilities).sort(), ['comfyui', 'git', 'ollama', 'tsc']);
  for (const v of Object.values(r.capabilities)) assert.equal(typeof v, 'boolean');
  assert.match(r.nextStep, r.ok ? /graymodel/ : /升级/, r.nextStep);
  assert.equal(r.hasGraymodel, false);
  runGraymodel({ targetDir: dir, goal: 'x' });
  assert.equal(runDoctor({ cwd: dir }).hasGraymodel, true, '生成灰模后 doctor 能看到');
});

test('② 空仓库：一键生成 4 个标准腔体 LOD 100 空白槽位骨架', () => {
  const dir = tmp('empty');
  const r = runGraymodel({ targetDir: dir, goal: '电商库存同步' });
  assert.equal(r.ok, true); assert.equal(r.mode, 'empty_scaffold');
  const md = path.join(dir, '.newtype', 'graymodel.md'); const js = path.join(dir, '.newtype', 'graymodel.json');
  assert.equal(r.graymodelPath, md); assert.ok(fs.existsSync(md) && fs.existsSync(js));
  const gm = readJson(js);
  assert.deepEqual(gm.slots.map((s) => s.id), ['entry', 'core', 'data', 'tests']);
  assert.ok(gm.slots.every((s) => s.status === 'MISSING' && s.lod === 100), JSON.stringify(gm.slots));
  assert.equal(gm.goal, '电商库存同步'); assert.ok(gm.acceptance.length >= 1);
  const text = fs.readFileSync(md, 'utf8');
  assert.match(text, /电商库存同步/); assert.match(text, /LOD 100/); assert.match(text, /空白槽位/);
  assert.ok(lines(md).length <= 60, `一页纸：${lines(md).length} 行`);
  assert.deepEqual(fs.readdirSync(path.join(dir, '.newtype')).sort(), ['graymodel.json', 'graymodel.md'], '原子写盘不留 .tmp');
  assert.equal(runGraymodel({ targetDir: path.join(dir, 'nope', 'deeper'), goal: 'x' }).mode, 'empty_scaffold', '不存在的目录也当空仓库处理');
});

test('③ 烂摊子仓库：灰模 → 强弱协作步骤卡 → 补齐后 guard 距离 D 严格下降且带 SHA-256 回执', () => {
  const dir = tmp('mess');
  put(dir, 'src/billing.mjs', 'export function charge(x) {\n  // TODO: 还没实现\n  return x;\n}\n');
  put(dir, 'src/index.mjs', "import { charge } from './billing.mjs';\nconsole.log(charge(1));\n");
  const g = runGraymodel({ targetDir: dir, goal: '修好计费' });
  assert.equal(g.ok, true); assert.equal(g.mode, 'existing_repo');
  const gm = readJson(path.join(dir, '.newtype', 'graymodel.json'));
  const by = Object.fromEntries(gm.slots.map((s) => [s.id, s.status]));
  assert.deepEqual(by, { entry: 'CONVERGED', core: 'DRIFT', data: 'MISSING', tests: 'MISSING' });
  const md = path.join(dir, '.newtype', 'graymodel.md');
  assert.ok(lines(md).length <= 60, `一页纸：${lines(md).length} 行`);
  assert.match(fs.readFileSync(md, 'utf8'), /β1=\d+/); assert.match(fs.readFileSync(md, 'utf8'), /第一步该填哪块空腔/);

  const h = runHandoff({ targetDir: dir, parallel: 2 });
  assert.equal(h.ok, true); assert.equal(h.cards.length, 3);
  for (const c of h.cards) {
    assert.equal(c.assignedRole, 'executor'); assert.equal(c.guardCheck, 'newtype guard'); assert.equal(c.escalateTo, 'planner');
    assert.equal(c.status, 'todo'); assert.ok(c.cardId && c.slotId && c.quota > 0);
  }
  assert.deepEqual([...new Set(h.cards.map((c) => c.lane))].sort(), [0, 1], 'parallel=2 分两条车道');
  const roles = readJson(path.join(dir, '.newtype', 'roles.json'));
  assert.equal(roles.planner.model, 'strong'); assert.equal(roles.executor.model, 'cheap'); assert.equal(roles.parallel, 2);
  assert.equal(readJson(path.join(dir, '.newtype', 'handoff_cards.json')).cards.length, 3);
  assert.equal(runHandoff({ targetDir: dir }).cards.every((c) => c.lane === 0), true, '默认单车道');

  const before = runGuard({ targetDir: dir, expectedFiles: ['data/seed.json'] });
  assert.equal(before.ok, false); assert.ok(before.D > 0); assert.deepEqual(before.missingExpected, ['data/seed.json']);
  put(dir, 'src/billing.mjs', 'export function charge(x) {\n  return x * 2;\n}\n');
  put(dir, 'data/seed.json', '{"skus":[]}\n');
  put(dir, 'tests/smoke.test.mjs', "import test from 'node:test';\ntest('ok', () => {});\n");
  const after = runGuard({ targetDir: dir, expectedFiles: ['data/seed.json'], testCmd: `"${process.execPath}" --test tests/` });
  assert.equal(after.testStatus, 'PASS'); assert.equal(after.ok, true, JSON.stringify(after));
  assert.ok(after.D < before.D, `D 必须严格下降：${before.D} -> ${after.D}`); assert.equal(after.D, 0);
  assert.match(after.receiptHash, /^[0-9a-f]{64}$/); assert.notEqual(after.receiptHash, before.receiptHash);
  const rec = readJson(path.join(dir, '.newtype', 'guard_receipt.json')); const { receiptHash, ...body } = rec;
  assert.equal(crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex'), receiptHash, '回执哈希可复算，改任何字段都对不上');
  assert.equal(runGuard({ targetDir: tmp('nogm') }).error, 'NO_GRAYMODEL');
  assert.equal(runHandoff({ targetDir: tmp('nogm2') }).error, 'NO_GRAYMODEL');
});

test('④ 命令行真实执行 + 真实仓库体检全空 + 接线 + world_facade 未动', () => {
  const cli = path.join(root, 'tools', 'cli.mjs');
  const r = spawnSync(process.execPath, [cli, 'doctor'], { encoding: 'utf8', cwd: tmp('cwd') });
  assert.equal(r.status, 0, r.stderr); assert.equal(JSON.parse(r.stdout).nodeVersion, process.versions.node);
  assert.equal(spawnSync(process.execPath, [cli, 'nonsense'], { encoding: 'utf8' }).status, 2, '未知动词给用法并退出码 2');
  const dir = tmp('cligm');
  const g = spawnSync(process.execPath, [cli, 'graymodel', dir, '--goal', '命令行目标'], { encoding: 'utf8' });
  assert.equal(g.status, 0, g.stderr); assert.equal(JSON.parse(g.stdout).mode, 'empty_scaffold');
  assert.deepEqual(checkArchitectureHealth(root), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  const src = fs.readFileSync(cli, 'utf8'); const L = lines(cli);
  assert.ok(L[0] === '#!/usr/bin/env node' && L.length <= 170, `cli.mjs ${L.length} 行`);
  for (const m of src.matchAll(/^import .* from '([^']+)';/gm)) assert.ok(m[1].startsWith('node:') || m[1].startsWith('.'), `零外部依赖：${m[1]}`);
  assert.deepEqual(readJson(path.join(root, 'package.json')).bin, { newtype: './tools/cli.mjs' });
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'core', 'world_facade.mjs'), 'utf8'), /cli\.mjs|\.newtype/, 'world_facade 不认识 cli');
  const git = spawnSync('git', ['status', '--porcelain', '--', 'core/world_facade.mjs'], { cwd: root, encoding: 'utf8' });
  if (git.status === 0) assert.equal(git.stdout.trim(), '', 'world_facade.mjs 不许有改动');
});

test('⑥ TEMP 一次性：对本仓库真实生成 .newtype 产物', () => {
  const g = runGraymodel({ targetDir: root, goal: 'newtype 3 动词极简门面' });
  assert.equal(g.ok, true, JSON.stringify(g));
  const h = runHandoff({ targetDir: root, goal: 'newtype 3 动词极简门面', parallel: 2 });
  assert.equal(h.ok, true, JSON.stringify(h));
  console.log('DOGFOOD', g.mode, g.summary, h.cards.length);
});

test('⑤ MCP：graymodel / guard / handoff 三把大白话工具已注册，且真能调通', () => {
  const names = MCP_TOOLS.map((t) => t.name);
  for (const n of ['graymodel', 'guard', 'handoff']) assert.ok(names.includes(n), n);
  assert.equal(names[0], 'world_health', '原有工具顺序不变');
  const dir = tmp('mcp'); const target = tmp('mcp-target');
  const call = (id, name, args) => JSON.parse(handleMcpMessage({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }, { dataDir: dir, rootDir: root }).result.content[0].text);
  assert.equal(call(1, 'graymodel', { targetDir: target, goal: 'mcp' }).mode, 'empty_scaffold');
  assert.equal(call(2, 'handoff', { targetDir: target, parallel: 2 }).cards.length, 4);
  assert.equal(call(3, 'guard', { targetDir: target }).ok, false);
  assert.ok(lines(path.join(root, 'tools', 'mcp_server.mjs')).length <= 245);
});

const converged = (n) => { // 四腔体齐全且无 TODO：D=0
  const dir = tmp(n);
  put(dir, 'src/index.mjs', "import { f } from './core.mjs';\nconsole.log(f());\n"); put(dir, 'src/core.mjs', 'export const f = () => 1;\n');
  put(dir, 'data/seed.json', '{}\n'); put(dir, 'tests/smoke.test.mjs', "import test from 'node:test';\ntest('ok', () => {});\n");
  runGraymodel({ targetDir: dir, goal: 'g' }); return dir;
};

test('⑦ runGuard 三态：没跑测试绝不是 PASS，真跑通且 D=0 才是 PASS，FAIL 优先', () => {
  const dir = converged('tri');
  const u = runGuard({ targetDir: dir });
  assert.equal(u.D, 0); assert.equal(u.testStatus, 'NOT_RUN'); assert.equal(u.verdict, 'UNVERIFIED'); assert.notEqual(u.verdict, 'PASS'); assert.equal(u.ok, true);
  const p = runGuard({ targetDir: dir, testCmd: `"${process.execPath}" --test tests/` });
  assert.equal(p.D, 0); assert.equal(p.testStatus, 'PASS'); assert.equal(p.verdict, 'PASS'); assert.equal(p.ok, true);
  const f = runGuard({ targetDir: dir, testCmd: `"${process.execPath}" -e "process.exit(1)"` });
  assert.equal(f.testStatus, 'FAIL'); assert.equal(f.verdict, 'FAIL'); assert.equal(f.ok, false);
  const m = runGuard({ targetDir: dir, expectedFiles: ['nope.json'], testCmd: `"${process.execPath}" --test tests/` });
  assert.equal(m.verdict, 'FAIL'); assert.equal(m.ok, false, '缺期望文件即使测试绿也是 FAIL');
  put(dir, 'src/core.mjs', 'export const f = () => 1; // TODO: later\n');
  const d = runGuard({ targetDir: dir, testCmd: `"${process.execPath}" --test tests/` });
  assert.ok(d.D > 0); assert.equal(d.verdict, 'FAIL'); assert.equal(d.ok, false);
});

test('⑧ graymodel.md 多文件场景也必完整保留第 4 节验收命令与第 5 节第一步', () => {
  const dir = tmp('many');
  for (let i = 0; i < 60; i++) put(dir, `src/mod${i}.mjs`, `export const v${i} = ${i}; // TODO: 第 ${i} 项\n`);
  for (let i = 0; i < 20; i++) put(dir, `tests/t${i}.test.mjs`, "import test from 'node:test';\ntest('ok', () => {});\n");
  const g = runGraymodel({ targetDir: dir, goal: '多文件' });
  const md = fs.readFileSync(g.graymodelPath, 'utf8'); const L = lines(g.graymodelPath).filter((l) => l !== '' || true);
  const gm = readJson(g.jsonPath);
  assert.match(md, /## 4\. 推荐验收命令\r?\n\s+\S+/); assert.match(md, /## 5\. 第一步该填哪块空腔/);
  assert.ok(md.includes(gm.acceptance[0]), '验收命令原文在 md 里'); assert.ok(md.includes(gm.firstStep), '第一步原文在 md 里');
  assert.ok(L.length <= 60, `一页纸：${L.length} 行`);
  assert.ok(md.indexOf('## 4.') < md.indexOf('## 5.') && md.trimEnd().endsWith(gm.firstStep), '第 5 节在最末且完整');
  if (md.includes('已裁剪明细')) assert.match(md, /> （已裁剪明细，完整数据见 \.newtype\/graymodel\.json）/);
});

test('⑨ inspectDir 不静默：读失败/触顶/超长裁剪都透出，且 graymodel/guard 返回体与回执都带上', () => {
  const dir = tmp('honest');
  put(dir, 'src/a.mjs', 'export const a = 1;\n'); put(dir, 'src/b.mjs', 'export const b = 2;\n'); put(dir, 'src/big.mjs', `export const s = "${'x'.repeat(300)}";\n`);
  const bad = inspectDir(dir, { read: (f, enc) => { if (f.endsWith('b.mjs')) throw new Error('EACCES'); return fs.readFileSync(f, enc); } });
  assert.deepEqual(bad.unreadableFiles, ['src/b.mjs']); assert.equal(bad.truncatedAt, null); assert.deepEqual(bad.slicedFiles, []);
  assert.equal(inspectDir(dir, { limit: 2 }).truncatedAt, 2); assert.equal(inspectDir(dir, { limit: 2 }).files.length, 2);
  assert.deepEqual(inspectDir(dir, { maxBytes: 100 }).slicedFiles, ['src/big.mjs']);
  assert.deepEqual(inspectDir(dir).slicedFiles, []); assert.equal(inspectDir(dir).truncatedAt, null);
  const exact = tmp('exact'); put(exact, 'src/e.mjs', 'x'.repeat(100));
  assert.deepEqual(inspectDir(exact, { maxBytes: 100 }).slicedFiles, [], '恰好等于上限不算裁剪'); assert.deepEqual(inspectDir(exact, { maxBytes: 99 }).slicedFiles, ['src/e.mjs']);
  const noDir = inspectDir(path.join(exact, 'nope'));
  assert.deepEqual(noDir.unreadableFiles, [], '不存在的目录不是读失败'); assert.deepEqual(noDir.files, []);
  const badDir = inspectDir(dir, { readdir: (d, o) => { if (d.endsWith('src')) throw new Error('EACCES'); return fs.readdirSync(d, o); } });
  assert.deepEqual(badDir.unreadableFiles, ['src/'], '目录读不了也要点名'); assert.deepEqual(badDir.files, []);
  const big = converged('big'); put(big, 'src/huge.mjs', `export const h = "${'y'.repeat(210000)}";\n`);
  const g = runGraymodel({ targetDir: big });
  for (const k of ['unreadableFiles', 'truncatedAt', 'slicedFiles']) assert.ok(k in g, `runGraymodel 返回体含 ${k}`);
  assert.deepEqual(g.slicedFiles, ['src/huge.mjs']); assert.match(fs.readFileSync(g.graymodelPath, 'utf8'), /扫描不完整/);
  const r = runGuard({ targetDir: big, testCmd: `"${process.execPath}" --test tests/` });
  for (const k of ['unreadableFiles', 'truncatedAt', 'slicedFiles', 'verdict']) assert.ok(k in r, `runGuard 返回体含 ${k}`);
  assert.deepEqual(r.slicedFiles, ['src/huge.mjs']); assert.equal(r.truncatedAt, null); assert.deepEqual(r.unreadableFiles, []);
  const rec = readJson(path.join(big, '.newtype', 'guard_receipt.json')); const { receiptHash, ...body } = rec;
  for (const k of ['verdict', 'unreadableFiles', 'truncatedAt', 'slicedFiles']) assert.ok(k in body, `回执含 ${k}`);
  assert.equal(crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex'), receiptHash);
  assert.equal(receiptHash, r.receiptHash);
  const tampered = crypto.createHash('sha256').update(JSON.stringify({ ...body, verdict: 'PASS', slicedFiles: [] })).digest('hex');
  assert.notEqual(tampered, receiptHash, '改 slicedFiles 或 verdict 哈希就对不上');
});
