// tests/async_write_queue_and_receipt_api.test.mjs — Cycle 2：异步串行写队列 + 收据校验/写队列只读端点 + 优雅退出 flush
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCageApp } from '../cage-app/proxy.mjs';
import { createAsyncWriteQueue, createStructuredLogger } from '../core/storage_runtime.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

process.env.CAGE_WARDEN_TOKEN = 'cage-awq-test-warden-token';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const freshDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'awq-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const lines = (file) => fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);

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

test('① 并发 20 次 enqueueJson + 10 次 enqueueAppend → flush 后 JSON 完整、无 .tmp、JSONL 严格 10 行保序、completed=30、failed=0', async (t) => {
  const dir = freshDir(t); const q = createAsyncWriteQueue();
  const jf = path.join(dir, 'sub', 'state.json'); const lf = path.join(dir, 'log.jsonl');
  const ps = [];
  for (let i = 0; i < 20; i += 1) ps.push(q.enqueueJson(jf, { n: i, pad: 'x'.repeat(2000) }));
  for (let i = 0; i < 10; i += 1) ps.push(q.enqueueAppend(lf, JSON.stringify({ i })));
  assert.ok(q.stats().pending > 0, '入队后写盘尚未全部完成：请求路径没有被同步写盘卡住');
  await q.flush();
  assert.deepEqual(await Promise.all(ps), new Array(30).fill(true));
  assert.equal(JSON.parse(fs.readFileSync(jf, 'utf8')).n, 19, '同文件并发写严格串行：最后入队的最后落盘');
  assert.deepEqual(fs.readdirSync(path.dirname(jf)).filter((f) => f.endsWith('.tmp')), [], '无残留 .tmp');
  assert.deepEqual(lines(lf).map((l) => JSON.parse(l).i), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(q.stats(), { pending: 0, completed: 30, failed: 0 });
});

test('① 写失败只计 failed + 回调 onError、不抛给调用方；不可序列化数据同样计 failed；失败后队列继续可用', async (t) => {
  const dir = freshDir(t); const errs = [];
  const q = createAsyncWriteQueue({ onError: (e, f) => errs.push(path.basename(f)) });
  const blocker = path.join(dir, 'blocker'); fs.writeFileSync(blocker, 'file');
  assert.equal(await q.enqueueJson(path.join(blocker, 'x.json'), { a: 1 }), false, '父路径是文件 → mkdir 失败');
  assert.equal(await q.enqueueJson(path.join(dir, 'u.json'), undefined), false);
  assert.equal(await q.enqueueAppend(path.join(dir, 'ok.jsonl'), { k: 1 }), true);
  await q.flush();
  assert.equal(q.stats().failed, 2); assert.equal(q.stats().completed, 1); assert.equal(errs.length, 2);
  assert.deepEqual(lines(path.join(dir, 'ok.jsonl')).map((l) => JSON.parse(l)), [{ k: 1 }]);
});

test('① 结构化日志接队列：flush 后 JSONL 行数与调用数一致且保序', async (t) => {
  const dir = freshDir(t); const q = createAsyncWriteQueue(); const file = path.join(dir, 'ev.jsonl');
  const log = createStructuredLogger({ file, queue: q });
  for (let i = 0; i < 15; i += 1) log.info('e', { i });
  await q.flush();
  assert.deepEqual(lines(file).map((l) => JSON.parse(l).i), Array.from({ length: 15 }, (_, i) => i));
});

test('② 真实 createCageApp + Mock 上游：聊天 1 轮后 /api/receipts/verify 200 ok count>=1，/api/write-queue 200，stop 时 flush 落完结构化日志', async (t) => {
  const dir = freshDir(t);
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: '收到' }, finish_reason: 'stop' }] })); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections?.(); });
  const app = createCageApp({ dataDir: dir, upstream: `http://127.0.0.1:${server.address().port}/v1`, port: 0, modelWhitelist: [], singleWriter: true });
  const { port } = await app.start();
  let stopped = false; t.after(() => { if (!stopped) return app.stop(); });
  const c = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'ds-v4', messages: [{ role: 'user', content: '你好' }] });
  assert.equal(c.status, 200);
  const v = await reqJson(port, 'GET', '/api/receipts/verify');
  assert.equal(v.status, 200);
  const vb = JSON.parse(v.text); assert.equal(vb.ok, true); assert.ok(vb.count >= 1, `收据链至少 1 条，实际 ${vb.count}`);
  const w = await reqJson(port, 'GET', '/api/write-queue');
  assert.equal(w.status, 200);
  const wb = JSON.parse(w.text); assert.equal(wb.ok, true);
  for (const k of ['pending', 'completed', 'failed']) assert.equal(typeof wb[k], 'number', k);
  assert.equal(wb.failed, 0);
  const m = JSON.parse((await reqJson(port, 'GET', '/api/metrics')).text);
  assert.equal(typeof m.metrics.writeQueue.completed, 'number', '/api/metrics 带写队列观测');
  assert.equal((await reqJson(port, 'POST', '/api/write-queue', {})).status !== 200, true, '路由表只认声明的 method');
  await app.stop(); stopped = true;
  assert.equal(app.writeQueue.stats().pending, 0, 'stop 后无挂起写盘');
  assert.equal(fs.existsSync(path.join(dir, '.cage.lock')), false, 'flush 之后锁已释放');
  assert.ok(lines(path.join(dir, 'structured_events.jsonl')).some((l) => JSON.parse(l).event === 'server_stopped'), 'server_stopped 必须在锁释放前落盘');
});

test('③ 架构体检全空；world_facade.mjs 未被触碰；proxy 静态 import 到位；storage_runtime <= 220 行且零相对 import', () => {
  assert.deepEqual(checkArchitectureHealth(REPO), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  const wf = fs.readFileSync(path.join(REPO, 'core/world_facade.mjs'), 'utf8');
  assert.ok(!/createAsyncWriteQueue|write-queue|receipts\/verify/.test(wf), 'world_facade.mjs 不得被这轮改动触碰');
  const px = fs.readFileSync(path.join(REPO, 'cage-app/proxy.mjs'), 'utf8');
  assert.match(px, /^import \{[^}]*createAsyncWriteQueue[^}]*verifyReceiptChain[^}]*\} from '\.\.\/core\/storage_runtime\.mjs';/m);
  const sr = fs.readFileSync(path.join(REPO, 'core/storage_runtime.mjs'), 'utf8').split(/\r?\n/);
  assert.ok(sr.length <= 221, `storage_runtime 行数 ${sr.length} 必须 <= 220`);
  assert.equal(sr.filter((l) => /^\s*import\b.*from\s+['"]\.{1,2}\//.test(l)).length, 0, '核心零相对 import');
});
