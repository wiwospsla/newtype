// tests/regression/model_health_engine.test.mjs — 模型测速 / 按网切模型 / 参数与缓存体检：mock fetch 排序、持久化与 fail-closed、4 类体检、真实 HTTP、页面红线
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createCageApp } from '../../cage-app/proxy.mjs';
import { speedTestModels, selectModelByNetwork, getActiveModelChoice, diagnoseModelParams } from '../../cage-app/model_health_engine.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CANDS = [
  { id: 'slow', model: 'm-slow', upstream: 'http://slow.test/v1', apiKey: 'sk-secret-slow' },
  { id: 'fast', model: 'm-fast', upstream: 'http://fast.test/v1' },
  { id: 'dead', model: 'm-dead', upstream: 'http://dead.test/v1' },
  { id: 'denied', model: 'm-denied', upstream: 'http://denied.test/v1' },
];
const mockFetch = async (url) => {
  if (url.includes('slow.test')) { await sleep(80); return new Response('{}', { status: 200 }); }
  if (url.includes('fast.test')) { await sleep(5); return new Response('{}', { status: 200 }); }
  if (url.includes('denied.test')) return new Response('no', { status: 401 });
  throw new Error('connect ECONNREFUSED');
};
const codes = (r) => r.issues.map((i) => i.code);

test('speedTestModels：按延迟排序、失败上游排最后并给出原因、不泄露 apiKey', async () => {
  const r = await speedTestModels({ candidates: CANDS, fetchImpl: mockFetch });
  assert.equal(r.ok, true); assert.deepEqual(r.results.map((x) => x.id), ['fast', 'slow', 'denied', 'dead']);
  assert.equal(r.fastestHealthy.id, 'fast'); assert.equal(r.results[2].httpStatus, 401); assert.equal(r.results[2].ok, false); assert.match(r.results[3].error, /ECONNREFUSED/);
  assert.ok(!JSON.stringify(r).includes('sk-secret-slow'), '结果里不能出现 apiKey');
  const bad = await speedTestModels({ candidates: [{ id: 'x', model: 'x', upstream: 'file:///etc/passwd' }], fetchImpl: () => { throw new Error('不该被调用'); } });
  assert.equal(bad.results[0].ok, false); assert.equal(bad.fastestHealthy, null);
  const hang = await speedTestModels({ candidates: [CANDS[0]], timeoutMs: 30, fetchImpl: (u, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(new Error('aborted')))) });
  assert.match(hang.results[0].error, /30ms/);
});

test('selectModelByNetwork：fastest 选最快、manual 自由切、落盘读回、全挂降级、损坏文件 fail-closed 不覆盖', async () => {
  const d = mk('mh-');
  try {
    assert.deepEqual(getActiveModelChoice(d), { ok: true, active: null });
    const a = await selectModelByNetwork({ candidates: CANDS, strategy: 'fastest', dataDir: d, fetchImpl: mockFetch });
    assert.equal(a.ok, true); assert.equal(a.active.model, 'm-fast'); assert.equal(a.degraded, false); assert.equal(a.persisted, true);
    assert.equal(getActiveModelChoice(d).active.model, 'm-fast'); assert.ok(!fs.readFileSync(path.join(d, 'active_model_choice.json'), 'utf8').includes('sk-secret'));
    const m = await selectModelByNetwork({ candidates: CANDS, strategy: 'manual', preferredModel: 'slow', dataDir: d, fetchImpl: () => { throw new Error('manual 不该测速'); } });
    assert.equal(m.active.model, 'm-slow'); assert.equal(m.active.strategy, 'manual'); assert.equal(getActiveModelChoice(d).active.id, 'slow');
    const free = await selectModelByNetwork({ strategy: 'manual', preferredModel: 'any-new-model', dataDir: d }); assert.equal(free.active.model, 'any-new-model', '候选之外的模型也能自由切');
    assert.equal((await selectModelByNetwork({ strategy: 'manual', dataDir: d })).error, 'NO_MODEL_SELECTED');
    assert.equal((await selectModelByNetwork({ candidates: [], dataDir: d })).error, 'NO_CANDIDATES');
    const down = await selectModelByNetwork({ candidates: CANDS.slice(2), strategy: 'fastest', preferredModel: 'm-denied', fetchImpl: mockFetch });
    assert.equal(down.ok, false); assert.equal(down.degraded, true); assert.equal(down.error, 'ALL_CANDIDATES_UNHEALTHY'); assert.equal(down.persisted, false);
    assert.equal(getActiveModelChoice(d).active.model, 'any-new-model', '全失败不得覆盖磁盘上原激活模型');
    const f = path.join(d, 'active_model_choice.json'); fs.writeFileSync(f, '{"broken');
    assert.equal(getActiveModelChoice(d).error, 'CORRUPT_MODEL_CHOICE_STORE');
    assert.equal((await selectModelByNetwork({ candidates: CANDS, dataDir: d, fetchImpl: mockFetch })).error, 'CORRUPT_MODEL_CHOICE_STORE');
    assert.equal(fs.readFileSync(f, 'utf8'), '{"broken', '损坏的原文件不得被覆盖');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('diagnoseModelParams：Anthropic 缓存断点 / 漏配缓存 / 采样冲突 / 流式 / max_tokens 精准检出且不改入参', () => {
  const blk = (cc) => ({ type: 'text', text: 'x', ...(cc ? { cache_control: cc } : {}) });
  const eph = { type: 'ephemeral' };
  const five = { model: 'claude-haiku-5-5', max_tokens: 500, system: [blk(eph), blk(eph), blk(eph)], messages: [{ role: 'user', content: [blk(eph), blk({ type: 'forever' })] }] };
  const snap = JSON.stringify(five); const r5 = diagnoseModelParams(five);
  assert.equal(r5.protocol, 'anthropic'); assert.ok(codes(r5).includes('ANTHROPIC_CACHE_BREAKPOINTS_EXCEEDED')); assert.ok(codes(r5).includes('INVALID_CACHE_CONTROL_TYPE')); assert.equal(r5.healthy, false);
  assert.equal(JSON.stringify(five), snap, '入参不能被修改');
  const left = diagnoseModelParams(r5.autoFixedPayload); assert.ok(!codes(left).includes('ANTHROPIC_CACHE_BREAKPOINTS_EXCEEDED') && !codes(left).includes('INVALID_CACHE_CONTROL_TYPE'), '修复版再体检不再报缓存错误');
  const longSys = diagnoseModelParams({ model: 'claude-haiku-5-5', max_tokens: 500, system: 'a'.repeat(2500), messages: [{ role: 'user', content: 'hi' }] });
  assert.ok(codes(longSys).includes('CACHE_OPPORTUNITY_MISSED')); assert.equal(longSys.summary.cacheStatus, 'missing'); assert.equal(longSys.healthy, true);
  assert.equal(longSys.autoFixedPayload.system[0].cache_control.type, 'ephemeral'); assert.equal(diagnoseModelParams(longSys.autoFixedPayload).summary.cacheStatus, 'configured');
  const mix = diagnoseModelParams({ model: 'gpt-4o', temperature: 0.7, top_p: 0.9, stream_options: { include_usage: true }, messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(mix.protocol, 'openai'); for (const c of ['DUAL_SAMPLING_CONFLICT', 'STREAM_OPTIONS_WITHOUT_STREAM']) assert.ok(codes(mix).includes(c), c);
  assert.equal('top_p' in mix.autoFixedPayload, false); assert.equal('stream_options' in mix.autoFixedPayload, false); assert.equal(mix.autoFixedPayload.temperature, 0.7);
  const noMax = diagnoseModelParams({ model: 'claude-haiku-5-5', messages: [{ role: 'user', content: 'hi' }] }); assert.ok(codes(noMax).includes('ANTHROPIC_MAX_TOKENS_REQUIRED')); assert.ok(noMax.autoFixedPayload.max_tokens > 0);
  assert.ok(codes(diagnoseModelParams({ model: 'claude-sonnet-5-5', max_tokens: 500, temperature: 0.5, messages: [{}] })).includes('MODEL_DISALLOWS_TEMPERATURE'));
  assert.ok(codes(diagnoseModelParams({ model: 'gpt-4o', temperature: 3, max_tokens: 10, stop: ['a', 'a', 'b', 'c', 'd', 'e'], messages: [{}] })).join().match(/TEMPERATURE_OUT_OF_RANGE.*|STOP_INVALID/));
  const oa = diagnoseModelParams({ model: 'gpt-4o', temperature: 3, max_tokens: 10, max_tokens_x: 1, stop: ['a', 'a'], prompt_cache_key: 'k'.repeat(200), cache_control: {}, messages: [{ role: 'user', content: 'hi' }] });
  for (const c of ['TEMPERATURE_OUT_OF_RANGE', 'MAX_TOKENS_TOO_SMALL', 'STOP_INVALID', 'PROMPT_CACHE_KEY_INVALID', 'NONSTANDARD_CACHE_FIELD']) assert.ok(codes(oa).includes(c), c);
  assert.equal(oa.autoFixedPayload.temperature, 2); assert.equal(oa.autoFixedPayload.prompt_cache_key.length, 128); assert.deepEqual(oa.autoFixedPayload.stop, ['a']);
  const empty = diagnoseModelParams({}); for (const c of ['MODEL_REQUIRED', 'MESSAGES_REQUIRED']) assert.ok(codes(empty).includes(c));
  assert.equal(diagnoseModelParams(null).ok, true);
});

const postJson = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
test('真实 HTTP：param-check / active / switch / speedtest 返回 200，损坏存储 500，超大 413；页面零外链零 innerHTML', async () => {
  const d = mk('mhh-'); const up = http.createServer((q, s) => { q.resume(); q.on('end', () => { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{"data":[]}'); }); }); await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const upstream = `http://127.0.0.1:${up.address().port}/v1`; const app = createCageApp({ upstream, dataDir: d, port: 0 }); const { port } = await app.start(); const base = `http://127.0.0.1:${port}`;
  try {
    const pc = await postJson(`${base}/api/models/param-check`, { payload: { model: 'gpt-4o', temperature: 0.5, top_p: 0.5, messages: [{ role: 'user', content: 'x' }] } }); assert.equal(pc.status, 200);
    const pj = await pc.json(); assert.equal(pj.ok, true); assert.ok(pj.issues.some((i) => i.code === 'DUAL_SAMPLING_CONFLICT')); assert.equal('top_p' in pj.autoFixedPayload, false);
    const a0 = await fetch(`${base}/api/models/active`); assert.equal(a0.status, 200); assert.equal((await a0.json()).active, null);
    const cands = [{ id: 'local', model: 'local-m', upstream }];
    const sw = await postJson(`${base}/api/models/switch`, { candidates: cands, strategy: 'fastest' }); assert.equal(sw.status, 200); const sj = await sw.json(); assert.equal(sj.active.model, 'local-m'); assert.equal(sj.persisted, true);
    assert.equal((await (await fetch(`${base}/api/models/active`)).json()).active.id, 'local');
    const st = await postJson(`${base}/api/models/speedtest`, { candidates: cands }); assert.equal(st.status, 200); assert.equal((await st.json()).fastestHealthy.id, 'local');
    assert.equal((await postJson(`${base}/api/models/switch`, { strategy: 'manual' })).status, 400);
    assert.equal((await postJson(`${base}/api/models/speedtest`, { candidates: [{ id: 'x', model: 'x', upstream, pad: 'z'.repeat(20000) }] })).status, 413);
    fs.writeFileSync(path.join(d, 'active_model_choice.json'), '{"broken');
    assert.equal((await fetch(`${base}/api/models/active`)).status, 500); assert.equal((await postJson(`${base}/api/models/switch`, { candidates: cands })).status, 500);
    const html = await (await fetch(`${base}/metrics`)).text();
    for (const k of ['模型测速', '参数与缓存体检', '/api/models/speedtest', '/api/models/active', '/api/models/switch', '/api/models/param-check']) assert.ok(html.includes(k), `metrics 页缺 ${k}`);
    assert.equal(/innerHTML|outerHTML|insertAdjacentHTML/.test(html), false); assert.equal(/(src|href)\s*=\s*["']https?:\/\//i.test(html), false);
  } finally { await app.stop(); up.close(); up.closeAllConnections?.(); fs.rmSync(d, { recursive: true, force: true }); }
});

test('打包必带清单含 model_health_engine.mjs，引擎 <= 175 行', () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'tools', 'pack_release.mjs'), 'utf8'), /cage-app\/model_health_engine\.mjs/);
  assert.ok(fs.readFileSync(path.join(ROOT, 'cage-app', 'model_health_engine.mjs'), 'utf8').split('\n').length <= 176);
});
