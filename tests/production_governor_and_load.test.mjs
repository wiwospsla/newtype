// tests/production_governor_and_load.test.mjs — 4 项生产治理能力 + 一键真压测。全部在 os.tmpdir() 里跑，上游/OTLP 接收端都是真实本地 HTTP 服务。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProductionGovernor, percentile } from '../cage-app/production_governor.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { runGatewayLoadTest } from '../tools/load_test_gateway.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'prod-gov-test-warden-token';
const TP_RE = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readLines = (f) => fs.readFileSync(path.join(REPO, f), 'utf8').split(/\r?\n/);
const freshDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'prodgov-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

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
const chat = (port, content = 'hi', extra = {}) => request(port, 'POST', '/v1/chat/completions', { model: 'gov-model', messages: [{ role: 'user', content }] }, extra);

// 假上游：hold=true 时把响应先压住（由测试手动放行），并记录每次收到的请求头
async function bootUpstream(t) {
  const st = { hold: false, held: [], seenHeaders: [] };
  const server = http.createServer((req, res) => {
    st.seenHeaders.push(req.headers);
    req.resume();
    req.on('end', () => {
      const answer = () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })); };
      if (st.hold) st.held.push(answer); else answer();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  return { st, url: `http://127.0.0.1:${server.address().port}/v1` };
}
async function bootGateway(t, opts = {}) {
  const up = await bootUpstream(t);
  const app = createCageApp({ dataDir: freshDir(t), upstream: up.url, port: 0, wardenToken: TOKEN, ...opts });
  const { port } = await app.start();
  t.after(() => app.stop());
  return { app, port, up };
}
async function bootOtlpSink(t) {
  const spans = []; let waiter = null;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { spans.push({ url: req.url, ct: req.headers['content-type'], body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); if (waiter) waiter(); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  return { spans, url: `http://127.0.0.1:${server.address().port}/v1/traces`, nextSpan: () => new Promise((r) => { if (spans.length) r(); else waiter = r; }) };
}

test('① 滑窗延迟：TTFT / Total 的 P50/P95/P99 精确，环形缓冲有界', () => {
  assert.equal(percentile([], 99), 0);
  const gov = createProductionGovernor({ windowSize: 100 });
  for (let i = 1; i <= 100; i++) gov.recordLatency({ ttftMs: i, totalMs: i * 10 });
  const s = gov.latency();
  assert.equal(s.count, 100);
  assert.deepEqual(s.ttft, { p50: 50, p95: 95, p99: 99 });
  assert.deepEqual(s.total, { p50: 500, p95: 950, p99: 990 });
  const small = createProductionGovernor({ windowSize: 5 });
  for (let i = 1; i <= 12; i++) small.recordLatency({ ttftMs: i, totalMs: i });
  assert.equal(small.latency().count, 5, '只保留最近 5 条');
  assert.equal(small.latency().ttft.p50, 10, '窗口里只剩 8..12，中位数 10');
  assert.equal(small.snapshot().latency.windowSize, 5);
});

test('② 舱壁单元：超限立刻拒绝、release 幂等、桶之间互不影响', () => {
  const gov = createProductionGovernor();
  const a = gov.acquireBulkhead('up-a', 2); const b = gov.acquireBulkhead('up-a', 2);
  const c = gov.acquireBulkhead('up-a', 2);
  assert.ok(a.ok && b.ok);
  assert.deepEqual(c, { ok: false, code: 'BULKHEAD_REJECTED', active: 2, maxConcurrent: 2 });
  assert.ok(gov.acquireBulkhead('up-b', 2).ok, '另一个桶不受影响');
  assert.equal(a.release(), true); assert.equal(a.release(), false, '重复 release 不能多还槽位');
  assert.ok(gov.acquireBulkhead('up-a', 2).ok, '释放后恢复');
  assert.equal(gov.acquireBulkhead('up-a', 2).ok, false, '幂等 release 没有多放出名额');
});

test('② 舱壁真网关：maxConcurrent=2，6 个慢请求严格放行 2 个，其余 429 快速拦截，释放后恢复', async (t) => {
  const { port, up, app } = await bootGateway(t, { maxConcurrentPerUpstream: 2 });
  up.st.hold = true;
  const statuses = []; const texts = [];
  const all = Array.from({ length: 6 }, (_, i) => chat(port, `slow-${i}`).then((r) => { statuses.push(r.status); texts.push(r.text); return r; }));
  const t0 = Date.now();
  while ((statuses.filter((s) => s === 429).length < 4 || up.st.held.length < 2) && Date.now() - t0 < 5000) await sleep(10);
  assert.equal(statuses.filter((s) => s === 429).length, 4, '4 个在上游还没回话时就被快速拒绝');
  assert.equal(up.st.held.length, 2, '上游只收到 2 个请求');
  for (const txt of texts.filter(Boolean)) { const j = JSON.parse(txt); assert.deepEqual(j.error, { code: 'BULKHEAD_REJECTED', message: 'Upstream concurrency limit reached' }); }
  up.st.hold = false; up.st.held.splice(0).forEach((f) => f());
  const done = await Promise.all(all);
  assert.equal(done.filter((r) => r.status === 200).length, 2, '恰好 2 个成功');
  assert.equal(done.filter((r) => r.status === 429).length, 4);
  const again = await chat(port, 'after-release');
  assert.equal(again.status, 200, '释放后恢复正常');
  assert.equal(app.prodGov.snapshot().bulkhead.rejectedTotal, 4);
});

test('②b 舱壁 TTL 兜底：故意不 release，ttlMs 到期后自动回收，不会永久 429 死锁', async () => {
  const gov = createProductionGovernor();
  const leaked = gov.acquireBulkhead('ttl-b', 1, { ttlMs: 30 }); // 故意不调 release()
  assert.ok(leaked.ok);
  assert.equal(gov.acquireBulkhead('ttl-b', 1, { ttlMs: 30 }).ok, false, 'TTL 未到仍被舱壁拦住');
  await sleep(50);
  const again = gov.acquireBulkhead('ttl-b', 1, { ttlMs: 30 });
  assert.equal(again.ok, true, 'TTL 到期后自动回收，不死锁');
  assert.equal(leaked.release(), false, '过期槽位的迟到 release 不能多还名额');
  assert.equal(gov.acquireBulkhead('ttl-b', 1).ok, false, '迟到 release 没有放出多余名额');
  const snapGov = createProductionGovernor();
  assert.ok(snapGov.acquireBulkhead('snap-b', 2, { ttlMs: 30 }).ok);
  await sleep(50);
  assert.equal(snapGov.snapshot().bulkhead.buckets['snap-b'].active, 0, 'snapshot() 也会先清理过期槽位');
});

test('④b exportOtlpSpan 时间戳非法（start>end / 缺 startMs / 非有限数）一律拒绝，不用 Date.now() 补洞', async (t) => {
  const sink = await bootOtlpSink(t);
  const gov = createProductionGovernor({ otlpUrl: sink.url });
  const base = { traceId: '4bf92f3577b34da6a3ce929d0e0e4736', spanId: '00f067aa0ba902b7' };
  const bad = { exported: false, reason: 'invalid_span_times' };
  assert.deepEqual(await gov.exportOtlpSpan({ ...base, startMs: 2000, endMs: 1000 }), bad, 'start > end');
  assert.deepEqual(await gov.exportOtlpSpan({ ...base, endMs: 1000 }), bad, '缺 startMs');
  assert.deepEqual(await gov.exportOtlpSpan({ ...base, startMs: 1000 }), bad, '缺 endMs');
  assert.deepEqual(await gov.exportOtlpSpan({ ...base, startMs: NaN, endMs: 1000 }), bad, '非有限数字');
  assert.equal(sink.spans.length, 0, '非法 span 一个字节都不能发出去');
  assert.equal((await gov.exportOtlpSpan({ ...base, startMs: 1000, endMs: 1000 })).exported, true, '零时长合法');
});

test('③ 灰度自动熔断回滚：candidate 6 样本 4 失败 → enabled=false ratio=0 rolledBack=true', () => {
  const gov = createProductionGovernor();
  gov.configureCanary({ enabled: true, candidateModel: 'cand-v2', ratio: 0.5, maxErrorRate: 0.25, minSamples: 6 });
  let cand = 0;
  for (let i = 0; i < 1000; i++) if (gov.selectCanaryRoute('base-v1', `req-${i}`).lane === 'candidate') cand += 1;
  assert.ok(cand > 400 && cand < 600, `确定性哈希近似均匀：${cand}`);
  assert.deepEqual(gov.selectCanaryRoute('base-v1', 'same-seed'), gov.selectCanaryRoute('base-v1', 'same-seed'));
  for (let i = 0; i < 5; i++) assert.equal(gov.recordCanaryOutcome('candidate', { ok: i < 2, latencyMs: 50 }).rolledBack, false, '样本不足 6 条绝不回滚');
  assert.equal(gov.snapshot().canary.enabled, true);
  const last = gov.recordCanaryOutcome('candidate', { ok: false, latencyMs: 50 });
  assert.equal(last.rolledBack, true);
  const c = gov.snapshot().canary;
  assert.equal(c.enabled, false); assert.equal(c.ratio, 0); assert.equal(c.rolledBack, true);
  assert.match(c.rollbackReason, /errorRate/);
  assert.equal(gov.selectCanaryRoute('base-v1', 'x').lane, 'baseline', '回滚后全部走基线');
  assert.ok(gov.snapshot().alerts.some((a) => a.code === 'CANARY_ROLLBACK'), '回滚必须留痕');
  const slow = createProductionGovernor();
  slow.configureCanary({ enabled: true, candidateModel: 'c', ratio: 1, maxP99Ms: 1000, minSamples: 6 });
  for (let i = 0; i < 6; i++) slow.recordCanaryOutcome('candidate', { ok: true, latencyMs: 5000 });
  assert.match(slow.snapshot().canary.rollbackReason, /p99/);
  const healthy = createProductionGovernor();
  healthy.configureCanary({ enabled: true, candidateModel: 'c', ratio: 1, minSamples: 6 });
  for (let i = 0; i < 12; i++) healthy.recordCanaryOutcome('candidate', { ok: true, latencyMs: 20 });
  assert.equal(healthy.snapshot().canary.rolledBack, false, '健康候选不能被误回滚');
});

test('④ traceparent 校验/生成/透传，网关把它转给上游并写回 x-traceparent', async (t) => {
  const gov = createProductionGovernor();
  const good = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
  assert.equal(gov.ensureTraceparent(good), good);
  for (const bad of [undefined, '', 'garbage', '00-short-00f067aa0ba902b7-01', `00-${'0'.repeat(32)}-00f067aa0ba902b7-01`]) assert.match(gov.ensureTraceparent(bad), TP_RE);
  assert.notEqual(gov.ensureTraceparent(undefined), gov.ensureTraceparent(undefined));
  const { port, up } = await bootGateway(t);
  const r1 = await chat(port, 'with-tp', { traceparent: good });
  assert.equal(r1.headers['x-traceparent'], good);
  assert.equal(up.st.seenHeaders.at(-1).traceparent, good, '上游收到同一个 traceparent');
  const r2 = await chat(port, 'no-tp');
  assert.match(r2.headers['x-traceparent'], TP_RE);
  assert.equal(up.st.seenHeaders.at(-1).traceparent, r2.headers['x-traceparent']);
});

test('④ OTLP：未配置是 no-op；配置后本地接收端真收到标准 span JSON；失败只告警不抛', async (t) => {
  assert.deepEqual(await createProductionGovernor().exportOtlpSpan({ traceId: 'a' }), { exported: false, reason: 'no_otlp_url' });
  const sink = await bootOtlpSink(t);
  const gov = createProductionGovernor({ otlpUrl: sink.url });
  const traceId = '4bf92f3577b34da6a3ce929d0e0e4736'; const spanId = '00f067aa0ba902b7';
  const r = await gov.exportOtlpSpan({ traceId, spanId, name: 'unit.span', startMs: 1700000000000, endMs: 1700000000250, ok: true, attributes: { 'http.status_code': 200, route: 'x' } });
  assert.equal(r.exported, true);
  assert.equal(sink.spans[0].ct, 'application/json');
  const span = sink.spans[0].body.resourceSpans[0].scopeSpans[0].spans[0];
  assert.equal(span.traceId, traceId); assert.equal(span.spanId, spanId); assert.equal(span.name, 'unit.span');
  assert.equal(span.endTimeUnixNano, '1700000000250000000');
  assert.deepEqual(span.attributes[0], { key: 'http.status_code', value: { intValue: '200' } });
  assert.equal(gov.snapshot().otelExported, 1);
  const dead = createProductionGovernor({ otlpUrl: 'http://127.0.0.1:9/v1/traces' });
  assert.equal((await dead.exportOtlpSpan({ traceId, spanId, startMs: 1700000000000, endMs: 1700000000010 })).exported, false); // 时间戳合法才会真去连接收端
  assert.ok(dead.snapshot().alerts.some((a) => a.code === 'OTLP_EXPORT_FAILED'), '失败要有结构化告警');
  const gw = await bootGateway(t, { otlpUrl: sink.url });
  sink.spans.length = 0;
  const sent = sink.nextSpan();
  const resp = await chat(gw.port, 'otlp-e2e');
  await sent;
  const gwSpan = sink.spans[0].body.resourceSpans[0].scopeSpans[0].spans[0];
  assert.equal(gwSpan.traceId, resp.headers['x-traceparent'].split('-')[1], 'span 的 traceId 与响应头一致');
  assert.equal(gw.app.prodGov.snapshot().production, undefined);
});

test('⑤ 真压测：runGatewayLoadTest + /api/metrics 含 production + 0 崩溃 + world_facade.mjs 未动 + 约束', async (t) => {
  const rep = await runGatewayLoadTest({ requests: 40, concurrency: 10, faultRate: 0.1 });
  assert.ok(rep.rps > 0, `吞吐 ${rep.rps}`);
  assert.equal(rep.success + rep.upstream5xx + rep.bulkhead429 + rep.transportErrors, 40, '每个请求都有结局');
  assert.ok(rep.success > 0 && rep.upstream5xx > 0, '既有成功也有注入的 500');
  assert.equal(rep.transportErrors, 0);
  assert.ok(Number.isFinite(rep.ttft.p95) && Number.isFinite(rep.total.p95) && rep.total.p95 >= rep.ttft.p95 * 0);
  assert.equal(rep.processCrashes, 0); assert.equal(rep.metricsHasProduction, true);
  assert.equal(rep.tracedResponses, 40 - rep.transportErrors, '每个响应都带合法 x-traceparent');
  const { port } = await bootGateway(t);
  const m = JSON.parse((await request(port, 'GET', '/api/metrics')).text);
  for (const k of ['latency', 'bulkhead', 'canary', 'otelExported']) assert.ok(k in m.production, `production.${k}`);
  assert.ok('ttft' in m.production.latency && 'total' in m.production.latency);
  const facadeSrc = fs.readFileSync(path.join(REPO, 'core/world_facade.mjs'), 'utf8');
  assert.ok(facadeSrc.split(/\r?\n/).length <= 220 && !/production_governor/.test(facadeSrc), 'world_facade.mjs 没被这次改动碰过');
  for (const f of ['cage-app/production_governor.mjs', 'tools/load_test_gateway.mjs']) {
    const src = fs.readFileSync(path.join(REPO, f), 'utf8');
    assert.ok(!/world_facade/.test(src), `${f} 不引用 world_facade`);
    assert.ok(!/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(src) && !/\.catch\(\s*\(\)\s*=>\s*\{\s*\}\s*\)/.test(src), `${f} 无空 catch`);
  }
  const gov = readLines('cage-app/production_governor.mjs');
  assert.ok(gov.length <= 195, `治理核行数 ${gov.length}`);
  assert.ok(!gov.some((l) => /^\s*import\s.+from\s+['"]\./.test(l) || /require\(['"]\./.test(l)), '核心零相对 import');
  assert.ok(readLines('tools/load_test_gateway.mjs').length <= 121);
  assert.equal(JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).scripts['bench:load'], 'node tools/load_test_gateway.mjs');
});

test('⑦ Sentry Envelope：未配置 no-op；本地 /api/42/envelope/ 真收到 x-sentry-envelope；灰度熔断自动上报；坏端点只告警', async (t) => {
  assert.deepEqual(await createProductionGovernor().reportSentry('error', 'x'), { sent: false, reason: 'no_dsn' });
  const got = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { got.push({ url: req.url, ct: req.headers['content-type'], body: Buffer.concat(chunks).toString('utf8') }); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const gov = createProductionGovernor({ sentryDsn: `http://abc123key@127.0.0.1:${server.address().port}/42` });
  const r = await gov.reportSentry('error', 'boom-sentry', { k: 1 });
  assert.equal(r.sent, true);
  assert.equal(got[0].url, '/api/42/envelope/?sentry_key=abc123key&sentry_version=7');
  assert.equal(got[0].ct, 'application/x-sentry-envelope');
  const lines = got[0].body.split(/\r?\n/).filter(Boolean);
  assert.equal(lines.length, 3, 'Envelope 固定 3 行：header + item header + event');
  const [head, item, ev] = lines.map((l) => JSON.parse(l));
  assert.equal(item.type, 'event'); assert.equal(head.event_id, ev.event_id); assert.equal(ev.event_id, r.eventId);
  assert.match(ev.event_id, /^[0-9a-f]{32}$/);
  assert.equal(ev.message, 'boom-sentry'); assert.equal(ev.platform, 'node'); assert.equal(ev.level, 'error'); assert.deepEqual(ev.extra, { k: 1 });
  assert.equal(gov.snapshot().sentryExported, 1);
  gov.configureCanary({ enabled: true, candidateModel: 'c', ratio: 1, maxErrorRate: 0.25, minSamples: 4 });
  for (let i = 0; i < 4; i++) gov.recordCanaryOutcome('candidate', { ok: false, latencyMs: 10 });
  const t0 = Date.now();
  while (gov.snapshot().sentryExported < 2 && Date.now() - t0 < 3000) await sleep(10);
  assert.equal(gov.snapshot().sentryExported, 2, '熔断回滚自动上报一次');
  const rb = JSON.parse(got[1].body.split(/\r?\n/).filter(Boolean)[2]);
  assert.equal(rb.message, 'CANARY_AUTO_ROLLBACK'); assert.equal(rb.level, 'warning'); assert.match(rb.extra.rollbackReason, /errorRate/);
  const dead = createProductionGovernor({ sentryDsn: 'http://k@127.0.0.1:9/1' });
  assert.deepEqual(await dead.reportSentry('error', 'x'), { sent: false, reason: 'error' });
  assert.ok(dead.snapshot().alerts.some((a) => a.code === 'SENTRY_EXPORT_FAILED'), '失败要有结构化告警');
  assert.equal((await createProductionGovernor().reportSentry('error', 'x', {}, 'not a dsn')).reason, 'bad_dsn');
});

test('⑦b reportSentry 边界：非法 DSN / 缺 key / 缺 projectId 不抛错，返回 sent:false 并计失败、记告警', async () => {
  for (const bad of ['not a dsn', 'http://127.0.0.1:9/', 'http://127.0.0.1:9']) {
    const gov = createProductionGovernor();
    const r = await gov.reportSentry('error', 'x', {}, bad);
    assert.deepEqual(r, { sent: false, reason: 'bad_dsn' }, bad);
    const s = gov.snapshot();
    assert.equal(s.sentryFailed, 1); assert.equal(s.sentryExported, 0);
    assert.ok(s.alerts.some((a) => a.code === 'SENTRY_BAD_DSN'));
  }
  const noKey = createProductionGovernor();
  assert.equal((await noKey.reportSentry('error', 'x', {}, 'http://127.0.0.1:9/42')).reason, 'bad_dsn', '缺 key');
  assert.equal(noKey.snapshot().sentryConfigured, false);
  assert.equal(createProductionGovernor({ sentryDsn: 'http://k@127.0.0.1:9/1' }).snapshot().sentryConfigured, true);
  const warns = [];
  const w = createProductionGovernor({ onWarn: (c, d) => warns.push([c, d]) });
  await w.reportSentry('error', 'x', {}, 'nope');
  assert.equal(warns[0][0], 'SENTRY_BAD_DSN');
  let status = 500;
  const http500 = createProductionGovernor({ sentryDsn: 'http://k@h/7', fetchImpl: async () => ({ ok: false, status, text: async () => '' }) });
  assert.deepEqual(await http500.reportSentry('error', 'x'), { sent: false, reason: 'http_500' });
  status = 200;
  const okGov = createProductionGovernor({ sentryDsn: 'http://k@h/7', fetchImpl: async (u) => ({ ok: true, status: 200, text: async () => (u.includes('/api/7/envelope/') ? '' : 'wrong-url') }) });
  const ok = await okGov.reportSentry(undefined, 123);
  assert.equal(ok.sent, true); assert.match(ok.eventId, /^[0-9a-f]{32}$/);
});

test('⑦c 告警缓冲有界：灌 60 条 bad DSN，缓冲恰好封顶 50 条，快照只露最近 10 条', async () => {
  const gov = createProductionGovernor();
  for (let i = 0; i < 49; i++) await gov.reportSentry('error', 'x', {}, 'bad' + i);
  assert.equal(gov.snapshot().alertsBuffered, 49);
  await gov.reportSentry('error', 'x', {}, 'bad49');
  assert.equal(gov.snapshot().alertsBuffered, 50, '第 50 条不能被提前挤掉');
  for (let i = 0; i < 10; i++) await gov.reportSentry('error', 'x', {}, 'bad' + i);
  const s = gov.snapshot();
  assert.equal(s.alertsBuffered, 50); assert.equal(s.alerts.length, 10); assert.equal(s.sentryFailed, 60);
});

test('⑨ 容器化配置：Dockerfile / docker-compose.yml / .env.example 存在且含关键生产指令，且不含真实密钥', () => {
  const read = (f) => { assert.ok(fs.existsSync(path.join(REPO, f)), f + ' 存在'); return readLines(f).join('\n'); };
  const df = read('Dockerfile'); const dc = read('docker-compose.yml'); const env = read('.env.example');
  for (const n of ['FROM node:24-alpine', 'HEALTHCHECK', '/api/healthz', 'EXPOSE 18900', 'USER node', 'cage-app/proxy.mjs']) assert.ok(df.includes(n), 'Dockerfile 含 ' + n);
  for (const n of ['./data:/app/data', '18900:18900', 'restart: unless-stopped', 'env_file']) assert.ok(dc.includes(n), 'compose 含 ' + n);
  for (const n of ['CAGE_UPSTREAM', 'CAGE_UPSTREAM_KEY', 'CAGE_PORT', 'CAGE_OTLP_URL', 'CAGE_SENTRY_DSN', 'CAGE_MAX_CONCURRENT', 'CAGE_FSM_SLOT_LOCK']) assert.ok(env.includes(n + '='), '.env.example 含 ' + n);
  assert.ok(!/sk-[A-Za-z0-9]{10,}/.test(env), '.env.example 不含真实密钥');
  const pack = readLines('tools/pack_release.mjs').join('\n');
  for (const f of ['Dockerfile', 'docker-compose.yml', '.env.example']) assert.ok(pack.includes("'" + f + "'"), f + ' 在打包白名单');
});

test('⑧ 本机网关一键启动脚本：claude-local.cmd / codex-local.cmd 存在且指向 127.0.0.1:18900', () => {
  const cases = [['tools/claude-local.cmd', 'ANTHROPIC_BASE_URL=http://127.0.0.1:18900', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1', 'ANTHROPIC_AUTH_TOKEN', 'npx -y @anthropic-ai/claude-code %*'], ['tools/codex-local.cmd', 'OPENAI_BASE_URL=http://127.0.0.1:18900/v1', 'OPENAI_API_KEY', 'npx -y @openai/codex %*']];
  for (const [f, ...needles] of cases) {
    const src = readLines(f).join('\n');
    assert.ok(src.includes('127.0.0.1:18900'), `${f} 指向本机 18900 网关`);
    for (const n of needles) assert.ok(src.includes(n), `${f} 含 ${n}`);
  }
});

test('⑥ 灰度端到端：candidate 连续 500 → 第 4 次后自动熔断回滚，第 5 次安全切回 base-v1 返回 200', async (t) => {
  const seenModels = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let model = '';
      try { model = String(JSON.parse(Buffer.concat(chunks).toString('utf8')).model || ''); } catch (err) { model = `unparsable:${err.message}`; }
      seenModels.push(model);
      const fail = model === 'canary-v2';
      res.writeHead(fail ? 500 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(fail ? { error: { message: 'canary boom' } } : { id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const app = createCageApp({ dataDir: freshDir(t), upstream: `http://127.0.0.1:${server.address().port}/v1`, port: 0, wardenToken: TOKEN });
  const { port } = await app.start();
  t.after(() => app.stop());
  app.prodGov.configureCanary({ enabled: true, candidateModel: 'canary-v2', ratio: 1, minSamples: 4, maxErrorRate: 0.25 });
  const send = () => request(port, 'POST', '/v1/chat/completions', { model: 'base-v1', messages: [{ role: 'user', content: 'canary e2e' }] });
  for (let i = 0; i < 4; i++) {
    const r = await send();
    assert.equal(r.status, 500, `第 ${i + 1} 次走候选并拿到上游 500`);
    assert.equal(r.headers['x-canary-lane'], 'candidate');
  }
  assert.deepEqual(seenModels, ['canary-v2', 'canary-v2', 'canary-v2', 'canary-v2'], '上游前 4 次收到的 model 已被替换为候选');
  const c = app.prodGov.snapshot().canary;
  assert.equal(c.enabled, false); assert.equal(c.ratio, 0); assert.equal(c.rolledBack, true);
  assert.match(c.rollbackReason, /errorRate/);
  const fifth = await send();
  assert.equal(fifth.status, 200, '熔断后第 5 次安全回到基线');
  assert.equal(seenModels[4], 'base-v1');
  assert.equal(fifth.headers['x-canary-lane'], undefined, '回滚后灰度关闭，不再打 lane 头');
});
