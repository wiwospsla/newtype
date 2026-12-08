// 考官第 2 轮对抗验收：执行收据哈希链 / packByPriority 丢块留痕 / 活世界模型聊天热路径。全部在 os.tmpdir() 全新 dataDir 里跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createCageApp } from '../cage-app/proxy.mjs';
import { packByPriority } from '../cage-app/builtin_locks.mjs';
import { appendExecutionReceipt, verifyReceiptChain } from '../core/storage_runtime.mjs';
import { createWorldAtlas, upsertWorldNode, saveWorldAtlas } from '../core/living_world_atlas.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

process.env.CAGE_WARDEN_TOKEN = 'cage-round2-test-warden-token';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha12 = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);
const freshDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'round2-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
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
  const upstream = `http://127.0.0.1:${server.address().port}/v1`;
  const app = createCageApp({ dataDir: dir, upstream, port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(() => app.stop());
  return { port, upstream, received };
}
const chat = (port, text) => reqJson(port, 'POST', '/v1/chat/completions', { model: 'ds-v4', messages: [{ role: 'user', content: text }] });
const sysText = (body) => [typeof body?.system === 'string' ? body.system : '', ...(body?.messages || []).filter((m) => m?.role === 'system').map((m) => String(m.content))].join('\n');

test('考官(a)：prio=100 超长铁律块，预算=长度-1，要么完整进 text，要么 droppedDetails 带真实 contentHash', () => {
  const iron = `[自学习进化护栏·铁律]\n${'铁律正文'.repeat(300)}`;
  const r = packByPriority([iron, '[低优先杂项] 杂项内容'], iron.length - 1);
  const whole = r.text.includes(iron);
  const hit = r.droppedDetails.find((d) => iron.startsWith(`[${d.name}`));
  assert.ok(whole || (hit && hit.contentHash === sha12(iron)), `铁律块无痕消失：${JSON.stringify(r.droppedDetails)}`);
  assert.ok(!whole, '预算=长度-1 时不可能完整放下，必须走留痕分支');
  assert.equal(hit.contentHash, sha12(iron), 'contentHash 必须是原块完整正文 sha256 前 12 位');
  assert.equal(hit.truncated, true);
  assert.equal(hit.prio, 100, '铁律块优先级应为 100');
  assert.ok(r.dropped.some((n) => n.startsWith(hit.name)), '旧 dropped 字段保持兼容');
});

test('packByPriority：整块丢弃（预算<160）同样带 contentHash，且完整放得下时 droppedDetails 为空', () => {
  const big = `[错题本]\n${'x'.repeat(400)}`;
  const r = packByPriority([big], 50);
  assert.equal(r.droppedDetails.length, 1);
  assert.equal(r.droppedDetails[0].truncated, false);
  assert.equal(r.droppedDetails[0].contentHash, sha12(big));
  assert.deepEqual(packByPriority([big], 100000).droppedDetails, []);
});

test('收据哈希链单测：seq 连续 / prevHash 衔接 / 空文件 ok / 改字节 / 删中间行 / 乱序都断', (t) => {
  const dir = freshDir(t); const file = path.join(dir, 'execution_receipts.jsonl');
  assert.deepEqual(verifyReceiptChain(file), { ok: true, count: 0 });
  const rs = [1, 2, 3].map((i) => appendExecutionReceipt(dir, { traceId: `t${i}`, upstream: 'u', model: 'm', status: 200, bytes: i, bodySha12: 'abc' }));
  assert.equal(rs[0].prevHash, '0'.repeat(64));
  assert.deepEqual(rs.map((r) => r.seq), [0, 1, 2]);
  assert.equal(rs[1].prevHash, rs[0].hash); assert.equal(rs[2].prevHash, rs[1].hash);
  assert.equal(rs[0].kind, 'gateway_forward');
  assert.deepEqual(verifyReceiptChain(file), { ok: true, count: 3 });
  const lines = readLines(file);
  fs.writeFileSync(file, `${[lines[0], lines[1].replace('"bytes":2', '"bytes":9'), lines[2]].join('\n')}\n`);
  assert.deepEqual({ ok: verifyReceiptChain(file).ok, brokenAt: verifyReceiptChain(file).brokenAt }, { ok: false, brokenAt: 1 });
  fs.writeFileSync(file, `${[lines[0], lines[2]].join('\n')}\n`);
  assert.equal(verifyReceiptChain(file).brokenAt, 1, '删掉中间一行必须在断口处报错');
  fs.writeFileSync(file, `${[lines[1], lines[0], lines[2]].join('\n')}\r\n`);
  assert.equal(verifyReceiptChain(file).brokenAt, 0, '乱序必须报错');
  fs.writeFileSync(file, `${lines[0]}\r\n${lines[1]}\r\n${lines[2]}\r\n`);
  assert.deepEqual(verifyReceiptChain(file), { ok: true, count: 3 }, 'CRLF 行尾也能验过');
});

test('考官(b)：真实起 createCageApp，连发 2 轮聊天 → 2 条网关收据，链 ok，篡改第 1 行 1 字节 → brokenAt:0', async (t) => {
  const dir = freshDir(t); const { port, upstream } = await boot(t, dir);
  assert.equal((await chat(port, '你好，第一轮')).status, 200);
  assert.equal((await chat(port, '你好，第二轮')).status, 200);
  const file = path.join(dir, 'execution_receipts.jsonl');
  assert.ok(fs.existsSync(file), 'execution_receipts.jsonl 必须由网关自己落盘');
  const rows = readLines(file).map((l) => JSON.parse(l));
  assert.equal(rows.length, 2);
  for (const r of rows) {
    for (const k of ['seq', 'ts', 'traceId', 'kind', 'upstream', 'model', 'status', 'bytes', 'bodySha12', 'prevHash', 'hash']) assert.ok(k in r, `收据缺字段 ${k}`);
    assert.equal(r.upstream, upstream); assert.equal(r.model, 'ds-v4'); assert.equal(r.status, 200);
    assert.ok(r.bytes > 0); assert.match(r.bodySha12, /^[0-9a-f]{12}$/); assert.ok(r.traceId.length > 0);
  }
  assert.equal(rows[1].prevHash, rows[0].hash);
  assert.notEqual(rows[0].traceId, rows[1].traceId);
  assert.deepEqual(verifyReceiptChain(file), { ok: true, count: 2 });
  const lines = readLines(file);
  fs.writeFileSync(file, `${[lines[0].replace('"status":200', '"status":201'), lines[1]].join('\n')}\n`);
  const bad = verifyReceiptChain(file);
  assert.equal(bad.ok, false); assert.equal(bad.brokenAt, 0);
});

test('考官(c)：world_atlas.json 存在 → 聊天 system 真实注入 [活世界模型·当前态]；不存在 → 不注入也不建文件', async (t) => {
  const dir = freshDir(t);
  const atlas = createWorldAtlas();
  const up = upsertWorldNode(atlas, 'coding_exec', { id: 'run_node_test_before_claim', label: '宣称完成前先跑测试', pre: ['改动代码'], action: 'run_node_test', post: ['测试变绿'], tags: ['coding_exec'], sourceTier: 'physical_test', ref: 'test:round2' });
  assert.equal(up.ok, true);
  saveWorldAtlas(path.join(dir, 'world_atlas.json'), atlas);
  const { port, received } = await boot(t, dir);
  assert.equal((await chat(port, '请用 run_node_test 验证这次改动')).status, 200);
  const sys = sysText(received.at(-1));
  assert.ok(sys.includes('[活世界模型·当前态'), `上游收到的 system 必须含活世界模型块：${sys.slice(0, 300)}`);
  assert.ok(sys.includes('宣称完成前先跑测试'));
  assert.ok(JSON.stringify(readJ(dir, 'live_traces.json')).includes('活世界模型·当前态'), 'live_traces.json 必须留下注入证据');
  const dir2 = freshDir(t); const b2 = await boot(t, dir2);
  assert.equal((await chat(b2.port, '请用 run_node_test 验证这次改动')).status, 200);
  assert.ok(!sysText(b2.received.at(-1)).includes('[活世界模型'), '没有 atlas 文件就不能凭空注入');
  assert.equal(fs.existsSync(path.join(dir2, 'world_atlas.json')), false, '只读不建文件');
});

test('考官(d)：架构体检全空；storage_runtime 零相对 import 且 <=220 行；world_facade 未被触碰', () => {
  assert.deepEqual(checkArchitectureHealth(REPO), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  const sr = fs.readFileSync(path.join(REPO, 'core/storage_runtime.mjs'), 'utf8');
  assert.ok(sr.split(/\r?\n/).length <= 221, 'storage_runtime.mjs 不得超过 220 行');
  assert.ok(!/from\s+['"]\.{1,2}\//.test(sr), '核心零相对 import');
  const wf = fs.readFileSync(path.join(REPO, 'core/world_facade.mjs'), 'utf8');
  assert.ok(!/execution_receipts|appendExecutionReceipt|verifyReceiptChain/.test(wf), 'world_facade.mjs 不得被这轮改动触碰');
});
