// tests/forge_specialist.test.mjs — 一键专才铸造：血统防火墙 / E-graph 去重 / sorry 洞 / 原子落盘 / 通电（简报插件 + 只读端点 + 接线体检）。全部夹具跑在 os.tmpdir()。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { forgeSpecialist, TACTICAL_DISCIPLINE } from '../tools/forge_specialist.mjs';
import { assembleBriefViaEffectBus } from '../tools/coder_brief_plugins.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `forge-${n}-`));
const rm = (...ds) => () => ds.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
const ls = (d) => fs.readdirSync(d).sort().join('|');
const RAW = [
  { kind: 'raw_text', text: '因为 CRLF 导致解析失败，必须统一使用 LF 换行', evidenceRef: 'doc:eol-a', boundary: 'windows', origin: 'human_primary', sourceId: 's1', topicKey: 'eol-a', action: 'normalize_eol' },
  { kind: 'raw_text', text: '因为 换行符 导致解析失败，必须统一使用 LF 换行', evidenceRef: 'doc:eol-b', boundary: 'windows', origin: 'official_doc', sourceId: 's2', topicKey: 'eol-b', action: 'normalize_eol' },
  { kind: 'raw_text', text: '也许缓存会让接口变慢，需要先验证', evidenceRef: '', boundary: 'api', origin: 'community', sourceId: 's3', topicKey: 'cache-guess' },
  { kind: 'raw_text', text: 'AI 转述：所有接口都应该加缓存，必须照做', evidenceRef: 'ai:x', boundary: 'api', origin: 'ai_generated', sourceId: 's4', topicKey: 'ai-dirty' },
  { kind: 'error_log', error: 'ERROR: 构建 超过上限 budget exceeded', evidenceRef: 'log:ci-1', boundary: 'ci', origin: 'physical_test', sourceId: 's5', topicKey: 'ci-budget' },
];

test('① 铸造：脏数据被血统防火墙拦、等价经验被 E-graph 合并、无证据猜想成 sorry、三份产物原子落盘', (t) => {
  const out = mk('forge'); t.after(rm(out));
  const r = forgeSpecialist({ domain: 'winops', rawItems: RAW, outDataDir: out, availableModels: ['claude-opus-reason', 'gpt-mini-fast'] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.blockedDirtyCount, 1, 'ai_generated 无一手背书 => 物理拦截');
  assert.equal(r.mergedDuplicates, 1, '措辞不同但等价的两条真实经验合并为一类');
  assert.equal(r.sorryHoles.length, 1);
  assert.equal(r.sorryHoles[0].isSorry, true);
  assert.match(r.sorryHoles[0].text, /缓存/);
  assert.ok(!JSON.stringify(r).includes('所有接口都应该加缓存'), 'AI 脏数据一个字都不许进战报');
  assert.deepEqual(r.tacticalDiscipline, [...TACTICAL_DISCIPLINE]);
  assert.match(r.tacticalDiscipline.join('|'), /exact\?.*sorry.*<;>.*calc.*未绿绝不交卷/);
  assert.equal(r.modelRouting.length, 5);
  assert.ok(r.flywheelSummary.counts.l1 >= 2 && r.flywheelSummary.counts.l2 >= 1, JSON.stringify(r.flywheelSummary.counts));
  assert.ok(r.atlasSummary, '活世界摘要要有');
  assert.equal(ls(out), 'abstraction_flywheel.json|specialist_profile.json|world_atlas.json', '三份产物落盘且不留 tmp');
  const prof = JSON.parse(fs.readFileSync(r.profilePath, 'utf8'));
  assert.deepEqual([prof.domain, prof.activeScopes, prof.sorryHoles.length], ['winops', ['winops'], 1]);
  assert.equal(forgeSpecialist({ domain: '', rawItems: [], outDataDir: out }).error, 'INVALID_FORGE_INPUT');
  // 专才出生即带 3 路反 AI 垃圾觅食计划；战报透出尚未建起的世界模型类型
  assert.deepEqual(prof.foragingPlan, r.foragingPlan, '档案与战报的 foragingPlan 一致');
  assert.equal(r.foragingPlan.length, 1, '每个 sorry 洞恰好一份觅食计划');
  const fp = r.foragingPlan[0];
  assert.deepEqual([fp.holeId, fp.ok, fp.domain, Object.keys(fp.queries)], [r.sorryHoles[0].id, true, 'winops', ['authoritative', 'firstHandIssues', 'counterexamples']]);
  assert.match(fp.topic, /缓存/); assert.match(fp.queries.counterexamples, /pitfall/);
  assert.deepEqual(r.atlasSummary.missingWorldTypes, ['structural_topo', 'social_epistemic', 'temporal_event', 'normative_boundary']);
  const bwt = r.atlasSummary.byWorldType;
  assert.ok(bwt.physical_causal >= 2 && Object.entries(bwt).every(([k, v]) => k === 'physical_causal' || v === 0), `默认全落 physical_causal: ${JSON.stringify(bwt)}`);
  const lines = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'forge_specialist.mjs'), 'utf8').split(/\r?\n/).length;
  assert.ok(lines <= 160, `forge_specialist ${lines} 行`);
});

test('② 通电：简报插件经 effect_bus 注入 [Lean元·态认知]（unroutedCount===0）；缺档案不污染、不写盘', (t) => {
  const out = mk('brief'); const ws = mk('ws'); t.after(rm(out, ws));
  const ctx = { workspace: ws, dataDir: out, task: '修复 CRLF 换行解析', toolForm: { toolIds: [], modes: [], pruned: { selected: 0, registry: 0 }, missingCaps: [] }, boundaryCheck: { action: 'PROCEED', reason: 'ok' }, calibLine: '' };
  const none = assembleBriefViaEffectBus(ctx);
  assert.ok(!none.brief.includes('[Lean元·态认知]'), '没有专才档案就没有这一段');
  assert.equal(ls(out), '', '缺档案时插件不许建文件');
  forgeSpecialist({ domain: 'winops', rawItems: RAW, outDataDir: out });
  const before = fs.readFileSync(path.join(out, 'specialist_profile.json'));
  const r = assembleBriefViaEffectBus(ctx);
  assert.match(r.brief, /\[Lean元·态认知\] 领域=winops/);
  assert.match(r.brief, /已激活作用域:winops/);
  assert.match(r.brief, /sorry:/);
  assert.equal(r.busAudit.unroutedCount, 0, JSON.stringify(r.busAudit));
  assert.ok(!assembleBriefViaEffectBus(ctx, { disabledPlugins: ['lean_meta_state'] }).brief.includes('[Lean元·态认知]'), '可热拔插');
  assert.ok(before.equals(fs.readFileSync(path.join(out, 'specialist_profile.json'))), '插件只读不写盘');
});

test('③ 通电：GET /api/world/lean-meta 只读，?clue= 实时溯因；接线体检全空', async (t) => {
  const dd = mk('http'); t.after(rm(dd));
  const app = createCageApp({ dataDir: dd, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); });
  const base = `http://127.0.0.1:${port}/api/world/lean-meta`;
  const before = ls(dd);
  const empty = await fetch(base); const ej = await empty.json();
  assert.deepEqual([empty.status, ej.ok, ej.readOnly, ej.hasProfile, ej.abduction], [200, true, true, false, null]);
  assert.equal(ls(dd), before, '缺档案时端点不许新建文件');
  forgeSpecialist({ domain: 'winops', rawItems: RAW, outDataDir: dd });
  const snap = ls(dd); const bytes = fs.readFileSync(path.join(dd, 'specialist_profile.json'));
  const res = await fetch(`${base}?clue=${encodeURIComponent('CRLF 多了一个回车')}`); const j = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual([j.hasProfile, j.domain, j.activeScopes, j.sorryHoles], [true, 'winops', ['winops'], 1]);
  assert.equal(j.abduction.ok, true);
  assert.equal(j.abduction.conjectures[0].isSorry, true);
  assert.match(j.abduction.conjectures[0].hypothesis, /换行契约/);
  assert.equal(j.tacticalDiscipline.length, 5);
  assert.equal(ls(dd), snap, 'GET 不写盘、不新增文件');
  assert.ok(bytes.equals(fs.readFileSync(path.join(dd, 'specialist_profile.json'))), 'GET 0 字节写盘');
  const h = checkArchitectureHealth(REPO);
  assert.deepEqual(h, { ok: true, reverseDeps: [], orphans: [], fakeWired: [] }, JSON.stringify(h));
});
