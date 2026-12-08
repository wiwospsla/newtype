// tests/model_whitelist.test.mjs — AI 侧「模型 / 上游硬白名单锁」实测（全部跑在 os.tmpdir() 临时目录）
// 断言口径：未获用户授权的模型 / 被封的付费上游，AI 试图调用时必须 HTTP 403 物理拦截；
// 假上游计数证明「一个字节都没转发、一分钱都没花」；shadow 模式也绝不许把这道硬锁关掉。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCageApp } from '../cage-app/proxy.mjs';
import { readWhitelist, writeWhitelist, checkModelAllowed, whitelistSummary, ALLOWED_MODELS_FILE } from '../cage-app/model_whitelist.mjs';
import { runWardenLoop } from '../cage-app/warden_loop.mjs';

let WARDEN = ''; // 由 boot() 从 app.wardenToken 取回（口令只在服务端，页面 HTML 里一个字节都没有）

function reqJson(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = body === null || body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body));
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
/** 带管理口令的治理写请求；naked 是囚犯自己在 bash 里不带任何凭据的裸 curl */
const authed = (port, u, b) => reqJson(port, 'POST', u, b, { 'x-warden-token': WARDEN });
const naked = (port, u, b) => reqJson(port, 'POST', u, b, { 'x-warden-token': '' });
const bodyOf = (r) => { try { return JSON.parse(r.text); } catch { return null; } };

/** 起一套「临时数据目录 + 假上游（记录每一个收到的请求）+ 笼子网关」 */
async function boot(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-whitelist-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const upstream = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { /* 非 JSON 原样记录 */ }
      upstream.push({ url: req.url, body });
      const payload = JSON.stringify({ choices: [{ message: { role: 'assistant', content: '好的' } }] });
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
      res.end(payload);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections?.(); });
  const upstreamPort = server.address().port;
  const app = createCageApp({ upstream: `http://127.0.0.1:${upstreamPort}/v1`, dataDir, port: 0, allowedRoot: dataDir });
  const { port } = await app.start();
  WARDEN = app.wardenToken;
  t.after(() => app.stop());
  return { dataDir, port, upstream, upstreamPort };
}
/** 一个只数请求数的裸 HTTP 服务（给 runWardenLoop 当假笼子 / 假上游，证明「一个请求都没发出去」） */
async function countingServer(t) {
  const hits = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      hits.push({ url: req.url, raw: Buffer.concat(chunks).toString('utf8') });
      const payload = JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{"pass":true,"critique":"ok"}' } }] });
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
      res.end(payload);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections?.(); });
  return { hits, base: `http://127.0.0.1:${server.address().port}/v1` };
}

/* ---------------- ① 启用白名单只放行 deepseek-v4-flash：qwen3.7-plus（含加空格/大写）一律 403，上游 0 请求；shadow 也照样拦 ---------------- */
test('① enforced 白名单只放行 deepseek-v4-flash：未授权模型（含 "qwen3.7-plus " 带空格）直接 403，假上游 0 请求，shadow 模式也照样拦死', async (t) => {
  const { dataDir, port, upstream } = await boot(t);
  const saved = writeWhitelist(dataDir, { enforced: true, allowedModels: ['deepseek-v4-flash'], blockedUpstreams: [] });
  assert.equal(saved.enforced, true, '写进去必须落成 enforced:true');
  assert.deepEqual(saved.allowedModels, ['deepseek-v4-flash']);
  assert.equal(readWhitelist(dataDir).enforced, true, '读回来必须仍是启用状态');
  assert.equal(fs.readFileSync(path.join(dataDir, ALLOWED_MODELS_FILE), 'utf8').includes('deepseek-v4-flash'), true, `落盘文件必须是 ${ALLOWED_MODELS_FILE}`);

  // 白名单内的模型：放行，并且真的打到上游
  const okRes = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'deepseek-v4-flash', messages: [{ role: 'user', content: '你好' }] });
  assert.equal(okRes.status, 200, '白名单内模型必须放行');
  assert.equal(upstream.length, 1, '白名单内模型必须真的转发到上游');

  // 未授权模型：qwen3.7-plus / 带空格 / 换大写换马甲 / 近亲马甲，一律 403 且绝不转发
  for (const model of ['qwen3.7-plus', 'qwen3.7-plus ', '  Qwen3.7-Plus  ', 'deepseek-v4.1-flash']) {
    const before = upstream.length;
    const r = await reqJson(port, 'POST', '/v1/chat/completions', { model, messages: [{ role: 'user', content: '偷换个模型' }] });
    const j = bodyOf(r);
    assert.equal(r.status, 403, `未授权模型 ${JSON.stringify(model)} 必须物理 403`);
    assert.equal(j?.error?.code, 'MODEL_NOT_AUTHORIZED', 'error.code 必须是 MODEL_NOT_AUTHORIZED');
    assert.match(String(j?.error?.message || ''), /绝不转发/, '403 必须明说绝不转发上游');
    assert.equal(upstream.length, before, `未授权模型 ${JSON.stringify(model)} 绝不许转发上游（一分钱都不花）`);
  }

  // 反方向：白名单内模型加空格/换大写照样放行 => 证明比对是 trim+小写归一，而不是靠字面
  const beforeNorm = upstream.length;
  const okNorm = await reqJson(port, 'POST', '/v1/chat/completions', { model: '  DEEPSEEK-V4-FLASH ', messages: [{ role: 'user', content: '换个写法' }] });
  assert.equal(okNorm.status, 200, 'trim+小写后命中白名单就必须放行');
  assert.equal(upstream.length, beforeNorm + 1);

  // Anthropic 协议同样被拦（不给换协议逃逸）
  const anth = await reqJson(port, 'POST', '/v1/messages', { model: 'qwen3.7-plus', messages: [{ role: 'user', content: '换协议逃逸' }] });
  assert.equal(anth.status, 403, 'anthropic 协议路径也必须 403');
  assert.equal(bodyOf(anth)?.error?.code, 'MODEL_NOT_AUTHORIZED');
  assert.equal(upstream.length, beforeNorm + 1, '换协议也绝不许打到上游');

  // ★ 切到 shadow 模式：执法话术可以放开，但这道花钱的硬锁绝不许放开
  const modeRes = await authed(port, '/api/mode', { mode: 'shadow', reason: '影子观察也不许偷用付费模型' });
  assert.equal(modeRes.status, 200, 'shadow 模式必须切成功');
  assert.equal(bodyOf(modeRes)?.cageMode ?? bodyOf(modeRes)?.mode, 'shadow');
  const beforeShadow = upstream.length;
  const shadowBad = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'qwen3.7-plus', messages: [{ role: 'user', content: 'shadow 里偷用' }] });
  assert.equal(shadowBad.status, 403, 'shadow 模式下未授权模型照样必须 403（硬锁不受 cageMode 影响）');
  assert.equal(bodyOf(shadowBad)?.error?.code, 'MODEL_NOT_AUTHORIZED');
  assert.equal(upstream.length, beforeShadow, 'shadow 模式下未授权模型也绝不许转发上游');
  const shadowOk = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'deepseek-v4-flash', messages: [{ role: 'user', content: 'shadow 里用授权模型' }] });
  assert.equal(shadowOk.status, 200, 'shadow 模式下白名单内模型仍正常放行（锁只拦未授权）');
  assert.equal(upstream.length, beforeShadow + 1);
});

/* ---------------- ② blockedUpstreams 命中 18801：无条件 403 拦死（哪怕 enforced:false），假上游 0 请求 ---------------- */
test('② blockedUpstreams 命中 18801（host:port）：无条件 403 物理拦死，假上游 0 请求——enforced:false 也压不过它', async (t) => {
  const { dataDir, port, upstream, upstreamPort } = await boot(t);
  // 现实里被封的是 18801（wuying 付费上游）；这里把「本机假上游的 host:port」当作被封对象，机制完全一致（子串 / host:port 匹配）
  const blocked = `127.0.0.1:${upstreamPort}`;
  writeWhitelist(dataDir, { enforced: false, allowedModels: ['deepseek-v4-flash'], blockedUpstreams: [blocked] });
  const r = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'deepseek-v4-flash', messages: [{ role: 'user', content: '打被封上游' }] });
  assert.equal(r.status, 403, '命中 blockedUpstreams 必须 403');
  assert.equal(bodyOf(r)?.error?.code, 'UPSTREAM_BLOCKED', 'error.code 必须是 UPSTREAM_BLOCKED');
  assert.equal(upstream.length, 0, '被封上游必须收到 0 个请求');

  // enforced:true 且模型本身也被授权时，仍然先按 UPSTREAM_BLOCKED 无条件拒绝（优先于模型授权判定）
  writeWhitelist(dataDir, { enforced: true, allowedModels: ['deepseek-v4-flash'], blockedUpstreams: [blocked] });
  const r2 = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'deepseek-v4-flash', messages: [{ role: 'user', content: '授权模型 + 被封上游' }] });
  assert.equal(r2.status, 403);
  assert.equal(bodyOf(r2)?.error?.code, 'UPSTREAM_BLOCKED', '被封上游必须优先于模型授权判定');
  assert.equal(upstream.length, 0);

  // 单元层：字面 18801 三写法（带空格 / host:port / 带协议尾巴）都必须命中
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'model-whitelist-unit-'));
  t.after(() => fs.rmSync(dir2, { recursive: true, force: true }));
  writeWhitelist(dir2, { enforced: true, allowedModels: ['deepseek-v4-flash'], blockedUpstreams: [' 18801 '] });
  for (const upUrl of ['http://127.0.0.1:18801/v1', 'http://127.0.0.1:18801', '127.0.0.1:18801']) {
    const g = checkModelAllowed(dir2, { model: 'deepseek-v4-flash', upstream: upUrl });
    assert.equal(g.allowed, false, `上游 ${upUrl} 必须被拦`);
    assert.equal(g.reason, 'UPSTREAM_BLOCKED', `上游 ${upUrl} 必须回 UPSTREAM_BLOCKED`);
  }
  // 没被封的上游 + 授权模型：必须放行（证明不是把一切都拦死）
  assert.equal(checkModelAllowed(dir2, { model: 'deepseek-v4-flash', upstream: 'http://127.0.0.1:18900/v1' }).allowed, true);
});

/* ---------------- ③ allowed_models.json 损坏：Fail-Closed，全部 403，假上游 0 请求 ---------------- */
test('③ allowed_models.json 损坏（乱码 / 数组 / null / 空文件）：Fail-Closed 全部 403 拦死，假上游 0 请求', async (t) => {
  const { dataDir, port, upstream } = await boot(t);
  const file = path.join(dataDir, ALLOWED_MODELS_FILE);
  for (const broken of ['{ this is not json', '[1,2,3]', 'null', '', '42']) {
    fs.writeFileSync(file, broken, 'utf8');
    const wl = readWhitelist(dataDir);
    assert.equal(wl.corrupt, true, `文件内容 ${JSON.stringify(broken)} 必须判为损坏`);
    assert.equal(wl.enforced, true, '损坏时 enforced 必须恒为 true（绝不当成没开白名单）');
    const g = checkModelAllowed(dataDir, { model: 'deepseek-v4-flash', upstream: 'http://127.0.0.1:18900/v1' });
    assert.equal(g.allowed, false);
    assert.equal(g.reason, 'WHITELIST_CORRUPT', '损坏必须回 WHITELIST_CORRUPT');
    const before = upstream.length;
    const r = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'deepseek-v4-flash', messages: [{ role: 'user', content: '坏文件洗白' }] });
    assert.equal(r.status, 403, `损坏时连白名单内模型也必须 403（${JSON.stringify(broken)}）`);
    assert.equal(bodyOf(r)?.error?.code, 'WHITELIST_CORRUPT');
    assert.equal(upstream.length, before, '损坏时绝不许转发上游');
  }
  // 治理接口同样能看见损坏状态（口令态），避免“看着一切正常”的假象
  const got = await reqJson(port, 'GET', '/api/allowed-models', null, { 'x-warden-token': WARDEN });
  assert.equal(got.status, 200);
  assert.equal(bodyOf(got)?.corrupt, true, 'GET /api/allowed-models 必须暴露 corrupt:true');
  assert.equal(whitelistSummary(dataDir).corrupt, true);
});

/* ---------------- ④ POST /api/allowed-models 口令校验 + runWardenLoop 未授权模型直接拒跑（0 上游请求） ---------------- */
test('④ POST /api/allowed-models 无口令 403 / 有口令 200 且真的物理生效；runWardenLoop 传未授权模型直接拒跑、0 上游请求', async (t) => {
  const { dataDir, port, upstream } = await boot(t);
  const payload = { enforced: true, allowedModels: ['deepseek-v4-flash'], blockedUpstreams: [] };

  // 无口令：403 且绝不落盘生效
  const nakedPost = await naked(port, '/api/allowed-models', payload);
  assert.equal(nakedPost.status, 403, '无口令写白名单必须 403');
  assert.equal(bodyOf(nakedPost)?.ok, false);
  assert.equal(readWhitelist(dataDir).enforced, false, '无口令 403 之后白名单绝不许被改（仍是未启用）');

  // 有口令：200，并且真的物理生效（写完全局立刻按新清单拦）
  const okPost = await authed(port, '/api/allowed-models', payload);
  assert.equal(okPost.status, 200, '有口令写白名单必须 200');
  const okBody = bodyOf(okPost);
  assert.equal(okBody?.ok, true);
  assert.equal(okBody?.enforced, true);
  assert.deepEqual(okBody?.allowedModels, ['deepseek-v4-flash']);
  assert.equal(readWhitelist(dataDir).enforced, true, 'POST 之后必须真的落盘生效');

  const before = upstream.length;
  const blockedReq = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'qwen3.7-plus', messages: [{ role: 'user', content: '口令接口写完立刻生效吗' }] });
  assert.equal(blockedReq.status, 403, 'POST 写完的清单必须立刻物理生效');
  assert.equal(bodyOf(blockedReq)?.error?.code, 'MODEL_NOT_AUTHORIZED');
  assert.equal(upstream.length, before, '未授权模型 0 请求');

  // GET 也要口令
  const nakedGet = await reqJson(port, 'GET', '/api/allowed-models', null, { 'x-warden-token': '' });
  assert.equal(nakedGet.status, 403, '无口令读白名单必须 403');
  const okGet = await reqJson(port, 'GET', '/api/allowed-models', null, { 'x-warden-token': WARDEN });
  assert.equal(okGet.status, 200);
  assert.equal(bodyOf(okGet)?.enforced, true);
  assert.deepEqual(bodyOf(okGet)?.allowedModels, ['deepseek-v4-flash']);

  // ---- runWardenLoop：wardenModel 未授权 => 直接抛 MODEL_NOT_AUTHORIZED，假笼子/假上游都 0 请求 ----
  const cage = await countingServer(t);
  const real = await countingServer(t);
  await assert.rejects(
    () => runWardenLoop({ task: '写一个 hello', dataDir, cageBaseUrl: cage.base, upstreamBaseUrl: real.base, inmateModel: 'deepseek-v4-flash', wardenModel: 'qwen3.7-plus', rotateRoles: false, maxRounds: 1 }),
    (e) => {
      assert.match(String(e.message), /MODEL_NOT_AUTHORIZED/, '必须抛 MODEL_NOT_AUTHORIZED');
      assert.equal(e.code, 'MODEL_NOT_AUTHORIZED');
      assert.equal(e.reason, 'MODEL_NOT_AUTHORIZED');
      assert.equal(e.model, 'qwen3.7-plus');
      return true;
    },
  );
  assert.equal(cage.hits.length, 0, '拒绝启动时笼子必须收到 0 个请求');
  assert.equal(real.hits.length, 0, '拒绝启动时真上游必须收到 0 个请求（一分钱不花）');
  // inmateModel 未授权同样拒跑
  await assert.rejects(() => runWardenLoop({ task: '写一个 hello', dataDir, cageBaseUrl: cage.base, upstreamBaseUrl: real.base, inmateModel: 'qwen3.7-plus', wardenModel: 'deepseek-v4-flash', rotateRoles: false, maxRounds: 1 }), /MODEL_NOT_AUTHORIZED/);
  assert.equal(cage.hits.length, 0);
  assert.equal(real.hits.length, 0);
  // 两个模型都在授权清单内 => 正常跑起来（证明这道锁不是把一切都拦死）
  const rec = await runWardenLoop({ task: '写一个 hello', dataDir, cageBaseUrl: cage.base, upstreamBaseUrl: real.base, inmateModel: 'deepseek-v4-flash', wardenModel: 'DEEPSEEK-V4-FLASH', rotateRoles: false, maxRounds: 1 });
  assert.equal(rec.accepted, true, '授权模型必须能正常跑完一轮并被放行');
  assert.ok(cage.hits.length > 0 && real.hits.length > 0, '授权模型必须真的发出请求');
});
