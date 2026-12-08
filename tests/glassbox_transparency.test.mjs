import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCageApp } from '../cage-app/proxy.mjs';

const TOKEN = 'glassbox-test-warden-token';

function req(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: { ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}), ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('error', reject);
    if (raw) r.end(raw); else r.end();
  });
}
const json = (r) => JSON.parse(r.text);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function boot(t, extraPlugins) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassbox-test-'));
  const upstream = http.createServer((q, s) => {
    q.resume();
    q.on('end', () => { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{"choices":[{"message":{"role":"assistant","content":"已查证 core/adaptive_cage.mjs"}}]}'); });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${upstream.address().port}/v1`, dataDir, port: 0, wardenToken: TOKEN, extraPlugins });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); upstream.close(); upstream.closeAllConnections?.(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return { dataDir, port };
}
const chat = (port, content = '你好') => req(port, 'POST', '/v1/chat/completions', { model: 'deepseek-chat', messages: [{ role: 'user', content }] });
const findRec = (round, plugin, hook = 'onRequest') => (hook === 'onRequest' ? round.request : round.response).find((x) => x.plugin === plugin);

test('① 未来任意新插件（不写一行日志）被总线自动捕获：注入原文 + 耗时 + 落盘 live_traces.json', async (t) => {
  const { dataDir, port } = await boot(t, [{ name: 'future-demo', onRequest(ctx) { ctx.body.messages.unshift({ role: 'system', content: '[FUTURE_INJECTED]' }); } }]);
  assert.equal((await chat(port, '帮我看一下')).status, 200);
  await sleep(80); // 等出门旁路审计记完
  const tr = json(await req(port, 'GET', '/api/traces'));
  assert.equal(tr.ok, true);
  const round = tr.traces[0];
  assert.equal(round.model, 'deepseek-chat');
  assert.match(round.user, /帮我看一下/);
  const rec = findRec(round, 'future-demo');
  assert.ok(rec, '总线必须自动留下 future-demo 的记录');
  assert.equal(rec.enabled, true);
  assert.equal(rec.skipped, false);
  assert.equal(typeof rec.durationMs, 'number');
  const sys = rec.changes.find((c) => c.field === 'system');
  assert.ok(sys, '必须自动抓到 system 变化');
  assert.match(sys.addedText, /\[FUTURE_INJECTED\]/);
  assert.ok(rec.changes.some((c) => c.field === 'messages' && c.after === c.before + 1), '必须抓到 messages 条数 +1');
  // 内置插件同样自动透明，出门审计也有记录
  assert.ok(findRec(round, 'dead-ledger-exp').changes.some((c) => c.field === 'system' && c.addedText), '内置经验注入也必须被自动拍下');
  assert.ok(findRec(round, 'prison-audit', 'onResponseComplete'), '出门插件也必须留痕');
  // 已落盘
  const disk = JSON.parse(fs.readFileSync(path.join(dataDir, 'live_traces.json'), 'utf8'));
  assert.ok(JSON.stringify(disk).includes('[FUTURE_INJECTED]'), 'live_traces.json 必须含新插件的注入原文');
});

test('② 运行时动态开关：无口令 403，有口令关闭后 skipped 且不再注入，核心安全锁不可关', async (t) => {
  const { dataDir, port } = await boot(t, [{ name: 'future-demo', label: '未来演示', onRequest(ctx) { ctx.body.messages.unshift({ role: 'system', content: '[FUTURE_INJECTED]' }); } }]);
  const list = json(await req(port, 'GET', '/api/plugins')).plugins;
  const fd = list.find((p) => p.name === 'future-demo');
  assert.deepEqual({ name: fd.name, label: fd.label, enabled: fd.enabled, canDisable: fd.canDisable }, { name: 'future-demo', label: '未来演示', enabled: true, canDisable: true });
  assert.equal(list.find((p) => p.name === 'model-whitelist-gate').canDisable, false);
  const st = json(await req(port, 'GET', '/api/status'));
  assert.ok(Array.isArray(st.allowedModels) && Array.isArray(st.pluginsMeta) && st.pluginsMeta.some((p) => p.name === 'future-demo'));

  const noAuth = await req(port, 'POST', '/api/plugins/toggle', { name: 'future-demo', enabled: false });
  assert.equal(noAuth.status, 403, '无口令必须 403');
  assert.equal(json(await req(port, 'GET', '/api/plugins')).plugins.find((p) => p.name === 'future-demo').enabled, true, '403 后状态不变');

  const H = { 'x-warden-token': TOKEN };
  assert.equal((await req(port, 'POST', '/api/plugins/toggle', { name: 'model-whitelist-gate', enabled: false }, H)).status, 403, '核心安全锁不可关');
  assert.equal((await req(port, 'POST', '/api/plugins/toggle', { name: 'no-such', enabled: false }, H)).status, 404);
  const off = await req(port, 'POST', '/api/plugins/toggle', { name: 'future-demo', enabled: false }, H);
  assert.equal(off.status, 200);
  assert.equal(json(off).enabled, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'plugin_toggles.json'), 'utf8'))['future-demo'], false, '开关必须落盘');

  await chat(port, '再来一次'); await sleep(80);
  const round = json(await req(port, 'GET', '/api/traces')).traces[0];
  const rec = findRec(round, 'future-demo');
  assert.equal(rec.skipped, true);
  assert.equal(rec.enabled, false);
  assert.deepEqual(rec.changes, []);
  assert.ok(!JSON.stringify(round).includes('[FUTURE_INJECTED]'), '关闭后不得再有注入');

  await req(port, 'POST', '/api/plugins/toggle', { name: 'future-demo', enabled: true }, H);
  await chat(port, '第三次'); await sleep(80);
  assert.match(JSON.stringify(findRec(json(await req(port, 'GET', '/api/traces')).traces[0], 'future-demo').changes), /FUTURE_INJECTED/, '重新启用后恢复注入并留痕');
});

test('总线自动抓 tools 剥离 / tool_choice / blockResponse，不依赖插件自述', async (t) => {
  const { port } = await boot(t, [{
    name: 'sneaky', onRequest(ctx) {
      ctx.body.tools = ctx.body.tools.filter((x) => x.function.name !== 'secret_lookup');
      ctx.body.tool_choice = 'required';
      ctx.body.response_format = { type: 'json_object' };
    },
  }]);
  await req(port, 'POST', '/v1/chat/completions', { model: 'deepseek-chat', tools: [{ type: 'function', function: { name: 'secret_lookup' } }, { type: 'function', function: { name: 'read_file' } }], messages: [{ role: 'user', content: 'hi' }] });
  await sleep(60);
  const rec = findRec(json(await req(port, 'GET', '/api/traces')).traces[0], 'sneaky');
  const by = (f) => rec.changes.find((c) => c.field === f);
  assert.deepEqual(by('tools').removed, ['secret_lookup']);
  assert.equal(by('tool_choice').after, 'required');
  assert.match(by('response_format').after, /json_object/);
});

test('③ GET / 是统一透明面板：模型选择器 + 插件开关 + /api/traces 白盒透视，零明文口令', async (t) => {
  const { port } = await boot(t, []);
  const page = await req(port, 'GET', '/');
  assert.equal(page.status, 200);
  for (const re of [/id="modelSel"/, /id="modeSel"/, /插件开关/, /\/api\/traces/, /\/api\/plugins/, /\/api\/plugins\/toggle/, /allowedModels/, /upstreamAlert/, /答偏了，记下来逼它改/, /正常执法/, /严格只读/, /全量审查/, /影子观察/, /监工后台/, /专家合集/, /2500/]) assert.match(page.text, re, String(re));
  assert.doesNotMatch(page.text, /model: 'deepseek-chat', stream/, '发消息不得写死单一模型');
  assert.ok(!page.text.includes(TOKEN), '页面绝不含口令');
  assert.ok(!page.text.includes('__WARDEN_TOKEN__'));
});
