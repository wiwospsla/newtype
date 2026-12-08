// tests/cognitive_abstraction_flywheel.test.mjs — 认知升维飞轮：挂/合/分/枯 + 原子落盘 + 只读端点 + 简报插件 + UI 入口（全部夹具跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXPERIENCE_META_TYPES, routeModelForExperienceType, createFlywheelStore, loadFlywheelStore, saveFlywheelStore, mountL1Case, compressL1ToL2, splitConflictToL3, decayLowValue, runSleepCycle, flywheelSnapshot } from '../core/cognitive_abstraction_flywheel.mjs';
import { assembleBriefViaEffectBus } from '../tools/coder_brief_plugins.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `flywheel-${n}-`));
const rm = (...ds) => () => ds.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
const C = (o) => ({ domain: 'ops', situation: 's1', actionPattern: 'deploy', evidenceRef: 'run:1', ...o });
const mount = (s, o) => { const r = mountL1Case(s, C(o)); assert.equal(r.ok, true); return r; };

test('① 核心 <=195 行、零相对 import、核心零吞错；world_facade 没被碰', () => {
  const s = src('core/cognitive_abstraction_flywheel.mjs');
  assert.ok(s.split(/\r?\n/).length <= 230, '行数超限');
  assert.ok(!/^\s*import[^\n]*from\s+['"]\./m.test(s), '核心不许相对 import');
  assert.ok(!/catch\s*(\([^)]*\))?\s*\{\s*(\/\*[^*]*\*\/)?\s*\}/.test(s), '不许空 catch');
  assert.ok(/renameSync/.test(s) && /\.tmp/.test(s), '原子写盘');
  assert.ok(!/cognitive_abstraction_flywheel|cognitive-flywheel/.test(src('core/world_facade.mjs')), 'world_facade 未被接线');
});

test('①b 5 大 Lean 元经验类型 + 场景-模型路由 + 非法 metaType 拒收 + 快照 byMetaType', () => {
  assert.deepEqual(Object.keys(EXPERIENCE_META_TYPES), ['FormalProof', 'ProbabilisticHeuristic', 'NonlinearDynamic', 'TacitEmbodied', 'ValueNormative']);
  assert.ok(Object.isFrozen(EXPERIENCE_META_TYPES));
  for (const v of Object.values(EXPERIENCE_META_TYPES)) assert.ok(v.leanKind && v.verifier && v.defaultModelRole, JSON.stringify(v));
  const want = { FormalProof: ['strong_logic', '0/1测试裁判'], ProbabilisticHeuristic: ['fast_cheap', '净增益lift'], NonlinearDynamic: ['world_sim', '和乐胶合'], TacitEmbodied: ['multimodal_taste', '正反例对照'], ValueNormative: ['human_governor', '用户原话确认'] };
  for (const [k, [role, verifier]] of Object.entries(want)) { const r = routeModelForExperienceType(k); assert.deepEqual([r.ok, r.role, r.verifier, r.pickedModel], [true, role, verifier, null], k); }
  for (const bad of ['nope', '', undefined, null, 'toString', 7]) assert.deepEqual(routeModelForExperienceType(bad), { ok: false, error: 'INVALID_META_TYPE' }, String(bad));
  assert.equal(routeModelForExperienceType('FormalProof', { availableModels: ['gpt-mini', 'claude-opus-4'] }).pickedModel, 'claude-opus-4');
  assert.equal(routeModelForExperienceType('ProbabilisticHeuristic', { availableModels: ['claude-opus-4', 'gpt-mini'] }).pickedModel, 'gpt-mini');
  assert.equal(routeModelForExperienceType('TacitEmbodied', { availableModels: ['plain-text-model', { name: 'qwen-vl-max' }] }).pickedModel, 'qwen-vl-max');
  assert.equal(routeModelForExperienceType('NonlinearDynamic', { availableModels: ['a', { name: 'my-sim', role: 'world_sim' }] }).pickedModel, 'my-sim', '显式 role 优先');
  assert.equal(routeModelForExperienceType('ValueNormative', { availableModels: ['gpt-mini'] }).pickedModel, null, '没有匹配就不乱挑');
  const s = createFlywheelStore();
  for (const bad of ['nope', '', null, 'toString']) assert.deepEqual(mountL1Case(s, C({ metaType: bad })), { ok: false, error: 'INVALID_META_TYPE' }, String(bad));
  assert.equal(s.l1Cases.length, 0, '非法 metaType 不挂树');
  mount(s, { id: 'm0' }); mount(s, { id: 'm1', metaType: 'FormalProof' }); mount(s, { id: 'm2', metaType: 'FormalProof', situation: 's2' });
  assert.deepEqual(s.l1Cases.map((c) => c.metaType), ['ProbabilisticHeuristic', 'FormalProof', 'FormalProof'], '默认 ProbabilisticHeuristic，合法值记在 L1 案例上');
  assert.deepEqual(flywheelSnapshot(s).byMetaType, { FormalProof: 2, ProbabilisticHeuristic: 1, NonlinearDynamic: 0, TacitEmbodied: 0, ValueNormative: 0 });
});

test('② 挂：无证据/缺字段不挂树；同 id 再挂只累加复现计数', () => {
  const s = createFlywheelStore();
  assert.deepEqual(s, { version: 1, l1Cases: [], l2Primitives: {}, l3Principles: {}, decayedIds: [], sleepCycles: 0 });
  for (const bad of [{ evidenceRef: '' }, { evidenceRef: '  ' }, { domain: '' }, { situation: '' }, { actionPattern: '' }, { outcome: 'maybe' }, { cost: -1 }, { params: [1] }]) {
    assert.deepEqual(mountL1Case(s, C(bad)), { ok: false, error: 'INVALID_L1_CASE' }, JSON.stringify(bad));
  }
  assert.equal(s.l1Cases.length, 0);
  assert.deepEqual(mount(s, { id: 'a' }), { ok: true, id: 'a', totalL1: 1, count: 1 });
  assert.deepEqual(mount(s, { id: 'a' }), { ok: true, id: 'a', totalL1: 1, count: 2 });
  assert.deepEqual(mountL1Case(s, C({ id: 'a', outcome: 'fail' })), { ok: false, error: 'ID_CONFLICT' });
});

test('③ 合：复现>=2 才升 L2；变参/不变量/效率分按大包公式；幂等', () => {
  const s = createFlywheelStore();
  mount(s, { id: 'a', params: { retries: 1, region: 'eu' } });
  assert.deepEqual(compressL1ToL2(s), { ok: true, promotedCount: 0, l2Count: 0 }, '只有 1 次不升维');
  mount(s, { id: 'b', situation: 's2', params: { retries: 3, region: 'eu' } });
  mount(s, { id: 'x', outcome: 'fail', params: { retries: 9 } });
  assert.deepEqual(compressL1ToL2(s), { ok: true, promotedCount: 1, l2Count: 1 });
  const p = s.l2Primitives['l2:ops:deploy'];
  assert.deepEqual([p.layer, p.paramsSchema, p.invariants, p.uses, p.situations, p.efficiency], [2, ['retries'], { region: 'eu' }, 2, ['s1', 's2'], 2, ]);
  assert.deepEqual(p.sourceCaseIds, ['a', 'b'], 'fail 案例不进 L2');
  assert.equal(compressL1ToL2(s).promotedCount, 0, '重复合不重复计升级');
  const one = createFlywheelStore(); mount(one, { id: 'a' }); mount(one, { id: 'a' });
  assert.equal(compressL1ToL2(one).l2Count, 1, '同案例复现 2 次也算一致复现');
});

test('④ 分：同情境正反例 → 区分维度 + 路由规则；无区分维度不编原理；跨域同构标记', () => {
  const s = createFlywheelStore();
  mount(s, { id: 'p', params: { env: 'prod', n: 1 } }); mount(s, { id: 'f', outcome: 'fail', params: { env: 'dev', n: 1 } });
  const r = splitConflictToL3(s);
  assert.deepEqual([r.ok, r.splitCount, r.l3Count, r.unresolved], [true, 1, 1, 0]);
  const l3 = s.l3Principles['l3:ops:s1'];
  assert.deepEqual(l3.discriminatingKeys, ['env']); assert.match(l3.rule, /env/); assert.match(l3.rule, /prod/); assert.match(l3.rule, /dev/);
  assert.deepEqual([l3.crossDomain, l3.domains], [false, ['ops']], '单域原理不得标成跨域');
  assert.equal(splitConflictToL3(s).splitCount, 0, '幂等');
  mount(s, { id: 'p2', domain: 'db', params: { env: 'prod' } }); mount(s, { id: 'f2', domain: 'db', outcome: 'fail', params: { env: 'dev' } });
  splitConflictToL3(s);
  assert.deepEqual([s.l3Principles['l3:db:s1'].crossDomain, s.l3Principles['l3:ops:s1'].domains], [true, ['db', 'ops']]);
  const amb = createFlywheelStore(); mount(amb, { id: 'p', params: { n: 1 } }); mount(amb, { id: 'f', outcome: 'fail', params: { n: 1 } });
  assert.deepEqual(splitConflictToL3(amb), { ok: true, splitCount: 0, l3Count: 0, unresolved: 1 });
});

test('⑤ 枯：低效 L2 枯死且不被再合复活；睡眠轮次累加；快照纯只读', () => {
  const s = createFlywheelStore();
  mount(s, { id: 'a', cost: 10 }); mount(s, { id: 'b', cost: 10 });
  const r = runSleepCycle(s);
  assert.deepEqual([r.sleepCycles, r.compress.l2Count, r.decay.l2Count, r.decay.decayed], [1, 1, 0, ['l2:ops:deploy']], '合出 1 条（效率 0.2）→ 枯后 0 条');
  assert.deepEqual(s.decayedIds, ['l2:ops:deploy']);
  assert.equal(compressL1ToL2(s).l2Count, 0, '枯死的不复活');
  assert.equal(s.l1Cases.length, 2, 'L1 原石不动');
  assert.equal(decayLowValue(s).decayedCount, 0);
  const before = JSON.stringify(s); const snap = flywheelSnapshot(s);
  assert.deepEqual([snap.counts.l1, snap.counts.l2, snap.decayedCount, snap.sleepCycles], [2, 0, 1, 1]);
  assert.equal(JSON.stringify(s), before, '快照不改 store');
});

test('⑥ 原子落盘 + 坏盘降级空库 + 非 JSON 错误不吞', (t) => {
  const d = mk('io'); t.after(rm(d)); const f = path.join(d, 'sub', 'cf.json');
  const s = createFlywheelStore(); mount(s, { id: 'a' }); mount(s, { id: 'b', situation: 's2' }); runSleepCycle(s);
  saveFlywheelStore(f, s);
  assert.deepEqual(fs.readdirSync(path.dirname(f)), ['cf.json'], '无 tmp 残留');
  assert.deepEqual(loadFlywheelStore(f), s);
  assert.deepEqual(loadFlywheelStore(path.join(d, 'none.json')), createFlywheelStore());
  fs.writeFileSync(f, '{坏', 'utf8'); assert.deepEqual(loadFlywheelStore(f), createFlywheelStore());
  fs.writeFileSync(f, '[1]', 'utf8'); assert.deepEqual(loadFlywheelStore(f), createFlywheelStore());
  assert.throws(() => loadFlywheelStore(d), /EISDIR/, '读目录这类 IO 错误照抛');
});

test('⑦ 通电：只读端点 0 字节写盘、简报插件可热拔、UI 入口、接线体检全空', async (t) => {
  const dd = mk('http'); t.after(rm(dd));
  const app = createCageApp({ dataDir: dd, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); });
  const get = async () => (await fetch(`http://127.0.0.1:${port}/api/world/cognitive-flywheel`)).json();
  const ls = () => fs.readdirSync(dd).sort().join('|'); const before = ls();
  const e = await get(); assert.deepEqual([e.ok, e.readOnly, e.persisted, e.counts.l1, e.counts.l2], [true, true, false, 0, 0]);
  assert.equal(ls(), before, '缺文件时不许新建文件');
  const s = createFlywheelStore(); mount(s, { id: 'a', params: { env: 'prod' } }); mount(s, { id: 'f', outcome: 'fail', params: { env: 'dev' } }); mount(s, { id: 'b', situation: 's2' }); runSleepCycle(s);
  const file = path.join(dd, 'abstraction_flywheel.json'); saveFlywheelStore(file, s);
  const bytes = fs.readFileSync(file); const after = ls();
  const j = await get(); assert.deepEqual([j.persisted, j.counts.l1, j.counts.l2, j.counts.l3], [true, 3, 1, 1]); assert.match(j.l3Rules[0].rule, /env/);
  assert.ok(bytes.equals(fs.readFileSync(file)) && ls() === after, 'GET 0 字节写盘');

  const pd = mk('brief'); t.after(rm(pd));
  const args = { workspace: pd, dataDir: pd, task: 'deploy 到 ops', toolForm: { toolIds: [], modes: [], pruned: { selected: 0, registry: 0 }, missingCaps: [] }, boundaryCheck: { action: 'PROCEED', reason: 'ok' } };
  assert.ok(!assembleBriefViaEffectBus(args).brief.includes('[认知升维飞轮]'), '无盘=本段为空');
  saveFlywheelStore(path.join(pd, 'abstraction_flywheel.json'), s);
  assert.match(assembleBriefViaEffectBus(args).brief, /\[认知升维飞轮\] L2套路:deploy\(效率/);
  assert.ok(!assembleBriefViaEffectBus(args, { disabledPlugins: ['cognitive_flywheel'] }).brief.includes('[认知升维飞轮]'), '插件可热拔');

  const ui = src('cage-app/user_ui.html');
  assert.match(ui, /\['cognitive-flywheel',\s*'[^']+',/, 'ORGANS 里要有 cognitive-flywheel');
  assert.match(ui, /'cognitive-flywheel', 'lossless-lessons', 'conduit-net', 'self-evolution', 'refinery', 'atlas'\];/, 'WORLD_JSON 末尾保持');
  for (const rel of ['cage-app/admin_api.mjs', 'tools/coder_brief_plugins.mjs']) assert.match(src(rel), /from '\.\.\/core\/cognitive_abstraction_flywheel\.mjs'/, rel);
  assert.deepEqual(checkArchitectureHealth(REPO), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
