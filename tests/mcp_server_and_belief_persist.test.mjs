// tests/mcp_server_and_belief_persist.test.mjs — 收口①标准 MCP Server + 收口②双时态信念库持久化（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createBeliefStore, assertBelief, retractPremise, quarantineAndDigest, saveBeliefStore, loadBeliefStore } from '../core/belief_digest.mjs';
import { createWorldFacade, checkArchitectureHealth } from '../core/world_facade.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { handleMcpMessage, MCP_TOOLS } from '../tools/mcp_server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `mcp-${n}-`));
const lines = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').split('\n').length;
const B = (id, claim, scope, extra = {}) => ({ id, claim, scope, validFrom: 1, verbatimRef: `quote#${id}`, now: 10, ...extra });
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const rpc = (id, method, params, dir) => handleMcpMessage({ jsonrpc: '2.0', id, method, params }, { dataDir: dir, rootDir: root });
const call = (id, name, args, dir) => rpc(id, 'tools/call', { name, arguments: args }, dir);
const payload = (r) => JSON.parse(r.result.content[0].text);

function richStore() {
  const s = createBeliefStore();
  assertBelief(s, B('old', '端口是 18900', 'port'));
  assertBelief(s, B('new', '端口是 18901', 'port', { validFrom: 20, now: 30 })); // old 进历史 validTo=30
  assertBelief(s, B('A', 'a', 'a')); assertBelief(s, B('B', 'b', 'b', { derivedFrom: ['A'] }));
  quarantineAndDigest(s, B('bad', '网上说', 'web'), () => ({ passed: false, reason: '反例' }), 5); // 进 rejected
  return s;
}

test('① saveBeliefStore / loadBeliefStore：active + history + rejected 原子落盘重读 100% 一致；缺文件空库；坏 JSON 抛错；无残留临时文件', () => {
  const dir = tmp('persist'); const file = path.join(dir, 'sub', 'beliefs.json');
  assert.deepEqual(loadBeliefStore(file), createBeliefStore(), '缺文件返回空库');
  assert.equal(fs.existsSync(path.dirname(file)), false, '读不创建目录');
  const s = richStore();
  assert.ok(s.rejected.length === 1 && Object.keys(s.beliefs).length === 4 && s.beliefs.old.validTo === 30);
  const r = saveBeliefStore(file, s);
  assert.equal(r.ok, true);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['beliefs.json'], 'rename 后不留 .tmp');
  const back = loadBeliefStore(file);
  assert.deepEqual(back, s, '结构与字段 100% 一致');
  assert.equal(back.active.port, back.beliefs.new, '重读后 active 与 beliefs 指向同一对象');
  assert.equal(retractPremise(back, 'A', 99).ok, true, '重读后的库仍能 ATMS 级联');
  assert.equal(back.beliefs.B.validTo, 99); assert.equal(back.active.b, undefined);
  saveBeliefStore(file, back); // 覆盖写
  assert.equal(loadBeliefStore(file).beliefs.B.validTo, 99);
  fs.writeFileSync(file, '{ not json');
  assert.throws(() => loadBeliefStore(file), /BELIEF_STORE_CORRUPT/);
  fs.writeFileSync(file, '[]');
  assert.throws(() => loadBeliefStore(file), /BELIEF_STORE_BAD_SHAPE/);
  assert.throws(() => saveBeliefStore(file, { nope: 1 }), /BELIEF_STORE_BAD_SHAPE/);
  assert.equal(fs.readFileSync(file, 'utf8'), '[]', '形状不对的保存不许覆盖旧文件');
  const f = createWorldFacade(tmp('facade'));
  assert.equal(f.beliefs.saveBeliefStore, saveBeliefStore); assert.equal(f.beliefs.loadBeliefStore, loadBeliefStore);
  assert.ok(lines('core/belief_digest.mjs') <= 175 && lines('tools/mcp_server.mjs') <= 245, `${lines('core/belief_digest.mjs')}/${lines('tools/mcp_server.mjs')}`);
});

test('② handleMcpMessage：initialize / tools/list(5 把) / tools/call 4 把 / 未知工具 -32601 / 通知不回包', () => {
  const dir = tmp('rpc');
  const init = rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } }, dir);
  assert.equal(init.jsonrpc, '2.0'); assert.equal(init.id, 1);
  assert.equal(init.result.protocolVersion, '2024-11-05'); assert.deepEqual(init.result.capabilities, { tools: {} });
  assert.ok(init.result.serverInfo.name && init.result.serverInfo.version);
  assert.equal(handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, { dataDir: dir }), null);
  const list = rpc(2, 'tools/list', {}, dir);
  assert.deepEqual(list.result.tools.map((x) => x.name).slice(0, 6), ['world_health', 'world_zoom', 'route_compute_op', 'compose_modes', 'belief_digest_status', 'compile_state_view']);
  assert.ok(list.result.tools.length >= 6); assert.ok(MCP_TOOLS.length >= 6); // 以后再加 MCP 工具不返工
  for (const x of list.result.tools) { assert.ok(x.description); assert.equal(x.inputSchema.type, 'object'); }

  const health = call(3, 'world_health', {}, dir);
  assert.equal(health.id, 3); assert.equal(health.error, undefined);
  assert.deepEqual(payload(health), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  const zoom = payload(call(4, 'world_zoom', { level: 4, focus: 'world_facade' }, dir));
  assert.equal(zoom.level, 4); assert.ok(zoom.nodes.some((n) => n.path === 'core/world_facade.mjs'));
  const route = payload(call(5, 'route_compute_op', { frame: { hasError: true, hasCode: true }, payload: { error: 'boom', code: 'x' } }, dir));
  assert.deepEqual(route.ops, ['locate_cause', 'emit_patch']); assert.equal(route.firstOp, 'locate_cause');
  assert.ok(route.prompt.startsWith('[locate_cause]'));
  const modes = payload(call(6, 'compose_modes', { ids: 'builder' }, dir));
  assert.deepEqual(modes.autoAdded, ['qa', 'cicd']); assert.equal(modes.writable, true);
  const bad = call(7, 'compose_modes', { ids: 'nope' }, dir);
  assert.equal(bad.result.isError, true, '未知 Mode 要标 isError 不能假装成功');
  const bs = payload(call(8, 'belief_digest_status', {}, dir));
  assert.deepEqual([bs.ok, bs.persisted, bs.active], [true, false, []]);
  assert.equal(fs.existsSync(path.join(dir, 'beliefs.json')), false, '只读：不创建 beliefs.json');

  const unk = call(9, 'no_such_tool', {}, dir);
  assert.equal(unk.error.code, -32601); assert.equal(unk.result, undefined); assert.equal(unk.id, 9);
  assert.equal(rpc(10, 'resources/list', {}, dir).error.code, -32601);
  assert.equal(handleMcpMessage({ id: 11, method: 'x' }, { dataDir: dir }).error.code, -32600);
});

test('②b CLI stdio 行协议：真起子进程，一行一个 JSON-RPC，坏行回 -32700，通知不回包', async () => {
  const dir = tmp('stdio');
  const child = spawn(process.execPath, [path.join(root, 'tools/mcp_server.mjs'), dir], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
  const got = [];
  const done = new Promise((resolve) => {
    let buf = '';
    child.stdout.on('data', (d) => { buf += d; const parts = buf.split('\n'); buf = parts.pop(); for (const p of parts) got.push(JSON.parse(p)); if (got.length >= 3) resolve(); });
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  child.stdin.write('this is not json\n');
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
  const timer = setTimeout(() => child.kill(), 8000);
  await done; clearTimeout(timer); child.kill();
  assert.equal(got[0].id, 1); assert.equal(got[0].result.protocolVersion, '2024-11-05');
  assert.equal(got[1].error.code, -32700);
  assert.equal(got[2].id, 2); assert.ok(got[2].result.tools.length >= 6);
});

test('③ GET /api/world/beliefs 读盘上 beliefs.json 的 active；没有文件返回空契约且不往磁盘写；MCP 同口径', async (t) => {
  const dir = tmp('api');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const before = fs.readdirSync(dir).sort().join(',');
  const empty = await getJson(port, '/api/world/beliefs');
  assert.equal(empty.status, 200); assert.equal(empty.json.persisted, false); assert.deepEqual(empty.json.active, []);
  assert.deepEqual(empty.json.contract.required, ['id', 'claim', 'scope', 'validFrom', 'verbatimRef']);
  assert.equal(fs.readdirSync(dir).sort().join(','), before, '无文件时不许往磁盘写');
  saveBeliefStore(path.join(dir, 'beliefs.json'), richStore());
  const r = await getJson(port, '/api/world/beliefs');
  assert.equal(r.status, 200); assert.equal(r.json.persisted, true);
  assert.deepEqual(r.json.active.map((b) => b.id).sort(), ['A', 'B', 'new']);
  assert.equal(r.json.history.length, 4); assert.equal(r.json.rejected, 1);
  assert.equal(r.json.active.find((b) => b.id === 'new').claim, '端口是 18901');
  const viaMcp = payload(call(1, 'belief_digest_status', {}, dir));
  assert.equal(viaMcp.persisted, true); assert.deepEqual(viaMcp.active.map((b) => b.id).sort(), ['A', 'B', 'new']);
  fs.writeFileSync(path.join(dir, 'beliefs.json'), '{ broken');
  assert.equal((await getJson(port, '/api/world/beliefs')).status, 500, '盘上坏文件必须报错，不能当空库糊弄');
});

test('④ 真通电体检：D:/newtype 保持 ok:true，reverseDeps / orphans / fakeWired 全空', () => {
  assert.deepEqual(checkArchitectureHealth('D:/newtype'), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  assert.deepEqual(checkArchitectureHealth(root), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
