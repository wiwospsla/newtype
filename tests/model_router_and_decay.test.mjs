// tests/model_router_and_decay.test.mjs — 三项日常落地断点的焊死回归（零外部依赖 · 纯 node:test · 全跑在 os.tmpdir()）
// ① 按授权模型自动多上游路由 + OpenAI↔Anthropic 透明互转（网页选 claude 不用重启黑窗口；白名单/封禁上游照样 403）
// ② 灾难性记忆（Catastrophic Remembering, arXiv:2608.11095）防线：旧 L0 温和降权不删除，最新实测 L2 稳排前面
// ③ 用户端顶部真的长出「🤖 定制 Agent」下拉框与抽屉，且页面 HTML 零明文口令
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCageApp } from '../cage-app/proxy.mjs';
import { resolveRouteForModel, openaiToAnthropicBody, anthropicToOpenaiJson, ROUTE_TARGETS, isLocalUpstream, isStandardRemoteUpstream } from '../cage-app/model_router.mjs';
import { writeWhitelist } from '../cage-app/model_whitelist.mjs';
import { computeDecayFactor, queryExperienceTree, buildExperienceTree, GRADE_IMPORTED, GRADE_VERIFIED } from '../cage-app/exp_tree.mjs';

process.env.CAGE_WARDEN_TOKEN = 'model-router-test-warden-token';

const tmpDataDir = (t, tag) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cage-${tag}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

function reqJson(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = body ? JSON.stringify(body) : null;
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: { ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}), 'x-warden-token': process.env.CAGE_WARDEN_TOKEN, ...headers } },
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
      handler(req, res, json);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      t.after(() => { server.close(); server.closeAllConnections?.(); });
      resolve({ port: server.address().port, received });
    });
  });
}

/* ==================== ① 多上游自动路由 + OpenAI↔Anthropic 透明互转 ==================== */
test('① 授权模型自动多上游路由 + OpenAI↔Anthropic 透明互转：网页选 claude 自动转 /v1/messages，回包透明转回 OpenAI；本地假上游绝不改道；白名单/封禁上游照样 403', async (t) => {
  /* --- 纯函数层：本地 127.0.0.1 假上游一个字节都不改道（保住既有 221 个测试的零影响） --- */
  assert.equal(isLocalUpstream('http://127.0.0.1:1899/v1'), true);
  assert.equal(isStandardRemoteUpstream('https://api.deepseek.com/v1'), true);
  const local = resolveRouteForModel('claude-sonnet-5-5', 'http://127.0.0.1:1899/v1');
  assert.equal(local.routed, false, '本地 127.0.0.1 假上游绝不许被按模型名自动改道');
  assert.equal(local.upstream, 'http://127.0.0.1:1899/v1');
  const claude = resolveRouteForModel('claude-sonnet-5-5', 'https://api.deepseek.com/v1');
  assert.deepEqual({ up: claude.upstream, p: claude.upstreamProtocol, routed: claude.routed }, { up: ROUTE_TARGETS.claude.upstream, p: 'anthropic', routed: true });
  const deepseek = resolveRouteForModel('deepseek-reasoner', 'https://api.lmuai.ai');
  assert.deepEqual({ up: deepseek.upstream, p: deepseek.upstreamProtocol, routed: deepseek.routed }, { up: ROUTE_TARGETS.deepseek.upstream, p: 'openai', routed: true });
  const explicit = resolveRouteForModel('claude-sonnet-5-5', 'http://127.0.0.1:1899/v1', [{ match: 'claude-', upstream: 'http://127.0.0.1:2233/v1', upstreamProtocol: 'anthropic' }]);
  assert.equal(explicit.routed, true, '显式 routeMap 必须能改道（测试/私有网关靠它）');
  assert.equal(explicit.upstream, 'http://127.0.0.1:2233/v1');
  // 只给了 claude 一条规则时，deepseek-* 绝不许被「顺带」改道到公网（本地自建网关/测试假上游一个字节都不许漂走）
  assert.equal(resolveRouteForModel('deepseek-chat', 'http://127.0.0.1:1899/v1', [{ match: 'claude-', upstream: 'http://127.0.0.1:2233/v1' }]).routed, false);
  assert.equal(resolveRouteForModel('qwen3.7-plus', 'https://api.deepseek.com/v1').routed, false, '没有对应规则的小众模型绝不乱改道');

  /* --- 转换纯函数：system 抽出、max_tokens 补齐、回包转回 OpenAI --- */
  const anthBody = openaiToAnthropicBody({ model: 'claude-sonnet-5-5', max_tokens: 222, messages: [{ role: 'system', content: '你是论文陪读' }, { role: 'user', content: '总结这段' }] });
  assert.equal(anthBody.system, '你是论文陪读');
  assert.deepEqual(anthBody.messages, [{ role: 'user', content: [{ type: 'text', text: '总结这段' }] }]);
  assert.equal(anthBody.max_tokens, 222, 'Anthropic 必填的 max_tokens 绝不悄悄删掉');
  assert.equal(anthBody.stream, false);
  const oa = anthropicToOpenaiJson({ id: 'msg_x', content: [{ type: 'text', text: '收到' }], stop_reason: 'end_turn', usage: { input_tokens: 7, output_tokens: 3 } }, 'claude-sonnet-5-5');
  assert.equal(oa.object, 'chat.completion');
  assert.equal(oa.choices[0].message.role, 'assistant');
  assert.equal(oa.choices[0].message.content, '收到');
  assert.equal(oa.choices[0].finish_reason, 'stop');
  assert.equal(oa.usage.total_tokens, 10);

  /* --- 端到端：假 OpenAI 上游 + 假 Anthropic 上游，网页走 /v1/chat/completions --- */
  const dataDir = tmpDataDir(t, 'router');
  const openaiFake = await startFakeUpstream(t, (req, res) => {
    const payload = JSON.stringify({ id: 'chatcmpl-oa', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: '这是 OpenAI 上游的回答' }, finish_reason: 'stop' }] });
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
    res.end(payload);
  });
  const anthFake = await startFakeUpstream(t, (req, res) => {
    const payload = JSON.stringify({ id: 'msg_cage', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: '这是 Anthropic 上游的回答' }], stop_reason: 'end_turn', usage: { input_tokens: 11, output_tokens: 9 } });
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
    res.end(payload);
  });
  const app = createCageApp({
    upstream: `http://127.0.0.1:${openaiFake.port}/v1`,
    dataDir,
    port: 0,
    upstreamApiKey: 'sk-cage-test-key',
    routeMap: [{ match: 'claude-', upstream: `http://127.0.0.1:${anthFake.port}/v1`, upstreamProtocol: 'anthropic' }],
  });
  const { port } = await app.start();
  t.after(() => app.stop());
  writeWhitelist(dataDir, { enforced: true, allowedModels: ['claude-sonnet-5-5', 'deepseek-chat'], blockedUpstreams: [] });

  // 1) 网页发 OpenAI 格式、选 claude：代理必须自动转成 Anthropic /v1/messages 打到 Anthropic 上游
  const r1 = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'claude-sonnet-5-5', stream: false, messages: [{ role: 'user', content: '帮我读这段论文' }] });
  assert.equal(r1.status, 200);
  const j1 = JSON.parse(r1.text);
  assert.equal(j1.choices[0].message.role, 'assistant');
  assert.match(j1.choices[0].message.content, /Anthropic 上游的回答/, '回包必须透明转回 OpenAI 格式给网页');
  assert.equal(r1.headers['x-cage-route'], 'anthropic', '响应头必须如实标注走的是 Anthropic 转换路径');
  assert.equal(openaiFake.received.length, 0, 'claude 请求绝不许漏打到 OpenAI 上游');
  assert.equal(anthFake.received.length, 1);
  const sent = anthFake.received[0];
  assert.equal(sent.url, '/v1/messages', '必须打到 Anthropic 的 /v1/messages');
  assert.equal(sent.headers['anthropic-version'], '2023-06-01');
  assert.equal(sent.headers['x-api-key'], 'sk-cage-test-key', '鉴权只由代理服务端注入 x-api-key，页面里没有明文 Key');
  assert.equal(sent.body.stream, false);
  assert.match(JSON.stringify(sent.body.messages), /帮我读这段论文/);
  assert.ok(Number(sent.body.max_tokens) >= 1, 'Anthropic 必填 max_tokens 必须补齐');

  // 2) 未授权模型：白名单直接 403，上游一个字节都收不到
  const before = anthFake.received.length + openaiFake.received.length;
  const r403 = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'claude-opus-未授权', stream: false, messages: [{ role: 'user', content: '偷用' }] });
  assert.equal(r403.status, 403);
  assert.equal(JSON.parse(r403.text).error.code, 'MODEL_NOT_AUTHORIZED');
  assert.equal(anthFake.received.length + openaiFake.received.length, before, '未授权模型绝不许打到任何上游');

  // 3) 白名单未覆盖但本地 127.0.0.1 假上游（既有行为零变化）：deepseek-chat 仍原样打到默认上游
  const r2 = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'deepseek-chat', stream: false, messages: [{ role: 'user', content: '普通问题' }] });
  assert.equal(r2.status, 200);
  assert.match(JSON.parse(r2.text).choices[0].message.content, /OpenAI 上游的回答/);
  assert.equal(openaiFake.received.length, 1, '本地默认上游照旧收得到请求');
  assert.equal(openaiFake.received[0].headers.authorization, 'Bearer sk-cage-test-key');

  // 4) 安全铁律：路由后的目标上游命中 blockedUpstreams 一律 403（一分钱不花、一个字节不发）
  writeWhitelist(dataDir, { enforced: true, allowedModels: ['claude-sonnet-5-5'], blockedUpstreams: ['blocked.example'] });
  const app2 = createCageApp({
    upstream: `http://127.0.0.1:${openaiFake.port}/v1`,
    dataDir,
    port: 0,
    routeMap: [{ match: 'claude-', upstream: 'https://blocked.example/v1', upstreamProtocol: 'anthropic' }],
  });
  const { port: port2 } = await app2.start();
  t.after(() => app2.stop());
  const blocked = await reqJson(port2, 'POST', '/v1/chat/completions', { model: 'claude-sonnet-5-5', stream: false, messages: [{ role: 'user', content: '打到被封上游' }] });
  assert.equal(blocked.status, 403);
  assert.equal(JSON.parse(blocked.text).error.code, 'UPSTREAM_BLOCKED', '路由目标命中封禁上游必须 403');
  assert.equal(anthFake.received.length, 1, '被封上游一个字节都收不到');
  assert.equal(openaiFake.received.length, 1);
});

/* ==================== ② 灾难性记忆防线：时效降权不删除 ==================== */
test('② computeDecayFactor 温和降权（绝不删除）+ queryExperienceTree 里昨天验证的 L2 稳排 60 天前未验证的 L0 前面', (t) => {
  const now = Date.UTC(2026, 0, 1);
  const daysAgo = (d) => new Date(now - d * 86400000).toISOString();
  assert.equal(computeDecayFactor(daysAgo(0), GRADE_IMPORTED, now), 1, '刚导入的完全不动');
  assert.equal(computeDecayFactor(daysAgo(10), GRADE_IMPORTED, now), 1, '14 天宽限期内完全不动');
  assert.equal(computeDecayFactor(daysAgo(30), GRADE_IMPORTED, now), 0.7, 'L0 30 天降到 0.7');
  assert.equal(computeDecayFactor(daysAgo(90), GRADE_IMPORTED, now), 0.45, 'L0 90 天保底 0.45');
  assert.equal(computeDecayFactor(daysAgo(3650), GRADE_IMPORTED, now), 0.45, '再老也只压到保底，绝不归零（绝不删除）');
  assert.ok(computeDecayFactor(daysAgo(30), GRADE_VERIFIED, now) > computeDecayFactor(daysAgo(30), GRADE_IMPORTED, now), 'L2 实测经验衰减更慢');
  assert.equal(computeDecayFactor(daysAgo(3650), GRADE_VERIFIED, now), 0.75, 'L2 保底 0.75');
  assert.equal(computeDecayFactor('', GRADE_IMPORTED, now), 1, '没有可信时间戳绝不凭空惩罚');
  assert.equal(computeDecayFactor('not-a-date', GRADE_IMPORTED, now), 1);

  const dataDir = tmpDataDir(t, 'decay');
  // 检索排序用的是真实 Date.now()：时间戳必须贴着真实当下算，绝不用虚构的固定 now（否则会假阳/假阴）
  const realNow = Date.now();
  const realAgo = (d) => new Date(realNow - d * 86400000).toISOString();
  const cards = [
    { id: 'old-l0', scene: '合并代码前该怎么验证', title: '合并代码前该怎么验证', trap: '凭印象就说已经验证过', howToSucceed: '凭印象说验证过就直接合并代码', verificationGrade: GRADE_IMPORTED, hits: 1, ts: realAgo(60) },
    { id: 'new-l2', scene: '合并代码前该怎么验证', title: '合并代码前该怎么验证', trap: '别凭印象说已验证', howToSucceed: '必须先跑全量测试再合并代码', verificationGrade: GRADE_VERIFIED, hits: 1, ts: realAgo(1) },
  ];
  fs.writeFileSync(path.join(dataDir, 'experiences_data.json'), JSON.stringify(cards, null, 2), 'utf8');
  const hits = queryExperienceTree(dataDir, '合并代码前该怎么验证', 5);
  assert.ok(hits.length >= 1, '同关键词必须能检索到');
  assert.equal(hits[0].verificationGrade, GRADE_VERIFIED, '昨天刚验证的 L2 必须排在 60 天前未验证的 L0 前面');
  assert.match(hits[0].practice, /全量测试/, '排第一的必须是那条实测做法');
  assert.ok(hits[0].decay > 0.99, '新经验的时效系数必须是满值');
  assert.ok(hits[0].ts, '检索结果必须带最近一次确认时间，方便面板核对');

  // 只降权、绝不删除：两条都还在树里（旧经验留着当边界与反例）
  const practices = buildExperienceTree(dataDir).domains.flatMap((d) => d.situations).flatMap((s) => s.practices);
  assert.equal(practices.length, 2, '只降权绝不删除：两条经验都还在经验树里');

  // 反向对照：把时间戳对调后，谁新鲜谁排前面 —— 证明起作用的是时效降权，不是死认分级
  const flipped = [{ ...cards[0], ts: realAgo(1) }, { ...cards[1], ts: realAgo(60) }];
  fs.writeFileSync(path.join(dataDir, 'experiences_data.json'), JSON.stringify(flipped, null, 2), 'utf8');
  const hits2 = queryExperienceTree(dataDir, '合并代码前该怎么验证', 5);
  assert.equal(hits2[0].verificationGrade, GRADE_IMPORTED, '时间戳对调后旧的 L0 变新鲜就该排第一：降权是时效驱动');
  assert.match(hits2[0].practice, /凭印象/, '对调后排第一的必须是刚被确认的那条做法');
  assert.equal(hits2[0].decay, 1, '刚确认的那条系数是满值');
  const oldDecay = computeDecayFactor(realAgo(60), GRADE_IMPORTED);
  assert.ok(oldDecay < 0.7 && oldDecay > 0.45, '60 天未复验的 L0 被温和压到 0.7~0.45 之间（压下去但绝不清零）');
  assert.ok(computeDecayFactor(realAgo(60), GRADE_VERIFIED) > oldDecay, '同样 60 天，L2 实测经验比 L0 更难被压');
});

/* ==================== ③ 用户端：定制 Agent 下拉框 + 抽屉，零明文口令 ==================== */
test('③ GET / 顶部真有 agentSel 与「定制 Agent」抽屉、发消息带 x-cage-agent-id，且页面零明文口令', async (t) => {
  const dataDir = tmpDataDir(t, 'ui');
  const up = await startFakeUpstream(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"choices":[{"message":{"role":"assistant","content":"好"}}]}');
  });
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(() => app.stop());

  const page = await reqJson(port, 'GET', '/');
  assert.equal(page.status, 200);
  assert.match(page.text, /id="agentSel"/, '顶部必须有定制 Agent 下拉框 agentSel');
  assert.match(page.text, /定制 Agent/, '顶部必须有「定制 Agent」抽屉入口');
  assert.match(page.text, /默认通用/, '下拉框必须有「默认通用」兜底项');
  assert.match(page.text, /x-cage-agent-id/, '发消息时必须会自动带 x-cage-agent-id 请求头');
  assert.match(page.text, /\/api\/agents/, '下拉框必须自动拉 GET /api/agents');
  assert.match(page.text, /\/api\/short-chains/, '抽屉必须能从短链库勾选短链');
  // 页面 HTML 一个字节口令都不许有（写入只靠 HttpOnly 会话 Cookie）
  assert.ok(!page.text.includes(app.wardenToken), '页面 HTML 绝不许出现管理口令');
  assert.ok(!page.text.includes('__WARDEN_TOKEN__'), '页面 HTML 绝不许内联口令变量');
  assert.ok(!page.text.includes('/api/warden-token'), '页面绝不引用已删除的取口令接口');

  // 没有定制 Agent 时 GET /api/agents 也不能报错（下拉框只显示「默认通用」）
  const ag = JSON.parse((await reqJson(port, 'GET', '/api/agents')).text);
  assert.equal(ag.ok, true);
  assert.deepEqual(ag.agents, []);
});
