// tests/newtype_cli_and_3verbs.test.mjs — newtype 极简门面：doctor / graymodel / guard / handoff（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runDoctor, runGraymodel, runGuard, runHandoff } from '../tools/cli.mjs';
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
