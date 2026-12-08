// tests/transactional_act_and_ppa.test.mjs — 阶段3：多文件事务 / 动作前预演 / 测试证据回流活世界模型 / 笼内自诊（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkspaceTx, preActCheck, feedRunOutcomeToAtlas, diagnoseHarnessSelf, kv } from '../tools/act_guard.mjs';
import { createToolExecutor, runCagedCodingTask, testOutSig } from '../tools/caged_coder.mjs';
import { loadWorldAtlas } from '../core/living_world_atlas.mjs';
import { createConduitNet, connectPipe, loadConduitNet, saveConduitNet } from '../core/morphable_conduit_net.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mk = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `act-${tag}-`));
const rm = (...ds) => () => ds.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));

test('① act_guard.mjs <= 145 行、零外部 npm 依赖、不碰 world_facade', () => {
  const src = fs.readFileSync(path.join(REPO, 'tools', 'act_guard.mjs'), 'utf8');
  assert.ok(src.trimEnd().split(/\r?\n/).length <= 145);
  const specs = [...src.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
  assert.ok(specs.length > 0);
  for (const s of specs) assert.ok(s.startsWith('node:') || s.startsWith('./') || s.startsWith('../'), `外部依赖 ${s}`);
  assert.ok(!specs.some((s) => s.includes('world_facade')), 'act_guard 不许依赖 world_facade');
});

test('② createWorkspaceTx：改 2 个已有文件 + 新建 1 个，一键 rollback 字节级还原并删净新文件', (t) => {
  const ws = mk('tx'); t.after(rm(ws));
  const a = path.join(ws, 'a.bin'); const b = path.join(ws, 'sub', 'b.txt'); const c = path.join(ws, 'sub', 'new.txt');
  fs.mkdirSync(path.dirname(b), { recursive: true });
  const bufA = Buffer.from([0, 255, 1, 2, 13, 10, 200]); const bufB = Buffer.from('原文\r\n第二行\r\n', 'utf8');
  fs.writeFileSync(a, bufA); fs.writeFileSync(b, bufB);
  const tx = createWorkspaceTx(ws);
  assert.equal(tx.recordTouch('a.bin', a).ok, false, '无事务时登记必须如实失败');
  const begun = tx.beginCheckpoint('t1'); assert.equal(begun.ok, true); assert.equal(begun.label, 't1');
  for (const [rel, p, content] of [['a.bin', a, 'A1'], ['a.bin', a, 'A2'], ['sub/b.txt', b, 'B1'], ['sub/new.txt', c, 'C1']]) { tx.recordTouch(rel, p); fs.writeFileSync(p, content); }
  assert.equal(tx.recordTouch('x', path.join(os.tmpdir(), 'outside-ws.txt')).ok, false, '工作区外路径不登记');
  const r = tx.rollbackCheckpoint();
  assert.equal(r.ok, true); assert.equal(r.txId, begun.txId);
  assert.deepEqual([...r.restoredFiles].sort(), ['a.bin', 'sub/b.txt']); assert.deepEqual(r.deletedFiles, ['sub/new.txt']);
  assert.ok(fs.readFileSync(a).equals(bufA)); assert.ok(fs.readFileSync(b).equals(bufB)); assert.equal(fs.existsSync(c), false);
  assert.equal(tx.rollbackCheckpoint().ok, false, '已回滚的事务不能再回滚');
  const t2 = tx.beginCheckpoint('t2'); tx.recordTouch('a.bin', a); fs.writeFileSync(a, 'X');
  const cm = tx.commitCheckpoint(t2.txId);
  assert.deepEqual([cm.ok, cm.committedFiles], [true, ['a.bin']]);
  assert.equal(fs.readFileSync(a, 'utf8'), 'X', 'commit 不还原'); assert.equal(tx.archived.length, 1);
});

test('③ preActCheck：irreversible 拦截 / 死路拦截 / 可逆动作 ALLOW 且带 ppa', () => {
  const irr = preActCheck({ action: 'delete_db', relPath: 'data/x.db', rollbackCost: 'irreversible' });
  assert.deepEqual([irr.ok, irr.verdict], [false, 'BLOCKED_IRREVERSIBLE']);
  assert.match(irr.reason, /不可逆高危操作必须先经人工确认与世界模型预演/);
  const dead = preActCheck({ action: 'edit', relPath: 'a.mjs', deadEndCheck: { deadEnd: true, reason: '此路踩过雷' } });
  assert.deepEqual([dead.ok, dead.verdict, dead.reason], [false, 'BLOCKED_DEAD_END', '此路踩过雷']);
  const ok = preActCheck({ action: 'edit_file', relPath: 'core/a.mjs', rollbackCost: 'low', knownFacts: ['file_exists=true'], deadEndCheck: { deadEnd: false } });
  assert.deepEqual([ok.ok, ok.verdict, ok.rollbackCost], [true, 'ALLOW', 'low']);
  assert.ok(ok.ppa && typeof ok.ppa === 'object', '必须带 ppa 预演');
  assert.equal(preActCheck({ action: '', relPath: '' }).ok, false);
});

test('④ feedRunOutcomeToAtlas：真实成败以 physical_test 写入 world_atlas.json 并推进 ticks', (t) => {
  const dd = mk('atlas'); t.after(rm(dd));
  const bad = feedRunOutcomeToAtlas(dd, { files: ['tests/a.test.mjs'], passed: false, errorSig: 'AssertionError x', ref: 'run:1' });
  assert.equal(bad.ok, true); assert.ok(bad.ticks >= 1);
  const good = feedRunOutcomeToAtlas(dd, { files: ['tests/a.test.mjs'], passed: true, ref: 'run:2' });
  assert.equal(good.ok, true); assert.ok(good.ticks > bad.ticks, 'tick 必须随每次回流推进');
  const atlas = loadWorldAtlas(path.join(dd, 'world_atlas.json'));
  const node = atlas.worlds.coding_exec.nodes['run:tests/a.test.mjs'];
  assert.equal(node.sourceTier, 'physical_test'); assert.deepEqual(node.refs, ['run:1', 'run:2']);
  assert.equal(fs.readdirSync(dd).some((f) => f.endsWith('.tmp')), false, '原子写盘不留 tmp');
});

test('⑤ diagnoseHarnessSelf：精准抓出 4 类笼子自身 Bug，健康输入无告警', () => {
  const trace = [1, 2, 3, 4, 5, 6].map((step) => ({ step, toolCalls: ['read_file'], ...(step === 5 ? { readParalysis: 4 } : {}) }));
  const r = diagnoseHarnessSelf({ toolStats: { run_node_test: { calls: 5, fails: 2 }, read_file: { calls: 9, fails: 0 }, grep_code: { calls: 1, fails: 1 } }, effectAudit: { unroutedCount: 2 }, activeEffects: {}, trace });
  assert.equal(r.ok, false);
  assert.deepEqual(r.issues.map((i) => i.code).sort(), ['HARNESS_READ_PARALYSIS', 'TOOL_HIGH_FAIL_RATE', 'UNROUTED_DEAD_OUTPUT', 'ZERO_ACTION_STALL']);
  assert.equal(r.issues.find((i) => i.code === 'TOOL_HIGH_FAIL_RATE').tool, 'run_node_test', 'calls<2 的 grep_code 不算');
  assert.equal(r.issueCount, 4); assert.equal(r.suggestions.length, 4);
  const healthy = diagnoseHarnessSelf({ toolStats: { read_file: { calls: 3, fails: 1 } }, effectAudit: { unroutedCount: 0 }, trace: [...trace.slice(0, 5), { step: 6, toolCalls: ['edit_file'] }].map((x) => ({ ...x, readParalysis: 0 })) });
  assert.deepEqual([healthy.ok, healthy.issueCount], [true, 0]);
  assert.equal(diagnoseHarnessSelf().ok, true);
  // 边界：edit_file 登记了但 calls=0 不算编辑；unroutedCount=0 绝不误报死输出
  const six = Array.from({ length: 6 }, () => ({ toolCalls: ['read_file'] }));
  const zero = diagnoseHarnessSelf({ toolStats: { edit_file: { calls: 0, fails: 0 } }, effectAudit: { unroutedCount: 0 }, trace: six });
  assert.deepEqual(zero.issues.map((i) => i.code), ['ZERO_ACTION_STALL'], 'calls=0 的 edit_file 不算编辑，且 unroutedCount=0 不得报 UNROUTED_DEAD_OUTPUT');
  const one = diagnoseHarnessSelf({ toolStats: { edit_file: { calls: 1, fails: 0 } }, effectAudit: { unroutedCount: 0 }, trace: six });
  assert.deepEqual([one.ok, one.issueCount], [true, 0]);
});

test('⑥ caged_coder 真通电：checkpoint_workspace + pre_act_check 可调、write_file 登记快照、finalizeResult 带 harnessSelfCheck、接线体检全空', async (t) => {
  const ws = mk('ws'); const dd = mk('dd'); t.after(rm(ws, dd));
  fs.mkdirSync(path.join(ws, 'core'), { recursive: true });
  const orig = 'export const a = 1;\n'; fs.writeFileSync(path.join(ws, 'core', 'a.mjs'), orig);
  const exec = createToolExecutor({ workspace: ws, dataDir: dd });
  assert.match(String(await exec.execTool('checkpoint_workspace', { op: 'begin', label: 'demo' })), /"ok":true/);
  await exec.execTool('write_file', { rel_path: 'core/a.mjs', content: 'export const a = 2;\n' });
  await exec.execTool('write_file', { rel_path: 'core/new.mjs', content: 'export const n = 1;\n' });
  assert.match(String(await exec.execTool('checkpoint_workspace', { op: 'rollback' })), /new\.mjs/);
  assert.equal(fs.readFileSync(path.join(ws, 'core', 'a.mjs'), 'utf8'), orig); assert.equal(fs.existsSync(path.join(ws, 'core', 'new.mjs')), false);
  assert.match(String(await exec.execTool('checkpoint_workspace', { op: 'bogus' })), /^Error/);
  assert.match(String(await exec.execTool('pre_act_check', { action: 'edit_file', rel_path: 'core/a.mjs' })), /"verdict":"ALLOW"/);
  assert.match(String(await exec.execTool('pre_act_check', { action: 'drop_prod', rel_path: 'x', rollback_cost: 'irreversible' })), /BLOCKED_IRREVERSIBLE/);
  assert.equal(fs.existsSync(path.join(dd, 'world_atlas.json')), false, '未开启回流时不污染 dataDir');
  const reply = { choices: [{ message: { role: 'assistant', content: '只是看看' } }] };
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify(reply) });
  const res = await runCagedCodingTask({ task: '只读看一眼 core', workspace: ws, dataDir: dd, maxSteps: 4, fetchImpl });
  assert.ok('harnessSelfCheck' in res, `出口漏 harnessSelfCheck：${Object.keys(res).join(',')}`);
  assert.deepEqual(Object.keys(res.harnessSelfCheck).sort(), ['issueCount', 'issues', 'ok', 'suggestions']);
  assert.deepEqual(checkArchitectureHealth(REPO), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});

test('⑦ kv 事实解析边界：等号在首位(i=0)不算键值分隔；无等号默认 true；首个等号后全归值', () => {
  assert.deepEqual(kv('=x'), ['=x', 'true'], 'i=0 时键不能是空串');
  assert.deepEqual(kv('a=b'), ['a', 'b']);
  assert.deepEqual(kv('a=b=c'), ['a', 'b=c']);
  assert.deepEqual(kv('flag'), ['flag', 'true']);
  assert.deepEqual(kv(''), ['', 'true']);
});

test('⑧ 死因提取跳过外层 ✖ 标题行，抓内层真断言；只有标题行时退回首个非空行不崩', (t) => {
  const dd = mk('death'); t.after(rm(dd));
  const raw = ['✖ failing tests:', '', '✖ 桥梁承重 (12.3ms)', '  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:', '  1 !== 2', 'ℹ fail 1'].join('\n');
  const r = feedRunOutcomeToAtlas(dd, { files: ['tests/bridge.test.mjs'], passed: false, errorSig: raw, ref: 'run:b1' });
  assert.equal(r.ok, true); assert.equal(r.lossless.ok, true);
  const node = loadWorldAtlas(path.join(dd, 'world_atlas.json')).worlds.coding_exec.nodes['run:tests/bridge.test.mjs'];
  const dump = JSON.stringify(node);
  assert.match(dump, /tests_red:AssertionError/, '死因必须是内层 AssertionError 行');
  assert.ok(!dump.includes('桥梁承重'), '外层 ✖ 标题行不得当死因');
  const lessons = fs.readFileSync(path.join(dd, 'lossless_lessons.json'), 'utf8');
  assert.match(lessons, /"rootCause":\s*"AssertionError/, 'lossless 教训的 rootCause 必须是内层死因');
  assert.ok(!/"rootCause":\s*"✖/.test(lessons), 'rootCause 不得以 ✖ 标题开头');
  const only = feedRunOutcomeToAtlas(mk('death2'), { files: ['tests/x.test.mjs'], passed: false, errorSig: '✖ 只有标题 (1ms)', ref: 'run:b2' });
  assert.equal(only.ok, true); t.after(rm(path.dirname(only.file)));
});

test('⑧b 死因提取：剥 `Error [exit code: N]:` 前缀后再判 ✖/ℹ，优先实质死因词；纯标点行与无死因词的边界', (t) => {
  const dd = mk('death3'); const dd2 = mk('death4'); const dd3 = mk('death5'); t.after(rm(dd, dd2, dd3));
  const raw = 'Error [exit code: 1]: ✖ official bridge.py (124ms)\n  members[48]: 木杆长 3.231 米，超过上限 3.0 米';
  const r = feedRunOutcomeToAtlas(dd, { files: ['tests/bridge.test.mjs'], passed: false, errorSig: raw, ref: 'run:e1' });
  assert.equal(r.ok, true);
  const dump = JSON.stringify(loadWorldAtlas(path.join(dd, 'world_atlas.json')).worlds.coding_exec.nodes['run:tests/bridge.test.mjs']);
  assert.match(dump, /tests_red:members\[48\]/, 'world_atlas 死因必须是 members[48]');
  assert.ok(!dump.includes('official bridge.py'), 'world_atlas 不得把带前缀的 ✖ 标题行当死因');
  const les = Object.values(JSON.parse(fs.readFileSync(path.join(dd, 'lossless_lessons.json'), 'utf8')).lessons)[0];
  assert.match(les.slots.rootCause, /^members\[48\]/); assert.ok(!les.slots.rootCause.includes('official bridge.py'));
  assert.match(les.slots.reality, /^L2: members\[48\]/, '行号必须指向第 2 行');
  const raw2 = ['Error [exit code: 1]: ✖ official bridge.py judge level 1 (124ms)', '{', 'ℹ fail 1', '}'].join('\n'); // 无任何实质死因行：退回首个非空行，且剥掉前缀
  const r2 = feedRunOutcomeToAtlas(dd2, { files: ['tests/x.test.mjs'], passed: false, errorSig: raw2, ref: 'run:e2' });
  assert.equal(r2.ok, true);
  const l2 = Object.values(JSON.parse(fs.readFileSync(path.join(dd2, 'lossless_lessons.json'), 'utf8')).lessons)[0];
  assert.equal(l2.slots.rootCause, '✖ official bridge.py judge level 1 (124ms)'); assert.match(l2.slots.reality, /^L1: /);
  const raw3 = ['Error [exit code: 1]: ✖ 标题', 'cannot find x', '  AssertionError: 1 !== 2'].join('\n'); // 实质死因词优先于宽泛词（第 3 行先于第 2 行）
  feedRunOutcomeToAtlas(dd3, { files: ['tests/y.test.mjs'], passed: false, errorSig: raw3, ref: 'run:e3' });
  const l3 = Object.values(JSON.parse(fs.readFileSync(path.join(dd3, 'lossless_lessons.json'), 'utf8')).lessons)[0];
  assert.match(l3.slots.reality, /^L3: AssertionError/);
});

test('⑨ testOutSig：耗时噪声不改签名，报错内容变了签名必变', () => {
  const a = 'not ok 1 - x\n  AssertionError: 1 !== 2\n  duration_ms 12.5';
  assert.equal(testOutSig(a), testOutSig(a.replace('12.5', '99.1')));
  assert.equal(testOutSig('✖ t (3.1ms)\nE'), testOutSig('✖ t (8.8ms)\nE'));
  assert.notEqual(testOutSig(a), testOutSig(a.replace('1 !== 2', '1 !== 3')));
});

test('⑩ 赫布闭环：无 conduit_net.json 不新建；成功强化匹配管、连续失败衰减并翻成 -1 抑制管；无匹配取全部管', (t) => {
  const dd = mk('hebb'); t.after(rm(dd));
  const cf = path.join(dd, 'conduit_net.json'); const F = ['tests/a.test.mjs'];
  const ghost = feedRunOutcomeToAtlas(dd, { files: F, passed: true, ref: 'run:h0' });
  assert.equal(ghost.conduit, undefined); assert.equal(fs.existsSync(cf), false, '无 conduit_net.json 时不得新建');
  const net = createConduitNet();
  connectPipe(net, { id: 'p_hit', from: 'tests/a.test.mjs', to: 'tests_green', weight: 0.6 });
  connectPipe(net, { id: 'p_other', from: 'm', to: 'n', weight: 0.6 });
  saveConduitNet(cf, net);
  const r1 = feedRunOutcomeToAtlas(dd, { files: F, passed: true, ref: 'run:h1' });
  assert.deepEqual([r1.conduit.ticks, r1.conduit.strengthened], [1, ['p_hit']]);
  let cur = loadConduitNet(cf); assert.equal(cur.ticks, 1);
  assert.ok(cur.pipes.p_hit.weight > 0.6, 'passed=true 权重升高'); assert.equal(cur.pipes.p_other.weight, 0.6, '未匹配管不动');
  let prev = cur.pipes.p_hit.weight; let n = 0;
  while (cur.pipes.p_hit.polarity === 1 && n < 40) {
    feedRunOutcomeToAtlas(dd, { files: F, passed: false, ref: `run:f${n++}` }); cur = loadConduitNet(cf);
    if (cur.pipes.p_hit.polarity === 1) { assert.ok(cur.pipes.p_hit.weight < prev, 'passed=false 权重下降'); prev = cur.pipes.p_hit.weight; }
  }
  assert.deepEqual([cur.pipes.p_hit.polarity, cur.pipes.p_hit.weight], [-1, 0.3], '连续失败必须翻成 -1 抑制管'); assert.equal(cur.ticks, 1 + n);
  assert.equal(cur.pipes.p_other.weight, 0.6);
  const all = feedRunOutcomeToAtlas(dd, { files: ['zzz/none.mjs'], passed: true, ref: 'run:h2' });
  assert.deepEqual(all.conduit.strengthened.sort(), ['p_hit', 'p_other'], '无精确匹配取全部未剪枝管');
  assert.equal(fs.readdirSync(dd).some((f) => f.endsWith('.tmp')), false, '原子写盘不留 tmp');
});
