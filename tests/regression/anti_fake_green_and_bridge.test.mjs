// tests/regression/anti_fake_green_and_bridge.test.mjs — 反假绿（严格 ok / 真因果闭环 / 模型统一 / 永不碰 tools）+ 统一外部软件安全桥接
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createCageApp } from '../../cage-app/proxy.mjs';
import { dispatchFromAnyPoint, getGovernorBodyStatus } from '../../cage-app/web_body_dispatch.mjs';
import { generatePlanViaCage } from '../../cage-app/governor_taskflow_studio.mjs';
import { selectModelByNetwork, getActiveModelChoice, diagnoseModelParams, speedTestModels } from '../../cage-app/model_health_engine.mjs';
import { createExternalBridgeManager, BRIDGE_STATES } from '../../cage-app/external_bridge_engine.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const postJson = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const savedKey = process.env.DEEPSEEK_API_KEY; const savedHome = process.env.DSH_HOME; const emptyHome = mk('afg-home-');
delete process.env.DEEPSEEK_API_KEY; process.env.DSH_HOME = emptyHome;
test.after(() => { if (savedKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = savedKey; if (savedHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = savedHome; fs.rmSync(emptyHome, { recursive: true, force: true }); });
const okLlm = (text, seen = []) => async (url, init) => { seen.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: text } }], usage: { total_tokens: 3 } }), text: async () => '' }; };
const PLAN = '1. 接入外部软件\n  1.1 探测接口\n2. 验证结果';

test('反假绿 1 · plan 失败或抛异常时 dispatchFromAnyPoint 绝不返回 ok:true', async () => {
  const d = mk('afg1-');
  try {
    const empty = await generatePlanViaCage({ prompt: '   ' }); assert.equal(empty.ok, false);
    const r = await dispatchFromAnyPoint({ instruction: '   ', rootDir: ROOT, dataDir: d }); assert.equal(r.ok, false);
    // 本地回退（无密钥）：诚实标记为 warn，且明确只是方案、没有执行
    const fb = await dispatchFromAnyPoint({ instruction: '修复 cage-app/proxy.mjs 的报错', rootDir: ROOT, dataDir: d, fetchImpl: okLlm(PLAN) });
    assert.equal(fb.plan.source, 'local_fallback'); assert.equal(fb.executed, false); assert.equal(fb.state, fb.ok ? 'PLANNED' : 'FAILED');
    assert.ok(fb.activatedOrgans.some((o) => o.kind === 'exoskeleton' && o.status === 'warn'), '本地回退必须标 warn，不能标 ok');
    // 收集器 record 抛错不拖垮主调度，且被记录
    const boom = { record() { throw new Error('collector-boom'); }, getHealth: () => null, recent: () => [] };
    const c = await dispatchFromAnyPoint({ instruction: '修复报错', rootDir: ROOT, dataDir: d, collector: boom, fetchImpl: okLlm(PLAN) });
    assert.ok(c.collectorErrors.length > 0 && c.collectorErrors[0].includes('collector-boom'));
    assert.ok(c.activatedOrgans.length >= 5, '主调度照常跑完');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('反假绿 2 · 前 3 器官真实进入发给 DeepSeek 的请求体 messages[0].content', async () => {
  const d = mk('afg2-'); const seen = []; process.env.DEEPSEEK_API_KEY = 'sk-test-fake';
  try {
    const bundle = { activitySpace: { entryKind: 'repo_node', node: 'ZZ_NODE_MARK', ripple: { hops: 'RIPPLE_MARK' } }, governorTranslation: { mode: 'all', contract: { c: 'CONTRACT_MARK' } }, thinkingAudit: { hiddenPremises: ['AUDIT_MARK'] }, activeModel: 'model-x' };
    const r = await generatePlanViaCage({ prompt: '做一个方案', fetchImpl: okLlm(PLAN, seen), contextBundle: bundle });
    assert.equal(r.source, 'deepseek_cage'); const c0 = seen[0].messages[0].content;
    for (const m of ['ZZ_NODE_MARK', 'RIPPLE_MARK', 'CONTRACT_MARK', 'AUDIT_MARK']) assert.ok(c0.includes(m), `${m} 必须进入请求体`);
    assert.deepEqual(r.contextApplied, { hasActivitySpace: true, hasGovernorTranslation: true, hasThinkingAudit: true, hasSmartContext: false, modelResolved: 'model-x' });
    const plain = []; await generatePlanViaCage({ prompt: '做一个方案', fetchImpl: okLlm(PLAN, plain) });
    assert.ok(!plain[0].messages[0].content.includes('ZZ_NODE_MARK'), '没传上下文就没有这些内容（对照）');
    // 端到端：dispatch 真把自算的 3 个器官结果喂进去
    const e2e = []; const dr = await dispatchFromAnyPoint({ entryPoint: 'cage-app/proxy.mjs', instruction: '修复 cage-app/proxy.mjs', rootDir: ROOT, dataDir: d, fetchImpl: okLlm(PLAN, e2e) });
    assert.equal(dr.plan.source, 'deepseek_cage'); assert.deepEqual([dr.plan.contextApplied.hasActivitySpace, dr.plan.contextApplied.hasGovernorTranslation, dr.plan.contextApplied.hasThinkingAudit], [true, true, true]);
    assert.ok(e2e[0].messages[0].content.includes('cage-app/proxy.mjs') && e2e[0].messages[0].content.includes('统御官契约约束'));
  } finally { delete process.env.DEEPSEEK_API_KEY; fs.rmSync(d, { recursive: true, force: true }); }
});

test('反假绿 3 · 全失败不覆盖原激活模型；dispatch 自动读激活模型；肢体与故障指标诚实', async () => {
  const d = mk('afg3-'); process.env.DEEPSEEK_API_KEY = 'sk-test-fake'; const seen = [];
  try {
    const good = await selectModelByNetwork({ strategy: 'manual', preferredModel: 'saved-model-1', dataDir: d }); assert.equal(good.ok, true);
    const file = path.join(d, 'active_model_choice.json'); const before = fs.readFileSync(file, 'utf8');
    const down = await selectModelByNetwork({ candidates: [{ id: 'a', model: 'a', upstream: 'http://127.0.0.1:1/v1' }], strategy: 'fastest', dataDir: d, fetchImpl: async () => ({ status: 500, text: async () => '' }) });
    assert.deepEqual([down.ok, down.degraded, down.error, down.persisted], [false, true, 'ALL_CANDIDATES_UNHEALTHY', false]);
    assert.equal(fs.readFileSync(file, 'utf8'), before, '磁盘上原正常激活模型一字未改'); assert.equal(getActiveModelChoice(d).active.model, 'saved-model-1');
    const r = await dispatchFromAnyPoint({ instruction: '做个方案', rootDir: ROOT, dataDir: d, fetchImpl: okLlm(PLAN, seen) });
    assert.equal(r.resolvedModel, 'saved-model-1'); assert.equal(r.modelSource, 'active_choice'); assert.equal(seen[0].model, 'saved-model-1');
    const ex = await dispatchFromAnyPoint({ instruction: '做个方案', model: 'm-explicit', rootDir: ROOT, dataDir: d, fetchImpl: okLlm(PLAN) }); assert.deepEqual([ex.resolvedModel, ex.modelSource], ['m-explicit', 'explicit']);
    const def = await dispatchFromAnyPoint({ instruction: '做个方案', rootDir: ROOT, dataDir: mk('afg3b-'), fetchImpl: okLlm(PLAN) }); assert.deepEqual([def.resolvedModel, def.modelSource], ['deepseek-chat', 'default']);
    const st = getGovernorBodyStatus({ rootDir: ROOT, dataDir: d, limbs: { limbs: [{ id: 'x', source: 'mcp_servers' }], sourceErrors: [] } });
    assert.equal(st.limbs.toolsUntouched, true); assert.equal(st.limbs.registeredCount, 1); assert.equal(typeof st.limbs.liveAvailableCount, 'number');
    assert.equal(getGovernorBodyStatus({ rootDir: ROOT, dataDir: d, limbs: { limbs: [], sourceErrors: ['boom'] } }).limbs.allLimbsOpen, false, '来源报错且 0 肢体不得硬编码 true');
    assert.equal(st.recentFaultsStatus, 'uncollected'); fs.writeFileSync(path.join(d, 'collector_events.jsonl'), '');
    assert.equal(getGovernorBodyStatus({ rootDir: ROOT, dataDir: d }).recentFaultsStatus, 'ok');
    const sp = await speedTestModels({ candidates: [{ id: 'a', model: 'a', upstream: 'http://x.test/v1' }], fetchImpl: async () => ({ status: 200, text: async () => { throw new Error('body-broken'); } }) });
    assert.equal(sp.results[0].ok, false); assert.equal(sp.results[0].latencyKind, 'probe_header'); assert.equal(typeof sp.results[0].connectHeaderMs, 'number');
  } finally { delete process.env.DEEPSEEK_API_KEY; fs.rmSync(d, { recursive: true, force: true }); }
});

test('反假绿 4 · diagnoseModelParams 永不碰 tools：autoFixedPayload.tools 与原值深度全等', () => {
  const eph = { type: 'ephemeral' }; const blk = () => ({ type: 'text', text: 'x', cache_control: { ...eph } });
  const tools = [{ name: 't1', description: 'd', input_schema: { type: 'object' }, cache_control: { type: 'ephemeral' } }, { name: 't2', cache_control: { type: 'forever' } }];
  const payload = { model: 'claude-haiku-5-5', max_tokens: 500, tools, system: [blk(), blk(), blk()], messages: [{ role: 'user', content: [blk(), blk()] }] };
  const toolsBefore = JSON.stringify(payload.tools); const r = diagnoseModelParams(payload);
  assert.ok(r.issues.some((i) => i.code === 'ANTHROPIC_CACHE_BREAKPOINTS_EXCEEDED')); assert.equal(JSON.stringify(payload.tools), toolsBefore, '入参 tools 不变');
  assert.deepEqual(r.autoFixedPayload.tools, tools); assert.equal(JSON.stringify(r.autoFixedPayload.tools), toolsBefore, 'tools 1 字节未改');
  const kept = [...r.autoFixedPayload.system, ...r.autoFixedPayload.messages[0].content].filter((b) => b.cache_control).length;
  assert.ok(kept < 5, '只从 system/messages 裁剪多余断点');
});

test('统一外部软件桥接状态机：10 原语全流程 + 幂等 + 超时/崩溃熔断 + 不可逆诚实', async () => {
  const d = mk('afg5-'); const calls = [];
  try {
    const m = createExternalBridgeManager({ dataDir: d, defaultTimeoutMs: 200, drivers: { cli_mcp_client: Object.assign(async (a) => { calls.push(a.type); return { done: a.type }; }, { probe: async () => ({ healthy: true, target: 'CONNECTED' }) }) } });
    assert.deepEqual(m.listBridges().bridges.map((b) => b.id).sort(), ['cli_mcp_client', 'desktop_plugin_bridge', 'vrm_file_workflow']); assert.ok(BRIDGE_STATES.includes('ISOLATED'));
    const id = 'cli_mcp_client';
    assert.equal((await m.execute(id, { type: 'file_edit' })).error, 'INVALID_STATE', '未接入不得执行');
    assert.equal((await m.discover(id)).state, 'DISCOVERED'); assert.equal((await m.connect(id)).state, 'HANDSHAKING');
    const pr = await m.probe(id); assert.equal(pr.state, 'READY'); assert.ok(m.capabilities(id).capabilities.length >= 2); assert.equal((await m.attach(id)).state, 'ATTACHED');
    const snap = await m.snapshot(id, { file: 'a.txt', content: 'old' }); assert.equal(snap.ok, true); assert.ok(fs.existsSync(path.join(d, 'bridge_snapshots', `${snap.snapshotId}.json`)));
    const e1 = await m.execute(id, { type: 'file_edit', idempotencyKey: 'k1' }); assert.equal(e1.ok, true); assert.equal(e1.reversible, true); assert.equal(e1.state, 'VERIFYING');
    const e2 = await m.execute(id, { type: 'file_edit', idempotencyKey: 'k1' }); assert.equal(e2.replayed, true); assert.equal(calls.length, 1, '幂等键防重放：驱动只被调用一次');
    const v = await m.verify(id, e1.receiptId, async () => ({ matches: true })); assert.equal(v.verified, true); assert.equal(v.independent, true); assert.equal(v.state, 'ATTACHED');
    const rb = await m.rollback(id, snap.snapshotId); assert.equal(rb.ok, true); assert.equal(rb.reversible, true); assert.equal(rb.result.restored.content, 'old');
    const snap2 = await m.snapshot(id, { n: 2 }); const irr = await m.execute(id, { type: 'mcp_call' }); assert.equal(irr.reversible, false);
    const nrb = await m.rollback(id, snap2.snapshotId); assert.equal(nrb.ok, false); assert.equal(nrb.reversible, false); assert.equal(nrb.error, 'NOT_REVERSIBLE');
    const dt = await m.detach(id); assert.equal(dt.state, 'DISCONNECTED'); assert.equal(dt.externalSoftwareUntouched, true);
    // 内置适配器无驱动：诚实 NO_DRIVER + DEGRADED，不得假绿 READY，也不得 attach/execute
    await m.discover('vrm_file_workflow'); await m.connect('vrm_file_workflow'); const nd = await m.probe('vrm_file_workflow');
    assert.deepEqual([nd.transport, nd.healthy, nd.state], ['NO_DRIVER', false, 'DEGRADED']); assert.equal((await m.attach('vrm_file_workflow')).error, 'INVALID_STATE');
    // 崩溃 → ISOLATED，不抛出，其他桥不受影响
    const ok = { id: 'crashy', name: 'c', discover: () => ({ found: true }), connect: () => ({}), probe: () => ({ healthy: true, target: 'CONNECTED' }), attach: () => ({}), execute: () => { throw new Error('adapter-crash'); }, capabilities: [{ type: 'x', reversible: true }] };
    assert.equal(m.registerAdapter(ok).ok, true); await m.discover('crashy'); await m.connect('crashy'); await m.probe('crashy'); await m.attach('crashy');
    const bad = await m.execute('crashy', { type: 'x' }); assert.equal(bad.ok, false); assert.equal(bad.state, 'ISOLATED');
    assert.equal((await m.execute('crashy', { type: 'x' })).error, 'BRIDGE_ISOLATED'); assert.notEqual(m.listBridges().bridges.find((b) => b.id === 'vrm_file_workflow').state, 'ISOLATED', '别的桥不受影响');
    // 超时 → ISOLATED
    m.registerAdapter({ id: 'slow', discover: () => ({ found: true }), connect: () => ({}), probe: () => ({ healthy: true, target: 'CONNECTED' }), attach: () => ({}), execute: () => new Promise(() => {}) });
    for (const s of ['discover', 'connect', 'probe', 'attach']) await m[s]('slow');
    const to = await m.execute('slow', { type: 'x', timeoutMs: 30 }); assert.equal(to.state, 'ISOLATED'); assert.match(to.detail, /TIMEOUT/);
    assert.equal((await m.detach('slow')).state, 'DISCONNECTED'); assert.equal((await m.detach('nope')).error, 'BRIDGE_NOT_FOUND');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('真实 HTTP /api/bridge/* 全 200 + 说明文档存在非空', async () => {
  const d = mk('afg6-'); const up = http.createServer((q, s) => { q.resume(); q.on('end', () => { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{}'); }); }); await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 }); const { port } = await app.start(); const base = `http://127.0.0.1:${port}`;
  try {
    const l = await fetch(`${base}/api/bridge/list`); assert.equal(l.status, 200); assert.equal((await l.json()).count, 3);
    const p = await postJson(`${base}/api/bridge/probe`, { id: 'cli_mcp_client' }); assert.equal(p.status, 200); assert.equal((await p.json()).state, 'DEGRADED', '无驱动绝不假绿 READY');
    const a = await postJson(`${base}/api/bridge/attach`, { id: 'cli_mcp_client' }); assert.equal(a.status, 400, '无驱动不可 attach');
    const ex = await postJson(`${base}/api/bridge/execute`, { id: 'cli_mcp_client', action: 'file_edit', idempotencyKey: 'h1' }); assert.equal(ex.status, 400, '未接入不得执行');
    const dt = await postJson(`${base}/api/bridge/detach`, { id: 'cli_mcp_client' }); assert.equal(dt.status, 200); assert.equal((await dt.json()).state, 'DISCONNECTED');
    assert.equal((await postJson(`${base}/api/bridge/probe`, { id: 'nope' })).status, 404);
    assert.ok(fs.statSync(path.join(ROOT, 'docs', '外部软件接入与使用说明.txt')).size > 200);
  } finally { await app.stop?.(); up.close(); fs.rmSync(d, { recursive: true, force: true }); }
});
