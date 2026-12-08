// tests/engineer_agent.test.mjs — 有自主性的工程师个体：6 个器官 + 3 个真实入口通电（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEngineerAgent } from '../core/engineer_agent.mjs';
import { createWorldFacade, checkArchitectureHealth } from '../core/world_facade.mjs';
import { computeDynamicsMode } from '../core/world_zoom.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { runCagedCodingTask } from '../tools/caged_coder.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `eng-${n}-`));
const readJsonl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('① 零相对 import、零外部依赖，且 <= 195 行', () => {
  const src = fs.readFileSync(path.join(here, '..', 'core', 'engineer_agent.mjs'), 'utf8');
  assert.ok(src.split('\n').length <= 195, `行数 ${src.split('\n').length}`);
  const specs = [...src.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.deepEqual(specs.sort(), ['node:fs', 'node:path'], `只许 node: 内置：${specs}`);
});

test('② 持久自我模型 + 工作记忆：新实例重读同一 dataDir 恢复未完子目标与死路；换目标才清空', () => {
  const dir = tmp('persist');
  const a = createEngineerAgent({ dataDir: dir });
  a.updateCompetence({ domain: 'cage-app', passed: false, strategy: 's_old' });
  const m1 = a.updateCompetence({ domain: 'cage-app', passed: false, strategy: 's_old' });
  a.updateCompetence({ domain: 'core', passed: true, strategy: 's_new' });
  assert.deepEqual(m1.weakDomains, ['cage-app'], '2 次样本胜率 0 = 弱项域');
  assert.ok(m1.budgetI < 1, `失败要花预算：${m1.budgetI}`);
  a.setGoal('修通电'); a.pushSubgoal({ reason: 'r1', goal: '先查 admin_api', mode: 'probe_diagnose' }); a.recordDeadEnd('edit_file:越界');

  const b = createEngineerAgent({ dataDir: dir }); // 模拟进程重启
  const mem = b.loadWorkingMemory();
  assert.equal(mem.goal, '修通电'); assert.equal(mem.stack.length, 1); assert.deepEqual(mem.deadEnds, ['edit_file:越界']);
  assert.deepEqual(b.loadSelfModel().weakDomains, ['cage-app']);
  assert.equal(b.loadSelfModel().domains.core.rate, 1);
  assert.equal(b.setGoal('修通电').stack.length, 1, '同一目标 = 续跑，不清栈');
  assert.equal(b.setGoal('别的活').stack.length, 0, '换目标 = 清空');
  assert.equal(b.popSubgoal(), null, '空栈 pop 不抛');
  fs.writeFileSync(path.join(dir, 'working_memory.json'), '{坏json'); // 损坏的账：回空，不抛
  assert.equal(createEngineerAgent({ dataDir: dir }).loadWorkingMemory().goal, '');
});

test('③ SOAR 僵局：同签名连撞 2 次自动压入诊断子目标并切 Mode；成功清零；红线只读止损', () => {
  const dir = tmp('soar');
  const e = createEngineerAgent({ dataDir: dir, ports: { computeDynamicsMode } });
  const o1 = e.onStepOutcome({ errorSig: 'run_node_test:AssertionError', passed: false, domain: 'core' });
  assert.equal(o1.impasse, false); assert.equal(o1.mode, 'laminar_execute', '单次失败（残差正好 0.3）不算僵局，不切 Mode');
  const o2 = e.onStepOutcome({ errorSig: 'run_node_test:AssertionError', passed: false, domain: 'core' });
  assert.equal(o2.impasse, true); assert.equal(o2.mode, 'turbulent_explore', JSON.stringify(o2));
  assert.match(o2.subgoal.goal, /诊断|换路/);
  assert.equal(e.loadWorkingMemory().stack.length, 1);
  assert.ok(e.loadWorkingMemory().deadEnds.includes('run_node_test:AssertionError'), '僵局签名进死路');
  assert.match(e.buildFocusedBrief(), /已试死路/);
  e.onStepOutcome({ errorSig: 'run_node_test:AssertionError', passed: false });
  assert.equal(e.loadWorkingMemory().stack.length, 1, '同签名不重复压栈');
  assert.equal(e.popSubgoal({ deadEnd: false }).sig, 'run_node_test:AssertionError');
  e.onStepOutcome({ errorSig: 'x', passed: false }); e.onStepOutcome({ passed: true });
  assert.deepEqual(e.loadWorkingMemory().errCounts, {}, '一次成功清零连撞计数');
  assert.equal(e.onStepOutcome({ errorSig: 'y', passed: false, redlineHit: true }).mode, 'stop_readonly');
  // 无注入端口时用内置兜底，同样能切 Mode
  const f = createEngineerAgent({ dataDir: tmp('soar-fb') });
  f.onStepOutcome({ errorSig: 'z', passed: false });
  assert.equal(f.onStepOutcome({ errorSig: 'z', passed: false }).mode, 'turbulent_explore');
  const g = createEngineerAgent({ dataDir: tmp('soar-fb2') });
  assert.equal(g.onStepOutcome({ errorSig: 'q', passed: false }).mode, 'laminar_execute', '兜底公式：残差 0.3 不越界');
  assert.equal(g.onStepOutcome({ errorSig: 'w', passed: false, redlineHit: true }).mode, 'stop_readonly', '兜底公式也认红线');
  const h = createEngineerAgent({ dataDir: tmp('soar-fb3') });
  h.updateCompetence({ domain: 'core', passed: false }); h.updateCompetence({ domain: 'core', passed: false });
  assert.equal(h.onStepOutcome({ errorSig: 'p', passed: false, domain: 'core' }).mode, 'probe_diagnose', '弱项域压低 confirmC，逼自己先诊断');
});

test('④ 交卷硬闸：改了源码没跑测 → DELIVERY_GATE_BLOCKED；跑绿放行并真实写 growth_steps.jsonl', () => {
  const dir = tmp('gate');
  const facade = createWorldFacade(dir);
  const e = facade.createEngineer(); // 走真实 facade 端口：recordGrowthStep 是真账
  const blocked = e.checkDeliveryGate({ editedFiles: ['core/a.mjs'], ranGreenTest: false });
  assert.equal(blocked.ok, false); assert.equal(blocked.reason, 'DELIVERY_GATE_BLOCKED'); assert.match(blocked.message, /core\/a\.mjs/);
  assert.equal(fs.existsSync(path.join(dir, 'growth_steps.jsonl')), false, '被拦的不记成长');
  const pass = e.checkDeliveryGate({ editedFiles: ['core/a.mjs'], ranGreenTest: true, ranWiringCheck: false });
  assert.equal(pass.ok, true); assert.equal(pass.warnings.length, 1, '改 core/ 没跑体检要提醒');
  const rows = readJsonl(path.join(dir, 'growth_steps.jsonl'));
  assert.equal(rows.length, 1); assert.equal(rows[0].bucket, 'engineer'); assert.equal(rows[0].passed, true);
  assert.equal(e.checkDeliveryGate({ editedFiles: [] }).ok, true, '纯问答不拦');
  assert.equal(readJsonl(path.join(dir, 'growth_steps.jsonl')).length, 1, '没动文件不算成长步');
});

test('⑤ 聚焦工作窗 <= maxChars；空闲探测按 死信 > 高 errorGrad > 图谱缺口 挑 R0/R1 提案', () => {
  const dir = tmp('idle');
  const facade = createWorldFacade(dir); const e = facade.createEngineer();
  e.setGoal('G'.repeat(900)); e.pushSubgoal({ reason: 'r', goal: 'S'.repeat(500) });
  assert.ok(e.buildFocusedBrief({ maxChars: 600 }).length <= 600);
  assert.ok(e.buildFocusedBrief({ maxChars: 100 }).length <= 100);
  assert.equal(e.pickIdleExploration({}), null, '什么都没有就不瞎探');

  facade.ingest([{ id: 'r_gap', domain: 'ops', scenario: 'db', preStates: ['a'], action: 'x', postStates: ['b'] }]);
  const gap = e.pickIdleExploration({ worldGraph: facade.graph });
  assert.equal(gap.kind, 'fill_graph_gap'); assert.equal(gap.target, 'r_gap'); assert.equal(gap.risk, 'R1');

  facade.recordEulerField({ slotId: 'cool', errorGrad: 1 }); facade.recordEulerField({ slotId: 'hot', errorGrad: 7 });
  const hot = e.pickIdleExploration({ worldGraph: facade.graph, eulerField: facade.readEulerField() });
  assert.equal(hot.kind, 'probe_hot_slot'); assert.equal(hot.target, 'hot');

  facade.appendDeadLetter({ source: 'tools/x.mjs', raw: 'boom', reason: '坏行' });
  const dl = e.pickIdleExploration({ worldGraph: facade.graph, eulerField: facade.readEulerField(), deadLetters: facade.readDeadLetters() });
  assert.equal(dl.kind, 'digest_dead_letter'); assert.equal(dl.risk, 'R0');
  assert.ok(!['R2', 'R3'].includes(dl.risk) && !['R2', 'R3'].includes(hot.risk));
});

/** 假笼子：按脚本逐轮回复，并记下每轮真实收到的 messages */
function scriptedFetch(script) {
  const seen = []; let i = 0;
  const fetchImpl = async (_url, init) => {
    seen.push(JSON.parse(init.body).messages.map((m) => ({ ...m })));
    const message = script[Math.min(i++, script.length - 1)];
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message }] }) };
  };
  return { fetchImpl, seen };
}
const call = (id, name, args) => ({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const OK_TEST = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => assert.equal(1, 1));\n";

test('⑥a caged_coder 主循环真通电：改了源码想直接交卷被打回，跑绿后放行；账落 dataDir', async () => {
  const ws = tmp('ws'); const dataDir = tmp('ws-data');
  fs.mkdirSync(path.join(ws, 'tests'), { recursive: true }); fs.writeFileSync(path.join(ws, 'tests', 'ok.test.mjs'), OK_TEST);
  const { fetchImpl, seen } = scriptedFetch([
    call('c1', 'write_file', { rel_path: 'src/a.mjs', content: 'export const a = 1;\n' }),
    { role: 'assistant', content: '改完了，交卷' }, // 第 1 次想偷懒 → 被打回
    call('c2', 'run_node_test', { test_files: ['tests/ok.test.mjs'] }),
    { role: 'assistant', content: '测试全绿，交卷' },
  ]);
  const r = await runCagedCodingTask({ task: '写 src/a.mjs', workspace: ws, dataDir, fetchImpl, maxSteps: 6 });
  assert.equal(r.ok, true); assert.equal(r.steps, 4); assert.equal(r.gateBlocked, undefined);
  assert.equal(r.trace[1].gateBounce, 1);
  assert.ok(seen[0][0].content.includes('聚焦工作窗'), '开工前聚焦指令已拼进上下文');
  assert.ok(seen[2].some((m) => m.role === 'user' && /DELIVERY|交卷硬闸/.test(m.content)), '硬闸消息已注入对话');
  const self = JSON.parse(fs.readFileSync(path.join(dataDir, 'engineer_self.json'), 'utf8'));
  assert.equal(self.domains.src.wins, 1, '交付后个体成长已持久化');
  assert.equal(readJsonl(path.join(dataDir, 'growth_steps.jsonl')).length, 1, '放行后记了一条真实成长步');
});

test('⑥b 硬闸最多打回 2 次防死循环；同错连撞触发 SOAR 僵局并注入诊断提示', async () => {
  const ws = tmp('ws2'); const dataDir = tmp('ws2-data');
  const { fetchImpl } = scriptedFetch([
    call('c1', 'write_file', { rel_path: 'src/b.mjs', content: 'x\n' }),
    { role: 'assistant', content: '交卷' },
  ]);
  const r = await runCagedCodingTask({ task: '写 b', workspace: ws, dataDir, fetchImpl, maxSteps: 8 });
  assert.equal(r.ok, true); assert.equal(r.gateBlocked, true, '打回 2 次后仍不跑测 → 如实标记，不死循环');
  assert.equal(r.steps, 4);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'engineer_self.json'), 'utf8')).domains.src.wins, 0);

  const ws3 = tmp('ws3'); const dataDir3 = tmp('ws3-data');
  const bad = scriptedFetch([call('d1', 'read_file', { rel_path: 'nope.txt' }), call('d2', 'read_file', { rel_path: 'nope2.txt' }), { role: 'assistant', content: '放弃' }]);
  const r3 = await runCagedCodingTask({ task: '读', workspace: ws3, dataDir: dataDir3, fetchImpl: bad.fetchImpl, maxSteps: 6 });
  assert.ok(r3.trace.some((t) => t.impasse), JSON.stringify(r3.trace));
  assert.ok(bad.seen.at(-1).some((m) => m.role === 'user' && /SOAR 僵局/.test(m.content)));
  assert.equal(createEngineerAgent({ dataDir: dataDir3 }).loadWorkingMemory().stack.length, 1, '僵局子目标已落盘');
});

test('⑥c GET /api/world/engineer 免口令只读：返回 4 个字段且不写 dataDir', async (t) => {
  const dir = tmp('api');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const before = fs.readdirSync(dir).sort().join(',');
  const j = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: '/api/world/engineer' }, (res) => {
    const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
  }).on('error', reject));
  assert.equal(j.status, 200); assert.equal(j.json.ok, true);
  assert.deepEqual(Object.keys(j.json).sort(), ['focusedBrief', 'nextIdleProposal', 'ok', 'selfModel', 'workingMemory']);
  assert.equal(typeof j.json.selfModel.budgetI, 'number');
  assert.equal(fs.readdirSync(dir).some((n) => /engineer_self|working_memory|growth|euler/.test(n)), false, '只读端点不许落个体账');
  assert.equal(fs.readdirSync(dir).sort().join(','), before, '不新增任何文件');
});

test('⑦ 真实仓库体检：ok:true，reverseDeps / orphans / fakeWired 全空（engineer_agent 经 facade→caged_coder 真通电）', () => {
  assert.deepEqual(checkArchitectureHealth(REPO_ROOT), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
