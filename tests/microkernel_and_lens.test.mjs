// tests/microkernel_and_lens.test.mjs — 微内核黑板 / Cambria Schema Lens / 真通电（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMicrokernelBoard, registerKnowledgeSource, recordSituationDelta, attachToolToPotential, tickOpportunisticSchedule, trajectorySnapshot, microkernelSelfCheck, MICROKERNEL_CONTRACT } from '../core/microkernel_board.mjs';
import { applySchemaLens } from '../core/portable_sync.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `mk-${n}-`));
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const FLOWS = ['thinking', 'experience', 'learning', 'metacog', 'proactivity'];

test('① microkernel_board <= 175 行、零 import；portable_sync <= 170 行；world_facade 未塞新核；两个真实入口静态 import 黑板', () => {
  const s = src('core/microkernel_board.mjs');
  assert.ok(s.split('\n').length <= 175, `${s.split('\n').length} 行`);
  assert.ok(!/(?:^|\n)\s*import\b|\bimport\s*\(|\brequire\s*\(/.test(s), '零 import（连 node: 内置也不要）');
  assert.ok(src('core/portable_sync.mjs').split('\n').length <= 170, 'portable_sync 超 170 行');
  const f = src('core/world_facade.mjs');
  assert.ok(f.split('\n').length <= 220 && !/microkernel/.test(f), 'world_facade 不许膨胀、不许塞黑板');
  for (const rel of ['tools/caged_coder.mjs', 'cage-app/admin_api.mjs']) assert.match(src(rel), /^import \{[^}]*\} from '\.\.\/core\/microkernel_board\.mjs';$/m, `${rel} 缺黑板静态 import`);
  assert.deepEqual([MICROKERNEL_CONTRACT.phases, MICROKERNEL_CONTRACT.facets, MICROKERNEL_CONTRACT.flows], [['pre', 'in', 'post'], ['env', 'self', 'risk', 'user'], FLOWS]);
});

test('② 全周期黑板 pre -> in -> post：分面独立更新、势差入走势、势图与工具互促成经验（缺 verbatimRef 拒收、无下降记无效）', () => {
  const b = createMicrokernelBoard('  交付 a.mjs  ');
  assert.deepEqual([b.goal, b.phase, b.deltas, b.sources, b.ineffective], ['交付 a.mjs', 'pre', [], [], []]);
  assert.deepEqual(Object.keys(b.trajectories), FLOWS); assert.deepEqual(Object.keys(b.cognition), ['env', 'self', 'risk', 'user']);
  const d1 = recordSituationDelta(b, { phase: 'pre', signal: 'start', prevMag: 3, nextMag: 3, cognitionPatch: { env: { missing: ['a'] }, user: { want: 'x' } }, verbatimRef: 'u#1' });
  assert.deepEqual([d1.ok, d1.delta.potentialDrop, d1.delta.change, d1.phase], [true, 0, '3 -> 3', 'pre']);
  recordSituationDelta(b, { phase: 'in', signal: 'wrote', prevMag: 3, nextMag: 1, cognitionPatch: { risk: { failed: true }, env: { extra: 1 }, bogus: { z: 1 } }, verbatimRef: 'u#2' });
  assert.deepEqual(b.cognition.env, { missing: ['a'], extra: 1 }, '同分面合并不覆盖其它键');
  assert.deepEqual([b.cognition.user, b.cognition.risk, b.cognition.self], [{ want: 'x' }, { failed: true }, {}], '没点名的分面纹丝不动，未知分面不收');
  assert.deepEqual([b.phase, b.deltas.at(-1).potentialDrop, b.deltas.at(-1).verbatimRef], ['in', 2, 'u#2']);
  assert.deepEqual(b.trajectories.learning.map((p) => p.v), [0, 2], '学习走势 = 累计势降');
  assert.deepEqual(b.trajectories.thinking.map((p) => p.v), [3, 1]); assert.deepEqual(b.trajectories.metacog.map((p) => p.v), [2, 3], '已觉察分面数');
  assert.equal(recordSituationDelta(b, { phase: 'nope', signal: 's', prevMag: 1, nextMag: 2 }).phase, 'in', '非法 phase 不改阶段');
  assert.equal(b.deltas.at(-1).potentialDrop, -1, '势差可为负（越做越偏）');
  assert.deepEqual(attachToolToPotential(b, { potentialType: 'dev', toolId: 'write_file', beforeMag: 3, afterMag: 1 }), { ok: false, error: 'MISSING_VERBATIM_REF' });
  assert.deepEqual(attachToolToPotential(b, { potentialType: 'dev', toolId: 'write_file', beforeMag: 3, afterMag: 1, verbatimRef: '  ' }), { ok: false, error: 'MISSING_VERBATIM_REF' });
  assert.equal(b.trajectories.experience.length, 0, '拒收不留痕');
  const ok = attachToolToPotential(b, { potentialType: 'dev', toolId: 'write_file', beforeMag: 3, afterMag: 1, verbatimRef: 'msg#9' });
  assert.deepEqual([ok.ok, ok.effective, ok.drop, ok.experience.verbatimRef], [true, true, 2, 'msg#9']);
  assert.deepEqual([b.trajectories.experience.length, b.trajectories.proactivity.length, b.trajectories.experience[0].v], [1, 1, 2], '经验与主动性两条流同时推进');
  for (const [be, af] of [[2, 2], [1, 3]]) { const r = attachToolToPotential(b, { potentialType: 'dev', toolId: 'edit_file', beforeMag: be, afterMag: af, verbatimRef: 'msg#10' }); assert.deepEqual([r.ok, r.effective, r.experience], [true, false, null]); }
  assert.deepEqual([b.ineffective.length, b.ineffective[1].drop, b.trajectories.experience.length], [2, -2, 1], '无下降只记无效挂接，不沉淀经验');
  assert.deepEqual(attachToolToPotential(b, { potentialType: '', toolId: 't', beforeMag: 2, afterMag: 1, verbatimRef: 'r' }), { ok: false, error: 'MISSING_POTENTIAL_OR_TOOL' });
  recordSituationDelta(b, { phase: 'post', signal: 'done', prevMag: 1, nextMag: 0, cognitionPatch: {}, verbatimRef: 'u#3' });
  const snap = trajectorySnapshot(b, { tail: 2 });
  assert.deepEqual([snap.phase, snap.deltaCount, snap.ineffectiveCount, snap.flows.learning.trend, snap.flows.thinking.trend, snap.flows.learning.last.length], ['post', 4, 2, 'up', 'down', 2]);
  assert.deepEqual(Object.keys(snap.flows), FLOWS);
});

test('③ BB1 机会主义调度：只跑 canTrigger===true 的高紧迫度能力、按 urgency 降序取前 maxSelect；未举手 0 执行；单个抛错不拖垮其余', () => {
  const b = createMicrokernelBoard('g'); const ran = [];
  const reg = (id, can, u, run = () => { ran.push(id); return `${id}!`; }, circle = 'env') => registerKnowledgeSource(b, { id, circle, canTrigger: can, urgency: () => u, run });
  assert.deepEqual(registerKnowledgeSource(b, { id: '', canTrigger: () => true, run: () => 1 }), { ok: false, error: 'BAD_SOURCE' });
  assert.deepEqual(registerKnowledgeSource(b, { id: 'x', run: () => 1 }), { ok: false, error: 'BAD_SOURCE' });
  reg('low', () => true, 0.2); reg('high', () => true, 0.9); reg('mid', () => true, 0.5); reg('quiet', () => false, 1); reg('truthy', () => 1, 1);
  reg('boom', () => true, 0.95, () => { throw new Error('炸了'); }, 'risk');
  reg('badPredicate', () => { throw new Error('谓词炸'); }, 1);
  const t = tickOpportunisticSchedule(b, { maxSelect: 3 });
  assert.deepEqual(t.triggeredIds, ['boom', 'high', 'mid'], '按紧迫度降序取前 3；quiet / truthy(非严格 true) / 谓词抛错者不举手');
  assert.deepEqual(ran, ['high', 'mid'], '未触发的 0 执行，boom 抛错没拖垮 high/mid');
  assert.deepEqual(t.results.map((r) => [r.id, r.ok]), [['boom', false], ['high', true], ['mid', true]]);
  assert.match(t.results[0].error, /炸了/);
  assert.deepEqual([t.ok, t.phase, t.skippedIds.sort()], [true, 'pre', ['badPredicate', 'low', 'quiet', 'truthy']]);
  assert.equal(b.cognition.env.high, 'high!', '结果写回对应分面'); assert.equal('quiet' in b.cognition.env, false);
  assert.deepEqual(tickOpportunisticSchedule(b, { maxSelect: 0 }).triggeredIds, []);
  assert.equal(tickOpportunisticSchedule(b).triggeredIds.length, 3, '默认 maxSelect=3');
  assert.deepEqual(tickOpportunisticSchedule(createMicrokernelBoard('empty')).triggeredIds, []);
  reg('high', () => true, 0.1);
  assert.equal(b.sources.filter((s) => s.id === 'high').length, 1, '同 id 重注册 = 替换');
  const tie = createMicrokernelBoard('t'); for (const id of ['b', 'a']) registerKnowledgeSource(tie, { id, canTrigger: () => true, urgency: () => 1, run: () => id });
  assert.deepEqual(tickOpportunisticSchedule(tie).triggeredIds, ['a', 'b'], '同紧迫度按 id 稳定排序');
  const dflt = createMicrokernelBoard('d'); registerKnowledgeSource(dflt, { id: 'n', circle: '不存在', canTrigger: () => true, run: () => 7 });
  assert.equal(tickOpportunisticSchedule(dflt).results[0].value, 7); assert.equal(dflt.cognition.env.n, 7, '未知 circle 落 env');
});

test('④ Cambria applySchemaLens：rename/addDefault 正向 + 逆向双向无损往返，不篡改原对象', () => {
  const v1 = { name: 'a', size: 3, tags: ['x'] };
  const ops = [{ op: 'rename', from: 'name', to: 'title' }, { op: 'addDefault', field: 'lang', value: 'zh' }, { op: 'rename', from: 'title', to: 'label' }];
  const frozen = JSON.stringify(v1);
  const v2 = applySchemaLens(v1, ops);
  assert.deepEqual(v2, { size: 3, tags: ['x'], lang: 'zh', label: 'a' }); assert.equal(JSON.stringify(v1), frozen, '不改原输入');
  v2.tags.push('y'); assert.deepEqual(v1.tags, ['x'], '深拷贝：改结果不连累原对象');
  assert.deepEqual(applySchemaLens(applySchemaLens(v1, ops), ops, 'backward'), v1, 'forward -> backward 无损还原');
  assert.deepEqual(applySchemaLens({ title: 'z', lang: 'zh' }, [{ op: 'rename', from: 'name', to: 'title' }, { op: 'addDefault', field: 'lang', value: 'zh' }], 'backward'), { name: 'z' }, '旧版文档逆向：反向 rename 且去掉默认字段');
  assert.deepEqual(applySchemaLens({ lang: 'en' }, [{ op: 'addDefault', field: 'lang', value: 'zh' }]), { lang: 'en' }, 'addDefault 不覆盖已有值');
  assert.deepEqual(applySchemaLens({ lang: 'en' }, [{ op: 'addDefault', field: 'lang', value: 'zh' }], 'backward'), { lang: 'en' }, '逆向只删值恰为默认的字段，用户真值不丢');
  assert.deepEqual(applySchemaLens({ a: 1, b: 2 }, [{ op: 'rename', from: 'a', to: 'b' }]), { a: 1, b: 2 }, 'rename 目标已存在：不覆盖，原样跳过');
  assert.deepEqual(applySchemaLens({ a: 1 }, [{ op: 'rename', from: 'zz', to: 'q' }, { op: 'rename', from: 'a', to: 'a' }, null, 5, { op: 'unknown' }]), { a: 1 }, '缺字段/同名/脏 op 一律安静跳过');
  assert.deepEqual(applySchemaLens(null, 'bad'), {}); assert.deepEqual(applySchemaLens({ k: 1 }), { k: 1 });
  const evil = applySchemaLens({}, [{ op: 'addDefault', field: '__proto__', value: { polluted: 1 } }]);
  assert.equal(({}).polluted, undefined); assert.equal(Object.getPrototypeOf(evil), Object.prototype, '__proto__ 不被污染');
});

test('⑤ GET /api/world/microkernel 免口令只读可调且不写 dataDir；演示三阶段按举手触发；真实仓库体检 ok 全空', async (t) => {
  const dir = tmp('api'); const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const before = fs.readdirSync(dir).sort().join(',');
  const j = await getJson(port, '/api/world/microkernel');
  assert.equal(j.status, 200); assert.deepEqual([j.json.ok, j.json.readOnly], [true, true], JSON.stringify(j.json).slice(0, 400));
  assert.deepEqual(j.json.contract, JSON.parse(JSON.stringify(MICROKERNEL_CONTRACT)));
  assert.deepEqual(j.json.ticks.map((x) => x.phase), ['pre', 'in', 'post']);
  assert.deepEqual(j.json.ticks[0].triggeredIds, ['state_compiler'], '事先：只有缺口举手');
  assert.deepEqual(j.json.ticks[1].triggeredIds, ['vigil', 'state_compiler'], '事中：失败后 vigil 紧迫度更高排前');
  assert.deepEqual(j.json.ticks[2].triggeredIds, ['niche'], '事后：缺口清零、失败解除，只剩 niche（情景变化 >1 条）举手复盘');
  assert.deepEqual(j.json.ticks[2].skippedIds, ['vigil', 'state_compiler'], '没举手的 0 执行');
  assert.equal(j.json.rejected, 'MISSING_VERBATIM_REF'); assert.equal(j.json.experience.drop, 2);
  assert.deepEqual(Object.keys(j.json.snapshot.flows), FLOWS);
  assert.deepEqual(j.json, JSON.parse(JSON.stringify({ readOnly: true, contract: MICROKERNEL_CONTRACT, ...microkernelSelfCheck() })), '与内存自检同口径');
  assert.equal(fs.readdirSync(dir).sort().join(','), before, '只读：不新增文件');
  const DONE = { ok: true, reverseDeps: [], orphans: [], fakeWired: [] };
  assert.deepEqual(checkArchitectureHealth(root), DONE); assert.deepEqual(checkArchitectureHealth(root), DONE);
});

test('microkernel 原型污染键：patchFacets 与 registerKnowledgeSource 拦截 __proto__/constructor/prototype', async () => {
  const m = await import('../core/microkernel_board.mjs');
  const b = m.createMicrokernelBoard();
  const patch = JSON.parse('{"env":{"__proto__":{"polluted":1},"constructor":"x","prototype":"y","ok":1}}');
  m.recordSituationDelta(b, { phase: 'act', signal: 's', prevMag: 1, nextMag: 0, cognitionPatch: patch });
  assert.equal({}.polluted, undefined);
  assert.equal(Object.hasOwn(b.cognition.env, 'constructor'), false);
  assert.equal(Object.hasOwn(b.cognition.env, 'prototype'), false);
  assert.equal(b.cognition.env.ok, 1);
  for (const id of ['__proto__', 'constructor', 'prototype']) assert.equal(m.registerKnowledgeSource(b, { id, canTrigger: () => true, run: () => 1 }).ok, false);
});
