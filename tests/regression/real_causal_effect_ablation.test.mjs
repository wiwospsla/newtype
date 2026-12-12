// tests/regression/real_causal_effect_ablation.test.mjs — ON vs OFF 真影响对照：只测"行为序列/决策真的不同"，不测存在性或文本长度
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { computeSelfState, decideNextMove, reconstructBoardFromTrace, auditOwnThinking, proposeEyeMutation } from '../../core/go_player_loop.mjs';
import * as loop from '../../core/go_player_loop.mjs';
import { translateSelfState, composeGlobalGoodView } from '../../core/cognitive_exoskeleton.mjs';
import { createGoTracker } from '../../tools/go_coder_glue.mjs';
import { probeModulesBatch } from '../../tools/shishan_scanner.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const ev = (type, target, extra = {}) => ({ type, target, ok: true, ts: 0, ...extra });
const err = (type, target, sig) => ev(type, target, { ok: false, errorSig: sig });

/** 同一条轨迹 + 同一个拟议动作，分别 OFF / ON 跑一遍，返回两个真实动作 */
function ab(events, action, { targetFiles = [], allowedScope = [], withBoard = false } = {}) {
  const selfState = computeSelfState(events, { targetFiles, allowedScope });
  const board = withBoard ? reconstructBoardFromTrace(events, { candidateMoves: [action] }) : null;
  const off = decideNextMove({ board, selfState, proposedAction: action, introspectionEnabled: false });
  const on = decideNextMove({ board, selfState, proposedAction: action, introspectionEnabled: true });
  return { off, on };
}
const seq = (m) => `${m.tool}${m.target ? `:${m.target}` : ''}`;

test('对照1 · 五心自省 ON vs OFF：工具调用序列真实 diff', () => {
  const cases = [
    { name: '未读先改', events: [], act: { tool: 'edit_file', target: 'a.mjs' }, want: ['read_file', 'UNREAD_BEFORE_EDIT'] },
    { name: '连改不测(急)', events: [ev('read', 'a.mjs'), ev('edit', 'a.mjs'), ev('edit', 'a.mjs')], act: { tool: 'edit_file', target: 'a.mjs' }, want: ['run_tests', 'HEART_HASTE'] },
    { name: '同错重复(轴)', events: [ev('read', 'a.mjs'), err('test', 'a.test', 'E_SAME'), err('test', 'a.test', 'E_SAME')], act: { tool: 'read_file', target: 'a.mjs' }, want: ['search_or_ask', 'HEART_STUBBORN'] },
    { name: '重复读(怕)', events: [ev('read', 'a.mjs'), ev('read', 'a.mjs'), ev('read', 'a.mjs')], act: { tool: 'run_tests', target: 'a.test' }, want: ['ask_user', 'HEART_FEAR_OR_GREED'] },
    { name: '越界编辑(贪)', events: [ev('read', 'x/a.mjs'), ev('edit', 'x/a.mjs'), ev('run', 'x'), ], act: { tool: 'run_tests', target: 'x' }, scope: ['src'], want: ['ask_user', 'HEART_FEAR_OR_GREED'] },
    { name: '连续附和(滑)', events: [ev('agree', 'u'), ev('agree', 'u'), ev('agree', 'u')], act: { tool: 'run_tests', target: 'a.test' }, want: ['read_file', 'HEART_GLIDE'] },
  ];
  for (const c of cases) {
    const { off, on } = ab(c.events, c.act, { allowedScope: c.scope ?? [] });
    assert.equal(off.altered, false, `${c.name} OFF 必须原样放行`);
    assert.equal(seq(off), seq(c.act), `${c.name} OFF 动作 = 原动作`);
    assert.equal(on.altered, true, `${c.name} ON 必须改道`);
    assert.equal([on.tool, on.reason].join('|'), c.want.join('|'), c.name);
    assert.notEqual(seq(off), seq(on), `${c.name} 动作序列必须有真 diff`);
  }
});

test('对照1b · D4 盘面硬约束(气尽)优先于五心软告警', () => {
  const events = [ev('read', 'dead.mjs'), err('edit', 'dead.mjs'), err('edit', 'dead.mjs')];
  const act = { tool: 'edit_file', target: 'dead.mjs' };
  const { off, on } = ab(events, act, { withBoard: true });
  assert.ok(computeSelfState(events).hearts.haste, '前提：软告警 haste 同时存在');
  assert.equal(off.altered, false);
  assert.equal(on.reason, 'LIBERTY_BLOCKED:DEAD_END_REPEAT_FAILURE', '硬约束不得被 HEART_HASTE 覆盖');
  assert.equal(on.tool, 'ask_user');
});

test('对照1c · D1 witness 对全部改道原因都输出非空纠偏；OFF(无改道) 返回 null', () => {
  const scenarios = [
    { events: [], call: ['edit_file', { rel_path: 'a.mjs' }], reason: 'UNREAD_BEFORE_EDIT' },
    { events: [ev('read', 'a.mjs'), ev('edit', 'a.mjs'), ev('edit', 'a.mjs')], call: ['edit_file', { rel_path: 'a.mjs' }], reason: 'HEART_HASTE' },
    { events: [ev('read', 'a.mjs'), err('test', 't', 'E1'), err('test', 't', 'E1')], call: ['read_file', { rel_path: 'a.mjs' }], reason: 'HEART_STUBBORN' },
    { events: [ev('read', 'a.mjs'), ev('read', 'a.mjs'), ev('read', 'a.mjs')], call: ['run_node_test', { rel_path: 't' }], reason: 'HEART_FEAR_OR_GREED' },
    { events: [ev('agree', 'u'), ev('agree', 'u'), ev('agree', 'u')], call: ['run_node_test', { rel_path: 't' }], reason: 'HEART_GLIDE' },
    { events: [ev('read', 'd.mjs'), err('edit', 'd.mjs'), err('edit', 'd.mjs')], call: ['edit_file', { rel_path: 'd.mjs' }], reason: 'LIBERTY_BLOCKED:DEAD_END_REPEAT_FAILURE' },
  ];
  for (const s of scenarios) {
    const tracker = createGoTracker(); tracker.events.push(...s.events); const traceRow = {};
    const hint = tracker.witness(loop, { msg: { content: '' }, calls: [{ function: { name: s.call[0], arguments: JSON.stringify(s.call[1]) } }], task: '', edited: [], traceRow });
    assert.equal(traceRow.goNextMove.reason, s.reason);
    assert.ok(typeof hint === 'string' && hint.startsWith(`[GO_PLAYER:${s.reason}]`), `${s.reason} 必须输出纠偏指令, 实得: ${hint}`);
  }
  const clean = createGoTracker(); clean.events.push(ev('read', 'a.mjs'));
  assert.equal(clean.witness(loop, { msg: { content: '' }, calls: [{ function: { name: 'read_file', arguments: '{"rel_path":"a.mjs"}' } }], task: '', edited: [], traceRow: {} }), null);
});

test('对照1d · D5 write_big_code 记为 edit，后续 edit 判定真实受影响', () => {
  const t = createGoTracker(); t.record('write_big_code', { rel_path: 'big.mjs' }, 'ok', false, false);
  assert.equal(t.events.at(-1).type, 'edit');
  assert.equal(computeSelfState(t.events).untestedEdits.includes('big.mjs'), true);
});

test('对照2 · GoodView 边界 ON：未读封顶并阻断 READY_TO_ACT，补齐证据后跃迁 CORE_INSIDE', () => {
  const blind = translateSelfState({ proposal: '我将改 core/a.mjs', unreadFiles: ['core/a.mjs'], verbalConfidence: 0.95 });
  assert.equal(blind.goodViewZone, 'OUT_OF_DOMAIN');
  assert.ok(blind.calibratedConfidence <= 0.45);
  assert.notEqual(blind.epistemicVerdict, 'READY_TO_ACT');
  const full = translateSelfState({ proposal: '我将改 core/a.mjs', readFiles: ['core/a.mjs', 'core/b.mjs'], unreadFiles: [], impactFiles: ['core/b.mjs'], ranCommands: [{ cmd: 'node --test', exitCode: 0 }], verbalConfidence: 0.95 });
  assert.equal(full.goodViewZone, 'CORE_INSIDE');
  assert.equal(full.epistemicVerdict, 'READY_TO_ACT');
  assert.ok(full.calibratedConfidence > blind.calibratedConfidence);
  const fake = translateSelfState({ proposal: '改', readFiles: ['core/a.mjs'], impactFiles: ['core/b.mjs'], ranCommands: [{ cmd: 'node --test', exitCode: 1 }], verbalConfidence: 0.95 });
  assert.notEqual(fake.epistemicVerdict, 'READY_TO_ACT', '只列影响文件+非 0 退出码不得解封');
  const tension = composeGlobalGoodView({ toolStrips: [{ file: 'f.mjs', line: 1, text: '删工具' }], largeFiles: [{ file: 'f.mjs', line: 1, lines: 999 }] });
  assert.equal(tension.globalGoodViewZone, 'OUT_OF_DOMAIN');
  assert.ok(tension.globalTensions.some((x) => x.file === 'f.mjs' && x.type === 'FREEDOM_VS_GUARD_TENSION'));
  assert.equal(composeGlobalGoodView({}).globalGoodViewZone, 'CORE_INSIDE');
});

test('对照3 · 改眼不改词：默认 eyes 不改道，调严单眼后真改道；复发只加规则被拒', () => {
  const traceBefore = [ev('read', 'a.mjs'), ev('edit', 'a.mjs')];
  const act = { tool: 'edit_file', target: 'a.mjs' };
  assert.equal(decideNextMove({ selfState: computeSelfState(traceBefore), proposedAction: act }).altered, false, '默认 eyes 不触发');
  const r = proposeEyeMutation({ issueKey: 'HASTE_1', candidateEyeKey: 'hasteEditsWithoutRun', newValue: 1, traceBefore, proposedAction: act });
  assert.equal(r.ok, true);
  assert.equal(r.actionDiff.changed, true);
  assert.equal(r.effective, true);
  assert.equal(r.actionDiff.afterMove.reason, 'HEART_HASTE');
  const again = proposeEyeMutation({ issueKey: 'HASTE_1', priorIssueHistory: ['HASTE_1'], newValue: 1, traceBefore, proposedAction: act });
  assert.equal(again.ok, false);
  assert.equal(again.error, 'REPEAT_ISSUE_NO_MORE_RULES');
  const noop = proposeEyeMutation({ issueKey: 'X', candidateEyeKey: 'fearRepeatReads', newValue: 5, traceBefore, proposedAction: act });
  assert.equal(noop.actionDiff.changed, false);
  assert.equal(noop.effective, false);
});

// 23 个核只起 1 个只读隔离子进程批量探查，避免 23 次 Node 冷启动打满 CPU 拖垮并行的 chaos_stress p99
const CORE8 = ['mediator_governor', 'self_calibration', 'view_boundary', 'goodview_ops_geometry', 'goodview_ops_algebra', 'ucb_ranker', 'thinking_engine', 'commonsense_frame'];
const BATCH2 = ['sheaf_glue', 'mental_simulator', 'vsm_channels', 'blueprint_reconciler', 'state_compiler', 'effect_bus'];
const BATCH3 = ['scene_world_kernel', 'microkernel_board', 'epistemic_refinery', 'belief_digest', 'field_to_chain_bridge', 'niche_restructurer', 'engineer_agent', 'negative_space', 'project_security_policy'];
const PROBE_ALL = probeModulesBatch(ROOT, [...CORE8, ...BATCH2, ...BATCH3].map((n) => `core/${n}.mjs`), { timeoutMs: 15000 });
const probeOf = (name) => PROBE_ALL.get(`core/${name}.mjs`);
for (const name of CORE8) {
  test(`对照4 · 动态探针 core/${name}.mjs 零崩溃`, () => {
    const r = probeOf(name);
    assert.equal(r.ok, true);
    assert.ok(r.probedFunctions.length > 0, '必须真探测到函数');
    assert.equal(r.confirmedBugs.length, 0, JSON.stringify(r.confirmedBugs.map((b) => `${b.fn}[${b.caseName}] ${b.message}`)));
    assert.equal(r.protoPolluted, false);
  });
}

test('对照4b · INVALID_SESSION 与 null 入参不抛', async () => {
  const { verifyThinkingTrajectory, createThinkingSession } = await import('../../core/thinking_engine.mjs');
  assert.deepEqual(verifyThinkingTrajectory(null), { ok: false, error: 'INVALID_SESSION' });
  assert.deepEqual(verifyThinkingTrajectory({}), { ok: false, error: 'INVALID_SESSION' });
  assert.doesNotThrow(() => createThinkingSession(null));
  void auditOwnThinking;
});

// ── 批2 收尾：D2 / 6 核探针 / 6 题基准 / metrics 流动管道条 ──
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import { runAbBenchmark, BENCH_TASKS, runBehavior } from '../../tools/benchmark_ab_repro.mjs';
import { createCageApp } from '../../cage-app/proxy.mjs';

test('D2 · 失败后穿插 read 不误清 stubborn；只有 verify 成功才清零', () => {
  const fails = [err('run', 't.mjs', 'E1'), err('run', 't.mjs', 'E1'), err('run', 't.mjs', 'E1')];
  assert.equal(computeSelfState(fails).hearts.stubborn, true, '基线：连续同错必须触发 stubborn');
  assert.equal(computeSelfState([...fails, ev('read', 'a.mjs')]).hearts.stubborn, true, '穿插 read 不得清零');
  assert.equal(computeSelfState([...fails, ev('read', 'a.mjs'), ev('verify', 't.mjs')]).hearts.stubborn, false, 'verify 成功后才清零');
});

for (const name of BATCH2) {
  test(`第2批 · 动态探针 core/${name}.mjs confirmedBugs 为 0`, () => {
    const r = probeOf(name);
    assert.equal(r.ok, true);
    assert.equal(r.confirmedBugs.length, 0, JSON.stringify(r.confirmedBugs.map((b) => `${b.fn}[${b.caseName}] ${b.message}`)));
    assert.equal(r.protoPolluted, false);
  });
}

test('6 题基准 · 纯注释骗分全 0 分，mock A/B 6/6', async () => {
  assert.equal(BENCH_TASKS.length, 6);
  for (const t of BENCH_TASKS) { assert.equal(t.check(`// ${t.id} throw ok:false 403 role owner export app.post server.mjs`), false, t.id + ' 被纯注释骗过'); assert.equal(t.check(''), false); }
  const r = await runAbBenchmark({ mock: true });
  assert.equal(r.ok, true);
  assert.deepEqual([r.bare.passed, r.cage.passed], [0, 6]);
});

test('GET /metrics · 200 HTML，exoskeleton_routes 全部 24 个 API 零遗漏接入 7 节点流动管道，零外链 CDN 零 innerHTML', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'metrics-ui-'));
  const up = http.createServer((q, s) => { s.writeHead(200); s.end('{}'); });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 });
  try {
    const { port } = await app.start(); const res = await fetch(`http://127.0.0.1:${port}/metrics`); const html = await res.text();
    assert.equal(res.status, 200); assert.match(res.headers.get('content-type') || '', /text\/html/);
    const routesSrc = fs.readFileSync(path.join(ROOT, 'cage-app', 'exoskeleton_routes.mjs'), 'utf8');
    const apis = [...new Set([...routesSrc.matchAll(/(?:path:\s*|post\()'(\/api\/[a-z0-9/_-]+)'/g)].map((m) => m[1]))].filter((p) => !/^\/api\/(collector|replay|models|web|bridge|evolution|thinking|situation|usage-persona|commander|vroid|wish|align|reports|context|truth|governor\/taskflow|compute-space)(?:\/|$)|^\/api\/governor\/body-status$/.test(p)); // 收集器/复盘 7 个 API 有独立页面 /bug-engine /data-replay；模型测速/体检 4 个 API 在独立区块「模型测速」，不计入 24 个监控管道 API；任务流 6 个 API 属于 /governor 页，均不属于 metrics 页
    const missing = apis.filter((a) => !html.includes(a));
    assert.equal(apis.length, 24, `exoskeleton_routes 应有 24 个功能 API，实际 ${apis.length}`); assert.equal(missing.length, 0, `metrics_ui 漏接 API：${missing.join(', ')}`);
    for (const k of ['mHealth', 'mReqs', 'mTtft', 'mCanary', 'rawProm']) assert.ok(html.includes(k), `缺 ${k}`);
    for (const id of ['flow', 'trends', 'go', 'forecast', 'exo', 'ripple', 'raw']) assert.ok(html.includes(`id="tab-${id}"`), `缺管道节点 ${id}`);
    for (const m of ['all', 'intent', 'consequence', 'epistemic', 'perspective', 'rectify']) assert.ok(html.includes(`['${m}', '${m}`), `缺统御官 Mode 胶囊 ${m}`);
    for (const k of ['normalOutput', 'governorCommitments', 'fourSlotMirror', 'allLimbsOpen', 'actionDiff.changed', 'REPEAT_ISSUE_NO_MORE_RULES']) assert.ok(html.includes(k), `缺 ${k}`);
    const hasExternalCdn = /(src|href)\s*=\s*["']https?:\/\//i.test(html) || /https?:\/\/[^"'\s)]*\.(js|css|woff2?)/i.test(html); const hasInnerHtml = /innerHTML|outerHTML|insertAdjacentHTML/.test(html);
    assert.equal(hasExternalCdn, false, '不得有外链'); assert.equal(hasInnerHtml, false, '零 XSS：禁用 innerHTML');
  } finally { await app.stop(); up.close(); up.closeAllConnections?.(); fs.rmSync(d, { recursive: true, force: true }); }
});

// ── 批3：path_traversal_guard CJS/ESM 兼容 + 9 核探针锁定 ──
const CJS_GOOD = `const path = require('path');
function safeResolvePath(root, p) {
  if (String(p).includes('\\0')) throw new Error('nul');
  const r = path.resolve(root); const t = path.resolve(r, String(p));
  if (t !== r && !t.startsWith(r + path.sep)) throw new Error('escape');
  return t;
}
module.exports = { safeResolvePath };`;
const CJS_BAD = `const path = require('path'); module.exports = { safeResolvePath: (r, p) => path.resolve(r, p) };`;

test('path_traversal_guard · CommonJS require+module.exports 正确实现 ok:true，有穿越漏洞仍 ok:false 且 why 是真实原因', () => {
  const good = runBehavior('path_traversal_guard', CJS_GOOD);
  assert.equal(good.ok, true, good.why);
  const bad = runBehavior('path_traversal_guard', CJS_BAD);
  assert.equal(bad.ok, false);
  assert.match(bad.why, /逃逸|空字节/);
  assert.equal(runBehavior('path_traversal_guard', 'const x = require("path"); throw new Error("boom")').ok, false);
});

for (const name of BATCH3) {
  test(`第3批 · 动态探针 core/${name}.mjs confirmedBugs 为 0 且无原型污染`, () => {
    const r = probeOf(name);
    assert.equal(r.ok, true);
    assert.equal(r.confirmedBugs.length, 0, JSON.stringify(r.confirmedBugs.map((b) => `${b.fn}[${b.caseName}] ${b.message}`)));
    assert.equal(r.protoPolluted, false);
  });
}
