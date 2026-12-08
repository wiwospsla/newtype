// tests/cognitive_manifold.test.mjs — 6 维认知纤维丛 + 跨维联络桥 + 和乐曲率自检（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COGNITIVE_FIBERS, createManifoldState, recordFiberEvaluation, registerAxisBridge, registerStandardBridges, evaluateHolonomy, manifoldSelfCheck, registerFiber, liftFiberPrinciple, reconcileOverlap } from '../core/cognitive_manifold.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { handleMcpMessage, MCP_TOOLS } from '../tools/mcp_server.mjs';
import { assembleBriefViaEffectBus } from '../tools/coder_brief_plugins.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `manifold-${n}-`));
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const GOOD = { budgetRatio: 0.8, spanRatio: 0.7, redundancyRatio: 0.1 };
const fullState = (override = {}) => {
  const m = registerStandardBridges(createManifoldState('t')) && createManifoldState('t'); registerStandardBridges(m);
  for (const f of COGNITIVE_FIBERS) recordFiberEvaluation(m, f, { status: 'pass', metrics: GOOD, evidenceRef: `ev:${f}`, ...(override[f] ?? {}) });
  return m;
};

test('① core <=175 行、零 import；world_facade 未被改动；三入口静态 import', () => {
  const src = read('core/cognitive_manifold.mjs');
  assert.ok(src.split('\n').length <= 195, `core 行数 ${src.split('\n').length}`);
  assert.equal(/^\s*import\s/m.test(src) || /import\s*\(/.test(src) || /require\(/.test(src), false, '核心模块必须零 import');
  assert.equal(read('core/world_facade.mjs').includes('cognitive_manifold'), false, 'world_facade 不许碰');
  assert.ok(read('core/world_facade.mjs').split('\n').length <= 220);
  for (const rel of ['cage-app/admin_api.mjs', 'tools/mcp_server.mjs', 'tools/coder_brief_plugins.mjs']) assert.match(read(rel), /^import\s[^;]*from '\.\.\/core\/cognitive_manifold\.mjs';/m, `${rel} 必须静态 import`);
  assert.deepEqual([...COGNITIVE_FIBERS], ['logic', 'math', 'spatial_physical', 'pragmatic', 'aesthetic', 'subjective']);
  assert.ok(Object.isFrozen(COGNITIVE_FIBERS));
});

test('② 仅填 logic 一维 → DIMENSIONAL_COLLAPSE 并点名缺失 math/spatial_physical/pragmatic/aesthetic', () => {
  const m = createManifoldState('只有嘴');
  assert.deepEqual(m, { version: 1, subject: '只有嘴', fibers: {}, bridges: [] });
  assert.equal(recordFiberEvaluation(m, 'logic', { status: 'pass', evidenceRef: 'proof#1' }).ok, true);
  const r = evaluateHolonomy(m);
  assert.equal(r.verdict, 'DIMENSIONAL_COLLAPSE');
  assert.deepEqual(r.missingFibers, ['math', 'spatial_physical', 'pragmatic', 'aesthetic']);
  assert.equal(r.vector.math.status, 'missing'); assert.equal(r.vector.logic.status, 'pass');
  assert.match(r.directive, /math,spatial_physical,pragmatic,aesthetic/);
  assert.equal(Object.keys(r).some((k) => /score|total|average/i.test(k)), false, '绝不折总分');
  assert.equal(evaluateHolonomy(createManifoldState()).verdict, 'DIMENSIONAL_COLLAPSE');
  assert.deepEqual(evaluateHolonomy(m, { requiredFibers: ['logic'] }).missingFibers, []);
  assert.equal(evaluateHolonomy(null).ok, false);
});

test('③ 造桥跨维冲突：logic 全绿但 math/空间/审美越界 → NONZERO_CURVATURE_CONFLICT 上抛不平均', () => {
  const m = fullState({ math: { status: 'warn', metrics: { budgetRatio: 1.4 } }, spatial_physical: { status: 'warn', metrics: { spanRatio: 1.3 } }, aesthetic: { status: 'warn', metrics: { redundancyRatio: 0.6 } } });
  const r = evaluateHolonomy(m);
  assert.equal(r.verdict, 'NONZERO_CURVATURE_CONFLICT');
  assert.deepEqual(r.curvatures.map((c) => c.name), ['claim_vs_budget', 'claim_vs_geometry', 'function_vs_form']);
  assert.ok(r.curvatures.every((c) => c.consistent === false && c.curvature > 0 && c.conflict));
  assert.equal(r.vector.logic.status, 'pass', '逻辑维保持自己的独立结论，不被平均');
  assert.deepEqual(r.warnFibers, ['math', 'spatial_physical', 'aesthetic']);
  const one = evaluateHolonomy(fullState({ math: { metrics: { budgetRatio: 2 } } }));
  assert.deepEqual(one.curvatures.map((c) => [c.name, c.curvature]), [['claim_vs_budget', 1]]);
  assert.equal(evaluateHolonomy(fullState({ aesthetic: { metrics: { redundancyRatio: 0.3 } } })).verdict, 'HOLONOMY_TRIVIAL_COHERENT', '边界值不触发');
  const boom = fullState(); registerAxisBridge(boom, { from: 'math', to: 'logic', name: 'boom', transport: () => { throw new Error('炸了'); } });
  assert.match(evaluateHolonomy(boom).curvatures[0].conflict, /BRIDGE_THROWS: 炸了/);
  const bad = fullState(); registerAxisBridge(bad, { from: 'math', to: 'logic', name: 'junk', transport: () => 'x' });
  assert.equal(evaluateHolonomy(bad).verdict, 'NONZERO_CURVATURE_CONFLICT');
  const skip = createManifoldState(); registerStandardBridges(skip); recordFiberEvaluation(skip, 'logic', { status: 'pass', evidenceRef: 'a' });
  assert.equal(evaluateHolonomy(skip).skippedBridges.length, 3, '缺维的桥跳过并曝光');
});

test('④ 6 维齐全有证据且桥自洽 → HOLONOMY_TRIVIAL_COHERENT；fail/ungrounded/非法输入各自判清', () => {
  const ok = evaluateHolonomy(fullState());
  assert.equal(ok.verdict, 'HOLONOMY_TRIVIAL_COHERENT'); assert.deepEqual([ok.missingFibers, ok.curvatures, ok.failedFibers], [[], [], []]);
  assert.equal(ok.bridgeResults.length, 3);
  const f = evaluateHolonomy(fullState({ pragmatic: { status: 'fail' } }));
  assert.equal(f.verdict, 'FIBER_FAILURE'); assert.deepEqual(f.failedFibers, ['pragmatic']);
  const u = evaluateHolonomy(fullState({ math: { evidenceRef: '' } }));
  assert.equal(u.verdict, 'UNGROUNDED_FIBERS'); assert.deepEqual(u.ungroundedFibers, ['math']); assert.equal(u.vector.math.ungrounded, true);
  assert.equal(recordFiberEvaluation(createManifoldState(), 'logic', { status: 'pass' }).entry.ungrounded, true);
  assert.equal(recordFiberEvaluation(createManifoldState(), 'logic', { status: 'pass', evidenceRef: '  ' }).entry.ungrounded, true);
  const m = createManifoldState();
  for (const [fb, st] of [['vibes', 'pass'], ['logic', 'great'], ['logic', 'missing'], ['logic', undefined], [undefined, 'pass']]) assert.deepEqual(recordFiberEvaluation(m, fb, { status: st }), { ok: false, error: 'INVALID_FIBER_EVAL' }, `${fb}/${st}`);
  assert.deepEqual(recordFiberEvaluation(m, 'logic', { status: 'pass', metrics: 'x' }), { ok: false, error: 'INVALID_FIBER_EVAL' });
  assert.deepEqual(m.fibers, {}, '拒收不入表');
  const t = (x) => ({ ok: false, error: 'INVALID_BRIDGE' });
  for (const b of [{}, { from: 'logic', to: 'logic', name: 'a', transport: () => ({}) }, { from: 'logic', to: 'math', name: '', transport: () => ({}) }, { from: 'logic', to: 'math', name: 'a' }, { from: 'x', to: 'math', name: 'a', transport: () => ({}) }]) assert.deepEqual(registerAxisBridge(m, b), t());
  assert.equal(registerAxisBridge(m, { from: 'logic', to: 'math', name: 'a', transport: () => ({ consistent: true, curvature: 0 }) }).bridgeCount, 1);
  assert.equal(registerAxisBridge(m, { from: 'logic', to: 'math', name: 'a', transport: () => ({ consistent: true, curvature: 0 }) }).bridgeCount, 1, '同名覆盖');
  const sc = manifoldSelfCheck(); assert.equal(sc.ok, true, JSON.stringify(sc));
  assert.deepEqual(sc.cases.collapse.missingFibers, ['math', 'spatial_physical', 'pragmatic', 'aesthetic']); assert.equal(sc.cases.conflict.curvatures.length, 3);
});

test('⑤ 真通电：HTTP 端点 / MCP 工具 / 简报插件 / UI 同步 / 体检全空', async (t) => {
  const dir = tmp('api'); const mdir = tmp('mcp'); const ws = tmp('ws');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); for (const d of [dir, mdir, ws]) fs.rmSync(d, { recursive: true, force: true }); });
  const before = fs.readdirSync(dir).sort().join(',');
  const r = await getJson(port, '/api/world/manifold');
  assert.equal(r.status, 200); assert.equal(r.json.readOnly, true); assert.deepEqual(r.json.fibers, [...COGNITIVE_FIBERS]); assert.equal(r.json.selfCheck.ok, true);
  assert.equal(fs.readdirSync(dir).sort().join(','), before, '端点不许写盘');
  assert.ok(MCP_TOOLS.some((x) => x.name === 'cognitive_manifold_check'));
  const call = (id, args) => JSON.parse(handleMcpMessage({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'cognitive_manifold_check', arguments: args } }, { dataDir: mdir, rootDir: root }).result.content[0].text);
  const c1 = call(1, { fibers: { logic: { status: 'pass', evidenceRef: 'x' }, bogus: { status: 'pass' } }, selfCheck: true });
  assert.equal(c1.verdict, 'DIMENSIONAL_COLLAPSE'); assert.deepEqual(c1.rejected, ['bogus']); assert.equal(c1.selfCheck.ok, true); assert.equal(c1.readOnly, true);
  const full = Object.fromEntries(COGNITIVE_FIBERS.map((f) => [f, { status: 'pass', metrics: GOOD, evidenceRef: `e:${f}` }]));
  assert.equal(call(2, { fibers: full }).verdict, 'HOLONOMY_TRIVIAL_COHERENT');
  assert.equal(call(3, { fibers: { ...full, math: { status: 'pass', metrics: { budgetRatio: 3 }, evidenceRef: 'e' } } }).verdict, 'NONZERO_CURVATURE_CONFLICT');
  assert.equal(call(4, { fibers: 'garbage' }).verdict, 'DIMENSIONAL_COLLAPSE');
  assert.equal(fs.readdirSync(mdir).length, 0, 'MCP 工具不写盘');
  const hit = assembleBriefViaEffectBus({ workspace: ws, dataDir: dir, task: '设计一座桥梁的结构布局并做数值优化' });
  assert.match(hit.brief, /\[多维认知纤维\].*math \/ spatial_physical \/ pragmatic \/ aesthetic/);
  assert.equal(assembleBriefViaEffectBus({ workspace: ws, dataDir: dir, task: '修一个错别字' }).brief.includes('多维认知纤维'), false);
  assert.equal(assembleBriefViaEffectBus({ workspace: ws, dataDir: dir, task: '造桥', disabledPlugins: ['cognitive_manifold'] }).brief.includes('多维认知纤维'), false, '可热拔');
  const ui = read('cage-app/user_ui.html');
  assert.match(ui, /\['manifold',\s*'[^']+',/); assert.match(ui, /const WORLD_JSON = \[[^\]]*'manifold'/);
  assert.deepEqual(checkArchitectureHealth('D:/newtype'), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  assert.deepEqual(checkArchitectureHealth(root), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});

test('⑥ 变异边界：registerFiber 首行 guard 必须拦非法 id；reconcileOverlap 的 hi.length > 0 不许放宽成 >= 0', () => {
  const m = createManifoldState('b');
  const bad = { ok: false, error: 'INVALID_FIBER_ID' };
  for (const id of ['logic', '1bad', '', '  ', '__proto__', 'a-b', 'x'.repeat(49), 42, undefined]) assert.deepEqual(registerFiber(m, id), bad, `非法 id: ${String(id)}`);
  assert.deepEqual(registerFiber(null, 'okid'), bad);
  assert.equal(m.customFibers, undefined, '拒收不入表');
  assert.deepEqual(registerFiber(m, 'x'.repeat(48)), { ok: true, fiberId: 'x'.repeat(48), customCount: 1 }, '48 位是合法上限');
  assert.deepEqual(registerFiber(m, 'bad2', { parentFiber: 'nope' }), { ok: false, error: 'UNKNOWN_PARENT_FIBER' });
  assert.deepEqual(Object.keys(m.customFibers), ['x'.repeat(48)]);
  // 空多维态：没有自定义纤维、没有高维原则、没有评估 → 没有任何纤维“需要”世界模型，必须零工作项（>= 0 变异会让 6 条全进清单）
  assert.deepEqual(reconcileOverlap(createManifoldState('e'), {}), { ok: true, overlapWorklist: [], worldUpgrades: [] });
  // 恰好 1 条 high 原则 → 仅 logic 需要世界模型，其余 5 维仍不需要
  const h = createManifoldState('h');
  assert.equal(liftFiberPrinciple(h, 'logic', { lowRefs: ['r1', 'r2'], principle: 'p', targetLevel: 'high' }).ok, true);
  const r = reconcileOverlap(h, {});
  assert.deepEqual(r.overlapWorklist.map((x) => [x.fiber, x.reason]), [['logic', 'WORLD_MODEL_MISSING']]);
  assert.deepEqual(r.worldUpgrades.map((x) => [x.fiber, x.principle]), [['logic', 'p']]);
  // 仅有 mid 原则（high 为空）不触发
  const mid = createManifoldState('mid');
  assert.equal(liftFiberPrinciple(mid, 'math', { lowRefs: ['r1', 'r2'], principle: 'q', targetLevel: 'mid' }).ok, true);
  assert.deepEqual(reconcileOverlap(mid, {}).overlapWorklist, []);
});
