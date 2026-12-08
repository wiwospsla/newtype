// tests/three_flows_usd.test.mjs — OpenUSD 无损分层 + ECAN 注意力冒泡 + SOAR chunking + 三流闭环（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createSceneWorld, growSceneNode, applyOverlayLayer, removeOverlayLayer, resolveSceneNode, attachViewpoint, saveSceneWorld, loadSceneWorld,
  expandSceneNode, compressSceneNode,
} from '../core/scene_world_kernel.mjs';
import { FLOWS_CONTRACT, createAttentionBank, stimulateAndSpread, decayAndEvict, chunkSlowTraceToFast, runThreeFlowsCycle } from '../core/three_flows.mjs';
import { createWorldFacade, checkArchitectureHealth } from '../core/world_facade.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `flows-${n}-`));
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const must = (r) => { assert.equal(r.ok, true, JSON.stringify(r)); return r; };
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));

function world() {
  const w = createSceneWorld();
  must(growSceneNode(w, { id: 'sys', scale: 2, label: '系统', rawRefs: ['sys.md', { file: 'a.mjs', line: 7 }] }));
  must(growSceneNode(w, { id: 'a', parentId: 'sys', scale: 1, label: 'A', rawRefs: ['a.md#1'] }));
  must(attachViewpoint(w, 'a', 'engineer', { note: '原视点' }));
  return w;
}
const trace5 = () => [
  { action: 'read_log', pre: ['db_down'], verbatimRef: 'log#1' }, { action: 'hard_restart', dead: true },
  { action: 'patch' }, { action: 'rm_rf', passed: false }, { action: 'verify', post: ['db_ok'] },
];

test('① three_flows.mjs <= 165 行且零相对 import / 零 npm 依赖；scene_world_kernel <= 195；facade <= 215', () => {
  const t = src('core/three_flows.mjs');
  assert.ok(t.split('\n').length <= 165, `three_flows ${t.split('\n').length} 行`);
  assert.ok(!/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]\.{1,2}\//.test(t), '核心模块不许有相对 import');
  assert.ok(!/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"][^'"]+['"]/.test(t), 'three_flows 一个 import 都不该有');
  assert.ok(src('core/scene_world_kernel.mjs').split('\n').length <= 195);
  assert.ok(src('core/world_facade.mjs').split('\n').length <= 215);
});

test('② OpenUSD 无损分层：layerA 改写摘要/视点，rawRefs 与底层零改动；摘除后 100% 还原', () => {
  const w = world();
  const before = JSON.stringify(w);
  const rawBefore = JSON.stringify(expandSceneNode(w, 'sys').allRawRefs);
  must(applyOverlayLayer(w, 'layerA', { a: { summary: '层A摘要', viewpoints: { engineer: { note: '层A视点' }, risk: { lvl: 3 } } }, sys: { label: '系统(层A)' } }));
  assert.equal(JSON.stringify(w.nodes), JSON.parse(before) && JSON.stringify(JSON.parse(before).nodes), '叠层不碰底层 nodes 一个字节');
  assert.equal(JSON.stringify(expandSceneNode(w, 'sys').allRawRefs), rawBefore, 'rawRefs 零改动');
  const r = must(resolveSceneNode(w, 'a'));
  assert.deepEqual([r.node.summary, r.node.viewpoints.engineer.note, r.node.viewpoints.risk.lvl, r.layers], ['层A摘要', '层A视点', 3, ['layerA']]);
  assert.equal(must(resolveSceneNode(w, 'sys')).node.label, '系统(层A)');
  assert.equal(w.nodes.a.viewpoints.engineer.note, '原视点', '底层视点仍是原样');
  r.node.rawRefs.push('篡改'); assert.equal(w.nodes.a.rawRefs.length, 1, 'resolve 返回的是副本');

  // 层序：order 大的后叠，覆盖前者；同 id 重叠拒收；不许改 rawRefs/拓扑；节点不存在拒收
  must(applyOverlayLayer(w, 'layerB', { a: { summary: '层B摘要' } }, { order: -1 }));
  assert.deepEqual([must(resolveSceneNode(w, 'a')).node.summary, must(resolveSceneNode(w, 'a')).layers], ['层A摘要', ['layerB', 'layerA']], 'layerB order=-1 先叠，layerA 后叠胜出');
  assert.equal(applyOverlayLayer(w, 'layerA', {}).error, 'LAYER_EXISTS');
  assert.equal(applyOverlayLayer(w, 'bad1', { a: { rawRefs: ['x'] } }).error, 'LAYER_FORBIDDEN_FIELD');
  assert.equal(applyOverlayLayer(w, 'bad2', { a: { parentId: null } }).error, 'LAYER_FORBIDDEN_FIELD');
  assert.equal(applyOverlayLayer(w, 'bad3', { ghost: { summary: 'x' } }).error, 'NODE_NOT_FOUND');
  assert.equal(applyOverlayLayer(w, '__proto__', {}).error, 'BAD_ARGS');
  assert.equal(removeOverlayLayer(w, 'nope').error, 'LAYER_NOT_FOUND');
  assert.deepEqual(w.layers && Object.keys(w.layers), ['layerA', 'layerB'], '被拒收的都没留痕');

  // 带层也能原子落盘/读回；坏 layers 形状拒绝
  const file = path.join(tmp('usd'), 'w.json');
  saveSceneWorld(file, w);
  assert.deepEqual(loadSceneWorld(file).layers, w.layers);
  assert.throws(() => saveSceneWorld(file, { ...w, layers: { x: { overrides: {} } } }), /BAD_SHAPE/);

  must(removeOverlayLayer(w, 'layerA')); must(removeOverlayLayer(w, 'layerB'));
  assert.equal(JSON.stringify(w), before, '摘光后与叠层前逐字节一致（layers 字段也不残留）');
  assert.equal(must(resolveSceneNode(w, 'a')).node.summary, '');
  assert.equal(resolveSceneNode(w, 'ghost').error, 'NODE_NOT_FOUND');
  assert.equal(must(compressSceneNode(w, 'sys', 's')).nodes, 2, '摘层后底层照常可压缩');
});

test('③ ECAN：2 跳关联避坑经验自动冒泡进焦点窗（<= focusLimit），3 跳不扩散；decayAndEvict 扣租金淘汰冷条目', () => {
  const edges = [['t', 'p1'], ['p1', 'p2'], ['p2', 'p3'], ['t', 'p4'], { from: 't', to: 'n1', w: 0.1 }, ['t', 't'], ['__proto__', 'x']];
  const bank = createAttentionBank({ focusLimit: 4 });
  const r = must(stimulateAndSpread(bank, ['t'], edges, 10));
  assert.deepEqual(r.attentionalFocus, [{ id: 't', sti: 10 }, { id: 'p1', sti: 5 }, { id: 'p4', sti: 5 }, { id: 'p2', sti: 2.5 }]);
  assert.deepEqual(r.bubbled, ['p1', 'p4', 'p2'], '避坑经验自己冒出来，种子不算冒泡');
  assert.ok(r.attentionalFocus.length <= bank.focusLimit);
  assert.equal(bank.items.has('p3'), false, '第 3 跳不扩散');
  assert.equal(bank.items.get('n1'), 0.5); assert.equal(r.overflow, 1);
  assert.equal(bank.items.has('__proto__'), false);

  const d = must(decayAndEvict(bank, 1));
  assert.deepEqual(d.evicted, [{ id: 'n1', sti: -0.5, reason: 'bankrupt' }], '冷条目付不起租金：破产归档');
  assert.equal(bank.archive.length, 1);
  assert.deepEqual(d.attentionalFocus.map((f) => f.sti), [9, 4, 4, 1.5]);

  const small = createAttentionBank({ focusLimit: 2 });
  stimulateAndSpread(small, ['t'], edges, 10);
  const e = decayAndEvict(small, 0.1);
  assert.deepEqual(e.evicted.map((x) => [x.id, x.reason]).sort(), [['n1', 'out_of_focus'], ['p2', 'out_of_focus'], ['p4', 'out_of_focus']].sort());
  assert.deepEqual([...small.items.keys()].sort(), ['p1', 't'], '容量严格 <= focusLimit');
  for (let i = 0; i < 300; i += 1) { stimulateAndSpread(small, [`s${i}`], [], 1); decayAndEvict(small, 5); }
  assert.ok(small.archive.length <= 200, `archive 必须有界：${small.archive.length}`);

  const wb = createAttentionBank({ focusLimit: 9 });
  stimulateAndSpread(wb, ['t'], [{ from: 't', to: 'w0', w: 0 }, { from: 't', to: 'wneg', w: -3 }, { from: 't', to: 'wnan', w: 'x' }, ['t', 'w2', 2]], 10);
  assert.deepEqual([wb.items.get('w0'), wb.items.get('wneg'), wb.items.get('wnan'), wb.items.get('w2')], [5, 5, 5, 10], '权重非正/非数回落默认 1；正权重按比例放大');
  assert.deepEqual(FLOWS_CONTRACT.chunk, { minSteps: 3, requires: ['passed===true', 'verbatimRef', 'pre/action/post'] });
  assert.deepEqual(FLOWS_CONTRACT.ecan, { hops: 2, decay: 0.5, defaultFocusLimit: 5, api: ['createAttentionBank', 'stimulateAndSpread', 'decayAndEvict'] });
  assert.equal(stimulateAndSpread(createAttentionBank(), [], edges).error, 'NO_SEEDS');
  assert.equal(stimulateAndSpread(createAttentionBank(), ['t'], edges, 0).error, 'BAD_ENERGY');
  assert.equal(decayAndEvict(bank, -1).error, 'BAD_RENT');
  assert.equal(createAttentionBank({ focusLimit: 0 }).focusLimit, 5);
});

test('④ SOAR chunking：5 步含 2 步死路 -> 剪成 3 步快通道并留 verbatimRef；失败/太短/没原文/没剪净一律拒收', () => {
  const r = must(chunkSlowTraceToFast(trace5(), { minSteps: 3, passed: true }));
  assert.deepEqual([r.from, r.to, r.prunedDead], [5, 3, 2]);
  assert.deepEqual(r.chunk, { id: 'chunk:read_log>patch>verify', pre: ['db_down'], action: ['read_log', 'patch', 'verify'], post: ['db_ok'], verbatimRef: 'log#1', verbatimRefs: ['log#1'] });
  assert.equal(chunkSlowTraceToFast(trace5(), { passed: false }).error, 'NOT_PASSED');
  assert.equal(chunkSlowTraceToFast(trace5(), { passed: 'yes' }).error, 'NOT_PASSED', '只认严格 true');
  assert.equal(chunkSlowTraceToFast(trace5().slice(0, 2)).error, 'TOO_SHORT');
  assert.equal(chunkSlowTraceToFast(undefined).error, 'TOO_SHORT');
  assert.equal(chunkSlowTraceToFast(trace5().slice(0, 2), { minSteps: 2 }).error, 'TAIL_DEAD');
  assert.equal(chunkSlowTraceToFast([...trace5(), { action: 'oops', dead: true }]).error, 'TAIL_DEAD', '以死路收尾不算成功');
  assert.equal(chunkSlowTraceToFast(trace5().map(({ verbatimRef, ...s }) => s)).error, 'NO_VERBATIM_REF');
  assert.equal(chunkSlowTraceToFast(trace5().map(({ verbatimRef, ...s }) => s), { verbatimRef: 'ext#9' }).chunk.verbatimRef, 'ext#9');
  assert.equal(chunkSlowTraceToFast([...trace5().slice(0, 4), { action: '', post: ['x'] }]).error, 'DIRTY_TRACE');
});

test('⑤ runThreeFlowsCycle：①冒泡 -> ②临时层思维（层必摘）-> ③成功压快通道 / 失败记死路并降 STI；无 ports 也能独立跑', async () => {
  const w = world(); const before = JSON.stringify(w);
  const edges = [['task:db', 'pit:hard_restart'], ['pit:hard_restart', 'pit:lock_leak'], ['task:db', 'pit:rm_rf']];
  const saved = []; const dead = []; let seenInThought = null;
  const ports = {
    scene: { world: w, applyOverlayLayer, removeOverlayLayer, resolveSceneNode },
    saveSkill: (s) => saved.push(s), recordDeadEnd: (d) => dead.push(d),
    runThought: ({ focus, bubbled, layer }) => {
      must(layer.apply({ a: { summary: '推演中临时摘要' } }));
      seenInThought = { focusIds: focus.map((f) => f.id), bubbled, summary: layer.resolve('a').node.summary, layers: Object.keys(w.layers) };
      return { passed: true, trace: trace5() };
    },
  };
  const ok = await runThreeFlowsCycle({ task: 'fix_db', seedIds: ['task:db'], edges, bank: createAttentionBank({ focusLimit: 3 }), ports });
  assert.equal(ok.ok, true);
  assert.deepEqual(seenInThought.bubbled, ['pit:hard_restart', 'pit:rm_rf', 'pit:lock_leak'].slice(0, 2).concat(seenInThought.bubbled.slice(2)), '思维流拿到时避坑经验已在焦点窗');
  assert.equal(seenInThought.summary, '推演中临时摘要'); assert.equal(seenInThought.layers.length, 1);
  assert.equal(ok.focus.length, 3);
  assert.equal(JSON.stringify(w), before, '推演用的临时层跑完必摘，世界逐字节不变');
  assert.equal(ok.layerRemoved, true);
  assert.deepEqual(ok.chunkedSkill.action, ['read_log', 'patch', 'verify']);
  assert.deepEqual(saved, [ok.chunkedSkill]); assert.deepEqual(dead, []);
  assert.ok(ok.attentionStats.focusIds.length <= 3);

  // 失败：思维流抛错 -> 层仍摘除、记负空间、焦点条目降 STI（5 -> 0 的直接出局）
  const bank = createAttentionBank({ focusLimit: 3 });
  const bad = await runThreeFlowsCycle({ task: 'fix_db', seedIds: ['task:db'], edges, bank, ports: { ...ports, runThought: ({ layer }) => { layer.apply({ a: { summary: 'x' } }); throw new Error('boom'); } } });
  assert.equal(bad.ok, false); assert.equal(bad.chunkedSkill, null); assert.equal(bad.thoughtResult.error, 'boom');
  assert.equal(JSON.stringify(w), before, '抛错也必须摘层');
  assert.equal(dead.length, 1); assert.equal(dead[0].reason, 'boom'); assert.deepEqual(dead[0].focusIds.length, 3);
  assert.equal(bank.items.get('task:db'), 5, '失败降 STI：10 -> 5');
  assert.equal(bank.items.has('pit:hard_restart'), false, '5 -> 0 出局');
  // 失败但没抛错、成功但轨迹太短：不产出技能
  const short = await runThreeFlowsCycle({ seedIds: ['s'], edges: [], ports: { runThought: () => ({ passed: true, trace: [{ action: 'a', verbatimRef: 'r' }] }) } });
  assert.deepEqual([short.ok, short.chunkedSkill, short.learn.error], [true, null, 'TOO_SHORT']);
  assert.equal((await runThreeFlowsCycle({ seedIds: [], ports: {} })).error, 'NO_SEEDS');
  // 零 ports：兜底思维流也能完整跑通
  const bare = await runThreeFlowsCycle({ seedIds: ['t'], edges: [['t', 'p1'], ['p1', 'p2']] });
  assert.equal(bare.ok, true); assert.equal(bare.chunkedSkill.action.length, 3); assert.equal(bare.layerRemoved, false);
});

test('⑥ facade.threeFlows 真接线（死路进死信通道）+ GET /api/world/flows 可调且不写盘 + 真通电体检全空', async (t) => {
  const dir = tmp('api'); const f = createWorldFacade(dir);
  const r = await f.threeFlows.runThreeFlowsCycle({ seedIds: ['t'], edges: [['t', 'p1']], ports: { runThought: () => { throw new Error('dead_here'); } } });
  assert.equal(r.ok, false);
  const letters = f.readDeadLetters();
  assert.deepEqual([letters.length, letters[0].source, letters[0].reason], [1, 'three_flows', 'dead_here']);
  assert.equal(f.sceneWorld.applyOverlayLayer, applyOverlayLayer);

  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const filesBefore = fs.readdirSync(dir).sort();
  const g = await getJson(port, '/api/world/flows');
  assert.equal(g.status, 200); assert.equal(g.json.ok, true);
  assert.deepEqual(g.json.contract.flows, ['experience:ECAN', 'thought:OpenUSD-temp-layer', 'learning:SOAR-chunk']);
  assert.equal(g.json.demo.ok, true); assert.equal(g.json.demo.prunedDead, 2); assert.equal(g.json.demo.chunkedSkill.action.length, 3);
  assert.ok(g.json.demo.focus.length <= 3 && g.json.demo.focus.some((x) => x.id.startsWith('pit:')), '演示里避坑经验已冒进焦点窗');
  assert.deepEqual(fs.readdirSync(dir).sort(), filesBefore, '只读端点不写盘');

  const ok = { ok: true, reverseDeps: [], orphans: [], fakeWired: [] };
  assert.deepEqual(checkArchitectureHealth('D:/newtype'), ok);
  assert.deepEqual(checkArchitectureHealth(root), ok);
});
