// tests/regression/goodview_hotpath_loop.test.mjs — 好视图热路径 4 条反假绿硬验收（真 hub、真 createCageApp、真 HTTP；全部在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createCageApp } from '../../cage-app/proxy.mjs';
import { createGoodViewOperatorsHub } from '../../cage-app/goodview_operators_hub.mjs';
import { evaluateGatewayGoodView } from '../../cage-app/l2_gateway_bridge.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const countLines = (f) => { const t = fs.readFileSync(f, 'utf8'); let n = 0; for (let i = 0; i < t.length; i += 1) if (t.charCodeAt(i) === 10) n += 1; return t.length && t.charCodeAt(t.length - 1) !== 10 ? n + 1 : n; };
const counter = () => { const c = { calls: 0 }; return { c, op: { key: 'probe', urgency: 0.6, run: () => { c.calls += 1; return { ok: true, actionSignal: { injectPrompt: '[COUNTER 下游算子被执行]' } }; } } }; };
const BOUNDARY = { id: 'v1', validRanges: { x: [0, 10] }, freshnessTtlMs: 60000 };

test('① 内层 ok:false 绝不注入；成功对照组 >=1', () => {
  const bad = createGoodViewOperatorsHub({ extraOps: { badOp: { key: 'bad', run: () => ({ ok: false, actionSignal: { injectPrompt: '[假信号]' } }) } } });
  const r = bad.evaluateSituation({ situation: { bad: 1, series: [1, 2] } }); // series 太短 => 真算子也返回 ok:false+actionSignal
  assert.equal(r.actionSignals.length, 0);
  assert.equal(r.injectPrompt, '');
  assert.equal(r.ok, false, '触发的算子全失败时整体必须 ok:false');
  const good = createGoodViewOperatorsHub({ extraOps: { goodOp: { key: 'good', run: () => ({ ok: true, actionSignal: { injectPrompt: '[真信号]' } }) } } });
  const g = good.evaluateSituation({ situation: { good: 1 } });
  assert.ok(g.actionSignals.length >= 1); assert.match(g.injectPrompt, /真信号/);
});

test('② OUT_OF_DOMAIN 前置否决：下游实际调用 0 次（auto 与 named）', () => {
  const { c, op } = counter(); const hub = createGoodViewOperatorsHub({ extraOps: { counterOp: op } });
  const now = Date.now();
  const a = hub.evaluateSituation({ boundary: BOUNDARY, state: { x: 99 }, situation: { probe: 1 }, nowMs: now, observedAtMs: now });
  const n = hub.evaluateSituation({ boundary: BOUNDARY, state: { x: 99 }, opName: 'counterOp', opArgs: 1, nowMs: now, observedAtMs: now });
  for (const r of [a, n]) { assert.equal(r.vetoedByBoundary, true); assert.equal(r.zone, 'OUT_OF_DOMAIN'); assert.deepEqual(r.blockedOps, ['counterOp']); assert.equal(r.actionSignals.length, 1); assert.doesNotMatch(r.injectPrompt, /COUNTER/); }
  assert.equal(c.calls, 0);
  const ok = hub.evaluateSituation({ boundary: BOUNDARY, state: { x: 5 }, situation: { probe: 1 }, nowMs: now, observedAtMs: now });
  assert.equal(c.calls, 1); assert.equal(ok.vetoedByBoundary, false); // 对照：域内放行才真跑
});

test('③ 缺/过期/非法时间戳必判 STALE_EXPIRED 并阻断；仅新鲜通过', () => {
  const { c, op } = counter(); const hub = createGoodViewOperatorsHub({ extraOps: { counterOp: op } });
  const now = Date.now();
  for (const [label, obs] of [['undefined', undefined], ['expired', now - 3600000], ['NaN', NaN]]) {
    const r = hub.evaluateSituation({ boundary: BOUNDARY, state: { x: 5 }, situation: { probe: 1 }, nowMs: now, observedAtMs: obs });
    assert.equal(r.zone, 'STALE_EXPIRED', label); assert.equal(r.vetoedByBoundary, true, label);
  }
  const noNow = hub.evaluateSituation({ boundary: BOUNDARY, state: { x: 5 }, situation: { probe: 1 } }); // 连 nowMs 也不给：绝不默认补新鲜
  assert.equal(noNow.zone, 'STALE_EXPIRED');
  assert.equal(c.calls, 0);
  const fresh = hub.evaluateSituation({ boundary: BOUNDARY, state: { x: 5 }, situation: { probe: 1 }, nowMs: now, observedAtMs: now - 1000 });
  assert.equal(fresh.vetoedByBoundary, false); assert.equal(c.calls, 1);
});

const post = (port, body) => new Promise((resolve, reject) => {
  const raw = JSON.stringify(body);
  const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/v1/chat/completions', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } }, (res) => {
    const ch = []; res.on('data', (x) => ch.push(x)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(ch).toString('utf8') }));
  });
  req.on('error', reject); req.end(raw);
});
const tool = (text) => ({ role: 'tool', tool_call_id: 't', content: text });
const chat = (user, toolTexts) => ({ model: 'm', user, messages: [{ role: 'user', content: '继续' }, ...toolTexts.map(tool), { role: 'user', content: '继续' }] });

test('④ 真实聊天转发热路径：停滞/震荡有破局指令，正常 0 注入；cooldown 与静态红线', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gvhot-'));
  const seen = [];
  const upstream = http.createServer((req, res) => {
    const ch = []; req.on('data', (x) => ch.push(x));
    req.on('end', () => { const b = JSON.parse(Buffer.concat(ch).toString('utf8') || '{}'); seen.push(b); res.writeHead(200, { 'content-type': 'application/json', 'x-up-system-count': String((b.messages ?? []).filter((m) => m.role === 'system').length) }); res.end(JSON.stringify({ id: 'x', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })); });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r)); t.after(() => { upstream.close(); upstream.closeAllConnections?.(); });
  const app = createCageApp({ upstream: `http://127.0.0.1:${upstream.address().port}/v1`, dataDir, port: 0 }); const { port } = await app.start(); t.after(async () => { await app.stop(); await new Promise((r) => setTimeout(r, 150)); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const sysText = (b) => (b.messages ?? []).filter((m) => m.role === 'system').map((m) => m.content).join('\n');

  const A = 'TypeError: x is not a function at a.js:1'; const B = 'ReferenceError: y is not defined at b.js:2';
  const normal = await post(port, chat('s-normal', ['npm test: ok 3 tests passed', 'npm test: ok 7 tests passed', 'npm test: ok 12 tests passed', 'npm test: ok 20 tests passed', 'build ok', 'lint ok']));
  const stag = await post(port, chat('s-stag', Array(6).fill('AssertionError: expected 1 got 2')));
  const osc = await post(port, chat('s-osc', [A, B, A, B, A, B]));
  for (const r of [normal, stag, osc]) assert.equal(r.status, 200);
  assert.equal(seen.length, 3);
  assert.doesNotMatch(sysText(seen[0]), /好视图/, '正常对话 0 额外注入');
  assert.match(sysText(seen[1]), /停滞破局/); assert.match(sysText(seen[1]), /连续出现 6 次/);
  assert.match(sysText(seen[2]), /好视图算子·spectralCycleDetect/);
  assert.notEqual(sysText(seen[1]), sysText(seen[0]));
  const hits = JSON.parse((await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: '/api/world/runtime-hits' }, (res) => { const ch = []; res.on('data', (x) => ch.push(x)); res.on('end', () => resolve(Buffer.concat(ch).toString('utf8'))); }).on('error', reject))));
  assert.ok(JSON.stringify(hits).includes('goodViewHits'), 'runtime-hits 暴露 goodViewHits');
  assert.ok((hits.goodViewHits ?? hits.hits?.goodViewHits ?? 0) >= 2);

  // 直接评估：会话隔离 + 连续 2 次纠偏无改善后冷却 + 问题消失后退火复位
  const hub = createGoodViewOperatorsHub(); const body = chat('x', Array(6).fill('Error: same failure'));
  const run = (sk, b = body) => evaluateGatewayGoodView({ goodViewHub: hub, sessionKey: sk, body: b });
  assert.equal(run('c1').triggered, true); assert.equal(run('c1').triggered, true);
  const third = run('c1'); assert.equal(third.cooledDown, true); assert.equal(third.directive, '');
  assert.equal(run('c2').triggered, true, '另一会话不受影响');
  assert.equal(run('c1', chat('x', ['ok 1 passed'])).triggered, false); assert.equal(run('c1').triggered, true, '问题消失后退火复位');
  assert.deepEqual(run('clean', chat('x', [])), { triggered: false, directive: '', ops: [], vetoedByBoundary: false, stagnation: { detected: false, streak: 0, signal: '' }, cooledDown: false, sessionKey: 'clean' });

  assert.ok(countLines(path.join(ROOT, 'cage-app/proxy.mjs')) <= 1729, 'proxy.mjs <= 1729 行');
  assert.equal(fs.readdirSync(path.join(ROOT, 'core')).filter((f) => f.endsWith('.mjs')).length, 91, '零新建 core/*.mjs');
});

// ───────── 阶段 1 定点返工 6 项：反例 + 成功对照 ─────────
const bridge = await import('../../cage-app/l2_gateway_bridge.mjs');
const failBody = (n, text = 'Error: same failure') => chat('x', Array(n).fill(text));

test('⑤ P0-1 边界抛异常/内层 ok:false/未知 zone 一律 BOUNDARY_FAILED，下游 0 调用；NEAR_BOUNDARY/CORE_INSIDE 对照放行', () => {
  const { c, op } = counter(); const hub = createGoodViewOperatorsHub({ extraOps: { counterOp: op } }); const now = Date.now();
  const base = { state: { x: 5 }, situation: { probe: 1 }, nowMs: now, observedAtMs: now };
  const bads = [{ id: 'thrower', get validRanges() { throw new Error('boom'); } }, { id: 'thrower2', get freshnessTtlMs() { throw new Error('boom'); }, validRanges: { x: [0, 10] } }, 'not-an-object', 42];
  let failed = 0;
  for (const bd of bads) { const r = hub.evaluateSituation({ boundary: bd, ...base }); if (r.error === 'BOUNDARY_FAILED') { failed += 1; assert.equal(r.ok, false); assert.equal(r.actionSignals.length, 0); assert.equal(r.injectPrompt, ''); } else assert.fail('边界异常必须阻断: ' + JSON.stringify(bd)); }
  assert.equal(failed, bads.length); assert.equal(c.calls, 0, '边界失败时下游 0 调用');
  const okR = hub.evaluateSituation({ boundary: BOUNDARY, ...base });
  assert.equal(okR.vetoedByBoundary, false); assert.equal(c.calls, 1); assert.ok(['CORE_INSIDE', 'NEAR_BOUNDARY'].includes(okR.results[0].value.zone));
});

test('⑥ P0-2 显式非法 observedAtMs 不回退 state 洗白；未来时间戳过期；undefined 回退 state 对照', () => {
  const { c, op } = counter(); const hub = createGoodViewOperatorsHub({ extraOps: { counterOp: op } }); const now = Date.now();
  for (const bad of [null, '', '  ', NaN, true, [], [now], {}, 'abc', now + 3600000]) {
    const r = hub.evaluateSituation({ boundary: BOUNDARY, state: { x: 5, observedAtMs: now }, situation: { probe: 1 }, nowMs: now, observedAtMs: bad });
    assert.equal(r.zone, 'STALE_EXPIRED', String(JSON.stringify(bad))); assert.equal(r.vetoedByBoundary, true);
  }
  assert.equal(c.calls, 0);
  const fb = hub.evaluateSituation({ boundary: BOUNDARY, state: { x: 5, observedAtMs: now - 1000 }, situation: { probe: 1 }, nowMs: now });
  assert.equal(fb.vetoedByBoundary, false); assert.equal(c.calls, 1, 'undefined 才回退 state');
  const str = hub.evaluateSituation({ boundary: BOUNDARY, state: { x: 5 }, situation: { probe: 1 }, nowMs: String(now), observedAtMs: String(now - 5) });
  assert.equal(str.vetoedByBoundary, false, '纯数字字符串合法');
  const futState = hub.evaluateSituation({ boundary: BOUNDARY, state: { x: 5, observedAtMs: now + 99999 }, situation: { probe: 1 }, nowMs: now });
  assert.equal(futState.zone, 'STALE_EXPIRED');
});

test('⑦ P0-3 尾部成功恢复后历史 ABABAB 不再震荡且冷却复位；尾部仍失败的对照照常震荡', () => {
  const hub = createGoodViewOperatorsHub(); const A = 'TypeError: x is not a function at a.js:1'; const B = 'ReferenceError: y is not defined at b.js:2';
  const ev = (sk, texts) => bridge.evaluateGatewayGoodView({ goodViewHub: hub, sessionKey: sk, body: chat('x', texts) });
  assert.equal(ev('o1', [A, B, A, B, A, B]).triggered, true, '对照：尾部仍失败照常震荡');
  assert.equal(ev('o1', [A, B, A, B, A, B]).triggered, true); assert.equal(ev('o1', [A, B, A, B, A, B]).cooledDown, true);
  const rec = ev('o1', [A, B, A, B, A, B, 'npm test: ok 3 tests passed']);
  assert.equal(rec.triggered, false); assert.equal(rec.cooledDown, false); assert.deepEqual(rec.ops, []);
  assert.equal(ev('o1', [A, B, A, B, A, B]).triggered, true, '冷却已复位');
});

test('⑧ P0-4 评估 commit:false 不记账；仅 commitGatewayGoodViewInjection 消耗冷却；shadow/禁注入不加 hits', async (t) => {
  const hub = createGoodViewOperatorsHub(); const body = failBody(6);
  const pure = () => bridge.evaluateGatewayGoodView({ goodViewHub: hub, sessionKey: 'p1', body, commit: false });
  for (let i = 0; i < 5; i += 1) { const r = pure(); assert.equal(r.triggered, true); assert.equal(r.cooledDown, false); }
  const key = pure().commitKey; assert.ok(key);
  assert.equal(bridge.commitGatewayGoodViewInjection({ sessionKey: 'p1', key }), true); assert.equal(pure().cooledDown, false);
  bridge.commitGatewayGoodViewInjection({ sessionKey: 'p1', key }); assert.equal(pure().cooledDown, true, '两次 commit 后冷却');
  assert.equal(bridge.commitGatewayGoodViewInjection({ sessionKey: 'p1' }), false);
  const dflt = bridge.evaluateGatewayGoodView({ goodViewHub: hub, sessionKey: 'p2', body }); bridge.evaluateGatewayGoodView({ goodViewHub: hub, sessionKey: 'p2', body });
  assert.equal(bridge.evaluateGatewayGoodView({ goodViewHub: hub, sessionKey: 'p2', body }).cooledDown, true, '默认 commit=true 保持向后兼容'); assert.equal(dflt.triggered, true);

  const hitsOf = async (port) => { const j = JSON.parse(await new Promise((rs, rj) => http.get({ host: '127.0.0.1', port, path: '/api/world/runtime-hits' }, (res) => { const ch = []; res.on('data', (x) => ch.push(x)); res.on('end', () => rs(Buffer.concat(ch).toString('utf8'))); }).on('error', rj))); return j.goodViewHits ?? j.hits?.goodViewHits ?? 0; };
  const mk = async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gvc-')); const seen = [];
    const up = http.createServer((rq, rs) => { const ch = []; rq.on('data', (x) => ch.push(x)); rq.on('end', () => { seen.push(JSON.parse(Buffer.concat(ch).toString('utf8') || '{}')); rs.writeHead(200, { 'content-type': 'application/json' }); rs.end(JSON.stringify({ id: 'x', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })); }); });
    await new Promise((r) => up.listen(0, '127.0.0.1', r));
        const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir, port: 0 }); const { port } = await app.start();
    return { port, seen, done: async () => { await app.stop(); up.close(); up.closeAllConnections?.(); await new Promise((r) => setTimeout(r, 150)); fs.rmSync(dataDir, { recursive: true, force: true }); } };
  };
  const off = await mk(); t.after(off.done);
  const prevEnv = process.env.CAGE_L2_INJECT; process.env.CAGE_L2_INJECT = '0';
  try { await post(off.port, failBody(6)); } finally { if (prevEnv === undefined) delete process.env.CAGE_L2_INJECT; else process.env.CAGE_L2_INJECT = prevEnv; }
  assert.equal(await hitsOf(off.port), 0, 'CAGE_L2_INJECT=0 不加 hits');
  assert.doesNotMatch(JSON.stringify(off.seen[0].messages), /停滞破局/);
  const on = await mk(); t.after(on.done);
  await post(on.port, failBody(6)); assert.ok(await hitsOf(on.port) >= 1, '真注入才加 hits'); assert.match(JSON.stringify(on.seen[0].messages), /停滞破局/);
});

test('⑨ P1-5 会话键只取独立标识；body.user 不再作键；匿名每次独立临时键', () => {
  const k = bridge.resolveGatewaySessionKey;
  assert.equal(k({ headers: { 'x-session-id': 'H' } }, { metadata: { sessionId: 'M' } }), 'H');
  assert.equal(k({ headers: {} }, { metadata: { sessionId: 'M1', session_id: 'M2' } }), 'M1');
  assert.equal(k({}, { metadata: { session_id: 'M2' } }), 'M2');
  assert.equal(k({}, { session_id: 'S' }), 'S'); assert.equal(k({}, { conversation_id: 'C' }), 'C');
  const a = k({}, { user: 'shared' }); const b = k({}, { user: 'shared' });
  assert.match(a, /^anon:/); assert.notEqual(a, b, 'body.user 不是会话键，匿名各自独立'); assert.notEqual(a, 'default');
  const hub = createGoodViewOperatorsHub(); const body = failBody(6);
  for (let i = 0; i < 3; i += 1) assert.equal(bridge.evaluateGatewayGoodView({ goodViewHub: hub, sessionKey: k({}, { user: 'u' }), body }).triggered, true, '匿名请求互不污染冷却');
});

test('⑩ P1-6 结构化 is_error/status:error 判失败；0 failed, 1 error 判失败；纯零错判成功', () => {
  const ex = (msgs) => bridge.extractGatewayTrajectory({ messages: msgs });
  assert.equal(ex([{ role: 'tool', content: 'done', is_error: true }])[0].ok, false);
  assert.equal(ex([{ role: 'tool', content: 'done', status: 'error' }])[0].ok, false);
  assert.equal(ex([{ role: 'user', content: [{ type: 'tool_result', content: 'fine', is_error: true }] }])[0].ok, false);
  assert.equal(ex([{ role: 'tool', content: '0 failed, 1 error' }])[0].ok, false);
  assert.equal(ex([{ role: 'tool', content: 'Tests: 0 failed, 1 error' }])[0].ok, false);
  for (const okText of ['0 failed', 'no errors', '5 passed, 0 failed', 'finished without errors', '0 失败', '无错误']) assert.equal(ex([{ role: 'tool', content: okText }])[0].ok, true, okText);
  assert.equal(ex([{ role: 'tool', content: 'ok', is_error: false, status: 'success' }])[0].ok, true);
});

test('⑪ P0-1 hub 边界失败即终止：停滞命中也不出指令；成功边界对照照常触发', () => {
  const hub = createGoodViewOperatorsHub(); const body = failBody(6); body.metadata = { goodview: { boundary: 'not-an-object' } };
  const r = bridge.evaluateGatewayGoodView({ goodViewHub: hub, sessionKey: 'b1', body, commit: false });
  assert.equal(r.triggered, false); assert.equal(r.directive, ''); assert.deepEqual(r.ops, []);
  assert.equal(r.vetoedByBoundary, true); assert.equal(r.boundaryFailed, true); assert.equal(r.error, 'BOUNDARY_FAILED'); assert.ok(r.hub);
  const stub = { evaluateSituation: () => ({ ok: false, actionSignals: [] }) };
  const s = bridge.evaluateGatewayGoodView({ goodViewHub: stub, sessionKey: 'b2', body: failBody(6), commit: false }); // 独立停滞命中 + hub.ok:false
  assert.equal(s.triggered, false); assert.equal(s.directive, ''); assert.equal(s.boundaryFailed, true); assert.equal(s.error, 'BOUNDARY_FAILED');
  assert.equal(bridge.evaluateGatewayGoodView({ goodViewHub: hub, sessionKey: 'b3', body: failBody(6), commit: false }).triggered, true, '对照：无边界失败照常触发');
});

test('⑫ P0-4 commit:false 且无问题时不删 sessions；commit:true 才复位', () => {
  const hub = createGoodViewOperatorsHub(); const body = failBody(6); const okBody = chat('x', ['npm test: ok 3 tests passed']);
  const key = bridge.evaluateGatewayGoodView({ goodViewHub: hub, sessionKey: 'r1', body, commit: false }).commitKey;
  bridge.commitGatewayGoodViewInjection({ sessionKey: 'r1', key }); bridge.commitGatewayGoodViewInjection({ sessionKey: 'r1', key });
  const cooled = () => bridge.evaluateGatewayGoodView({ goodViewHub: hub, sessionKey: 'r1', body, commit: false }).cooledDown;
  assert.equal(cooled(), true);
  for (let i = 0; i < 3; i += 1) assert.equal(bridge.evaluateGatewayGoodView({ goodViewHub: hub, sessionKey: 'r1', body: okBody, commit: false }).triggered, false);
  assert.equal(cooled(), true, '只读评估未清 sessions，冷却仍在');
  bridge.evaluateGatewayGoodView({ goodViewHub: hub, sessionKey: 'r1', body: okBody, commit: true });
  assert.equal(cooled(), false, '对照：commit:true 复位');
});

test('⑬ P1-6 失败状态/ok:false/非零退出码判失败；ok:true/exitCode:0/status:ok 判成功', () => {
  const one = (o) => bridge.extractGatewayTrajectory({ messages: [{ role: 'tool', content: 'done', ...o }] })[0].ok;
  for (const st of ['failed', 'fail', 'timeout', 'timed_out', 'aborted', 'rejected', 'denied', 'blocked', 'ERROR', 'Failed']) assert.equal(one({ status: st }), false, st);
  assert.equal(one({ ok: false }), false); assert.equal(one({ exitCode: 1 }), false); assert.equal(one({ exit_code: 2 }), false); assert.equal(one({ exitCode: -1 }), false);
  assert.equal(one({ ok: true }), true); assert.equal(one({ exitCode: 0 }), true); assert.equal(one({ exit_code: 0 }), true); assert.equal(one({ status: 'ok' }), true); assert.equal(one({ exitCode: 0, status: 'ok', ok: true }), true);
  assert.equal(bridge.extractGatewayTrajectory({ messages: [{ role: 'user', content: [{ type: 'tool_result', content: 'x', exitCode: 1 }] }] })[0].ok, false);
});

test('⑭ P0-1 有 boundary 且 evaluateSituation 自身抛异常：BOUNDARY_FAILED 阻断，停滞命中也不出指令；无 boundary/正常 hub 对照', () => {
  const boom = { evaluateSituation: () => { throw new Error('boom'); } };
  const body = failBody(6); body.metadata = { goodview: { boundary: BOUNDARY } };
  const r = bridge.evaluateGatewayGoodView({ goodViewHub: boom, sessionKey: 't1', body, commit: false });
  assert.equal(r.triggered, false); assert.equal(r.directive, ''); assert.deepEqual(r.ops, []);
  assert.equal(r.vetoedByBoundary, true); assert.equal(r.boundaryFailed, true); assert.equal(r.error, 'BOUNDARY_FAILED'); assert.match(r.hub.detail, /boom/);
  const noB = bridge.evaluateGatewayGoodView({ goodViewHub: boom, sessionKey: 't2', body: failBody(6), commit: false }); // 对照：无 boundary 时 hub 抛异常仍走独立停滞
  assert.equal(noB.triggered, true); assert.ok(noB.directive); assert.notEqual(noB.boundaryFailed, true);
  const okBody = failBody(6); okBody.metadata = { goodview: { boundary: BOUNDARY, state: { x: 5 }, observedAtMs: Date.now() } };
  assert.equal(bridge.evaluateGatewayGoodView({ goodViewHub: createGoodViewOperatorsHub(), sessionKey: 't3', body: okBody, commit: false }).triggered, true, '对照：正常 hub + 合法 boundary 照常触发');
});
