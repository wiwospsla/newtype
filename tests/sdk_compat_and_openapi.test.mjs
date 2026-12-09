// tests/sdk_compat_and_openapi.test.mjs — 外部 SDK / Promptfoo 兼容 + OpenAPI 端点回归（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCageApp } from '../cage-app/proxy.mjs';
import { openaiToAnthropicBody, anthropicSseChunkToOpenaiLines } from '../cage-app/model_router.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readRepo = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');

function req(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: { ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}), ...headers } }, (res) => {
      const c = []; res.on('data', (x) => c.push(x));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString('utf8') }));
    });
    r.on('error', reject); r.end(raw || undefined);
  });
}

async function boot(t, tag) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `sdk-compat-${tag}-`));
  const received = [];
  const up = http.createServer((rq, rs) => {
    const c = []; rq.on('data', (x) => c.push(x));
    rq.on('end', () => {
      try { received.push(JSON.parse(Buffer.concat(c).toString('utf8'))); } catch { received.push(null); }
      rs.writeHead(200, { 'content-type': 'application/json' });
      rs.end(JSON.stringify({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }));
    });
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); up.close(); up.closeAllConnections?.(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return { app, port, received };
}

test('① 默认普通无工具请求绝不被塞四槽 response_format；带 x-fsm-slot-lock: 1 才注入', async (t) => {
  const savedEnv = process.env.CAGE_FSM_SLOT_LOCK;
  delete process.env.CAGE_FSM_SLOT_LOCK;
  t.after(() => { if (savedEnv !== undefined) process.env.CAGE_FSM_SLOT_LOCK = savedEnv; });
  const { app, port, received } = await boot(t, 'lock');
  assert.equal((await req(port, 'POST', '/api/mode', { mode: 'audit', reason: '全量审查' }, { 'x-warden-token': app.wardenToken })).status, 200);
  const ask = { model: 'ds-v4', messages: [{ role: 'user', content: '你好，一句话介绍自己' }] };

  assert.equal((await req(port, 'POST', '/v1/chat/completions', ask)).status, 200);
  assert.equal(received.at(-1).response_format, undefined, '默认必须干净：不许强塞 response_format');
  assert.ok(!JSON.stringify(received.at(-1).messages).includes('FSM_SLOT_LOCK'), '默认也不许注入四槽说明');

  assert.equal((await req(port, 'POST', '/v1/chat/completions', ask, { 'x-fsm-slot-lock': '1' })).status, 200);
  assert.equal(received.at(-1).response_format?.type, 'json_schema', '显式头才注入四槽锁');
});

test('② openaiToAnthropicBody 剥离 temperature:0 与 tool_choice:required，__cageWarnings 精确记录且不泄露进 JSON', () => {
  const out = openaiToAnthropicBody({
    model: 'claude-sonnet-5-5', temperature: 0, tool_choice: 'required',
    tools: [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object', properties: {} } } }],
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.deepEqual(out.__cageWarnings, ['temperature_stripped', 'tool_choice_downgraded']);
  assert.equal(out.temperature, undefined);
  assert.deepEqual(out.tool_choice, { type: 'auto' });
  assert.equal(Object.keys(out).includes('__cageWarnings'), false, '必须不可枚举');
  assert.ok(!JSON.stringify(out).includes('__cageWarnings'), 'JSON 序列化绝不泄露');
  assert.ok(!JSON.stringify(out).includes('temperature_stripped'));

  const clean = openaiToAnthropicBody({ model: 'deepseek-chat', temperature: 0.3, messages: [{ role: 'user', content: 'hi' }] });
  assert.deepEqual(clean.__cageWarnings, [], '没被改写就没有警告');
  assert.equal(clean.temperature, 0.3);
});

test('③ SSE 互转：thinking_delta → reasoning_content；message_delta 的 usage 透传', () => {
  const state = {};
  anthropicSseChunkToOpenaiLines('message_start', { type: 'message_start', message: { id: 'm1', usage: { input_tokens: 5 } } }, 'claude-x', 'm1', state);
  const th = JSON.parse(anthropicSseChunkToOpenaiLines('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: '先想想' } }, 'claude-x', 'm1', state).replace(/^data: /, ''));
  assert.equal(th.choices[0].delta.reasoning_content, '先想想');

  const fin = JSON.parse(anthropicSseChunkToOpenaiLines('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } }, 'claude-x', 'm1', state).replace(/^data: /, ''));
  assert.equal(fin.choices[0].finish_reason, 'stop');
  assert.deepEqual(fin.usage, { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 });

  const noUsage = JSON.parse(anthropicSseChunkToOpenaiLines('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' } }, 'claude-x', 'm1', {}).replace(/^data: /, ''));
  assert.equal(noUsage.usage, undefined, '上游没给 usage 就不编造');
  assert.equal(anthropicSseChunkToOpenaiLines('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 's' } }, 'm', 'id', {}), '');
});

test('③b 并行双 tool_use + input_json_delta 交错到达：参数按 block index 精确归槽，绝不串槽', () => {
  const state = {};
  const feed = (type, obj) => anthropicSseChunkToOpenaiLines(type, { type, ...obj }, 'claude-x', 'm2', state);
  const tc = (line) => JSON.parse(line.replace(/^data: /, '')).choices[0].delta.tool_calls[0];
  const s0 = tc(feed('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'toolu_a', name: 'read_file' } }));
  const s1 = tc(feed('content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'toolu_b', name: 'grep_code' } }));
  assert.equal(s0.index, 0); assert.equal(s1.index, 1);
  const delta = (index, json) => tc(feed('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: json } }));
  const seq = [[0, '{"path":'], [1, '{"pattern":'], [0, '"a.mjs"}'], [1, '"foo"}']].map(([i, j]) => ({ i, ...delta(i, j) }));
  assert.deepEqual(seq.map((d) => d.index), [0, 1, 0, 1], '每个增量必须落回自己的槽位');
  const joined = [0, 1].map((slot) => seq.filter((d) => d.index === slot).map((d) => d.function.arguments).join(''));
  assert.equal(joined[0], '{"path":"a.mjs"}');
  assert.equal(joined[1], '{"pattern":"foo"}');
  assert.deepEqual(JSON.parse(joined[0]), { path: 'a.mjs' });
  assert.deepEqual(JSON.parse(joined[1]), { pattern: 'foo' });
});

test('④ GET /api/openapi.json 免口令返回 OpenAPI 3.0.3；.coderabbit.yaml 已落盘并进发布白名单；world_facade.mjs 未动', async (t) => {
  const { port } = await boot(t, 'openapi');
  const r = await req(port, 'GET', '/api/openapi.json'); // 不带任何口令
  assert.equal(r.status, 200);
  const doc = JSON.parse(r.text);
  assert.equal(doc.openapi, '3.0.3');
  for (const p of ['/v1/chat/completions', '/v1/messages', '/api/healthz', '/api/readyz', '/api/metrics', '/api/openapi.json', '/api/world/field-bridge']) {
    assert.ok(doc.paths[p], `缺少 ${p}`);
  }

  const yaml = readRepo('.coderabbit.yaml');
  assert.match(yaml, /language:\s*"zh-CN"/);
  assert.match(yaml, /profile:\s*"assertive"/);
  assert.match(yaml, /!data\/\*\*/);
  assert.match(yaml, /!tests\/_probe\*/);
  assert.ok(/'\.coderabbit\.yaml'/.test(readRepo('tools/pack_release.mjs')), 'pack_release FILES 必须收录 .coderabbit.yaml');
  assert.ok(readRepo('cage-app/proxy.mjs').includes('x-cage-warnings'), 'proxy 必须回写 x-cage-warnings');

  const wf = readRepo('core/world_facade.mjs');
  assert.ok(!/openapi|x-fsm-slot-lock|__cageWarnings/.test(wf), 'world_facade.mjs 未动');
});
