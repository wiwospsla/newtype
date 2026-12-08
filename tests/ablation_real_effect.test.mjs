// tests/ablation_real_effect.test.mjs — 实效验证：部件到底有没有真改变给模型的输入（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCagedCodingTask } from '../tools/caged_coder.mjs';
import { addTaboo } from '../core/negative_space.mjs';
import { loadAttentionBank, saveAttentionBank, bumpAttention, recordExperienceLift, topRelevantAvoidItems } from '../core/niche_restructurer.mjs';

const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `abl-${n}-`));
const say = (content, tool_calls) => ({ role: 'assistant', content, ...(tool_calls ? { tool_calls } : {}) });
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
/** 按剧本逐轮回复，同时把每次发给模型的 messages 拷贝存进 seen */
function scripted(replies) {
  const seen = []; let i = 0;
  const fetchImpl = async (_u, init) => {
    seen.push(JSON.parse(init.body).messages.map((m) => ({ ...m })));
    const message = replies[Math.min(i++, replies.length - 1)];
    const body = { choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  };
  return { fetchImpl, seen };
}
const mkWs = (name) => {
  const ws = tmp(`${name}-ws`);
  fs.mkdirSync(path.join(ws, 'core'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'core', 'a.mjs'), 'export const a = () => 1;\n');
  return ws;
};
const seedLogic = (dd) => fs.writeFileSync(path.join(dd, 'explicit_logic.json'), JSON.stringify({
  version: 1, rules: [{ id: 'rule:重启服务', action: '重启服务', invariants: ['备份完成'], effects: ['服务恢复'], slots: {}, domainBounds: {}, constants: {}, counterBounds: ['生产库在线'], support: 2, rawRefs: ['seed#1'], rulePlain: '做「重启服务」前必须具备【备份完成】' }],
}));
const TASK = '重启服务（生产库在线）：先新建 core/b.mjs，然后新建 core/c.mjs，最后跑测试确认全绿';

test('① 开场 messages[0] 真带上下分流/负空间/显性逻辑/五维罗盘/RepoMap', async () => {
  const ws = mkWs('open'); const dd = tmp('open-dd');
  // RepoMap 只在工作区 .mjs/.js 文件数 >= 2 时注入；mkWs 只有 core/a.mjs，这里补一个 import 它的文件（不与 TASK 要新建的 b/c 重名）
  fs.writeFileSync(path.join(ws, 'core', 'helper.mjs'), "import { a } from './a.mjs';\nexport const helper = () => a() + 1;\n");
  addTaboo(dd, { pattern: '直接删除 data 目录', reason: '会丢账本', scope: 'global' });
  seedLogic(dd);
  // 3行可抄例来自注意力账本里 kind=avoid 的条目；高 STI 的同时会触发注意力冒泡
  const bankFile = path.join(dd, 'attention_bank.json'); const bank = loadAttentionBank(bankFile);
  bumpAttention(bank, 'avoid:seed_trap', 6, { kind: 'avoid', cue: 'avoid:seed_trap', text: '没读文件就直接覆盖导致丢内容', verbatimRef: 'seed#avoid1' });
  saveAttentionBank(bankFile, bank);
  const { fetchImpl, seen } = scripted([say('只是看看，没有动作')]);
  const r = await runCagedCodingTask({ task: TASK, workspace: ws, dataDir: dd, fetchImpl, maxSteps: 4 });
  const first = seen[0].map((m) => String(m.content ?? '')).join('\n');
  for (const mark of ['[上下分流·原子子任务]', '[负空间·硬禁忌]', '[显性逻辑护栏·导入]', '[3行可抄例]', '[五维定位罗盘]', '[结构依赖图·RepoMap]', '[世界模型·工作区真实地图]']) assert.ok(first.includes(mark), `开场缺 ${mark}`);
  assert.ok(first.includes('直接删除 data 目录'), '禁忌正文真进了开场');
  assert.ok(r.activeEffects && r.activeEffects.injectedBriefSections.length > 0, 'activeEffects.injectedBriefSections 非空');
  assert.ok(r.activeEffects.injectedBriefSections.includes('上下分流·原子子任务'));
});

test('② 跨轮升华：Round 1 修红变绿自动落盘 explicit_logic.json，Round 2 全新会话开场吃到护栏；绿灯任务 morphBlockedCount===0', async () => {
  const ws = mkWs('loop'); const dd = tmp('loop-dd'); const logicFile = path.join(dd, 'explicit_logic.json');
  assert.equal(fs.existsSync(logicFile), false, '起点：盘上没有显性逻辑');
  const T1 = '新建 core/b.mjs 和 tests/b.test.mjs，最后跑测试确认全绿';
  const badTest = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { b } from '../core/b.mjs';\ntest('b', () => assert.equal(b(), 2));\n";
  const s1 = scripted([
    say('', [call('w1', 'write_file', { rel_path: 'core/b.mjs', content: 'export const b = () => 1;\n' })]),
    say('', [call('w2', 'write_file', { rel_path: 'tests/b.test.mjs', content: badTest })]),
    say('', [call('t1', 'run_node_test', { test_files: ['tests/b.test.mjs'] })]), // 红
    say('', [call('e1', 'edit_file', { rel_path: 'core/b.mjs', old_string: 'b = () => 1', new_string: 'b = () => 2' })]),
    say('', [call('t2', 'run_node_test', { test_files: ['tests/b.test.mjs'] })]), // 绿
    say('做完了：b.mjs 与测试已全绿'),
  ]);
  const r1 = await runCagedCodingTask({ task: T1, workspace: ws, dataDir: dd, fetchImpl: s1.fetchImpl, maxSteps: 12 });
  assert.equal(r1.ok, true, `Round 1 必须真交付：${JSON.stringify({ error: r1.error, trace: r1.trace?.map((t) => t.toolCalls) })}`);
  assert.ok(r1.activeEffects.logicDistilledCount >= 1, `升华计数 >=1：${JSON.stringify(r1.activeEffects)}`);
  assert.ok(fs.existsSync(logicFile), 'Round 1 跑绿后必须自动落盘 explicit_logic.json');
  assert.ok(JSON.parse(fs.readFileSync(logicFile, 'utf8')).rules.length >= 1, '落盘的规则非空');
  assert.equal(r1.activeEffects.morphBlockedCount, 0, '正常绿灯任务：真实拦截数严格为 0，不再虚报');
  const s2 = scripted([say('只看开场')]);
  await runCagedCodingTask({ task: '新建 core/d.mjs，然后 run_node_test 跑测试', workspace: mkWs('loop2'), dataDir: dd, fetchImpl: s2.fetchImpl, maxSteps: 2 });
  const first2 = s2.seen[0].map((m) => String(m.content ?? '')).join('\n');
  assert.ok(first2.includes('[显性逻辑护栏·导入]'), `Round 2 开场吃到 Round 1 升华出来的护栏；盘上规则=${JSON.stringify(JSON.parse(fs.readFileSync(logicFile, 'utf8')).rules.map((x) => ({ action: x.action, inv: x.invariants, cb: x.counterBounds })))}`);
});

test('③ morphBlockedCount 只在真实物理拦截时 >=1：缺 node_modules 触发 PROBE_ONLY，write_file 被拦且不落盘', async () => {
  const ws = tmp('blk-ws'); const dd = tmp('blk-dd');
  fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ name: 'x', main: 'index.js', dependencies: { accepts: '^1.0.0' } }), 'utf8');
  const s = scripted([say('', [call('w1', 'write_file', { rel_path: 'core/never.mjs', content: 'export const x = 1;\n' })]), say('只读结束')]);
  const r = await runCagedCodingTask({ task: '新建 core/never.mjs 并交付', workspace: ws, dataDir: dd, fetchImpl: s.fetchImpl, maxSteps: 4 });
  assert.match(JSON.stringify(s.seen[1]), /MORPH_CAGE_BLOCKED/, '拦截结果回灌给模型');
  assert.equal(fs.existsSync(path.join(ws, 'core', 'never.mjs')), false, '被拦的写入不落盘');
  assert.ok(r.activeEffects.morphBlockedCount >= 1, `真实拦截 >=1：${JSON.stringify(r.activeEffects)}`);
});

test('④ recordExperienceLift：连续 2 次负提升 → POLLUTANT 并被 topRelevantAvoidItems 永久隔离；零提升不加 sti；正提升 PROVEN_LIFT', () => {
  const mkBank = () => ({ focusLimit: 7, items: { bad: { id: 'bad', kind: 'avoid', sti: 10, text: '造桥屈曲 木杆过长' }, flat: { id: 'flat', kind: 'avoid', sti: 4, text: '造桥屈曲 木杆' }, good: { id: 'good', kind: 'avoid', sti: 4, text: '造桥屈曲 木杆' } }, archived: {} });
  const bank = mkBank(); const q = '给造桥设计优化木杆长度';
  assert.deepEqual(topRelevantAvoidItems(bank, q).map((i) => i.id)[0], 'bad', '起点：bad 因高 sti 排第一');
  const first = recordExperienceLift(bank, 'bad', { scoreBefore: 0.8, scoreAfter: 0.5, ref: 'run#1' });
  assert.deepEqual([first.causalGrade, first.causalStats.uses, first.causalStats.harms, first.sti], ['SUSPECT', 1, 1, 8], '1 次负提升只是嫌疑，已扣 sti');
  assert.ok(topRelevantAvoidItems(bank, q).some((i) => i.id === 'bad'), '嫌疑期还没隔离');
  const second = recordExperienceLift(bank, 'bad', { scoreBefore: 0.6, scoreAfter: 0.4, ref: 'run#2' });
  assert.deepEqual([second.causalGrade, second.causalStats.uses, second.causalStats.harms, second.causalStats.lastRef], ['POLLUTANT', 2, 2, 'run#2']);
  assert.ok(second.causalStats.meanLift < 0);
  assert.ok(!topRelevantAvoidItems(bank, q).some((i) => i.id === 'bad'), 'POLLUTANT 永久隔离');
  const z = recordExperienceLift(bank, 'flat', { scoreBefore: 0.7, scoreAfter: 0.7 });
  assert.deepEqual([z.causalGrade, z.sti, z.causalStats.uses], ['NEUTRAL', 4, 1], '零提升不白加 sti');
  const p = recordExperienceLift(bank, 'good', { scoreBefore: 0.4, scoreAfter: 0.9 });
  assert.deepEqual([p.causalGrade, p.sti > 4], ['PROVEN_LIFT', true]);
  const skipped = recordExperienceLift(bank, 'good', { scoreBefore: 0.9, scoreAfter: 0.1, injected: false });
  assert.equal(skipped.causalStats.uses, 1, '没真注入的不记账');
  assert.equal(recordExperienceLift(bank, 'ghost', { scoreBefore: 0, scoreAfter: 1 }), null);
  assert.throws(() => recordExperienceLift(bank, 'good', { scoreBefore: NaN, scoreAfter: 1 }), TypeError, '脏分数不吞错');
});

test('⑤ topRelevantAvoidItems：造桥任务只命中造桥屈曲，Windows CRLF 高 STI 也不许串进来；无关闲聊返回 []', () => {
  const bank = { focusLimit: 7, items: {
    'avoid:crlf': { id: 'avoid:crlf', kind: 'avoid', sti: 20, text: 'Windows CRLF 换行导致 edit_file 匹配失败' },
    'avoid:bridge': { id: 'avoid:bridge', kind: 'avoid', sti: 5, text: '造桥屈曲：木杆过长会失稳' },
    'avoid:low': { id: 'avoid:low', kind: 'avoid', sti: 1, text: '造桥木杆 sti 太低' },
    'note:bridge': { id: 'note:bridge', kind: 'note', sti: 9, text: '造桥木杆笔记' },
  }, archived: {} };
  assert.deepEqual(topRelevantAvoidItems(bank, '给造桥设计优化木杆长度').map((i) => i.id), ['avoid:bridge']);
  assert.deepEqual(topRelevantAvoidItems(bank, '今天中午吃什么'), []);
  assert.deepEqual(topRelevantAvoidItems(bank, ''), []);
  assert.deepEqual(topRelevantAvoidItems(bank, '修复 Windows CRLF edit_file 问题').map((i) => i.id), ['avoid:crlf'], '相关任务照样能拿到 CRLF 避坑');
});
