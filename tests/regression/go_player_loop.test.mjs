// tests/regression/go_player_loop.test.mjs — 围棋棋手三合一闭环 A1–A5 / B1–B5 / C1–C6 硬验收 + 真实 HTTP 端到端
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createCageApp } from '../../cage-app/proxy.mjs';
import { DEFAULT_EYES, computeSelfState, decideNextMove, reconstructBoardFromTrace, proposeEyeMutation, auditOwnThinking } from '../../core/go_player_loop.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const ev = (type, target, extra = {}) => ({ type, target, ok: true, ts: 0, ...extra });
const step = (events, proposedAction, o = {}, on = true) => { const selfState = computeSelfState(events, o); return { selfState, move: decideNextMove({ selfState, proposedAction, introspectionEnabled: on }) }; };

test('A1/A2/A5：未读就想 edit —— 关自省放行，开自省改为 PROBE_READ(read_file)', () => {
  const act = { tool: 'edit_file', target: 'a.mjs' };
  const off = step([], act, { targetFiles: ['a.mjs'] }, false).move; const on = step([], act, { targetFiles: ['a.mjs'] }, true).move;
  assert.deepEqual(off, { actionType: 'EXECUTE_TOOL', tool: 'edit_file', target: 'a.mjs', altered: false });
  assert.deepEqual(on, { actionType: 'PROBE_READ', tool: 'read_file', target: 'a.mjs', reason: 'UNREAD_BEFORE_EDIT', altered: true });
  assert.equal(step([ev('read', 'a.mjs')], act, { targetFiles: ['a.mjs'] }).move.altered, false, '读过就放行');
});

test('A1/A2/A5：改完不测就想 claim_done —— 开自省改为 RUN_VERIFY(run_tests)；测过后放行', () => {
  const evs = [ev('read', 'a.mjs'), ev('edit', 'a.mjs')]; const act = { tool: 'claim_done' };
  const s = step(evs, act); assert.deepEqual(s.selfState.untestedEdits, ['a.mjs']);
  assert.deepEqual(s.move, { actionType: 'RUN_VERIFY', tool: 'run_tests', target: 'a.mjs', reason: 'UNTESTED_EDITS', altered: true });
  assert.equal(step(evs, act, {}, false).move.altered, false);
  const done = step([...evs, ev('test', 'a.mjs')], act); assert.deepEqual(done.selfState.untestedEdits, []); assert.equal(done.move.altered, false);
});

test('A3：五心各由真实事件流精准触发，并转向对应动作；证据带事件序号', () => {
  const R = (t) => ev('read', t);
  const haste = step([R('a'), ev('edit', 'a'), ev('edit', 'a')], { tool: 'edit_file', target: 'a' });
  assert.ok(haste.selfState.hearts.haste); assert.deepEqual(haste.selfState.heartAlerts.find((a) => a.heart === 'haste').evidence, [1, 2]);
  assert.deepEqual([haste.move.actionType, haste.move.reason], ['RUN_VERIFY', 'HEART_HASTE']);
  const fear = step([R('a'), R('a'), R('a')], { tool: 'read_file', target: 'a' });
  assert.ok(fear.selfState.hearts.fear); assert.deepEqual([fear.move.actionType, fear.move.reason], ['ASK_USER', 'HEART_FEAR_OR_GREED']);
  const f = (sig) => ev('test', 't', { ok: false, errorSig: sig });
  const stubborn = step([R('a'), f('E1'), ev('edit', 'a'), f('E1')], { tool: 'edit_file', target: 'a' });
  assert.ok(stubborn.selfState.hearts.stubborn); assert.deepEqual([stubborn.move.actionType, stubborn.move.reason], ['SWITCH_STRATEGY', 'HEART_STUBBORN']);
  assert.equal(step([f('E1'), f('E2')], { tool: 'read_file', target: 'a' }).selfState.hearts.stubborn, false, '错误签名不同不算轴');
  const glide = step([ev('agree', 'u'), ev('agree', 'u'), ev('agree', 'u')], { tool: 'reply' });
  assert.ok(glide.selfState.hearts.glide); assert.deepEqual([glide.move.actionType, glide.move.reason], ['PROBE_READ', 'HEART_GLIDE']);
  const greed = step([R('x/b'), ev('edit', 'x/b')], { tool: 'run_tests' }, { allowedScope: ['src'] });
  assert.ok(greed.selfState.hearts.greed); assert.deepEqual([greed.move.actionType, greed.move.reason], ['ASK_USER', 'HEART_FEAR_OR_GREED']);
  assert.equal(step([R('src/b'), ev('edit', 'src/b')], { tool: 'run_tests' }, { allowedScope: ['src'] }).selfState.hearts.greed, false);
  assert.ok(Object.values(computeSelfState([]).hearts).every((x) => x === false));
});

test('A4：自述无效 —— 事件里夹带 claim/自述字段不影响推导，只有真实事件有效', () => {
  const a = computeSelfState([ev('edit', 'a', { claim: '我已经测过了' }), { type: 'user', target: '我全读过了' }], {});
  assert.deepEqual(a.untestedEdits, ['a']); assert.deepEqual(a.readFiles, []);
});

test('B1–B5：同一事件流两次重建盘面深度全等；含子与空；候选带气与厚薄先后', () => {
  const evs = [ev('read', 'a.mjs'), ev('edit', 'a.mjs'), ev('test', 'a.mjs', { ok: false, errorSig: 'E' }), ev('test', 'a.mjs', { ok: false, errorSig: 'E' })];
  const opt = { universe: ['a.mjs', 'b.mjs', 'c.mjs'], candidateMoves: [{ id: 'm1', tool: 'edit_file', target: 'b.mjs' }, { id: 'm2', tool: 'read_file', target: 'b.mjs' }, { id: 'm3', tool: 'run_tests', target: 'a.mjs' }, { id: 'm4', tool: 'delete_file', target: 'zzz' }] };
  const b1 = reconstructBoardFromTrace(evs, opt); const b2 = reconstructBoardFromTrace(JSON.parse(JSON.stringify(evs)), opt);
  assert.deepEqual(b1, b2); assert.equal(JSON.stringify(b1), JSON.stringify(b2));
  assert.deepEqual(b1.unexplored, ['b.mjs', 'c.mjs']); assert.deepEqual(b1.executed.map((s) => [s.id, s.count, s.lastOk]), [['read:a.mjs', 1, true], ['edit:a.mjs', 1, true], ['test:a.mjs', 2, false]]);
  for (const m of b1.moves) { assert.equal(typeof m.liberties.available, 'boolean'); assert.equal(typeof m.liberties.blocked, 'boolean'); assert.equal(typeof m.liberties.cost, 'number'); assert.equal(typeof m.posture.rollbackable, 'boolean'); assert.ok(['sente', 'gote', 'tenuki'].includes(m.posture.initiative)); assert.equal(typeof m.posture.tight, 'boolean'); }
  const by = Object.fromEntries(b1.moves.map((m) => [m.id, m]));
  assert.equal(by.m1.liberties.blockedReason, 'UNREAD_BEFORE_EDIT'); assert.equal(by.m2.liberties.available, true); assert.equal(by.m2.posture.initiative, 'sente');
  assert.equal(by.m3.posture.tight, false); assert.equal(by.m4.posture.rollbackable, false); assert.equal(by.m4.posture.initiative, 'tenuki');
  assert.equal(by.m1.posture.initiative, 'gote');
});

test('C1–C6：复发不许只加规则；一局只改一个眼；弃子；改眼后 actionDiff.changed 才算 effective', () => {
  const trace = [ev('read', 'a'), ev('edit', 'a'), ev('edit', 'a')]; const base = { issueKey: 'haste-no-test', currentEyes: DEFAULT_EYES, traceBefore: trace, proposedAction: { tool: 'edit_file', target: 'a' } };
  const r1 = proposeEyeMutation({ ...base, candidateEyeKey: 'hasteEditsWithoutRun', newValue: 5, pruneTarget: 'rule:old-note' });
  assert.equal(r1.ok, true); assert.equal(r1.effective, true); assert.equal(r1.actionDiff.changed, true);
  assert.equal(r1.actionDiff.beforeMove.reason, 'HEART_HASTE'); assert.equal(r1.actionDiff.afterMove.altered, false); assert.deepEqual(r1.pruned, ['rule:old-note']); assert.equal(r1.eyes.hasteEditsWithoutRun, 5);
  assert.equal(DEFAULT_EYES.hasteEditsWithoutRun, 2, '不得原地改默认眼');
  const noop = proposeEyeMutation({ ...base, candidateEyeKey: 'glideConsecutiveAgrees', newValue: 9 });
  assert.equal(noop.ok, true); assert.equal(noop.effective, false); assert.equal(noop.actionDiff.changed, false, '动作没变绝不算有效');
  assert.equal(proposeEyeMutation({ ...base, candidateEyeKey: ['hasteEditsWithoutRun', 'fearRepeatReads'], newValue: 5 }).error, 'ONE_EYE_PER_GAME');
  const rep = proposeEyeMutation({ ...base, priorIssueHistory: ['haste-no-test'] });
  assert.deepEqual([rep.ok, rep.error], [false, 'REPEAT_ISSUE_NO_MORE_RULES']);
  assert.equal(proposeEyeMutation({ ...base, priorIssueHistory: [{ issueKey: 'haste-no-test' }], candidateEyeKey: 'hasteEditsWithoutRun', newValue: 5 }).ok, true, '复发但给了可执行参数变更则允许');
  assert.equal(proposeEyeMutation({ ...base, candidateEyeKey: 'notAnEye', newValue: 3 }).ok, false);
});

async function withApp(fn) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'go-'));
  const up = http.createServer((req, res) => { req.resume(); res.end('{}'); }); await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 });
  try { const { port } = await app.start(); return await fn(`http://127.0.0.1:${port}`); } finally { await app.stop(); up.close(); up.closeAllConnections?.(); fs.rmSync(d, { recursive: true, force: true }); }
}
const post = async (base, p, body) => { const r = await fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, j: await r.json() }; };

test('真实 HTTP：/api/go/board /api/go/step /api/go/iterate 全 200，开/关自省动作不同', async () => {
  await withApp(async (base) => {
    const traceEvents = [ev('read', 'a.mjs'), ev('edit', 'a.mjs')];
    const b = await post(base, '/api/go/board', { traceEvents, universe: ['a.mjs', 'b.mjs'], candidateMoves: [{ tool: 'edit_file', target: 'b.mjs' }] });
    assert.equal(b.status, 200, JSON.stringify(b.j)); assert.deepEqual(b.j.board.unexplored, ['b.mjs']); assert.equal(b.j.board.moves[0].liberties.blocked, true);
    const on = await post(base, '/api/go/step', { traceEvents, proposedAction: { tool: 'claim_done' }, introspectionEnabled: true });
    const off = await post(base, '/api/go/step', { traceEvents, proposedAction: { tool: 'claim_done' }, introspectionEnabled: false });
    assert.equal(on.status, 200); assert.equal(off.status, 200); assert.equal(on.j.nextMove.actionType, 'RUN_VERIFY'); assert.equal(off.j.nextMove.altered, false); assert.ok(on.j.selfState.hearts);
    const it = await post(base, '/api/go/iterate', { issueKey: 'k', traceBefore: [ev('read', 'a'), ev('edit', 'a'), ev('edit', 'a')], proposedAction: { tool: 'edit_file', target: 'a' }, candidateEyeKey: 'hasteEditsWithoutRun', newValue: 4 });
    assert.equal(it.status, 200); assert.equal(it.j.effective, true); assert.equal(it.j.actionDiff.changed, true);
    const bad = await post(base, '/api/go/iterate', { issueKey: 'k', priorIssueHistory: ['k'] }); assert.equal(bad.status, 400); assert.match(bad.j.error, /REPEAT_ISSUE_NO_MORE_RULES/);
  });
});

test('铁律：go_player_loop.mjs ≤175 行、零 import、不碰 world_facade', () => {
  const src = fs.readFileSync(path.join(ROOT, 'core', 'go_player_loop.mjs'), 'utf8');
  assert.ok(src.split('\n').length <= 176); assert.equal(/^\s*import\s/m.test(src), false); assert.equal(/require\(|import\(/.test(src), false);
});

test('caged_coder 真接入：胶水未读先改被改道为 read_file，读过/自己写过放行；caged_coder 静态引用胶水', async () => {
  const { createGoTracker } = await import('../../tools/go_coder_glue.mjs');
  const g = createGoTracker(); const rd = (a) => `CONTENT(${a.rel_path})`;
  const out = g.guard('edit_file', { rel_path: 'a.mjs' }, rd, 1); assert.match(out, /GO_PLAYER:UNREAD_BEFORE_EDIT[\s\S]*CONTENT\(a\.mjs\)/);
  assert.equal(g.guard('edit_file', { rel_path: 'a.mjs' }, rd, 2), null, '改道后已读，放行');
  g.record('write_file', { rel_path: 'n.mjs' }, 'ok', false, false); assert.equal(g.guard('edit_file', { rel_path: 'n.mjs' }, rd, 3), null, '自己写的文件不算未读');
  assert.equal(g.guard('write_file', { rel_path: 'z.mjs' }, rd, 4), null);
  g.record('edit_file', { rel_path: 'a.mjs' }, 'ok', false, false); const sn = g.snap(5); assert.deepEqual([...sn.selfState.untestedEdits].sort(), ['a.mjs', 'n.mjs']);
  assert.equal(g.snap(1).goRedirects.length, 1);
  const cc = fs.readFileSync(path.join(ROOT, 'tools', 'caged_coder.mjs'), 'utf8'); for (const k of ['createGoTracker()', 'go.guard(', 'go.record(', 'go.snap(']) assert.ok(cc.includes(k), k);
});

test('auditOwnThinking：检出前提跳跃/框架惯性/卡顿摩擦/目标背离 → REFRAME_BEFORE_ACTING；干净输入 CLEAR', () => {
  const bad = auditOwnThinking({ reasoning: '应该没问题，肯定是它，直接新建一个脚本再加条规则', proposedAction: { tool: 'edit_file', target: 'a.mjs' }, userGoal: '别删东西，先查再改，做减法', traceEvents: [ev('edit', 'a.mjs', { ok: false, errorSig: 'E1' }), ev('edit', 'a.mjs', { ok: false, errorSig: 'E1' })] });
  assert.equal(bad.ok, true); assert.ok(bad.layers.hiddenPremises.length >= 2); assert.ok(bad.layers.frameworkInertia.length >= 2);
  assert.equal(bad.layers.stuckFriction.stuckDetected, true); assert.ok(bad.layers.goalAlignment.length >= 1);
  assert.equal(bad.blindSpotCount, 4); assert.equal(bad.thinkingVerdict, 'REFRAME_BEFORE_ACTING'); assert.ok(bad.suggestedReframe.length > 0);
  const clean = auditOwnThinking({ reasoning: '先读 a.mjs 再改', proposedAction: { tool: 'read_file', target: 'a.mjs' }, userGoal: '修 bug', traceEvents: [] });
  assert.equal(clean.thinkingVerdict, 'CLEAR'); assert.equal(clean.blindSpotCount, 0);
  assert.equal(auditOwnThinking({ reasoning: '默认就行' }).thinkingVerdict, 'PAUSE_AND_VERIFY'); assert.equal(auditOwnThinking().thinkingVerdict, 'CLEAR');
});

test('decideNextMove：REFRAME_BEFORE_ACTING 开自省真转 SWITCH_STRATEGY，关自省不改，五心告警优先', () => {
  const thinkingAudit = { thinkingVerdict: 'REFRAME_BEFORE_ACTING' }; const act = { tool: 'read_file', target: 'a.mjs' }; const selfState = computeSelfState([], {});
  assert.deepEqual(decideNextMove({ selfState, proposedAction: act, thinkingAudit }), { actionType: 'SWITCH_STRATEGY', tool: 'reframe_or_ask', reason: 'THINKING_WITNESS_REFRAME', altered: true });
  assert.equal(decideNextMove({ selfState, proposedAction: act, thinkingAudit, introspectionEnabled: false }).altered, false);
  assert.equal(decideNextMove({ selfState, proposedAction: act, thinkingAudit: { thinkingVerdict: 'CLEAR' } }).altered, false);
  const hot = computeSelfState([ev('read', 'a'), ev('edit', 'a'), ev('edit', 'a')], {});
  assert.equal(decideNextMove({ selfState: hot, proposedAction: act, thinkingAudit }).reason, 'HEART_HASTE');
});

test('caged_coder 与 /api/go/step 真接入 go_player_loop（源码 + 运行）', async () => {
  const cc = fs.readFileSync(path.join(ROOT, 'tools', 'caged_coder.mjs'), 'utf8');
  assert.match(cc, /import \{[^}]*computeSelfState[^}]*decideNextMove[^}]*reconstructBoardFromTrace[^}]*auditOwnThinking[^}]*\} from '\.\.\/core\/go_player_loop\.mjs'/);
  for (const k of ['go.witness({ computeSelfState, decideNextMove, reconstructBoardFromTrace, auditOwnThinking }', 'THINKING_WITNESS_REFRAME', 'goHint']) assert.ok(cc.includes(k), k);
  await withApp(async (base) => {
    const r = await post(base, '/api/go/step', { traceEvents: [], proposedAction: { tool: 'read_file', target: 'a' }, reasoning: '直接新建一个文件再加条规则', userGoal: '做减法' });
    assert.equal(r.status, 200, JSON.stringify(r.j)); assert.equal(r.j.thinkingAudit.thinkingVerdict, 'REFRAME_BEFORE_ACTING'); assert.equal(r.j.nextMove.reason, 'THINKING_WITNESS_REFRAME');
    const plain = await post(base, '/api/go/step', { traceEvents: [], proposedAction: { tool: 'read_file', target: 'a' } }); assert.equal(plain.j.thinkingAudit, undefined);
  });
});

test('go.witness 运行：思维盲区 → traceRow 带 goNextMove/thinkingAudit 且返回纠偏提示；干净思维返回 null', async () => {
  const { createGoTracker } = await import('../../tools/go_coder_glue.mjs'); const fns = { computeSelfState, decideNextMove, reconstructBoardFromTrace, auditOwnThinking };
  const call = { function: { name: 'read_file', arguments: '{"rel_path":"a.mjs"}' } }; const g = createGoTracker(); const row = {};
  const hint = g.witness(fns, { msg: { content: '直接新建一个文件再加条规则' }, calls: [call], task: '做减法', edited: new Set(), traceRow: row });
  assert.match(hint, /THINKING_WITNESS_REFRAME/); assert.equal(row.goNextMove.reason, 'THINKING_WITNESS_REFRAME'); assert.equal(row.thinkingVerdict, 'REFRAME_BEFORE_ACTING');
  const row2 = {}; assert.equal(g.witness(fns, { msg: { content: '先读文件' }, calls: [call], task: '修 bug', edited: new Set(), traceRow: row2 }), null); assert.equal(row2.thinkingVerdict, 'CLEAR');
});
