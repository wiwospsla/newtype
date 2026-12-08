// tests/adaptive_morph_cage.test.mjs — 可变形笼子：5 种内置形态 + FLOW_OPEN + 叠加 + 动态注册 + 三入口真通电（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMorphPolicy, registerMorphRule, evaluateCageMorph, morphSelfCheck, signalsFromQuery, NEVER_BLOCKED, FLOW_MODE } from '../core/adaptive_morph_cage.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { handleMcpMessage, MCP_TOOLS } from '../tools/mcp_server.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `morph-${n}-`));
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const ev = (signals, policy = createMorphPolicy()) => evaluateCageMorph(policy, signals);

test('① 行数 <=175 且零相对 import；world_facade 未被塞新核；三入口静态 import；MCP <=335 行', () => {
  const src = read('core/adaptive_morph_cage.mjs');
  assert.ok(src.split('\n').length <= 175, `core 行数 ${src.split('\n').length}`);
  assert.equal(/^\s*import\s/m.test(src) || /import\s*\(/.test(src), false, '核心模块必须零 import');
  assert.equal(read('core/world_facade.mjs').includes('adaptive_morph_cage'), false, 'world_facade 不许碰');
  for (const rel of ['tools/caged_coder.mjs', 'cage-app/admin_api.mjs', 'tools/mcp_server.mjs']) {
    assert.match(read(rel), /^import\s[^;]*from '\.\.\/core\/adaptive_morph_cage\.mjs';/m, `${rel} 必须静态 import`);
  }
  assert.ok(read('tools/mcp_server.mjs').split('\n').length <= 335);
  assert.match(read('tools/caged_coder.mjs'), /^import \{ registerCoderMicrokernelSources \} from '\.\/coder_microkernel_sources\.mjs';$/m, 'caged_coder 必须静态 import 抽出的微内核源模块');
  assert.match(read('tools/coder_microkernel_sources.mjs'), /id: 'adaptive_morph_cage'/, '微内核机会主义池里必须注册');
  assert.match(read('tools/caged_coder.mjs'), /cageMorph: morphNow\(\)/, '返回值必须挂 cageMorph');
});

test('② 5 种内置形态各自精准触发（含边界），其余信号不串台', () => {
  assert.deepEqual(ev({}).activeModes, [FLOW_MODE]);
  assert.equal(ev({}).primaryMode, FLOW_MODE);
  assert.deepEqual(ev({ envReady: true, confirmationC: 0.9 }).activeModes, [FLOW_MODE]);
  // PROBE_ONLY：envReady===false / C<0.5 / 未观测断言；C=0.5 不触发
  for (const s of [{ envReady: false }, { confirmationC: 0.49 }, { unobservedClaim: true }]) assert.deepEqual(ev(s).activeModes, ['PROBE_ONLY'], JSON.stringify(s));
  assert.deepEqual(ev({ confirmationC: 0.5 }).activeModes, [FLOW_MODE]);
  assert.deepEqual(ev({ envReady: undefined, unobservedClaim: false }).activeModes, [FLOW_MODE]);
  const probe = ev({ envReady: false });
  assert.ok(['edit_file', 'write_file', 'rollback_file'].every((t) => probe.blockedCapabilities.includes(t)));
  assert.ok(probe.allowedCapabilities.includes('read_file') && !probe.allowedCapabilities.includes('edit_file'));
  assert.equal(probe.escalate, false);
  // ANTI_COLLAPSE：封套路但绝不阻塞隔离分支探索
  for (const s of [{ proposerCollapsed: true }, { clicheHit: true }]) assert.deepEqual(ev(s).activeModes, ['ANTI_COLLAPSE'], JSON.stringify(s));
  const anti = ev({ clicheHit: true });
  assert.ok(anti.blockedCapabilities.includes('cliche_pattern') && !anti.blockedCapabilities.includes('isolated_branch_explore'));
  assert.ok(anti.allowedCapabilities.includes('isolated_branch_explore') && anti.escalate === false);
  // SANDBOX_LOCK：越界/高权限，拉响痛觉
  for (const s of [{ highPrivilegeHit: true }, { pathEscapeHit: true }]) { const r = ev(s); assert.deepEqual(r.activeModes, ['SANDBOX_LOCK'], JSON.stringify(s)); assert.equal(r.escalate, true); assert.ok(r.blockedCapabilities.includes('path_escape') && r.blockedCapabilities.includes('high_privilege_ops')); }
  // VERIFY_GATE：假绿 / 漏项>0 / 测试失败；漏项=0 不触发
  for (const s of [{ mutationFakeGreen: true }, { omittedCommitCount: 1 }, { testFailed: true }]) { const r = ev(s); assert.deepEqual(r.activeModes, ['VERIFY_GATE'], JSON.stringify(s)); assert.ok(r.blockedCapabilities.includes('deliver')); assert.ok(r.allowedCapabilities.includes('run_node_test')); }
  assert.deepEqual(ev({ omittedCommitCount: 0 }).activeModes, [FLOW_MODE]);
  assert.deepEqual(ev({ omittedCommitCount: -1, testFailed: false, mutationFakeGreen: false }).activeModes, [FLOW_MODE]);
  // DEL_ISOLATE：知识泄漏
  const del = ev({ knowledgeLeakHit: true });
  assert.deepEqual(del.activeModes, ['DEL_ISOLATE']); assert.ok(del.blockedCapabilities.includes('knowledge_leak_action'));
  assert.deepEqual(ev({ knowledgeLeakHit: false, clicheHit: 'yes' }).activeModes, [FLOW_MODE], '只认严格 true，字符串不算');
  assert.deepEqual(ev(null).activeModes, [FLOW_MODE]); assert.equal(evaluateCageMorph(null, {}).ok, false);
});

test('③ 多形态同时叠加：能力/指令取并集，escalate 取或，primary 取最高优先级', () => {
  const a = ev({ confirmationC: 0.2, clicheHit: true });
  assert.deepEqual(a.activeModes, ['PROBE_ONLY', 'ANTI_COLLAPSE']); assert.equal(a.primaryMode, 'PROBE_ONLY');
  assert.ok(a.blockedCapabilities.includes('write_file') && a.blockedCapabilities.includes('cliche_pattern'));
  assert.equal(a.directives.length, 2); assert.deepEqual(a.matchedRuleIds, ['probe_only', 'anti_collapse']);
  const b = ev({ highPrivilegeHit: true, omittedCommitCount: 2 });
  assert.deepEqual(b.activeModes, ['SANDBOX_LOCK', 'VERIFY_GATE']); assert.equal(b.primaryMode, 'SANDBOX_LOCK'); assert.equal(b.escalate, true);
  assert.ok(b.blockedCapabilities.includes('deliver') && b.blockedCapabilities.includes('path_escape'));
  const all = ev({ envReady: false, clicheHit: true, pathEscapeHit: true, testFailed: true, knowledgeLeakHit: true });
  assert.deepEqual(all.activeModes, ['SANDBOX_LOCK', 'VERIFY_GATE', 'DEL_ISOLATE', 'PROBE_ONLY', 'ANTI_COLLAPSE']);
  assert.equal(all.blockedCapabilities.length, new Set(all.blockedCapabilities).size, '能力去重');
});

test('④ registerMorphRule：动态加第 6 种形态；非法规则拒收；同 id 替换；自定义永远堵不了隔离探索；规则抛错不拖垮', () => {
  const p = createMorphPolicy();
  assert.equal(p.rules.length, 5);
  const ok = registerMorphRule(p, { id: 'budget_cap', morphMode: 'BUDGET_CAP', priority: 99, blockWhat: ['long_run', 'isolated_branch_explore'], when: (s) => s.tokensLeft < 100, directive: '预算见底' });
  assert.deepEqual([ok.ok, ok.replaced, ok.total], [true, false, 6]);
  const r = ev({ tokensLeft: 10, clicheHit: true }, p);
  assert.deepEqual(r.activeModes, ['BUDGET_CAP', 'ANTI_COLLAPSE']); assert.equal(r.primaryMode, 'BUDGET_CAP');
  assert.ok(r.blockedCapabilities.includes('long_run')); assert.ok(NEVER_BLOCKED.every((c) => !r.blockedCapabilities.includes(c)), '隔离探索不可堵');
  assert.deepEqual(ev({ tokensLeft: 500 }, p).activeModes, [FLOW_MODE]);
  assert.equal(registerMorphRule(p, { id: 'budget_cap', morphMode: 'B2', when: () => false }).replaced, true);
  assert.equal(p.rules.length, 6);
  for (const bad of [null, undefined, {}, { id: 'a', morphMode: 'A' }, { id: 'a', morphMode: 'A', when: 'x' }, { morphMode: 'A', when: () => true }, { id: 'a', when: () => true }, { id: '  ', morphMode: 'A', when: () => true }, { id: 'a', morphMode: '', when: () => true }]) {
    assert.deepEqual(registerMorphRule(p, bad), { ok: false, error: 'INVALID_RULE' }, JSON.stringify(bad));
  }
  assert.equal(p.rules.length, 6, '拒收不入表');
  assert.deepEqual(registerMorphRule(null, { id: 'z', morphMode: 'Z', when: () => true }), { ok: false, error: 'INVALID_POLICY' });
  const q = createMorphPolicy([{ id: 'boom', morphMode: 'BOOM', when: () => { throw new Error('x'); } }, { id: 'bad' }, { id: 'lo', morphMode: 'LOW', priority: 1, when: () => true }]);
  assert.deepEqual(q.rejected, ['bad']); assert.deepEqual(ev({}, q).activeModes, ['LOW']);
  assert.equal(createMorphPolicy().rules.length, 5, '内置表每次新拷贝，互不串台');
  const same = createMorphPolicy([{ id: 'x1', morphMode: 'M1', priority: 7, when: () => true }, { id: 'x2', morphMode: 'M2', priority: 7, when: () => true }]);
  assert.deepEqual(ev({}, same).activeModes, ['M1', 'M2'], '同优先级按注册先后');
});

test('⑤ signalsFromQuery 与 morphSelfCheck', () => {
  const sp = new URLSearchParams('envReady=0&conf=0.3&omitted=2&unobserved=1&collapsed=1&cliche=true&highPriv=1&escape=1&fakeGreen=1&testFailed=0&leak=1');
  assert.deepEqual(signalsFromQuery(sp), { envReady: false, confirmationC: 0.3, omittedCommitCount: 2, unobservedClaim: true, proposerCollapsed: true, clicheHit: true, highPrivilegeHit: true, pathEscapeHit: true, mutationFakeGreen: true, testFailed: false, knowledgeLeakHit: true });
  assert.deepEqual(signalsFromQuery(new URLSearchParams('')), {}); assert.deepEqual(signalsFromQuery(new URLSearchParams('envReady=1')), { envReady: true });
  const sc = morphSelfCheck();
  assert.equal(sc.ok, true, JSON.stringify(sc.failed)); assert.equal(sc.total, 10); assert.deepEqual(sc.failed, []);
});

test('⑥ GET /api/world/cage-morph 真起服务可调、免口令、不写盘；MCP cage_morph_eval 同口径', async (t) => {
  const dir = tmp('api');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const before = fs.readdirSync(dir).sort().join(',');
  const flow = await getJson(port, '/api/world/cage-morph');
  assert.equal(flow.status, 200); assert.deepEqual(flow.json.activeModes, [FLOW_MODE]); assert.equal(flow.json.readOnly, true);
  const r = await getJson(port, '/api/world/cage-morph?envReady=0&leak=1&fakeGreen=1&collapsed=1&selfCheck=1');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.activeModes, ['VERIFY_GATE', 'DEL_ISOLATE', 'PROBE_ONLY', 'ANTI_COLLAPSE']);
  assert.equal(r.json.primaryMode, 'VERIFY_GATE'); assert.equal(r.json.selfCheck.ok, true); assert.equal(r.json.signals.envReady, false);
  assert.equal(fs.readdirSync(dir).sort().join(','), before, '端点本身不许新增文件（cage-morph 调用前后 dataDir 文件清单必须一致）');
  const mdir = tmp('mcp');
  const call = (id, args) => handleMcpMessage({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'cage_morph_eval', arguments: args } }, { dataDir: mdir, rootDir: root });
  assert.ok(MCP_TOOLS.some((x) => x.name === 'cage_morph_eval'));
  const m = JSON.parse(call(1, { signals: { highPrivilegeHit: true, omittedCommitCount: 3 }, selfCheck: true }).result.content[0].text);
  assert.deepEqual(m.activeModes, ['SANDBOX_LOCK', 'VERIFY_GATE']); assert.equal(m.escalate, true); assert.equal(m.selfCheck.ok, true);
  assert.deepEqual(JSON.parse(call(2, {}).result.content[0].text).activeModes, [FLOW_MODE]);
  assert.deepEqual(JSON.parse(call(3, { signals: 'garbage' }).result.content[0].text).activeModes, [FLOW_MODE]);
  assert.equal(fs.readdirSync(mdir).length, 0, 'MCP 工具不写盘');
});

test('⑦ 真通电体检：D:/newtype ok:true，reverseDeps / orphans / fakeWired 全空', () => {
  assert.deepEqual(checkArchitectureHealth('D:/newtype'), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  assert.deepEqual(checkArchitectureHealth(root), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
