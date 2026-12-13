import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPropertyCheck, runMutationCheck, runMetamorphicCheck, ddmin, unPropertyCheck, generateMutants } from '../core/verify_gate.mjs';
import { createWorldGraph, ingestToWorldGraph, liftToSchema, inferFromCue, saveWorldGraph, loadWorldGraph } from '../core/world_experience_graph.mjs';
import { createWorldModel, runBehaviorTree, compileReactivePPA, SUCCESS, FAILURE } from '../core/world_model_bt.mjs';
import { createWorldFacade, checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'b2-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};

test('propertyCheck: 同 seed 确定性；违反不变量返回 failedAt/input/output', () => {
  const good = runPropertyCheck((x) => Math.abs(x), (_i, o) => o >= 0);
  assert.equal(good.ok, true);
  const bad = (seed) => runPropertyCheck((x) => (x > 100 ? -x : x), (_i, o) => o >= 0, { seed });
  const a = bad(7); const b = bad(7);
  assert.equal(a.ok, false);
  assert.deepEqual(a, b);
  assert.ok(a.output < 0);
  assert.equal(typeof a.failedAt, 'number');
  assert.equal(unPropertyCheck, runPropertyCheck);
  const thrown = runPropertyCheck((x) => { if (x === 0) throw new Error('boom'); return x; }, () => true);
  assert.equal(thrown.ok, false);
  assert.match(thrown.error, /boom/);
});

const SRC = 'function f(x){ if (x === null) return -1; return x > 10 ? 1 : 0; }';
const run = (code) => new Function(`${code}; return f;`)();
test('mutationCheck: 强测试杀光变异体；假绿测试被抓 FAKE_GREEN', () => {
  assert.equal(generateMutants(SRC).length, 3);
  const strong = (code) => { const f = run(code); return f(null) === -1 && f(10) === 0 && f(11) === 1 && f(0) === 0; };
  const ok = runMutationCheck(SRC, strong);
  assert.equal(ok.ok, true);
  assert.equal(ok.verdict, 'ALL_KILLED');
  const fake = (code) => typeof run(code) === 'function'; // 只验“能跑”，不验行为
  const r = runMutationCheck(SRC, fake);
  assert.equal(r.ok, false);
  assert.equal(r.verdict, 'FAKE_GREEN');
  assert.deepEqual(r.survivedMutants.map((m) => m.kind).sort(), ['drop_first_if_guard', 'eq_to_neq', 'gt_to_gte']);
  assert.equal(runMutationCheck(SRC, () => false).verdict, 'BASELINE_RED');
  assert.equal(runMutationCheck('const a = 1;', () => true).verdict, 'NO_MUTANTS');
});

test('metamorphicCheck: sort 对排列不变；坏实现被抓', () => {
  const rev = (a) => [...a].reverse();
  const eq = (o1, o2) => JSON.stringify(o1) === JSON.stringify(o2);
  const inputs = [[3, 1, 2], [5, 5, 1], []];
  assert.equal(runMetamorphicCheck((a) => [...a].sort((x, y) => x - y), inputs, rev, eq).ok, true);
  const bad = runMetamorphicCheck((a) => a.slice(0, 2), inputs, rev, eq);
  assert.equal(bad.ok, false);
  assert.equal(bad.failedAt, 0);
});

test('ddmin: 32 项缩到 2 项；不触发故障返回 null', () => {
  const items = Array.from({ length: 32 }, (_, i) => i);
  let calls = 0;
  const min = ddmin(items, (s) => { calls++; return s.includes(7) && s.includes(23); });
  assert.deepEqual(min.sort((a, b) => a - b), [7, 23]);
  assert.ok(calls < 200);
  assert.equal(ddmin(items, () => false), null);
});

const RECS = [
  { id: 'r1', domain: 'build', scenario: 's1', preStates: ['cfg_stale=1'], action: 'rebuild /srv/a 3 times', postStates: ['cache_bad=1'], failureModes: ['symptom_slow'], confidence: 0.8 },
  { id: 'r2', domain: 'build', scenario: 's1', preStates: ['dep_missing=1'], action: 'rebuild /srv/b 5 times', postStates: ['cfg_stale=1'], confidence: 0.7 },
  { id: 'r3', domain: 'build', scenario: 's2', preStates: ['cfg_stale=1'], action: 'rebuild /srv/c 9 times', postStates: ['cache_bad=1'], confidence: 0.6 },
];
const sameShape = [
  { id: 'q1', domain: 'x', scenario: 'a', preStates: ['p=1'], action: 'rebuild /srv/z 7 times', postStates: ['q=1'] },
  { id: 'q2', domain: 'x', scenario: 'b', preStates: ['p=1'], action: 'rebuild /tmp/y 2 times', postStates: ['q=1'] },
];

test('liftToSchema: 具体值抽成变量槽，同结构落同一 Schema 并连 instance_of', () => {
  const g = ingestToWorldGraph(createWorldGraph(), sameShape);
  const a = liftToSchema(sameShape[0], g); const b = liftToSchema(sameShape[1], g);
  assert.equal(a.schemaId, b.schemaId);
  assert.match(a.pattern.action, /<S0>.*<S1>/);
  assert.equal(g.nodes.get(a.schemaId).layer, 'AbstractSchema');
  assert.equal(g.edges.filter((e) => e.relation === 'instance_of' && e.to === a.schemaId).length, 2);
});

test('inferFromCue: 症状逆推隐藏根因 + 同结构隐患预警', () => {
  const g = ingestToWorldGraph(createWorldGraph(), RECS);
  const r = inferFromCue(g, ['cache_bad=1']);
  const beliefs = r.hypotheses.map((h) => h.belief);
  assert.ok(beliefs.includes('cfg_stale=1'), '直接前置');
  assert.ok(beliefs.includes('dep_missing=1'), '沿 causes⁻¹ 多跳到隐藏根因');
  const root = r.hypotheses.find((h) => h.belief === 'dep_missing=1');
  assert.equal(root.root, true);
  // 症状来自 failureModes 也能反推
  assert.ok(inferFromCue(g, ['symptom_slow']).hypotheses.some((h) => h.belief === 'cfg_stale=1'));
  // r1/r3 同结构(<S> 抽象后 action 相同、pre/post 相同) → r1 被牵连时预警 r3 之外的兄弟
  const w = inferFromCue(g, ['symptom_slow']).warnings;
  assert.ok(w.some((x) => x.siblings.includes('r3')), JSON.stringify(w));
  assert.deepEqual(inferFromCue(g, ['不存在的症状']).hypotheses, []);
});

test('save/loadWorldGraph: world_graph.json 读写一致，缺文件给空图，坏 JSON 抛错', (t) => {
  const d = tmp(t); const f = path.join(d, 'sub', 'world_graph.json');
  const g = ingestToWorldGraph(createWorldGraph(), RECS);
  liftToSchema(RECS[0], g);
  const res = saveWorldGraph(f, g);
  assert.equal(res.ok, true);
  assert.equal(fs.existsSync(`${f}.tmp`), false);
  const g2 = loadWorldGraph(f);
  assert.equal(g2.nodes.size, g.nodes.size);
  assert.deepEqual(g2.edges, g.edges);
  assert.deepEqual(g2.nodes.get('r1'), g.nodes.get('r1'));
  assert.deepEqual(inferFromCue(g2, ['cache_bad=1']).hypotheses.map((h) => h.belief), inferFromCue(g, ['cache_bad=1']).hypotheses.map((h) => h.belief));
  assert.equal(loadWorldGraph(path.join(d, 'none.json')).nodes.size, 0);
  fs.writeFileSync(f, '{broken');
  assert.throws(() => loadWorldGraph(f));
});

test('compileReactivePPA: pre 失败时动态嫁接修复子树，跑通后状态到达目标', () => {
  const wm = createWorldModel({ door: 'closed', key: 'no' });
  wm.defineRule('open_door', { pre: { key: 'yes', door: 'closed' }, effect: { door: 'open' } });
  wm.defineRule('pick_key', { pre: { key: 'no' }, effect: { key: 'yes' } });
  const { tree, grafted } = compileReactivePPA({ goalKey: 'door', goalVal: 'open', worldModel: wm });
  assert.ok(grafted.some((x) => x.goal === 'key=yes' && x.repairs.includes('pick_key')));
  const ws = { door: 'closed', key: 'no' };
  const r = runBehaviorTree(tree, ws);
  assert.equal(r.status, SUCCESS);
  assert.equal(ws.door, 'open');
  assert.ok(r.trace.some((x) => x.node === 'pick_key' && x.status === SUCCESS));
  // 已满足目标：只跑一个 Condition，不执行 Action
  const done = runBehaviorTree(tree, { door: 'open' });
  assert.equal(done.status, SUCCESS);
  assert.ok(!done.trace.some((x) => x.type === 'Action'));
});

test('compileReactivePPA: 从图谱规则补修复；maxDepth 截断；环不死循环', () => {
  const g = ingestToWorldGraph(createWorldGraph(), [
    { id: 'g1', domain: 'd', scenario: 's', preStates: ['b=1'], action: 'do_a', postStates: ['a=1'] },
    { id: 'g2', domain: 'd', scenario: 's', preStates: ['c=1'], action: 'do_b', postStates: ['b=1'] },
    { id: 'g3', domain: 'd', scenario: 's', preStates: ['a=1'], action: 'do_c', postStates: ['c=1'] },
  ]);
  const shallow = compileReactivePPA({ goalKey: 'a', goalVal: '1', graph: g, maxDepth: 1 });
  assert.equal(shallow.maxDepthReached, true);
  const full = compileReactivePPA({ goalKey: 'a', goalVal: '1', graph: g, maxDepth: 6 }); // a→b→c→a 成环
  assert.ok(full.grafted.length >= 1);
  assert.equal(runBehaviorTree(full.tree, {}).status, FAILURE); // 环上无根基，不可达，但必须终止
  const g2 = ingestToWorldGraph(createWorldGraph(), [
    { id: 'h1', domain: 'd', scenario: 's', preStates: ['base=1'], action: 'mk', postStates: ['mid=1'] },
    { id: 'h2', domain: 'd', scenario: 's', preStates: ['mid=1'], action: 'fin', postStates: ['top=1'] },
  ]);
  const p = compileReactivePPA({ goalKey: 'top', goalVal: '1', graph: g2 });
  const ws = { base: '1' };
  assert.equal(runBehaviorTree(p.tree, ws).status, SUCCESS);
  assert.equal(ws.top, '1');
});

test('facade: verify_gate 薄端口可用 + 架构体检仍 ok', () => {
  const f = createWorldFacade(path.join(os.tmpdir(), `b2-facade-${process.pid}`));
  assert.equal(f.verify_gate.ddmin([1, 2, 3, 4], (s) => s.includes(3)).join(), '3');
  assert.equal(f.verify_gate.propertyCheck((x) => x, (i, o) => i === o).ok, true);
  const h = checkArchitectureHealth(REPO_ROOT);
  assert.equal(h.ok, true, JSON.stringify(h));
  assert.deepEqual(h.reverseDeps, []);
  assert.deepEqual(h.orphans, []);
  const lines = (p) => fs.readFileSync(p, 'utf8').split(/\r?\n/).length;
  assert.ok(lines(path.join(REPO_ROOT, 'core/world_facade.mjs')) <= 215);
  assert.ok(lines(path.join(REPO_ROOT, 'core/verify_gate.mjs')) <= 155);
  assert.ok(lines(path.join(REPO_ROOT, 'core/world_experience_graph.mjs')) <= 190);
  assert.ok(lines(path.join(REPO_ROOT, 'core/world_model_bt.mjs')) <= 330);
  for (const n of ['verify_gate', 'world_experience_graph', 'world_model_bt']) {
    assert.doesNotMatch(fs.readFileSync(path.join(REPO_ROOT, 'core', `${n}.mjs`), 'utf8'), /from\s+['"]\./, `${n} 不许相对 import`);
  }
});
