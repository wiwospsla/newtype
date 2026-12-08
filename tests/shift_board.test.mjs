// tests/shift_board.test.mjs — 多节点并行班次核（全部夹具跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createShiftBoard, claimReadyNode, completeNodeWithMicroRetro, runMilestoneRetro, saveShiftBoard, loadShiftBoard } from '../core/shift_board.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { createWorldAdminApi } from '../cage-app/admin_api.mjs';
import { handleMcpMessage } from '../tools/mcp_server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const nlines = (rel) => src(rel).split('\n').length;
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `shift-${n}-`));
const withServer = async (dir, fn) => {
  const api = createWorldAdminApi({ dataDir: dir, rootDir: root });
  const srv = http.createServer((req, res) => { api.handle(req, res, new URL(req.url, 'http://127.0.0.1')).then((h) => { if (!h) { res.writeHead(404); res.end('{}'); } }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { return await fn(srv.address().port); } finally { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); }
};
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p, agent: false }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const mcp = (name, dir) => JSON.parse(handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }, { dataDir: dir, rootDir: root }).result.content[0].text);
const mk = () => createShiftBoard('demo', [
  null, { title: 'no-id' },
  { id: 'a', targetOutputs: ['core/x.mjs'] }, { id: 'a', targetOutputs: ['dup.mjs'] }, { id: 'b', dependsOn: ['a'], targetOutputs: ['core/y.mjs'] },
  { id: 'c', targetOutputs: ['core/x.mjs'] }, { id: 'd', targetOutputs: ['core/z.mjs'] },
]);
const GOOD = { ok: true };

test('① 行数达标、只 import node:fs/node:path；world_facade 未被改动；三个入口静态 import 且 MCP 守上限', () => {
  assert.ok(nlines('core/shift_board.mjs') <= 170, `${nlines('core/shift_board.mjs')} 行`);
  const imports = [...src('core/shift_board.mjs').matchAll(/^import .* from '([^']+)';?$/gm)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), ['node:fs', 'node:path']);
  assert.ok(!/\bimport\s*\(|\brequire\s*\(/.test(src('core/shift_board.mjs')));
  assert.ok(nlines('core/world_facade.mjs') <= 220 && !/shift_board/.test(src('core/world_facade.mjs')), 'world_facade 不许塞新核');
  for (const rel of ['cage-app/admin_api.mjs', 'tools/mcp_server.mjs']) assert.match(src(rel), /^import \{[^}]*\} from '\.\.\/core\/shift_board\.mjs';$/m, `${rel} 缺静态 import`);
  assert.ok(nlines('tools/mcp_server.mjs') <= 265, `${nlines('tools/mcp_server.mjs')} 行`);
  assert.match(src('tools/caged_coder.mjs'), /foldBigReads\(messages\)/);
});

test('② 依赖解锁 + 文件冲突防撞车 + 微复盘拒收/通过', () => {
  const b = mk();
  const A = claimReadyNode(b, { agentId: 'A', now: 1000 });
  assert.equal(A.node.id, 'a');
  const B = claimReadyNode(b, { agentId: 'B', now: 1000 });
  assert.equal(B.node.id, 'd', 'b 依赖未完成、c 与 a 抢同一文件，只剩 d 可领');
  assert.deepEqual(claimReadyNode(b, { agentId: 'C', now: 1000 }), { ok: false, reason: 'NO_READY_NODE' });
  const noRef = completeNodeWithMicroRetro(b, 'a', { agentId: 'A', summary: 's', probeResult: GOOD });
  assert.deepEqual([noRef.ok, noRef.error, b.nodes[0].status], [false, 'MICRO_RETRO_REJECTED', 'open'], '缺物证拒收并放回 open');
  claimReadyNode(b, { agentId: 'A', now: 1000 });
  const badProbe = completeNodeWithMicroRetro(b, 'a', { agentId: 'A', rawRefs: ['msg#3'], probeResult: { ok: false } });
  assert.deepEqual([badProbe.ok, badProbe.error, b.nodes[0].status], [false, 'MICRO_RETRO_REJECTED', 'open'], '抽检失败拒收');
  claimReadyNode(b, { agentId: 'A', now: 1000 });
  assert.equal(completeNodeWithMicroRetro(b, 'a', { agentId: 'Z', rawRefs: ['msg#3'], probeResult: GOOD }).error, 'NOT_LEASE_HOLDER');
  const done = completeNodeWithMicroRetro(b, 'a', { agentId: 'A', summary: '长'.repeat(500), rawRefs: ['msg#3'], probeResult: GOOD });
  assert.deepEqual([done.ok, done.needMilestoneRetro, b.nodes[0].status, b.nodes[0].lease, b.nodes[0].foldedSummary.length <= 240, b.nodes[0].rawRefs], [true, false, 'done', null, true, ['msg#3']]);
  const up = claimReadyNode(b, { agentId: 'C', now: 1000 });
  assert.equal(up.node.id, 'b', 'a 完成后 b 解锁');
  assert.deepEqual(up.upstreamSummaries.map((u) => [u.id, u.summary.length <= 240, u.rawRefs]), [['a', true, ['msg#3']]], '只喂上游折叠摘要');
});

test('② 租约过期自动接班 + 每 K 节点阶段复盘 + 冲突自动插修复节点 + 磁盘往返', () => {
  const b = createShiftBoard('g', [{ id: 'n1', targetOutputs: ['p1'] }], { retroInterval: 3 });
  claimReadyNode(b, { agentId: 'A', ttlMs: 100, now: 1000 });
  assert.equal(claimReadyNode(b, { agentId: 'B', now: 1099 }).reason, 'NO_READY_NODE', '未到期不能抢');
  assert.equal(claimReadyNode(b, { agentId: 'B', now: 1100 }).node.lease.agentId, 'B', 'expiresAt<=now 即接班');
  assert.equal(completeNodeWithMicroRetro(b, 'n1', { agentId: 'A', rawRefs: ['r'], probeResult: GOOD }).error, 'NOT_LEASE_HOLDER', '旧租约人不能再交活');
  const r = createShiftBoard('g', [{ id: 'x', targetOutputs: ['x'] }, { id: 'y', targetOutputs: ['y'] }, { id: 'z', targetOutputs: ['z'] }], { retroInterval: 3 });
  const flags = ['x', 'y', 'z'].map((id) => { claimReadyNode(r, { agentId: 'A' }); return completeNodeWithMicroRetro(r, id, { agentId: 'A', rawRefs: [id], probeResult: GOOD }).needMilestoneRetro; });
  assert.deepEqual(flags, [false, false, true], '第 K 个完成才触发');
  const ok = runMilestoneRetro(r);
  assert.deepEqual([ok.action, r.doneSinceLastRetro, r.nodes.length], ['CONTINUE', 0, 3]);
  const bad = runMilestoneRetro(r, { sheafConflicts: [{ scope: 'a' }] });
  assert.deepEqual([bad.action, bad.insertedNodeId, r.nodes.at(-1).id, r.nodes.at(-1).status], ['REPAIR_NODE_INSERTED', 'repair:retro_2', 'repair:retro_2', 'open']);
  assert.equal(runMilestoneRetro(r, { healthOk: false }).action, 'REPAIR_NODE_INSERTED');
  const dir = tmp('rt'); const file = path.join(dir, 'sub', 'shift_board.json');
  saveShiftBoard(file, r);
  assert.deepEqual(loadShiftBoard(file), r, '往返无损');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['shift_board.json'], '原子写盘不留临时文件');
  assert.deepEqual(loadShiftBoard(path.join(dir, 'nope.json')).nodes, [], '缺文件返空板');
  fs.writeFileSync(file, '{坏', 'utf8');
  assert.deepEqual(loadShiftBoard(file).nodes, [], '坏文件返空板');
});

test('③ GET /api/world/shifts 与 MCP shift_board_status 真实可调且不写盘；check_real_wiring 全空', async () => {
  const dir = tmp('api');
  const empty = await withServer(dir, (port) => getJson(port, '/api/world/shifts'));
  assert.deepEqual([empty.status, empty.json.ok, empty.json.persisted, empty.json.total], [200, true, false, 0]);
  assert.deepEqual(fs.readdirSync(dir), [], '只读端点一个字节都不写');
  assert.deepEqual([mcp('shift_board_status', dir).ok, mcp('shift_board_status', dir).total], [true, 0]);
  const b = mk(); claimReadyNode(b, { agentId: 'A' }); saveShiftBoard(path.join(dir, 'shift_board.json'), b);
  const live = await withServer(dir, (port) => getJson(port, '/api/world/shifts'));
  assert.deepEqual([live.json.persisted, live.json.total, live.json.leased, live.json.open], [true, 4, 1, 3]);
  const m = mcp('shift_board_status', dir);
  assert.deepEqual([m.persisted, m.total, m.leased, m.leases[0].agentId], [true, 4, 1, 'A']);
  assert.deepEqual(fs.readdirSync(dir), ['shift_board.json']);
  const listed = handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { dataDir: dir, rootDir: root }).result.tools.map((t) => t.name);
  assert.ok(listed.includes('shift_board_status'));
  const h = checkArchitectureHealth(root);
  assert.deepEqual([h.reverseDeps, h.orphans, h.fakeWired], [[], [], []]);
});
