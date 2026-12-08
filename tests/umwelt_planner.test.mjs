// tests/umwelt_planner.test.mjs — 阶段2：规划层·找办法（post 逆向索引 / 逆向拼链 / 缺口三分法 / 四处通电）。全部跑在 os.tmpdir()。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPostIndex, planBackwardDag, classifyPlanGaps, buildUmweltPlan, umweltPlannerSelfCheck, paretoFront, extractGoalPosts } from '../core/umwelt_planner.mjs';
import { createWorldAtlas, upsertWorldNode, saveWorldAtlas } from '../core/living_world_atlas.mjs';
import { handleMcpMessage } from '../tools/mcp_server.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { assembleBriefViaEffectBus } from '../tools/coder_brief_plugins.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `umwelt-${n}-`));
const rm = (...ds) => () => ds.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
const N = (id, pre, post, o = {}) => ({ id, domain: 'demo', pre, post, action: `do_${id}`, reliability: 0.8, u: 0.1, cost: 0.2, ...o });
const CHAIN = [N('n_goal', ['mid'], ['goal']), N('n_mid', ['raw'], ['mid']), N('n_raw', [], ['raw'])];
const ids = (r) => r.steps.map((s) => s.nodeId).join('>');
const call = (dataDir, name, args) => JSON.parse(handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { dataDir }).result.content[0].text);

test('① 纯核体量与隔离：<=175 行、零相对 import、不碰 world_facade、selfCheck 通过', () => {
  const s = src('core/umwelt_planner.mjs');
  assert.ok(s.split('\n').length <= 175, `行数 ${s.split('\n').length}`);
  assert.ok(!/^\s*import\s[^;]*from\s+['"]\.{1,2}\//m.test(s) && !/^\s*import\s+['"]\.{1,2}\//m.test(s), '零相对 import');
  assert.ok(!/^\s*import\s/m.test(s) && !/require\(/.test(s), '零 npm 依赖');
  assert.ok(!/writeFileSync|renameSync|appendFileSync/.test(s), '纯计算不写盘');
  assert.equal(src('core/world_facade.mjs').split('\n').length, 212, 'world_facade.mjs 行数应保持 212');
  assert.ok(!/umwelt_planner/.test(src('core/world_facade.mjs')));
  const sc = umweltPlannerSelfCheck();
  assert.equal(sc.ok, true, JSON.stringify(sc.checks));
});

test('② 逆向索引 + 多跳拼链：拓扑有序 / 抗环 / 跳过已知 / 深度闸 / 空目标', () => {
  const idx = buildPostIndex([N('a', [], ['x'], { reliability: 0.3 }), N('b', [], ['x'], { reliability: 0.9 }), N('c', [], ['y']), { id: '__proto__', post: ['x'] }, null]);
  assert.deepEqual(idx.get('x').map((n) => n.id), ['b', 'a'], '按 reliability 降序');
  assert.equal(idx.get('y').length, 1); assert.equal(idx.has('z'), false);
  const p = planBackwardDag({ goalPosts: ['goal'], nodes: CHAIN });
  assert.equal(ids(p), 'n_raw>n_mid>n_goal'); assert.equal(p.feasible, true); assert.deepEqual(p.steps.map((s) => s.step), [1, 2, 3]);
  assert.deepEqual(Object.keys(p.steps[0].est), ['P', 'C', 'O', 'L', 'I']); assert.equal(p.steps[0].est.P, 0.8); assert.equal(p.steps[0].est.C, 0.9); assert.equal(p.steps[0].est.L, 0.8);
  assert.equal(ids(planBackwardDag({ goalPosts: ['goal'], knownFacts: ['mid'], nodes: CHAIN })), 'n_goal', '已知前置不再展开');
  const done = planBackwardDag({ goalPosts: ['goal'], knownFacts: ['goal'], nodes: CHAIN }); assert.deepEqual([done.steps.length, done.feasible], [0, true]);
  const cyc = planBackwardDag({ goalPosts: ['A'], nodes: [N('l1', ['B'], ['A']), N('l2', ['A'], ['B'])] });
  assert.equal(cyc.ok, true); assert.equal(cyc.feasible, false); assert.ok(cyc.missingPre.some((m) => m.reason === 'CYCLE'));
  const deep = planBackwardDag({ goalPosts: ['goal'], nodes: CHAIN, maxDepth: 1 });
  assert.ok(deep.missingPre.some((m) => m.post === 'mid' && m.reason === 'DEPTH_LIMIT')); assert.equal(ids(deep), 'n_goal');
  const gh = planBackwardDag({ goalPosts: ['ghost'], nodes: CHAIN }); assert.deepEqual(gh.missingPre.map((m) => [m.post, m.reason]), [['ghost', 'NO_PRODUCER']]);
  for (const bad of [undefined, {}, { goalPosts: [] }, { goalPosts: 'goal', nodes: CHAIN }, { goalPosts: ['', '  '] }]) assert.deepEqual(planBackwardDag(bad), { ok: false, error: 'EMPTY_GOAL' });
  assert.equal(buildUmweltPlan({ goalPosts: [] }).ok, false);
});

test('③ 缺口三分法：能力/信息归 agent 绝不问人，只有多条 Pareto 好路径才交给人', () => {
  const chain = [N('g', ['m'], ['goal']), N('m', ['raw'], ['m'], { u: 0.6 }), N('r', [], ['raw'], { u: 0.45 })];
  const r = buildUmweltPlan({ goalPosts: ['goal', 'ghost'], nodes: chain });
  assert.deepEqual(r.gaps.capabilityGaps.map((g) => [g.post, g.owner, g.action]), [['ghost', 'agent', 'SYNTHESIZE_OR_BORROW_CHAIN']]);
  assert.deepEqual(r.gaps.informationGaps.map((g) => [g.nodeId, g.owner, g.action]).sort(), [['m', 'agent', 'EXTERNAL_PROBE_FIRST'], ['r', 'agent', 'EXTERNAL_PROBE_FIRST']], 'u>=阈值(含等号)');
  assert.deepEqual(r.gaps.valueGaps, []); assert.equal(r.gaps.askHuman, false, '能力/信息缺口绝不问用户');
  assert.equal(classifyPlanGaps({ steps: [{ nodeId: 'e', u: 0.1, needsEvidence: true }] }).informationGaps[0].reason, 'NEEDS_EVIDENCE');
  assert.deepEqual(classifyPlanGaps({ steps: [{ nodeId: 'z', u: 0.5 }], uncertaintyThreshold: 0.6 }).informationGaps, []);
  const fast = N('fast', [], ['x'], { reliability: 0.6, cost: 0.1 }); const safe = N('safe', [], ['x'], { reliability: 0.95, cost: 0.6 }); const bad = N('bad', [], ['x'], { reliability: 0.5, cost: 0.7 });
  const v = buildUmweltPlan({ goalPosts: ['x'], nodes: [fast, safe, bad] });
  assert.equal(v.gaps.valueGaps.length, 1); assert.equal(v.gaps.valueGaps[0].owner, 'human'); assert.equal(v.gaps.valueGaps[0].action, 'ONE_CLICK_CHOICE');
  assert.deepEqual([...v.gaps.valueGaps[0].options].sort(), ['fast', 'safe'], '被支配的 bad 不进选项'); assert.equal(v.gaps.askHuman, true);
  assert.deepEqual(buildUmweltPlan({ goalPosts: ['x'], nodes: [safe, N('weak', [], ['x'], { reliability: 0.5, cost: 0.9 })] }).gaps.valueGaps, [], '一条支配另一条=无需人选');
  assert.equal(paretoFront([{ id: 'a', reliability: 0.5, cost: 0.5, u: 0.5 }, { id: 'b', reliability: 0.5, cost: 0.5, u: 0.5 }]).length, 1);
  const lv = Object.fromEntries(['L0', 'L1', 'L2', 'L3'].map((l) => [l, buildUmweltPlan({ goalPosts: ['x'], nodes: [fast, safe], subjectLevel: l }).humanSummary]));
  assert.equal(new Set(Object.values(lv)).size, 4); assert.match(lv.L0, /点一下选/); assert.match(lv.L1, /因果链/); assert.match(lv.L2, /P0\.\d+/); assert.ok(JSON.parse(lv.L3).gaps);
  assert.equal(buildUmweltPlan({ goalPosts: ['x'], nodes: [fast], subjectLevel: 'L9' }).subjectLevel, 'L1');
  assert.deepEqual(extractGoalPosts('我要 final_product 和 raw', [N('a', [], ['final_product'])]), ['final_product']); assert.deepEqual(extractGoalPosts('', CHAIN), []);
});

test('④ 通电：HTTP 只读端点 / MCP 工具 / UI 同步 / 简报插件 / 接线体检全空', async (t) => {
  const dd = mk('http'); const ws = mk('ws'); t.after(rm(dd, ws));
  const app = createCageApp({ dataDir: dd, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); });
  const snap = () => fs.readdirSync(dd).sort().join('|'); const before = snap();
  const none = await (await fetch(`http://127.0.0.1:${port}/api/world/umwelt-plan`)).json();
  assert.deepEqual([none.ok, none.idle, none.selfCheck.ok], [true, true, true]); assert.equal(snap(), before, '缺盘时不许新建文件');
  const a = createWorldAtlas(); const up = (d, o) => assert.equal(upsertWorldNode(a, d, o).ok, true);
  up('factory', { id: 'raw_node', post: ['raw_material'], sourceTier: 'physical_test', ref: 'r1' });
  up('factory', { id: 'mid_node', pre: ['raw_material'], post: ['semi'], action: 'assemble', sourceTier: 'rfc_spec', ref: 'r2' });
  up('retail', { id: 'goal_node', pre: ['semi'], post: ['final_product'], action: 'ship', sourceTier: 'guess', ref: 'r3' });
  const file = path.join(dd, 'world_atlas.json'); saveWorldAtlas(file, a); const bytes = fs.readFileSync(file);
  const res = await fetch(`http://127.0.0.1:${port}/api/world/umwelt-plan?goal=final_product&level=L2`); const j = await res.json();
  assert.equal(res.status, 200); assert.equal(ids(j), 'raw_node>mid_node>goal_node'); assert.equal(j.subjectLevel, 'L2'); assert.deepEqual(j.gaps.informationGaps.map((g) => g.nodeId), ['goal_node']);
  const byIntent = await (await fetch(`http://127.0.0.1:${port}/api/world/umwelt-plan?intent=${encodeURIComponent('请搞定 final_product')}`)).json(); assert.equal(ids(byIntent), ids(j));
  const known = await (await fetch(`http://127.0.0.1:${port}/api/world/umwelt-plan?goal=final_product&known=semi`)).json(); assert.equal(ids(known), 'goal_node');
  assert.ok(bytes.equals(fs.readFileSync(file)), 'GET 端点 0 字节写盘');
  const m = call(dd, 'umwelt_plan', { goalPosts: ['final_product'] }); assert.equal(ids(m), 'raw_node>mid_node>goal_node');
  assert.equal(ids(call(dd, 'umwelt_plan', { goalPosts: ['goal'], nodes: CHAIN })), 'n_raw>n_mid>n_goal', '自带 nodes 覆盖盘上联邦');
  assert.equal(call(dd, 'umwelt_plan', {}).idle, true);
  assert.ok(handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { dataDir: dd }).result.tools.some((x) => x.name === 'umwelt_plan'));
  assert.ok(bytes.equals(fs.readFileSync(file)), 'MCP 工具 0 字节写盘'); assert.ok(src('tools/mcp_server.mjs').split('\n').length <= 335);
  const ui = src('cage-app/user_ui.html');
  assert.match(ui, /\['umwelt-plan',\s*'[^']+',/, 'ORGANS 里要有 umwelt-plan'); assert.match(ui, /const WORLD_JSON = \[[^\]]*'umwelt-plan'[^\]]*\]/, 'WORLD_JSON 里要有 umwelt-plan');
  const br = assembleBriefViaEffectBus({ workspace: ws, dataDir: dd, task: '请搞定 final_product' });
  assert.match(br.brief, /规划层·找办法/); assert.equal(br.busAudit.unroutedCount, 0);
  assert.ok(!/规划层·找办法/.test(assembleBriefViaEffectBus({ workspace: ws, dataDir: dd, task: '请搞定 final_product', disabledPlugins: ['umwelt_planner'] }).brief), '拔掉插件就没这一段');
  assert.ok(!/规划层·找办法/.test(assembleBriefViaEffectBus({ workspace: ws, dataDir: dd, task: '随便聊聊' }).brief), '提不出目标词就不注入');
  assert.deepEqual(checkArchitectureHealth(REPO), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
