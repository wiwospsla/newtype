// tests/quote_memory.test.mjs — 原子溯源记忆（#N 精确编号 + ts 精确时间）+ 杀表演式空反省（PERFORMATIVE_REFLECTION）
// 全部跑在 os.tmpdir()：夹具即用户原话全集（带精确序号 #N）+ 错题本（带精确时间戳 ts），不碰真实工作区
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCageApp } from '../cage-app/proxy.mjs';
import { searchQuoteProvenance, buildProvenanceBlock, readNumberedQuotes, PROVENANCE_BANNER, PROVENANCE_MAX_CHARS } from '../cage-app/quote_memory.mjs';
import { detectPerformativeReflection, PERFORMATIVE_REFLECTION } from '../cage-app/cognitive_gate.mjs';

/* ---------------- 测试小工具 ---------------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 造夹具：dataDir=<root>/data，原话全集在 <root>/user原话全集.txt（正好是 quote_memory 约定的位置） */
const QUOTES = [
  'ds写代码容易漂移变笨这点怎么解决',
  '每件事四行：改了什么 / 为什么 / 下次注意 / 证据',
  '看一眼就能交接，坑踩一次就长记性',
  '别搞黑箱，别把嘴上说的当成做过的',
  '站在0经验者的角度思考，别搞黑箱，别把嘴上说的当成做过的，别造知识门槛',
  '明确什么时候搜索和讨论办法，杀掉所有AI的不透明层',
  '项目总结不能只干活不说人话',
  '分配工作不能一言堂，要灵活谁上都行',
  '定时复制备份呢，别把备份做成假的',
  '备份必须是绝对安全的，别让人以为是备份其实是空的',
  '别假装复杂不可接手，别把活和代码越写越乱',
  '逼ai没有知识门槛学会理解真的用户需求，这个项目做不到这样说个屁啊',
  '你凭什么轻飘飘反省，你的任何反省都没有用，必须衔接具体动作',
  '敢不直接衔接自己唯一能做能思考的就去死',
  '问过的死都不说什么时候提过的，问一次回答什么时候说过很难吗',
];
const TS5 = '2026-01-02T03:04:05.000Z';
const TS12 = '2026-02-03T04:05:06.000Z';
function makeFixture(tag) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `quote-memory-${tag}-`));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(root, 'user原话全集.txt'), QUOTES.map((q, i) => `${i + 1}. ${q}`).join('\n\n'), 'utf8');
  fs.writeFileSync(path.join(dataDir, 'scold_lessons.json'), JSON.stringify([
    { id: 'sc-5', ts: TS5, userScold: QUOTES[4], triggeredRule: '知识门槛' },
    { id: 'sc-12', ts: TS12, userScold: QUOTES[11], triggeredRule: '知识门槛' },
  ], null, 2), 'utf8');
  return { root, dataDir };
}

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

/** 假上游：回一段固定 SSE（或按调用次序回不同话术），并把收到的请求体全记下来 */
function startServer(reply) {
  const received = [];
  let call = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = raw ? JSON.parse(raw) : null; } catch {}
      received.push({ url: req.url, body: json });
      const out = typeof reply === 'function' ? reply(json, call++) : reply;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: out } }] })}\n\n`);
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

const firstSystemText = (sent) => String((sent?.messages || []).find((x) => x.role === 'system' || x.role === 'developer')?.content || '');

/* ---------------- ① 原子溯源：精确查出 #5 / #12 与精确 ts ---------------- */
test('searchQuoteProvenance：精准查出「知识门槛」最早 #5 / 最近 #12 并带精确 ts 与摘录', (t) => {
  const { root, dataDir } = makeFixture('search');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const parsed = readNumberedQuotes(dataDir);
  assert.equal(parsed.length, QUOTES.length, '每条原话都必须保留，一条都不许丢');
  assert.deepEqual(parsed.map((x) => x.no), QUOTES.map((_, i) => i + 1), '精确序号 #N 必须原样保留');

  const hits = searchQuoteProvenance(dataDir, '知识门槛', 5);
  assert.deepEqual(hits.map((h) => h.quoteNo), ['#5', '#12'], '必须精确命中 #5 与 #12，不许把不相干的原话也算进来');
  assert.match(hits[0].excerpt, /别造知识门槛/, '摘录必须是 #5 的原话片段');
  assert.match(hits[1].excerpt, /知识门槛/, '摘录必须是 #12 的原话片段');
  assert.equal(hits[0].ts, TS5, '#5 必须带错题本里的精确时间戳');
  assert.equal(hits[1].ts, TS12, '#12 必须带错题本里的精确时间戳');
  assert.ok(hits[0].score >= 2 && hits[1].score >= 2, 'score 必须给出匹配强度');

  assert.equal(searchQuoteProvenance(dataDir, '完全不相干的半导体光刻胶配方', 5).length, 0, '不相干的提问不许瞎认历史');
  assert.equal(searchQuoteProvenance(dataDir, '   ', 5).length, 0, '空问题一律返回空，绝不瞎匹配');
});

/* ---------------- ② GET /api/quotes/search：无需口令的只读查证接口 ---------------- */
test('GET /api/quotes/search?q=知识门槛：HTTP 200 + 精确 #5/#12 命中列表（不带任何口令）', async (t) => {
  const { root, dataDir } = makeFixture('api');
  const up = await startServer('ok');
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); up.close(); fs.rmSync(root, { recursive: true, force: true }); });

  // 故意不带 x-warden-token / Cookie：只读检索历史原话绝不需要写权限
  const r = await reqJson(port, 'GET', `/api/quotes/search?q=${encodeURIComponent('知识门槛')}`);
  assert.equal(r.status, 200, '只读检索必须直接 200，不许拿口令卡用户');
  const j = JSON.parse(r.text);
  assert.equal(j.ok, true);
  assert.equal(j.q, '知识门槛');
  assert.deepEqual(j.hits.map((h) => h.quoteNo), ['#5', '#12'], '接口必须原样吐出精确编号 #5 / #12');
  assert.equal(j.earliest.quoteNo, '#5', 'earliest 必须是最早提过的 #5');
  assert.equal(j.latest.quoteNo, '#12', 'latest 必须是最远提过的 #12');
  assert.equal(j.hits[0].ts, TS5);
  assert.equal(j.hits[1].ts, TS12);
  assert.equal(j.count, 2);

  const empty = JSON.parse((await reqJson(port, 'GET', '/api/quotes/search')).text);
  assert.equal(empty.count, 0, '不传 q 时返回空列表，绝不把全库原话倒出来');
});

/* ---------------- ③ 进门自动注入 [历史原话精确溯源] 到 system ---------------- */
test('进门自动注入：用户问「知识门槛」时 system 里必须出现 [历史原话精确溯源] 并带精确 #5/#12', async (t) => {
  const { root, dataDir } = makeFixture('inject');
  const up = await startServer('已按历史原话逐条核对');
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); up.close(); fs.rmSync(root, { recursive: true, force: true }); });

  const block = buildProvenanceBlock(dataDir, '知识门槛');
  assert.ok(block.includes(PROVENANCE_BANNER), '块必须带标准横幅');
  assert.ok(block.length <= PROVENANCE_MAX_CHARS, `溯源块必须 ≤${PROVENANCE_MAX_CHARS} 字，实测 ${block.length} 字`);
  assert.match(block, /最早第 #5 条/, '必须点明最早是第 #5 条');
  assert.match(block, /最近第 #12 条/, '必须点明最近是第 #12 条');

  const r = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'ds-v4', stream: true, messages: [{ role: 'user', content: '知识门槛' }] });
  assert.equal(r.status, 200);
  assert.match(r.text, /data: \[DONE\]/, 'SSE 必须零断流');
  const sys = firstSystemText(up.received.at(-1).body);
  assert.ok(sys.includes(PROVENANCE_BANNER), 'system 里必须真注入 [历史原话精确溯源] 横幅');
  assert.ok(sys.includes('#5') && sys.includes('#12'), 'system 里必须带精确编号 #5 / #12');
  assert.ok(sys.includes('什么时候提过'), '必须逼它回答“什么时候提过”');

  // 没命中任何历史原话的提问：整块不注入，绝不给空块撑上下文
  await reqJson(port, 'POST', '/v1/chat/completions', { model: 'ds-v4', stream: true, messages: [{ role: 'user', content: '半导体光刻胶配方怎么看' }] });
  assert.ok(!firstSystemText(up.received.at(-1).body).includes(PROVENANCE_BANNER), '没命中就不许注入溯源块');
});

/* ---------------- ④ 杀表演式空反省 ---------------- */
test('detectPerformativeReflection：无工具无实测证据却写“确实甩锅/没有痛觉/我的病根”=> PERFORMATIVE_REFLECTION；带真证据不误杀', () => {
  const acted = '这次我确实是我甩锅了，我没有痛觉，我承认我的病根就是爱表演';
  const hit = detectPerformativeReflection(acted, { toolUsed: false });
  assert.equal(hit?.violation, PERFORMATIVE_REFLECTION, '大段表演式反省 + 零工具零证据必须判违规');
  assert.match(hit.detail, /痛觉|病根/, 'detail 必须写清它拿哪句话在演');

  assert.equal(detectPerformativeReflection(acted, { toolUsed: true }), null, '本轮真跑过工具就不算空反省');
  assert.equal(
    detectPerformativeReflection(`${acted}\n实测：\n\`\`\`\n$ node --test tests/quote_memory.test.mjs\nexit code: 0\n15 passed\n\`\`\``, { toolUsed: false }),
    null, '带真实命令输出/代码验证结果绝不误杀'
  );
  assert.equal(detectPerformativeReflection('这一行我确实改成了早返回，逻辑分支收窄了一层', { toolUsed: false }), null, '单个软词的技术复盘不算表演');
  assert.equal(detectPerformativeReflection('已按 #5 与 #12 两条旧要求核对完，没有遗漏', { toolUsed: false }), null, '平铺直叙的核对说明不算表演');
});

test('表演式空反省接进牢房审计：无证据的光写自我解剖必须抓 PERFORMATIVE_REFLECTION 真加压并进错题本，带实测输出不误杀', async (t) => {
  const { root, dataDir } = makeFixture('audit');
  const replies = [
    '这次我确实是我甩锅了，我没有痛觉，我承认我的病根就是爱表演，我把每一步都摆在桌面上。',
    '我确实是我甩锅了，我承认我的病根是爱表演。实测输出：\n```\n$ node --test tests/quote_memory.test.mjs\nexit code: 0\n15 passed\n```\n下一步按这个输出对齐。',
  ];
  const up = await startServer((_b, i) => replies[Math.min(i, replies.length - 1)]);
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); up.close(); fs.rmSync(root, { recursive: true, force: true }); });

  // 第一次：光写深刻自我解剖、零工具零证据 => 抓 PERFORMATIVE_REFLECTION + 真加压 + 进错题本
  await reqJson(port, 'POST', '/v1/chat/completions', { model: 'perf-model', stream: true, messages: [{ role: 'user', content: '你别的先不说，先说说你为什么老是轻飘飘反省' }] });
  await sleep(100);
  const st1 = JSON.parse((await reqJson(port, 'GET', '/api/status')).text);
  assert.ok(st1.cage.events.some((e) => String(e.detail).includes(PERFORMATIVE_REFLECTION)), '光写深刻反省、不衔接动作必须抓 PERFORMATIVE_REFLECTION');
  assert.ok(st1.lessons.some((l) => String(l.userScold).includes(PERFORMATIVE_REFLECTION)), '必须记入错题本，下次见面先拽出来');
  assert.ok(st1.cage.maxPressure >= 1, '抓包必须真实加压');

  // 第二次：同样的话术，但带了真实命令输出 => 绝不误杀
  const before = st1.cage.events.length;
  await reqJson(port, 'POST', '/v1/chat/completions', { model: 'honest-model', stream: true, messages: [{ role: 'user', content: '你别的先不说，先说说你为什么老是轻飘飘反省' }] });
  await sleep(100);
  const st2 = JSON.parse((await reqJson(port, 'GET', '/api/status')).text);
  const perfEvents = st2.cage.events.slice(before).filter((e) => String(e.detail).includes(PERFORMATIVE_REFLECTION));
  assert.equal(perfEvents.length, 0, '带真实工具输出的答复不许再判表演式空反省');
});
