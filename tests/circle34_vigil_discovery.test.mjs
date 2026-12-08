// tests/circle34_vigil_discovery.test.mjs — 圈 4（VIGIL/PandaProbe/Switchcraft）+ 圈 3（工具形态发现/C4）+ 真插进 caged_coder / admin_api（全部跑在 os.tmpdir()；变异验证由 run_mutation_verify 另跑）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { diagnoseThorns, evaluateAbstention, ROOT_CAUSES } from '../core/vigil_self_heal.mjs';
import { discoverToolForm, buildC4ContextMap } from '../core/global_discovery.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { runCagedCodingTask } from '../tools/caged_coder.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `c34-${n}-`));
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const nLines = (rel) => src(rel).split('\n').length;
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const causeOf = (r, c) => r.rootCauses.find((x) => x.cause === c);

test('① vigil_self_heal <= 160 行、global_discovery <= 150 行、零相对 import / 零 npm 依赖；world_facade 未膨胀未塞新核；两个真实入口静态 import 新核', () => {
  assert.ok(nLines('core/vigil_self_heal.mjs') <= 160, `${nLines('core/vigil_self_heal.mjs')} 行`);
  assert.ok(nLines('core/global_discovery.mjs') <= 150, `${nLines('core/global_discovery.mjs')} 行`);
  for (const f of ['core/vigil_self_heal.mjs', 'core/global_discovery.mjs']) {
    assert.ok(!/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]\.{1,2}\//.test(src(f)), `${f} 不许相对 import`);
    assert.ok(!/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"][^.n][^'"]*['"]/.test(src(f)), `${f} 不许 npm 依赖`);
  }
  assert.ok(nLines('core/world_facade.mjs') <= 220 && !/vigil_self_heal|global_discovery/.test(src('core/world_facade.mjs')), 'facade 不许膨胀、不许塞新核');
  for (const f of ['tools/caged_coder.mjs', 'cage-app/admin_api.mjs']) {
    assert.match(src(f), /^import \{[^}]*\} from '\.\.\/core\/vigil_self_heal\.mjs';$/m, `${f} 缺 vigil_self_heal 静态 import`);
    assert.match(src(f), /^import \{[^}]*\} from '\.\.\/core\/global_discovery\.mjs';$/m, `${f} 缺 global_discovery 静态 import`);
  }
});

test('② diagnoseThorns：4 类根因各自精准识别 + PandaProbe 连败>=2 才提带 verbatimRef 的修订；成功断连败；脏输入不崩', () => {
  assert.deepEqual(ROOT_CAUSES, ['MISSING_TOOL', 'LOW_CONFIRMATION', 'STALE_RULE', 'CAPABILITY_OVERFLOW']);
  const a = diagnoseThorns([{ source: 't1', ok: false, error: 'ENOENT: no such file' }]);
  assert.deepEqual([a.ok, a.thornCount, a.rootCauses.map((c) => c.cause), a.ruleRevisions], [true, 1, ['MISSING_TOOL'], []], '单次失败不提修订');
  const b = diagnoseThorns([{ source: 't2', success: false, confirmationC: 0.3, reason: '没问清就动手' }]);
  assert.equal(causeOf(b, 'LOW_CONFIRMATION').count, 1);
  assert.equal(diagnoseThorns([{ source: 't2', success: false, confirmationC: 0.5, reason: 'x' }]).rootCauses.length, 0, 'C=0.5 不算低确认（边界）');
  assert.equal(causeOf(diagnoseThorns([{ source: 't3', passed: false, error: 'max_steps_reached' }]), 'CAPABILITY_OVERFLOW').count, 1);
  assert.equal(causeOf(diagnoseThorns([{ source: 'r', ok: false, error: '老经验 已过期' }]), 'STALE_RULE').count, 1);
  const c = diagnoseThorns([{ source: 'ruleX', ok: false, error: 'boom' }, { source: 'ruleX', ok: false, error: 'boom2', verbatimRef: 'log#9' }]);
  assert.deepEqual([c.thornCount, c.unclassified, causeOf(c, 'STALE_RULE').count], [2, 0, 2], '同规矩连栽又查不出别的因 = 旧规矩带偏');
  assert.equal(c.ruleRevisions.length, 1);
  assert.deepEqual({ ...c.ruleRevisions[0], verbatimRef: undefined }, { ruleId: 'ruleX', action: 'DOWNGRADE', streak: 2, weightFactor: 0.5, cause: 'STALE_RULE', verbatimRef: undefined });
  assert.ok(c.ruleRevisions[0].verbatimRef.startsWith('log#9') && c.ruleRevisions[0].verbatimRef.includes('boom2'), '修订必须挂最近一条真实证据');
  const brk = diagnoseThorns([{ source: 'y', ok: false, error: 'e' }, { source: 'y', ok: true }, { source: 'y', ok: false, error: 'e' }]);
  assert.deepEqual([brk.thornCount, brk.ruleRevisions], [2, []], '中间成功一次就断开连败');
  const chain = diagnoseThorns([{ seq: 3, payload: { success: false, source: 'z', error: 'ENOENT x' } }]);
  assert.ok(causeOf(chain, 'MISSING_TOOL').verbatimRefs[0].startsWith('seq#3'), '哈希链行取 payload，证据带 seq');
  const ev = [{ source: 'q', ok: false, error: 'ENOENT' }]; const frozen = JSON.stringify(ev); diagnoseThorns(ev); assert.equal(JSON.stringify(ev), frozen, '不改输入');
  for (const bad of [null, undefined, 'x', 7, [null, 1, 'a', []], {}]) assert.deepEqual([diagnoseThorns(bad).ok, diagnoseThorns(bad).thornCount], [true, 0]);
});

test('②b evaluateAbstention 四条分支 + 判定优先级 + 边界值', () => {
  assert.deepEqual(evaluateAbstention({ confirmationC: 0.3 }), { action: 'ASK_HUMAN', reason: 'LOW_CONFIRMATION', needConfirm: true });
  assert.equal(evaluateAbstention({ confirmationC: 0.5 }).action, 'PROCEED', 'C=0.5 放行（边界）');
  assert.deepEqual(evaluateAbstention({ confirmationC: 0.1, requiredCapabilities: ['zzz'] }).action, 'ASK_HUMAN', '确认度优先于缺工具');
  assert.deepEqual(evaluateAbstention({ availableTools: ['read_file'], requiredCapabilities: ['read_file', 'edit_file', 'edit_file'] }), { action: 'DELEGATE_EXTERNAL', missingCapabilities: ['edit_file'], reason: 'MISSING_TOOL' });
  assert.equal(evaluateAbstention({ availableTools: [{ id: 'a', caps: ['edit_file'] }], requiredCapabilities: ['edit_file'] }).action, 'PROCEED', '对象工具按 caps 认');
  const sm = (n, rate) => ({ domains: { core: { n, wins: 0, rate } } });
  assert.deepEqual(evaluateAbstention({ domain: 'core', selfModel: sm(3, 0.333) }), { action: 'ABSTAIN_OR_ESCALATE', domain: 'core', rate: 0.333, reason: 'LOW_DOMAIN_WINRATE' });
  assert.equal(evaluateAbstention({ domain: 'core', selfModel: sm(2, 0.1) }).action, 'PROCEED', '样本 n<3 不判弃权');
  assert.equal(evaluateAbstention({ domain: 'core', selfModel: sm(3, 0.4) }).action, 'PROCEED', 'rate=0.4 放行（边界）');
  assert.equal(evaluateAbstention({ domain: 'other', selfModel: sm(9, 0) }).action, 'PROCEED', '别的领域不连坐');
  assert.deepEqual(evaluateAbstention({ domain: 'core', selfModel: { domains: { core: { n: 4, wins: 1 } } } }).rate, 0.25, '无 rate 字段时由 wins/n 推');
  assert.deepEqual(evaluateAbstention(), { action: 'PROCEED', reason: 'WITHIN_BOUNDARY' });
});

test('③ discoverToolForm：递归补前置、最小完备、抗环、缺能力/缺前置明标、不改输入；buildC4ContextMap 外部坐标完整', () => {
  const T = (id, o = {}) => ({ id, caps: [id.toLowerCase()], requires: [], modeHint: [], cost: 1, ...o });
  const reg = [T('A', { requires: ['B'], modeHint: ['builder'] }), T('B', { requires: ['C'] }), T('C', { modeHint: ['qa'] }), T('D', { caps: ['a'], cost: 5 }), T('X', { requires: ['Y'] }), T('Y', { requires: ['X'] }), T('Z', { requires: ['ghost'] }), T('Big1'), T('Big2')];
  const frozen = JSON.stringify(reg);
  const r = discoverToolForm(reg, ['a']);
  assert.deepEqual([r.ok, r.toolIds, r.totalCost, r.modes, r.missingCaps], [true, ['C', 'B', 'A'], 3, ['qa', 'builder'], []], '依赖在前、挑便宜的 A 而非 D');
  assert.deepEqual(r.pruned, { registry: 9, selected: 3 }, '9 个工具只挑 3 个');
  assert.deepEqual(discoverToolForm(reg, ['a', 'b', 'c']).toolIds, ['C', 'B', 'A'], '已被前置覆盖的能力不重复挑');
  assert.deepEqual(discoverToolForm(reg.filter((t) => t.id !== 'C'), ['a']).toolIds, ['D'], 'A 的前置缺失 → 改用无缺口的 D');
  const cyc = discoverToolForm(reg, ['x']);
  assert.deepEqual([cyc.ok, cyc.toolIds, cyc.cycles], [true, ['Y', 'X'], ['X->Y->X']], '环被截断且点名');
  const miss = discoverToolForm(reg, ['nope', 'z']);
  assert.deepEqual([miss.ok, miss.missingCaps, miss.missingDeps, miss.toolIds], [false, ['nope'], ['ghost'], ['Z']]);
  assert.equal(JSON.stringify(reg), frozen, '不改输入');
  assert.deepEqual(discoverToolForm(null, ['a']).missingCaps, ['a']);
  const dirty = discoverToolForm([null, undefined, 7, 'str', [], { caps: ['a'] }, T('A'), T('A', { caps: ['b'], cost: 0 })], ['a', 'b']);
  assert.deepEqual([dirty.toolIds, dirty.pruned.registry, dirty.missingCaps], [['A'], 1, ['b']], '脏项（null/无 id）跳过不崩；重名 id 先到先得');
  assert.deepEqual(discoverToolForm([T('P', { caps: ['k'], cost: 2 }), T('Q', { caps: ['k'], cost: 2 })], ['k']).toolIds, ['P'], '同成本平局按 id 字典序，结果确定');
  assert.deepEqual(discoverToolForm([T('Q', { caps: ['k'], cost: 2 }), T('P', { caps: ['k'], cost: 2 })], ['k']).toolIds, ['P'], '与注册顺序无关');
  assert.deepEqual(discoverToolForm(reg, []).toolIds, [], '没需求就不挑');
  const m = buildC4ContextMap({ systemName: 'sys', upstreams: ['llm', { name: 'db', contract: 'sql' }, 'llm'], downstreams: ['ui'], externalTools: ['node'], humanRoles: ['pm'] });
  assert.deepEqual([m.ok, m.level, m.system, m.counts], [true, 'C4_SYSTEM_CONTEXT', 'sys', { dependsOn: 2, dependedBy: 1, externalTools: 1, humanRoles: 1 }], '重名去重');
  assert.deepEqual(m.boundaries.map((b) => b.direction), ['I_DEPEND_ON', 'I_DEPEND_ON', 'DEPENDS_ON_ME', 'I_CALL_TOOL', 'HUMAN_USES_ME']);
  assert.ok(m.undeclaredContracts.includes('sys->llm') && m.undeclaredContracts.includes('ui->sys') && !m.undeclaredContracts.includes('sys->db'), '没写契约的明标，写了的不报');
  assert.deepEqual(buildC4ContextMap({}), { ok: false, error: 'EMPTY_SYSTEM_NAME' });
});

test('④ GET /api/world/self-diagnosis 与 /global-map 真实可调（读盘三份账、不写盘）；真通电体检全空', async (t) => {
  const dir = tmp('api'); const empty = tmp('empty');
  const lines = (a) => `${a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n')}\n`;
  fs.writeFileSync(path.join(dir, 'decisions.jsonl'), lines([{ success: false, source: 'ruleX', error: 'boom' }, { success: false, source: 'ruleX', error: 'boom' }, 'not-json{']));
  fs.writeFileSync(path.join(dir, 'dead_letters.jsonl'), lines([{ source: 'tool', reason: 'ENOENT x', raw: '' }]));
  fs.writeFileSync(path.join(dir, 'engineer_self.json'), JSON.stringify({ domains: { core: { n: 4, wins: 1, rate: 0.25 } } }));
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const app2 = createCageApp({ dataDir: empty, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); const p2 = (await app2.start()).port;
  t.after(async () => { await app.stop(); await app2.stop(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(empty, { recursive: true, force: true }); });
  const snap = (d) => fs.readdirSync(d).sort().map((n) => `${n}:${fs.statSync(path.join(d, n)).size}`).join(',');
  const before = snap(dir); const beforeEmpty = snap(empty);
  const d = await getJson(port, '/api/world/self-diagnosis?domain=core');
  assert.equal(d.status, 200);
  assert.deepEqual([d.json.ok, d.json.readOnly, d.json.thornCount, d.json.scanned], [true, true, 3, { events: 3, domains: 1 }], '坏行跳过，3 条真事件');
  assert.deepEqual([d.json.ruleRevisions.map((r) => r.ruleId), causeOf(d.json, 'MISSING_TOOL').count], [['ruleX'], 1]);
  assert.deepEqual([d.json.boundary.action, d.json.boundary.rate], ['ABSTAIN_OR_ESCALATE', 0.25], '边界评估读到了盘上的 engineer_self.json');
  assert.equal((await getJson(port, '/api/world/self-diagnosis?confirmC=0.2')).json.boundary.action, 'ASK_HUMAN');
  assert.equal((await getJson(port, '/api/world/self-diagnosis?caps=zz')).json.boundary.reason, 'MISSING_TOOL');
  const e = await getJson(p2, '/api/world/self-diagnosis');
  assert.deepEqual([e.status, e.json.thornCount, e.json.boundary.action], [200, 0, 'PROCEED'], '空数据目录不崩');
  const g = await getJson(port, '/api/world/global-map');
  assert.deepEqual([g.status, g.json.c4.system, g.json.c4.level, g.json.toolForm.toolIds, g.json.toolForm.modes], [200, 'newtype-cage', 'C4_SYSTEM_CONTEXT', ['read_file', 'edit_file', 'run_node_test'], ['builder', 'qa']]);
  assert.ok(g.json.c4.counts.dependedBy >= 2 && g.json.c4.boundaries.length >= 5);
  assert.deepEqual((await getJson(port, '/api/world/global-map?caps=run_mutation_verify')).json.toolForm.toolIds, ['read_file', 'run_node_test', 'run_mutation_verify']);
  const nope = await getJson(port, '/api/world/global-map?caps=nope');
  assert.deepEqual([nope.json.toolForm.ok, nope.json.toolForm.missingCaps], [false, ['nope']]);
  assert.equal(snap(dir), before, '只读：不许改 dataDir'); assert.equal(snap(empty), beforeEmpty);
  assert.deepEqual(checkArchitectureHealth('D:/newtype'), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  assert.deepEqual(checkArchitectureHealth(root), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});

test('⑤ caged_coder 真主循环：开场聚焦窗带边界自检+最小工具形态；测试失败 → 返回 JSON 带 selfDiagnosis；一路绿则不带', async (t) => {
  const ws = tmp('ws'); const dd = tmp('dd'); t.after(() => { fs.rmSync(ws, { recursive: true, force: true }); fs.rmSync(dd, { recursive: true, force: true }); });
  const mk = (msgs, seen) => async (_url, init) => { seen.push(JSON.parse(init.body)); const m = msgs.shift(); return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: m }] }) }; };
  const call = { role: 'assistant', content: '', tool_calls: [{ id: 'c1', function: { name: 'run_node_test', arguments: JSON.stringify({ test_files: ['tests/none.test.mjs'] }) } }] };
  const seen = [];
  const red = await runCagedCodingTask({ task: '修一下 core 并跑测试', workspace: ws, dataDir: dd, maxSteps: 4, fetchImpl: mk([call, { role: 'assistant', content: '完' }], seen) });
  const first = seen[0].messages[0].content;
  assert.match(first, /\[边界自检\] PROCEED\/WITHIN_BOUNDARY/); assert.match(first, /\[最小工具形态\] read_file,edit_file,run_node_test｜Mode:.*builder.*qa/);
  assert.equal(red.ok, false, '测试红了就交卷：Δ 含 TEST_NOT_GREEN，不得假报 ok:true');
  assert.ok(red.selfDiagnosis && red.selfDiagnosis.ok && red.selfDiagnosis.thornCount >= 1, JSON.stringify(red.selfDiagnosis));
  assert.equal(red.selfDiagnosis.boundaryCheck.action, 'PROCEED');
  const green = await runCagedCodingTask({ task: '只读看一眼 core', workspace: ws, dataDir: dd, maxSteps: 4, fetchImpl: mk([{ role: 'assistant', content: '没问题' }], []) });
  assert.deepEqual([green.ok, 'selfDiagnosis' in green], [true, false], '没失败就不附诊断');
  const vague = await runCagedCodingTask({ task: '弄', workspace: ws, dataDir: dd, maxSteps: 4, fetchImpl: mk([{ role: 'assistant', content: '?' }], seen) });
  assert.match(seen.at(-1).messages[0].content, /\[边界自检\] ASK_HUMAN\/LOW_CONFIRMATION/); assert.equal(vague.ok, true);
  const stuck = await runCagedCodingTask({ task: '看看 core', workspace: ws, dataDir: dd, maxSteps: 4, fetchImpl: mk([{ ...call }, { ...call }, { ...call }, { ...call }], []) });
  assert.deepEqual([stuck.ok, stuck.error], [false, 'max_steps_reached']);
  assert.ok(stuck.selfDiagnosis.thornCount >= 2 && causeOf(stuck.selfDiagnosis, 'CAPABILITY_OVERFLOW'), 'max_steps 耗尽归能力溢出');
});
