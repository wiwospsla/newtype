// tests/self_evolution_archive.test.mjs — DGM 垫脚石档案 + 自认知改造自身策略 + Anytime-Valid 防退化门禁（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createEvolutionArchive, loadEvolutionArchive, saveEvolutionArchive, recordSteppingStone, selectParentSteppingStone, selectNextFocusWithEFE, proposeSelfModification, applySelfModificationWithGate, evolutionArchiveSnapshot } from '../core/self_evolution_archive.mjs';
import { runSelfEvolvingLoop, selfLoopStatus } from '../tools/self_evolving_loop.mjs';
import { createWorldAdminApi } from '../cage-app/admin_api.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `sea-${n}-`));
const snap = (d) => fs.readdirSync(d).sort().map((f) => `${f}:${fs.statSync(path.join(d, f)).size}`).join('|');
const DEFAULT = { maxReadStreak: 4, requireCheckpoint: false, preferScriptedGen: false, exploreMode: 'balanced' };

test('① core/self_evolution_archive.mjs <=185 行、零相对 import、只用 node:fs/node:path；world_facade.mjs 未被改动', () => {
  const src = read('core/self_evolution_archive.mjs');
  assert.ok(src.split('\n').length <= 185, `行数 ${src.split('\n').length}`);
  const specs = [...src.matchAll(/^import\s.*from\s+'([^']+)'/gm)].map((m) => m[1]);
  assert.deepEqual(specs.sort(), ['node:fs', 'node:path']);
  assert.ok(!/from\s+'\.{1,2}\//.test(src));
  assert.ok(!/self_evolution|self-evolution/.test(read('core/world_facade.mjs')));
  try { assert.equal(execFileSync('git', ['status', '--porcelain', '--', 'core/world_facade.mjs'], { cwd: ROOT, encoding: 'utf8' }).trim(), '', 'world_facade.mjs 有未提交改动'); }
  catch (e) { if (e.code !== 'ENOENT' && e.status === undefined) throw e; }
  assert.ok(read('tools/self_evolving_loop.mjs').split('\n').length <= 170);
});

test('② 垫脚石档案：80→30 退化时精准指回得分 80 的父代并建议回滚；passed 优先；score 钳位为有限数', () => {
  const a = createEvolutionArchive();
  assert.equal(selectParentSteppingStone(a).parent, null);
  const e1 = recordSteppingStone(a, { round: 1, score: 80, rootCauses: ['TEST_FAILED'], artifactRef: 'r1' });
  const e2 = recordSteppingStone(a, { round: 2, score: 30 });
  assert.deepEqual([e1.isNewBest, e2.isNewBest], [true, false]);
  const tie = createEvolutionArchive(); recordSteppingStone(tie, { round: 1, score: 50 });
  assert.equal(recordSteppingStone(tie, { round: 2, score: 50 }).isNewBest, false, '同分不算刷新历史最优');
  assert.equal(recordSteppingStone(tie, { round: 3, score: 51 }).isNewBest, true);
  const s = selectParentSteppingStone(a);
  assert.equal(s.parent.round, 1); assert.equal(s.parent.score, 80); assert.equal(s.best.artifactRef, 'r1'); assert.equal(s.latest.round, 2); assert.equal(s.shouldRollbackToBest, true);
  recordSteppingStone(a, { round: 3, score: 95 });
  const s3 = selectParentSteppingStone(a);
  assert.deepEqual([s3.parent.round, s3.shouldRollbackToBest], [3, false]);
  recordSteppingStone(a, { round: 4, score: 10, passed: true });
  const s4 = selectParentSteppingStone(a);
  assert.deepEqual([s4.parent.round, s4.shouldRollbackToBest], [4, false], 'passed 优先于高分');
  const bad = createEvolutionArchive();
  for (const sc of [NaN, Infinity, 'abc', undefined]) assert.equal(recordSteppingStone(bad, { round: 1, score: sc }).score, 0);
  assert.equal(recordSteppingStone(bad, { round: 2, score: '42' }).score, 42);
  assert.equal(recordSteppingStone(bad, { round: 3 }).passed, false);
});

test('③ 自认知改造自身：READ_PARALYSIS→maxReadStreak 2；EDIT/高失败率→requireCheckpoint；连续 2 轮停滞/下降→发散+脚本化', () => {
  const a = createEvolutionArchive();
  const p1 = proposeSelfModification(a, { harnessSelfCheck: { issues: ['HARNESS_READ_PARALYSIS'] } });
  assert.deepEqual([p1.ok, p1.shouldModify, p1.patch], [true, true, { maxReadStreak: 2 }]); assert.ok(p1.reasons.length === 1);
  assert.deepEqual(proposeSelfModification(a, { rootCauses: ['READ_PARALYSIS'] }).patch, { maxReadStreak: 2 });
  assert.deepEqual(proposeSelfModification(a, { rootCauses: ['EDIT_MATCH_FAILED'] }).patch, { requireCheckpoint: true });
  assert.deepEqual(proposeSelfModification(a, { harnessSelfCheck: { flags: ['TOOL_HIGH_FAIL_RATE'] } }).patch, { requireCheckpoint: true });
  assert.deepEqual(proposeSelfModification(a, { scoreHistory: [50, 50] }).patch, { preferScriptedGen: true, exploreMode: 'divergent' });
  assert.deepEqual(proposeSelfModification(a, { scoreHistory: [60, 40] }).patch, { preferScriptedGen: true, exploreMode: 'divergent' });
  for (const h of [[30, 50], [50], []]) assert.deepEqual([proposeSelfModification(a, { scoreHistory: h }).shouldModify, proposeSelfModification(a, { scoreHistory: h }).patch], [false, {}]);
  const all = proposeSelfModification(a, { rootCauses: ['READ_PARALYSIS', 'EDIT_MATCH_FAILED'], scoreHistory: [5, 5] });
  assert.deepEqual(all.patch, { maxReadStreak: 2, requireCheckpoint: true, preferScriptedGen: true, exploreMode: 'divergent' }); assert.equal(all.reasons.length, 3);
  a.activeStrategy.maxReadStreak = 2;
  assert.equal(proposeSelfModification(a, { rootCauses: ['READ_PARALYSIS'] }).shouldModify, false, '已是该策略就不重复提议');
  assert.deepEqual(a.activeStrategy, { ...DEFAULT, maxReadStreak: 2 }, '提议是纯函数，不改 activeStrategy');
});

test('④ Anytime-Valid 门禁：退化=REJECTED_REGRESSION 不动策略；不低于且有证据才 COMMITTED；原子写盘 + 坏盘降级', () => {
  const a = createEvolutionArchive();
  const r = applySelfModificationWithGate(a, { patch: { maxReadStreak: 2 }, beforeScore: 80, afterScore: 30, evidenceRef: 'ev:1' });
  assert.deepEqual([r.verdict, r.committed], ['REJECTED_REGRESSION', false]); assert.deepEqual(a.activeStrategy, DEFAULT); assert.equal(a.strategyHistory[0].verdict, 'REJECTED_REGRESSION');
  assert.equal(applySelfModificationWithGate(a, { patch: { maxReadStreak: 2 }, beforeScore: 50, afterScore: 60, evidenceRef: '  ' }).verdict, 'REJECTED_NO_EVIDENCE'); assert.deepEqual(a.activeStrategy, DEFAULT);
  const c = applySelfModificationWithGate(a, { patch: { maxReadStreak: 2 }, beforeScore: 50, afterScore: 50, evidenceRef: 'ev:2' });
  assert.deepEqual([c.verdict, c.committed, a.activeStrategy.maxReadStreak], ['COMMITTED', true, 2]);
  const d = applySelfModificationWithGate(a, { patch: { requireCheckpoint: true, hack: 1, maxReadStreak: 99 }, beforeScore: 1, afterScore: 9, evidenceRef: 'ev:3' });
  assert.deepEqual(d.record.patch, { requireCheckpoint: true }, '非法字段/越界值被清洗'); assert.deepEqual(a.activeStrategy, { ...DEFAULT, maxReadStreak: 2, requireCheckpoint: true });
  assert.equal(applySelfModificationWithGate(a, { patch: {}, beforeScore: 1, afterScore: 2, evidenceRef: 'x' }).verdict, 'INVALID_INPUT');
  assert.equal(applySelfModificationWithGate(a, { patch: { maxReadStreak: 3 }, beforeScore: 'x', afterScore: 2, evidenceRef: 'x' }).verdict, 'INVALID_INPUT');
  assert.deepEqual(a.strategyHistory.map((h) => h.verdict), ['REJECTED_REGRESSION', 'REJECTED_NO_EVIDENCE', 'COMMITTED', 'COMMITTED']);
  const dir = tmp('io'); const file = path.join(dir, 'sub', 'arch.json');
  recordSteppingStone(a, { round: 1, score: 7 }); saveEvolutionArchive(file, a); saveEvolutionArchive(file, a);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['arch.json'], '原子写后不残留 tmp');
  assert.deepEqual(loadEvolutionArchive(file), a);
  const empty = { version: 1, entries: [], activeStrategy: DEFAULT, strategyHistory: [] };
  assert.deepEqual(loadEvolutionArchive(path.join(dir, 'nope.json')), empty);
  fs.writeFileSync(file, '{坏盘'); assert.deepEqual(loadEvolutionArchive(file), empty);
  fs.writeFileSync(file, JSON.stringify({ version: 1, entries: 'x' })); assert.deepEqual(loadEvolutionArchive(file), empty);
  const snapA = evolutionArchiveSnapshot(a); const before = JSON.stringify(a);
  assert.deepEqual([snapA.readOnly, snapA.entryCount, snapA.committed, snapA.rejected, snapA.bestScore], [true, 1, 2, 2, 7]); assert.equal(JSON.stringify(a), before);
});

test('⑥a EFE 双支点：高 epistemicValue 跨盆地探索(135 steel_heavy → 20 wood_truss ev0.7) = EXPLORE_EPISTEMIC_FRONTIER 且绝不回滚；同盆地低价值崩盘才 EXPLOIT 回滚', () => {
  const a = createEvolutionArchive();
  recordSteppingStone(a, { round: 1, score: 135, niche: 'steel_heavy' });
  const e2 = recordSteppingStone(a, { round: 2, score: 20, epistemicValue: 0.7, niche: 'wood_truss' });
  assert.deepEqual([e2.efeScore, e2.epistemicValue, e2.niche], [48, 0.7, 'wood_truss']);
  const f = selectNextFocusWithEFE(a);
  assert.equal(f.mode, 'EXPLORE_EPISTEMIC_FRONTIER'); assert.equal(f.shouldRollbackToBest, false);
  assert.deepEqual([f.pragmaticBest.score, f.pragmaticBest.niche, f.epistemicBest.niche, f.selectedParent.round], [135, 'steel_heavy', 'wood_truss', 2], '两个 Pareto 支点并存，互不抹杀');
  assert.deepEqual(evolutionArchiveSnapshot(a).niches, ['steel_heavy', 'wood_truss']); assert.equal(evolutionArchiveSnapshot(a).latestFocusMode, 'EXPLORE_EPISTEMIC_FRONTIER');
  assert.equal(recordSteppingStone(a, { round: 3, score: 5, epistemicValue: 9, niche: '  ' }).epistemicValue, 1, 'epistemicValue 钳位 0..1，空 niche 回落 default');
  const b = createEvolutionArchive(); recordSteppingStone(b, { round: 1, score: 135, niche: 'steel_heavy' }); recordSteppingStone(b, { round: 2, score: 20, epistemicValue: 0.1, niche: 'steel_heavy' });
  const g = selectNextFocusWithEFE(b); assert.deepEqual([g.mode, g.shouldRollbackToBest, g.pragmaticBest.round], ['EXPLOIT_BEST_PARENT', true, 1]);
  assert.deepEqual([selectNextFocusWithEFE(createEvolutionArchive()).ok, selectNextFocusWithEFE(createEvolutionArchive()).shouldRollbackToBest], [true, false]);
});

test('⑥b 强制注意力转移：同盆地连续 2 轮 135→135 = ATTENTION_SHIFT_NEW_BASIN，不回滚并输出指令；有增长/换盆地/窗口不足不误触发', () => {
  const a = createEvolutionArchive();
  recordSteppingStone(a, { round: 1, score: 135, niche: 'steel_heavy' }); recordSteppingStone(a, { round: 2, score: 135, niche: 'steel_heavy' });
  const f = selectNextFocusWithEFE(a);
  assert.equal(f.mode, 'ATTENTION_SHIFT_NEW_BASIN'); assert.equal(f.shouldRollbackToBest, false); assert.equal(f.selectedParent, null);
  assert.match(f.attentionShiftDirective, /强制注意力转移/); assert.match(f.attentionShiftDirective, /steel_heavy/); assert.match(f.attentionShiftDirective, /严禁回滚/);
  assert.equal(selectNextFocusWithEFE(a, { stallWindow: 3 }).mode, 'EXPLOIT_BEST_PARENT', '窗口 3 轮但只有 2 条 = 不判停滞');
  const up = createEvolutionArchive(); recordSteppingStone(up, { round: 1, score: 100, niche: 'n' }); recordSteppingStone(up, { round: 2, score: 135, niche: 'n' });
  assert.deepEqual([selectNextFocusWithEFE(up).mode, selectNextFocusWithEFE(up).shouldRollbackToBest], ['EXPLOIT_BEST_PARENT', false], '有实质增长不算停滞');
  const sw = createEvolutionArchive(); recordSteppingStone(sw, { round: 1, score: 135, niche: 'a' }); recordSteppingStone(sw, { round: 2, score: 135, niche: 'b' });
  assert.notEqual(selectNextFocusWithEFE(sw).mode, 'ATTENTION_SHIFT_NEW_BASIN', '换了盆地 = 已完成转移，不再重复触发');
  const pass = createEvolutionArchive(); recordSteppingStone(pass, { round: 1, score: 100 }); recordSteppingStone(pass, { round: 2, score: 100, passed: true });
  assert.notEqual(selectNextFocusWithEFE(pass).mode, 'ATTENTION_SHIFT_NEW_BASIN', '已通过不触发转移');
});

const READS = [1, 2, 3, 4].map((i) => ({ step: i, toolCalls: ['read_file'] })); const WRITE = [{ step: 1, toolCalls: ['write_file'] }];
async function runLoop(scoreSeq, traceSeq, { dd = tmp('dd'), maxRounds = 3 } = {}) {
  const tasks = []; let v = 0; let c = 0;
  const verifyFn = () => { const s = scoreSeq[Math.min(v++, scoreSeq.length - 1)]; return { ok: s >= 100, score: s, output: `score=${s}` }; };
  const coderFn = async ({ task }) => { tasks.push(task); const t = traceSeq[Math.min(c++, traceSeq.length - 1)]; return { ok: false, steps: t.length, trace: t }; };
  const r = await runSelfEvolvingLoop({ workspace: tmp('ws'), dataDir: dd, goal: '修好 X', verifyFn, coderFn, maxRounds });
  const f = path.join(dd, 'self_evolution_archive.json');
  return { r, dd, tasks, arch: fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null };
}

test('⑤a 端到端：自转真产出档案，策略随自认知演进→下一轮验收 COMMITTED→跨任务第 1 轮直接用新策略；退化则拒收+回滚建议', async () => {
  const A = await runLoop([0, 10, 100], [READS, WRITE]);
  assert.equal(A.r.ok, true); assert.deepEqual(A.r.history.map((h) => h.score), [10, 100]);
  assert.match(A.tasks[0], /maxReadStreak=4/); assert.match(A.tasks[1], /自我改造补丁/); assert.match(A.tasks[1], /maxReadStreak=2/);
  assert.equal(A.r.history[1].evolution.gate, 'COMMITTED'); assert.equal(A.arch.activeStrategy.maxReadStreak, 2); assert.equal(A.r.activeStrategy.maxReadStreak, 2);
  assert.equal(A.arch.strategyHistory[0].verdict, 'COMMITTED'); assert.match(A.arch.strategyHistory[0].evidenceRef, /^selfloop:[0-9a-f]{10}:round2:score10->100$/);
  assert.deepEqual(A.arch.entries.map((e) => [e.round, e.score, e.passed]), [[1, 10, false], [2, 100, true]]);
  const A2 = await runLoop([0, 100], [WRITE], { dd: A.dd });
  assert.match(A2.tasks[0], /maxReadStreak=2/, '固化策略供同类任务第 1 轮直接提速');
  const B = await runLoop([0, 50, 20, 20], [READS, READS, WRITE]);
  assert.equal(B.r.history[1].evolution.gate, 'REJECTED_REGRESSION'); assert.equal(B.r.history[1].evolution.rollbackToBest, true);
  assert.match(B.tasks[2], /回滚建议/); assert.match(B.tasks[2], /第 1 轮最优 50/);
  assert.deepEqual(B.arch.activeStrategy, DEFAULT); assert.equal(B.arch.strategyHistory[0].verdict, 'REJECTED_REGRESSION');
  const Z = await runLoop([100], [WRITE]); assert.deepEqual([Z.r.roundsRun, Z.tasks.length, Z.arch], [0, 0, null], '已绿零轮收工，不白烧 coder，也不写档案');
});

test('⑤c 物理最佳垫脚石：第 1 轮把 design.json 改崩(100→20)，第 2 轮进入 coder 前磁盘已被自动还原成 best-v1', async () => {
  const ws = tmp('snapws'); const dd = tmp('snapdd'); const f = path.join(ws, 'design.json');
  fs.writeFileSync(f, 'best-v1');
  const verifyFn = () => ({ ok: false, score: fs.readFileSync(f, 'utf8') === 'best-v1' ? 100 : 20, output: 'x' });
  const seen = [];
  const coderFn = async ({ task }) => { seen.push({ disk: fs.readFileSync(f, 'utf8'), task }); if (seen.length === 1) fs.writeFileSync(f, 'broken-v2'); return { ok: false, steps: 1, trace: WRITE }; };
  const r = await runSelfEvolvingLoop({ workspace: ws, dataDir: dd, goal: '保住 design', verifyFn, coderFn, maxRounds: 2, snapshotFiles: ['design.json'] });
  assert.deepEqual(seen.map((s) => s.disk), ['best-v1', 'best-v1'], '第 2 轮进入 coder 时磁盘必须已是 best-v1');
  assert.equal(r.history[0].score, 20); assert.ok(r.history[0].physicallyRestored.includes('design.json'));
  assert.deepEqual(r.history[1].physicallyRestored, []); assert.match(seen[1].task, /物理恢复/);
  assert.equal(fs.readFileSync(path.join(dd, 'best_snapshots', 'design.json'), 'utf8'), 'best-v1');
  assert.ok(!fs.readdirSync(path.join(dd, 'best_snapshots')).some((n) => n.endsWith('.tmp')), '原子拷贝不残留 tmp');
  await assert.rejects(() => runSelfEvolvingLoop({ workspace: ws, dataDir: dd, goal: '越界', verifyFn, coderFn, maxRounds: 1, snapshotFiles: ['../evil.json'] }), /SNAPSHOT_PATH_ESCAPES/);
  assert.equal(fs.existsSync(path.join(ws, '..', 'evil.json')), false);
});

test('⑤b GET /api/world/self-evolution 200 只读不写盘；selfLoopStatus 带 evolution；user_ui 0 漂移；check_real_wiring 全空', async () => {
  const dd = tmp('api'); const api = createWorldAdminApi({ dataDir: dd, rootDir: ROOT });
  const srv = http.createServer((req, res) => { api.handle(req, res, new URL(req.url, 'http://127.0.0.1')).then((h) => { if (!h) { res.writeHead(404); res.end('{}'); } }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const get = async () => { const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/world/self-evolution`); return { status: res.status, j: await res.json() }; };
  try {
    const before = snap(dd); const e = await get();
    assert.equal(e.status, 200); assert.deepEqual([e.j.readOnly, e.j.persisted, e.j.entryCount], [true, false, 0]); assert.equal(snap(dd), before, '只读端点不许写盘');
    const a = createEvolutionArchive(); recordSteppingStone(a, { round: 1, score: 66 }); saveEvolutionArchive(path.join(dd, 'self_evolution_archive.json'), a);
    const before2 = snap(dd); const f = await get();
    assert.deepEqual([f.j.persisted, f.j.entryCount, f.j.bestScore], [true, 1, 66]); assert.equal(snap(dd), before2);
    const st = selfLoopStatus(dd); assert.equal(st.evolution.entryCount, 1); assert.equal(st.readOnly, true); assert.equal(snap(dd), before2);
  } finally { await new Promise((r) => srv.close(r)); }
  const ui = read('cage-app/user_ui.html');
  assert.match(ui, /\['self-evolution',\s*'[^']+',/, 'ORGANS 里要有 self-evolution');
  assert.match(ui, /'lossless-lessons', 'conduit-net', 'self-evolution', 'refinery', 'atlas'\];/, 'WORLD_JSON 插在 refinery 之前且末尾保持');
  assert.match(read('cage-app/admin_api.mjs'), /^import \{[^}]*evolutionArchiveSnapshot[^}]*\} from '\.\.\/core\/self_evolution_archive\.mjs';$/m);
  const roots = [ROOT, ...(fs.existsSync('D:/newtype') ? ['D:/newtype'] : [])];
  for (const root of roots) { const h = checkArchitectureHealth(root); assert.deepEqual([h.reverseDeps, h.orphans, h.fakeWired], [[], [], []], `${root}：${JSON.stringify(h).slice(0, 300)}`); }
});
