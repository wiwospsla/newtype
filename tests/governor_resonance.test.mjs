// tests/governor_resonance.test.mjs — 统御官 ART 双向神经回路共振：自下而上词元激活 × 自上而下核对；失配熔断防污染；经 effect_bus 真通电（夹具全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resonateUserWithExperiences as R, dispatchDownstreamCommand } from '../core/mediator_governor.mjs';
import { assembleBriefViaEffectBus } from '../tools/coder_brief_plugins.mjs';
import { saveAttentionBank } from '../core/niche_restructurer.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `govres-${n}-`));
const rm = (...ds) => () => ds.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
const TASK = 'fix bridge buckling check before deploy';
const exp = (o = {}) => ({ id: 'e1', cue: 'bridge', text: 'bridge buckling check requires tests before deploy', sti: 3, ...o });

test('① core/mediator_governor.mjs <= 190 行、零相对 import、零吞错；world_facade 未被改动；旧导出仍在', () => {
  const s = src('core/mediator_governor.mjs'); const n = s.split(/\r?\n/).length;
  assert.ok(n <= 190, `${n} 行`);
  assert.ok(!/from\s+['"]\./.test(s) && !/import\(/.test(s), '零相对 import');
  assert.ok(!/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(s), '核心不许空 catch 吞错');
  assert.ok(!/mediator_governor|resonat/i.test(src('core/world_facade.mjs')), 'world_facade 未被接线');
  assert.match(src('tools/coder_brief_plugins.mjs'), /^import \{ resonateUserWithExperiences \} from '\.\.\/core\/mediator_governor\.mjs';$/m);
  assert.equal(dispatchDownstreamCommand('先改 A，然后改 B 并跑测试').ok, true);
});

test('② 真共振命中：自然语言与有效经验锁频；降序 + maxResonant；vigilance 边界含等号；无词元重合绝不共振', () => {
  const r = R(TASK, { experiences: [exp()] });
  assert.deepEqual([r.ok, r.vigilance, r.resonantCircuits.length, r.mismatchResets.length, r.allocateNewCircuit, r.followUpQuestion], [true, 0.45, 1, 0, false, null]);
  const c = r.resonantCircuits[0];
  assert.deepEqual([c.id, c.resonanceScore, c.text], ['e1', 0.833, 'bridge buckling check requires tests before deploy']);
  assert.match(c.whyMatched, /bottomUp=0\.833.*topDown=1/);
  assert.match(r.circuitDirective, /锁频 1 条回路：e1/);
  assert.equal(R('cue only', { experiences: [{ id: 'k', cue: 'cue only' }] }).resonantCircuits[0].text, 'cue only', '无 text 退回 cue');
  const mix = [exp({ id: 'low', text: 'alpha qq' }), exp({ id: 'high', text: 'alpha bravo' }), exp({ id: 'mid', text: 'alpha bravo', sti: 9 })].map((e) => ({ ...e, cue: '' }));
  assert.deepEqual(R('alpha bravo', { experiences: mix, maxResonant: 2 }).resonantCircuits.map((x) => x.id), ['mid', 'high'], '分数降序、同分 sti 高者在前');
  assert.deepEqual(R('alpha bravo', { experiences: mix, maxResonant: 1 }).resonantCircuits.map((x) => x.id), ['mid']);
  const five = Array.from({ length: 5 }, (_, i) => exp({ id: `x${i}`, text: 'alpha bravo', cue: '' }));
  assert.equal(R('alpha bravo', { experiences: five }).resonantCircuits.length, 4, 'maxResonant 默认 4');
  assert.equal(R('alpha bravo', { experiences: five, maxResonant: 0 }).resonantCircuits.length, 4, '非法 maxResonant 回默认');
  assert.equal(R('alpha bravo', { experiences: [exp({ text: 'alpha bravo', cue: '' })], vigilance: 1 }).resonantCircuits.length, 1, 'score === vigilance 算共振');
  assert.equal(R('alpha bravo', { experiences: [exp({ text: 'alpha qq', cue: '' })], vigilance: 0.5 }).resonantCircuits.length, 1, '0.5 >= 0.5');
  assert.equal(R('alpha bravo', { experiences: [exp({ text: 'alpha qq', cue: '' })], vigilance: 0.501 }).resonantCircuits.length, 0);
  assert.equal(R('x', { vigilance: 5 }).vigilance, 0.45, '非法 vigilance 回默认');
  assert.equal(R('x', { vigilance: -0.1 }).vigilance, 0.45);
  assert.equal(R('x', { vigilance: 0 }).vigilance, 0, 'vigilance=0 合法');
  assert.equal(R('alpha bravo', { experiences: [exp({ text: 'zzz yyy', cue: '' })], vigilance: 0 }).resonantCircuits.length, 0, 'bottomUp=0 即使警戒为 0 也不共振');
  assert.deepEqual(R('alpha bravo', { experiences: [null, 'x', 7, { text: 'alpha bravo' }] }).resonantCircuits.map((x) => x.id), ['exp#3'], '脏条目跳过、缺 id 用 exp#序号');
});

test('③ 失配重置防污染：POLLUTANT / 撞红线 / 跨域 SCOPE_MISMATCH 必进 mismatchResets，绝不进 resonantCircuits', () => {
  const pol = R(TASK, { experiences: [exp({ causalGrade: 'POLLUTANT' })] });
  assert.deepEqual([pol.resonantCircuits.length, pol.mismatchResets[0].id, pol.mismatchResets[0].resetReason, pol.mismatchResets[0].resonanceScore, pol.mismatchResets[0].bottomUp], [0, 'e1', 'POLLUTANT_BLOCKED', 0, 0.833]);
  const tab = R('bridge main force push check', { experiences: [exp({ text: 'bridge main force push check' })], userTaboos: ['force push'] });
  assert.deepEqual([tab.resonantCircuits.length, tab.mismatchResets[0].resetReason], [0, 'TABOO_CONFLICT']);
  assert.equal(R('bridge main force push check', { experiences: [exp({ text: 'bridge main force push check' })], userTaboos: ['rm -rf'] }).resonantCircuits.length, 1, '红线没撞上照常共振');
  const sc = R(TASK, { experiences: [exp({ scope: 'cooking' })], userProfile: { domain: 'coding' } });
  assert.deepEqual([sc.resonantCircuits.length, sc.mismatchResets[0].resetReason, sc.mismatchResets[0].resonanceScore], [0, 'SCOPE_MISMATCH', 0.208]);
  assert.equal(R(TASK, { experiences: [exp({ scope: 'coding' })], userProfile: { domain: 'coding' } }).resonantCircuits.length, 1, '同域放行');
  assert.equal(R(TASK, { experiences: [exp({ scope: 'cooking' })], userProfile: {} }).resonantCircuits.length, 1, '用户没声明 domain 不判跨域');
  assert.equal(R(TASK, { experiences: [exp()], userProfile: { domain: 'coding' } }).resonantCircuits.length, 1, '经验没声明 scope 不判跨域');
  const lo = R('alpha bravo charlie delta echo', { experiences: [exp({ text: 'alpha zz1 zz2 zz3 zz4', cue: '' })] });
  assert.deepEqual([lo.mismatchResets[0]?.bottomUp, lo.mismatchResets[0]?.resetReason], [0.2, 'LOW_RESONANCE'], 'bottomUp===0.2 进失配');
  assert.equal(R('alpha bravo charlie delta echo foxtrot', { experiences: [exp({ text: 'alpha zz1 zz2 zz3 zz4 zz5', cue: '' })] }).mismatchResets.length, 0, 'bottomUp<0.2 不算沾边');
});

test('④ allocateNewCircuit：无共振且（有失配或指令过短）才新建，并给 1 句反例问句；空指令拒收', () => {
  const m = R(TASK, { experiences: [exp({ causalGrade: 'POLLUTANT' })] });
  assert.equal(m.allocateNewCircuit, true); assert.match(m.followUpQuestion, /反例/); assert.match(m.followUpQuestion, /e1/); assert.match(m.followUpQuestion, /POLLUTANT_BLOCKED/);
  assert.match(m.circuitDirective, /新建回路/);
  assert.deepEqual([R('abcde').allocateNewCircuit, R('abcdef').allocateNewCircuit], [true, false], '5 字过短 / 6 字不算短');
  assert.match(R('abcde').followUpQuestion, /太短/); assert.equal(R('abcdef').followUpQuestion, null);
  assert.equal(R('abcdef').circuitDirective, '无共振回路：按原指令执行');
  assert.equal(R('abcde', { experiences: [exp({ text: 'abcde', cue: '' })] }).allocateNewCircuit, false, '有共振回路就不新建');
  for (const bad of ['', '   ', null, undefined, 42, {}]) assert.deepEqual(R(bad, { experiences: [exp()] }), { ok: false, error: 'EMPTY_COMMAND' });
});

test('⑤ governor_resonance 插件经 effect_bus 真注入共振/熔断；无盘无段；可热拔；unroutedCount===0', (t) => {
  const dd = mk('plug'); const ws = mk('ws'); t.after(rm(dd, ws));
  const args = { workspace: ws, dataDir: dd, task: TASK, toolForm: { toolIds: [], modes: [], pruned: { selected: 0, registry: 0 }, missingCaps: [] }, boundaryCheck: { action: 'PROCEED', reason: 'ok' } };
  assert.ok(!assembleBriefViaEffectBus(args).brief.includes('[统御官·神经回路共振]'), '无盘=本段为空');
  saveAttentionBank(path.join(dd, 'attention_bank.json'), { focusLimit: 7, items: { good: { ...exp({ id: 'good' }), kind: 'avoid' }, bad: { ...exp({ id: 'bad', causalGrade: 'POLLUTANT' }), kind: 'avoid' } } });
  const on = assembleBriefViaEffectBus(args);
  assert.match(on.brief, /\[统御官·神经回路共振\] 共振: good\(0\.833\)｜失配熔断: bad\(POLLUTANT_BLOCKED\)/);
  assert.equal(on.busAudit.unroutedCount, 0);
  assert.ok(!assembleBriefViaEffectBus(args, { disabledPlugins: ['governor_resonance'] }).brief.includes('[统御官·神经回路共振]'), '插件可热拔');
  assert.ok(!assembleBriefViaEffectBus({ ...args, task: 'zzz qqq www' }).brief.includes('[统御官·神经回路共振]'), '无重合=本段为空');
  assert.ok(!assembleBriefViaEffectBus({ ...args, task: '' }).brief.includes('[统御官·神经回路共振]'), '空指令=本段为空');
});
