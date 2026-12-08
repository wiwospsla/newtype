// tests/four_organs.test.mjs — 4 个承重模块的硬反例（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitScenario, uditSlotGaps, classifyCynefin } from '../core/scenario_splitter.mjs';
import { createUcbRanker, AffordanceRegistry } from '../core/ucb_ranker.mjs';
import { createWorldModel, runBehaviorTree } from '../core/world_model_bt.mjs';
import { recordDecisionA, selectPolicyA, runReviewB } from '../core/ab_loop.mjs';
import { addAntiChain, addTaboo } from '../core/negative_space.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `organs-${name}-`));

test('① 场景三层拆分 + Cynefin 4 域裁剪 + [EMPTY] 槽位检出', () => {
  const dir = tmp('split');
  addAntiChain(dir, { pre: ['db_up'], action: 'restart_hard', failReason: '上次硬重启把库拖垮' });
  addTaboo(dir, { pattern: 'rm -rf', reason: '禁止递归删除' });
  const chains = [
    { id: 'c_restart', tool: 'restart', pre: ['db_up'] },
    { id: 'c_big', tool: 'write_big_code', pre: ['spec'] },
    { id: 'c_drop', tool: 'restart', action: 'restart_hard', pre: ['db_up'] },
    { id: 'c_read', tool: 'read_file', pre: ['db_up', 'path_known'] },
  ];
  assert.deepEqual(['崩溃', '读取', '调研', '改造'].map(classifyCynefin), ['chaotic', 'clear', 'complex', 'complicated']);

  const chaos = splitScenario({ userText: '线上崩溃了，紧急止血', preState: ['db_up'], chains, dataDir: dir });
  assert.equal(chaos.macro.cynefinDomain, 'chaotic');
  assert.deepEqual(chaos.micro.candidates.map((c) => c.id).sort(), ['c_read', 'c_restart']);
  assert.ok(chaos.micro.prunedByMask.some((p) => p.id === 'c_big'), '混乱域必须挡掉写大代码');
  assert.ok(chaos.micro.prunedByNegative.some((p) => p.id === 'c_drop'), '反链死路必须被负空间剪掉');
  assert.deepEqual(chaos.meso.gaps, ['path_known']);
  assert.ok(chaos.macro.taboos.includes('rm -rf'));

  const cx = splitScenario({ userText: '探索一个未知方案', chains, dataDir: '' });
  assert.equal(cx.macro.cynefinDomain, 'complex');
  assert.ok(!cx.micro.candidates.some((c) => c.id === 'c_big'), '复杂域禁写大代码');
  const cl = splitScenario({ userText: '查看文件', chains: [chains[1]] });
  assert.equal(cl.micro.candidates.length, 1, '清晰域不裁剪');

  const gaps = uditSlotGaps(['ranker', 'world_model', 'ab_loop', 'ghost_slot'], ['ucb_ranker.mjs', 'world_model.mjs', 'ab_loop.mjs']);
  assert.deepEqual(gaps.empty.sort(), ['ghost_slot', 'ranker']);
  assert.match(gaps.text, /\[EMPTY\] ghost_slot/);
  assert.match(gaps.text, /\[FILLED\] ab_loop/);
});

test('② UCB1 未充分探索自动加权 + 示能卡首轮不盲覆、二阶确认才升版', () => {
  const r = createUcbRanker();
  assert.equal(r.id, 'ucb1'); assert.equal(r.slot, 'ranker');
  for (const k of ['run', 'update', 'snapshot', 'restore']) assert.equal(typeof r[k], 'function');
  for (let i = 0; i < 30; i++) r.update('old', 0.6, { bucket: 'b' });
  r.update('rare', 0.5, { bucket: 'b' });
  const out = r.run([{ id: 'old' }, { id: 'rare' }], { bucket: 'b' });
  assert.equal(out[0].id, 'rare', '试得少的链必须靠探索项排到前面');
  assert.ok(out[0].explore > out.find((x) => x.id === 'old').explore);
  const costly = r.run([{ id: 'rare', cost: 20 }, { id: 'old' }], { bucket: 'b' }); // lambda 0.1 * 20 = 2 > 探索差 0.88
  assert.equal(costly[0].id, 'old', 'cost 惩罚要生效');
  const pref = r.run([{ id: 'old' }, { id: 'rare' }], { bucket: 'b', pref: { old: 10 } });
  assert.equal(pref[0].id, 'old', 'pref 加成要生效');
  const r2 = createUcbRanker(); r2.restore(r.snapshot());
  assert.deepEqual(r2.run([{ id: 'old' }, { id: 'rare' }], { bucket: 'b' }).map((x) => x.id), out.map((x) => x.id));

  const reg = new AffordanceRegistry();
  reg.register({ toolId: 'grep', situation: '找文本', pre: ['file'], effect: ['hits'], cost: 1 });
  const patch = { pre: ['file', 'utf8'] };
  const first = reg.recordFailure('grep', { sampleId: 's1', reason: '乱码', patch });
  assert.equal(first.rewritten, false); assert.equal(reg.get('grep').version, 1);
  assert.deepEqual(reg.get('grep').pre, ['file'], '首轮绝不盲覆');
  const dup = reg.recordFailure('grep', { sampleId: 's1', patch });
  assert.equal(dup.rewritten, false, '同一个样本重复报不算二阶独立确认');
  const second = reg.recordFailure('grep', { sampleId: 's2', reason: '乱码', patch });
  assert.equal(second.rewritten, true); assert.equal(reg.get('grep').version, 2);
  assert.deepEqual(reg.get('grep').pre, ['file', 'utf8']);
});

test('③ 世界模型预测 vs 实测有差自动修规则 + 行为树 Selector 主路挂切 Fallback', () => {
  const wm = createWorldModel({ door: 'closed' });
  wm.defineRule('open', { pre: { door: 'closed' }, effect: { door: 'open' } });
  assert.deepEqual(wm.predict('open').state, { door: 'open' });
  assert.equal(wm.predict('fly').ok, false);
  const hit = wm.reconcile('open', { door: 'open' });
  assert.equal(hit.match, true); assert.equal(hit.modelDiff, null);

  wm.defineRule('push', { pre: { door: 'open' }, effect: { door: 'closed' } });
  const miss = wm.reconcile('push', { door: 'closed', alarm: 'on' });
  assert.equal(miss.match, false);
  assert.equal(miss.modelDiff.effectAdded.alarm, 'on');
  assert.equal(wm.getRule('push').effect.alarm, 'on', '规则必须被修回');
  wm.reconcile('open', { door: 'open', alarm: 'on' });
  assert.deepEqual(wm.predict('push').state, { door: 'closed', alarm: 'on' }, '修完再预测必须与实测一致');

  const tree = { type: 'Selector', name: 'root', children: [
    { type: 'Sequence', name: 'main', children: [{ type: 'Condition', name: 'hasKey' }, { type: 'Action', name: 'unlock' }] },
    { type: 'Sequence', name: 'fallback', children: [{ type: 'Action', name: 'kick' }] },
  ] };
  const calls = [];
  const handlers = {
    hasKey: () => true,
    unlock: () => { calls.push('unlock'); return false; },
    kick: (s) => { calls.push('kick'); return { ok: true, state: { door: 'broken' } }; },
  };
  const ws = { door: 'closed' };
  const res = runBehaviorTree(tree, ws, handlers);
  assert.equal(res.status, 'SUCCESS');
  assert.deepEqual(calls, ['unlock', 'kick'], '主路失败后必须切到备选');
  assert.equal(ws.door, 'broken');
  assert.deepEqual(res.trace.map((t) => `${t.node}:${t.status}`), ['hasKey:SUCCESS', 'unlock:FAILURE', 'main:FAILURE', 'kick:SUCCESS', 'fallback:SUCCESS', 'root:SUCCESS']);
  const allFail = runBehaviorTree({ type: 'Selector', children: [{ type: 'Action', name: 'nope' }] }, {}, {});
  assert.equal(allFail.status, 'FAILURE');
});

test('④ A/B 双环境物理隔离 + 连续成功 3 次自动晋升 + 原子写快照', () => {
  const src = fs.readFileSync(path.join(here, '..', 'core', 'ab_loop.mjs'), 'utf8');
  const body = src.slice(src.indexOf('export function selectPolicyA'), src.indexOf('const readDecisions'));
  assert.ok(body.length > 50, '必须截到 selectPolicyA 函数体');
  assert.ok(!/DECISIONS_FILE|decisions\.jsonl|readDecisions/.test(body), 'selectPolicyA 源码里不许出现 decisions.jsonl');
  assert.match(body, /SNAPSHOT_FILE/);
  assert.match(src, /renameSync/, '快照必须 tmp+rename 原子写');

  const dir = tmp('ab');
  assert.equal(selectPolicyA(dir).ok, false);
  assert.equal(runReviewB(dir).ran, false, '没数据没信号不复盘');
  const combo = ['read', 'patch'];
  recordDecisionA(dir, { bucket: 'fix', chainId: 'read', success: true, combo });
  recordDecisionA(dir, { bucket: 'fix', chainId: 'read', success: true, combo });
  const b1 = runReviewB(dir, { force: true });
  assert.equal(b1.promoted.length, 0, '连续 2 次不够');
  assert.ok(!fs.existsSync(path.join(dir, 'short_chains.json')));
  recordDecisionA(dir, { bucket: 'fix', chainId: 'read', success: true, combo });
  recordDecisionA(dir, { bucket: 'fix', chainId: 'grep', success: false });
  const b2 = runReviewB(dir);
  assert.equal(b2.ran, true); assert.ok(b2.signals.includes('NEW_CANDIDATE'), '新候选 grep 触发复盘');
  assert.equal(b2.promoted.length, 1);
  const chains = JSON.parse(fs.readFileSync(path.join(dir, 'short_chains.json'), 'utf8'));
  assert.deepEqual(chains[0].chain, combo); assert.ok(chains[0].streak >= 3);

  const snap = JSON.parse(fs.readFileSync(path.join(dir, 'policy_snapshot.json'), 'utf8'));
  assert.deepEqual(snap.shortChains, [combo]);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), [], '不许残留 tmp 文件');
  const a = selectPolicyA(dir, { bucket: 'fix', k: 2 });
  assert.equal(a.ok, true);
  // read: 3 次全成功 mean=1 -> 1+sqrt(ln5/4)=1.634；grep: 1 次失败 mean=0 -> sqrt(ln5/2)=0.897。read 在前是算式本身的结果
  assert.deepEqual(a.ranking.map((x) => x.id), ['read', 'grep']);
  assert.equal(a.ranking[1].n, 1);

  // 无新数据 + 快照新鲜 => 不复盘
  assert.deepEqual(runReviewB(dir), { ran: false, signals: [] });
  // 断连证明：删掉 decisions.jsonl，A 层照样能读快照
  fs.rmSync(path.join(dir, 'decisions.jsonl'));
  assert.equal(selectPolicyA(dir, { bucket: 'fix' }).ok, true);
  // 失败率突增（6/6 失败，旧快照 1/4）=> 只触发 FAIL_SPIKE
  for (let i = 0; i < 6; i++) recordDecisionA(dir, { bucket: 'fix', chainId: 'read', success: false });
  const b3 = runReviewB(dir, { now: Date.now() });
  assert.equal(b3.ran, true);
  assert.deepEqual(b3.signals, ['FAIL_SPIKE']);
  // 快照过期：时间推进超过 ttl 且有新行
  recordDecisionA(dir, { bucket: 'fix', chainId: 'read', success: true });
  const b4 = runReviewB(dir, { now: Date.now() + 11 * 60 * 1000 });
  assert.deepEqual(b4.signals, ['STALE_SNAPSHOT']);
});

test('⑤ read_file 读到含 Error:/失败 的源码：不触发假报错、不写经验库、不凑假僵局；真报错照抓', async () => {
  const { detectImpasse, deadLedgerAndExpPlugin, toolResultFailed } = await import('../cage-app/builtin_locks.mjs');
  const src = 'const ERR = /(Error:|失败|failed)/i;\nthrow new Error(`Error: boom 失败`);\n// TypeError ENOENT';
  const call = (id, name) => ({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: '{}' } }] });
  const ret = (id, content) => ({ role: 'tool', tool_call_id: id, content });
  const readMsgs = (names) => names.flatMap((n, i) => [call(`c${i}`, n), ret(`c${i}`, `[x.mjs lines 1-3 of 3]\n1: ${src}`)]);

  for (const n of ['read_file', 'read', 'glob', 'grep']) assert.equal(toolResultFailed(n, src), false, `${n} 返回源码不许算失败`);
  assert.equal(toolResultFailed('read_file', 'Error: ENOENT: no such file'), true, '只读工具首行真报错必须照抓');
  assert.equal(toolResultFailed('run_node_test', 'Error [exit code: 1]: fail 1'), true, '执行类工具报错必须照抓');

  // ① 连续 3 次读含 Error: 的源码：不是僵局
  const imp = detectImpasse({ messages: [{ role: 'user', content: '读一下' }, ...readMsgs(['read_file', 'read_file', 'grep'])] });
  assert.equal(imp.count, 0, `读源码不许凑假僵局，实际 ${JSON.stringify({ ...imp, usedTools: [...imp.usedTools] })}`);
  // 对照：同样 2 次真失败的执行类工具 => 仍是僵局
  const real = [call('r1', 'run_node_test'), ret('r1', 'Error [exit code: 1]: boom'), call('r2', 'run_node_test'), ret('r2', 'Error [exit code: 1]: boom')];
  assert.equal(detectImpasse({ messages: [{ role: 'user', content: 'x' }, ...real] }).count, 2, '真失败的僵局检测不能被改死');

  // ② 进门采集：读源码不写经验库；真报错照写
  const dir = tmp('fakeerr');
  const ctx = (messages) => ({ dataDir: dir, cageMode: 'shadow', protocol: 'openai', body: { model: 'm', messages }, req: { headers: {} } });
  deadLedgerAndExpPlugin.onRequest(ctx([{ role: 'user', content: '读一下' }, ...readMsgs(['read_file', 'glob'])]));
  assert.ok(!fs.existsSync(path.join(dir, 'experiences_data.json')), '读源码的假报错绝不写进 experiences_data.json');
  deadLedgerAndExpPlugin.onRequest(ctx([{ role: 'user', content: '跑测试' }, call('t1', 'run_node_test'), ret('t1', 'Error [exit code: 1]: AssertionError boom')]));
  const cards = JSON.parse(fs.readFileSync(path.join(dir, 'experiences_data.json'), 'utf8'));
  assert.equal(cards.length, 1, '真报错必须照常沉淀 1 条');
});
