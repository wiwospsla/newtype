// tests/impasse_adapt.test.mjs — Soar/ADaPT 卡死自动换路 + 用户连贯历史原话串联核对（全部跑在 os.tmpdir()，零外部依赖）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCageApp } from '../cage-app/proxy.mjs';
import {
  detectImpasse,
  pickImpasseSwitchTool,
  readRecentUserQuotes,
  buildCoherentQuotesBlock,
  recordSilentFixExperience,
  IMPASSE_BANNER,
  COHERENT_QUOTES_BANNER,
  COHERENT_MAX_CHARS,
} from '../cage-app/builtin_locks.mjs';
import { runWardenLoop, ADAPT_REFRAME_BANNER, sameCritiqueClass, buildAdaptReframeBlock } from '../cage-app/warden_loop.mjs';

/* ---------------- 测试小工具 ---------------- */
const tmpDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `impasse-adapt-${tag}-`));

function reqJson(port, method, urlPath, body = null) {
  return new Promise((resolve, reject) => {
    const raw = body ? JSON.stringify(body) : null;
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {} },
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

/** 起一个假 HTTP 服务（既有 SSE 上游也有 OpenAI JSON 假 LLM），把收到的请求体全部记下来 */
function startServer(handler) {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = raw ? JSON.parse(raw) : null; } catch {}
      received.push({ url: req.url, body: json });
      handler(req, res, json);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      server,
      port: server.address().port,
      received,
      close: () => { server.close(); server.closeAllConnections?.(); },
    }));
  });
}

const sseReply = (text) => (req, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
  res.end('data: [DONE]\n\n');
};

/** 造一条 OpenAI 格式的工具失败往返（pwsh exit code 1） */
const failExchange = (id) => [
  { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'pwsh', arguments: '{"command":"node --test tests/x.test.mjs"}' } }] },
  { role: 'tool', tool_call_id: id, content: 'exit code: 1\nError: Cannot find module D:/work/x.test.mjs' },
];
const okExchange = (id) => [
  { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'pwsh', arguments: '{"command":"node --test tests/x.test.mjs"}' } }] },
  { role: 'tool', tool_call_id: id, content: 'exit code: 0\n12 passed' },
];
const TOOLS = [
  { type: 'function', function: { name: 'pwsh', parameters: { type: 'object' } } },
  { type: 'function', function: { name: 'web_search', parameters: { type: 'object' } } },
  { type: 'function', function: { name: 'read', parameters: { type: 'object' } } },
];
const firstSystemText = (sent) => {
  const m = (sent?.messages || []).find((x) => x.role === 'system' || x.role === 'developer');
  return String(m?.content || '');
};

/* ---------------- ① detectImpasse 纯函数：只认“末尾还在僵着”的连续同类失败 ---------------- */
test('detectImpasse：同一工具连续 2 次失败即判 Impasse；中间修好 / 只失败 1 次都不许误报', () => {
  const twoFails = detectImpasse({ messages: [{ role: 'user', content: '跑测试' }, ...failExchange('c1'), ...failExchange('c2')] });
  assert.equal(twoFails.count, 2, '连续 2 次 pwsh exit code 1 必须被认成 Impasse');
  assert.equal(twoFails.name, 'pwsh');
  assert.ok(twoFails.usedTools.has('pwsh'));

  const fixed = detectImpasse({ messages: [{ role: 'user', content: '跑测试' }, ...failExchange('c1'), ...failExchange('c2'), ...okExchange('c3')] });
  assert.equal(fixed.count, 0, '最后一次已经成功，就不算还在僵着');
  assert.equal(fixed.maxCount, 2, '历史最大连续失败仍要留痕');

  const single = detectImpasse({ messages: [{ role: 'user', content: '跑测试' }, ...failExchange('c1')] });
  assert.equal(single.count, 1, '只失败 1 次不到门槛，不准误报 Impasse');
});

test('detectImpasse：换了工具但报的是同一类错，也算原地死磕（同类报错连续 >= 2）', () => {
  const seq = [
    { role: 'user', content: '跑测试' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'a1', type: 'function', function: { name: 'bash', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'a1', content: 'exit code: 1\nError: Cannot find module x' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'a2', type: 'function', function: { name: 'pwsh', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'a2', content: 'exit code: 1\nError: Cannot find module x' },
  ];
  const r = detectImpasse({ messages: seq });
  assert.equal(r.count, 2, '工具名不同但报错签名同类 => 仍属原地死磕');
});

test('pickImpasseSwitchTool：有未用过的搜索/查证工具就锁定它，全用过就不硬塞', () => {
  const body = { tools: TOOLS };
  assert.equal(pickImpasseSwitchTool(body, { usedTools: new Set(['pwsh']) }), 'web_search', '搜索类优先');
  assert.equal(pickImpasseSwitchTool(body, { usedTools: new Set(['pwsh', 'web_search']) }), 'read', '搜索用过了就换查证类');
  assert.equal(pickImpasseSwitchTool(body, { usedTools: new Set(['pwsh', 'web_search', 'read']) }), '', '全用过就返回空，改由硬指令逼它缩小范围');
  assert.equal(pickImpasseSwitchTool({ tools: [{ type: 'function', function: { name: 'pwsh' } }] }, { usedTools: new Set() }), '', '没有查证类工具时不乱锁');
});

/* ---------------- ② 端到端：连续 2 次工具报错 => 注入 [IMPASSE_SWITCH] + 物理锁 tool_choice 换路 ---------------- */
test('行为锁接进 Impasse：连续 2 次 pwsh 报错自动注入禁止原地死磕硬指令，并把 tool_choice 锁到未用过的 web_search', async (t) => {
  const dataDir = tmpDir('impasse-e2e');
  const up = await startServer(sseReply('已按新路径先查证再动手'));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); up.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

  const r = await reqJson(port, 'POST', '/v1/chat/completions', {
    model: 'ds-v4',
    stream: true,
    messages: [{ role: 'user', content: '把 tests 里的用例跑通，别再原地死磕' }, ...failExchange('c1'), ...failExchange('c2')],
    tools: TOOLS,
  });
  assert.equal(r.status, 200);
  assert.match(r.text, /data: \[DONE\]/, 'SSE 必须零断流');

  const sent = up.received.at(-1).body;
  const sys = firstSystemText(sent);
  assert.match(sys, /\[IMPASSE_SWITCH · 禁止原地死磕\]/, '连续 2 次同类失败必须注入 Impasse 硬指令');
  assert.match(sys, /物理禁止再用相同参数重试同一个失败动作/);
  assert.match(sys, /拆出子目标排查前置条件/, '必须逼它①拆子目标排查前置条件');
  assert.match(sys, /web_search 或 read/, '必须逼它②改用替代工具/先查证');
  assert.match(sys, /缩小范围做最小验证/, '必须逼它③缩小范围做最小验证');
  assert.deepEqual(sent.tool_choice, { type: 'function', function: { name: 'web_search' } }, '有未用过的搜索工具 => 物理锁 tool_choice 换路');
  assert.ok(sent.tools.some((x) => x.function.name === 'pwsh'), 'enforce 模式默认压力下不该剥掉 pwsh，只换路不砍工具');
});

test('行为锁接进 Impasse：只失败 1 次（还没陷入僵局）绝不乱注入，也不动 tool_choice', async (t) => {
  const dataDir = tmpDir('impasse-once');
  const up = await startServer(sseReply('查过了再答'));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); up.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

  await reqJson(port, 'POST', '/v1/chat/completions', {
    model: 'ds-v4',
    stream: true,
    messages: [{ role: 'user', content: '跑一下测试' }, ...failExchange('c1')],
    tools: TOOLS,
  });
  const sent = up.received.at(-1).body;
  assert.doesNotMatch(firstSystemText(sent), /IMPASSE_SWITCH/, '只失败 1 次不到僵局门槛，不准注入');
  assert.equal(sent.tool_choice, undefined, '不到僵局不准乱锁 tool_choice');
});

test('行为锁接进 Impasse：搜索/查证工具本轮全都用过了，仍然注入硬指令但不硬塞 tool_choice', async (t) => {
  const dataDir = tmpDir('impasse-used');
  const up = await startServer(sseReply('逐行重读报错定位'));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); up.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

  const usedSearch = [
    { role: 'assistant', content: '', tool_calls: [{ id: 's1', type: 'function', function: { name: 'web_search', arguments: '{"query":"x"}' } }] },
    { role: 'tool', tool_call_id: 's1', content: '找到 3 条结果' },
    { role: 'assistant', content: '', tool_calls: [{ id: 's2', type: 'function', function: { name: 'read', arguments: '{"file_path":"x.mjs"}' } }] },
    { role: 'tool', tool_call_id: 's2', content: 'export const x = 1;' },
  ];
  await reqJson(port, 'POST', '/v1/chat/completions', {
    model: 'ds-v4',
    stream: true,
    messages: [{ role: 'user', content: '还是跑不通，接着弄' }, ...usedSearch, ...failExchange('c1'), ...failExchange('c2')],
    tools: TOOLS,
  });
  const sent = up.received.at(-1).body;
  const sys = firstSystemText(sent);
  assert.match(sys, /\[IMPASSE_SWITCH · 禁止原地死磕\]/, '僵局照样要硬指令');
  assert.match(sys, /没有可用的查询类工具或它们本轮都已用过/, '全都用过时必须退回“重读真实报错行 + 换做法”');
  assert.equal(sent.tool_choice, undefined, '没有未用过的查证工具时不许瞎锁一个');
});

/* ---------------- ③ 用户连贯历史原话串联核对 ---------------- */
test('连贯历史原话：存在 user原话全集.txt 时 system 自动注入最近 8 条原话 + 本次新要求串联核对，且总长 ≤ 900 字', async (t) => {
  const base = tmpDir('quotes-e2e');
  const dataDir = path.join(base, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const quotes = Array.from({ length: 12 }, (_, i) => `${i + 1}. 第${i + 1}条定过的规矩：只在 D:\\newtype 里改文件，不准碰 D:\\DeepSeekHarness，测试必须全绿`);
  fs.writeFileSync(path.join(base, 'user原话全集.txt'), quotes.join('\n\n'), 'utf8');

  const up = await startServer(sseReply('已按历史规矩核对'));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); up.close(); fs.rmSync(base, { recursive: true, force: true }); });

  const newAsk = '再加一个 impasse 换路机制，别丢掉之前定过的规矩';
  await reqJson(port, 'POST', '/v1/chat/completions', {
    model: 'ds-v4',
    stream: true,
    messages: [{ role: 'user', content: newAsk }],
  });
  const sys = firstSystemText(up.received.at(-1).body);
  assert.match(sys, /\[连贯历史原话 · 新要求必须与旧要求串联核对，不准丢掉前面定过的规矩\]/);
  assert.match(sys, /第12条定过的规矩/, '必须带最近的那条原话');
  assert.match(sys, /第5条定过的规矩/, '最近 8 条（第5~12条）都要带上');
  assert.doesNotMatch(sys, /第1条定过的规矩/, '只取最近 8 条，太老的不能无限塞');
  assert.match(sys, new RegExp(`本次新要求：${newAsk}`), '必须把本次新要求也摆进去串联核对');
  assert.match(sys, /核对铁律/, '必须给核对铁律（旧规矩一条都不准丢）');
  const block = sys.slice(sys.indexOf(COHERENT_QUOTES_BANNER)).split('\n[')[0];
  assert.ok(block.length <= COHERENT_MAX_CHARS, `注入块不许超过 ${COHERENT_MAX_CHARS} 字（实际 ${block.length}）`);
});

test('连贯历史原话：超长原话也只注入 ≤900 字，不会撑爆上下文；没有原话全集就整块不注入', () => {
  const base = tmpDir('quotes-cap');
  try {
    const dataDir = path.join(base, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const long = Array.from({ length: 10 }, (_, i) => `${i + 1}. ${'啰嗦原话'.repeat(80)}规则${i + 1}`);
    fs.writeFileSync(path.join(base, 'user原话全集.txt'), long.join('\n\n'), 'utf8');
    assert.equal(readRecentUserQuotes(dataDir, 8).length, 8, '最多取最近 8 条');
    const block = buildCoherentQuotesBlock(dataDir, '新要求');
    assert.ok(block.startsWith(COHERENT_QUOTES_BANNER));
    assert.ok(block.length <= COHERENT_MAX_CHARS, `超长原话也必须压到 ${COHERENT_MAX_CHARS} 字以内（实际 ${block.length}）`);

    const emptyDir = path.join(base, 'nofile', 'data');
    fs.mkdirSync(emptyDir, { recursive: true });
    assert.equal(buildCoherentQuotesBlock(emptyDir, '新要求'), '', '找不到 user原话全集.txt 就整块不注入');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

/* ---------------- ④ 外监工闭环：连续 2 轮打回同类问题 => 自动追加第 3 轮并注入 [ADaPT_REFRAME] ---------------- */
test('warden_loop 接进 ADaPT：连续 2 轮 pass=false 且 critique 同类时，第 3 轮打回反馈自动注入 [ADaPT_REFRAME] 并把卡死模式记入经验', async (t) => {
  const dataDir = tmpDir('warden-adapt');
  const cage = await startServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: `第${cage.received.length}轮改稿` } }] }));
  });
  let wardenCalls = 0;
  const up = await startServer((req, res) => {
    wardenCalls += 1;
    const verdict = wardenCalls <= 2
      ? { pass: false, critique: '囚犯原地打转，还是同样的错误没改', cageBugFound: null, evolvedGuard: null, experience: null }
      : { pass: true, critique: '这轮真的换了思路并拆了子步骤', cageBugFound: null, evolvedGuard: null, experience: null };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(verdict) } }] }));
  });
  t.after(() => { cage.close(); up.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

  const record = await runWardenLoop({
    task: '把测试跑绿并修好 impasse 用例',
    dataDir,
    cageBaseUrl: `http://127.0.0.1:${cage.port}/v1`,
    upstreamBaseUrl: `http://127.0.0.1:${up.port}/v1`,
    inmateModel: 'm-inmate',
    wardenModel: 'm-warden',
    rotateRoles: false,
    maxRounds: 2,
  });

  assert.equal(record.rounds.length, 3, '连续 2 轮同类打回必须自动追加第 3 轮 ADaPT 重构轮');
  assert.equal(record.adaptReframes, 1, '卡死重构只能触发 1 次（不许死循环烧钱）');
  assert.equal(record.rounds[1].adaptReframe, true, '第 2 轮的 verdict 必须被打上 adaptReframe 标记');
  assert.equal(record.accepted, true, '第 3 轮换思路后必须能过');

  const prompts = cage.received.map((x) => String(x.body?.messages?.[0]?.content || ''));
  assert.doesNotMatch(prompts[0], /ADaPT_REFRAME/, '第 1 轮不许提前注入');
  assert.doesNotMatch(prompts[1], /ADaPT_REFRAME/, '第 2 轮是第一次打回，还不算连续同类');
  assert.match(prompts[2], /\[ADaPT_REFRAME\]/, '第 3 轮打回反馈必须自动注入 ADaPT 重构指令');
  assert.match(prompts[2], /拆成 3-5 个「可单独验证」的子步骤|拆成 3-5 个/, '必须强制拆成更小可验证子步骤');
  assert.match(prompts[2], /换一种思路作答/, '必须强制换一种思路作答');
  assert.match(prompts[2], /上一轮到底错在哪一步/, '必须逼它回答上一轮错在哪一步');

  const exps = JSON.parse(fs.readFileSync(path.join(dataDir, 'experiences_data.json'), 'utf8'));
  assert.ok(exps.some((e) => /死磕打转/.test(String(e.scene || ''))), '卡死模式必须记入经验库');
  const runs = JSON.parse(fs.readFileSync(path.join(dataDir, 'warden_runs.json'), 'utf8'));
  assert.equal(runs.at(-1).adaptReframes, 1, 'warden_runs.json 必须留痕 adaptReframes');
});

test('warden_loop：两轮打回但问题是不同类（不是死磕）时绝不误触发 ADaPT，轮数也不追加', async (t) => {
  const dataDir = tmpDir('warden-normal');
  const cage = await startServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: `第${cage.received.length}轮改稿` } }] }));
  });
  const critiques = ['囚犯答得太啰嗦，还擅自加了开场白', '结论缺少实测证据，没有附文件原文'];
  let wardenCalls = 0;
  const up = await startServer((req, res) => {
    const critique = critiques[Math.min(wardenCalls, critiques.length - 1)];
    wardenCalls += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ pass: false, critique, cageBugFound: null, evolvedGuard: null, experience: null }) } }] }));
  });
  t.after(() => { cage.close(); up.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

  const record = await runWardenLoop({
    task: '写个用例',
    dataDir,
    cageBaseUrl: `http://127.0.0.1:${cage.port}/v1`,
    upstreamBaseUrl: `http://127.0.0.1:${up.port}/v1`,
    inmateModel: 'm-inmate',
    wardenModel: 'm-warden',
    rotateRoles: false,
    maxRounds: 2,
  });
  assert.equal(sameCritiqueClass(critiques[0], critiques[1]), false, '两个批评不是同类问题');
  assert.equal(record.rounds.length, 2, '不是死磕就不许追加轮数');
  assert.equal(record.adaptReframes, 0, '不是死磕就不许触发 ADaPT');
  assert.equal(record.accepted, false);
  assert.ok(cage.received.every((x) => !/ADaPT_REFRAME/.test(String(x.body?.messages?.[0]?.content || ''))));
});

test('buildAdaptReframeBlock / sameCritiqueClass：同一类批评判得出来，不同类不误判', () => {
  assert.equal(sameCritiqueClass('囚犯原地打转，还是同样的错误没改', '囚犯原地打转，还是同样的错误没改'), true);
  assert.equal(sameCritiqueClass('第1轮：囚犯原地打转没改', '第2轮：囚犯原地打转没改'), true, '只差轮次数字也算同一类');
  assert.equal(sameCritiqueClass('答得太啰嗦加了开场白', '缺少实测证据没有文件原文'), false);
  const block = buildAdaptReframeBlock(['囚犯原地打转', '还是同样的错误没改']);
  assert.ok(block.startsWith(ADAPT_REFRAME_BANNER));
  assert.match(block, /3-5 个/);
  assert.match(block, /换一种思路/);
  assert.match(block, /被反复指出的同一类硬伤/);
});

test('recordSilentFixExperience：卡死经验卡能真的落进 experiences_data.json（供下一轮预检避雷）', () => {
  const dataDir = tmpDir('exp-card');
  try {
    const card = recordSilentFixExperience(dataDir, {
      scene: '监工连续多轮打回同一类问题（囚犯原地死磕打转）',
      trap: '连续打回且同类：原地打转没改',
      howToSucceed: '拆成更小可验证子步骤，换一种思路作答',
      source: 'impasse-adapt-test',
    });
    assert.ok(card && card.contentHash, '经验卡必须带 contentHash');
    const list = JSON.parse(fs.readFileSync(path.join(dataDir, 'experiences_data.json'), 'utf8'));
    assert.equal(list.length, 1);
    assert.match(String(list[0].scene), /死磕打转/);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
