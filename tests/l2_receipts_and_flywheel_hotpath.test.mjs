// 本轮回归：MCP 工具执行 L2 收据 / 认知飞轮聊天热路径 / 架构体检全空。全部在 os.tmpdir() 全新 dataDir 里跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCageApp } from '../cage-app/proxy.mjs';
import { runCageTool } from '../cage-app/mcp_bridge.mjs';
import { verifyReceiptChain } from '../core/storage_runtime.mjs';
import { createFlywheelStore, mountL1Case, compressL1ToL2, saveFlywheelStore } from '../core/cognitive_abstraction_flywheel.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { digestReceiptsIntoObservations } from '../core/idle_worker.mjs';
import { createWorldAtlas, upsertWorldNode, tickAtlas } from '../core/living_world_atlas.mjs';

process.env.CAGE_WARDEN_TOKEN = 'cage-l2fw-test-warden-token';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const freshDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'l2fw-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const readLines = (file) => fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
const readJ = (dir, f, d = []) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return d; } };

function reqJson(port, method, urlPath, body = null) {
  return new Promise((resolve, reject) => {
    const raw = body ? JSON.stringify(body) : null;
    const headers = { 'x-warden-token': process.env.CAGE_WARDEN_TOKEN, ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}) };
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (raw) req.end(raw); else req.end();
  });
}
async function boot(t, dir) {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try { received.push(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { received.push(null); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: '收到' }, finish_reason: 'stop' }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections?.(); });
  const app = createCageApp({ dataDir: dir, upstream: `http://127.0.0.1:${server.address().port}/v1`, port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(() => app.stop());
  return { port, received };
}
const chat = (port, text) => reqJson(port, 'POST', '/v1/chat/completions', { model: 'ds-v4', messages: [{ role: 'user', content: text }] });
const sysText = (body) => [typeof body?.system === 'string' ? body.system : '', ...(body?.messages || []).filter((m) => m?.role === 'system').map((m) => String(m.content))].join('\n');

test('① runCageTool 真实执行 → 网关自动签发 mcp_tool_exec 收据，链 ok；不存在的 dataDir / 空 dataDir 不建文件不报错', (t) => {
  const dir = freshDir(t); const file = path.join(dir, 'execution_receipts.jsonl');
  const r1 = runCageTool(dir, REPO, 'query_experience_tree', { query: '执行收据 哈希链', limit: 2 });
  assert.equal(r1.ok, true);
  const evFile = path.join(dir, 'ev.txt'); fs.writeFileSync(evFile, '泡桥原文片段一字不改');
  const r2 = runCageTool(dir, dir, 'verify_pao_bridge', { claim: '文件里有这句', evidenceFile: evFile, evidenceQuote: '泡桥原文片段一字不改' });
  assert.ok(r2.status, '泡桥工具必须真实返回 status');
  const rows = readLines(file).map((l) => JSON.parse(l));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.kind), ['mcp_tool_exec', 'mcp_tool_exec']);
  assert.match(rows[0].traceId, /^mcp:query_experience_tree:[a-z0-9]+:[a-f0-9]+$/);
  assert.match(rows[1].traceId, /^mcp:verify_pao_bridge:[a-z0-9]+:[a-f0-9]+$/);
  for (const r of rows) { assert.equal(r.upstream, 'local_mcp'); assert.equal(r.model, 'tool_runtime'); assert.equal(r.status, 200); assert.ok(r.bytes > 0); assert.match(r.bodySha12, /^[0-9a-f]{12}$/); }
  assert.deepEqual(verifyReceiptChain(file), { ok: true, count: 2 });
  const ghost = path.join(dir, 'not_created_yet');
  runCageTool(ghost, REPO, 'query_experience_tree', { query: 'x' });
  assert.equal(fs.existsSync(ghost), false, 'dataDir 不存在时不得被收据写入凭空建出来');
  assert.equal(runCageTool('', REPO, 'query_experience_tree', { query: 'x' }).ok, true, '空 dataDir 不阻断返回');
  assert.throws(() => runCageTool(dir, REPO, 'no_such_tool', {}), /未知工具/);
  assert.equal(readLines(file).length, 2, '失败的工具调用不签收据');
});

test('② abstraction_flywheel.json 存在 → 聊天 system 真实注入 [认知飞轮·精炼原语]；不存在 → 不注入也不建文件', async (t) => {
  const dir = freshDir(t);
  const fw = createFlywheelStore();
  assert.equal(mountL1Case(fw, { id: 'c1', domain: 'coding_exec', situation: 'fix_bug', actionPattern: 'run_node_test', params: { mode: 'strict', file: 'a' }, evidenceRef: 'test:a' }).ok, true);
  assert.equal(mountL1Case(fw, { id: 'c2', domain: 'coding_exec', situation: 'add_feature', actionPattern: 'run_node_test', params: { mode: 'strict', file: 'b' }, evidenceRef: 'test:b' }).ok, true);
  assert.ok(compressL1ToL2(fw).l2Count >= 1, '必须先真压出 L2 原语');
  saveFlywheelStore(path.join(dir, 'abstraction_flywheel.json'), fw);
  const { port, received } = await boot(t, dir);
  assert.equal((await chat(port, '请用 run_node_test 验证这次改动')).status, 200);
  const sys = sysText(received.at(-1));
  assert.ok(sys.includes('[认知飞轮·精炼原语'), `上游收到的 system 必须含飞轮块：${sys.slice(0, 300)}`);
  assert.ok(sys.includes('run_node_test') && sys.includes('效率分'), '必须带原语名与效率分');
  assert.ok(JSON.stringify(readJ(dir, 'live_traces.json')).includes('认知飞轮·精炼原语'), 'live_traces.json 必须留下注入证据');
  const dir2 = freshDir(t); const b2 = await boot(t, dir2);
  assert.equal((await chat(b2.port, '请用 run_node_test 验证这次改动')).status, 200);
  assert.ok(!sysText(b2.received.at(-1)).includes('[认知飞轮'), '没有飞轮文件就不能凭空注入');
  assert.equal(fs.existsSync(path.join(dir2, 'abstraction_flywheel.json')), false, '只读不建文件');
});

test('③ 架构体检全空；world_facade 未被触碰；builtin_locks / mcp_bridge 静态 import 到位', () => {
  assert.deepEqual(checkArchitectureHealth(REPO), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  const wf = fs.readFileSync(path.join(REPO, 'core/world_facade.mjs'), 'utf8');
  assert.ok(!/execution_receipts|appendExecutionReceipt|abstraction_flywheel|queryByShapeDiscrTree/.test(wf), 'world_facade.mjs 不得被这轮改动触碰');
  const bl = fs.readFileSync(path.join(REPO, 'cage-app/builtin_locks.mjs'), 'utf8');
  assert.match(bl, /^import \{ loadFlywheelStore, queryByShapeDiscrTree \} from '\.\.\/core\/cognitive_abstraction_flywheel\.mjs';/m);
  const mb = fs.readFileSync(path.join(REPO, 'cage-app/mcp_bridge.mjs'), 'utf8');
  assert.match(mb, /^import \{ appendExecutionReceipt \} from '\.\.\/core\/storage_runtime\.mjs';/m);
  const px = fs.readFileSync(path.join(REPO, 'cage-app/proxy.mjs'), 'utf8');
  assert.equal(px.split(/\r?\n/).join('\n').split("kind: 'protocol_convert'").length - 1, 2, 'proxy 协议转换回包必须有 2 处收据');
});

async function fakeUpstream(t, handler) {
  const hits = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { let body = null; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = null; } hits.push({ url: req.url, body }); handler(req, res, hits.length); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections?.(); });
  return { port: server.address().port, hits };
}

test('④ 真实 Anthropic 协议转换：OpenAI 请求 → Mock /v1/messages → 回包转回 OpenAI；execution_receipts.jsonl 真签 protocol_convert 收据且哈希链 ok', async (t) => {
  const dir = freshDir(t);
  const oa = await fakeUpstream(t, (req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); });
  const anth = await fakeUpstream(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'msg_l2', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: '来自 Anthropic 的回答' }], stop_reason: 'end_turn', usage: { input_tokens: 7, output_tokens: 5 } }));
  });
  const app = createCageApp({ dataDir: dir, upstream: `http://127.0.0.1:${oa.port}/v1`, port: 0, modelWhitelist: [], upstreamApiKey: 'sk-l2-test',
    routeMap: [{ match: 'claude-', upstream: `http://127.0.0.1:${anth.port}/v1`, upstreamProtocol: 'anthropic' }] });
  const { port } = await app.start();
  t.after(() => app.stop());
  const r = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'claude-sonnet-5-5', stream: false, messages: [{ role: 'user', content: '协议转换收据测试' }] });
  assert.equal(r.status, 200, r.text.slice(0, 300));
  assert.match(JSON.parse(r.text).choices[0].message.content, /来自 Anthropic 的回答/, '回包必须转回 OpenAI 结构');
  assert.equal(oa.hits.length, 0, 'claude 请求不得漏打到 OpenAI 上游');
  assert.equal(anth.hits.length, 1);
  assert.equal(anth.hits[0].url, '/v1/messages');
  const file = path.join(dir, 'execution_receipts.jsonl');
  const rows = readLines(file).map((l) => JSON.parse(l));
  const conv = rows.filter((x) => x.kind === 'protocol_convert');
  assert.equal(conv.length, 1, `必须真写入 1 条 protocol_convert 收据：${JSON.stringify(rows.map((x) => x.kind))}`);
  assert.equal(conv[0].status, 200);
  assert.ok(conv[0].bytes > 0);
  assert.equal(verifyReceiptChain(file).ok, true);
  assert.deepEqual(verifyReceiptChain(file), { ok: true, count: rows.length });
});

test('⑤ 回执 → 活世界模型闭环：真聊 200 + 502 → digestReceiptsIntoObservations → upsertWorldNode/tickAtlas，gateway_runtime 域长出 receipt# 节点，supports 真正改写 (b,d,u)', async (t) => {
  const dir = freshDir(t);
  const up = await fakeUpstream(t, (req, res, n) => {
    if (n === 1) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'ok', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: '好' }, finish_reason: 'stop' }] })); return; }
    res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'bad gateway' } }));
  });
  const app = createCageApp({ dataDir: dir, upstream: `http://127.0.0.1:${up.port}/v1`, port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(() => app.stop());
  assert.equal((await chat(port, '第一轮：成功')).status, 200);
  const r2 = await chat(port, '第二轮：上游炸了');
  assert.ok(r2.status >= 400, `第二轮应是失败态：${r2.status}`);
  const file = path.join(dir, 'execution_receipts.jsonl');
  const before = fs.readFileSync(file, 'utf8');
  const rows = readLines(file).map((l) => JSON.parse(l));
  assert.ok(rows.some((x) => x.status === 200) && rows.some((x) => x.status === 502), `收据必须同时有 200 与 502：${JSON.stringify(rows.map((x) => [x.kind, x.status]))}`);

  const d = digestReceiptsIntoObservations(file, { maxLines: 50, sinceSeq: -1 });
  assert.equal(d.ok, true);
  assert.equal(d.lastSeq, rows.at(-1).seq);
  assert.equal(fs.readFileSync(file, 'utf8'), before, '消化是只读的，不得改动收据文件');
  assert.ok(d.observations.length >= 2);
  for (const o of d.observations) { assert.equal(o.domain, 'gateway_runtime'); assert.equal(o.sourceTier, 'physical_test'); assert.match(o.ref, /^receipt#\d+:[0-9a-f]{12}$/); assert.match(o.id, /^exec:(gateway_forward|protocol_convert|mcp_tool_exec):/); }
  assert.ok(d.observations.some((o) => o.supports === true) && d.observations.some((o) => o.supports === false));
  assert.deepEqual(digestReceiptsIntoObservations(file, { sinceSeq: d.lastSeq }), { ok: true, lastSeq: d.lastSeq, observations: [] }, '游标之后没有新收据');
  assert.deepEqual(digestReceiptsIntoObservations(path.join(dir, 'nope.jsonl'), { sinceSeq: 7 }), { ok: true, lastSeq: 7, observations: [] }, '文件不存在安全返回');
  assert.equal(digestReceiptsIntoObservations(file, { maxLines: 1 }).observations.length, 1, 'maxLines 限量');

  const okOnly = createWorldAtlas();
  for (const o of d.observations.filter((x) => x.supports)) assert.equal(upsertWorldNode(okOnly, o.domain, o).ok, true);
  tickAtlas(okOnly);
  const both = createWorldAtlas();
  for (const o of d.observations) assert.equal(upsertWorldNode(both, o.domain, o).ok, true);
  tickAtlas(both);
  const nodes = Object.values(both.worlds.gateway_runtime.nodes);
  assert.ok(nodes.length >= 1 && nodes.every((n) => n.refs.every((x) => x.startsWith('receipt#'))), 'gateway_runtime 域必须长出带 receipt# 证据指针的节点');
  const mixed = nodes.find((n) => n.refs.length >= 2);
  assert.ok(mixed, '同模型的 200 与 502 必须融合进同一节点');
  const pure = okOnly.worlds.gateway_runtime.nodes[mixed.id];
  assert.ok(pure.epistemic.b > 0 && pure.epistemic.d === 0, `只有成功证据：b>0 且 d=0 ${JSON.stringify(pure.epistemic)}`);
  assert.ok(mixed.epistemic.d > 0, `502 的 supports:false 必须写进 d：${JSON.stringify(mixed.epistemic)}`);
  assert.ok(mixed.epistemic.b < 1 && Math.abs(mixed.epistemic.b + mixed.epistemic.d + mixed.epistemic.u - 1) < 1e-4, '(b,d,u) 归一');
});
