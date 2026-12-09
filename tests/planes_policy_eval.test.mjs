// tests/planes_policy_eval.test.mjs — Plane Bus + Policy Plane + Eval Plane。全部在 os.tmpdir() 里跑，上游是真实本地 HTTP 服务。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCageApp } from '../cage-app/proxy.mjs';
import { createPlaneBus } from '../cage-app/plane_bus.mjs';
import { createPolicyPlane } from '../cage-app/policy_plane.mjs';
import { createEvalPlane } from '../cage-app/eval_plane.mjs';

const TOKEN = 'planes-test-warden-token';
const freshDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'planes-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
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
const chat = (port, model) => request(port, 'POST', '/v1/chat/completions', { model, messages: [{ role: 'user', content: 'hi' }] });

async function bootGateway(t) {
  const upstream = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })); }); });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => { upstream.closeAllConnections?.(); upstream.close(); });
  const dataDir = freshDir(t);
  const app = createCageApp({ dataDir, upstream: `http://127.0.0.1:${upstream.address().port}/v1`, port: 0, wardenToken: TOKEN });
  const { port } = await app.start();
  t.after(() => app.stop());
  return { app, port, dataDir };
}

test('① 五维非补偿：四维 0.99 也补偿不了 I=0.1；未提供五维不误拒', (t) => {
  const dir = freshDir(t);
  const pp = createPolicyPlane({ dataDir: dir });
  assert.equal(pp.loadPolicy().mode, 'dry-run', 'policy.json 缺失默认 dry-run');
  const weak = pp.decide({ traceId: 't1', model: 'm', compass: { P: 0.99, C: 0.99, O: 0.99, L: 0.99, I: 0.1 } });
  assert.equal(weak.verdict, 'deny');
  assert.equal(weak.rule, 'dim.I');
  assert.equal(weak.dims.I.ok, false);
  assert.equal(pp.decide({ model: 'm', compass: { P: 0.3, C: 0.3, O: 0.3, L: 0.3, I: 0.3 } }).verdict, 'allow', '恰好等于 min 放行');
  assert.equal(pp.decide({ model: 'm' }).verdict, 'allow', '无 compass 不误拒');
  assert.equal(pp.decide({ model: 'm', compass: { P: 0.9 } }).verdict, 'allow', '缺的维度跳过而不是当 0 分');
  const logs = readJsonl(pp.logFile);
  assert.equal(logs.length, 4);
  assert.deepEqual(Object.keys(logs[0]).filter((k) => ['traceId', 'mode', 'verdict', 'rule', 'dims', 'legacyVerdict', 'diverged'].includes(k)).length, 7);
});

test('① 补充：models.block/allow、quota、simulate 离线差异、setMode 原子写', (t) => {
  const dir = freshDir(t);
  const pp = createPolicyPlane({ dataDir: dir });
  assert.deepEqual(pp.setMode('bogus').ok, false);
  assert.equal(pp.setMode('enforce').ok, true);
  assert.equal(pp.loadPolicy().mode, 'enforce');
  fs.writeFileSync(pp.policyFile, JSON.stringify({ mode: 'enforce', models: { block: ['bad-*'], allow: [] }, quota: { dailyRequests: 5 } }));
  assert.equal(pp.decide({ model: 'bad-1' }).rule, 'models.block');
  assert.equal(pp.decide({ model: 'ok', quota: { requests: 5 } }).rule, 'quota.dailyRequests');
  assert.equal(pp.decide({ model: 'ok', legacyVerdict: 'deny' }).diverged, true);
  const before = fs.readFileSync(pp.logFile, 'utf8');
  const sim = pp.simulate({ models: { block: ['gpt-*'] } }, [{ model: 'gpt-4' }, { model: 'claude-x' }, { model: 'gpt-5', verdict: 'deny' }]);
  assert.equal(sim.diffCount, 1, '只有 gpt-4 由 allow 变 deny');
  assert.equal(fs.readFileSync(pp.logFile, 'utf8'), before, 'simulate 不写盘');
  fs.writeFileSync(pp.policyFile, '{坏json');
  assert.equal(pp.loadPolicy().mode, 'dry-run', '损坏配置回落 dry-run');
});

test('② 实网关：dry-run 放行并留痕；enforce + 拉黑模型 → 403 POLICY_DENY', async (t) => {
  const { app, port, dataDir } = await bootGateway(t);
  const policyRes = await request(port, 'GET', '/api/policy');
  assert.equal(policyRes.status, 200);
  assert.equal(policyRes.json.policy.mode, 'dry-run');
  fs.writeFileSync(path.join(dataDir, 'policy.json'), JSON.stringify({ mode: 'dry-run', models: { block: ['blocked-model'] } }));
  const dry = await chat(port, 'blocked-model');
  assert.equal(dry.status, 200, 'dry-run 即使命中 block 也只记录不拦截');
  await app.writeQueue.flush();
  const dlog = readJsonl(path.join(dataDir, 'decision_log.jsonl'));
  assert.equal(dlog.length, 1);
  assert.equal(dlog[0].verdict, 'deny'); assert.equal(dlog[0].mode, 'dry-run'); assert.equal(dlog[0].diverged, true);
  const events = readJsonl(path.join(dataDir, 'plane_events.jsonl'));
  assert.ok(events.some((e) => e.plane === 'policy' && e.kind === 'decision' && e.v === 1 && e.ts));
  assert.ok(events.some((e) => e.plane === 'eval' && e.kind === 'captured'));

  const noAuth = await new Promise((resolve, reject) => { const r = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/policy/mode', headers: { 'content-type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }); r.on('error', reject); r.end('{"mode":"enforce"}'); });
  assert.equal(noAuth, 403, '无口令不能切模式');
  const sw = await request(port, 'POST', '/api/policy/mode', { mode: 'enforce' });
  assert.equal(sw.status, 200);
  const denied = await chat(port, 'blocked-model');
  assert.equal(denied.status, 403);
  assert.equal(denied.json.error.code, 'POLICY_DENY');
  assert.equal(denied.json.error.rule, 'models.block');
  assert.equal((await chat(port, 'fine-model')).status, 200, '未命中规则的模型照常放行');
  const sim = await request(port, 'POST', '/api/policy/simulate', { policy: { models: { block: ['x'] } }, samples: [{ model: 'x' }, { model: 'y' }] });
  assert.equal(sim.status, 200); assert.equal(sim.json.diffCount, 1);
  assert.equal((await request(port, 'POST', '/api/policy/mode', { mode: 'nope' })).status, 400);
});

test('③ Eval 脱敏：authorization / x-api-key / sk- 密钥绝不落盘；replay 给真实 passRate；端点 200', async (t) => {
  const dir = freshDir(t);
  const bus = createPlaneBus({ dataDir: dir });
  const ev = createEvalPlane({ dataDir: dir, bus });
  ev.capture({ traceId: 'a', model: 'm1', status: 200, latencyMs: 10, bodySha12: 'abc123abc123', authorization: 'Bearer sk-secret-123', 'x-api-key': 'sk-topsecret', headers: { authorization: 'Bearer sk-secret-123' }, body: 'prompt with sk-topsecret' });
  ev.capture({ traceId: 'b', model: 'm1', status: 500, latencyMs: 30, reason: 'upstream failed with key sk-topsecret and Bearer sk-secret-123' });
  ev.capture({ traceId: 'c', model: 'm1', status: 200, latencyMs: 20 });
  const casesText = fs.readFileSync(ev.casesFile, 'utf8'); const scoresText = fs.readFileSync(ev.scoresFile, 'utf8');
  for (const txt of [casesText, scoresText, fs.readFileSync(bus.file, 'utf8')]) {
    assert.ok(!txt.includes('sk-'), '文件里不含 sk-');
    assert.ok(!/secret|topsecret|Bearer/i.test(txt), '文件里不含密钥或 Bearer');
  }
  assert.ok(!/authorization|x-api-key|prompt with/i.test(casesText), '未知字段（头部/原文）一律不落盘');
  const first = readJsonl(ev.casesFile)[0];
  assert.deepEqual(Object.keys(first).sort(), ['bodySha12', 'latencyMs', 'model', 'ok', 'reason', 'status', 'traceId', 'ts']);
  assert.equal(ev.score('m1').n, 3);
  assert.equal(Math.round(ev.score('m1').okRate * 1000), 667);
  assert.equal(ev.listCases({ tail: 2 }).length, 2);

  const rep = await ev.replay(ev.listCases({ tail: 10 }), async (c) => c.traceId !== 'c');
  assert.equal(rep.total, 3); assert.equal(rep.passed, 2);
  assert.ok(Math.abs(rep.passRate - 2 / 3) < 1e-9);
  assert.ok(Math.abs(rep.baselineRate - 2 / 3) < 1e-9);
  assert.ok(Math.abs(rep.delta) < 1e-9);
  const thrown = await ev.replay([{ ok: true }], async () => { throw new Error('boom'); });
  assert.equal(thrown.passRate, 0);

  const { app, port, dataDir } = await bootGateway(t);
  await chat(port, 'm-e2e');
  await app.writeQueue.flush();
  const sc = await request(port, 'GET', '/api/eval/scores');
  assert.equal(sc.status, 200); assert.equal(sc.json.scores['m-e2e'].n, 1);
  const cs = await request(port, 'GET', '/api/eval/cases?tail=5');
  assert.equal(cs.status, 200); assert.equal(cs.json.cases.length, 1); assert.equal(cs.json.cases[0].status, 200);
  assert.equal((await request(port, 'GET', '/api/policy')).status, 200);
  const receipts = readJsonl(path.join(dataDir, 'execution_receipts.jsonl'));
  assert.equal(receipts.at(-1).traceId, cs.json.cases[0].traceId, 'eval 与收据同一个 traceId');
});
