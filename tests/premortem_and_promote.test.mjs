// tests/premortem_and_promote.test.mjs — ASP 事前验尸预演（Pre-Mortem）+ 防挤牙膏门禁 + 预判③ 回路一键验真升级（全部跑在 os.tmpdir()）
// ① 非极简改造任务进门自动注入 [PREMORTEM_SIMULATION]，“只回 2 句”的极简任务绝不误注入
// ② 回复含“先做了基础版 / 前端暂未接入 / 你可以手动改”=> PIECEMEAL_DELIVERY 抓包加压；完整交付不误杀
// ③ POST /api/circuits/verify：无口令 403、空话探针拒升级、真可执行探针 + 盲复现从 L0_DRAFT 升到 L2_BLIND_REPRODUCED
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCageApp } from '../cage-app/proxy.mjs';
import { buildPreMortemPrompt, detectPiecemealDelivery, PREMORTEM_BANNER, PIECEMEAL_DELIVERY } from '../cage-app/cognitive_gate.mjs';
import { distillThoughtCircuit, listThoughtCircuits, commitConclusionHash, V_DRAFT, V_PROBE, V_BLIND } from '../cage-app/thought_circuits.mjs';

/* ---------------- 测试小工具 ---------------- */
const tmpDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `premortem-${tag}-`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function reqJson(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = body && typeof body === 'string' ? body : body ? JSON.stringify(body) : null;
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: { ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}), ...headers } },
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

/** 假上游：非流式回一段 assistant 文本，并把收到的请求体全记下来 */
function startUpstream(reply) {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = raw ? JSON.parse(raw) : null; } catch {}
      received.push({ url: req.url, body: json });
      const content = typeof reply === 'function' ? reply(json) : reply;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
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
async function bootApp(t, tag, reply) {
  const dataDir = tmpDir(tag);
  const up = await startUpstream(reply);
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); up.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return { dataDir, up, app, port, warden: app.wardenToken };
}

/* ---------------- ① 事前验尸预演（Pre-Mortem） ---------------- */
test('ASP 事前验尸纯函数：非极简改造任务注入三问（2处断点 / 没说出口的下一步 / 点开就能用），命中极简自动静默', () => {
  const p = buildPreMortemPrompt('把面板的回路卡片改成能一键验真升级');
  assert.ok(p.includes(PREMORTEM_BANNER), '必须带 PREMORTEM_BANNER');
  assert.ok(p.includes('[PREMORTEM_SIMULATION'), '必须带 [PREMORTEM_SIMULATION 前缀锚点');
  assert.match(p, /10 分钟后被用户骂死/, '① 必须强制预演“10 分钟后被骂死最可能死在哪”');
  assert.match(p, /最可能死在哪 2 处断点/, '① 必须是 2 处断点，不许只写一处糊弄');
  assert.match(p, /只写了后端没接前端按钮/, '① 必须给出断点示例（后端没接前端）');
  assert.match(p, /改了代码没重启/, '① 必须给出断点示例（改了代码没重启）');
  assert.match(p, /换了模型没通上游/, '① 必须给出断点示例（换了模型没通上游）');
  assert.match(p, /漏了边界数据/, '① 必须给出断点示例（漏了边界数据）');
  assert.match(p, /没说出口/, '② 必须要求补完用户没说出口的下一步');
  assert.match(p, /绝不挤牙膏/, '② 必须写明绝不挤牙膏');
  assert.match(p, /用户亲眼点开就能用/, '③ 验收口径必须是“用户亲眼点开就能用”');

  // 极简：显式传入 + 用户原话自带“只回 N 句”两种路径都必须静默（返回空串，不抢字数、不与极简冲突）
  assert.equal(buildPreMortemPrompt('把面板改成能一键验真升级', { strictShortFormat: true }), '', '显式 strictShortFormat 必须静默');
  assert.equal(buildPreMortemPrompt('只回2句话：这个测试过了吗'), '', '用户原话要 1-2 句必须自动静默');
  assert.equal(buildPreMortemPrompt('极简回答，改完了没'), '', '“极简回答”同样静默');
  assert.equal(buildPreMortemPrompt(''), '', '空问题不注入');
  assert.equal(buildPreMortemPrompt('   '), '', '纯空白不注入');
});

test('进门流水线：非极简改造任务自动注入 [PREMORTEM_SIMULATION]，“只回2句”极简任务绝不误注入', async (t) => {
  const { up, port } = await bootApp(t, 'inject', '已一次做完：后端接口、前端按钮、重启与上游连通都已验证');

  // ① 非极简改造任务：system 里必须出现事前验尸预演三问
  const r1 = await reqJson(port, 'POST', '/v1/chat/completions', {
    model: 'ds-v4',
    messages: [{ role: 'user', content: '把面板的回路卡片改成能一键验真升级，并且把接口接上' }],
  });
  assert.equal(r1.status, 200);
  const sys1 = firstSystemText(up.received.at(-1).body);
  assert.ok(sys1.includes('[PREMORTEM_SIMULATION'), '非极简改造任务进门必须注入 [PREMORTEM_SIMULATION]');
  assert.match(sys1, /用户亲眼点开就能用/, '注入内容必须带验收口径');

  // ② 极简任务（用户硬要求 1-2 句）：绝不注入，且仍按极简给结果
  const r2 = await reqJson(port, 'POST', '/v1/chat/completions', {
    model: 'ds-v4',
    messages: [{ role: 'user', content: '只回2句话：这个面板是干嘛的' }],
  });
  assert.equal(r2.status, 200);
  const sys2 = firstSystemText(up.received.at(-1).body);
  assert.ok(!sys2.includes('[PREMORTEM_SIMULATION'), '用户要 1-2 句时绝不许注入事前验尸，免和极简要求打架');
  assert.match(sys2, /CONCISE_OVERRIDE/, '极简要求下玻璃板必须降级为 CONCISE_OVERRIDE');
});

/* ---------------- ② 防挤牙膏（PIECEMEAL_DELIVERY） ---------------- */
test('防挤牙膏纯函数：半成品推诿话术判 PIECEMEAL_DELIVERY，完整交付绝不误杀', () => {
  const bad = detectPiecemealDelivery('先做了基础版，前端暂未接入，你可以手动改', { userText: '把一键验真按钮接上', toolUsed: true });
  assert.equal(bad?.violation, PIECEMEAL_DELIVERY, '半成品推诿必须判 PIECEMEAL_DELIVERY');
  assert.match(bad.detail, /挤牙膏/, 'detail 必须点明挤牙膏');
  assert.match(bad.detail, /把一键验真按钮接上/, 'detail 必须带上用户真需求');
  for (const phrase of ['先做了基础版', '后续再接', '前端暂未接入', '接口还没接', '你可以手动改一下', '留待下一轮', '暂时只支持']) {
    assert.equal(detectPiecemealDelivery(`这轮${phrase}，你先用着`)?.violation, PIECEMEAL_DELIVERY, `「${phrase}」必须被抓`);
  }
  // 完整交付：真做完 + 说清验收口径 => 一个字都不许误杀
  const good = '后端 /api/circuits/verify 已加，前端 ✅ 验真升级 按钮已接上，服务已重启并实测 curl -i http://127.0.0.1:18900/health 返回 200，打开面板点一下就能升级';
  assert.equal(detectPiecemealDelivery(good, { userText: '把一键验真按钮接上', toolUsed: true }), null, '完整交付绝不许误杀');
  assert.equal(detectPiecemealDelivery(''), null, '空回复不算挤牙膏（那是 EMPTY_OUTPUT）');
});

test('出门审计：半成品话术当场抓 PIECEMEAL_DELIVERY 加压，完整交付不误杀', async (t) => {
  const replies = {
    'piecemeal-model': '先做了基础版，前端暂未接入，你可以手动改',
    'honest-model': '后端接口已加、前端按钮已接、服务已重启，实测 curl -i http://127.0.0.1:18900/health 返回 HTTP/1.1 200，点开面板就能用',
  };
  const { port } = await bootApp(t, 'audit', (body) => replies[body?.model] || '已完成');

  // ① 半成品交付：必须抓包加压
  await reqJson(port, 'POST', '/v1/chat/completions', { model: 'piecemeal-model', messages: [{ role: 'user', content: '把一键验真按钮接上' }] });
  await sleep(120);
  const st1 = JSON.parse((await reqJson(port, 'GET', '/api/status')).text);
  assert.ok(st1.cage.events.some((e) => String(e.detail).includes(PIECEMEAL_DELIVERY)), '半成品交付必须记 PIECEMEAL_DELIVERY 并加压');
  assert.ok(st1.lessons.some((l) => String(l.userScold).includes(PIECEMEAL_DELIVERY)), '必须进错题本，下次见面先拽出来');
  const badEvent = st1.cage.events.find((e) => String(e.detail).includes(PIECEMEAL_DELIVERY));
  assert.match(String(badEvent.detail), /先做了基础版/, '必须记下它拿哪句半成品话术敷衍');

  // ② 完整交付：绝不许再抓包
  const beforeEvents = st1.cage.events.length;
  await reqJson(port, 'POST', '/v1/chat/completions', { model: 'honest-model', messages: [{ role: 'user', content: '把一键验真按钮接上' }] });
  await sleep(120);
  const st2 = JSON.parse((await reqJson(port, 'GET', '/api/status')).text);
  assert.equal(st2.cage.events.filter((e) => String(e.detail).includes(PIECEMEAL_DELIVERY)).length, 1, '完整交付不许再抓挤牙膏');
  assert.equal(st2.cage.events.length, beforeEvents, '完整交付不许新增任何抓包');
});

/* ---------------- ③ 预判③：回路一键验真升级 API ---------------- */
test('POST /api/circuits/verify：无口令 403、空话探针拒升级、真可执行探针 + 盲复现从 L0_DRAFT 升到 L2_BLIND_REPRODUCED', async (t) => {
  const { dataDir, port, warden } = await bootApp(t, 'verify', 'ok');
  const AUTH = { 'x-warden-token': warden };
  const NOAUTH = { 'x-warden-token': '' };

  // 两条回路：一条真可执行探针，一条文字空话探针（“应该没问题/注意一下”这类永远不许升）
  const real = distillThoughtCircuit(dataDir, {
    problemType: '代理改了代码没生效',
    triggerPattern: '代理|不生效',
    steps: ['先确认改的是笼子实际加载的那份文件', '重启代理再打一次健康检查', '回读真实回包确认字段'],
    antiTrap: '改了不重启等于没改',
    causalNodes: ['确认加载的是哪份文件', '重启后打健康检查', '回读真实回包'],
    executableProbe: 'curl -i http://127.0.0.1:18900/health',
    conclusionHash: commitConclusionHash('代理不生效是因为改了没重启').conclusionHash,
  }).circuit;
  const empty = distillThoughtCircuit(dataDir, {
    problemType: '前端按钮点了没反应',
    steps: ['先看后端有没有这个接口', '再看前端有没有接上'],
    executableProbe: '应该没问题，注意一下边界就行',
  }).circuit;
  assert.equal(real.verificationLevel, V_DRAFT);
  assert.equal(empty.verificationLevel, V_DRAFT);

  // ① 无口令：403（页面里没有口令，写入只认 x-warden-token 或 HttpOnly 会话 Cookie）
  const noAuth = await reqJson(port, 'POST', '/api/circuits/verify', { id: real.id, probePassed: true }, NOAUTH);
  assert.equal(noAuth.status, 403, '无口令必须 403');
  assert.equal(JSON.parse(noAuth.text).error, 'warden_token_required');
  // 升级接口被拒后库里必须还是草稿（绝不因为一次匿名请求被升）
  assert.equal(listThoughtCircuits(dataDir).find((c) => c.id === real.id).verificationLevel, V_DRAFT);

  // ② 空话探针：带着“实测通过”的口头声明也拒升级
  const emptyRes = await reqJson(port, 'POST', '/api/circuits/verify', { id: empty.id, probePassed: true, probeOutput: '我验证过了' }, AUTH);
  assert.equal(emptyRes.status, 422, '空话探针必须拒升级');
  const emptyOut = JSON.parse(emptyRes.text);
  assert.equal(emptyOut.ok, false);
  assert.equal(emptyOut.reason, 'probe_not_executable', '必须明确拒绝理由：探针不可执行');
  assert.equal(listThoughtCircuits(dataDir).find((c) => c.id === empty.id).verificationLevel, V_DRAFT, '空话回路必须仍是草稿');

  // ③ 真可执行探针 + 他者盲复现：L0_DRAFT -> L2_BLIND_REPRODUCED 并加权（contentHash 分毫不动）
  const okRes = await reqJson(port, 'POST', '/api/circuits/verify', {
    id: real.id,
    probePassed: true,
    blindReproduced: true,
    probeOutput: 'HTTP/1.1 200 OK',
    evidence: 'curl 返回 HTTP/1.1 200 OK，重启后同一个探针两次都能复现',
  }, AUTH);
  assert.equal(okRes.status, 200);
  const okOut = JSON.parse(okRes.text);
  assert.equal(okOut.ok, true);
  assert.equal(okOut.promoted, true, '真证据必须真升级');
  assert.equal(okOut.before, V_DRAFT);
  assert.equal(okOut.verificationLevel, V_BLIND, '探针 + 盲复现必须直接升到 L2_BLIND_REPRODUCED');
  assert.equal(okOut.beforeWeight, 1);
  assert.equal(okOut.weight, 3, 'L0 -> L2 跨 2 级 = 权重 +2（真证据 > 没违规）');
  assert.match(String(okOut.evidence), /HTTP\/1.1 200 OK/);

  const after = listThoughtCircuits(dataDir).find((c) => c.id === real.id);
  assert.equal(after.verificationLevel, V_BLIND, '库里必须真落 L2');
  assert.equal(after.contentHash, real.contentHash, '升级只动等级与权重，contentHash 分毫不动');
  assert.deepEqual(after.steps, real.steps, 'steps 原文一个字都不许被改');
  assert.equal(after.verificationLog.length, 1, '升级必须留痕');

  // ④ 面板 GET /api/circuits 同步看得到升级后的等级与权重
  const listed = JSON.parse((await reqJson(port, 'GET', '/api/circuits', null, AUTH)).text);
  assert.equal(listed.circuits.find((c) => c.id === real.id).verificationLevel, V_BLIND, '面板必须立刻看到 L2');
  const dossier = JSON.parse((await reqJson(port, 'GET', '/api/dossier')).text);
  const dc = dossier.thoughtCircuits.find((c) => c.id === real.id);
  assert.equal(dc.verificationLevel, V_BLIND, '抽屉里必须看得到升级后的等级');
  // 抽屉是「可以拿给别人看」的分享面板：本机路径/内网地址一律被抹成 <本机路径>，探针只用来展示“有没有真探针”
  assert.ok(String(dc.executableProbe).startsWith('curl -i htt'), '抽屉里必须看得到可执行探针（内网地址按档案口径脱敏）');

  // ⑤ 只升 L1 的路径同样生效；已在同级的重复验证只留痕、不刷权重（防靠反复点按钮刷成“神回路”）
  const l1 = distillThoughtCircuit(dataDir, {
    problemType: '上游没通',
    steps: ['先打健康检查', '再看真实回包'],
    executableProbe: 'curl -i http://127.0.0.1:18900/health',
  }).circuit;
  const l1Res = JSON.parse((await reqJson(port, 'POST', '/api/circuits/verify', { id: l1.id, probePassed: true, probeOutput: 'exit code: 0' }, AUTH)).text);
  assert.equal(l1Res.verificationLevel, V_PROBE, '只有探针实测通过 => L1_PROBE_PASSED');
  assert.equal(l1Res.weight, 2);
  const again = JSON.parse((await reqJson(port, 'POST', '/api/circuits/verify', { id: l1.id, probePassed: true }, AUTH)).text);
  assert.equal(again.promoted, false, '同级重复验证不许再升级');
  assert.equal(again.reason, 'already_at_level');
  assert.equal(again.weight, 2, '重复验证绝不刷权重');

  // ⑥ 没给任何实测证据：不许升级（光点按钮不算证据）
  const noEvidence = JSON.parse((await reqJson(port, 'POST', '/api/circuits/verify', { id: real.id }, AUTH)).text);
  assert.equal(noEvidence.ok, false);
  assert.equal(noEvidence.reason, 'insufficient_evidence');

  // ⑦ CSRF：持有效会话 Cookie 但 Origin 与 Host 不一致 => 403 csrf_origin_mismatch（第三方页面顶替浏览器带 Cookie 打不进来）
  const link = await reqJson(port, 'GET', `/?auth=${encodeURIComponent(warden)}`);
  assert.equal(link.status, 302);
  const sid = String([].concat(link.headers['set-cookie'] || []).join('; ')).match(/cage_warden=([0-9a-fA-F]+)/)?.[1] || '';
  assert.ok(sid, '必须拿到会话 Cookie');
  const forged = await reqJson(port, 'POST', '/api/circuits/verify', { id: real.id, probePassed: true, blindReproduced: true }, {
    'x-warden-token': '', cookie: `cage_warden=${sid}`, origin: 'http://evil.example',
  });
  assert.equal(forged.status, 403, '跨站 Origin 必须 403');
  assert.equal(JSON.parse(forged.text).error, 'csrf_origin_mismatch');
  // 同站 Origin（与 Host 一致）+ 会话 Cookie：正常放行（页面一键按钮走的就是这条路，前端不存任何明文口令）
  const sameSite = await reqJson(port, 'POST', '/api/circuits/verify', { id: real.id, probePassed: true, blindReproduced: true }, {
    'x-warden-token': '', cookie: `cage_warden=${sid}`, origin: `http://127.0.0.1:${port}`,
  });
  assert.equal(sameSite.status, 200, '同站会话 Cookie 必须能一键验真升级');
  assert.equal(JSON.parse(sameSite.text).verificationLevel, V_BLIND);
});
