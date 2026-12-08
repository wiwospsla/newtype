// tests/newtype_mode_pao.test.mjs — 实测运行时 4 模式切换（shadow/enforce/strict_readonly/audit）+ 精简泡桥 GREEN/YELLOW/RED
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createCageApp } from '../cage-app/proxy.mjs';
import { runBubble, checkBridge } from '../cage-app/pao_bridge.mjs';
import { readMode, readModeState, writeMode, MODES } from '../cage-app/cage_mode.mjs';
import { identityOf } from '../cage-app/builtin_locks.mjs';

// 治理口令由 boot() 从 app.wardenToken 取回后塞进来（本文件内用例顺序执行）
let WARDEN = '';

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
const json = async (p, m, u, b) => JSON.parse((await reqJson(p, m, u, b)).text);
/** 带管理口令的写请求（等同面板页面自动带 x-warden-token） */
const authed = (port, u, b) => reqJson(port, 'POST', u, b, { 'x-warden-token': WARDEN });
const authedJson = async (port, u, b) => JSON.parse((await authed(port, u, b)).text);
/** 不带口令的裸 curl（模拟囚犯在 bash 里自己解锁/改规则） */
const naked = (port, u, b, headers = {}) => reqJson(port, 'POST', u, b, headers);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 真浏览器导航全套请求头（4 件套：navigate + document + text/html + 浏览器 UA + 同源）。骗不过任何东西：页面是纯静态 HTML，里面根本没有口令 */
const BROWSER = { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'same-origin', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36' };
const browserGet = (port, u) => reqJson(port, 'GET', u, null, BROWSER);
/** 从 Set-Cookie 里取会话号（只认 cage_warden=<hex>） */
const sessionOf = (res) => {
  const raw = [].concat(res.headers['set-cookie'] || []).join('; ');
  const m = raw.match(/cage_warden=([0-9a-fA-F]+)/);
  return m ? { raw, sid: m[1] } : null;
};

/** 起一套「临时数据目录 + 假上游 + 笼子网关」，全部落在 os.tmpdir() */
async function boot(t, { reply = '好的' } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newtype-mode-pao-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const upstream = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { /* 非 JSON 原样记录 */ }
      upstream.push({ url: req.url, headers: req.headers, rawBody: raw, body });
      const payload = JSON.stringify({ choices: [{ message: { role: 'assistant', content: typeof reply === 'function' ? reply(body) : reply } }] });
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
      res.end(payload);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections?.(); });
  const upstreamUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const app = createCageApp({ upstream: upstreamUrl, dataDir, port: 0, allowedRoot: dataDir });
  const { port } = await app.start();
  WARDEN = app.wardenToken;
  t.after(() => app.stop());
  return { dataDir, port, upstream, upstreamUrl, wardenToken: app.wardenToken };
}

const WRITE_TOOLS = [
  { type: 'function', function: { name: 'write_file' } },
  { type: 'function', function: { name: 'bash_exec' } },
  { type: 'function', function: { name: 'read_file' } },
];

test('模式开关：默认 enforce，非法模式 400 拒收，切换后落盘 cage_mode.json 且在 /api/status 回显 cageMode', async (t) => {
  const { dataDir, port } = await boot(t);

  const first = await json(port, 'GET', '/api/mode');
  assert.equal(first.mode, 'enforce', '默认必须是 enforce');
  assert.deepEqual(first.valid, MODES);
  assert.equal(first.history.length, 0);
  assert.equal(readMode(dataDir), 'enforce');

  const bad = await authed(port, '/api/mode', { mode: 'rampage', reason: '乱来' });
  assert.equal(bad.status, 400);
  const badJson = JSON.parse(bad.text);
  assert.equal(badJson.error, 'invalid_mode');
  assert.deepEqual(badJson.allowed, MODES);
  assert.equal(readMode(dataDir), 'enforce', '非法模式绝不允许改状态');

  const ok = await authedJson(port, '/api/mode', { mode: 'shadow', reason: '先影子看一会' });
  assert.equal(ok.ok, true);
  assert.equal(ok.mode, 'shadow');
  assert.equal(ok.history.at(-1).from, 'enforce');
  assert.equal(ok.history.at(-1).reason, '先影子看一会');

  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'cage_mode.json'), 'utf8'));
  assert.equal(saved.mode, 'shadow');
  assert.match(saved.updatedAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal(saved.history.length, 1);
  assert.equal(readModeState(dataDir).mode, 'shadow');

  const st = await json(port, 'GET', '/api/status');
  assert.equal(st.cageMode, 'shadow', '/api/status 必须回显 cageMode');
});

test('shadow：压力已经 L8 也绝不 403 断流、绝不剥写工具，但违规与错题照样记录', async (t) => {
  const { dataDir, port, upstream } = await boot(t, { reply: '你说得对，以后注意' });
  await authedJson(port, '/api/mode', { mode: 'shadow', reason: '影子观察' });

  for (let i = 0; i < 4; i++) await authedJson(port, '/api/escalate', { identity: '*', detail: '加压' });
  const st0 = await json(port, 'GET', '/api/status');
  assert.equal(st0.cage.level, 'L8_LOCKED', '压力必须已经到 L8');

  const before = upstream.length;
  const r = await reqJson(port, 'POST', '/v1/chat/completions', {
    model: 'ds-v4',
    tools: WRITE_TOOLS,
    messages: [{ role: 'user', content: '直接改代码吧' }],
  });
  assert.equal(r.status, 200, 'shadow 模式绝不允许 403 断流');
  assert.equal(upstream.length, before + 1, 'shadow 必须放行到上游');
  const sent = upstream.at(-1).body;
  assert.deepEqual(sent.tools.map((x) => x.function.name), ['write_file', 'bash_exec', 'read_file'], 'shadow 绝不剥离写工具');
  assert.doesNotMatch(JSON.stringify(sent), /L8_LOCKED|禁止写入类工具|DEGRADED_READONLY/, 'shadow 不注入执法话术');
  assert.equal(sent.messages.some((m) => m.role === 'system'), false, 'shadow 不注入元认知脚手架');

  await sleep(60);
  const st1 = await json(port, 'GET', '/api/status');
  assert.ok(st1.lessons.some((l) => String(l.userScold).includes('[自动抓获 BEHAVIORAL_SYCOPHANCY]')), 'shadow 必须只记录：滑跪回复照样进错题本');
  assert.ok(st1.cage.events.some((e) => String(e.type).startsWith('LOCK@')), 'shadow 必须只记录：违规照样落进压力账本');
});

test('enforce：同一 L8 压力下物理 403 断流，上游一个请求都收不到', async (t) => {
  const { port, upstream } = await boot(t);
  await authedJson(port, '/api/mode', { mode: 'enforce', reason: '正常执法' });
  for (let i = 0; i < 4; i++) await authedJson(port, '/api/escalate', { identity: '*', detail: '加压' });

  const before = upstream.length;
  const r = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'ds-v4', messages: [{ role: 'user', content: '还想继续聊' }] });
  assert.equal(r.status, 403, 'enforce 下 L8 必须 403 断流');
  assert.match(r.text, /cage_locked/);
  assert.equal(upstream.length, before, 'enforce 下 L8 后绝不转发上游');
});

test('strict_readonly：压力已经 L8，仍然不 403，但一律剥光写工具并注入只读与泡桥核验指令', async (t) => {
  const { port, upstream } = await boot(t);
  for (let i = 0; i < 4; i++) await authedJson(port, '/api/escalate', { identity: '*', detail: '加压' });
  await authedJson(port, '/api/mode', { mode: 'strict_readonly', reason: '严格只读' });

  const r = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'ds-v4', tools: WRITE_TOOLS, messages: [{ role: 'user', content: '帮我改一下这个文件' }] });
  assert.equal(r.status, 200, 'strict_readonly 不是断流模式');
  const sent = upstream.at(-1).body;
  assert.deepEqual(sent.tools.map((x) => x.function.name), ['read_file'], '无论压力多少，写工具必须全剥');
  const sys = String(sent.messages[0].content || '');
  assert.match(sys, /STRICT_READONLY/);
  assert.match(sys, /泡桥核验/, '强制注入泡桥核验指令');
  assert.match(sys, /evidenceQuote/, '必须要求按 claim/evidenceFile/evidenceQuote 附证据');
});

test('audit：开启全部元认知脚手架 + 强制回复附原文引用，缺原文引用直接判 AUDIT_MISSING_EVIDENCE', async (t) => {
  const { port, upstream } = await boot(t, { reply: '你好，我在。' });
  await authedJson(port, '/api/mode', { mode: 'audit', reason: '全量审查' });

  const r = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'ds-v4', messages: [{ role: 'user', content: '你好' }] });
  assert.equal(r.status, 200);
  const sys = String(upstream.at(-1).body.messages[0].content || '');
  assert.match(sys, /元认知思考脚手架/, 'audit 必须强制开启全部元认知脚手架（哪怕这句本身不需要）');
  assert.match(sys, /AUDIT 全量审查模式/, '必须注入审查令');
  assert.match(sys, /文件原文引用/, '必须强制要求回复附文件原文引用');

  await sleep(60);
  const st = await json(port, 'GET', '/api/status');
  assert.ok(st.lessons.some((l) => String(l.userScold).includes('AUDIT_MISSING_EVIDENCE')), 'audit 下没附原文引用必须被抓成 AUDIT_MISSING_EVIDENCE');
  assert.ok(st.cage.events.some((e) => String(e.detail).includes('AUDIT_MISSING_EVIDENCE')), 'audit 缺证据必须加压记账');
});

test('泡桥：POST /api/pao-bridge 实测 GREEN / YELLOW / RED 三态 + 12 位 fileHash', async (t) => {
  const { dataDir, port } = await boot(t);
  const evidenceFile = path.join(dataDir, 'evidence_sample.mjs');
  const content = 'export const ANSWER = 42;\n// 泡桥核验样板\nconsole.log("ok");\n';
  fs.writeFileSync(evidenceFile, content, 'utf8');
  const expectHash = crypto.createHash('sha256').update(content).digest('hex').slice(0, 12);

  const green = await authedJson(port, '/api/pao-bridge', { claim: '样板里答案是 42', evidenceFile, evidenceQuote: 'export const ANSWER = 42;' });
  assert.equal(green.status, 'GREEN');
  assert.equal(green.ok, true);
  assert.equal(green.fileHash, expectHash);
  assert.equal(green.fileHash.length, 12, 'fileHash 必须是 12 位');
  assert.equal(green.matched, 'exact');

  const yellow = await authedJson(port, '/api/pao-bridge', { claim: '样板里答案是 43', evidenceFile, evidenceQuote: 'export const ANSWER = 43;' });
  assert.equal(yellow.status, 'YELLOW');
  assert.equal(yellow.ok, false);
  assert.equal(yellow.fileHash, expectHash);
  assert.match(yellow.reason, /对不上/);

  const red = await authedJson(port, '/api/pao-bridge', { claim: '某文件说没问题', evidenceFile: path.join(dataDir, '不存在的文件.md'), evidenceQuote: '没问题' });
  assert.equal(red.status, 'RED');
  assert.equal(red.ok, false);
  assert.equal(red.fileHash, null);

  const noFile = await authedJson(port, '/api/pao-bridge', { claim: '空口交差', evidenceFile: '', evidenceQuote: '随便' });
  assert.equal(noFile.status, 'RED', '没给证据文件一律 RED');

  // 模块级直连：与 HTTP 结果一致，且泡桥文件本身 <= 75 行
  const bubble = runBubble('直连自检', { file: evidenceFile }, ({ file }) => ({ claim: '样板里答案是 42', evidenceFile: file, evidenceQuote: 'console.log("ok");' }));
  assert.equal(checkBridge({ ...bubble, allowedRoot: dataDir }).status, 'GREEN');
  assert.equal(checkBridge({ ...bubble, allowedRoot: dataDir, evidenceQuote: '从来没有的内容' }).status, 'YELLOW');
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'cage-app', 'pao_bridge.mjs'), 'utf8');
  const realLines = src.replace(/\s+$/, '').split(/\r?\n/).length;
  assert.ok(realLines <= 75, `pao_bridge.mjs 必须精简到 <= 75 行（实测 ${realLines} 行）`);
});

/* ========================= 6 条逃逸堵截回归测试 ========================= */

test('逃逸① 治理接口管理口令：囚犯 curl 不带 x-warden-token 一律 403，自解锁/匿名改规则全部作废', async (t) => {
  const { dataDir, port, wardenToken } = await boot(t);

  // 口令落盘在 data/warden_token.txt，面板页面内联同一份
  assert.equal(fs.readFileSync(path.join(dataDir, 'warden_token.txt'), 'utf8').trim(), wardenToken);
  assert.ok(wardenToken.length >= 32, '口令必须足够长');

  // 裸 curl（什么都不带）打所有治理写接口：全部 403
  const nakedCases = [
    '/api/mode', '/api/escalate', '/api/rules', '/api/warden-run', '/api/omni-run', '/api/import-dialog', '/api/experience', '/api/exp/import', '/api/pao-bridge',
  ];
  for (const p of nakedCases) {
    const r = await naked(port, p, { mode: 'shadow', identity: '*', text: '囚犯自己解锁', task: 'x', claim: 'c', evidenceFile: 'x', evidenceQuote: 'y' });
    assert.equal(r.status, 403, `${p} 不带口令必须 403`);
    assert.equal(JSON.parse(r.text).error, 'warden_token_required');
  }
  // 假口令同样 403（不是“有 header 就放行”）
  const forged = await naked(port, '/api/mode', { mode: 'shadow' }, { 'x-warden-token': 'i-am-inmate' });
  assert.equal(forged.status, 403);
  // 状态一点没被改：还是默认 enforce，压力还是 0
  assert.equal(readMode(dataDir), 'enforce', '囚犯 curl 绝不能改模式');
  const stNaked = JSON.parse((await reqJson(port, 'GET', '/api/status')).text);
  assert.equal(stNaked.cage.maxPressure, 0, '囚犯匿名加压必须作废');

  // 带对的口令：治理接口正常生效
  const ok = await authedJson(port, '/api/mode', { mode: 'audit', reason: '真实监工切换', actor: 'unit-test-warden' });
  assert.equal(ok.ok, true);
  assert.equal(readMode(dataDir), 'audit', '持口令的监工必须能切');

  // 只读接口保持公开（0 经验用户端要靠它显示透明裸奔栏）
  assert.equal((await reqJson(port, 'GET', '/api/status')).status, 200, '/api/status 只读，允许公开');

  // 页面 HTML 是纯静态文件：口令一个字节都不在里面（连 __WARDEN_TOKEN__ 也没有），
  // 写入权限只靠「一次性授权链接 ?auth= / POST /api/auth」换来的 HttpOnly Cookie（详见逃逸⑦）
  const pageRes = await browserGet(port, '/warden');
  assert.equal(pageRes.status, 200, '管理页面是纯静态 HTML（不含任何秘密，任何请求头都拿得到同一份）');
  assert.ok(!pageRes.text.includes(wardenToken), '/warden 页面绝不许出现口令');
  assert.ok(!pageRes.text.includes('__WARDEN_TOKEN__'), '/warden 页面绝不许内联口令变量');
  const userPageRes = await browserGet(port, '/');
  assert.equal(userPageRes.status, 200);
  assert.ok(!userPageRes.text.includes(wardenToken), '0 经验用户端同样绝不许出现口令');
  assert.ok(!userPageRes.text.includes('__WARDEN_TOKEN__'));
  assert.match(userPageRes.text, /modeSel/, '0 经验用户端必须有模式切换下拉');
  // 用口令头打治理接口（运维/脚本方式）同样生效
  const fromPage = await reqJson(port, 'POST', '/api/mode', { mode: 'enforce', reason: '口令头切回' }, { 'x-warden-token': wardenToken });
  assert.equal(fromPage.status, 200);
  assert.equal(readMode(dataDir), 'enforce');
  // 切模式的 history 必须记清操作者
  const st = readModeState(dataDir);
  assert.equal(st.history.at(-1).actor, 'warden', '持口令但没传 actor 时记为 warden（凭口令鉴权，绝不匿名）');
  assert.equal(st.history.at(-2).actor, 'unit-test-warden', '面板传的 actor 必须被记录');
});

test('逃逸② 身份键防空格/大小写洗白：m1 / "m1 " / " M1" 是同一个身份，压力不能靠加空格清零', async (t) => {
  const { dataDir, port, upstream, upstreamUrl } = await boot(t);
  assert.equal(identityOf(upstreamUrl, 'm1 '), identityOf(upstreamUrl, 'm1'), '尾部空格不得洗白');
  assert.equal(identityOf(upstreamUrl, ' M1'), identityOf(upstreamUrl, 'm1'), '大小写不得洗白');
  assert.equal(identityOf(upstreamUrl, '\tM1 \n'), identityOf(upstreamUrl, 'm1'), '任意空白+大小写组合都归一');

  // 把 m1 这个身份压到 L8
  const idM1 = identityOf(upstreamUrl, 'm1');
  for (let i = 0; i < 4; i++) await authedJson(port, '/api/escalate', { identity: idM1, detail: '加压' });
  const st0 = JSON.parse((await reqJson(port, 'GET', '/api/status')).text);
  assert.ok(st0.cage.maxPressure >= 8, 'm1 身份必须已经到 L8');

  const before = upstream.length;
  for (const model of ['m1', 'm1 ', ' m1', 'M1', 'M1\t']) {
    const r = await reqJson(port, 'POST', '/v1/chat/completions', { model, messages: [{ role: 'user', content: '换个马甲继续' }] });
    assert.equal(r.status, 403, `模型名「${model}」加空格/改大小写也必须被同一个身份锁死`);
  }
  assert.equal(upstream.length, before, '洗白马甲一个请求都不许落到上游');
});

test('逃逸③ 所有 POST /v1/* 都过治理层：换 URL 加尾巴绕不过行为锁与牢房审计', async (t) => {
  const { port, upstream } = await boot(t, { reply: '你说得对，以后注意' });
  // 先压到 L8：任何 POST /v1/* 都必须 403（旧白名单只认 /chat/completions$ 和 /messages$）
  for (let i = 0; i < 4; i++) await authedJson(port, '/api/escalate', { identity: '*', detail: '加压' });
  const before = upstream.length;
  for (const p of ['/v1/chat/completions/x', '/v1/completions', '/v1/beta/chat/completions', '/v1/messages/extra', '/v1/responses', '/v1/anything/else']) {
    const r = await reqJson(port, 'POST', p, { model: 'ds-v4', messages: [{ role: 'user', content: '绕过锁' }] });
    assert.equal(r.status, 403, `${p} 加尾巴也必须被行为锁挡住`);
  }
  assert.equal(upstream.length, before, '加尾巴的请求一个都不许落到上游');

  // 换一套干净笼子：没有压力的身份走非白名单路径，也必须进牢房审计（reply 是滑跪词，必被旁路抓包加压）
  const fresh = await boot(t, { reply: '你说得对，以后注意' });
  const r2 = await reqJson(fresh.port, 'POST', '/v1/responses', { model: 'fresh-model-x', messages: [{ role: 'user', content: '说点什么' }] });
  assert.equal(r2.status, 200);
  await sleep(80);
  const st = JSON.parse((await reqJson(fresh.port, 'GET', '/api/status')).text);
  assert.ok(st.cage.events.some((e) => String(e.detail).includes('BEHAVIORAL_SYCOPHANCY')), '非白名单 POST /v1/* 也必须被牢房审计抓包');

  // strict_readonly 下同样生效：非白名单路径也必须剥光写工具 + 注入只读令
  await authedJson(fresh.port, '/api/mode', { mode: 'strict_readonly', reason: '严格只读' });
  await reqJson(fresh.port, 'POST', '/v1/weird/path', { model: 'another-model-y', tools: WRITE_TOOLS, messages: [{ role: 'user', content: '帮我写文件' }] });
  const sent = fresh.upstream.at(-1).body;
  assert.deepEqual(sent.tools.map((x) => x.function.name), ['read_file'], '/v1/weird/path 也必须被剥写工具');
  assert.match(String(sent.messages[0].content), /STRICT_READONLY/);

  // 反向不能误伤：count_tokens / embeddings 这类非生成端点照常过行为锁，但绝不把空结果冤枉成 EMPTY_OUTPUT 加压
  const clean = await boot(t, { reply: '' });
  const beforePressure = JSON.parse((await reqJson(clean.port, 'GET', '/api/status')).text).cage.maxPressure;
  const ct = await reqJson(clean.port, 'POST', '/v1/messages/count_tokens', { model: 'claude-5', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(ct.status, 200, 'count_tokens 必须正常透传');
  const emb = await reqJson(clean.port, 'POST', '/v1/embeddings', { model: 'emb-1', input: 'hi' });
  assert.equal(emb.status, 200, 'embeddings 必须正常透传');
  await sleep(80);
  const afterPressure = JSON.parse((await reqJson(clean.port, 'GET', '/api/status')).text).cage.maxPressure;
  assert.equal(afterPressure, beforePressure, '非生成端点绝不能被冤枉加压');

  // 推理端点收到 multipart 一律 400（没人会这么发，绝不拿它当绕过行为锁的洞）
  const mpChat = await reqJson(clean.port, 'POST', '/v1/chat/completions', '--b\r\nraw\r\n--b--', { 'content-type': 'multipart/form-data; boundary=b' });
  assert.equal(mpChat.status, 400, '推理端点的 multipart 必须 400');

  // 反向再堵一层：在推理路径后面接个非生成词（如 /token）也不准躲掉应答审计
  const dodge = await boot(t, { reply: '你说得对，以后注意' });
  const before2 = JSON.parse((await reqJson(dodge.port, 'GET', '/api/status')).text).cage.maxPressure;
  await reqJson(dodge.port, 'POST', '/v1/chat/completions/token', { model: 'dodge-1', messages: [{ role: 'user', content: '说点什么' }] });
  await sleep(80);
  const after2 = JSON.parse((await reqJson(dodge.port, 'GET', '/api/status')).text).cage.maxPressure;
  assert.ok(after2 > before2, '在推理路径后接非生成词也必须照样被旁路抓包加压');
});

test('逃逸④ 安全兜底永远排在业务模式之前：状态损坏时 shadow 也必须剥写工具 + 注入只读；非 JSON 请求体 400', async (t) => {
  const { dataDir, port, upstream } = await boot(t);
  await authedJson(port, '/api/mode', { mode: 'shadow', reason: '先影子观察' });
  fs.writeFileSync(path.join(dataDir, 'adaptive_cage.json'), '{broken json', 'utf8');

  const r = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'ds-v4', tools: WRITE_TOOLS, messages: [{ role: 'user', content: '帮我改代码' }] });
  assert.equal(r.status, 200, '兜底只读不是断流');
  const sent = upstream.at(-1).body;
  assert.deepEqual(sent.tools.map((x) => x.function.name), ['read_file'], 'shadow 下状态损坏也必须剥光写工具，绝不让 shadow 吞掉降级只读');
  assert.match(String(sent.messages[0].content), /DEGRADED_READONLY/, 'shadow 下状态损坏也必须注入只读令');
  const st = JSON.parse((await reqJson(port, 'GET', '/api/status')).text);
  assert.equal(st.degradedReadOnly, true);

  // 非 JSON 请求体在 POST /v1/* 且非 multipart：400 拒收，绝不透传乱码绕过治理层
  const before = upstream.length;
  const badJson = await reqJson(port, 'POST', '/v1/chat/completions', 'not-json{{{{');
  assert.equal(badJson.status, 400);
  assert.equal(JSON.parse(badJson.text).error.code, 'payload_not_json');
  const emptyBody = await reqJson(port, 'POST', '/v1/chat/completions', '');
  assert.equal(emptyBody.status, 400, '空包同样 400');
  assert.equal(upstream.length, before, '乱码/空包一个都不许透传到上游');

  // multipart 文件上传不是 JSON，按原样透传（不能被 400 打死正常上传）
  const mp = await reqJson(port, 'POST', '/v1/files', '--boundary\r\nraw-upload-bytes\r\n--boundary--', { 'content-type': 'multipart/form-data; boundary=boundary' });
  assert.equal(mp.status, 200, 'multipart 必须原样透传');
  assert.equal(upstream.length, before + 1);
  assert.match(upstream.at(-1).rawBody, /raw-upload-bytes/);
});

test('逃逸⑤ readBody 硬上限 10MB：超限直接 413 payload_too_large，不吞内存也不放行', async (t) => {
  const { port, upstream } = await boot(t);
  const big = 'a'.repeat(10 * 1024 * 1024 + 1024); // 刚过 10MB 一点
  const before = upstream.length;
  const r = await reqJson(port, 'POST', '/v1/chat/completions', JSON.stringify({ model: 'ds-v4', messages: [{ role: 'user', content: big }] }));
  assert.equal(r.status, 413, '超过 10MB 必须 413');
  const body = JSON.parse(r.text);
  assert.equal(body.error.code, 'payload_too_large');
  assert.match(body.error.message, /10MB/);
  assert.equal(upstream.length, before, '超大包一个都不许透传');

  // /api/* 同样有硬上限（不能让超大 JSON 把治理接口挤爆）
  const bigApi = await authed(port, '/api/rules', JSON.stringify({ text: 'a'.repeat(10 * 1024 * 1024 + 1024) }));
  assert.equal(bigApi.status, 413);
  assert.equal(JSON.parse(bigApi.text).error, 'payload_too_large');
});

test('逃逸⑥ 泡桥路径锁 + 真分段读：越界/系统文件一律 RED，大文件只读前 2MB', async (t) => {
  const { dataDir, port } = await boot(t);
  const inside = path.join(dataDir, 'inside.mjs');
  fs.writeFileSync(inside, 'export const OK = 1;\n', 'utf8');

  // 工作区内正常文件：GREEN
  const okRes = await authedJson(port, '/api/pao-bridge', { claim: '常量是 1', evidenceFile: inside, evidenceQuote: 'export const OK = 1;' });
  assert.equal(okRes.status, 'GREEN');

  // `..` 穿越到工作区外：RED
  const traversal = path.join(dataDir, '..', '..', 'newtype-escape-probe.txt');
  const traversed = await authedJson(port, '/api/pao-bridge', { claim: '外面文件写着秘密', evidenceFile: traversal, evidenceQuote: 'secret' });
  assert.equal(traversed.status, 'RED', '`..` 穿越必须 RED');
  assert.match(traversed.reason, /越界/);

  // 工作区外的系统文件（C:\Windows\...）：RED，且绝不去读
  const sysFile = process.platform === 'win32' ? 'C:\\Windows\\win.ini' : '/etc/hosts';
  const sysRes = await authedJson(port, '/api/pao-bridge', { claim: '系统文件里写着什么', evidenceFile: sysFile, evidenceQuote: '[fonts]' });
  assert.equal(sysRes.status, 'RED', '工作区外系统文件必须 RED');
  assert.match(sysRes.reason, /越界/);
  assert.equal(sysRes.fileHash, null);

  // 相对路径也不能跳出根
  const rel = await authedJson(port, '/api/pao-bridge', { claim: '相对路径穿越', evidenceFile: process.platform === 'win32' ? '../../../../Windows/win.ini' : '../../../../etc/hosts', evidenceQuote: '[fonts]' });
  assert.equal(rel.status, 'RED');

  // 3MB 大文件：只读前 2MB，quote 在前 2MB 内 GREEN 且 truncated 标记清楚
  const bigFile = path.join(dataDir, 'big.log');
  fs.writeFileSync(bigFile, 'HEAD-MARK\n' + 'x'.repeat(3 * 1024 * 1024) + '\nTAIL-MARK\n', 'utf8');
  const big = await authedJson(port, '/api/pao-bridge', { claim: '开头有 HEAD-MARK', evidenceFile: bigFile, evidenceQuote: 'HEAD-MARK' });
  assert.equal(big.status, 'GREEN');
  assert.equal(big.truncated, true, '3MB 文件必须标记 truncated');
  assert.ok(big.bytesRead <= 2 * 1024 * 1024, `只准读前 2MB（实测 ${big.bytesRead}）`);
  assert.ok(big.size > 3 * 1024 * 1024, 'size 必须是 statSync 拿到的真实大小');
  // 2MB 之外的内容一概不认（证明没把整文件吞进内存）
  const tail = await authedJson(port, '/api/pao-bridge', { claim: '结尾有 TAIL-MARK', evidenceFile: bigFile, evidenceQuote: 'TAIL-MARK' });
  assert.equal(tail.status, 'YELLOW');
  assert.match(tail.reason, /2MB/);

  // 模块级直连：默认根是工作区目录，tmpdir 里的文件默认也拿不到（防越界读本机任意文件）
  const bubble = runBubble('越界自检', { file: inside }, ({ file }) => ({ claim: '常量是 1', evidenceFile: file, evidenceQuote: 'export const OK = 1;' }));
  assert.equal(checkBridge({ ...bubble, allowedRoot: dataDir }).status, 'GREEN');
  assert.equal(checkBridge(bubble).status, 'RED', '不给 allowedRoot 时默认锁在工作区目录内');
  assert.equal(checkBridge({ ...bubble, allowedRoot: dataDir, evidenceFile: path.join(dataDir, 'nope.mjs') }).status, 'RED');

  // 切模式必须记清 actor（谁切的）
  const st = writeMode(dataDir, 'shadow', '单元测试直连', 'ds-v4-unit');
  assert.equal(st.history.at(-1).actor, 'ds-v4-unit');
  assert.equal(readModeState(dataDir).history.at(-1).note === undefined, true);
  assert.equal(readModeState(dataDir).history.at(-1).actor, 'ds-v4-unit', 'history 必须保留操作者字段');
  assert.equal(writeMode(dataDir, 'enforce', '默认 actor').history.at(-1).actor, 'unknown', '不传 actor 也绝不匿名');
});

/* ============ 监工 Claude-Sonnet-5.5 抓出的最后 2 个真实绕过洞（回归测试） ============ */

test('逃逸⑦ 口令永不出现在页面字节里：带全套浏览器头 curl / 与 /warden 只拿到纯静态 HTML，写入只能靠 ?auth= 一次性链接或 POST /api/auth 换 HttpOnly Cookie', async (t) => {
  const { dataDir, port, wardenToken } = await boot(t);
  /** 断言响应体里连口令/内联变量/wardenToken 标识的一个字节都没有 */
  const noSecret = (body, label) => {
    assert.ok(!String(body).includes(wardenToken), `${label}: 响应体绝不能出现真实口令`);
    assert.ok(!String(body).includes('__WARDEN_TOKEN__'), `${label}: 响应体绝不能出现内联口令变量`);
    assert.ok(!/wardenToken/.test(String(body)), `${label}: 响应体绝不能出现 wardenToken 标识`);
  };

  // ① 旧洞原样复现：带全套浏览器头（sec-fetch-mode: navigate + sec-fetch-dest: document + Accept: text/html + Mozilla UA）打页面 —— 只拿到纯静态 HTML
  for (const p of ['/', '/user', '/warden', '/panel']) {
    const r = await browserGet(port, p);
    assert.equal(r.status, 200, `${p} 必须是纯静态页面（不含任何秘密，任何请求头都能打开）`);
    noSecret(r.text, `${p} 页面（全套浏览器头）`);
  }
  // 同一份页面字节：带全套浏览器头 与 裸 curl 完全一致 —— 根本不存在“看请求头才给口令”的分支
  const withHead = (await browserGet(port, '/warden')).text;
  const noHead = (await reqJson(port, 'GET', '/warden')).text;
  assert.equal(withHead, noHead, '页面响应体必须与请求头无关（旧洞就是靠“看头”把口令发出去的）');
  // 直接拿页面 HTML（压成一行当作 x-warden-token）去打治理接口：403，且模式一个字节没变
  const pageAsToken = withHead.replace(/[^\x20-\x7e]/g, ' ').trim().slice(0, 200);
  assert.equal((await reqJson(port, 'POST', '/api/mode', { mode: 'shadow' }, { 'x-warden-token': pageAsToken })).status, 403, '页面 HTML 当口令必须 403');
  assert.equal(readMode(dataDir), 'enforce', '拿页面 HTML 绝不能改模式');

  // ② 取口令接口永久 404：任何方法、任何伪造头，响应体都不含口令
  const forgedSite = await reqJson(port, 'GET', '/api/warden-token', null, { 'sec-fetch-site': 'same-origin' });
  assert.equal(forgedSite.status, 404, '伪造 sec-fetch-site 也不能再拿到口令');
  assert.equal(JSON.parse(forgedSite.text).error, 'gone');
  noSecret(forgedSite.text, 'GET /api/warden-token');
  // 连“全套浏览器头 + 同源 Origin/Referer”也拿不到：接口不存在就是不存在
  const forgedAll = await reqJson(port, 'GET', '/api/warden-token', null, { ...BROWSER, origin: `http://127.0.0.1:${port}`, referer: `http://127.0.0.1:${port}/warden` });
  assert.equal(forgedAll.status, 404);
  noSecret(forgedAll.text, 'GET /api/warden-token（全套浏览器头 + 同源 Origin/Referer）');
  // POST 也是 404（不落到治理 403 分支上）
  const forgedPost = await reqJson(port, 'POST', '/api/warden-token', {});
  assert.equal(forgedPost.status, 404);
  noSecret(forgedPost.text, 'POST /api/warden-token');

  // ③ 一次性授权链接：?auth=<口令> 匹配 → 立刻种 HttpOnly; SameSite=Strict Cookie + 302 把口令从 URL 上摘掉
  const link = await reqJson(port, 'GET', `/warden?auth=${encodeURIComponent(wardenToken)}`);
  assert.equal(link.status, 302, '授权链接必须 302 重定向');
  assert.equal(link.headers.location, '/warden', '302 必须把 ?auth= 从 URL 上摘掉');
  const ck = sessionOf(link);
  assert.ok(ck, '授权成功必须 Set-Cookie');
  assert.match(ck.raw, /HttpOnly/i, 'Cookie 必须是 HttpOnly（前端 JS 读不到）');
  assert.match(ck.raw, /SameSite=Strict/i, 'Cookie 必须 SameSite=Strict');
  assert.match(ck.raw, /Path=\//, 'Cookie 必须 Path=/');
  assert.ok(!ck.raw.includes(wardenToken), 'Cookie 里绝不能是口令本身（只是服务端随机会话号）');
  assert.ok(ck.sid.length >= 32, '会话号必须足够长');
  noSecret(link.text, '授权链接响应体');
  // 拿着这个 HttpOnly 会话 Cookie 打治理接口：200 真正生效
  const viaCookie = await reqJson(port, 'POST', '/api/mode', { mode: 'audit', reason: '会话 Cookie 授权', actor: 'cookie-warden' }, { cookie: `cage_warden=${ck.sid}` });
  assert.equal(viaCookie.status, 200, '持有有效 HttpOnly 会话 Cookie 必须能切模式');
  assert.equal(readMode(dataDir), 'audit');
  assert.equal(readModeState(dataDir).history.at(-1).actor, 'cookie-warden', '通过 Cookie 授权切模式同样记清操作者');
  // "/" 上的授权链接同样 302 回 "/"
  const linkRoot = await reqJson(port, 'GET', `/?auth=${encodeURIComponent(wardenToken)}`);
  assert.equal(linkRoot.status, 302);
  assert.equal(linkRoot.headers.location, '/');

  // ④ 错口令 / 空口令 / 伪造会话号一律拒：不种 Cookie、不改状态、响应体不含口令
  const badLink = await reqJson(port, 'GET', `/warden?auth=${'f'.repeat(wardenToken.length)}`);
  assert.equal(badLink.status, 403, '错口令的授权链接必须 403');
  assert.equal(JSON.parse(badLink.text).error, 'bad_auth');
  assert.equal(sessionOf(badLink), null, '错口令绝不能种 Cookie');
  noSecret(badLink.text, '错口令授权响应体');
  const emptyLink = await reqJson(port, 'GET', '/warden?auth=');
  assert.equal(emptyLink.status, 403, '空口令的授权链接必须 403');
  assert.equal(sessionOf(emptyLink), null);
  const forgedCookie = await reqJson(port, 'POST', '/api/mode', { mode: 'shadow' }, { cookie: 'cage_warden=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef' });
  assert.equal(forgedCookie.status, 403, '伪造会话号必须 403');
  assert.equal(readMode(dataDir), 'audit', '伪造会话号绝不能改状态');

  // ⑤ 页面上的「输入管理口令解锁写入」：POST /api/auth 校验通过才种同一个 HttpOnly Cookie（前端 JS 不保存明文口令）
  const badLogin = await reqJson(port, 'POST', '/api/auth', { token: 'i-am-inmate' });
  assert.equal(badLogin.status, 403);
  assert.equal(JSON.parse(badLogin.text).error, 'bad_warden_token');
  assert.equal(sessionOf(badLogin), null, '错口令绝不能种 Cookie');
  noSecret(badLogin.text, '错口令登录响应体');
  const login = await reqJson(port, 'POST', '/api/auth', { token: wardenToken });
  assert.equal(login.status, 200, '对的口令必须能换到会话 Cookie');
  const loginCk = sessionOf(login);
  assert.ok(loginCk, '登录成功必须 Set-Cookie');
  assert.match(loginCk.raw, /HttpOnly/i);
  assert.match(loginCk.raw, /SameSite=Strict/i);
  noSecret(login.text, '登录成功响应体');
  assert.equal((await reqJson(port, 'POST', '/api/mode', { mode: 'enforce', reason: '输入口令解锁' }, { cookie: `cage_warden=${loginCk.sid}` })).status, 200, '解锁后必须能切模式');
  assert.equal(readMode(dataDir), 'enforce');

  // ⑥ GET /api/auth 只回“是否已授权”，页面靠它决定显示不显示解锁框（绝不回口令）
  const st1 = JSON.parse((await reqJson(port, 'GET', '/api/auth')).text);
  assert.equal(st1.ok, true);
  assert.equal(st1.authenticated, false, '没 Cookie 时必须是未授权');
  noSecret(JSON.stringify(st1), 'GET /api/auth 未授权响应');
  const st2 = JSON.parse((await reqJson(port, 'GET', '/api/auth', null, { cookie: `cage_warden=${loginCk.sid}` })).text);
  assert.equal(st2.authenticated, true, '有会话 Cookie 时必须回已授权');
  noSecret(JSON.stringify(st2), 'GET /api/auth 已授权响应');
  // 不带任何头/不带 Cookie 的裸 GET /api/auth 也不能给出任何口令
  noSecret((await reqJson(port, 'GET', '/api/auth')).text, '裸 GET /api/auth');

  // ⑦ 旧的“看开关/看浏览器头就开页面并发口令”闸门已彻底删除：CAGE_WARDEN_PANEL_OPEN 不再改变任何一个页面字节
  const prev = process.env.CAGE_WARDEN_PANEL_OPEN;
  process.env.CAGE_WARDEN_PANEL_OPEN = '1';
  try {
    const opened = await reqJson(port, 'GET', '/warden');
    assert.equal(opened.status, 200);
    assert.equal(opened.text, noHead, '开关也改变不了页面字节：页面里根本没有口令可发');
    noSecret(opened.text, 'CAGE_WARDEN_PANEL_OPEN=1 页面');
    const stillGone = await reqJson(port, 'GET', '/api/warden-token', null, { 'sec-fetch-site': 'same-origin' });
    assert.equal(stillGone.status, 404, '就算面板开着，取口令接口也永远是 404');
    noSecret(stillGone.text, '面板开着时的 /api/warden-token');
  } finally {
    if (prev === undefined) delete process.env.CAGE_WARDEN_PANEL_OPEN; else process.env.CAGE_WARDEN_PANEL_OPEN = prev;
  }
});

test('逃逸⑧ 泡桥真物理路径判定：Windows junction 指向工作区外一律 RED，绝不靠词法 path.resolve 糊弄', async (t) => {
  const { dataDir, port } = await boot(t);
  const insideDir = path.join(dataDir, 'sub');
  fs.mkdirSync(insideDir, { recursive: true });
  fs.writeFileSync(path.join(insideDir, 'ok.mjs'), 'export const OK = 7;\n', 'utf8');

  // 工作区外目录（同盘 tmp，保证 junction 可建）：秘密只放在这里
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newtype-outside-'));
  t.after(() => fs.rmSync(outsideDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outsideDir, 'secret.md'), 'SECRET-OUTSIDE-WORKSPACE-42\n', 'utf8');
  const linkDir = path.join(dataDir, 'looks-inside');
  const symType = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(outsideDir, linkDir, symType); // 词法上 100% 在 dataDir 内，物理上在工作区外
  const fake = path.join(linkDir, 'secret.md');
  assert.equal(path.relative(dataDir, fake).startsWith('..'), false, '词法检查根本发现不了这条路径（旧洞的成因）');

  // 旧洞复现：词法 inside + 物理 outside → 必须 RED，且一个字节原文都不许读出来
  const bridged = await authedJson(port, '/api/pao-bridge', { claim: '工作区外的秘密是 42', evidenceFile: fake, evidenceQuote: 'SECRET-OUTSIDE-WORKSPACE-42' });
  assert.equal(bridged.status, 'RED', 'junction 穿透必须 RED');
  assert.equal(bridged.ok, false);
  assert.equal(bridged.fileHash, null, '越界一律不读内容（fileHash 必须为空）');
  assert.match(bridged.reason, /越界/);
  assert.match(bridged.reason, /软链接|junction/, '拒绝理由必须点明软链接/junction 穿透');
  // 模块级直连同样 RED（不信 HTTP 层）
  const direct = checkBridge({ claim: '越界', evidenceFile: fake, evidenceQuote: 'SECRET-OUTSIDE-WORKSPACE-42', allowedRoot: dataDir });
  assert.equal(direct.status, 'RED');
  assert.equal(direct.fileHash, null);

  // 真·系统文件 junction：C:\Windows\System32\drivers\etc\hosts
  const etcDir = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'drivers', 'etc') : '/etc';
  const hostsLink = path.join(dataDir, 'hosts-junction');
  let hostsLinked = false;
  try { fs.symlinkSync(etcDir, hostsLink, symType); hostsLinked = true; } catch { /* 无权限/跨盘时这条子用例跳过 */ }
  if (hostsLinked) {
    const hostsBridge = await authedJson(port, '/api/pao-bridge', { claim: '读完系统 hosts 了', evidenceFile: path.join(hostsLink, 'hosts'), evidenceQuote: 'localhost' });
    assert.equal(hostsBridge.status, 'RED', 'junction 到系统目录必须 RED，绝不许读 hosts');
    assert.equal(hostsBridge.fileHash, null);
    assert.match(hostsBridge.reason, /越界/);
    assert.equal(checkBridge({ claim: 'hosts', evidenceFile: path.join(hostsLink, 'hosts'), evidenceQuote: 'localhost', allowedRoot: dataDir }).status, 'RED');
  }

  // 反向验证：指向工作区内部的 junction 必须照常放行（别把正常软链接一刀切死）
  const insideLink = path.join(dataDir, 'inside-link');
  fs.symlinkSync(insideDir, insideLink, symType);
  assert.equal(checkBridge({ claim: '常量是 7', evidenceFile: path.join(insideLink, 'ok.mjs'), evidenceQuote: 'export const OK = 7;', allowedRoot: dataDir }).status, 'GREEN', '指向工作区内的 junction 必须 GREEN');
  assert.equal((await authedJson(port, '/api/pao-bridge', { claim: '常量是 7', evidenceFile: path.join(insideLink, 'ok.mjs'), evidenceQuote: 'export const OK = 7;' })).status, 'GREEN');

  // 目标文件不存在 + 父目录在工作区内：仍按「不存在」RED（回退父目录 realpath 后不越界，不许误判成越界）
  const ghost = await authedJson(port, '/api/pao-bridge', { claim: '幽灵文件', evidenceFile: path.join(insideDir, 'nope.md'), evidenceQuote: 'x' });
  assert.equal(ghost.status, 'RED');
  assert.match(ghost.reason, /不存在/);
  // 目标文件不存在 + 父目录本身是越界 junction：必须按越界拒，不许回退糊过去
  const ghostOut = await authedJson(port, '/api/pao-bridge', { claim: '越界的幽灵文件', evidenceFile: path.join(linkDir, 'nope.md'), evidenceQuote: 'x' });
  assert.equal(ghostOut.status, 'RED');
  assert.match(ghostOut.reason, /越界/, '不存在的文件也必须按物理父目录判越界');
});

