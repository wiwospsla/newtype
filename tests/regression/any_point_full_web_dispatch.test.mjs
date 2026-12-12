// tests/regression/any_point_full_web_dispatch.test.mjs — 任意点输入指令 = 调动全网全肢体 + 统御官身体全知汇报 + DS 一键深度方案
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createCageApp } from '../../cage-app/proxy.mjs';
import { createDataCollector } from '../../cage-app/data_collector_engine.mjs';
import { getGovernorBodyStatus, dispatchFromAnyPoint } from '../../cage-app/web_body_dispatch.mjs';
import { generatePlanViaCage, parseTxtToFractalTree, exportPlanTxt } from '../../cage-app/governor_taskflow_studio.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const postJson = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const walk = (n, out = []) => { out.push(n); (n.children ?? []).forEach((c) => walk(c, out)); return out; };
// 隔离真实密钥：测试里不许碰用户的 DeepSeek 密钥，也不许真连外网
const savedKey = process.env.DEEPSEEK_API_KEY; const savedHome = process.env.DSH_HOME;
const emptyHome = mk('apd-home-'); delete process.env.DEEPSEEK_API_KEY; process.env.DSH_HOME = emptyHome;
test.after(() => { if (savedKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = savedKey; if (savedHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = savedHome; fs.rmSync(emptyHome, { recursive: true, force: true }); });

const VROID = ['接入 VRoid 捏人工具并自动生成角色', '  生成服装贴图和图层，分步编排流程', '  预览后微调界面交互', '  出错能回滚快照并导出测试记录'].join('\n');
const fakeLlm = (text) => async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: text } }], usage: { total_tokens: 7 } }), text: async () => '' });

test('场景 1 · 跨领域外接（VRoid）从 /governor 注入：全肢体开放、≥5 器官、能力≥2、方案无废话', async () => {
  const d = mk('apd1-'); const collector = createDataCollector({ dataDir: d }); process.env.DEEPSEEK_API_KEY = 'sk-test-fake'; // 只给 fakeLlm 用，不会外发
  try {
    const r = await dispatchFromAnyPoint({ entryPoint: '/governor', instruction: VROID, rootDir: ROOT, dataDir: d, collector, fetchImpl: fakeLlm('1. 接入 VRoid 外接插件\n  1.1 控制 VRM 导出\n2. 生成服装贴图图层') });
    assert.equal(r.ok, true); assert.equal(r.allLimbsOpen, true); assert.ok(r.activatedOrgans.length >= 5, `器官 ${r.activatedOrgans.length}`);
    assert.ok(r.activatedOrgans.every((o) => o.status === 'ok'), JSON.stringify(r.activatedOrgans));
    assert.equal(r.plan.source, 'deepseek_cage'); assert.match(r.plan.rawPlan, /VRoid/);
    assert.ok(r.plan.tree.matchedCapabilities.length >= 2, '根节点能力汇总 ≥2');
    assert.ok(r.plan.planTxt && r.plan.planTxt === r.plan.text); assert.doesNotMatch(r.plan.planTxt, /没有自动匹配到项目功能/); assert.match(r.plan.planTxt, /【项目功能注释】/);
    assert.ok(r.governorTranslation.outputs.intent, '统御官 Mode 译码'); assert.ok(r.thinkingAudit && typeof r.thinkingAudit === 'object');
    assert.ok(r.limbsSummary.total >= 1);
  } finally { delete process.env.DEEPSEEK_API_KEY; fs.rmSync(d, { recursive: true, force: true }); }
});

test('场景 2 · 本仓修 Bug 从代码节点 cage-app/proxy.mjs 注入：holon + ripple 活动空间被真实激活', async () => {
  const d = mk('apd2-');
  try {
    const r = await dispatchFromAnyPoint({ entryPoint: 'cage-app/proxy.mjs', instruction: '修复重试逻辑报错，不要删任何工具', rootDir: ROOT, dataDir: d, collector: createDataCollector({ dataDir: d }), fetchImpl: null });
    assert.equal(r.allLimbsOpen, true); assert.equal(r.activitySpace.entryKind, 'repo_node'); assert.equal(r.activitySpace.node, 'cage-app/proxy.mjs');
    assert.equal(r.activitySpace.holon?.ok, true, 'holon 包络'); assert.equal(r.activitySpace.ripple?.ok, true, 'ripple 涟漪');
    assert.equal(r.plan.source, 'local_fallback'); assert.ok(r.plan.llmError); assert.ok(r.plan.planTxt.length > 0);
    // 反向：指令里点名仓内文件时，页面入口也能定位到该节点
    const g = await dispatchFromAnyPoint({ entryPoint: '/metrics', instruction: '检查 core/go_player_loop.mjs 的自省', rootDir: ROOT, dataDir: d, fetchImpl: null });
    assert.equal(g.activitySpace.node, 'core/go_player_loop.mjs'); assert.equal(g.activitySpace.entryKind, 'located_by_instruction');
    const none = await dispatchFromAnyPoint({ entryPoint: '/metrics', instruction: '   ', rootDir: ROOT, dataDir: d }); assert.equal(none.ok, false); assert.equal(none.error, 'EMPTY_INSTRUCTION');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('场景 3 · 从 /data-replay 注入：收集器全程落盘可回放，身体汇报 100% 铺点', async () => {
  const d = mk('apd3-'); const collector = createDataCollector({ dataDir: d });
  try {
    const r = await dispatchFromAnyPoint({ entryPoint: '/data-replay', instruction: '复盘刚才的数据并优化', rootDir: ROOT, dataDir: d, collector, fetchImpl: null });
    const tree = collector.getRunTree(r.traceId); assert.equal(tree.ok, true, 'traceId 可展开');
    const kinds = new Set(tree.nodes.map((n) => n.kind)); for (const k of ['ingress', 'governor', 'exoskeleton', 'go_player', 'tool_limb']) assert.ok(kinds.has(k), `缺记账 ${k}`);
    assert.ok(tree.nodes.every((n) => n.parentId !== n.nodeId));
    const onDisk = fs.readFileSync(path.join(d, 'collector_events.jsonl'), 'utf8'); assert.ok(onDisk.includes(r.traceId), '必须真落盘');
    const body = getGovernorBodyStatus({ rootDir: ROOT, dataDir: d, collector });
    assert.equal(body.web.coveredRatio, 1, '100% 铺点'); assert.equal(body.limbs.allLimbsOpen, true);
    assert.ok(body.collector.coveredKinds.length >= 5); assert.match(body.humanSummary, /立体网铺点覆盖 100%/); assert.match(body.humanSummary, /自由肢体全部开放/);
    // 反向：收集器缺类时必须在盲点里说出来，不能一律"没有盲点"
    const bare = getGovernorBodyStatus({ rootDir: ROOT, dataDir: mk('apd3b-'), collector: createDataCollector({ dataDir: null }) });
    assert.ok(bare.blindSpots.some((s) => /收集器还没见过/.test(s)), '空收集器必须报盲点'); assert.doesNotMatch(bare.humanSummary, /没有发现盲点/);
    // 异常尾部汇总：写入一条 bad 事件，汇报必须带出
    collector.record({ kind: 'route', name: 'GET /boom', status: 'bad', error: 'kaboom' });
    assert.ok(getGovernorBodyStatus({ rootDir: ROOT, dataDir: d, collector }).recentFaults.some((f) => f.error.includes('kaboom')));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('契约：parse 认 text/rawText/prompt/content，export 的 text 与 planTxt 同串；generatePlanViaCage 上游失败诚实回退', async () => {
  for (const k of ['text', 'rawText', 'prompt', 'content']) { const r = parseTxtToFractalTree({ [k]: '1. 修复报错\n2. 补测试' }); assert.equal(r.ok, true, k); assert.equal(r.tree.children.length, 2, k); }
  const t = parseTxtToFractalTree(VROID).tree; const ex = exportPlanTxt(t); assert.equal(ex.text, ex.planTxt); assert.ok(ex.text.length > 0);
  const bad = await generatePlanViaCage({ prompt: VROID, apiKey: 'sk-test-secret', fetchImpl: async () => ({ ok: false, status: 500, text: async () => 'boom sk-test-secret' }) });
  assert.equal(bad.ok, true); assert.equal(bad.source, 'local_fallback'); assert.match(bad.llmError, /UPSTREAM_HTTP_500/); assert.ok(!JSON.stringify(bad).includes('sk-test-secret'), '密钥绝不回显');
  assert.ok(bad.planTxt && bad.text === bad.planTxt && bad.rawPlan === '' && bad.nodeCount > 0);
  const nokey = await generatePlanViaCage({ prompt: VROID }); assert.equal(nokey.source, 'local_fallback'); assert.match(nokey.llmError, /NO_API_KEY/);
  assert.equal((await generatePlanViaCage({ prompt: '  ' })).ok, false);
  assert.ok(walk(t).some((n) => n.matchedCapabilities.some((c) => c.id === 'nt-limbs-mcp')), 'VRoid 命中外接底座');
});

test('场景 4 · 真实 HTTP 端到端：parse/export/body-status/dispatch/generate 全 200，页面与悬浮窗零外链零 innerHTML 零滑栏', async () => {
  const d = mk('apd4-'); const up = http.createServer((q, s) => { q.resume(); q.on('end', () => { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{}'); }); }); await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 }); const { port } = await app.start(); const base = `http://127.0.0.1:${port}`;
  try {
    const p = await postJson(`${base}/api/governor/taskflow/parse`, { rawText: VROID }); assert.equal(p.status, 200); const pj = await p.json(); assert.equal(pj.ok, true); assert.ok(pj.tree.children.length >= 1);
    const ex = await postJson(`${base}/api/governor/taskflow/export`, { tree: pj.tree }); assert.equal(ex.status, 200); const ej = await ex.json(); assert.ok(ej.text && ej.text === ej.planTxt);
    const bs = await fetch(`${base}/api/governor/body-status`); assert.equal(bs.status, 200); const bj = await bs.json(); assert.equal(bj.ok, true); assert.equal(bj.web.coveredRatio, 1); assert.ok(bj.humanSummary.length > 20);
    assert.ok(!bj.humanSummary.includes('undefined'), bj.humanSummary); assert.ok(bj.limbs.total >= 0);
    for (const k of ['total', 'cli', 'mcp']) assert.ok(Number.isInteger(bj.limbs[k]) && bj.limbs[k] >= 0, `limbs.${k}=${bj.limbs[k]}`);
    const dp = await postJson(`${base}/api/web/dispatch`, { entryPoint: '/governor', instruction: VROID }); assert.equal(dp.status, 200); const dj = await dp.json(); assert.equal(dj.allLimbsOpen, true); assert.ok(dj.activatedOrgans.length >= 5); assert.ok(dj.plan.planTxt);
    const rt = await (await fetch(`${base}/api/collector/tree?traceId=${encodeURIComponent(dj.traceId)}`)).json(); assert.equal(rt.ok, true, '/data-replay 可立即展开 traceId');
    const gn = await postJson(`${base}/api/governor/taskflow/generate`, { prompt: VROID }); assert.equal(gn.status, 200); const gj = await gn.json(); assert.ok(gj.planTxt && gj.text === gj.planTxt);
    assert.equal((await postJson(`${base}/api/web/dispatch`, { instruction: '' })).status, 400);
    assert.equal((await postJson(`${base}/api/web/dispatch`, { instruction: 'x'.repeat(20000) })).status, 413);
    const page = await (await fetch(`${base}/governor`)).text(); const shell = await (await fetch(`${base}/assets/newtype_shell.js`)).text();
    assert.ok(page.includes('bodyRefresh') && page.includes('/api/web/dispatch') && page.includes('/api/governor/body-status'));
    assert.ok(shell.includes("'/api/web/dispatch'") && shell.includes('DS全网方案') && shell.includes('身体汇报') && shell.includes("'/api/governor/body-status'"));
    for (const [name, src] of [['governor_ui', page], ['newtype_shell', shell]]) { assert.doesNotMatch(src, /\.innerHTML|insertAdjacentHTML/, `${name} innerHTML`); assert.doesNotMatch(src, /type=["']range["']|type:\s*['"]range['"]/, `${name} range`); assert.doesNotMatch(src.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, ''), /(?:src|href)=["']https?:\/\//i, `${name} 外链`); }
  } finally { await app.stop(); up.close(); up.closeAllConnections?.(); fs.rmSync(d, { recursive: true, force: true }); }
});
