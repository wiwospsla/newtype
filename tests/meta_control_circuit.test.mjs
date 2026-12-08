// tests/meta_control_circuit.test.mjs — 元控制回路：定位 → 多 Mode 叠加 & 策略真生效 → 血统炼油 & 精确因果增益回流（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runSelfEvolvingLoop } from '../tools/self_evolving_loop.mjs';
import { runCagedCodingTask } from '../tools/caged_coder.mjs';
import { feedRunOutcomeToAtlas } from '../tools/act_guard.mjs';
import { createRefineryStore, saveRefineryStore } from '../core/epistemic_refinery.mjs';
import { saveAttentionBank } from '../core/niche_restructurer.mjs';
import { createConduitNet, connectPipe, saveConduitNet } from '../core/morphable_conduit_net.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `mcc-${n}-`));
const rm = (d) => () => fs.rmSync(d, { recursive: true, force: true });
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

test('① mode_stack 被 caged_coder 静态 import、epistemic_refinery/niche_restructurer 被 act_guard 静态 import；world_facade 未改动', () => {
  assert.match(read('tools/caged_coder.mjs'), /^import \{[^}]*\bcomposeModes\b[^}]*\} from '\.\.\/core\/mode_stack\.mjs';$/m);
  assert.match(read('tools/act_guard.mjs'), /^import \{[^}]*\brefineExternalItem\b[^}]*\} from '\.\.\/core\/epistemic_refinery\.mjs';$/m);
  assert.match(read('tools/act_guard.mjs'), /^import \{[^}]*\brecordExperienceLift\b[^}]*\} from '\.\.\/core\/niche_restructurer\.mjs';$/m);
  assert.ok(!/epistemic_refinery|meta_control|activeStrategy/.test(read('core/world_facade.mjs')), 'world_facade 不得塞新核（它原本就 import mode_stack，不算新增）');
  try { assert.equal(execFileSync('git', ['status', '--porcelain', '--', 'core/world_facade.mjs'], { cwd: ROOT, encoding: 'utf8' }).trim(), '', 'world_facade.mjs 有未提交改动'); }
  catch (e) { if (e.code !== 'ENOENT' && e.status === undefined) throw e; /* 没有 git 就只靠上面的内容断言 */ }
});

test('② runSelfEvolvingLoop：coderFn 真收到进化后的 activeStrategy 对象', async (t) => {
  const ws = tmp('ws'); const dd = tmp('dd'); t.after(rm(ws)); t.after(rm(dd));
  const got = []; let n = 0;
  const verifyFn = () => ({ ok: n++ >= 1, output: n > 1 ? 'pass' : 'fail 1' });
  const coderFn = async (a) => { got.push(a); return { ok: true, steps: 1, trace: [] }; };
  const rep = await runSelfEvolvingLoop({ workspace: ws, dataDir: dd, goal: 'g-meta', verifyFn, coderFn, maxRounds: 2 });
  assert.equal(got.length, 1);
  const s = got[0].activeStrategy;
  assert.ok(s && typeof s === 'object', 'coderFn 必须收到 activeStrategy 对象');
  for (const k of ['maxReadStreak', 'requireCheckpoint', 'preferScriptedGen', 'exploreMode']) assert.ok(Object.hasOwn(s, k), `缺策略字段 ${k}`);
  assert.deepEqual(rep.activeStrategy, s);
});

test('②b runCagedCodingTask：activeStrategy 真改变行为——返回 modeStack/appliedStrategy，requireCheckpoint 自动开事务，架构类任务叠加 architect', async (t) => {
  const ws = tmp('cw'); const dd = tmp('cd'); t.after(rm(ws)); t.after(rm(dd));
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { role: 'assistant', content: '完成' } }] }) });
  const strat = { maxReadStreak: 2, requireCheckpoint: true, preferScriptedGen: false, exploreMode: 'divergent' };
  const r = await runCagedCodingTask({ model: 'deepseek-chat', task: '优化架构：只回一句话', maxSteps: 2, workspace: ws, dataDir: dd, fetchImpl, activeStrategy: strat });
  assert.deepEqual(r.appliedStrategy, strat);
  assert.ok(r.modeStack && r.modeStack.ok, '必须带叠加后的 modeStack');
  for (const m of ['builder', 'librarian', 'architect', 'qa', 'cicd']) assert.ok(r.modeStack.modes.includes(m), `缺 Mode ${m}`);
  assert.ok(r.modeStack.gates.includes('WIRING_EMPTY') && r.modeStack.strict >= 3);
  assert.ok(r.autoCheckpoint && r.autoCheckpoint.ok !== false, 'requireCheckpoint=true 必须自动开事务');
  const plain = await runCagedCodingTask({ model: 'deepseek-chat', task: '回一句话', maxSteps: 2, workspace: ws, dataDir: dd, fetchImpl });
  assert.equal(plain.appliedStrategy, null); assert.equal(plain.autoCheckpoint, null);
  assert.ok(!plain.modeStack.modes.includes('architect'));
});

test('③ feedRunOutcomeToAtlas：refinery / attention_bank 净增益 / conduit / atlas / lossless 五路同步，缺文件零污染', (t) => {
  const dd = tmp('feed'); t.after(rm(dd)); const F = ['tests/a.test.mjs'];
  const bare = tmp('bare'); t.after(rm(bare));
  const g = feedRunOutcomeToAtlas(bare, { files: F, passed: true, ref: 'run:g0', scoreBefore: 0.5, scoreAfter: 0.9, injectedAvoidIds: ['avoidA'] });
  assert.equal(g.refinery, undefined); assert.equal(g.lift, undefined);
  assert.deepEqual(fs.readdirSync(bare).sort(), ['world_atlas.json'], '缺 refinery/attention_bank 时不得新建');
  saveRefineryStore(path.join(dd, 'refinery.json'), createRefineryStore());
  saveAttentionBank(path.join(dd, 'attention_bank.json'), { focusLimit: 8, items: { avoidA: { id: 'avoidA', kind: 'avoid', sti: 5, text: 'a' }, avoidB: { id: 'avoidB', kind: 'avoid', sti: 5, text: 'b' } }, archived: {} });
  const net = createConduitNet(); connectPipe(net, { id: 'p_hit', from: 'tests/a.test.mjs', to: 'tests_green', weight: 0.6 }); saveConduitNet(path.join(dd, 'conduit_net.json'), net);
  const r1 = feedRunOutcomeToAtlas(dd, { files: F, passed: true, ref: 'run:m1', scoreBefore: 0.4, scoreAfter: 0.9, injectedAvoidIds: ['avoidB'] });
  assert.equal(r1.refinery.verdict, 'TRIANGULATED_VERIFIED');
  assert.deepEqual(r1.lift.graded, { avoidB: 'PROVEN_LIFT' });
  const bad = 'AssertionError: boom\n    at tests/a.test.mjs:3';
  feedRunOutcomeToAtlas(dd, { files: F, passed: false, errorSig: bad, ref: 'run:m2', scoreBefore: 0.9, scoreAfter: 0.5, injectedAvoidIds: ['avoidA'] });
  const r3 = feedRunOutcomeToAtlas(dd, { files: F, passed: false, errorSig: bad, ref: 'run:m3', scoreBefore: 0.9, scoreAfter: 0.5, injectedAvoidIds: ['avoidA'] });
  assert.deepEqual(r3.lift.graded, { avoidA: 'POLLUTANT' });
  const bank = json(path.join(dd, 'attention_bank.json'));
  assert.equal(bank.items.avoidB.causalGrade, 'PROVEN_LIFT'); assert.ok(bank.items.avoidB.sti > 5);
  assert.equal(bank.items.avoidA.causalGrade, 'POLLUTANT'); assert.ok(bank.items.avoidA.sti < 5);
  const ref = json(path.join(dd, 'refinery.json')); assert.equal(ref.stats.ingested, 3); assert.equal(Object.keys(ref.refined).length, 1);
  assert.equal(json(path.join(dd, 'conduit_net.json')).ticks, 3);
  assert.ok(Object.keys(json(path.join(dd, 'world_atlas.json'))).length > 0);
  assert.ok(Object.keys(json(path.join(dd, 'lossless_lessons.json')).lessons).length >= 1);
  const before = fs.readFileSync(path.join(dd, 'attention_bank.json'), 'utf8');
  const skip = feedRunOutcomeToAtlas(dd, { files: F, passed: true, ref: 'run:m4', scoreBefore: NaN, scoreAfter: 1, injectedAvoidIds: ['avoidB'] });
  assert.equal(skip.lift, undefined); assert.equal(fs.readFileSync(path.join(dd, 'attention_bank.json'), 'utf8'), before, '非有限分数不得改账本');
});

test('④ checkArchitectureHealth 全空', () => {
  assert.deepEqual(checkArchitectureHealth(ROOT), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
