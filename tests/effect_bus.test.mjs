// tests/effect_bus.test.mjs — 统一类型效应总线：契约 / 排空 / DEAD_OUTPUT 曝光 / 真焊进 caged_coder 与 admin_api（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EFFECT_KINDS, createEffectBus, emitEffects, drainBriefEffects, drainStepEffects, drainTelemetryEffects, busAuditReport } from '../core/effect_bus.mjs';
import { runCagedCodingTask } from '../tools/caged_coder.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `eb-${p}-`));
const brief = (section, text, priority) => ({ kind: 'INJECT_BRIEF', section, text, priority });

test('① effect_bus.mjs <=140 行、零相对 import；world_facade 未被改动；三处静态接线', () => {
  const src = read('core/effect_bus.mjs');
  assert.ok(src.split('\n').length <= 140, `行数 ${src.split('\n').length}`);
  assert.ok(!/^\s*import\s/m.test(src), '核心不许有任何 import（相对/npm 都不行）');
  assert.equal(read('core/world_facade.mjs').split('\n').length, 212, 'world_facade.mjs 行数应保持 212');
  assert.ok(!/effect_bus/.test(read('core/world_facade.mjs')));
  for (const f of ['tools/caged_coder.mjs', 'cage-app/admin_api.mjs']) assert.match(read(f), /^import \{[^}]*\} from '\.\.\/core\/effect_bus\.mjs';/m, `${f} 缺静态 import`);
  assert.deepEqual([...EFFECT_KINDS], ['INJECT_BRIEF', 'INJECT_STEP', 'BLOCK_TOOL', 'PERSIST', 'TELEMETRY']);
  assert.ok(Object.isFrozen(EFFECT_KINDS));
  const c = read('tools/caged_coder.mjs');
  assert.ok(!/jitPending|creativePending|unclogPending/.test(c), '散装 pending 变量必须清零');
  assert.equal((c.match(/return finalizeResult\(/g) || []).length, 4, '4 个任务出口都必须走 finalizeResult');
  assert.equal(c.split('\n').filter((l) => /return \{/.test(l) && /error: '(DEVIATION_NOT_CONVERGED|ALGEDONIC_HALT|max_steps_reached)'/.test(l)).length, 0, '任务出口不许再手写 return { ... }');
  const fin = c.split('\n').find((l) => l.includes('const finalizeResult ='));
  for (const f of ['effectAudit: busAuditReport(effectBus)', 'activeEffects:', 'toolStats:', 'closureGate: closureNow()', 'entrenchment:', 'dagSummary:', 'microkernel:', 'vsm:', 'cageMorph: morphNow()']) assert.ok(fin && fin.includes(f), `finalizeResult 缺 ${f}`);
});

test('② emit + drainBrief(优先级/去重/maxChars 截断/消费后不重发) + drainStep + drainTelemetry', () => {
  const bus = createEffectBus();
  assert.deepEqual(Object.keys(bus.pending), [...EFFECT_KINDS]);
  const A = 'A'.repeat(10); const B = 'B'.repeat(10); const C = 'C'.repeat(10);
  emitEffects(bus, 's1', { effects: [brief('c', C, 1), brief('a', A, 9), brief('b', B, 5), brief('a', 'dup', 3)] });
  const d = drainBriefEffects(bus, { maxChars: 22 });
  assert.equal(d.text, `${A}\n${B}`);
  assert.deepEqual(d.sections, ['a', 'b']);
  assert.equal(d.droppedCount, 2, '同 section 重复 1 条 + 超预算 1 条');
  assert.equal(drainBriefEffects(bus).text, '', '已消费不重发');
  assert.equal(bus.consumed.length, 2);

  emitEffects(bus, 's2', { effects: [{ kind: 'INJECT_STEP', section: 'x', text: 'low', priority: 1 }, { kind: 'INJECT_STEP', section: 'y', text: 'high', priority: 9 }] });
  const st = drainStepEffects(bus);
  assert.deepEqual(st.messages, ['high', 'low']);
  assert.deepEqual(st.sections, ['y', 'x']);
  assert.deepEqual(drainStepEffects(bus), { messages: [], sections: [] });

  emitEffects(bus, 's3', { effects: [{ kind: 'TELEMETRY', key: 'k', value: 1 }, { kind: 'TELEMETRY', key: 'k', value: 2, priority: 5 }, { kind: 'TELEMETRY', key: 'z', value: 'v' }] });
  assert.deepEqual(drainTelemetryEffects(bus), { k: 2, z: 'v' });
  emitEffects(bus, 's4', { effects: [{ kind: 'BLOCK_TOOL', toolNames: ['write_file'] }, { kind: 'PERSIST', key: 'f.json', value: 1 }] });
  assert.equal(bus.pending.BLOCK_TOOL.length + bus.pending.PERSIST.length, 2);

  const rep = busAuditReport(bus);
  assert.deepEqual([rep.ok, rep.unroutedCount, rep.totalEmitted], [true, 0, 11]);
  assert.equal(rep.totalConsumed, bus.consumed.length);
  assert.equal(rep.bySource.s1.emitted, 4); assert.equal(rep.bySource.s1.consumed, 2);
});

test('③ 反例：裸对象 / 未知 kind / 缺字段 / 非对象 → unrouted 当场曝光；noOp 与空输出不误报', () => {
  const bus = createEffectBus();
  emitEffects(bus, 'dead', { foo: 1 });
  emitEffects(bus, 'weird', { effects: [{ kind: 'UNKNOWN', text: 't', section: 's' }] });
  emitEffects(bus, 'thin', { effects: [{ kind: 'INJECT_STEP', section: 's' }, { kind: 'BLOCK_TOOL', toolNames: [] }, { kind: 'PERSIST' }, null] });
  emitEffects(bus, 'str', 'just a string');
  const rep = busAuditReport(bus);
  assert.equal(rep.ok, false);
  assert.equal(rep.unroutedCount, 7);
  assert.deepEqual(rep.unrouted.map((u) => u.reason), ['no_effects_field', 'unknown_kind:UNKNOWN', 'missing_section_or_text', 'missing_toolNames', 'missing_key', 'effect_not_object', 'output_not_object']);
  assert.equal(rep.unrouted[0].sourceId, 'dead');
  assert.match(rep.unrouted[0].sample, /foo/);
  assert.equal(rep.bySource.dead.rejected, 1);
  const clean = createEffectBus();
  emitEffects(clean, 'idle', { noOp: true }); emitEffects(clean, 'idle', undefined); emitEffects(clean, 'idle', {});
  assert.deepEqual([busAuditReport(clean).ok, clean.bySource.idle.noOp], [true, 1]);
  assert.equal(busAuditReport(clean).totalEmitted, 0);
});

test('④ 真跑 runCagedCodingTask：所有出口带 effectAudit 且 unroutedCount===0；GET /api/world/effect-bus 200 不写盘；接线体检全空', async (t) => {
  const ws = mk('ws'); const dd = mk('dd');
  t.after(() => { fs.rmSync(ws, { recursive: true, force: true }); fs.rmSync(dd, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(ws, 'core'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'core', 'a.mjs'), 'export const a = 1;\n');
  const reply = { choices: [{ message: { role: 'assistant', content: '只是看看' } }] };
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify(reply) });
  const green = await runCagedCodingTask({ task: '只读看一眼 core', workspace: ws, dataDir: dd, maxSteps: 4, fetchImpl });
  const bounced = await runCagedCodingTask({ task: '新建 core/never.mjs 并交付', workspace: ws, dataDir: dd, maxSteps: 3, fetchImpl });
  const FIELDS = ['effectAudit', 'activeEffects', 'toolStats', 'closureGate', 'entrenchment', 'dagSummary', 'microkernel', 'vsm', 'cageMorph'];
  for (const [name, r] of [['green', green], ['bounced', bounced]]) {
    for (const f of FIELDS) assert.ok(f in r, `${name} 出口漏字段 ${f}：${Object.keys(r).join(',')}`);
    assert.equal(r.effectAudit.unroutedCount, 0, JSON.stringify(r.effectAudit.unrouted));
    assert.equal(r.effectAudit.ok, true);
  }
  assert.equal(bounced.ok, false, '没建文件却想交卷必须如实 ok:false');

  const app = createCageApp({ dataDir: dd, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); });
  const snap = () => fs.readdirSync(dd).sort().join('|'); const before = snap();
  const res = await fetch(`http://127.0.0.1:${port}/api/world/effect-bus`);
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.deepEqual([j.readOnly, j.kinds], [true, [...EFFECT_KINDS]]);
  assert.deepEqual(j.selfCheck.drained.sections, ['demo']);
  assert.equal(j.selfCheck.audit.ok, false, '自检示例里故意放了一个裸对象，必须被曝光');
  assert.equal(j.selfCheck.audit.unrouted[0].sourceId, 'selfcheck_dead_output');
  assert.equal(snap(), before, '端点不许新增文件');

  assert.deepEqual(checkArchitectureHealth(REPO), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});

test('⑥ assembleBriefViaEffectBus：拔掉 repo_map + five_d_compass，其余插件照常，busAudit.unroutedCount===0', async (t) => {
  const { assembleBriefViaEffectBus } = await import('../tools/coder_brief_plugins.mjs');
  const ws = mk('bws'); const dd = mk('bdd');
  t.after(() => { fs.rmSync(ws, { recursive: true, force: true }); fs.rmSync(dd, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(ws, 'core'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'core', 'a.mjs'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(ws, 'core', 'b.mjs'), "import { a } from './a.mjs';\nexport const b = a;\n");
  const toolForm = { toolIds: ['read_file'], modes: ['builder'], pruned: { selected: 1, registry: 5 }, missingCaps: [] };
  const args = { workspace: ws, dataDir: dd, task: '读一下 core', brief0: '聚焦窗正文', toolForm, boundaryCheck: { action: 'PROCEED', reason: 'ok' }, calibLine: '' };
  const full = assembleBriefViaEffectBus(args);
  assert.ok(full.injectedBriefSections.includes('结构依赖图·RepoMap') && full.injectedBriefSections.includes('五维定位罗盘'), `全量应含两段：${full.injectedBriefSections}`);
  const cut = assembleBriefViaEffectBus(args, { disabledPlugins: ['repo_map', 'five_d_compass'] });
  assert.ok(!cut.injectedBriefSections.includes('结构依赖图·RepoMap') && !cut.injectedBriefSections.includes('五维定位罗盘'), '被拔插件不得出现');
  for (const s of ['工程师聚焦窗', '世界模型·地图', '边界自检', '最小工具形态']) assert.ok(cut.injectedBriefSections.includes(s), `其余插件应照常：缺 ${s}`);
  assert.equal(cut.busAudit.unroutedCount, 0, JSON.stringify(cut.busAudit.unrouted));
  assert.equal(full.busAudit.unroutedCount, 0);
  assert.ok(cut.brief.includes('聚焦窗正文') && !cut.brief.includes('[五维定位罗盘]'));
});

test('⑤ 空串 / 纯空白的 section、text、key、toolNames 一律拒收进 unrouted（不得混进队列）', () => {
  const bus = createEffectBus();
  const r = emitEffects(bus, 'blank', { effects: [
    { kind: 'INJECT_BRIEF', section: '', text: 'x' },
    { kind: 'INJECT_BRIEF', section: 's', text: '   ' },
    { kind: 'INJECT_STEP', section: ' \t', text: 'x' },
    { kind: 'BLOCK_TOOL', toolNames: ['write_file', ''] },
    { kind: 'PERSIST', key: '' },
    { kind: 'TELEMETRY', key: '  ', value: 1 },
  ] });
  assert.deepEqual(r, { accepted: 0, rejected: 6 });
  assert.equal(Object.values(bus.pending).reduce((n, q) => n + q.length, 0), 0, '空白效应不许进 pending');
  assert.equal(busAuditReport(bus).unroutedCount, 6);
  assert.equal(bus.bySource.blank.emitted, 0);
});

test('busAuditReport：emitted>0 且 consumed==0 且有 pending 时 unconsumedWarning=true，并透出 pendingCount', () => {
  const bus = createEffectBus();
  emitEffects(bus, 'src', { effects: [{ kind: 'INJECT_STEP', section: 's', text: 'hi' }] });
  const rep = busAuditReport(bus);
  assert.equal(rep.pendingCount, 1); assert.equal(rep.unconsumedWarning, true);
  drainStepEffects(bus);
  const after = busAuditReport(bus);
  assert.equal(after.pendingCount, 0); assert.equal(after.unconsumedWarning, undefined);
});
