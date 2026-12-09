// tools/load_test_gateway.mjs — 一键真压测：真实本地假上游（SSE 流式 + 10% 慢/500 故障）+ 真实 createCageApp，真打并发流量，输出结构化 JSON 报告
// 用法：npm run bench:load   或   node tools/load_test_gateway.mjs --requests 100 --concurrency 20 --fault-rate 0.1
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCageApp } from '../cage-app/proxy.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TOKEN = 'load-test-warden-token';

// 假上游：按请求体里的 load-<序号> 决定故障；序号 % 周期 === 0 的请求算故障，偶数周期位 500、奇数周期位慢（300ms 才回头）
function startFakeUpstream(faultRate) {
  const period = faultRate > 0 ? Math.max(1, Math.round(1 / faultRate)) : 0;
  const stats = { served: 0, slow: 0, error500: 0 };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const idx = Number(/load-(\d+)/.exec(Buffer.concat(chunks).toString('utf8'))?.[1] ?? -1);
      const faulty = period > 0 && idx >= 0 && idx % period === 0;
      const kind = faulty ? (Math.floor(idx / period) % 2 === 0 ? 'error500' : 'slow') : 'ok';
      stats.served += 1;
      if (kind === 'error500') { stats.error500 += 1; res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'injected_fault' } })); return; }
      if (kind === 'slow') { stats.slow += 1; await sleep(300); }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      for (let i = 0; i < 3; i++) { res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `tok${i}` } }] })}\n\n`); await sleep(5); }
      res.end('data: [DONE]\n\n');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, stats })));
}

function postChat(port, idx) {
  return new Promise((resolve) => {
    const raw = JSON.stringify({ model: 'load-model', stream: true, messages: [{ role: 'user', content: `load-${idx}` }] });
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/v1/chat/completions', agent: false, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw), 'x-warden-token': TOKEN } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8'), traceparent: String(res.headers['x-traceparent'] || '') }));
      res.on('error', (e) => resolve({ status: 0, text: String(e.message), traceparent: '' }));
    });
    req.on('error', (e) => resolve({ status: 0, text: String(e.message), traceparent: '' }));
    req.end(raw);
  });
}

function getJson(port, urlPath) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: urlPath, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

export async function runGatewayLoadTest({ requests = 60, concurrency = 15, faultRate = 0.1, maxConcurrentPerUpstream = 32 } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cage-load-'));
  const up = await startFakeUpstream(faultRate);
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0, wardenToken: TOKEN, maxConcurrentPerUpstream });
  let crashes = 0;
  const onCrash = () => { crashes += 1; };
  process.on('uncaughtException', onCrash); process.on('unhandledRejection', onCrash);
  try {
    const { port } = await app.start();
    const results = []; let next = 0;
    const t0 = Date.now();
    const worker = async () => { while (next < requests) { const i = next++; results.push(await postChat(port, i)); } };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, requests)) }, worker));
    const durationMs = Date.now() - t0;
    const metrics = await getJson(port, '/api/metrics');
    const count = (f) => results.filter(f).length;
    return {
      requests, concurrency, faultRate, maxConcurrentPerUpstream, durationMs,
      rps: Number((requests / Math.max(durationMs, 1) * 1000).toFixed(2)),
      success: count((r) => r.status >= 200 && r.status < 300),
      bulkhead429: count((r) => r.status === 429 && r.text.includes('BULKHEAD_REJECTED')),
      upstream5xx: count((r) => r.status >= 500), transportErrors: count((r) => r.status === 0),
      tracedResponses: count((r) => /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/.test(r.traceparent)),
      ttft: metrics.production?.latency?.ttft, total: metrics.production?.latency?.total,
      upstream: up.stats, processCrashes: crashes, metricsHasProduction: Boolean(metrics.production),
    };
  } finally {
    process.off('uncaughtException', onCrash); process.off('unhandledRejection', onCrash);
    await app.stop(); up.server.closeAllConnections?.(); up.server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name, d) => { const i = process.argv.indexOf(name); return i > 0 && process.argv[i + 1] !== undefined ? Number(process.argv[i + 1]) : d; };
  runGatewayLoadTest({ requests: arg('--requests', 60), concurrency: arg('--concurrency', 15), faultRate: arg('--fault-rate', 0.1), maxConcurrentPerUpstream: arg('--max-concurrent', 32) })
    .then((report) => { console.log(JSON.stringify(report, null, 2)); process.exit(report.processCrashes === 0 ? 0 : 1); })
    .catch((err) => { console.error(JSON.stringify({ ok: false, error: String(err?.stack || err) })); process.exit(1); });
}
