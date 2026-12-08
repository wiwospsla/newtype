// tests/euler_zoom_deadletter.test.mjs — 欧拉场账 / 成长铁证 / 5 级变焦 / 动力学 Mode / 死信隔离 / 零孤儿零反向耦合（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordEulerField, readEulerField, recordGrowthStep, verifyGrowthEvidence } from '../core/euler_growth.mjs';
import { buildZoomView, computeDynamicsMode, appendDeadLetter, readDeadLetters } from '../core/world_zoom.mjs';
import { createWorldFacade, checkArchitectureHealth } from '../core/world_facade.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `ezd-${n}-`));
const steps = (dir, bucket, rows) => rows.forEach(([conflictCount, birthStrategy, usedStrategy], i) =>
  assert.equal(recordGrowthStep(dir, { runId: `r${i}`, bucket, conflictCount, birthStrategy, usedStrategy, passed: true }).ok, true));

test('两个新模块各 <=140 行，且不 import 任何其他模块（拔掉其余照跑）', () => {
  for (const f of ['euler_growth.mjs', 'world_zoom.mjs']) {
    const src = fs.readFileSync(path.join(repo, 'core', f), 'utf8');
    assert.ok(src.split('\n').length <= 141, `${f} 行数 ${src.split('\n').length}`);
    const rel = [...src.matchAll(/from\s+['"](\.[^'"]*)['"]/g)].map((m) => m[1]);
    assert.deepEqual(rel, [], `${f} 不许 import 相对路径模块`);
  }
});

test('欧拉场账：写入 / 覆盖同槽位 / 非法 slotId 拒收 / 坏文件读成空账 / 只落一个文件', () => {
  const dir = tmp('euler');
  assert.deepEqual(readEulerField(dir), { slots: {} });
  const a = recordEulerField(dir, { slotId: 'core/ucb_ranker', errorGrad: 0.4, congestion: 2, fluxIn: 5, fluxOut: 3, bedHeight: 1.5 });
  assert.equal(a.ok, true);
  recordEulerField(dir, { slotId: 'core/ab_loop', errorGrad: 0.1 });
  recordEulerField(dir, { slotId: 'core/ucb_ranker', errorGrad: 0.9, fluxIn: 'abc' });
  const f = readEulerField(dir);
  assert.deepEqual(Object.keys(f.slots).sort(), ['core/ab_loop', 'core/ucb_ranker']);
  assert.equal(f.slots['core/ucb_ranker'].errorGrad, 0.9, '同槽位覆盖');
  assert.equal(f.slots['core/ucb_ranker'].fluxIn, 0, '非数字落 0');
  for (const k of ['slotId', 'errorGrad', 'congestion', 'fluxIn', 'fluxOut', 'bedHeight', 'updatedAt']) assert.ok(k in f.slots['core/ab_loop'], `缺字段 ${k}`);
  assert.equal(recordEulerField(dir, { slotId: '  ' }).ok, false);
  assert.deepEqual(fs.readdirSync(dir), ['euler_field.json']);
  fs.writeFileSync(path.join(dir, 'euler_field.json'), '{坏');
  assert.deepEqual(readEulerField(dir), { slots: {} });
});

test('成长铁证 正例：先冲突后诞生，旧策略降、新策略升，交叉 crossed=true', () => {
  const dir = tmp('grow-ok');
  steps(dir, 'fix', [[1, '', 'A'], [0, '', 'A'], [0, 'B', 'A'], [0, '', 'A'], [0, '', 'B'], [0, '', 'B'], [0, '', 'B'], [0, '', 'B']]);
  const v = verifyGrowthEvidence(dir, 'fix');
  assert.equal(v.legal, true); assert.equal(v.crossed, true); assert.equal(v.ok, true);
  assert.equal(v.oldStrategy, 'A'); assert.equal(v.newStrategy, 'B');
  assert.deepEqual(v.oldShare, [1, 1, 0, 0]); assert.deepEqual(v.newShare, [0, 0, 1, 1]);
});

test('成长铁证 反例：conflict 晚于 birth 必判非法；诞生了但旧策略没降不算交叉；新策略诞生前就被用判非法', () => {
  const late = tmp('grow-late');
  steps(late, 'fix', [[0, 'B', 'A'], [1, '', 'A'], [0, '', 'B'], [0, '', 'B']]);
  const l = verifyGrowthEvidence(late, 'fix');
  assert.equal(l.legal, false); assert.equal(l.crossed, false); assert.equal(l.reason, 'CONFLICT_NOT_BEFORE_BIRTH');

  const flat = tmp('grow-flat');
  steps(flat, 'fix', [[1, '', 'A'], [0, '', 'A'], [0, 'B', 'A'], [0, '', 'A'], [0, '', 'A'], [0, '', 'A'], [0, '', 'A'], [0, '', 'A']]);
  const f = verifyGrowthEvidence(flat, 'fix');
  assert.equal(f.legal, true); assert.equal(f.crossed, false); assert.equal(f.ok, false);

  const pre = tmp('grow-pre');
  steps(pre, 'fix', [[1, '', 'B'], [0, '', 'B'], [0, '', 'A'], [0, '', 'A'], [0, 'B', 'A']]);
  assert.equal(verifyGrowthEvidence(pre, 'fix').legal, false);

  assert.equal(verifyGrowthEvidence(tmp('grow-none'), 'fix').reason, 'NO_BIRTH');
  assert.equal(recordGrowthStep(pre, { runId: '', bucket: 'x' }).ok, false);
  assert.equal(recordGrowthStep(pre, { runId: 'r', bucket: 'x', conflictCount: -1 }).ok, false);
});

test('5 级变焦：1 目的 / 2 红线 / 3 环节 / 4 模块健康 / 5 文件行号；非法层级与越界 focus 被拒', () => {
  const dir = tmp('zoom');
  const health = checkArchitectureHealth(repo);
  const names = [];
  for (let level = 1; level <= 5; level++) {
    const v = buildZoomView({ rootDir: repo, dataDir: dir, level, focus: level === 5 ? 'core/world_zoom.mjs' : '', health });
    assert.equal(v.ok, true, `level ${level}`); assert.equal(v.level, level);
    assert.ok(v.nodes.length > 0, `level ${level} 必须有节点`);
    names.push(v.name);
  }
  assert.deepEqual(names, ['目的', '守恒红线', '功能环节', '模块与接口健康', '文件行号与报错']);
  const l4 = buildZoomView({ rootDir: repo, dataDir: dir, level: 4, focus: 'euler_growth', health });
  assert.deepEqual(l4.nodes.map((n) => n.path), ['core/euler_growth.mjs']);
  assert.ok(l4.nodes[0].detail.includes('行'));
  const l5 = buildZoomView({ rootDir: repo, dataDir: dir, level: 5, focus: 'core/world_zoom.mjs' });
  assert.ok(l5.nodes.some((n) => n.label.includes('buildZoomView') && n.line > 0));
  assert.equal(buildZoomView({ rootDir: repo, dataDir: dir, level: 6 }).reason, 'BAD_LEVEL');
  assert.equal(buildZoomView({ rootDir: repo, dataDir: dir, level: 5 }).reason, 'FOCUS_REQUIRED_INSIDE_ROOT');
  assert.equal(buildZoomView({ rootDir: repo, dataDir: dir, level: 5, focus: '../../etc/passwd' }).ok, false);
  assert.equal(buildZoomView({ rootDir: repo, dataDir: dir, level: 5, focus: 'core/不存在.mjs' }).reason, 'FILE_NOT_FOUND');
  // 人造违规时第 2 级必须标红
  const red = buildZoomView({ rootDir: repo, dataDir: dir, level: 2, health: { reverseDeps: [{ file: 'core/x.mjs' }], orphans: ['core/y.mjs'] } });
  assert.deepEqual(red.nodes.filter((n) => n.status === 'violated').map((n) => n.id), ['no_reverse_dep', 'no_orphan']);
});

test('动力学 Mode：雷诺数公式 + 四种推荐切换', () => {
  const stop = computeDynamicsMode({ budgetI: 0.1, confirmC: 1, residualR: 0, redlineHit: true });
  assert.equal(stop.mode, 'stop_readonly');
  const turb = computeDynamicsMode({ budgetI: 3, inertia: 1, viscosity: 1 });
  assert.equal(turb.reynolds, 3); assert.equal(turb.mode, 'turbulent_explore');
  assert.equal(computeDynamicsMode({ budgetI: 0.2, viscosity: 0 }).reynolds, 2, '粘性下限 0.1');
  assert.equal(computeDynamicsMode({ budgetI: 1, confirmC: 0.3, residualR: 0.1 }).mode, 'probe_diagnose');
  assert.equal(computeDynamicsMode({ budgetI: 1, confirmC: 0.9, residualR: 0.5 }).mode, 'probe_diagnose');
  const lam = computeDynamicsMode({ budgetI: 1, confirmC: 0.9, residualR: 0.1 });
  assert.equal(lam.mode, 'laminar_execute');
  assert.equal(computeDynamicsMode({ budgetI: 1, inertia: 2, viscosity: 1, reCrit: 3, confirmC: 0.9 }).mode, 'laminar_execute', 're=2 < reCrit=3');
  assert.equal(stop.mode === computeDynamicsMode({ budgetI: 3, redlineHit: true }).mode, true, '红线优先于湍流');
});

test('死信通道：落独立文件、坏数据不抛、超长截断、不碰内核账本', () => {
  const dir = tmp('dead');
  const ledger = path.join(dir, 'decisions.jsonl');
  fs.writeFileSync(ledger, '{"a":1}\n');
  const before = fs.readFileSync(ledger, 'utf8');
  assert.equal(appendDeadLetter(dir, { source: 'proxy', raw: '{坏json', reason: 'JSON_PARSE' }).ok, true);
  assert.equal(appendDeadLetter(dir, { source: 'x', raw: { a: 1 }, reason: 'OBJ' }).ok, true);
  const circ = {}; circ.self = circ;
  assert.equal(appendDeadLetter(dir, { source: 'x', raw: circ, reason: 'CIRC' }).ok, true, '循环引用也要收下');
  assert.equal(appendDeadLetter(dir, { source: 'big', raw: 'z'.repeat(9000), reason: 'BIG' }).row.truncated, true);
  const rows = readDeadLetters(dir);
  assert.equal(rows.length, 4); assert.equal(rows[0].raw, '{坏json'); assert.equal(rows[3].raw.length, 4000);
  assert.equal(fs.readFileSync(ledger, 'utf8'), before, '内核账本一字未动');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['dead_letters.jsonl', 'decisions.jsonl']);
  fs.appendFileSync(path.join(dir, 'dead_letters.jsonl'), '坏行\n');
  assert.equal(readDeadLetters(dir).length, 4, '坏行跳过');
  assert.deepEqual(readDeadLetters(tmp('dead-empty')), []);
});

test('facade 薄端口：世界模型/行为树/场账/成长/死信/变焦都能从 facade 走通', () => {
  const dir = tmp('facade');
  const f = createWorldFacade(dir);
  const wm = f.createWorldModel({ door: 'closed' }).defineRule('open', { pre: { door: 'closed' }, effect: { door: 'open' } });
  assert.equal(wm.predict('open').ok, true);
  const bt = f.runBehaviorTree({ type: 'Sequence', name: 's', children: [{ type: 'Action', name: 'a', handler: () => true }] });
  assert.equal(bt.status, 'SUCCESS');
  assert.equal(typeof f.createEngine, 'function');
  assert.equal(f.recordEulerField({ slotId: 's1', errorGrad: 1 }).ok, true);
  assert.equal(f.readEulerField().slots.s1.errorGrad, 1);
  assert.equal(f.recordGrowthStep({ runId: 'r', bucket: 'b', conflictCount: 1 }).ok, true);
  assert.equal(f.verifyGrowthEvidence('b').reason, 'NO_BIRTH');
  f.appendDeadLetter({ source: 'facade', raw: 'x', reason: 'T' });
  assert.equal(f.readDeadLetters().length, 1);
  assert.equal(f.computeDynamicsMode({ budgetI: 3 }).mode, 'turbulent_explore');
  const z = f.zoom({ rootDir: repo, level: 4 });
  assert.equal(z.ok, true);
  assert.ok(z.nodes.every((n) => n.status === 'ok'), `第 4 级不得有红灯：${JSON.stringify(z.nodes.filter((n) => n.status !== 'ok'))}`);
});

test('真实仓库体检 D:/newtype：0 反向耦合、0 孤儿', () => {
  const r = checkArchitectureHealth(repo);
  assert.deepEqual(r, { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
