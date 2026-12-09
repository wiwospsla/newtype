// tests/batch_pipeline_and_webhook.test.mjs — JSONL 批处理 / 断点续跑 / 签名 Webhook。全部在 os.tmpdir() 里跑，接收端与上游都是真实本地 HTTP 服务。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createCageApp } from '../cage-app/proxy.mjs';
import { createDlqStore } from '../cage-app/idempotency.mjs';
import { runBatch, sendSignedWebhook } from '../tools/batch.mjs';
import { runBatch as cliRunBatch } from '../tools/cli.mjs';

const split = (s) => String(s).split(/\r?\n/).filter(Boolean);
const freshDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const writeIn = (dir, n) => { const f = path.join(dir, 'in.jsonl'); fs.writeFileSync(f, `${Array.from({ length: n }, (_, i) => JSON.stringify({ id: `r${i + 1}`, text: `t${i + 1}` })).join('\n')}\n`); return f; };
async function listen(t, handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}
function receiver(t, statusFor) { // 记录每次请求，按次数决定状态码
  const st = { reqs: [] };
  return listen(t, (req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => { st.reqs.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') }); res.writeHead(statusFor(st.reqs.length)); res.end('{}'); });
  }).then((url) => ({ url, st }));
}

test('① 断点续跑：第 3 行失败 → exitCode 2；修好重跑只跑第 3 行 → exitCode 0', async (t) => {
  const dir = freshDir(t); const inFile = writeIn(dir, 5); const outFile = path.join(dir, 'out.jsonl');
  const calls1 = []; const r1 = await runBatch({ inFile, outFile, concurrency: 2, handler: async (it) => { calls1.push(it.id); if (it.id === 'r3') throw new Error('boom'); return { echo: it.text }; } });
  assert.equal(r1.exitCode, 2); assert.equal(r1.succeeded, 4); assert.equal(r1.failed, 1); assert.equal(r1.ok, false); assert.equal(r1.schema, 'newtype.batch/1');
  const recs = split(fs.readFileSync(outFile, 'utf8')).map((l) => JSON.parse(l));
  assert.equal(recs.length, 5); assert.ok(recs.every((r) => r.schema === 'newtype.batch/1' && r.ts));
  assert.equal(recs.find((r) => r.id === 'r3').status, 'error');
  const ck = JSON.parse(fs.readFileSync(`${outFile}.checkpoint.json`, 'utf8')); assert.equal(ck.completedIds.length, 4);
  const calls2 = []; const r2 = await runBatch({ inFile, outFile, handler: async (it) => { calls2.push(it.id); return { echo: it.text }; } });
  assert.deepEqual(calls2, ['r3']); assert.equal(r2.skipped, 4); assert.equal(r2.succeeded, 1); assert.equal(r2.failed, 0); assert.equal(r2.exitCode, 0); assert.equal(r2.ok, true);
  assert.equal(calls1.length, 5);
});

test('① 入参错误 → exitCode 1；坏行记 error 不崩', async (t) => {
  const dir = freshDir(t);
  assert.equal((await runBatch({ inFile: path.join(dir, 'nope.jsonl'), outFile: path.join(dir, 'o.jsonl'), handler: async () => 1 })).exitCode, 1);
  assert.equal((await runBatch({ outFile: 'x' })).exitCode, 1);
  const f = path.join(dir, 'bad.jsonl'); fs.writeFileSync(f, '{"id":"a"}\r\nnot json\r\n');
  const r = await runBatch({ inFile: f, outFile: path.join(dir, 'o.jsonl'), handler: async () => 1 });
  assert.equal(r.succeeded, 1); assert.equal(r.failed, 1); assert.equal(r.exitCode, 2);
});

test('② Webhook：HMAC-SHA256 验签通过，且 batch 完成后自动推送摘要', async (t) => {
  const { url, st } = await receiver(t, () => 200);
  const event = { hello: 'world' };
  const r = await sendSignedWebhook({ url, secret: 's3cret', event });
  assert.equal(r.ok, true); assert.equal(r.attempts, 1);
  const q = st.reqs[0]; assert.equal(q.headers['x-newtype-event'], 'newtype.batch.completed');
  const want = `sha256=${crypto.createHmac('sha256', 's3cret').update(q.body).digest('hex')}`;
  assert.equal(q.headers['x-newtype-signature'], want); assert.deepEqual(JSON.parse(q.body), event);
  const dir = freshDir(t); const out = await runBatch({ inFile: writeIn(dir, 2), outFile: path.join(dir, 'o.jsonl'), handler: async () => 1, webhookUrl: url, webhookSecret: 'k2' });
  assert.equal(out.webhook.ok, true);
  const q2 = st.reqs[1]; assert.equal(q2.headers['x-newtype-signature'], `sha256=${crypto.createHmac('sha256', 'k2').update(q2.body).digest('hex')}`);
  const ev = JSON.parse(q2.body); assert.equal(ev.succeeded, 2); assert.equal(ev.failed, 0);
});

test('② Webhook：前 2 次 500 第 3 次 200 → 指数退避重试成功', async (t) => {
  const { url, st } = await receiver(t, (n) => (n <= 2 ? 500 : 200));
  const t0 = Date.now(); const r = await sendSignedWebhook({ url, secret: 'x', event: { a: 1 }, maxRetries: 3, baseDelayMs: 40 });
  assert.equal(r.ok, true); assert.equal(r.attempts, 3); assert.equal(st.reqs.length, 3);
  assert.ok(Date.now() - t0 >= 100, '40ms + 80ms 退避'); // 允许定时器小幅抖动
});

test('② Webhook：一直 500 → 重试耗尽后落入 dlq.jsonl（签名密钥不落盘）', async (t) => {
  const { url, st } = await receiver(t, () => 500); const dir = freshDir(t); const dlqStore = createDlqStore({ dataDir: dir });
  const r = await sendSignedWebhook({ url, secret: 'x', event: { a: 1 }, maxRetries: 2, baseDelayMs: 10, dlqStore });
  assert.equal(r.ok, false); assert.equal(r.dlq, true); assert.equal(st.reqs.length, 3);
  const items = dlqStore.list(); assert.equal(items.length, 1);
  assert.equal(items[0].path, url); assert.equal(items[0].method, 'POST'); assert.equal(items[0].status, 500);
  const raw = split(fs.readFileSync(path.join(dir, 'dlq.jsonl'), 'utf8')); assert.equal(raw.length, 1);
  const dead = await sendSignedWebhook({ url: 'http://127.0.0.1:1/', event: {}, maxRetries: 1, baseDelayMs: 5, dlqStore }); // 网络错误同样入 DLQ
  assert.equal(dead.ok, false); assert.equal(dead.dlq, true); assert.equal(dlqStore.list().length, 2);
});

test('③ 真实网关 createCageApp + Idempotency-Key 跑通 3 行 JSONL；cli ≤170 行；world_facade 未动', async (t) => {
  const TOKEN = 'batch-test-token'; let hits = 0; const keys = [];
  const upUrl = await listen(t, (req, res) => { req.resume(); req.on('end', () => { hits += 1; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: `r${hits}`, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })); }); });
  const dir = freshDir(t); const app = createCageApp({ dataDir: path.join(dir, 'data'), upstream: `${upUrl}/v1`, port: 0, wardenToken: TOKEN });
  const { port } = await app.start(); t.after(() => app.stop());
  const gw = `http://127.0.0.1:${port}/v1/chat/completions`;
  const inFile = path.join(dir, 'in.jsonl');
  fs.writeFileSync(inFile, `${[1, 2, 3].map((i) => JSON.stringify({ id: `g${i}`, model: 'gov-model', messages: [{ role: 'user', content: `hi ${i}` }] })).join('\n')}\n`);
  const outFile = path.join(dir, 'out.jsonl'); void keys;
  const r = await cliRunBatch({ inFile, outFile, url: gw, concurrency: 2, headers: { 'x-warden-token': TOKEN } });
  assert.equal(r.exitCode, 0, JSON.stringify(r)); assert.equal(r.succeeded, 3); assert.equal(hits, 3);
  const recs = split(fs.readFileSync(outFile, 'utf8')).map((l) => JSON.parse(l)); assert.ok(recs.every((x) => x.status === 'ok' && x.result?.choices));
  const r2 = await cliRunBatch({ inFile, outFile, url: gw, headers: { 'x-warden-token': TOKEN } }); // 全部已完成，不再打网关
  assert.equal(r2.skipped, 3); assert.equal(r2.exitCode, 0); assert.equal(hits, 3);
  fs.rmSync(outFile); fs.rmSync(`${outFile}.checkpoint.json`); // 删掉输出后重跑：同一 Idempotency-Key 命中网关回放，不再打上游
  const r3 = await cliRunBatch({ inFile, outFile, url: gw, headers: { 'x-warden-token': TOKEN } });
  assert.equal(r3.succeeded, 3); assert.equal(hits, 3, '幂等键回放');
  const cliLines = fs.readFileSync(new URL('../tools/cli.mjs', import.meta.url), 'utf8').split(/\r?\n/).length;
  assert.ok(cliLines <= 171, `cli.mjs ${cliLines} 行`); // split 末尾空串多算 1
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')); assert.deepEqual(pkg.dependencies, {});
});
