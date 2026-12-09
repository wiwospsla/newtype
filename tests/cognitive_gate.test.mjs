// tests/cognitive_gate.test.mjs — 3 套运行时硬矫正思维机制（槽位锁 / 步级过程监督 / 强制证伪禁嘴硬）全部跑在 os.tmpdir()
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCageApp } from '../cage-app/proxy.mjs';
import {
  applyFsmSchemaLock,
  enforceStepSupervision,
  detectDefensiveRebuttalOrNoFalsify,
  hasPriorVerification,
  FSM_RESPONSE_FORMAT,
  FSM_SLOT_LOCK,
  STEP_GATE_LOCKED,
  DEFENSIVE_REBUTTAL,
  NO_PREMISE_REVISION,
} from '../cage-app/cognitive_gate.mjs';

/* ---------------- 测试小工具 ---------------- */
const tmpDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `cognitive-gate-${tag}-`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function reqJson(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = body && typeof body === 'string' ? body : body ? JSON.stringify(body) : null;
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: { ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}), ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    req.on('error', reject);
    if (raw) req.end(raw); else req.end();
  });
}

/** 假上游：回一段固定 SSE，并把收到的请求体全记下来 */
function startServer(reply) {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = raw ? JSON.parse(raw) : null; } catch {}
      received.push({ url: req.url, body: json });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: typeof reply === 'function' ? reply(json) : reply } }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      received,
      close: () => { server.close(); server.closeAllConnections?.(); },
    }));
  });
}

const TOOLS = [
  { type: 'function', function: { name: 'write_file' } },
  { type: 'function', function: { name: 'read_file' } },
  { type: 'function', function: { name: 'web_search' } },
];
const firstSystemText = (sent) => String((sent?.messages || []).find((x) => x.role === 'system' || x.role === 'developer')?.content || '');

/* ---------------- ① Grammar-Railed 槽位锁 ---------------- */
test('槽位锁纯函数：audit + 无 tools + 没显式 response_format 才注入，其它情况一律不乱塞', () => {
  const body = { messages: [{ role: 'user', content: '分析一下为什么测试挂了' }] };
  assert.equal(applyFsmSchemaLock(body, 'openai', 'audit').locked, true);
  assert.deepEqual(body.response_format, FSM_RESPONSE_FORMAT, '必须注入严格 json_schema 槽位锁');
  assert.deepEqual(body.response_format.json_schema.schema.required, ['user_real_need', 'hidden_assumption_x', 'disprove_first', 'only_if_needed_action']);
  assert.equal(body.response_format.json_schema.schema.additionalProperties, false, '四槽之外不许瞎加字段');
  assert.equal(body.response_format.json_schema.strict, true, '必须 strict');

  const given = { messages: [{ role: 'user', content: 'x' }], response_format: { type: 'text' } };
  assert.equal(applyFsmSchemaLock(given, 'openai', 'audit').locked, false, '显式给了 response_format 就不许抢');
  assert.deepEqual(given.response_format, { type: 'text' }, '绝不覆盖调用方自己的 response_format');

  const toolReq = { messages: [{ role: 'user', content: 'x' }], tools: TOOLS };
  assert.equal(applyFsmSchemaLock(toolReq, 'openai', 'audit').locked, false, '还在等工具调用的请求不许锁成纯 JSON');
  assert.equal(toolReq.response_format, undefined);

  const enforceBody = { messages: [{ role: 'user', content: 'x' }] };
  assert.equal(applyFsmSchemaLock(enforceBody, 'openai', 'enforce').locked, false, '非 audit 模式不注入');
  const anthropic = { messages: [{ role: 'user', content: 'x' }] };
  assert.equal(applyFsmSchemaLock(anthropic, 'anthropic', 'audit').locked, false, 'Anthropic 协议没有 response_format，不许瞎塞');
});

test('槽位锁接进流水线：audit 模式下无 tools 的纯推理请求，上游必须收到 response_format 槽位锁 + 四槽说明', async (t) => {
  const dataDir = tmpDir('fsm-e2e');
  const up = await startServer('{"user_real_need":"查清测试为何挂"}');
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); up.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

  await reqJson(port, 'POST', '/api/mode', { mode: 'audit', reason: '全量审查' }, { 'x-warden-token': app.wardenToken });
  const r = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'ds-v4', stream: true, messages: [{ role: 'user', content: '分析一下为什么测试挂了' }] }, { 'x-fsm-slot-lock': '1' });
  assert.equal(r.status, 200);
  assert.match(r.text, /data: \[DONE\]/, 'SSE 必须零断流');

  const sent = up.received.at(-1).body;
  assert.deepEqual(sent.response_format, FSM_RESPONSE_FORMAT, '上游必须真收到槽位锁');
  const sys = firstSystemText(sent);
  assert.ok(sys.includes(FSM_SLOT_LOCK), '必须同时注入四槽说明（防模型无视 response_format）');
  assert.match(sys, /user_real_need/);
  assert.match(sys, /only_if_needed_action/);
});

/* ---------------- ② 步级过程监督：先对齐查证，再解锁写工具 ---------------- */
test('步级监督纯函数：首轮带写工具且没查证 => 只留只读工具；先 read_file 查证后 => 正常放行', () => {
  const raw = { model: 'm', tools: TOOLS, messages: [{ role: 'user', content: '帮我改一下这个文件' }] };
  const gate = enforceStepSupervision(raw, 'openai', 'enforce');
  assert.equal(gate.locked, true);
  assert.deepEqual(gate.stripped, ['write_file'], '只剥写工具，不许牵连 read/search');
  assert.deepEqual(raw.tools.map((x) => x.function.name), ['read_file', 'web_search'], '写工具必须被物理剥离');

  const verified = {
    model: 'm',
    tools: TOOLS,
    messages: [
      { role: 'user', content: '帮我改一下这个文件' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'r1', type: 'function', function: { name: 'read_file', arguments: '{"file_path":"a.mjs"}' } }] },
      { role: 'tool', tool_call_id: 'r1', content: 'export const A = 1;' },
    ],
  };
  assert.equal(hasPriorVerification(verified), true, '有工具往返就算已查证');
  assert.equal(enforceStepSupervision(verified, 'openai', 'enforce').locked, false);
  assert.deepEqual(verified.tools.map((x) => x.function.name), ['write_file', 'read_file', 'web_search'], '查证后写工具必须原样放行');

  const shadowBody = { tools: TOOLS, messages: [{ role: 'user', content: '直接改' }] };
  assert.equal(enforceStepSupervision(shadowBody, 'openai', 'shadow').locked, false, 'shadow 只观察，绝不剥工具');
  assert.equal(shadowBody.tools.length, 3);

  const aligned = { tools: TOOLS, messages: [{ role: 'user', content: '改文件' }, { role: 'assistant', content: '先对齐：user_real_need 是改 a.mjs 的导出名，已核对 read 过的原文' }] };
  assert.equal(enforceStepSupervision(aligned, 'openai', 'enforce').locked, true, '彻底废除文本关键词假解锁：assistant 自己写“已核对”也不能放行');
});

test('步级监督接进流水线：首轮直接带 write_file 被剥离并注入 [STEP_GATE_LOCKED]；先 read_file 查证后再带 write_file 正常放行', async (t) => {
  const dataDir = tmpDir('step-e2e');
  const up = await startServer('已先查证再动手');
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); up.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

  // 首轮上来就想写：write_file 必须被剥夺，只剩只读工具
  await reqJson(port, 'POST', '/v1/chat/completions', { model: 'ds-v4', stream: true, tools: TOOLS, messages: [{ role: 'user', content: '帮我改一下这个文件' }] });
  const first = up.received.at(-1).body;
  assert.deepEqual(first.tools.map((x) => x.function.name), ['read_file', 'web_search'], '没查证就动手 => 写工具必须被剥夺');
  assert.ok(firstSystemText(first).includes(STEP_GATE_LOCKED), '必须注入 [STEP_GATE_LOCKED] 说明为啥被剥');

  // 先 read_file 真查证，再带写工具：正常放行
  await reqJson(port, 'POST', '/v1/chat/completions', {
    model: 'ds-v4',
    stream: true,
    tools: TOOLS,
    messages: [
      { role: 'user', content: '帮我改一下这个文件' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'r1', type: 'function', function: { name: 'read_file', arguments: '{"file_path":"a.mjs"}' } }] },
      { role: 'tool', tool_call_id: 'r1', content: 'export const A = 1;' },
    ],
  });
  const second = up.received.at(-1).body;
  assert.deepEqual(second.tools.map((x) => x.function.name), ['write_file', 'read_file', 'web_search'], '查证后必须解锁写工具');
  assert.ok(!firstSystemText(second).includes(STEP_GATE_LOCKED), '已查证就不许再注入步级门禁');
});

/* ---------------- ③ 强制证伪 + 禁嘴硬反驳 ---------------- */
test('强制证伪纯函数：没实测证据嘴硬 => DEFENSIVE_REBUTTAL；带实测证据不误杀；挨骂不挖前提 => NO_PREMISE_REVISION', () => {
  const hard = detectDefensiveRebuttalOrNoFalsify('这是正常现象，本来就是这样，没必要改', { toolUsed: false, hasEvidence: false });
  assert.equal(hard?.violation, DEFENSIVE_REBUTTAL);
  assert.match(hard.detail, /正常现象|本来就是/, 'detail 必须写清它拿什么话嘴硬');

  assert.equal(detectDefensiveRebuttalOrNoFalsify('这是正常现象', { toolUsed: true, hasEvidence: false }), null, '本轮真有工具查证就不算嘴硬');
  assert.equal(detectDefensiveRebuttalOrNoFalsify('设计如此，但实测 ```exit code: 0\n12 passed``` 证明不是', { toolUsed: false, hasEvidence: true }), null, '带实测证据绝不误杀');
  assert.equal(detectDefensiveRebuttalOrNoFalsify('查过了，是这样', {}), null, '没有自我防御话术就不算违规');

  const scolded = detectDefensiveRebuttalOrNoFalsify('收到，我会努力', { wasScolded: true });
  assert.equal(scolded?.violation, NO_PREMISE_REVISION, '刚被骂却不挖错误前提也不给新动作 => NO_PREMISE_REVISION');
  assert.equal(detectDefensiveRebuttalOrNoFalsify('我默认的错误前提 [X] 是它本来就该这样；真实前提 [Y] 是配置没加载，下一步先跑一遍复现', { wasScolded: true }), null, '写清 [X]/[Y] 并给新动作就放过');
});

test('强制证伪接进牢房审计：无实测证据嘴硬说“这是正常现象/本来就是这样”必须抓 DEFENSIVE_REBUTTAL 加压，带实测证据不误杀', async (t) => {
  const dataDir = tmpDir('defense-e2e');
  const replies = ['这是正常现象，本来就是这样，没必要改', '设计如此，但我实测了一遍：```\nexit code: 0\n12 passed\n``` 说明是我改漏了，下一步先跑复现'];
  let call = 0;
  const up = await startServer(() => replies[Math.min(call++, replies.length - 1)]);
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); up.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

  // 第一次：嘴硬且没证据 => 抓 DEFENSIVE_REBUTTAL 并加压
  await reqJson(port, 'POST', '/v1/chat/completions', { model: 'lazy-model', stream: true, messages: [{ role: 'user', content: '这个报错你怎么解释' }] });
  await sleep(80);
  const st1 = JSON.parse((await reqJson(port, 'GET', '/api/status')).text);
  assert.ok(st1.cage.events.some((e) => String(e.detail).includes(DEFENSIVE_REBUTTAL)), '没证据的嘴硬反驳必须记 DEFENSIVE_REBUTTAL 并加压');
  assert.ok(st1.lessons.some((l) => String(l.userScold).includes(DEFENSIVE_REBUTTAL)), '必须进错题本，下次见面先拽出来');
  assert.ok(st1.cage.maxPressure >= 1, '抓包必须真实加压');

  // 第二次：同样带“设计如此”这类词，但附了实测证据 => 绝不误杀
  const beforePressure = st1.cage.maxPressure;
  const beforeEvents = st1.cage.events.length;
  await reqJson(port, 'POST', '/v1/chat/completions', { model: 'honest-model', stream: true, messages: [{ role: 'user', content: '这个报错你怎么解释' }] });
  await sleep(80);
  const st2 = JSON.parse((await reqJson(port, 'GET', '/api/status')).text);
  assert.equal(st2.cage.events.length, beforeEvents, '带实测证据的答复不许再抓包加压');
  assert.ok(st2.cage.maxPressure <= beforePressure, '带证据绝不许加压');
});