// tests/four_gaps.test.mjs — 对比成熟同类项目差的 4 项硬功，一次全焊死（零外部依赖 · 纯 node:test · 全跑在 os.tmpdir()）
// ① 每日「请求次数 / Token 用量」配额熔断：超限 403 DAILY_QUOTA_EXCEEDED、上游 0 新增请求、全程零货币符号/金额字段
// ② Anthropic tool_use 回包 → OpenAI message.tool_calls；stream:true 真实时 SSE 互转（边收边推，不缓冲卡死）
// ③ 零依赖同义词扩展 + BM25：经验里写「接口崩溃」、用「服务挂了报错」提问（字面零重合）也能精准召回
// ④ 前端 DOM 交互沙箱自测：用 node:vm 造极简 DOM/fetch 桩跑 user_ui.html 内联 <script>，初始化/切抽屉/生成活作弊单/查原话/加载档案零运行时异常
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createCageApp } from '../cage-app/proxy.mjs';
import { readQuota, writeQuota, checkQuotaAllowed, recordQuotaUsage, todayKey, QUOTA_CONFIG_FILE, QUOTA_USAGE_FILE, DAILY_QUOTA_EXCEEDED } from '../cage-app/quota_guard.mjs';
import { anthropicToOpenaiJson, anthropicSseChunkToOpenaiLines, openaiToAnthropicBody } from '../cage-app/model_router.mjs';
import { expandTokens, bm25Score } from '../cage-app/semantic_rank.mjs';
import { queryExperienceTree } from '../cage-app/exp_tree.mjs';
import { upsertDeltaEntry, buildExternalCheatsheet } from '../cage-app/ace_playbook.mjs';

process.env.CAGE_WARDEN_TOKEN = 'four-gaps-test-warden-token';
const TOKEN = process.env.CAGE_WARDEN_TOKEN;
const AUTH = { 'x-warden-token': TOKEN };
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const tmpDataDir = (t, tag) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cage-${tag}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function reqJson(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = body ? JSON.stringify(body) : null;
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: { ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}), ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    if (raw) req.end(raw); else req.end();
  });
}
/** 流式请求：额外记录每个数据块到达的时间点（证明是边收边推、不是攒到最后一次性吐） */
function reqStream(port, urlPath, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = JSON.stringify(body);
    const t0 = Date.now();
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: urlPath, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw), ...headers } }, (res) => {
      const chunks = []; const stamps = [];
      res.on('data', (c) => { chunks.push(c); stamps.push(Date.now() - t0); });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8'), stamps }));
    });
    req.on('error', reject);
    req.end(raw);
  });
}
function startFakeUpstream(t, handler) {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = raw ? JSON.parse(raw) : null; } catch { json = null; }
      received.push({ method: req.method, url: req.url, headers: req.headers, body: json, raw });
      Promise.resolve(handler(req, res, json)).catch(() => { try { res.destroy(); } catch { /* 忽略 */ } });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      t.after(() => { server.close(); server.closeAllConnections?.(); });
      resolve({ port: server.address().port, received });
    });
  });
}
const jsonChunk = (obj) => `data: ${JSON.stringify(obj)}\n\n`;

/* ==================== ① 每日请求 / Token 用量配额熔断（零金额） ==================== */
test('① 配额熔断：dailyMaxRequests=2 → 前 2 次 200 并累计真实 usage.totalTokens、第 3 次 403 DAILY_QUOTA_EXCEEDED 且假上游 0 新增请求；代码与接口返回零货币符号/金额字段', async (t) => {
  const dataDir = tmpDataDir(t, 'quota');
  // 纯函数层：0 = 不限制；超限报 DAILY_QUOTA_EXCEEDED；按天按模型累加且只加不改
  assert.deepEqual(readQuota(dataDir).config, { dailyMaxRequests: 0, dailyMaxTokens: 0 }, '默认 0 = 不限制（上限全由用户自设）');
  assert.equal(checkQuotaAllowed(dataDir).allowed, true);
  writeQuota(dataDir, { dailyMaxRequests: 2, dailyMaxTokens: 0 });
  assert.deepEqual(readQuota(dataDir).config, { dailyMaxRequests: 2, dailyMaxTokens: 0 });
  assert.equal(checkQuotaAllowed(dataDir).allowed, true, '0 用量时当然放行');
  assert.equal(path.basename(path.join(dataDir, QUOTA_CONFIG_FILE)), 'quota_config.json');
  assert.equal(path.basename(path.join(dataDir, QUOTA_USAGE_FILE)), 'quota_usage.json');

  const up = await startFakeUpstream(t, (req, res) => {
    const payload = JSON.stringify({
      id: 'chatcmpl-quota', object: 'chat.completion', created: 1, model: 'deepseek-chat',
      choices: [{ index: 0, message: { role: 'assistant', content: '好' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
    });
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
    res.end(payload);
  });
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(() => app.stop());

  // 口令 + CSRF 设置限额（Cookie 会话才查 Origin；这里走 x-warden-token 头）
  const set = await reqJson(port, 'POST', '/api/quota', { dailyMaxRequests: 2, dailyMaxTokens: 0 }, AUTH);
  assert.equal(set.status, 200, '带口令必须能设配额上限');
  assert.equal(JSON.parse(set.text).config.dailyMaxRequests, 2);
  // 负数是乱填：400 拒收，绝不悄悄当 0/当不限
  assert.equal((await reqJson(port, 'POST', '/api/quota', { dailyMaxRequests: -1 }, AUTH)).status, 400, '负数一律 400 拒收');
  // 匿名改配额：403 断死（囚犯在 bash 里 curl 改不动自己的上限）
  assert.equal((await reqJson(port, 'POST', '/api/quota', { dailyMaxRequests: 0 })).status, 403, '匿名改配额必须 403');

  const payload = { model: 'deepseek-chat', stream: false, messages: [{ role: 'user', content: '说句话' }] };
  const r1 = await reqJson(port, 'POST', '/v1/chat/completions', payload);
  assert.equal(r1.status, 200, '第 1 次必须正常 200');
  await delay(30); // 等旁路把真实用量落盘
  const r2 = await reqJson(port, 'POST', '/v1/chat/completions', payload);
  assert.equal(r2.status, 200, '第 2 次必须正常 200');
  await delay(30);
  assert.equal(up.received.length, 2, '前 2 次真的打到了上游');

  // 用量必须来自上游自报的 usage：18 + 18 = 36 Token，2 次请求
  const q2 = JSON.parse((await reqJson(port, 'GET', '/api/quota')).text);
  assert.equal(q2.ok, true);
  assert.equal(q2.usage.requests, 2, '今日请求数必须真实累计');
  assert.equal(q2.usage.promptTokens, 22, 'promptTokens 必须累计真实上游 usage');
  assert.equal(q2.usage.completionTokens, 14);
  assert.equal(q2.usage.totalTokens, 36, '第 2 次后累计真实 usage.totalTokens = 36');
  assert.equal(q2.byModel['deepseek-chat'].totalTokens, 36, '用量按模型分开记');
  assert.equal(q2.day, todayKey(), '按 YYYY-MM-DD 记当天');
  const usageFile = JSON.parse(fs.readFileSync(path.join(dataDir, QUOTA_USAGE_FILE), 'utf8'));
  assert.ok(usageFile.days[q2.day]['deepseek-chat'], 'usage 必须真的落盘成 { 日期: { 模型: {...} } }');

  // 第 3 次：直接 403 熔断，上游一个字节都不许多收
  const before = up.received.length;
  const r3 = await reqJson(port, 'POST', '/v1/chat/completions', payload);
  assert.equal(r3.status, 403, '达到每日请求上限后必须直接 403');
  const j3 = JSON.parse(r3.text);
  assert.equal(j3.error.code, DAILY_QUOTA_EXCEEDED);
  assert.equal(j3.error.code, 'DAILY_QUOTA_EXCEEDED');
  assert.equal(up.received.length, before, '熔断后假上游 0 新增请求（一次都不多打）');
  assert.equal(j3.quota.usage.requests, 2, '403 里如实回今天的用量，绝不藏');

  // Token 用量上限同样生效（换成按 Token 熔断）
  writeQuota(dataDir, { dailyMaxRequests: 0, dailyMaxTokens: 36 });
  const r4 = await reqJson(port, 'POST', '/v1/chat/completions', payload);
  assert.equal(r4.status, 403, 'Token 用量到顶同样必须 403');
  assert.equal(up.received.length, before, '按 Token 熔断时上游也 0 新增请求');
  // 改成 0 取消限制后立刻恢复
  writeQuota(dataDir, { dailyMaxRequests: 0, dailyMaxTokens: 0 });
  assert.equal((await reqJson(port, 'POST', '/v1/chat/completions', payload)).status, 200, '设回 0 就是当天不限制，立刻恢复');

  // ★ 零金额铁律：代码与接口返回都不许出现任何货币符号 / 金额字段（`$` 只放行模板字符串 `${`，其余带数字的 $ 一律算金额）
  const banned = [/[¥€£]/, /\$\s*[0-9]/, /元\/|金额|单价|价格|货币|计费|账单/, /money/i, /\busd\b/i, /\bcny\b/i, /\brmb\b/i, /\bcost\b/i, /\bpricing\b/i, /\bcharge\b/i];
  const src = fs.readFileSync(path.join(ROOT, 'cage-app', 'quota_guard.mjs'), 'utf8');
  for (const re of banned) assert.ok(!re.test(src), `quota_guard.mjs 不许出现货币/金额特征：${re}`);
  const views = [JSON.stringify(q2), JSON.stringify(j3), JSON.stringify(JSON.parse((await reqJson(port, 'GET', '/api/dossier')).text).quota)];
  for (const v of views) for (const re of banned) assert.ok(!re.test(v), `配额接口返回不许出现货币/金额特征：${re} → ${v.slice(0, 160)}`);
  // 记录一次用量也只认这四个计数字段
  const u = recordQuotaUsage(dataDir, { model: 'claude-sonnet-5-5', promptTokens: 3, completionTokens: 4, totalTokens: 7 });
  assert.equal(u.byModel['claude-sonnet-5-5'].totalTokens, 7);
  assert.deepEqual(Object.keys(u.byModel['claude-sonnet-5-5']).sort(), ['completionTokens', 'promptTokens', 'requests', 'totalTokens'], '按模型统计的字段只有次数与令牌量');
});

/* ==================== ② Anthropic tool_use 回包转换 + stream:true 实时 SSE 互转 ==================== */
test('② Anthropic tool_use → OpenAI message.tool_calls（finish_reason=tool_calls）；stream:true 边收边推成标准 OpenAI SSE 行，端到端不缓冲', async (t) => {
  /* --- 纯函数层：tool_use 块整块转成 tool_calls，arguments 是 input 的 JSON 字符串 --- */
  const withTool = anthropicToOpenaiJson({
    id: 'msg_tool', content: [
      { type: 'text', text: '我查一下' },
      { type: 'tool_use', id: 'tu_1', name: 'web_search', input: { q: '开源项目', limit: 3 } },
      { type: 'tool_use', id: 'tu_2', name: 'read_file', input: { path: 'README.md' } },
    ], stop_reason: 'tool_use', usage: { input_tokens: 5, output_tokens: 2 },
  }, 'claude-sonnet-5-5');
  assert.equal(withTool.choices[0].message.content, '我查一下', 'text 块照旧拼成 content');
  const calls = withTool.choices[0].message.tool_calls;
  assert.equal(Array.isArray(calls) && calls.length, 2, '每个 tool_use 块都要转成一条 tool_calls');
  assert.deepEqual({ id: calls[0].id, type: calls[0].type, name: calls[0].function.name }, { id: 'tu_1', type: 'function', name: 'web_search' });
  assert.equal(typeof calls[0].function.arguments, 'string', 'arguments 必须是字符串（OpenAI 口径）');
  assert.deepEqual(JSON.parse(calls[0].function.arguments), { q: '开源项目', limit: 3 }, 'arguments 必须是 input 原样 JSON');
  assert.equal(withTool.choices[0].finish_reason, 'tool_calls', '存在 tool_use 时 finish_reason 必须是 tool_calls');
  assert.equal(withTool.usage.total_tokens, 7);
  const noTool = anthropicToOpenaiJson({ content: [{ type: 'text', text: '只有正文' }], stop_reason: 'end_turn' }, 'claude-sonnet-5-5');
  assert.equal(noTool.choices[0].finish_reason, 'stop');
  assert.equal('tool_calls' in noTool.choices[0].message, false, '没工具调用绝不塞一个空 tool_calls 上去');
  assert.equal(openaiToAnthropicBody({ model: 'claude-sonnet-5-5', stream: true, messages: [] }).stream, true, '要流式就必须让上游也流式');
  assert.equal(anthropicSseChunkToOpenaiLines('message_stop', { type: 'message_stop' }, 'm', 'id1'), 'data: [DONE]\n\n');
  const state = {};
  const startLine = anthropicSseChunkToOpenaiLines('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'tu_9', name: 'web_search' } }, 'm', 'id1', state);
  const startObj = JSON.parse(startLine.replace(/^data: /, ''));
  assert.equal(startObj.choices[0].delta.tool_calls[0].function.name, 'web_search');
  assert.equal(startObj.object, 'chat.completion.chunk');
  const argsLine = JSON.parse(anthropicSseChunkToOpenaiLines('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"q":"x"}' } }, 'm', 'id1', state).replace(/^data: /, ''));
  assert.equal(argsLine.choices[0].delta.tool_calls[0].function.arguments, '{"q":"x"}', '工具参数要按增量原样转成 arguments 片段');
  const textLine = JSON.parse(anthropicSseChunkToOpenaiLines('content_block_delta', { index: 1, delta: { type: 'text_delta', text: '你好' } }, 'm', 'id1', state).replace(/^data: /, ''));
  assert.equal(textLine.choices[0].delta.content, '你好');

  /* --- 端到端：网页发 OpenAI 格式，模型路由到 Anthropic 假上游 --- */
  const dataDir = tmpDataDir(t, 'tool-stream');
  const anthFake = await startFakeUpstream(t, async (req, res, body) => {
    if (body && body.stream === true) { // 真·流式：先吐第一段，停 150ms 再吐第二段，用来证明代理没有攒包
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: message_start\ndata: {"type":"message_start","message":{"id":"msg_s","model":"claude-sonnet-5-5","usage":{"input_tokens":9,"output_tokens":0}}}\n\n');
      res.write('event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n');
      res.write('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"第一段"}}\n\n');
      await delay(150);
      res.write('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"第二段"}}\n\n');
      res.write('event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":12}}\n\n');
      res.end('event: message_stop\ndata: {"type":"message_stop"}\n\n');
      return;
    }
    const payload = JSON.stringify({
      id: 'msg_tool_e2e', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5',
      content: [{ type: 'text', text: '我去查一下' }, { type: 'tool_use', id: 'tu_e2e', name: 'web_search', input: { q: '开源项目' } }],
      stop_reason: 'tool_use', usage: { input_tokens: 13, output_tokens: 6 },
    });
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
    res.end(payload);
  });
  const app = createCageApp({
    upstream: `http://127.0.0.1:${anthFake.port}/v1`, dataDir, port: 0,
    routeMap: [{ match: 'claude-', upstream: `http://127.0.0.1:${anthFake.port}/v1`, upstreamProtocol: 'anthropic' }],
  });
  const { port } = await app.start();
  t.after(() => app.stop());

  // 1) 非流式：tool_use 端到端转回 OpenAI message.tool_calls
  const rj = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'claude-sonnet-5-5', stream: false, messages: [{ role: 'user', content: '查一下开源项目' }] });
  assert.equal(rj.status, 200);
  assert.equal(rj.headers['x-cage-route'], 'anthropic');
  const jd = JSON.parse(rj.text);
  assert.equal(jd.object, 'chat.completion');
  assert.equal(jd.choices[0].message.content, '我去查一下');
  assert.equal(jd.choices[0].message.tool_calls[0].function.name, 'web_search', 'tool_use 必须端到端转成 OpenAI tool_calls');
  assert.deepEqual(JSON.parse(jd.choices[0].message.tool_calls[0].function.arguments), { q: '开源项目' });
  assert.equal(jd.choices[0].finish_reason, 'tool_calls');
  assert.equal(anthFake.received[0].body.stream, false);

  // 2) 流式：网页拿到的是标准 OpenAI SSE 行，且有 [DONE]
  const rs = await reqStream(port, '/v1/chat/completions', { model: 'claude-sonnet-5-5', stream: true, messages: [{ role: 'user', content: '分两段说' }] });
  assert.equal(rs.status, 200);
  assert.match(String(rs.headers['content-type']), /text\/event-stream/);
  assert.equal(rs.headers['x-cage-route'], 'anthropic');
  assert.match(rs.text, /data: \[DONE\]/, '流式收尾必须有 data: [DONE]');
  assert.match(rs.text, /第一段/, '第一段正文必须出现');
  assert.match(rs.text, /第二段/, '第二段正文必须出现');
  assert.ok(!/event: content_block_delta/.test(rs.text), '绝不能把 Anthropic 原始事件名透传给 OpenAI 客户端');
  const lines = rs.text.split('\n\n').map((s) => s.trim()).filter(Boolean);
  const objs = lines.filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]').map((l) => JSON.parse(l.slice(6)));
  assert.ok(objs.length >= 4, `流里必须是多条标准 OpenAI chunk（实际 ${objs.length} 条）`);
  assert.ok(objs.every((o) => o.object === 'chat.completion.chunk' && Array.isArray(o.choices)), '每行都必须是 chat.completion.chunk 结构');
  assert.equal(objs.filter((o) => o.choices[0].delta?.content).map((o) => o.choices[0].delta.content).join(''), '第一段第二段', '正文增量按出现顺序拼起来必须完整');
  assert.ok(objs.some((o) => o.choices[0].finish_reason === 'stop'), 'stop_reason:end_turn 必须转成 finish_reason:stop');
  // ★ 真·实时：真攒到最后一次性吐，就会只有 1 个数据块、且首末几乎同时到
  assert.ok(rs.stamps.length >= 2, `必须分多次推给网页（实际 ${rs.stamps.length} 块）`);
  assert.ok(rs.stamps.at(-1) - rs.stamps[0] >= 80, `首块与末块必须隔开（实际 ${rs.stamps.at(-1) - rs.stamps[0]}ms）：证明边收边推、没缓冲卡死`);
  assert.equal(anthFake.received.at(-1).body.stream, true, '网页要流式时上游也必须收到 stream:true');
  // 流式用量也记进配额（9 input / 12 output）
  await delay(30);
  const quota = JSON.parse((await reqJson(port, 'GET', '/api/quota')).text);
  assert.ok(quota.byModel['claude-sonnet-5-5'], 'Anthropic 流式回包的用量也要按模型记账');
});

/* ==================== ③ 同义词扩展 + BM25：字面零重合也能精准召回 ==================== */
test('③ 零依赖同义词 + BM25：经验里写「接口崩溃」、用「服务挂了报错」问（字面零重合）照样精准召回经验树与活作弊单', (t) => {
  // --- 纯函数层 ---
  const qToks = expandTokens('服务挂了报错');
  for (const want of ['崩溃', '报错', '异常', '失败', '500', 'error']) assert.ok(qToks.includes(want), `同义词簇必须把「${want}」补进检索词：${qToks.join('|')}`);
  const scores = bm25Score('服务挂了报错', ['线上接口崩溃怎么排查 先复现再定位', '数据库迁移要先备份再动手']);
  assert.ok(scores[0] > 0, '同义词簇内的文档必须拿到正分（这是字面零重合也能召回的关键）');
  assert.equal(scores[1], 0, '不相干的文档必须 0 分，绝不把无关条目凑数塞进来');

  // --- 经验树：字面零重合召回 ---
  const dataDir = tmpDataDir(t, 'semantic');
  fs.writeFileSync(path.join(dataDir, 'experiences_data.json'), JSON.stringify([
    { id: 'exp-crash', scene: '线上接口崩溃怎么排查', title: '线上接口崩溃怎么排查', trap: '看到崩溃就重启服务，不问为什么', howToSucceed: '先看错误栈复现路径再定位，一次只改一个变量', thinkingAngle: '先复现再定位', hits: 5 },
    { id: 'exp-backup', scene: '数据库迁移要先备份再动手', title: '数据库迁移要先备份再动手', trap: '先迁移再备份，出事回不了滚', howToSucceed: '先备份并演练回滚再迁移', hits: 1 },
  ], null, 2), 'utf8');
  const hits = queryExperienceTree(dataDir, '服务挂了报错', 5);
  assert.ok(hits.length >= 1, '换一套同义说法提问必须还能召回（这就是补的第 3 项硬功）');
  assert.equal(hits[0].practice.includes('先看错误栈') || hits[0].trap.includes('崩溃'), true, `排第一的必须是对口那条（实际：${hits[0].practice}）`);
  assert.equal(hits[0].literalHits, 0, '必须是字面零重合召回：逐字命中为 0 才证明是同义词+BM25 起的作用');
  assert.ok(hits[0].semanticScore > 0, '检索结果要如实摊出 BM25 分数，方便面板解释「为什么这条也算对口」');
  assert.ok(!hits.some((h) => /数据库迁移/.test(h.situation)), '不相干的数据库迁移经验绝不许被顺带召回');
  // 原来的逐字口径照样有效（不因为加了同义词就把老召回丢掉）
  const literalHits = queryExperienceTree(dataDir, '接口崩溃', 5);
  assert.ok(literalHits.length >= 1 && literalHits[0].literalHits >= 2, '逐字命中的老口径必须零变化');

  // --- 活作弊单：同一套同义说法也要能挑出对口的坑 ---
  const bookDir = tmpDataDir(t, 'semantic-book');
  upsertDeltaEntry(bookDir, { trigger: '线上接口崩溃', temptingTrap: '看到接口崩溃就无脑重启，不查调用链也不复现', pivotPoint: '崩溃第一次出现的那一分钟', action: '先复现再定位，一次只改一个变量，并贴出真实调用链' });
  // 干扰项：和「服务挂了报错」一个字都不重合（连"了"都没有），必须被精准排除
  upsertDeltaEntry(bookDir, { trigger: '数据库迁移', temptingTrap: '先迁移不备份，出事无法回退', pivotPoint: '点发布按钮之前', action: '先备份并演练回退再动手迁移' });
  const sheet = buildExternalCheatsheet(bookDir, '服务挂了报错', 6);
  assert.equal(sheet.count, 1, `只召回对口那一条干扰项必须被排除（实际 ${sheet.count} 条）`);
  assert.match(sheet.items[0].temptingTrap, /崩溃/, '字面零重合也要挑中「接口崩溃」那条坑');
  assert.match(sheet.prompt, /诱人错路/, '活作弊单结构不变');
  // 完全对不上的问题照样一条都不给（绝不为了凑数乱塞）
  assert.equal(buildExternalCheatsheet(bookDir, '今天午饭吃什么比较好呢', 6).count, 0, '完全不相干的问题必须 0 条');
});

/* ==================== ④ 前端 DOM 交互沙箱自测（node:vm 极简 DOM/fetch 桩） ==================== */
test('④ user_ui.html 内联脚本在极简 DOM/fetch 桩里跑：初始化 / 切抽屉 / 生成活作弊单 / 查原话 / 加载项目档案 / 存配额 全部零运行时异常', async (t) => {
  const html = fs.readFileSync(path.join(ROOT, 'cage-app', 'user_ui.html'), 'utf8');
  const m = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, 'user_ui.html 必须有内联 <script>');
  const script = m[1];

  // ---- 极简 DOM：getElementById 按 id 惰性造元素（同一个 id 永远同一个实例），innerHTML 里的 <option> 会解析成 options ----
  const elements = new Map();
  const makeEl = (id) => {
    const classes = new Set();
    const el = {
      id, value: '', textContent: '', className: '', style: {}, children: [], options: [], checked: false, files: [], type: '',
      scrollTop: 0, scrollHeight: 10,
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), toggle: (c) => (classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true)), contains: (c) => classes.has(c) },
      appendChild(c) { el.children.push(c); return c; },
      addEventListener() { /* 桩：不跑真实事件 */ },
      querySelector() { return makeEl(`${id}-q`); },
      querySelectorAll() { return []; },
      focus() {}, select() {}, click() {}, remove() {},
      get innerHTML() { return el._html || ''; },
      set innerHTML(v) {
        el._html = String(v);
        el.options = [...el._html.matchAll(/<option value="([^"]*)"/g)].map((x) => ({ value: x[1] }));
      },
    };
    el._html = '';
    return el;
  };
  const byId = (id) => { if (!elements.has(id)) elements.set(id, makeEl(id)); return elements.get(id); };
  const calls = [];
  const ROUTES = {
    'GET /api/status': { ok: true, rules: [{ id: 'r1', text: '回答短一点', enabled: true }], lessons: [{ userScold: '别跳过测试' }], experiences: 3, allowedModels: ['deepseek-chat', 'claude-sonnet-5-5'], cageMode: 'enforce', upstreamAlerts: [] },
    'GET /api/auth': { ok: true, authenticated: false },
    'GET /api/traces': { ok: true, traces: [] },
    'GET /api/agents': { ok: true, agents: [] },
    'GET /api/quota': { ok: true, day: '2026-06-01', usage: { requests: 4, promptTokens: 1200, completionTokens: 800, totalTokens: 2000 }, byModel: { 'deepseek-chat': { requests: 4, totalTokens: 2000 } }, config: { dailyMaxRequests: 50, dailyMaxTokens: 100000 }, limited: true, allowed: true },
    'POST /api/quota': { ok: true, config: { dailyMaxRequests: 5, dailyMaxTokens: 100 }, usage: { requests: 0, totalTokens: 0 } },
    'GET /api/dossier': {
      ok: true, projectName: 'NewType 外置透明行为矫正笼子', oneLineSummary: '一个装在你电脑上的外置中转站。',
      capabilities: ['每日请求 / Token 用量配额熔断：你自己设每天最多几次请求、最多多少 Token', '换一套说法也能召回（零依赖同义词 + BM25）'],
      stats: { experiences: 3, scolds: 1, thoughtCircuits: 2, evolvedGuards: 0, liveTraces: 0, allowedModels: ['deepseek-chat'] },
      thoughtCircuits: [{ id: 'c1', problemType: '接口报错排障', weight: 3, reuseCount: 1, verificationLevel: 'L1_PROBE_PASSED', steps: ['先复现', '再定位'], executableProbe: 'curl -i http://127.0.0.1:18900/health' }],
      topExperiences: [{ title: '合并代码前该怎么验证', trap: '凭印象说验证过', howToSucceed: '先跑全量测试' }],
      recentScolds: ['别跳过搜索'], backup: { count: 2, lastBackupAt: '2026-06-01 10:00', intervalMs: 300000 }, whitelist: { enforced: true, allowedModels: ['deepseek-chat'] },
    },
    'GET /api/mode-templates': { ok: true, templates: [{ taskKind: 'debug', riskLevel: 'low', modules: ['BRAKE_3Q', 'EXPERIENCE'], passRate: 0.8, passCount: 4, totalCount: 5 }] },
    'GET /api/short-chains': { ok: true, count: 1, chains: [{ id: 'sc1', name: '部署步骤', kind: 'doc', steps: ['a', 'b'], sourceFile: 'README.md' }] },
    'GET /api/backups': { ok: true, backupsCount: 2, lastBackupAt: '2026-06-01 10:00', backups: [], intervalMs: 300000, keepMax: 10 },
    'GET /api/quotes/search': { ok: true, count: 2, earliest: { quoteNo: '#3', ts: '2026-06-01' }, latest: { quoteNo: '#9', ts: '2026-06-02' }, hits: [{ quoteNo: '#3', ts: '2026-06-01', excerpt: '测试必须全绿' }] },
    'POST /api/playbook/cheatsheet': { ok: true, count: 1, prompt: '【外部活作弊单】1. 诱人错路：无脑重启', items: [{ id: 'ace-1', source: 'ace_playbook', temptingTrap: '无脑重启', action: '先复现再定位', helpfulCount: 2, harmfulCount: 0 }] },
  };
  const fakeFetch = async (input, init) => {
    const url = String(input);
    const method = String((init && init.method) || 'GET').toUpperCase();
    calls.push(`${method} ${url}`);
    const key = `${method} ${url.split('?')[0]}`;
    const found = ROUTES[key];
    const text = JSON.stringify(found === undefined ? { ok: false, error: 'not_stubbed' } : found);
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => JSON.parse(text), text: async () => text };
  };

  const errors = [];
  const onRejection = (e) => errors.push(String((e && e.message) || e));
  process.on('unhandledRejection', onRejection);
  t.after(() => process.off('unhandledRejection', onRejection));

  const sandbox = {
    console, document: { getElementById: byId, createElement: (tag) => makeEl(`el-${tag}`), activeElement: null, execCommand: () => true, querySelector: () => null, addEventListener() {} },
    navigator: { clipboard: { writeText: async () => {} } }, prompt: () => '这里答偏了', confirm: () => true,
    setInterval: () => 0, clearInterval: () => {}, setTimeout, clearTimeout, fetch: fakeFetch,
    FileReader: class { readAsText() {} }, URL: { createObjectURL: () => 'blob:x' }, Blob: class {},
  };
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  const run = (code) => vm.runInContext(code, ctx);
  run(script); // 等价于浏览器打开页面：顶层立即执行 syncStatus / checkAuth / loadTraces / loadAgents 等
  await delay(40);

  // ① 初始化：状态栏被真实填充（证明 syncStatus 跑通且没抛）
  assert.match(byId('statusTip').textContent, /已记住 1 条你的要求/, `初始化必须真的把状态写进状态栏（实际：${byId('statusTip').textContent}）`);
  assert.ok(calls.includes('GET /api/status'), '初始化必须拉 /api/status');

  // ② 切抽屉：dossierDrawer 打开并自动拉档案 / 模板 / 短链 / 备份 / 今日用量
  run("toggleDrawer('dossierDrawer')");
  assert.equal(byId('dossierDrawer').classList.contains('open'), true, '点「📖 项目干过啥」抽屉必须真的打开');
  await delay(60);
  assert.ok(calls.includes('GET /api/quota'), '打开抽屉必须真的拉 GET /api/quota');
  assert.match(byId('dossierBody').innerHTML, /NewType 外置透明行为矫正笼子/, '必须真的把项目档案渲染出来');
  assert.match(byId('dossierBody').innerHTML, /每日请求 \/ Token 用量配额熔断/, '能力清单里必须摊出配额这一条');
  assert.match(byId('quotaInfo').innerHTML, /今日已发生 <b>4<\/b> 次请求/, `配额区必须摊出今日请求数（实际：${byId('quotaInfo').innerHTML}）`);
  assert.match(byId('quotaInfo').innerHTML, /2000<\/b> Token/, '配额区必须摊出今日 Token 用量');
  assert.match(byId('quotaInfo').innerHTML, /50 次请求/, '配额区必须摊出用户自设的上限');
  assert.match(byId('quotaBox').innerHTML, /每天最多几次请求/, '抽屉里必须有配额设置入口（两个输入框 + 保存按钮）');
  for (const s of [byId('quotaBox').innerHTML, byId('quotaInfo').innerHTML]) {
    assert.ok(!/[¥€£]|金额|单价|价格|\$\s*[0-9]|money|cost/i.test(s), `配额区绝不许出现任何货币符号/金额字样：${s.slice(0, 120)}`);
  }
  assert.match(byId('modeTplBox').innerHTML, /真实通过率 80%/, 'Mode 模板区也要真的渲染');
  assert.match(byId('backupBox').innerHTML, /最安全定时备份区/, '备份区必须真的渲染出来');
  assert.match(byId('backupInfo').innerHTML, /已安全备份 <b>2<\/b> 份/, '备份区必须真的摊出备份份数与时间');

  // ③ 点「📋 生成活作弊单」
  byId('cheatQ').value = '服务挂了报错';
  run('makeCheatsheet()');
  await delay(40);
  assert.match(byId('cheatOut').innerHTML, /诱人错路/, '活作弊单必须真的渲染出来');
  assert.match(byId('cheatOut').innerHTML, /无脑重启/);
  run('copyCheatsheet()'); // 一键复制：剪贴板桩也要零异常
  await delay(20);

  // ④ 点「🔍 查我说过的原话」
  byId('quoteQ').value = '测试';
  run('searchQuotes()');
  await delay(40);
  assert.match(byId('quoteResult').innerHTML, /最早在第 #3 条提过/, '查原话必须真的给出条目编号');
  assert.match(byId('quoteResult').innerHTML, /最近在第 #9 条提过/);

  // ⑤ 再点一次「加载项目档案」+ 存配额上限
  run('loadDossier()');
  await delay(40);
  assert.match(byId('dossierBody').innerHTML, /接口报错排障/, '思维回路也要真的渲染');
  byId('quotaMaxReq').value = '5';
  byId('quotaMaxTok').value = '100';
  run('saveQuota()');
  await delay(40);
  assert.ok(calls.includes('POST /api/quota'), '存配额上限必须真的 POST /api/quota');
  assert.match(byId('quotaTip').textContent, /已存/, `存完必须给可信反馈（实际：${byId('quotaTip').textContent}）`);

  // ⑥ 零运行时异常：初始化与全部交互一个未处理拒绝都不许有
  assert.deepEqual(errors, [], `前端交互绝不许有运行时异常：${errors.join(' | ')}`);
});
