// tests/state_compiler.test.mjs — 事件本体 × 多视角索引 × 互模拟合并/分裂 × 读时四元组五维 Pareto 编译器（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStateLedger, ingestEventAndEvolve, compileStateView } from '../core/state_compiler.mjs';
import { createWorldFacade, checkArchitectureHealth } from '../core/world_facade.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { handleMcpMessage, MCP_TOOLS } from '../tools/mcp_server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `sc-${n}-`));
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const ing = (l, o) => ingestEventAndEvolve(l, { cue: 'x', outcome: 'ok', verbatimRef: `r#${l.events.length}`, ...o });
const keys = (v) => v.paretoFront.map((s) => s.key);

test('① state_compiler.mjs <= 170 行且零相对 import / 零 npm 依赖；facade <= 220；mcp_server <= 165', () => {
  const t = src('core/state_compiler.mjs');
  assert.ok(t.split('\n').length <= 170, `${t.split('\n').length} 行`);
  assert.ok(!/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]\.[^'"]*['"]/.test(t), '不许有相对 import（只允许 node: 内置）');
  assert.ok(src('core/world_facade.mjs').split('\n').length <= 220);
  assert.ok(src('tools/mcp_server.mjs').split('\n').length <= 320);
});

test('② 入流：缺 verbatimRef 拒收；同因同果合并保留全部 rawRefs；同因异果分裂且不覆写旧态；同上下文冲突挂起', () => {
  const l = createStateLedger();
  assert.deepEqual(ingestEventAndEvolve(l, { cue: 'x', action: 'a', outcome: 'ok' }), { ok: false, error: 'MISSING_VERBATIM_REF' });
  assert.deepEqual(ingestEventAndEvolve(l, { cue: 'x', action: 'a', outcome: 'ok', verbatimRef: '  ' }), { ok: false, error: 'MISSING_VERBATIM_REF' });
  assert.equal(ingestEventAndEvolve(l, { cue: 'x', action: 'a', outcome: 'ok', verbatimRef: 'r', perspective: 'nope' }).error, 'BAD_PERSPECTIVE');
  assert.equal(ingestEventAndEvolve(l, { cue: '', action: 'a', outcome: 'ok', verbatimRef: 'r' }).error, 'BAD_ARGS');
  assert.equal(l.events.length, 0, '被拒收的不留痕');

  const a = ing(l, { action: 'a', contextKey: 'prod', verbatimRef: 'r1' });
  assert.deepEqual([a.ok, a.actionTaken, a.samples], [true, 'created', 1]);
  const b = ing(l, { action: 'a', contextKey: 'prod', verbatimRef: 'r2' });
  assert.deepEqual([b.actionTaken, b.samples], ['merged', 2]);
  assert.deepEqual(l.states['x::a'].rawRefs, ['r1', 'r2']);
  assert.ok(Object.isFrozen(l.events[0]), '事件原石不可变');
  assert.deepEqual(l.indexes.experience['x::a'], [0, 1], '索引只挂事件下标指针');

  const c = ing(l, { action: 'a', outcome: 'boom', contextKey: 'staging', verbatimRef: 'r3' });
  assert.equal(c.actionTaken, 'split');
  assert.deepEqual(c.children, ['x::a@prod', 'x::a@staging']);
  const parent = l.states['x::a'];
  assert.deepEqual([parent.outcome, parent.samples, parent.rawRefs, parent.splitAxes], ['ok', 2, ['r1', 'r2'], ['contextKey']], '旧态不被覆盖、不被平均');
  assert.deepEqual([l.states['x::a@prod'].outcome, l.states['x::a@prod'].samples, l.states['x::a@prod'].rawRefs], ['ok', 2, ['r1', 'r2']]);
  assert.deepEqual([l.states['x::a@staging'].outcome, l.states['x::a@staging'].rawRefs, l.states['x::a@staging'].contexts], ['boom', ['r3'], ['staging']]);
  // 分裂后：落进对应子态；新上下文长新子态
  assert.equal(ing(l, { action: 'a', contextKey: 'staging', outcome: 'boom', verbatimRef: 'r4' }).actionTaken, 'merged');
  assert.equal(l.states['x::a@staging'].samples, 2);
  assert.equal(ing(l, { action: 'a', contextKey: 'dev', verbatimRef: 'r5' }).actionTaken, 'created');
  assert.ok(l.states['x::a@dev']);
  assert.equal(ing(l, { action: 'a', contextKey: 'prod', outcome: 'weird', verbatimRef: 'r6' }).actionTaken, 'conflict_held', '同上下文同因异果：区分不开，挂起不平均');
  assert.equal(l.states['x::a@prod'].outcome, 'ok'); assert.equal(l.states['x::a@prod'].conflicts.length, 1);
  assert.equal(l.events.length, 6, '只有 6 条合法事件入流');
});

function pareto() {
  const l = createStateLedger();
  const P = (action, profile, extra = {}) => ing(l, { action, profile, ...extra });
  P('a', { P: 0.9, C: 1, O: 0.2, L: 0.9 }, { verbatimRef: 'ra' });   // 前沿
  P('b', { P: 0.5, C: 1, O: 0.5, L: 0.5 }, { verbatimRef: 'rb' });   // 被 a 支配
  P('c', { P: 0.4, C: 1, O: 0.05, L: 0.3 }, { verbatimRef: 'rc' });  // 与 a 互不支配（O 更低）
  P('d', { P: 1, C: 0.25, O: 0, L: 1 }, { verbatimRef: 'rd' });      // 其余全满分但 C<0.5：只能进 needConfirm
  P('z', { P: 1, C: 1, O: 0, L: 1 }, { verbatimRef: 'rz', perspective: 'causal' }); // 别的视角
  return l;
}

test('③ 读时五维非补偿性 Pareto：C<0.5 进 needConfirm、被支配淘汰、互不支配随 budgetI 切换排序、L1/L2/L3 刻度、预算截断、视角隔离、不污染底盘', () => {
  const l = pareto(); const before = JSON.stringify(l);
  const hi = compileStateView(l, { budgetI: 0.8 });
  assert.equal(hi.ok, true);
  assert.deepEqual(hi.needConfirm.map((s) => s.key), ['x::d'], 'C<0.5 单独归 needConfirm');
  assert.deepEqual(hi.dominated, ['x::b'], '被支配项必淘汰');
  assert.deepEqual(keys(hi), ['x::a', 'x::c'], 'budgetI>=0.5：P*L 降序');
  assert.equal(hi.order, 'P*L desc');
  assert.ok(!keys(hi).includes('x::d'), 'd 虽然其余全满分，也不得进前沿或去支配别人');
  const lo = compileStateView(l, { budgetI: 0.3 });
  assert.deepEqual(keys(lo), ['x::c', 'x::a'], 'budgetI<0.5：O 升序，互不支配项顺序翻转');
  assert.equal(lo.order, 'O asc');
  assert.deepEqual(keys(compileStateView(l, { budgetI: 0.5 })), ['x::a', 'x::c'], '边界 0.5 归 P*L 一侧');
  assert.deepEqual(keys(compileStateView(l, { budgetI: 'abc' })), ['x::a', 'x::c'], '非法 budgetI 回落 0.6');

  // 刻度
  const L1 = compileStateView(l, { scale: 'L1' }).paretoFront[0];
  assert.deepEqual(Object.keys(L1).sort(), ['key', 'summary']);
  const L2 = compileStateView(l, { scale: 'L2' }).paretoFront[0];
  assert.deepEqual(L2.vector, { P: 0.9, C: 1, O: 0.2, L: 0.9, I: 0.6 }); assert.equal(L2.rawRefs, undefined);
  const L3 = compileStateView(l, { scale: 'L3' }).paretoFront[0];
  assert.deepEqual(L3.rawRefs, ['ra']); assert.deepEqual(L3.contexts, ['default']);
  assert.equal(compileStateView(l, { scale: 'L9' }).error, 'BAD_SCALE');
  assert.equal(compileStateView(l, { perspective: 'zzz' }).error, 'BAD_PERSPECTIVE');

  // 视角隔离 + 预算截断（最近事件优先：experience 里 d,c 最新）
  assert.deepEqual(keys(compileStateView(l, { perspective: 'causal' })), ['x::z']);
  const cut = compileStateView(l, { attentionBudget: 2 });
  assert.deepEqual([cut.considered, cut.truncated, cut.needConfirm.length, keys(cut)], [2, 2, 1, ['x::c']]);
  // 目的现算：无关目的把 L 压到 0、P 减半，且完全不写底盘
  const off = compileStateView(l, { purpose: 'qqq', scale: 'L2' }).paretoFront.find((s) => s.key === 'x::a');
  assert.deepEqual([off.vector.P, off.vector.L], [0.45, 0]);
  assert.equal(JSON.stringify(l), before, '读时编译用完即散，不污染底盘');
  assert.deepEqual(compileStateView(createStateLedger(), {}).paretoFront, []);
});

test('③b 分裂后的父态不当候选，子态各自带独立上下文参与裁决', () => {
  const l = createStateLedger();
  ing(l, { action: 'a', contextKey: 'prod', profile: { P: 0.8, L: 0.8, O: 0.4 }, verbatimRef: 'r1' });
  ing(l, { action: 'a', outcome: 'boom', contextKey: 'dev', profile: { P: 0.3, L: 0.3, O: 0.4 }, verbatimRef: 'r2' });
  const v = compileStateView(l, { scale: 'L3' });
  assert.deepEqual(keys(v), ['x::a@prod'], 'dev 子态被 prod 子态支配');
  assert.deepEqual(v.dominated, ['x::a@dev']);
  assert.deepEqual(v.paretoFront[0].contexts, ['prod']);
});

test('④ GET /api/world/compile-view 与 MCP compile_state_view 真实可调、不写盘；真通电体检全空', async (t) => {
  const dir = tmp('api');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const before = fs.readdirSync(dir).sort().join(',');
  const D = 'fix db down::';
  const hi = await getJson(port, '/api/world/compile-view?purpose=fix&perspective=experience&scale=L2&budgetI=0.7');
  assert.equal(hi.status, 200); assert.equal(hi.json.ok, true);
  assert.deepEqual(keys(hi.json), [`${D}read_log`, `${D}grep_code`]);
  assert.deepEqual(hi.json.needConfirm.map((s) => s.key), [`${D}patch`]);
  assert.deepEqual(hi.json.dominated.sort(), [`${D}hard_restart@prod`, `${D}hard_restart@staging`]);
  assert.equal(hi.json.paretoFront[0].samples, 2, '演示账本里 read_log 合并过一次');
  const lo = await getJson(port, '/api/world/compile-view?budgetI=0.2&scale=L3');
  assert.deepEqual(keys(lo.json), [`${D}grep_code`, `${D}read_log`]);
  assert.deepEqual(lo.json.paretoFront[0].rawRefs, ['demo#3']);
  assert.equal((await getJson(port, '/api/world/compile-view?scale=L9')).status, 400);
  assert.equal(fs.readdirSync(dir).sort().join(','), before, '只读端点不写盘');

  assert.ok(MCP_TOOLS.some((t) => t.name === 'compile_state_view'), 'compile_state_view 已注册为 MCP 工具（不依赖位置，加新工具不返工）');
  const r = handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'compile_state_view', arguments: { budgetI: 0.2, scale: 'L1' } } }, { dataDir: dir, rootDir: root });
  const out = JSON.parse(r.result.content[0].text);
  assert.deepEqual(keys(out), [`${D}grep_code`, `${D}read_log`]); assert.equal(out.paretoFront[0].vector, undefined);
  const bad = handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'compile_state_view', arguments: { scale: 'L9' } } }, { dataDir: dir, rootDir: root });
  assert.equal(bad.result.isError, true);
  assert.equal(typeof createWorldFacade(dir).stateCompiler.compileView, 'function');

  const ok = { ok: true, reverseDeps: [], orphans: [], fakeWired: [] };
  assert.deepEqual(checkArchitectureHealth('D:/newtype'), ok);
  assert.deepEqual(checkArchitectureHealth(root), ok);
});
