// tests/regression/real_causal_effect_ablation.test.mjs — ON vs OFF 真影响对照：只测"行为序列/决策真的不同"，不测存在性或文本长度
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { computeSelfState, decideNextMove, reconstructBoardFromTrace, auditOwnThinking, proposeEyeMutation } from '../../core/go_player_loop.mjs';
import * as loop from '../../core/go_player_loop.mjs';
import { translateSelfState, composeGlobalGoodView } from '../../core/cognitive_exoskeleton.mjs';
import { createGoTracker } from '../../tools/go_coder_glue.mjs';
import { probeModuleBoundaries } from '../../tools/shishan_scanner.mjs';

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

const CORE8 = ['mediator_governor', 'self_calibration', 'view_boundary', 'goodview_ops_geometry', 'goodview_ops_algebra', 'ucb_ranker', 'thinking_engine', 'commonsense_frame'];
for (const name of CORE8) {
  test(`对照4 · 动态探针 core/${name}.mjs 零崩溃`, () => {
    const r = probeModuleBoundaries(ROOT, `core/${name}.mjs`, { timeoutMs: 8000 });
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
