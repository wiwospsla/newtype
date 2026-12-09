// tests/idempotency_dlq_drain.test.mjs — 幂等键回放 / 脱敏死信队列 / 优雅排水。全部在 os.tmpdir() 里跑，上游是真实本地 HTTP 服务。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCageApp } from '../cage-app/proxy.mjs';
import { createIdempotencyStore, createDlqStore, redactSensitive } from '../cage-app/idempotency.mjs';
import { createDrainController } from '../cage-app/drain.mjs';
import { runDlq } from '../tools/cli.mjs';

const TOKEN = 'idem-test-warden-token';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freshDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'idemdlq-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const readLines = (f) => fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean);

function request(port, method, urlPath, body = null, extra = {}) {
  return new Promise((resolve, reject) => {
    const raw = body ? JSON.stringify(body) : null;
    const headers = { 'x-warden-token': TOKEN, ...extra, ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}) };
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
    });
    req.on('error', reject);
    req.end(raw);
  });
}
const chat = (port, extraBody = {}, extra = {}) => request(port, 'POST', '/v1/chat/completions', { model: 'gov-model', messages: [{ role: 'user', content: 'hi' }], ...extraBody }, extra);

/** 假上游：hits 计数；delayMs 延迟；fail=true 回 500；hold=true 压住响应；stream 请求按 100ms 一块吐 3 块 */
async function bootUpstream(t) {
  const st = { hits: 0, delayMs: 0, fail: false, hold: false, held: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      st.hits += 1;
      let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = {}; }
      if (body.stream === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (let i = 0; i < 3; i++) { await sleep(100); res.write(`data: {"i":${i}}\n\n`); }
        res.end('data: [DONE]\n\n'); return;
      }
      const answer = () => {
        if (st.fail) { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"error":"boom"}'); return; }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: `r${st.hits}`, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }));
      };
      if (st.hold) { st.held.push(answer); return; }
      if (st.delayMs) await sleep(st.delayMs);
      answer();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  return { st, url: `http://127.0.0.1:${server.address().port}/v1` };
}
async function bootGateway(t, { dataDir, up, ...opts } = {}) {
  const upstream = up || await bootUpstream(t);
  const app = createCageApp({ dataDir: dataDir || freshDir(t), upstream: upstream.url, port: 0, wardenToken: TOKEN, ...opts });
  const { port } = await app.start();
  t.after(() => app.stop());
  return { app, port, up: upstream };
}

test('单元：redactSensitive 递归脱敏，max_tokens 不误伤', () => {
  const r = redactSensitive({ headers: { Authorization: 'Bearer x', 'X-Api-Key': 'k', cookie: 'c', accept: 'a' }, body: { api_key: 'a', apiKey: 'b', nested: [{ password: 'p', secret: 's', token: 't', max_tokens: 5 }] } });
  assert.equal(r.headers.Authorization, '***REDACTED***');
  assert.equal(r.headers['X-Api-Key'], '***REDACTED***');
  assert.equal(r.headers.cookie, '***REDACTED***');
  assert.equal(r.headers.accept, 'a');
  assert.equal(r.body.api_key, '***REDACTED***');
  assert.equal(r.body.apiKey, '***REDACTED***');
  assert.deepEqual(r.body.nested[0], { password: '***REDACTED***', secret: '***REDACTED***', token: '***REDACTED***', max_tokens: 5 });
});

test('单元：幂等存储四态 + TTL 过期', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idemunit-'));
  try {
    let clock = 1000;
    const s = createIdempotencyStore({ dataDir: dir, ttlMs: 500, now: () => clock });
    const a = s.acquire({ key: 'k', body: '{"a":1}' });
    assert.equal(a.state, 'acquired');
    assert.equal(s.acquire({ key: 'k', body: '{"a":1}' }).state, 'inflight');
    assert.equal(s.acquire({ key: 'k', body: '{"a":2}' }).state, 'mismatch');
    a.complete({ status: 201, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' });
    const r = s.acquire({ key: 'k', body: '{"a":1}' });
    assert.equal(r.state, 'replay'); assert.equal(r.record.status, 201);
    clock += 501;
    assert.equal(s.acquire({ key: 'k', body: '{"a":2}' }).state, 'acquired', '过期后同键可重新占位');
    const b = createIdempotencyStore({ dataDir: dir, ttlMs: 500, now: () => clock });
    assert.equal(b.stats().completed, 0, '重启重建索引时丢弃过期记录');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('单元：drain 控制器 trackRequest 幂等', () => {
  const d = createDrainController({ drainTimeoutMs: 10 });
  const done = d.trackRequest(); d.trackRequest();
  assert.equal(d.inflightCount(), 2);
  done(); done();
  assert.equal(d.inflightCount(), 1);
  assert.equal(d.isDraining(), false);
});

test('① 幂等：6 并发只打上游 1 次 → 回放 → 同键异体 422 → 流式 400 → 重启仍回放', async (t) => {
  const dataDir = freshDir(t);
  const up = await bootUpstream(t); up.st.delayMs = 200;
  const gw = await bootGateway(t, { dataDir, up });
  const key = { 'idempotency-key': 'order-001' };
  const rs = await Promise.all(Array.from({ length: 6 }, () => chat(gw.port, {}, key)));
  assert.equal(up.st.hits, 1, '同键并发上游只被打 1 次');
  for (const r of rs) assert.ok(r.status === 200 || r.status === 409, `意外状态 ${r.status}`);
  assert.ok(rs.some((r) => r.status === 200 && r.headers['idempotent-replay'] !== 'true'), '必有一个真实转发的 200');
  const conflicts = rs.filter((r) => r.status === 409);
  assert.ok(conflicts.length >= 1);
  assert.equal(JSON.parse(conflicts[0].text).error.code, 'IDEMPOTENCY_IN_FLIGHT');

  const again = await chat(gw.port, {}, key);
  assert.equal(again.status, 200); assert.equal(again.headers['idempotent-replay'], 'true');
  assert.equal(JSON.parse(again.text).id, 'r1', '回放的是原响应');
  assert.equal(up.st.hits, 1);

  const mism = await chat(gw.port, { messages: [{ role: 'user', content: '换了内容' }] }, key);
  assert.equal(mism.status, 422);
  assert.equal(JSON.parse(mism.text).error.code, 'IDEMPOTENCY_KEY_REUSED');

  const stream = await chat(gw.port, { stream: true }, { 'idempotency-key': 'order-stream' });
  assert.equal(stream.status, 400);
  assert.equal(JSON.parse(stream.text).error.code, 'IDEMPOTENCY_STREAM_UNSUPPORTED');
  assert.equal(up.st.hits, 1, '被拒的流式请求不打上游');

  assert.equal(readLines(path.join(dataDir, 'idempotency.jsonl')).length, 1);
  await gw.app.stop();
  const gw2 = await bootGateway(t, { dataDir, up });
  const replay2 = await chat(gw2.port, {}, key);
  assert.equal(replay2.status, 200); assert.equal(replay2.headers['idempotent-replay'], 'true');
  assert.equal(JSON.parse(replay2.text).id, 'r1');
  assert.equal(up.st.hits, 1, '重启后回放不再打上游');
});

test('② 上游 500 自动入 DLQ 且脱敏；runDlq 列出并重放成功', async (t) => {
  const dataDir = freshDir(t);
  const up = await bootUpstream(t); up.st.fail = true;
  const gw = await bootGateway(t, { dataDir, up });
  const r = await chat(gw.port, { api_key: 'SECRET-BODY-KEY', token: 'SECRET-BODY-TOKEN', max_tokens: 7 }, { authorization: 'Bearer SECRET-HEADER-AUTH', 'idempotency-key': 'dlq-1' });
  assert.equal(r.status, 500);
  const file = path.join(dataDir, 'dlq.jsonl');
  const raw = fs.readFileSync(file, 'utf8');
  for (const s of ['SECRET-BODY-KEY', 'SECRET-BODY-TOKEN', 'SECRET-HEADER-AUTH']) assert.ok(!raw.includes(s), `DLQ 不得含明文 ${s}`);
  const rec = JSON.parse(readLines(file)[0]);
  assert.equal(rec.headers.authorization, '***REDACTED***');
  assert.equal(rec.body.api_key, '***REDACTED***');
  assert.equal(rec.body.token, '***REDACTED***');
  assert.equal(rec.body.max_tokens, 7);
  assert.equal(rec.status, 500);
  assert.ok(!fs.existsSync(path.join(dataDir, 'idempotency.jsonl')) || readLines(path.join(dataDir, 'idempotency.jsonl')).length === 0, '5xx 不缓存进幂等库');

  const listed = await runDlq({ action: 'list', dataDir });
  assert.equal(listed.count, 1); assert.equal(listed.items[0].status, 500);

  up.st.fail = false;
  const rep = await runDlq({ action: 'replay', id: listed.items[0].id, dataDir, url: `http://127.0.0.1:${gw.port}` });
  assert.equal(rep.ok, true); assert.equal(rep.status, 200);
  assert.equal((await runDlq({ action: 'list', dataDir })).count, 0, '重放成功后不再是待处理');
  assert.equal((await runDlq({ action: 'list', dataDir, all: true })).count, 1);
  assert.equal((await runDlq({ action: 'replay', id: 'nope', dataDir })).error, 'DLQ_ID_NOT_FOUND');
  assert.equal(createDlqStore({ dataDir }).list({ onlyPending: false })[0].replayed, true);
});

test('③ 优雅排水：在途流式完整返回，期间 readyz 503、新请求 503 + Retry-After；429 带 Retry-After', async (t) => {
  const up = await bootUpstream(t);
  const gw = await bootGateway(t, { up, drainCloseDelayMs: 400, drainTimeoutMs: 3000 });
  assert.equal((await request(gw.port, 'GET', '/api/readyz')).status, 200);
  const streamP = chat(gw.port, { stream: true });
  await sleep(100);
  assert.equal(gw.app.drainCtrl.inflightCount(), 1);
  const stopP = gw.app.stop();
  await sleep(20);
  assert.equal(gw.app.drainCtrl.isDraining(), true);
  const ready = await request(gw.port, 'GET', '/api/readyz');
  assert.equal(ready.status, 503);
  const fresh = await chat(gw.port);
  assert.equal(fresh.status, 503); assert.equal(fresh.headers['retry-after'], '5');
  const s = await streamP;
  assert.equal(s.status, 200);
  assert.ok(s.text.includes('"i":2') && s.text.includes('[DONE]'), '在途流式响应完整');
  const stopped = await stopP;
  assert.equal(stopped.forced, false);
  assert.equal(up.st.hits, 1, '排水期间的新请求没有打上游');
});

test('③b 排水超时才强断', async () => {
  const d = createDrainController({ drainTimeoutMs: 80 });
  const server = http.createServer((req, res) => { res.writeHead(200); res.write('x'); /* 永不结束 */ });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  server.on('request', (req, res) => { const done = d.trackRequest(); res.on('close', done); });
  const req = http.get({ host: '127.0.0.1', port: server.address().port, agent: false });
  req.on('error', () => {}); req.on('response', (r) => r.resume());
  await sleep(50);
  let forcedCalled = false;
  const out = await d.startDrain(server, { onForceClose: () => { forcedCalled = true; } });
  assert.equal(out.forced, true); assert.equal(forcedCalled, true); assert.equal(out.inflightAtTimeout, 1);
});

test('BULKHEAD_REJECTED 的 429 带 Retry-After: 2', async (t) => {
  const up = await bootUpstream(t); up.st.hold = true;
  const gw = await bootGateway(t, { up, maxConcurrentPerUpstream: 1 });
  const first = chat(gw.port);
  await sleep(100);
  const second = await chat(gw.port);
  assert.equal(second.status, 429);
  assert.equal(second.headers['retry-after'], '2');
  assert.equal(JSON.parse(second.text).error.code, 'BULKHEAD_REJECTED');
  up.st.held.forEach((f) => f());
  assert.equal((await first).status, 200);
});
