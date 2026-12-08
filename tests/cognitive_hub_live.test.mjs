// tests/cognitive_hub_live.test.mjs — 认知调度中枢：神经电流 / 偏差 Δ / OPEN-DAG / 3T 仲裁 + 真焊进 caged_coder 与 admin_api（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { propagateNeuralCurrent, computeDeviation, deviationStalled, extractExpectedFiles, createExecutionDag, advanceDagNode, dagSummary, arbitrateParallelBatch, hubSelfCheck, HUB_CONTRACT } from '../core/cognitive_hub.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { runCagedCodingTask } from '../tools/caged_coder.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `hub-${n}-`));
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const say = (toolCalls, content = null) => ({ role: 'assistant', content, ...(toolCalls ? { tool_calls: toolCalls } : {}) });
const ids = (r) => r.active.map((x) => x.id);
const bids = (plan) => plan.batches.map((b) => b.map((c) => c.id));
function scripted(script) {
  const seen = []; let i = 0;
  const fetchImpl = async (_u, init) => { seen.push(JSON.parse(init.body).messages.map((m) => ({ ...m }))); const message = script[Math.min(i++, script.length - 1)]; return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message }] }) }; };
  return { fetchImpl, seen };
}
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const MOD = 'export const nextDose = (h) => (h + 8) % 24;\n';
const TST = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { nextDose } from './med_reminder.mjs';\ntest('dose', () => assert.equal(nextDose(20), 4));\n";
const TASK = '新建 med_reminder.mjs 和 med_reminder.test.mjs，并跑绿测试';
const DONE = { ok: true, reverseDeps: [], orphans: [], fakeWired: [] };

test('① cognitive_hub <= 175 行、只 import node:fs/node:path、零相对 import；facade 未塞新核；两个真实入口静态 import 中枢', () => {
  const s = src('core/cognitive_hub.mjs');
  assert.ok(s.split('\n').length <= 175, `${s.split('\n').length} 行`);
  const specs = [...s.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.deepEqual(specs.sort(), ['node:fs', 'node:path']);
  assert.ok(!/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]\.{1,2}\//.test(s), '不许相对 import');
  assert.ok(src('core/world_facade.mjs').split('\n').length <= 220 && !/cognitive_hub/.test(src('core/world_facade.mjs')), 'world_facade 不许膨胀、不许塞中枢');
  for (const f of ['tools/caged_coder.mjs', 'cage-app/admin_api.mjs']) assert.match(src(f), /^import \{[^}]*\} from '\.\.\/core\/cognitive_hub\.mjs';$/m, `${f} 缺中枢静态 import`);
});

test('② 神经电流：高温扩散广、低温聚焦收缩；活跃节点严格 <= maxActive；脏边/未知种子不污染', () => {
  const chain = [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'e'], ['e', 'f']]; const nodes = ['a', 'b', 'c', 'd', 'e', 'f'];
  const hot = propagateNeuralCurrent(nodes, chain, ['a'], { temperature: 1, hops: 5, maxActive: 8 });
  const cold = propagateNeuralCurrent(nodes, chain, ['a'], { temperature: 0, hops: 5, maxActive: 8 });
  assert.deepEqual(ids(hot), ['a', 'b', 'c', 'd', 'e', 'f']); assert.deepEqual(ids(cold), ['a', 'b'], '低温衰减快，第二跳 0.04 < 噪声底 0.05 被剪掉');
  assert.deepEqual([hot.decay, cold.decay, hot.temperature, cold.temperature], [0.9, 0.2, 1, 0]);
  assert.deepEqual(hot.active.slice(0, 3).map((x) => [x.current, x.hop]), [[1, 0], [0.9, 1], [0.81, 2]], '按电流降序、带跳数');
  assert.equal(propagateNeuralCurrent(nodes, chain, ['a'], { temperature: 1, hops: 2 }).active.length, 3, 'hops 限制跳数');
  assert.equal(propagateNeuralCurrent(nodes, chain, ['a']).decay, 0.55, '默认温度 0.5');
  assert.equal(propagateNeuralCurrent(nodes, chain, ['a'], { temperature: 9 }).temperature, 1, '温度夹到 [0,1]');
  const star = ['hub', ...Array.from({ length: 30 }, (_, i) => `n${i}`)];
  const big = propagateNeuralCurrent(star, star.slice(1).map((n) => ['hub', n]), ['hub'], { temperature: 1, maxActive: 8 });
  assert.equal(big.active.length, 8, '有界：绝不爆上下文'); assert.equal(big.active[0].id, 'hub');
  assert.deepEqual(propagateNeuralCurrent(star, [], ['hub'], { maxActive: 0 }).active, []);
  assert.deepEqual(ids(propagateNeuralCurrent(['a'], [['', 'a'], [null, 'a'], ['a', 'b']], ['a'], { temperature: 1 })), ['a', 'b'], '空端点的脏边必须跳过');
  assert.deepEqual(propagateNeuralCurrent(nodes, chain, ['zzz']).active, [], '未知种子不点火');
  assert.deepEqual(ids(propagateNeuralCurrent(['a', 'b'], [['a', 'b', 0.05]], ['a'])), ['a'], '弱连接 0.05*0.55 < 噪声底');
  assert.deepEqual(ids(propagateNeuralCurrent(['a', 'b'], [{ from: 'a', to: 'b', weight: 0.5 }], ['a'])), ['a', 'b'], '对象边与带权边都认');
  assert.deepEqual(ids(propagateNeuralCurrent([{ id: 'a' }, { id: 'b' }], [], ['a'])), ['a'], 'nodes 传 {id} 对象：id 被认出，种子 a 能点火（不是 [object Object]）');
  assert.deepEqual(ids(propagateNeuralCurrent([{ id: 'a' }, { id: 'b' }], [['a', 'b']], ['a'], { temperature: 1 })), ['a', 'b'], '对象节点 + 边正常传播');
  assert.deepEqual(ids(propagateNeuralCurrent(['a', 'b'], [['a', 'b', 0]], ['a'], { temperature: 1 })), ['a'], '数组边 w=0 是合法权重 0：不导电，绝不当默认 1');
  assert.deepEqual(ids(propagateNeuralCurrent(['a', 'b'], [{ from: 'a', to: 'b', weight: 0 }], ['a'], { temperature: 1 })), ['a'], '对象边 weight=0 同样不导电');
  assert.deepEqual(ids(propagateNeuralCurrent(['a', 'b'], [['a', 'b', null]], ['a'], { temperature: 1 })), ['a', 'b'], 'null 权重 = 缺省 = 默认导电');
  assert.deepEqual(ids(propagateNeuralCurrent(['a', 'b'], [['a', 'b', -1]], ['a'], { temperature: 1 })), ['a'], '负权重夹到 0');
  assert.equal(propagateNeuralCurrent(['a', 'b'], [['a', 'b', 5]], ['a'], { temperature: 1 }).active[1].current, 0.9, '权重 >1 夹到 1');
  const tie = propagateNeuralCurrent(['a', 'b', 'v'], [['a', 'b', 1], ['b', 'v', 0.5], ['a', 'v', 0.45]], ['a'], { temperature: 1, hops: 2 });
  assert.deepEqual(tie.active.find((x) => x.id === 'v'), { id: 'v', current: 0.405, hop: 1 }, '两条路径电流恰好相等：保留先到的跳数 1，后到的平局不得改写成 2');
});

test('③ computeDeviation：缺文件/空文件/未跑测/未杀变异/断线精准入 missing；全满足才 converged；越界与目录一律当缺失', () => {
  const ws = tmp('dev'); fs.writeFileSync(path.join(ws, 'a.mjs'), 'x'); fs.writeFileSync(path.join(ws, 'empty.mjs'), ''); fs.mkdirSync(path.join(ws, 'dir'));
  const d = computeDeviation({ workspaceDir: ws, expectedFiles: ['a.mjs', 'b.mjs', 'empty.mjs'] });
  assert.deepEqual(d.missing, ['MISSING_FILE:b.mjs', 'EMPTY_FILE:empty.mjs', 'TEST_NOT_GREEN']);
  assert.deepEqual([d.present, d.magnitude, d.converged, d.temperature], [['a.mjs'], 3, false, Math.min(1, 0.2 + 3 * 0.2)]);
  const all = computeDeviation({ workspaceDir: ws, expectedFiles: ['a.mjs'], requireMutation: true, wiredOk: false });
  assert.deepEqual(all.missing, ['TEST_NOT_GREEN', 'MUTATION_NOT_KILLED', 'WIRING_BROKEN']);
  const ok = computeDeviation({ workspaceDir: ws, expectedFiles: ['a.mjs'], ranGreenTest: true, requireMutation: true, ranMutationKilled: true });
  assert.deepEqual([ok.missing, ok.magnitude, ok.converged, ok.temperature], [[], 0, true, 0.2]);
  assert.equal(computeDeviation({ workspaceDir: ws, expectedFiles: ['a.mjs'], requireTest: false }).converged, true, 'requireTest:false 不查绿测');
  assert.equal(computeDeviation({ workspaceDir: ws, expectedFiles: ['a.mjs'], ranGreenTest: 'yes' }).missing[0], 'TEST_NOT_GREEN', '只认严格 true，字符串不算跑过');
  assert.deepEqual(computeDeviation({ workspaceDir: ws, expectedFiles: ['../x.mjs', 'dir', path.resolve(os.tmpdir(), 'whatever.mjs'), 'a.mjs', 'a.mjs'], requireTest: false }).missing, ['MISSING_FILE:../x.mjs', 'MISSING_FILE:dir', `MISSING_FILE:${path.resolve(os.tmpdir(), 'whatever.mjs').replaceAll('\\', '/')}`], '越界/目录/外部绝对路径都算缺；重复项去重');
  assert.equal(computeDeviation({ workspaceDir: ws, expectedFiles: Array.from({ length: 9 }, (_, i) => `m${i}.mjs`), requireTest: false }).temperature, 1, '温度封顶 1');
  assert.deepEqual([deviationStalled([3, 3, 3]), deviationStalled([1, 2, 3]), deviationStalled([3, 2, 2]), deviationStalled([0, 0, 0]), deviationStalled([3, 3]), deviationStalled([4, 3, 3])], [true, true, false, false, false, false]);
  assert.deepEqual(extractExpectedFiles(TASK), ['med_reminder.mjs', 'med_reminder.test.mjs']);
  assert.deepEqual(extractExpectedFiles('只读 core/a.mjs；绝不碰 core/world_facade.mjs；新建 tests/x.test.mjs'), ['tests/x.test.mjs'], '读/禁碰的文件不当交付物');
  assert.deepEqual(extractExpectedFiles('看看 core/a.mjs 有没有问题'), []);
});

test('④ OPEN-DAG：done 折叠成紧凑摘要保 rawRef；失败节点局部重试累加 attempts；活跃窗口恒 <= 12；折叠区有界', () => {
  const dag = createExecutionDag('g1');
  advanceDagNode(dag, { id: 'x', status: 'running', parentId: 'p', summary: 'S'.repeat(200), rawRef: 'msg#7' });
  advanceDagNode(dag, { id: 'x', status: 'done' });
  assert.deepEqual([dag.active.length, dag.folded.length], [0, 1]);
  assert.deepEqual([dag.folded[0].rawRef, dag.folded[0].parentId, dag.folded[0].summary.length], ['msg#7', 'p', 60], '折叠保 rawRef 与父，摘要截 60');
  const r = createExecutionDag('g2');
  advanceDagNode(r, { id: 't', status: 'failed', summary: 'boom' }); advanceDagNode(r, { id: 't', status: 'running' }); advanceDagNode(r, { id: 't', status: 'failed' });
  assert.deepEqual([r.active[0].attempts, r.active[0].summary, dagSummary(r).failed], [2, 'boom', ['t']], '同节点环内重试：次数累加，摘要保留');
  advanceDagNode(r, { id: 't', status: 'done' });
  assert.deepEqual([r.folded[0].attempts, dagSummary(r).failed, dagSummary(r).retries], [2, [], 2]);
  const w = createExecutionDag('g3');
  for (let i = 0; i < 40; i++) advanceDagNode(w, { id: `n${i}`, status: 'running' });
  assert.deepEqual([w.active.length, w.foldedTotal, w.active.at(-1).id], [12, 28, 'n39'], '全在跑也不爆窗：最老的被折叠驱逐');
  for (let i = 0; i < 100; i++) advanceDagNode(w, { id: `d${i}`, status: 'done' });
  assert.ok(w.folded.length <= 40 && w.foldedTotal === 128 && w.active.length <= 12, `${w.folded.length}/${w.foldedTotal}/${w.active.length}`);
  assert.equal(advanceDagNode(createExecutionDag('z'), { id: '  ', status: 'done' }).active.length, 0, '空 id 忽略');
});

test('⑤ 3T 仲裁：只读同批并发；写不同文件同批；抢同一文件串行且 conflictsResolved>=1；测试/变异排在写之后各自成屏障批', () => {
  const R = (id, name = 'read_file', p = `r${id}`) => ({ id, name, path: p }); const W = (id, p, name = 'write_file') => ({ id, name, path: p });
  const reads = arbitrateParallelBatch(['read_file', 'list_dir', 'grep', 'lookup_experience', 'query_world_graph', 'check_real_wiring'].map((n, i) => R(i, n)));
  assert.deepEqual([bids(reads), reads.conflictsResolved, reads.maxParallel], [[[0, 1, 2, 3, 4, 5]], 0, 6]);
  const diff = arbitrateParallelBatch([W(1, 'a.mjs'), W(2, 'b.mjs', 'edit_file'), R(3)]);
  assert.deepEqual([bids(diff), diff.conflictsResolved], [[[3, 1, 2]], 0], '写不同 path 同批并发');
  const same = arbitrateParallelBatch([W(1, 'a.mjs'), W(2, './A.mjs', 'edit_file'), W(3, 'a.mjs'), W(4, 'b.mjs')]);
  assert.deepEqual(bids(same), [[1, 4], [2], [3]], '同文件（./ 与大小写归一）排成三波，不同文件插空并发');
  assert.equal(same.conflictsResolved, 2);
  const mixed = arbitrateParallelBatch([{ id: 1, name: 'run_node_test' }, W(2, 'a.mjs'), { id: 3, name: 'run_mutation_verify' }, W(4, 'a.mjs'), R(5), R(6, 'read_file', 'a.mjs'), R(7, 'check_real_wiring')]);
  assert.deepEqual(bids(mixed), [[5, 2], [4], [6, 7], [1], [3]], '读目标文件/体检排在写之后；测试与变异各自成屏障批，且在所有写之后');
  assert.deepEqual([mixed.conflictsResolved, mixed.barrierCount], [1, 2]);
  const nopath = arbitrateParallelBatch([W(1, 'a.mjs'), { id: 2, name: 'write_file' }, W(3, 'b.mjs')]);
  assert.ok(bids(nopath).findIndex((b) => b.includes(2)) !== bids(nopath).findIndex((b) => b.includes(1)), '没 path 的写不与任何写同批');
  assert.deepEqual(arbitrateParallelBatch(null), { batches: [], conflictsResolved: 0, barrierCount: 0, maxParallel: 0 });
  const calls = [W(1, 'a.mjs')]; const before = JSON.stringify(calls); arbitrateParallelBatch(calls); assert.equal(JSON.stringify(calls), before, '不改输入');
});

test('⑥ caged_coder CLI：--workspace / --data-dir 真生效，不污染仓库；--task 缺失/值被吞时 exit 2', async () => {
  const ws = tmp('cli-ws'); const dd = tmp('cli-dd'); const snap = () => fs.readdirSync(path.join(root, 'data')).sort().join(',');
  const before = fs.existsSync(path.join(root, 'data')) ? snap() : '';
  const upstream = http.createServer((req, res) => { req.resume(); req.on('end', () => {
    const body = JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [call('w1', 'write_file', { rel_path: 'cli_probe.mjs', content: 'export const p = 1;\n' })] } }] });
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(body);
  }); });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const run = (args) => new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(root, 'tools', 'caged_coder.mjs'), ...args], { env: { ...process.env, CAGE_URL: `http://127.0.0.1:${upstream.address().port}/v1/chat/completions` } });
    let out = ''; p.stdout.on('data', (x) => { out += x; }); p.stderr.on('data', (x) => { out += x; }); p.on('close', (code) => resolve({ code, out }));
  });
  try {
    const r = await run(['--task', '写 cli_probe.mjs', '--max-steps', '4', '--workspace', ws, '--data-dir', dd]);
    assert.ok(fs.existsSync(path.join(ws, 'cli_probe.mjs')), `--workspace 必须生效：${r.out.slice(0, 300)}`);
    assert.ok(!fs.existsSync(path.join(root, 'cli_probe.mjs')), '绝不污染仓库根');
    assert.ok(fs.readdirSync(dd).some((n) => /engineer_self|working_memory|attention_bank|decisions|euler|state_ledger/.test(n)), `--data-dir 必须生效：${fs.readdirSync(dd)}`);
    assert.equal(fs.existsSync(path.join(root, 'data')) ? snap() : '', before, '仓库 data/ 不许被写');
    const json = JSON.parse(r.out.slice(r.out.indexOf('{')));
    assert.equal(json.ok, false, '只写不跑测的跑空 4 步：必须如实 ok:false'); assert.ok(json.deviation && json.dagSummary, '结果带 deviation 与 dagSummary');
    const miss = await run(['--workspace', ws]); assert.equal(miss.code, 2);
    const eaten = await run(['--task', '--workspace', ws]); assert.equal(eaten.code, 2, '--task 后面紧跟另一个 flag：值不能被吞成 flag 当任务');
  } finally { await new Promise((r) => upstream.close(r)); }
});

test('⑦ Bug B：模型 0 写文件直接交卷 → 物理打回 3 次后如实 ok:false/converged:false，绝不假报 ok:true', async () => {
  const ws = tmp('zero-ws'); const dd = tmp('zero-dd');
  const { fetchImpl, seen } = scripted([say(null, '全都做完了，交卷')]);
  const r = await runCagedCodingTask({ task: TASK, workspace: ws, dataDir: dd, fetchImpl, maxSteps: 10 });
  assert.deepEqual([r.ok, r.converged, r.error, r.steps], [false, false, 'DEVIATION_NOT_CONVERGED', 4], JSON.stringify(r.trace));
  assert.deepEqual(r.deviation.missing, ['MISSING_FILE:med_reminder.mjs', 'MISSING_FILE:med_reminder.test.mjs', 'TEST_NOT_GREEN']);
  assert.deepEqual(r.trace.map((t) => t.devBounce), [1, 2, 3, undefined]);
  assert.ok(seen[1].some((m) => m.role === 'user' && /偏差向量 Δ/.test(m.content) && /MISSING_FILE:med_reminder\.mjs/.test(m.content)), '打回消息带精确缺口');
  assert.ok(r.selfDiagnosis, '失败要带自诊断'); assert.ok(r.dagSummary);
  assert.deepEqual(fs.readdirSync(ws), [], '一个文件都没写');
  const partial = scripted([say([call('p1', 'write_file', { rel_path: 'med_reminder.mjs', content: MOD })]), say(null, '写完了')]);
  const p = await runCagedCodingTask({ task: TASK, workspace: tmp('part-ws'), dataDir: tmp('part-dd'), fetchImpl: partial.fetchImpl, maxSteps: 10 });
  assert.equal(p.ok, false); assert.ok(p.deviation.missing.includes('MISSING_FILE:med_reminder.test.mjs'), '漏了测试文件也拦');
  assert.ok(!p.deviation.missing.includes('MISSING_FILE:med_reminder.mjs'), '已写的不再报缺');
});

test('⑧ 正路：写源码+测试 → 同批并发 → 跑绿 → Δ 收敛放行 ok:true；tool_call_id 按原顺序严格配对；纯只读任务不被误拦', async () => {
  const ws = tmp('ok-ws'); const dd = tmp('ok-dd');
  const { fetchImpl, seen } = scripted([
    say([call('a1', 'write_file', { rel_path: 'med_reminder.mjs', content: MOD }), call('a2', 'write_file', { rel_path: 'med_reminder.test.mjs', content: TST }), call('a3', 'write_file', { rel_path: 'med_reminder.mjs', content: `${MOD}// v2\n` }), call('a4', 'run_node_test', { test_files: ['med_reminder.test.mjs'] })]),
    say(null, '做完了'),
  ]);
  const r = await runCagedCodingTask({ task: TASK, workspace: ws, dataDir: dd, fetchImpl, maxSteps: 6 });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 600)); assert.equal(r.deviation.converged, true); assert.equal(r.deviation.magnitude, 0);
  assert.deepEqual(r.trace[0].batches, [[0, 1], [2], [3]], '同文件 a1/a3 串行，a2 并发插空，测试屏障在写之后');
  assert.equal(r.trace[0].conflictsResolved, 1);
  assert.equal(fs.readFileSync(path.join(ws, 'med_reminder.mjs'), 'utf8'), `${MOD}// v2\n`, '同文件串行：后写的必须赢');
  const tools = seen[1].filter((m) => m.role === 'tool'); assert.deepEqual(tools.map((m) => m.tool_call_id), ['a1', 'a2', 'a3', 'a4'], 'tool 消息按原 calls 顺序回填');
  const asst = seen[1].find((m) => m.tool_calls); assert.deepEqual(asst.tool_calls.map((c) => c.id), tools.map((m) => m.tool_call_id), '配对完整');
  assert.match(tools[3].content, /ℹ pass 1|# pass 1/); assert.ok(r.dagSummary.folded >= 4, JSON.stringify(r.dagSummary));
  const read = await runCagedCodingTask({ task: '看看 core 里有什么', workspace: ws, dataDir: dd, fetchImpl: scripted([say(null, '没问题')]).fetchImpl, maxSteps: 4 });
  assert.deepEqual([read.ok, read.deviation.converged], [true, true], '没点名交付物的任务没有期望态，不误拦');
});

test('⑨ Bug D：每步刷新 Δ 并写进 trace；连续未缩小注入换路提示', async () => {
  const ws = tmp('stall-ws'); const dd = tmp('stall-dd');
  const rd = (i) => say([call(`r${i}`, 'read_file', { rel_path: 'nope.txt' })]);
  const { fetchImpl, seen } = scripted([rd(1), rd(2), rd(3), rd(4), say(null, '放弃')]);
  const r = await runCagedCodingTask({ task: TASK, workspace: ws, dataDir: dd, fetchImpl, maxSteps: 5 });
  assert.deepEqual(r.trace.slice(0, 3).map((t) => t.deviation.magnitude), [3, 3, 3], 'Δ 每步实时写进 trace');
  assert.equal(r.trace[0].deviation.temperature, 0.8);
  const hints = seen.at(-1).filter((m) => m.role === 'user' && /\[偏差Δ·温度/.test(m.content));
  assert.ok(hints.length >= 3 && hints.some((m) => /连续 2 步没缩小/.test(m.content)), JSON.stringify(hints.map((h) => h.content.slice(0, 80))));
  assert.equal(r.ok, false); assert.ok(r.deviation && r.dagSummary.failed.length >= 1, '最终结果带 deviation 与 dagSummary');
});

test('⑩ GET /api/world/hub-state 免口令只读真实可调且不写 dataDir；真实仓库体检 ok 全空', async (t) => {
  const dir = tmp('api'); const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const before = fs.readdirSync(dir).sort().join(',');
  const j = await getJson(port, '/api/world/hub-state');
  assert.equal(j.status, 200); assert.deepEqual([j.json.ok, j.json.readOnly], [true, true]);
  assert.deepEqual(j.json.contract, JSON.parse(JSON.stringify(HUB_CONTRACT)));
  assert.deepEqual(j.json.selfCheck, JSON.parse(JSON.stringify(hubSelfCheck())));
  assert.equal(j.json.selfCheck.ok, true, JSON.stringify(j.json.selfCheck));
  assert.deepEqual(j.json.selfCheck.arbitrator, { batches: [[1, 2], [3], [4]], conflictsResolved: 1 }, '读与首波写同批，抢 y 的第二个写串行，测试屏障殿后');
  assert.equal(fs.readdirSync(dir).sort().join(','), before, '只读：不新增文件');
  assert.deepEqual(checkArchitectureHealth('D:/newtype'), DONE); assert.deepEqual(checkArchitectureHealth(root), DONE);
});

test('⑪ 硬反例：run_node_test 输出 fail 1（不以 Error 开头）时绝不许当绿；Δ 不收敛并物理拦住交卷', async () => {
  const ws = tmp('red-ws'); const dd = tmp('red-dd');
  // 退出码 0（输出不以 Error 开头）但正文带 "# fail 1"：旧代码 bad=false → 误置 greenAfterEdit=true
  const BAD_TST = TST.replace("() => assert.equal(nextDose(20), 4)", "() => { console.log('# fail 1'); assert.equal(nextDose(20), 4); }");
  const { fetchImpl, seen } = scripted([
    say([call('b1', 'write_file', { rel_path: 'med_reminder.mjs', content: MOD }), call('b2', 'write_file', { rel_path: 'med_reminder.test.mjs', content: BAD_TST }), call('b3', 'run_node_test', { test_files: ['med_reminder.test.mjs'] })]),
    say(null, '测试过了，交卷'),
  ]);
  const r = await runCagedCodingTask({ task: TASK, workspace: ws, dataDir: dd, fetchImpl, maxSteps: 8 });
  const red = seen[1].find((m) => m.role === 'tool' && m.tool_call_id === 'b3');
  assert.ok(red && !/^Error/.test(red.content.trim()) && /(?:ℹ|#)\s*fail\s+[1-9]/.test(red.content), `前提：红测输出不以 Error 开头且含 fail 1：${red?.content.slice(0, 200)}`);
  assert.equal(r.deviation.converged, false, '红测不许被当成绿');
  assert.ok(r.deviation.missing.includes('TEST_NOT_GREEN'), JSON.stringify(r.deviation));
  assert.deepEqual([r.ok, r.converged, r.error], [false, false, 'DEVIATION_NOT_CONVERGED'], '物理拦住交卷');
  assert.ok(r.trace.some((t) => t.devBounce >= 1), '交卷被打回至少 1 次');
});
