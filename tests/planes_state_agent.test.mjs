// tests/planes_state_agent.test.mjs — State Plane 只读镜像 + Agent Plane DAG/Saga。全部跑在 os.tmpdir()。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCageApp } from '../cage-app/proxy.mjs';
import { createStatePlane } from '../cage-app/state_plane.mjs';
import { createAgentPlane } from '../cage-app/agent_plane.mjs';
import { createDlqStore } from '../cage-app/idempotency.mjs';

const TOKEN = 'planes-test-warden-token';
const freshDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'planes2-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const readJsonl = (f) => fs.readFileSync(f, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));

function request(port, method, urlPath, body = null) {
  return new Promise((resolve, reject) => {
    const raw = body ? JSON.stringify(body) : null;
    const headers = { 'x-warden-token': TOKEN, ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}) };
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers, agent: false }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch (e) { void e; } resolve({ status: res.statusCode, text, json }); });
    });
    req.on('error', reject); req.end(raw);
  });
}

test('① State Plane：半行不崩、不改原账本、diff 精确、HTTP 端点 200', async (t) => {
  const dir = freshDir(t);
  const rcpt = path.join(dir, 'execution_receipts.jsonl');
  const closure = path.join(dir, 'closure_ledger.json');
  const beliefs = path.join(dir, 'beliefs.json');
  fs.writeFileSync(rcpt, `${JSON.stringify({ ts: '2026-01-01T00:00:01Z', hash: 'a' })}\n${JSON.stringify({ ts: '2026-01-01T00:00:02Z', hash: 'b' })}\n{"ts":"2026-01-01T00:00:03Z","ha`);
  fs.writeFileSync(closure, JSON.stringify({ version: 1, loops: [{ id: 'l1' }], closed: [] }));
  fs.writeFileSync(beliefs, JSON.stringify({ beliefs: { b1: {} , b2: {} }, active: {}, quarantine: [], rejected: [] }));
  const before = [rcpt, closure, beliefs].map((f) => fs.readFileSync(f, 'utf8'));
  const events = [];
  const sp = createStatePlane({ dataDir: dir, bus: { emit: (e) => { events.push(e); return e; } } });
  const a = sp.snapshot();
  assert.equal(a.partial, true);
  assert.equal(a.counts.receipts, 2);
  assert.equal(a.counts.closure, 1);
  assert.equal(a.counts.beliefs, 2);
  assert.equal(events[0].plane, 'state');
  fs.appendFileSync(rcpt, '\n' + JSON.stringify({ ts: '2026-01-01T00:00:04Z', hash: 'c' }) + '\n');
  const b = sp.snapshot();
  const d = sp.diff(a, b);
  assert.equal(d.counts.receipts, 1);
  assert.equal(d.counts.closure, 0);
  assert.equal(d.hashChanged.receipts, true);
  assert.equal(d.hashChanged.closure, false);
  assert.deepEqual([closure, beliefs].map((f) => fs.readFileSync(f, 'utf8')), [before[1], before[2]], '另两本账原文件不被改');
  assert.ok(fs.readFileSync(rcpt, 'utf8').startsWith(before[0]), '收据账只被测试自己追加，快照不改写');
  assert.equal(readJsonl(path.join(dir, 'state', 'snapshots.jsonl')).length, 2);
  const al = sp.alignCheck();
  assert.equal(typeof al.aligned, 'boolean');
  assert.equal(al.partial, true);

  const upstream = http.createServer((req, res) => { req.resume(); res.end('{}'); });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => { upstream.closeAllConnections?.(); upstream.close(); });
  const app = createCageApp({ dataDir: dir, upstream: `http://127.0.0.1:${upstream.address().port}/v1`, port: 0, wardenToken: TOKEN });
  const { port } = await app.start();
  t.after(() => app.stop());
  assert.equal((await request(port, 'GET', '/api/state/snapshot')).status, 200);
  assert.equal((await request(port, 'GET', '/api/state/align')).status, 200);
  const run = await request(port, 'POST', '/api/agent/run', { nodes: [{ id: 'x', worker: 'nope' }] });
  assert.equal(run.status, 400);
  assert.equal((await request(port, 'GET', '/api/agent/runs')).status, 200);
});

function mkPlane(t) {
  const dir = freshDir(t);
  const dlq = createDlqStore({ dataDir: dir });
  const ap = createAgentPlane({ dataDir: dir, dlqStore: dlq, defaultTimeoutMs: 2000 });
  return { dir, dlq, ap };
}

test('② Agent Plane：planner->coder->verifier 正常路径 + 事件溯源', async (t) => {
  const { dir, ap } = mkPlane(t);
  const order = [];
  for (const w of ['planner', 'coder', 'verifier']) ap.registerWorker(w, async ({ nodeId, deps }) => { order.push(nodeId); return { by: w, saw: Object.keys(deps) }; });
  const r = await ap.runDag({ runId: 'run-ok', nodes: [{ id: 'p', worker: 'planner' }, { id: 'c', worker: 'coder', deps: ['p'] }, { id: 'v', worker: 'verifier', deps: ['c'] }] });
  assert.equal(r.status, 'done');
  assert.deepEqual(order, ['p', 'c', 'v']);
  const fresh = createAgentPlane({ dataDir: dir }); // 新实例：只能靠 runs.jsonl 恢复
  const rec = fresh.getRun('run-ok');
  assert.equal(rec.status, 'done');
  assert.deepEqual(rec.nodes, { p: 'done', c: 'done', v: 'done' });
  assert.deepEqual(rec.outputs.c, { by: 'coder', saw: ['p'] });
  assert.ok(readJsonl(ap.runsFile).some((e) => e.kind === 'node_transition' && e.to === 'running'));
});

test('② 环检测：A->B->A 立即拒绝；未知依赖/超限为 DAG_INVALID', async (t) => {
  const { ap } = mkPlane(t);
  let ran = 0;
  ap.registerWorker('w', async () => { ran++; return 1; });
  const r = await ap.runDag({ nodes: [{ id: 'A', worker: 'w', deps: ['B'] }, { id: 'B', worker: 'w', deps: ['A'] }] });
  assert.deepEqual([r.ok, r.error], [false, 'DAG_CYCLE_DETECTED']);
  assert.equal(ran, 0);
  assert.equal((await ap.runDag({ nodes: [{ id: 'A', worker: 'w', deps: ['Z'] }] })).error, 'DAG_INVALID');
  const small = createAgentPlane({ dataDir: freshDir(t), maxNodes: 1 });
  small.registerWorker('w', async () => 1);
  assert.equal((await small.runDag({ nodes: [{ id: 'A', worker: 'w' }, { id: 'B', worker: 'w' }] })).error, 'DAG_INVALID');
});

test('② Saga：verifier 抛错 → 逆序补偿 coder 再 planner，重放幂等', async (t) => {
  const { ap } = mkPlane(t);
  const comps = [];
  ap.registerWorker('planner', async () => 'plan');
  ap.registerWorker('coder', async () => 'code');
  ap.registerWorker('verifier', async () => { throw new Error('verify_boom'); });
  const spec = { runId: 'run-saga', nodes: [
    { id: 'p', worker: 'planner', compensate: async () => { comps.push('p'); } },
    { id: 'c', worker: 'coder', deps: ['p'], compensate: async () => { comps.push('c'); } },
    { id: 'v', worker: 'verifier', deps: ['c'] },
  ] };
  const r = await ap.runDag(spec);
  assert.equal(r.status, 'compensated');
  assert.deepEqual(comps, ['c', 'p']);
  assert.deepEqual(r.compensatedIds.sort(), ['c', 'p']);
  assert.equal(r.nodes.v, 'failed');
  const again = await ap.runDag(spec);
  assert.equal(again.status, 'compensated');
  assert.deepEqual(comps, ['c', 'p'], '重放不重复补偿');
});

test('② 补偿死循环防呆：补偿连抛错 → 共 3 次尝试后 stuck 并入 dlq.jsonl', async (t) => {
  const { dir, ap } = mkPlane(t);
  let tries = 0;
  ap.registerWorker('ok', async () => 1);
  ap.registerWorker('bad', async () => { throw new Error('boom'); });
  const r = await ap.runDag({ runId: 'run-stuck', nodes: [
    { id: 'a', worker: 'ok', compensate: async () => { tries++; throw new Error('comp_boom'); } },
    { id: 'b', worker: 'bad', deps: ['a'] },
  ] });
  assert.equal(r.status, 'stuck');
  assert.deepEqual(r.stuckIds, ['a']);
  assert.equal(tries, 3, '首次 + 最多重试 2 次');
  const dlq = readJsonl(path.join(dir, 'dlq.jsonl'));
  assert.equal(dlq.length, 1);
  assert.equal(dlq[0].method, 'COMPENSATE');
});
