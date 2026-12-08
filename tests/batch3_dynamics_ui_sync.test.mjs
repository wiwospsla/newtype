// tests/batch3_dynamics_ui_sync.test.mjs — Batch 3：动力学演化池 / 成长交叉曲线 / Easy-Hard 投影 / 空降探针与 Merkle 同步（跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorldFacade, checkArchitectureHealth } from '../core/world_facade.mjs';
import { updateBedResistance, rewireMethodEdge, stepReplicatorPool, assignCausalCredit } from '../core/dynamics_pool.mjs';
import { buildUserProjection, parseNaturalFeedback } from '../core/user_projection.mjs';
import { probeUnknownRepo, computeMerkleRoot, mergeCrdtItems } from '../core/portable_sync.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `b3-${n}-`));
const NEW_USED = new Set([8, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]); // 0-based 轮次：第 9、11-20 轮用新策略
const lines = (f) => fs.readFileSync(path.join(repo, f), 'utf8').split('\n').length;

test('行数上限 + 新模块零相对 import', () => {
  assert.ok(lines('core/dynamics_pool.mjs') <= 145);
  assert.ok(lines('core/user_projection.mjs') <= 135);
  assert.ok(lines('core/portable_sync.mjs') <= 135);
  assert.ok(lines('core/world_facade.mjs') <= 220);
  for (const f of ['dynamics_pool', 'user_projection', 'portable_sync']) {
    const src = fs.readFileSync(path.join(repo, 'core', `${f}.mjs`), 'utf8');
    assert.ok(!/from\s+['"]\./.test(src) && !/import\s*\(\s*['"]\./.test(src), `${f} 不许有相对 import`);
  }
});

test('① 动力学：Exner 封阀 / 连败 2 次重连 / 复制-变异 / 因果信用只更新被引用', () => {
  assert.equal(updateBedResistance(0.5, { passed: 1 }).resistance, 0.36);
  let R = 0.5; let r;
  for (let i = 0; i < 3; i++) { r = updateBedResistance(R, { failed: 1 }); R = r.resistance; }
  assert.equal(r.valveClosed, true); assert.ok(R >= 0.95 && R <= 1);
  assert.equal(updateBedResistance(0.06, { passed: 5 }).resistance, 0.05, '下限 0.05');
  assert.equal(updateBedResistance(0.5, { passed: 1 }).valveClosed, false);

  const edges = [{ id: 'e1', from: 'goal', to: 'm_old' }, { id: 'e2', from: 'goal', to: 'm_x' }];
  const keep = rewireMethodEdge(edges, 'e1', { failedStreak: 1, altTarget: 'm_new' });
  assert.equal(keep.rewired, false); assert.deepEqual(keep.edges, edges);
  const cut = rewireMethodEdge(edges, 'e1', { failedStreak: 2, altTarget: 'm_new' });
  assert.equal(cut.rewired, true);
  assert.ok(!cut.edges.some((e) => e.to === 'm_old') && cut.edges.some((e) => e.from === 'goal' && e.to === 'm_new'));
  assert.equal(edges[0].to, 'm_old', '入参不许被改');
  assert.equal(rewireMethodEdge(edges, 'nope', { failedStreak: 5, altTarget: 'z' }).reason, 'NO_EDGE');

  const pool = [{ id: 'a', share: 0.5, fitness: 0.9 }, { id: 'b', share: 0.5, fitness: 0.3 }];
  const s1 = stepReplicatorPool(pool);
  assert.ok(s1.methods[0].share > 0.5 && s1.methods[1].share < 0.5);
  assert.ok(Math.abs(s1.methods.reduce((s, m) => s + m.share, 0) - 1) < 1e-4, '份额归一');
  assert.deepEqual(s1.mutants, []);
  const s2 = stepReplicatorPool(pool, { prevAvgFitness: 0.9 });
  assert.equal(s2.declined, true);
  assert.equal(s2.mutants[0].parentId, 'a'); assert.equal(s2.mutants[0].share, 0);
  assert.equal(pool[0].share, 0.5, '入参不许被改');

  const credit = assignCausalCredit([{ id: 'e1', alpha: 3, beta: 2 }, 'e2', { id: 'e3', alpha: 5, beta: 5 }], ['e1', 'ghost'], true);
  assert.deepEqual(credit.credits.e1, { alpha: 4, beta: 2 });
  assert.deepEqual(credit.credits.e2, { alpha: 1, beta: 1 }, '未引用零变化');
  assert.deepEqual(credit.credits.e3, { alpha: 5, beta: 5 }, '未引用零变化');
  assert.deepEqual(credit.updated, ['e1']); assert.deepEqual(credit.ignored, ['ghost']);
  assert.deepEqual(assignCausalCredit(['e1'], ['e1'], false).credits.e1, { alpha: 1, beta: 2 });
});

test('② 20 轮成长交叉曲线实证（经 facade 写 growth_steps.jsonl）', () => {
  const dir = tmp('growth');
  const f = createWorldFacade(dir);
  for (let i = 0; i < 20; i++) {
    // 第 1-6 轮只用旧坏策略（高冲突）；第 7 轮新策略诞生（仍用旧）；第 8-20 轮旧策略逐步衰减、新策略上升
    const used = NEW_USED.has(i) ? 'new_good' : 'old_bad';
    const w = f.recordGrowthStep({
      runId: `r${i}`, bucket: 'fix', usedStrategy: used,
      conflictCount: i < 6 ? 3 : i < 9 ? 1 : 0, birthStrategy: i === 6 ? 'new_good' : '', passed: used === 'new_good',
    });
    assert.equal(w.ok, true);
  }
  assert.equal(fs.readFileSync(path.join(dir, 'growth_steps.jsonl'), 'utf8').trim().split('\n').length, 20);
  const ev = f.verifyGrowthEvidence('fix');
  assert.equal(ev.ok, true, JSON.stringify(ev));
  assert.equal(ev.crossed, true);
  assert.equal(ev.oldStrategy, 'old_bad'); assert.equal(ev.newStrategy, 'new_good');
  assert.ok(ev.oldShare[0] > ev.oldShare.at(-1) && ev.newShare.at(-1) > ev.newShare[0]);
  // 反例：新策略在诞生前被用过 -> 不算
  const dir2 = tmp('growth-bad');
  const g = createWorldFacade(dir2);
  for (let i = 0; i < 8; i++) g.recordGrowthStep({ runId: `x${i}`, bucket: 'fix', usedStrategy: i === 0 ? 'new_good' : 'old_bad', conflictCount: 1, birthStrategy: i === 5 ? 'new_good' : '' });
  assert.equal(g.verifyGrowthEvidence('fix').ok, false);
});

test('③ Easy/Hard 无损往返 + 情绪气话隔离', () => {
  const goalTree = { goal: '修好登录', children: [{ goal: '读日志', status: 'done' }, { goal: '改配置', status: 'done' }, { goal: '回归测试', status: 'todo' }] };
  const rawTrace = [{ step: 'read', passed: true, touched: [] }, { step: 'patch', passed: true, touched: ['a.cfg'] }];
  const snap = structuredClone({ goalTree, rawTrace });
  const easy = buildUserProjection({ mode: 'easy', goalTree, rawTrace });
  assert.equal(easy.mode, 'easy'); assert.equal(easy.resultCard.length, 3);
  const text = [easy.inputSlot.label, ...easy.resultCard, easy.acceptance].join('');
  assert.ok(!/[{}[\]`<>]|JSON|function|=>/.test(text), `easy 不许出现代码味：${text}`);
  assert.ok(easy.resultCard[0].includes('2') && easy.resultCard[1].includes('通过') && easy.resultCard[2].includes('1'));
  assert.ok(!('rawTrace' in easy) && !('goalTree' in easy));
  const bad = buildUserProjection({ goalTree, rawTrace: [{ passed: false }] });
  assert.ok(bad.resultCard[1].includes('没'));

  const hard = buildUserProjection({ mode: 'hard', goalTree, rawTrace });
  assert.deepEqual(hard.rawTrace, rawTrace); assert.deepEqual(hard.goalTree, goalTree);
  assert.equal(hard.zoomPointers.length, 5); assert.ok(hard.replay.entry);
  assert.deepEqual(hard.easy, easy, 'hard 里的 easy 档与单独 easy 一致');
  assert.deepEqual(buildUserProjection({ mode: 'easy', goalTree: hard.goalTree, rawTrace: hard.rawTrace }), easy, 'hard→easy 无损');
  assert.deepEqual({ goalTree, rawTrace }, snap, '绝不改底盘数据');
  hard.rawTrace.push({ x: 1 });
  assert.equal(rawTrace.length, 2, 'hard 是深拷贝，改它不碰底盘');

  const vent = parseNaturalFeedback('你他妈cnm');
  assert.equal(vent.emotionOnly, true); assert.deepEqual(vent.corrections, []); assert.equal(vent.hardRulesChanged, false);
  const fix = parseNaturalFeedback('太啰嗦了');
  assert.equal(fix.emotionOnly, false); assert.equal(fix.corrections[0].kind, 'too_verbose'); assert.equal(fix.corrections[0].appendOnly, true);
  const mixed = parseNaturalFeedback('tmd 算错了');
  assert.equal(mixed.emotionOnly, false); assert.equal(mixed.corrections[0].kind, 'wrong_result');
  assert.equal(parseNaturalFeedback('别这样').corrections[0].kind, 'dont_do_that');
  assert.equal(parseNaturalFeedback('帮我操作一下滚动条').emotionOnly, false, '正常需求不是气话');
});

test('④ 空降探针 + 两机 CRDT 合并 Merkle 根相等且冲突标 disputed', () => {
  const p = probeUnknownRepo(repo);
  assert.equal(p.hasPackageJson, fs.existsSync(path.join(repo, 'package.json')));
  assert.ok(p.topDirs.includes('core') && p.topDirs.includes('tests'));
  assert.ok(p.testFiles.some((t) => t === 'tests/batch3_dynamics_ui_sync.test.mjs'));
  assert.ok(Array.isArray(p.entryCandidates));
  const empty = probeUnknownRepo(tmp('empty'));
  assert.deepEqual([empty.hasPackageJson, empty.entryCandidates, empty.testFiles, empty.topDirs], [false, [], [], []]);
  const fake = tmp('fake');
  fs.mkdirSync(path.join(fake, 'test')); fs.writeFileSync(path.join(fake, 'test', 'a.test.js'), '');
  fs.writeFileSync(path.join(fake, 'index.js'), ''); fs.writeFileSync(path.join(fake, 'package.json'), JSON.stringify({ main: 'lib/x.js' }));
  const fp = probeUnknownRepo(fake);
  assert.deepEqual(fp.entryCandidates, ['index.js', 'lib/x.js']); assert.deepEqual(fp.testFiles, ['test/a.test.js']);

  const shared = { id: 's', content: 'same' };
  const A = [shared, { id: 'a_only', content: 'A' }, { id: 'c', content: 'versionA' }];
  const B = [shared, { id: 'b_only', content: 'B' }, { id: 'c', content: 'versionB' }];
  const ab = mergeCrdtItems(A, B); const ba = mergeCrdtItems(B, A);
  assert.equal(ab.merkleRoot, ba.merkleRoot, '两机合并 Merkle 根相等');
  assert.deepEqual(ab.items, ba.items);
  assert.deepEqual(ab.disputed, ['c']);
  const cs = ab.items.filter((i) => i.id === 'c');
  assert.equal(cs.length, 2, '冲突双分支都保留'); assert.ok(cs.every((i) => i.status === 'disputed'));
  assert.deepEqual(cs.map((i) => i.content).sort(), ['versionA', 'versionB']);
  assert.equal(ab.items.filter((i) => i.id === 's').length, 1, '相同条目去重');
  assert.equal(mergeCrdtItems(ab.items, A).merkleRoot, ab.merkleRoot, '幂等');
  assert.notEqual(computeMerkleRoot(A), computeMerkleRoot(B));
  assert.equal(computeMerkleRoot([...A].reverse()), computeMerkleRoot(A), '与顺序无关');
});

test('⑤ 真实仓库架构体检 + facade 端口挂载', () => {
  const r = checkArchitectureHealth(repo);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.reverseDeps, []); assert.deepEqual(r.orphans, []);
  const f = createWorldFacade(tmp('facade'));
  assert.equal(typeof f.dynamics.updateBedResistance, 'function');
  assert.equal(typeof f.userView, 'function'); assert.equal(typeof f.parseNaturalFeedback, 'function');
  assert.equal(typeof f.sync.mergeCrdtItems, 'function');
});
