// tests/regression/growth_adaptation_and_stdio_bridge.test.mjs — 渐进自主授权 / 自成长≠自适应 / 最小信封+拔器官 / 真 stdio JSON-RPC 子进程桥接 / 真 HTTP
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createCageApp } from '../../cage-app/proxy.mjs';
import { createExternalBridgeManager } from '../../cage-app/external_bridge_engine.mjs';
import { createAutonomyState, recordCultivationStep, createEvolutionStore, recordSelfGrowth, recordAdaptationCandidate, approveAdaptation, effectivePreference, createEventEnvelope, selectTaskLeader, EVOLUTION_MODES } from '../../core/growth_and_adaptation.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const postJson = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const human = { approvedByHuman: true, ok: true };

test('核纯度 · <=175 行、零 import、全仓无 .split 单换行字面量', () => {
  const src = fs.readFileSync(path.join(ROOT, 'core', 'growth_and_adaptation.mjs'), 'utf8');
  assert.ok(src.split(/\r?\n/).length <= 175); assert.ok(!/^\s*import\s/m.test(src) && !/require\(/.test(src));
  for (const f of ['core/growth_and_adaptation.mjs', 'cage-app/external_bridge_engine.mjs', 'cage-app/exoskeleton_routes.mjs']) assert.ok(!fs.readFileSync(path.join(ROOT, f), 'utf8').includes(".split('\\n')"), f);
});

test('4-1 渐进自主授权：前 4 次人工保持、第 5 次晋升、高风险仍暂停、失败/接管立即降级', () => {
  let s = createAutonomyState('code'); const frozen = JSON.stringify(s);
  for (let i = 1; i <= 4; i += 1) { const r = recordCultivationStep(s, { action: `a${i}`, ...human }); assert.equal(r.state.stage, 'HUMAN_GUIDED'); assert.equal(r.autonomyDecision, 'REQUIRE_HUMAN_CONFIRM'); assert.equal(r.stageChanged, false); s = r.state; }
  assert.equal(JSON.stringify(createAutonomyState('code')), frozen, '纯函数：不改入参');
  const fifth = recordCultivationStep(s, { action: 'a5', ...human }); assert.equal(fifth.state.stage, 'SCOPED_AUTONOMY'); assert.equal(fifth.stageChanged, true); assert.equal(fifth.autonomyDecision, 'AUTO_EXECUTE_IN_SCOPE'); s = fifth.state;
  assert.equal(recordCultivationStep(s, { action: 'rm -rf', highRisk: true }).autonomyDecision, 'PAUSE_HIGH_RISK');
  assert.equal(recordCultivationStep(s, { action: 'edit' }).autonomyDecision, 'AUTO_EXECUTE_IN_SCOPE');
  const fail = recordCultivationStep(s, { action: 'deploy', ok: false, highRisk: true }); assert.deepEqual([fail.state.stage, fail.autonomyDecision], ['HUMAN_GUIDED', 'HALT_AND_HANDOVER']);
  const tk = recordCultivationStep(s, { action: 'x', humanTakeover: true }); assert.deepEqual([tk.state.stage, tk.state.cultivations], ['HUMAN_GUIDED', 0]);
  // 反例：人工培养里带失败的不算有效培养，5 次凑不够
  let t = createAutonomyState('d'); for (let i = 0; i < 5; i += 1) t = recordCultivationStep(t, { approvedByHuman: true, ok: i !== 2 }).state; assert.equal(t.stage, 'HUMAN_GUIDED'); assert.equal(t.cultivations, 4);
  // 受监督自动：连续自主稳定后晋升，预算用尽转人工
  let u = s; let last; for (let i = 0; i < 5; i += 1) { last = recordCultivationStep(u, { action: `auto${i}` }); u = last.state; } assert.equal(u.stage, 'SUPERVISED_AUTO');
  const tiny = { ...u, maxAutoBudget: u.autoUsed + 1 }; assert.equal(recordCultivationStep(tiny, { action: 'more' }).autonomyDecision, 'REQUIRE_HUMAN_CONFIRM');
});

test('4-3 自成长与自适应严格分离：无实证拒写、候选→审核→版本→回滚、数据互不污染', () => {
  const st = createEvolutionStore(); assert.deepEqual(Object.values(EVOLUTION_MODES), ['self_growth', 'self_adaptation']);
  assert.equal(recordSelfGrowth(st, { capability: '更快定位', strategy: '先读调用点' }).error, 'EVIDENCE_REQUIRED'); assert.equal(st.growth.length, 0);
  assert.equal(recordSelfGrowth(st, { capability: '更快定位', strategy: '先读调用点', evidenceRef: 'tests/x.test.mjs#L3' }).ok, true); assert.equal(st.growth.length, 1);
  const c = recordAdaptationCandidate(st, { targetEnv: 'blender', userPreference: '输出简短', observation: '用户三次说太长', confidence: 7 }); assert.equal(c.ok, true); assert.equal(c.candidate.confidence, 1);
  assert.equal(st.activeAdaptations.length, 0, '候选不直接生效'); assert.equal(st.growth.length, 1, '自适应不污染自成长库');
  assert.equal(recordAdaptationCandidate(st, {}).ok, false);
  const ap = approveAdaptation(st, c.candidate.id, { approve: true }); assert.equal(ap.entry.version, 1); assert.equal(st.candidates.length, 0); assert.equal(st.activeAdaptations.length, 1);
  assert.deepEqual([effectivePreference(st).source, effectivePreference(st, '这次写详细点').value], ['self_adaptation', '这次写详细点']);
  assert.equal(effectivePreference(st, '这次写详细点').source, 'user_explicit');
  assert.equal(approveAdaptation(st, 'nope').error, 'CANDIDATE_NOT_FOUND');
  const rb = approveAdaptation(st, '1', { rollback: true }); assert.equal(rb.ok, true); assert.equal(st.activeAdaptations.length, 0); assert.equal(st.growth.length, 1);
  const c2 = recordAdaptationCandidate(st, { userPreference: '别用表格' }); assert.equal(approveAdaptation(st, c2.candidate.id, { approve: false }).approved, false); assert.equal(st.activeAdaptations.length, 0);
});

test('4-2 最小信封保留私有 payload；拔掉 go_player 等器官后主导降级而非瘫痪', () => {
  const payload = { board: [[1, 0], [0, 2]], 私有: { k: 'v' } };
  const e = createEventEnvelope({ taskId: 't1', source: 'go_player', target: 'governor', payload, evidenceRefs: ['a', '', 'b'] });
  assert.equal(e.valid, true); assert.deepEqual(e.payload, payload); assert.deepEqual(e.evidenceRefs, ['a', 'b']);
  const bad = createEventEnvelope({ source: 'x' }); assert.deepEqual([bad.valid, bad.missing], [false, ['taskId', 'target']]);
  const all = ['governor', 'exoskeleton', 'go_player'];
  assert.deepEqual([selectTaskLeader({ domain: '围棋', availableOrgans: all }).leader, selectTaskLeader({ domain: '围棋', availableOrgans: all }).degraded], ['go_player', false]);
  const pulled = selectTaskLeader({ domain: '围棋', availableOrgans: ['governor', 'exoskeleton'] }); assert.deepEqual([pulled.leader, pulled.degraded], ['governor', true]);
  assert.equal(selectTaskLeader({ domain: '围棋', availableOrgans: ['exoskeleton'] }).leader, 'exoskeleton');
  const none = selectTaskLeader({ domain: '围棋', availableOrgans: [] }); assert.deepEqual([none.leader, none.degraded], [null, true]);
});

const CHILD = `const rl = require('node:readline').createInterface({ input: process.stdin });
const caps = [{ type: 'file_edit', reversible: true }, { type: 'mcp_call', reversible: false }];
rl.on('line', (line) => { const m = JSON.parse(line); const r = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');
  process.stderr.write('log ' + m.method + '\\n');
  if (m.method === 'crash') process.exit(3);
  if (m.method === 'execute' && m.params && m.params.type === 'boom') process.exit(7);
  if (m.method === 'probe') return r({ healthy: true, target: 'CONNECTED', capabilities: caps });
  if (m.method === 'discover') return r({ found: true, capabilities: caps });
  if (m.method === 'verify') return r({ verified: true });
  if (m.method === 'snapshot') return r({ captured: m.params });
  if (m.method === 'rollback') return r({ restored: m.params && m.params.payload });
  r({ ok: true, echo: m.method, pid: process.pid }); });
`;

test('4-4 无驱动默认桥诚实 NO_DRIVER/DEGRADED，3 维证据独立', async () => {
  const d = mk('gs-nd-');
  try {
    const m = createExternalBridgeManager({ dataDir: d }); const id = 'desktop_plugin_bridge';
    await m.discover(id); await m.connect(id); const p = await m.probe(id);
    assert.deepEqual([p.transport, p.healthy, p.state, p.target], ['NO_DRIVER', false, 'DEGRADED', 'UNKNOWN']); assert.ok(Object.values(p.capabilities).every((x) => x === 'UNAVAILABLE'));
    assert.equal((await m.attach(id)).ok, false);
    const inj = createExternalBridgeManager({ dataDir: d, drivers: { desktop_plugin_bridge: async () => ({ done: 1 }) } }); await inj.discover(id); await inj.connect(id);
    const q = await inj.probe(id); assert.deepEqual([q.state, q.transport, q.target], ['DEGRADED', 'CONNECTED', 'UNKNOWN'], '驱动没有 probe 证明目标在线：未知绝不当健康，不进 READY'); assert.ok(Object.values(q.capabilities).every((x) => x === 'UNAVAILABLE'));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('4-4 真 child_process.spawn stdio JSON-RPC：全流程 + 3 维证据全真 + 崩溃熔断不拖垮主进程', async () => {
  const d = mk('gs-stdio-'); const script = path.join(d, 'adapter.cjs'); fs.writeFileSync(script, CHILD);
  const m = createExternalBridgeManager({ dataDir: d, defaultTimeoutMs: 3000 });
  try {
    assert.equal(m.attachStdioProcessAdapter('bad id!', { command: process.execPath }).ok, false); assert.equal(m.attachStdioProcessAdapter('x', {}).error, 'INVALID_COMMAND');
    const reg = m.attachStdioProcessAdapter('stdio_a', { command: process.execPath, args: [script] }); assert.equal(reg.ok, true);
    assert.equal(m.attachStdioProcessAdapter('stdio_a', { command: process.execPath, args: [script] }).error, 'ADAPTER_ALREADY_REGISTERED');
    const id = 'stdio_a'; assert.equal((await m.discover(id)).state, 'DISCOVERED'); assert.equal((await m.connect(id)).state, 'HANDSHAKING');
    const p = await m.probe(id); assert.deepEqual([p.state, p.healthy, p.transport, p.target], ['READY', true, 'CONNECTED', 'CONNECTED']);
    assert.deepEqual(p.capabilities, { file_edit: 'AVAILABLE', mcp_call: 'AVAILABLE' });
    assert.equal((await m.attach(id)).state, 'ATTACHED'); const snap = await m.snapshot(id, { f: 'old' }); assert.equal(snap.ok, true);
    const ex = await m.execute(id, { type: 'file_edit' }); assert.equal(ex.ok, true); assert.equal(ex.result.echo, 'execute'); assert.equal(ex.reversible, true); assert.notEqual(ex.result.pid, process.pid, '真跨进程');
    const v = await m.verify(id, ex.receiptId); assert.equal(v.verified, true); assert.equal(v.independent, false); assert.equal(m.listBridges().bridges.find((b) => b.id === id).evidence.capabilities.file_edit, 'AVAILABLE', '适配器自报不升级为 VERIFIED');
    assert.equal((await m.rollback(id, snap.snapshotId)).result.restored.f, 'old');
    assert.equal((await m.detach(id)).state, 'DISCONNECTED');
    // 崩溃：子进程中途退出 → 该桥 ISOLATED，主进程继续存活，其他桥不受影响
    m.attachStdioProcessAdapter('stdio_b', { command: process.execPath, args: [script] }); const b = 'stdio_b';
    await m.discover(b); await m.connect(b); await m.probe(b); await m.attach(b);
    const crash = await m.execute(b, { type: 'boom' }); assert.equal(crash.ok, false); assert.equal(crash.state, 'ISOLATED');
    const view = m.listBridges().bridges.find((x) => x.id === b); assert.deepEqual([view.evidence.transport, view.evidence.target], ['ERROR', 'UNAVAILABLE']);
    assert.equal((await m.execute(b, { type: 'file_edit' })).error, 'BRIDGE_ISOLATED'); assert.notEqual(m.listBridges().bridges.find((x) => x.id === 'cli_mcp_client').state, 'ISOLATED');
    // 超时：子进程不应答 → 超时熔断并 kill
    const hang = path.join(d, 'hang.cjs'); fs.writeFileSync(hang, 'process.stdin.resume(); setInterval(() => {}, 1000);');
    m.attachStdioProcessAdapter('stdio_c', { command: process.execPath, args: [hang], timeoutMs: 150 }); const to = await m.discover('stdio_c'); assert.equal(to.state, 'ISOLATED'); assert.match(to.detail, /TIMEOUT/);
    // 命令不存在 → 熔断而不抛
    m.attachStdioProcessAdapter('stdio_d', { command: path.join(d, 'no-such-binary') }); assert.equal((await m.discover('stdio_d')).state, 'ISOLATED');
  } finally { for (const x of ['stdio_a', 'stdio_b', 'stdio_c', 'stdio_d']) await m.detach(x); fs.rmSync(d, { recursive: true, force: true }); }
});

test('真实 HTTP /api/evolution/* 全 200，状态跨请求累积，拔器官仍运转', async () => {
  const d = mk('gs-http-'); const up = http.createServer((q, s) => { q.resume(); q.on('end', () => { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{}'); }); }); await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 }); const { port } = await app.start(); const base = `http://127.0.0.1:${port}`;
  try {
    const s0 = await fetch(`${base}/api/evolution/state`); assert.equal(s0.status, 200); assert.deepEqual((await s0.json()).self_growth.capabilities, []);
    let last; for (let i = 0; i < 5; i += 1) { const r = await postJson(`${base}/api/evolution/cultivate`, { domain: 'http', action: `a${i}`, approvedByHuman: true }); assert.equal(r.status, 200); last = await r.json(); }
    assert.equal(last.state.stage, 'SCOPED_AUTONOMY'); assert.equal(last.stageChanged, true);
    const g = await postJson(`${base}/api/evolution/mode`, { mode: 'self_growth', capability: 'c', strategy: 's' }); assert.equal(g.status, 400);
    assert.equal((await postJson(`${base}/api/evolution/mode`, { mode: 'self_growth', capability: 'c', strategy: 's', evidenceRef: 'e' })).status, 200);
    const cand = await (await postJson(`${base}/api/evolution/mode`, { mode: 'self_adaptation', userPreference: '简短' })).json(); assert.equal(cand.ok, true);
    assert.equal((await postJson(`${base}/api/evolution/mode`, { mode: 'self_adaptation', op: 'approve', id: cand.candidate.id })).status, 200);
    assert.equal((await postJson(`${base}/api/evolution/mode`, { mode: 'nope' })).status, 400);
    const st = await (await fetch(`${base}/api/evolution/state`)).json(); assert.equal(st.self_adaptation.activeAdaptations.length, 1); assert.equal(st.self_growth.capabilities.length, 1); assert.equal(st.autonomy[0].stage, 'SCOPED_AUTONOMY');
    const env = await postJson(`${base}/api/evolution/dispatch-envelope`, { taskId: 't', source: 'a', target: 'b', domain: '围棋', payload: { 私有: 1 }, disabledOrgans: ['go_player', 'bridge'] });
    assert.equal(env.status, 200); const eb = await env.json(); assert.deepEqual(eb.envelope.payload, { 私有: 1 }); assert.deepEqual([eb.leader.leader, eb.leader.degraded], ['governor', true]);
    assert.equal((await postJson(`${base}/api/evolution/dispatch-envelope`, { source: 'a' })).status, 400);
  } finally { await app.stop?.(); up.close(); fs.rmSync(d, { recursive: true, force: true }); }
});
