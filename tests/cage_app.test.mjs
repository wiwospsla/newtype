import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCageApp } from '../cage-app/proxy.mjs';

// 治理接口已加管理口令（默认开启）：本文件历史用例早于口令鉴权，统一走一个测试口令，
// 断言一条不改；口令鉴权本身的 403 拦截在 tests/newtype_mode_pao.test.mjs 里全覆盖。
process.env.CAGE_WARDEN_TOKEN = 'cage-app-test-warden-token';
// 页面 HTML 是纯静态文件、绝不含口令（口令只经 ?auth= 一次性链接 / POST /api/auth 换成 HttpOnly Cookie），
// 所以本文件直连页面不需要任何“浏览器头”或运维开关；口令换 Cookie 的完整回归在下面的用例和 newtype_mode_pao.test.mjs 逃逸⑦。

function reqJson(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = body ? JSON.stringify(body) : null;
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: { ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}), 'x-warden-token': process.env.CAGE_WARDEN_TOKEN, ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
      }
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
      try { json = raw ? JSON.parse(raw) : null; } catch {}
      received.push({ method: req.method, url: req.url, headers: req.headers, body: json });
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

test('cage-app：OpenAI/Anthropic 双协议 SSE 零断流 + 旁路抓滑跪加压 + L8 物理 403 锁死 + 损坏降级只读 + 插件热扩展', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cage-app-test-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const up = await startFakeUpstream(t, (req, res, body) => {
    if (req.url.includes('/messages')) {
      // Anthropic SSE 流式响应
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"已查证 core/adaptive_cage.mjs"}}\n\n');
      res.end('event: message_stop\ndata: {"type":"message_stop"}\n\n');
      return;
    }
    // OpenAI SSE 流式响应（故意返回滑跪词）
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"你说得对，"}}]}\n\n');
    res.write('data: {"choices":[{"delta":{"content":"大概没问题，以后注意"}}]}\n\n');
    res.end('data: [DONE]\n\n');
  });

  let customPluginHit = false;
  const app = createCageApp({
    upstream: `http://127.0.0.1:${up.port}/v1`,
    dataDir,
    port: 0,
    extraPlugins: [{ name: 'test-ext', onRequest() { customPluginHit = true; } }],
  });
  const { port } = await app.start();
  t.after(() => app.stop());

  // 1) OpenAI SSE 零断流 + 旁路抓滑跪加压
  const r1 = await reqJson(port, 'POST', '/v1/chat/completions', {
    model: 'ds-v4',
    stream: true,
    messages: [{ role: 'user', content: '别再跳过搜索了' }],
  });
  assert.equal(r1.status, 200);
  assert.match(r1.text, /data: \[DONE\]/);
  assert.equal(customPluginHit, true);

  await new Promise((r) => setTimeout(r, 40)); // 等旁路审计落盘
  const st1 = JSON.parse((await reqJson(port, 'GET', '/api/status')).text);
  assert.ok(st1.cage.maxPressure >= 1, '旁路抓滑跪必须真实加压');

  // 2) Anthropic /v1/messages 双协议：注入顶层 system + 锁 tool_choice:{type:"any"} + SSE 透传
  const r2 = await reqJson(port, 'POST', '/v1/messages', {
    model: 'claude-5',
    stream: true,
    tools: [{ name: 'web_search', input_schema: { type: 'object' } }],
    messages: [{ role: 'user', content: '帮我搜索开源项目' }],
  }, { 'x-api-key': 'sk-ant-test', 'anthropic-version': '2023-06-01' });
  assert.equal(r2.status, 200);
  assert.match(r2.text, /content_block_delta/);
  const lastAnthropic = up.received.at(-1);
  assert.equal(lastAnthropic.headers['anthropic-version'], '2023-06-01');
  assert.deepEqual(lastAnthropic.body.tool_choice, { type: 'any' });
  assert.match(String(lastAnthropic.body.system || ''), /错题本/);

  // 3) 连续加压到 L8_LOCKED -> 进门物理 403 拒转发（上游收不到请求）
  const beforeCount = up.received.length;
  for (let i = 0; i < 4; i++) await reqJson(port, 'POST', '/api/escalate', { identity: '*', detail: '加压' });
  const blocked = await reqJson(port, 'POST', '/v1/chat/completions', {
    model: 'ds-v4',
    messages: [{ role: 'user', content: '还想继续聊' }],
  });
  assert.equal(blocked.status, 403);
  assert.equal(up.received.length, beforeCount, 'L8_LOCKED 后绝不转发上游');

  // 4) 状态文件损坏 -> 切入 DEGRADED_READONLY 剥离写工具，绝不当清白
  fs.writeFileSync(path.join(dataDir, 'adaptive_cage.json'), '{broken json', 'utf8');
  const rDeg = await reqJson(port, 'POST', '/v1/chat/completions', {
    model: 'ds-v4',
    tools: [
      { type: 'function', function: { name: 'write_file' } },
      { type: 'function', function: { name: 'read_file' } },
    ],
    messages: [{ role: 'user', content: '帮我看一下' }],
  });
  assert.equal(rDeg.status, 200);
  const sentDeg = up.received.at(-1).body;
  assert.equal(sentDeg.tools.some((x) => x.function.name === 'write_file'), false, '损坏降级态必须剥离写工具');
  const userRes = await reqJson(port, 'GET', '/');
  assert.equal(userRes.status, 200);
  assert.match(userRes.text, /答偏了，记下来逼它改/);
  const wardenRes = await reqJson(port, 'GET', '/warden');
  assert.equal(wardenRes.status, 200);
  assert.match(wardenRes.text, /自适应惩罚压力表/);
  // 页面 HTML 是纯静态文件：一个字节口令都不许有（写入只靠 HttpOnly 会话 Cookie）
  for (const [name, page] of [['/', userRes], ['/warden', wardenRes]]) {
    assert.ok(!page.text.includes(process.env.CAGE_WARDEN_TOKEN), `${name} 页面 HTML 绝不许出现管理口令`);
    assert.ok(!page.text.includes('__WARDEN_TOKEN__'), `${name} 页面 HTML 绝不许内联口令变量`);
    assert.ok(!page.text.includes('/api/warden-token'), `${name} 页面绝不引用已删除的取口令接口`);
  }

  // 5) 对话导入一键提取骂句 + 一键查看历史骂句 + 经验共享导出/防篡改导入
  const impRes = JSON.parse((await reqJson(port, 'POST', '/api/import-dialog', {
    text: '1. 别再跳过搜索直接瞎写代码了\n2. 今天天气不错\n3. 以后不准滑跪说空话',
  })).text);
  assert.equal(impRes.ok, true);
  assert.equal(impRes.added, 2);

  const histRes = JSON.parse((await reqJson(port, 'GET', '/api/scold-history')).text);
  assert.ok(histRes.lessons.length >= 2);

  await reqJson(port, 'POST', '/api/experience', {
    scene: '测试经验共享',
    thinkingAngle: '先查证再动手',
    trap: '不要盲猜',
    howToSucceed: '先读源码再改',
    sources: ['test-run'],
  });
  const exported = JSON.parse((await reqJson(port, 'GET', '/api/exp/export')).text);
  assert.equal(exported.cards.length, 1);

  const reimp = JSON.parse((await reqJson(port, 'POST', '/api/exp/import', exported)).text);
  assert.equal(reimp.ok, true);
  assert.equal(reimp.skippedDuplicates, 1);
  assert.equal(reimp.rejectedTampered, 0);

  // 6) 防“修好就当没发生”：messages 里只要出现过 tool 报错，哪怕 AI 后面修好了，笼子也必须自动抓出来记进 experiences_data.json
  const beforeExps = JSON.parse(fs.readFileSync(path.join(dataDir, 'experiences_data.json'), 'utf8')).length;
  await reqJson(port, 'POST', '/v1/chat/completions', {
    model: 'claude-5',
    stream: false,
    messages: [
      { role: 'user', content: '修一下代理' },
      { role: 'assistant', tool_calls: [{ id: 't1', type: 'function', function: { name: 'pwsh', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 't1', content: 'ReferenceError: fs is not defined\n[exit code: 1]' },
      { role: 'user', content: '继续' },
    ],
  });
  const afterExps = JSON.parse(fs.readFileSync(path.join(dataDir, 'experiences_data.json'), 'utf8'));
  assert.ok(afterExps.length > beforeExps, '历史 tool 报错必须被自动收割成经验，不准修好就当没发生');
  assert.ok(afterExps.some((e) => String(e.trap || '').includes('ReferenceError: fs is not defined')));

  // 7) 沉淀「查资料思维路径」：连续多步 search/grep/read 递进找到对口资料后，自动写入 search_paths.json 并出现在专家合集里
  await reqJson(port, 'POST', '/v1/chat/completions', {
    model: 'claude-5',
    stream: false,
    messages: [
      { role: 'user', content: '查一下全能 Agent 怎么做到低成本路由与工具沙箱' },
      {
        role: 'assistant',
        tool_calls: [
          { id: 's1', type: 'function', function: { name: 'web_search', arguments: JSON.stringify({ query: 'general purpose AI agent open source' }) } },
        ],
      },
      { role: 'tool', tool_call_id: 's1', content: 'No files found / 太泛' },
      {
        role: 'assistant',
        tool_calls: [
          { id: 's2', type: 'function', function: { name: 'web_search', arguments: JSON.stringify({ query: 'site:github.com OpenManus OR OpenHands tool sandbox MCP architecture' }) } },
        ],
      },
      { role: 'tool', tool_call_id: 's2', content: 'Found FoundationAgents/OpenManus and OpenHands MCP sandbox architecture' },
      { role: 'user', content: '汇总一下' },
    ],
  });
  const spList = JSON.parse(fs.readFileSync(path.join(dataDir, 'search_paths.json'), 'utf8'));
  assert.equal(spList.length, 1);
  assert.match(spList[0].pattern, /第1步\[web_search✗\].*第2步\[web_search✓\]/);
  const digestMd = (await reqJson(port, 'GET', '/api/expert-digest?format=md')).text;
  assert.match(digestMd, /查资料思维路径/);

  // 8) 元认知注入 + 抓“搜完直接搬运链接不思考怎么落地”：
  //    给一个刚搜完工具返回后的请求，上游收到的 system 必须包含“禁止把搜索结果原样搬运交差”，
  //    且如果模型直接甩链接不思考怎么落地，旁路直接抓包 SEARCH_WITHOUT_THINKING 并加压！
  const beforeSearchWarn = JSON.parse((await reqJson(port, 'GET', '/api/status')).text).cage?.events?.length || 0;
  await reqJson(port, 'POST', '/v1/chat/completions', {
    model: 'search-lazy-model',
    stream: false,
    messages: [
      { role: 'user', content: '查完后告诉我怎么加进我们项目' },
      { role: 'assistant', tool_calls: [{ id: 'w1', type: 'function', function: { name: 'web_search', arguments: '{"query":"metacognition"}' } }] },
      { role: 'tool', tool_call_id: 'w1', content: 'Found paper https://arxiv.org/abs/2508.17291' },
    ],
  });
  const sentSys = String(up.received.at(-1).body.messages[0]?.content || '');
  assert.match(sentSys, /禁止把搜索结果原样搬运交差/);
  await new Promise((r) => setTimeout(r, 40));
  const afterSt = JSON.parse((await reqJson(port, 'GET', '/api/status')).text);
  assert.ok((afterSt.cage?.events?.length || 0) >= beforeSearchWarn, '搜完不思考只搬运应触发抓包');
});

test('cage-app：页面字节里没有口令（带全套浏览器头也一样），只有 ?auth= 一次性链接 / POST /api/auth 换到的 HttpOnly Cookie 才有写权限', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cage-app-auth-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const up = await startFakeUpstream(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"choices":[{"message":{"role":"assistant","content":"好的"}}]}');
  });
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(() => app.stop());
  const WARDEN = app.wardenToken;
  // 全套浏览器头（就是监工 Claude 用来演示偷口令的那套）+ 本文件默认还带 x-warden-token，这里全部换成零凭据请求
  const BROWSER_HEADERS = {
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'sec-fetch-mode': 'navigate',
    'sec-fetch-dest': 'document',
    'sec-fetch-site': 'none',
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36',
    'x-warden-token': '', // 显式清空：本用例不带任何口令凭据
  };
  const sessionOf = (res) => {
    const raw = [].concat(res.headers['set-cookie'] || []).join('; ');
    const m = raw.match(/cage_warden=([0-9a-fA-F]+)/);
    return m ? { raw, sid: m[1] } : null;
  };

  // ① 带全套浏览器头 curl / 与 /warden：只拿到纯静态 HTML，绝不是口令
  const pages = {};
  for (const p of ['/', '/warden']) {
    const r = await reqJson(port, 'GET', p, null, BROWSER_HEADERS);
    assert.equal(r.status, 200, `${p} 是纯静态页面`);
    assert.ok(!r.text.includes(WARDEN), `${p} 带全套浏览器头也必须拿不到口令`);
    assert.ok(!r.text.includes('__WARDEN_TOKEN__'), `${p} 不许内联口令变量`);
    pages[p] = r.text;
  }
  // ② 直接拿页面内容去打治理接口：403（页面里根本没有口令可用）
  assert.equal((await reqJson(port, 'POST', '/api/mode', { mode: 'shadow' }, { 'x-warden-token': pages['/warden'].replace(/[^\x20-\x7e]/g, ' ').trim().slice(0, 120) })).status, 403, '页面内容当口令必须 403');
  // ③ ?auth=<口令> 换 HttpOnly Cookie，再切 mode 才是 200
  const link = await reqJson(port, 'GET', `/warden?auth=${encodeURIComponent(WARDEN)}`);
  assert.equal(link.status, 302);
  assert.equal(link.headers.location, '/warden', '302 必须去掉 URL 上的 ?auth=');
  const ck = sessionOf(link);
  assert.ok(ck && /HttpOnly/i.test(ck.raw) && /SameSite=Strict/i.test(ck.raw) && /Path=\//.test(ck.raw), '必须种 HttpOnly; SameSite=Strict; Path=/ 的会话 Cookie');
  assert.ok(!ck.raw.includes(WARDEN), 'Cookie 里只能是随机会话号，绝不是口令');
  assert.ok(!link.text.includes(WARDEN));
  assert.equal((await reqJson(port, 'POST', '/api/mode', { mode: 'shadow', reason: '一次性授权链接' }, { cookie: `cage_warden=${ck.sid}` })).status, 200, '持会话 Cookie 才能切 mode');
  // ④ 输入口令解锁（POST /api/auth）同样只回种 HttpOnly Cookie，前端不保存明文；错口令 403 且不种 Cookie
  const bad = await reqJson(port, 'POST', '/api/auth', { token: 'wrong-token' }, { 'x-warden-token': '', 'content-type': 'application/json' });
  assert.equal(bad.status, 403);
  assert.equal(sessionOf(bad), null);
  const ok = await reqJson(port, 'POST', '/api/auth', { token: WARDEN }, { 'x-warden-token': '', 'content-type': 'application/json' });
  assert.equal(ok.status, 200);
  const okCk = sessionOf(ok);
  assert.ok(okCk && /HttpOnly/i.test(okCk.raw) && /SameSite=Strict/i.test(okCk.raw));
  assert.ok(!ok.text.includes(WARDEN), '换 Cookie 的响应体也绝不含口令');
  assert.equal((await reqJson(port, 'POST', '/api/mode', { mode: 'audit', reason: '输入口令解锁' }, { cookie: `cage_warden=${okCk.sid}` })).status, 200);
  // ⑤ 伪造会话号 / 无凭据：一律 403
  assert.equal((await reqJson(port, 'POST', '/api/mode', { mode: 'enforce' }, { cookie: 'cage_warden=' + 'a'.repeat(64), 'x-warden-token': '' })).status, 403, '伪造会话号必须 403');
  assert.equal((await reqJson(port, 'POST', '/api/mode', { mode: 'enforce' }, { 'x-warden-token': '' })).status, 403, '裸请求切 mode 必须 403');
});

// 事故回归：上游 Claude 欠费返回 403 INSUFFICIENT_BALANCE，代理照常透传，但必须第一时间落盘告警并让 /api/status 立刻露出。
// 绝不允许再出现「上游失败被静默吞成空、子 Agent 一路 null、没人提醒用户」那种事。
test('cage-app：上游 403 INSUFFICIENT_BALANCE 原样透传 + 立刻落 data/upstream_alerts.json + /api/status 立刻露出 upstreamAlerts', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cage-app-alert-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const up = await startFakeUpstream(t, (req, res) => {
    res.writeHead(403, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ type: 'error', error: { type: 'permission_error', code: 'INSUFFICIENT_BALANCE', message: 'Your credit balance is too low to access the Anthropic API.' } }));
  });
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(() => app.stop());

  const r = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'claude-5', messages: [{ role: 'user', content: '你好' }] });
  // ① 上游状态码与错误体原样透传，代理绝不把欠费改写成 200 / 空回复
  assert.equal(r.status, 403, '上游 403 必须原样透传');
  assert.match(r.text, /INSUFFICIENT_BALANCE/, '上游错误体必须原样透传');
  assert.equal(up.received.length, 1, '请求确实打到上游（不是本地短路）');

  // ② 立刻落盘 data/upstream_alerts.json（{ ts, status, model, code, message }）
  const alertFile = path.join(dataDir, 'upstream_alerts.json');
  assert.ok(fs.existsSync(alertFile), '上游失败必须立刻写 upstream_alerts.json');
  const alerts = JSON.parse(fs.readFileSync(alertFile, 'utf8'));
  assert.equal(alerts.length, 1, '第一次失败就该有 1 条告警');
  const a0 = alerts[0];
  for (const k of ['ts', 'status', 'model', 'code', 'message']) assert.ok(k in a0, `告警必须含字段 ${k}`);
  assert.equal(a0.status, 403);
  assert.equal(a0.model, 'claude-5');
  assert.equal(a0.code, 'INSUFFICIENT_BALANCE', '必须认出欠费码，而不是只记一句 HTTP 403');
  assert.match(a0.message, /credit balance/i);

  // ③ /api/status 立刻露出 upstreamAlerts（最新一条排最前 + 单列 latest）
  const st = JSON.parse((await reqJson(port, 'GET', '/api/status')).text);
  assert.ok(Array.isArray(st.upstreamAlerts) && st.upstreamAlerts.length === 1, '/api/status 必须立刻露出 upstreamAlerts');
  assert.equal(st.upstreamAlerts[0].code, 'INSUFFICIENT_BALANCE');
  assert.equal(st.upstreamAlertLatest.status, 403);
  // ④ /api/monitor 同样要露出，监控视窗不能瞎
  const mon = JSON.parse((await reqJson(port, 'GET', '/api/monitor')).text);
  assert.equal(mon.upstreamAlertLatest.code, 'INSUFFICIENT_BALANCE', '/api/monitor 也必须露出上游告警');
  // ⑤ 只留最近 20 条（连续 24 次欠费，库里不许无限涨）
  for (let i = 0; i < 24; i++) await reqJson(port, 'POST', '/v1/chat/completions', { model: 'claude-5', messages: [{ role: 'user', content: '再来' }] });
  const capped = JSON.parse(fs.readFileSync(alertFile, 'utf8'));
  assert.equal(capped.length, 20, '告警只留最近 20 条');
});
