// tests/living_world_atlas.test.mjs — 多世界模型联邦：自主运转 / 重叠涌现 / 按态读出 / 五处真通电（全部夹具跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORLD_MODEL_TYPES, elaborateExternalIntoAtlas, SOURCE_RELIABILITY, CALICO_OVERLAP_DISCOUNT, createWorldAtlas, loadWorldAtlas, saveWorldAtlas, upsertWorldNode, tickAtlas, readUmweltFromAtlas, atlasSnapshot } from '../core/living_world_atlas.mjs';
import { handleMcpMessage } from '../tools/mcp_server.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { assembleBriefViaEffectBus } from '../tools/coder_brief_plugins.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `atlas-${n}-`));
const sum1 = (e) => Math.abs(e.b + e.d + e.u - 1) < 1e-9;
const rm = (...ds) => () => ds.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
/** 两个领域共享 stock_expiry；conflict=true 时冷链一侧对同一 action 给出反例 */
function federation({ conflict = false } = {}) {
  const a = createWorldAtlas();
  upsertWorldNode(a, 'retail_shop', { id: 'markdown_sale', label: '临期折扣促销', action: 'discount', post: ['clear_stock'], tags: ['stock_expiry'], sourceTier: 'physical_test', ref: 'pos-log-1', extendability: 0.8 });
  upsertWorldNode(a, 'cold_chain', { id: 'cold_hold', label: '冷链延寿', action: conflict ? 'discount' : 'extend_shelf', post: ['shelf_life'], tags: ['stock_expiry'], sourceTier: conflict ? 'experience' : 'wiki_doc', ref: 'wiki-1', supports: !conflict, extendability: 0.4 });
  return a;
}
const call = (dataDir, name, args) => JSON.parse(handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { dataDir }).result.content[0].text);

test('⑥ 5 大世界模型分类 + missingWorldTypes + 非法 atlas 必拒收 + 已证实占坑 tick 后出洞', () => {
  assert.ok(Object.isFrozen(WORLD_MODEL_TYPES));
  assert.deepEqual([...WORLD_MODEL_TYPES], ['physical_causal', 'structural_topo', 'social_epistemic', 'temporal_event', 'normative_boundary']);
  const a = createWorldAtlas();
  assert.deepEqual(atlasSnapshot(a).missingWorldTypes, [...WORLD_MODEL_TYPES], '空联邦：5 类全缺');
  upsertWorldNode(a, 'd', { id: 'n1', ref: 'r1', worldType: 'temporal_event' });
  upsertWorldNode(a, 'd', { id: 'n2', ref: 'r2' });
  upsertWorldNode(a, 'd', { id: 'n3', ref: 'r3', worldType: 'bogus' });
  assert.deepEqual([a.worlds.d.nodes.n1.worldType, a.worlds.d.nodes.n2.worldType, a.worlds.d.nodes.n3.worldType], ['temporal_event', 'physical_causal', 'physical_causal'], '默认与非法值都回落 physical_causal');
  upsertWorldNode(a, 'd', { id: 'n1', ref: 'r9' });
  assert.equal(a.worlds.d.nodes.n1.worldType, 'temporal_event', '再次写入不传 worldType = 沿用旧分类');
  upsertWorldNode(a, 'd', { id: 'n1', ref: 'r10', worldType: 'nope' });
  assert.equal(a.worlds.d.nodes.n1.worldType, 'physical_causal', '显式传非法值 = 回落');
  upsertWorldNode(a, 'd', { id: 'n1', ref: 'r11', worldType: 'temporal_event' });
  elaborateExternalIntoAtlas(a, 'e', [{ id: 'h1' }], { worldType: 'normative_boundary' });
  assert.deepEqual([a.worlds.e.nodes.h1.isSorry, a.worlds.e.nodes.h1.worldType], [true, 'normative_boundary']);
  elaborateExternalIntoAtlas(a, 'f', [{ id: 's1', ref: 'x1' }, { id: 's2', ref: 'x2', worldType: 'social_epistemic' }], { worldType: 'structural_topo' });
  assert.deepEqual([a.worlds.f.nodes.s1.worldType, a.worlds.f.nodes.s2.worldType], ['structural_topo', 'social_epistemic'], '逐条 worldType 优先于批量默认');
  const snap = atlasSnapshot(a);
  assert.deepEqual(snap.byWorldType, { physical_causal: 2, structural_topo: 1, social_epistemic: 1, temporal_event: 1, normative_boundary: 1 });
  assert.deepEqual(snap.missingWorldTypes, []);
  assert.deepEqual(atlasSnapshot(federation()).missingWorldTypes, ['structural_topo', 'social_epistemic', 'temporal_event', 'normative_boundary']);
  for (const bad of [null, undefined, {}, [], 'x', { worlds: [] }]) {
    assert.deepEqual(upsertWorldNode(bad, 'd', { id: 'n', ref: 'r' }), { ok: false, error: 'INVALID_WORLD_NODE' });
    assert.deepEqual(tickAtlas(bad), { ok: false, error: 'INVALID_ATLAS' });
    assert.deepEqual(elaborateExternalIntoAtlas(bad, 'd', []), { ok: false, error: 'INVALID_ATLAS' });
    assert.deepEqual(atlasSnapshot(bad), { ok: false, readOnly: true, error: 'INVALID_ATLAS' });
  }
  const b = createWorldAtlas(); elaborateExternalIntoAtlas(b, 'p', [{ id: 'h' }]);
  assert.equal(b.sorryHoles.length, 1);
  upsertWorldNode(b, 'p', { id: 'h', ref: 'rr', sourceTier: 'physical_test' });
  assert.equal(b.sorryHoles.length, 1, 'upsert 本身不清洗占坑清单');
  tickAtlas(b);
  assert.equal(b.sorryHoles.length, 0, 'tickAtlas 的 pruneHoles 必须把已证实占坑清出（杀 drop_first_if_guard）');
  const c = createWorldAtlas(); tickAtlas(c);
  assert.equal(c.sorryHoles, undefined, '从没占坑过的联邦不凭空长出 sorryHoles');
});

test('① 核心 <=265 行、零相对 import、常量冻结；world_facade 没被碰', () => {
  const s = src('core/living_world_atlas.mjs');
  assert.ok(s.split(/\r?\n/).length <= 265, `${s.split(/\r?\n/).length} 行`);
  assert.ok(!/^\s*import\b[^;]*from\s+['"]\.{1,2}\//m.test(s) && !/\bimport\s*\(|\brequire\(/.test(s), '只许 node:fs / node:path');
  assert.ok(Object.isFrozen(SOURCE_RELIABILITY) && SOURCE_RELIABILITY.guess === 0.15 && SOURCE_RELIABILITY.physical_test === 0.95 && CALICO_OVERLAP_DISCOUNT === 0.7);
  assert.ok(!/living_world_atlas|world_atlas/.test(src('core/world_facade.mjs')), 'world_facade.mjs 必须保持不碰');
});

test('② upsertWorldNode：缺 ref 拒收；guess 的 u 远高于 physical_test；独立 ref 融合使 u 塌缩；反例使 d 上升', () => {
  const a = createWorldAtlas();
  assert.deepEqual(upsertWorldNode(a, 'd', { id: 'n' }), { ok: false, error: 'INVALID_WORLD_NODE' });
  assert.equal(upsertWorldNode(a, '', { id: 'n', ref: 'r' }).ok, false);
  assert.equal(upsertWorldNode(a, 'd', { ref: 'r' }).ok, false);
  const g = upsertWorldNode(a, 'd', { id: 'g', ref: 'r1', sourceTier: 'guess' }).node;
  const p = upsertWorldNode(a, 'd', { id: 'p', ref: 'r1', sourceTier: 'physical_test' }).node;
  assert.ok(g.epistemic.u > p.epistemic.u + 0.7, `${g.epistemic.u} vs ${p.epistemic.u}`);
  const e1 = upsertWorldNode(a, 'd', { id: 'x', ref: 'r1' }).node.epistemic;
  upsertWorldNode(a, 'd', { id: 'x', ref: 'r1' }); // 同一 ref 重复提交不重复计票
  assert.deepEqual(a.worlds.d.nodes.x.epistemic, e1);
  const e2 = upsertWorldNode(a, 'd', { id: 'x', ref: 'r2' }).node.epistemic;
  const e3 = upsertWorldNode(a, 'd', { id: 'x', ref: 'r3' }).node.epistemic;
  assert.ok(e2.u < e1.u && e3.u < e2.u && e2.b > e1.b && e3.b > e2.b, JSON.stringify([e1, e2, e3]));
  const bad = upsertWorldNode(a, 'd', { id: 'x', ref: 'r4', supports: false, sourceTier: 'physical_test' }).node;
  assert.ok(bad.epistemic.d > e3.d && bad.epistemic.b < e3.b && bad.epistemic.d > bad.epistemic.b, JSON.stringify(bad.epistemic));
  for (const n of Object.values(a.worlds.d.nodes)) assert.ok(sum1(n.epistemic), 'b+d+u 必须 =1');
  assert.equal(upsertWorldNode(a, 'd', { id: 'y', ref: 'r', extendability: 9 }).node.extendability, 1);
  assert.ok(bad.refs.length <= 10 && bad.edges.some((e) => e.type === 'refutes'));
});

test('③ tickAtlas：上游证伪级联降权；重叠涌现新领域且遵守 CALICO；冲突曝光；幂等', () => {
  const c = createWorldAtlas();
  upsertWorldNode(c, 'w', { id: 'a', ref: 'r1', supports: false, sourceTier: 'physical_test' });
  upsertWorldNode(c, 'w', { id: 'b', ref: 'r2', pre: ['a'] });
  const before = c.worlds.w.nodes.b.reliability;
  assert.equal(tickAtlas(c, { now: 1 }).ok, true);
  assert.equal(c.worlds.w.nodes.b.upstreamRefuted, true);
  assert.ok(c.worlds.w.nodes.b.reliability < before);
  assert.ok(c.foragingQueue.some((q) => q.id === 'b' && q.reason === 'UPSTREAM_REFUTED'));
  // 边界：等权正反（b === d）不算证伪，下游不得被级联降权
  upsertWorldNode(c, 'w', { id: 'eq', ref: 'q1', supports: true, sourceTier: 'physical_test' });
  upsertWorldNode(c, 'w', { id: 'eq', ref: 'q2', supports: false, sourceTier: 'physical_test' });
  upsertWorldNode(c, 'w', { id: 'eqdown', ref: 'q3', pre: ['eq'] });
  const eq = c.worlds.w.nodes.eq.epistemic;
  assert.equal(eq.b, eq.d, `前提：b 与 d 必须相等 ${JSON.stringify(eq)}`);
  tickAtlas(c, { now: 2 });
  assert.equal(c.worlds.w.nodes.eqdown.upstreamRefuted, false, 'b === d 不算 refuted');

  const a = federation();
  const r = tickAtlas(a, { now: 5 });
  assert.deepEqual([r.ok, r.ticks, r.worldCount, r.emergentDomains], [true, 1, 3, ['emergent:cold_chain+retail_shop']]);
  const e = Object.values(a.worlds['emergent:cold_chain+retail_shop'].nodes)[0];
  assert.equal(e.provenance, 'emergent_overlap');
  assert.ok(e.reliability <= Math.min(0.95, 0.75) * CALICO_OVERLAP_DISCOUNT + 1e-9, `${e.reliability}`);
  assert.ok(e.epistemic.u >= 0.45 && sum1(e.epistemic));
  assert.ok(a.foragingQueue.some((q) => q.domain === 'emergent:cold_chain+retail_shop'), '高 u 新规律必须进觅食队列');
  const nodeCount = atlasSnapshot(a).nodeCount;
  assert.equal(tickAtlas(a, { now: 6 }).ticks, 2);
  assert.equal(atlasSnapshot(a).nodeCount, nodeCount, '重复 tick 不许膨胀');

  const k = federation({ conflict: true });
  const rk = tickAtlas(k, { now: 7 });
  assert.ok(rk.conflictsCount >= 1 && /区分/.test(k.gluingConflicts[0].proposal), JSON.stringify(k.gluingConflicts));
  assert.ok(k.foragingQueue.some((q) => q.reason === 'GLUING_CONFLICT'));
});

test('④ readUmwelt：小线索切出专属使用世界且 atlas 0 字节被改；磁盘往返一致；坏盘降级', (t) => {
  const dd = mk('rt'); t.after(rm(dd));
  const a = federation(); tickAtlas(a, { now: 1 });
  const snap = JSON.stringify(a);
  const u = readUmweltFromAtlas(a, { intent: 'check stock_expiry before discount' });
  assert.equal(JSON.stringify(a), snap, '读出不许改底层 atlas');
  assert.deepEqual([u.ok, u.readOnly], [true, true]);
  assert.ok(u.matchedDomains.includes('emergent:cold_chain+retail_shop') && u.affordances.length >= 1 && u.emergentHints.length >= 1 && u.epistemicGaps.length >= 1);
  assert.ok(readUmweltFromAtlas(a, { cues: ['临期折扣'] }).affordances.some((x) => x.id === 'markdown_sale'), '中文 2-gram 要命中');
  assert.deepEqual(readUmweltFromAtlas(a, { intent: 'quantum chromodynamics' }).matchedDomains, []);
  const f = path.join(dd, 'sub', 'world_atlas.json');
  saveWorldAtlas(f, a);
  assert.deepEqual(loadWorldAtlas(f), JSON.parse(snap));
  assert.deepEqual(fs.readdirSync(path.dirname(f)), ['world_atlas.json'], '原子写盘不留 tmp');
  const empty = createWorldAtlas();
  assert.deepEqual(empty, { version: 1, worlds: {}, overlaps: [], foragingQueue: [], ticks: 0 });
  fs.writeFileSync(f, '{坏盘'); assert.deepEqual(loadWorldAtlas(f), empty);
  fs.writeFileSync(f, '[]'); assert.deepEqual(loadWorldAtlas(f), empty);
  assert.deepEqual(loadWorldAtlas(path.join(dd, 'nope.json')), empty);
});

test('⑤ 五处通电：HTTP 端点只读、MCP 工具、UI 同步、简报插件、接线体检全空', async (t) => {
  const dd = mk('http'); const ws = mk('ws'); t.after(rm(dd, ws));
  const app = createCageApp({ dataDir: dd, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); });
  const snapDir = () => fs.readdirSync(dd).sort().join('|'); const before = snapDir();
  const none = await (await fetch(`http://127.0.0.1:${port}/api/world/atlas`)).json();
  assert.deepEqual([none.persisted, none.worldCount, none.readOnly], [false, 0, true]);
  assert.equal(snapDir(), before, '缺文件时端点不许新建文件');
  assert.equal(call(dd, 'world_atlas_status', {}).persisted, false);

  const a = federation(); tickAtlas(a, { now: 1 });
  const file = path.join(dd, 'world_atlas.json'); saveWorldAtlas(file, a);
  const bytes = fs.readFileSync(file);
  const res = await fetch(`http://127.0.0.1:${port}/api/world/atlas?intent=stock_expiry`);
  const j = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual([j.persisted, j.emergentDomains, j.umwelt.readOnly], [true, ['emergent:cold_chain+retail_shop'], true]);
  assert.ok(bytes.equals(fs.readFileSync(file)), 'GET 端点 0 字节写盘');
  const m = call(dd, 'world_atlas_status', { intent: 'stock_expiry' });
  assert.deepEqual([m.persisted, m.emergentDomains, m.umwelt.ok], [true, ['emergent:cold_chain+retail_shop'], true]);
  const list = handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { dataDir: dd }).result.tools;
  assert.ok(list.some((x) => x.name === 'world_atlas_status'));
  assert.ok(bytes.equals(fs.readFileSync(file)), 'MCP 工具 0 字节写盘');

  const ui = src('cage-app/user_ui.html');
  assert.match(ui, /\['atlas',\s*'[^']+',/, 'ORGANS 里要有 atlas');
  assert.match(ui, /const WORLD_JSON = \[[^\]]*'atlas'\]/, 'WORLD_JSON 里要有 atlas');
  const br = assembleBriefViaEffectBus({ workspace: ws, dataDir: dd, task: '处理 stock_expiry 的临期折扣' });
  assert.match(br.brief, /活世界联邦/);
  assert.equal(br.busAudit.unroutedCount, 0);
  assert.ok(!/活世界联邦/.test(assembleBriefViaEffectBus({ workspace: ws, dataDir: dd, task: '处理 stock_expiry', disabledPlugins: ['living_world_umwelt'] }).brief), '拔掉插件就没这一段');
  assert.deepEqual(checkArchitectureHealth(REPO), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
