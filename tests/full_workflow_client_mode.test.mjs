// tests/full_workflow_client_mode.test.mjs — Full 工作流外接用户端：两级分诊 / 多窗口分工 + 一键 DS·本机路由 / 一句话挂视窗 + 保存 Mode / 真网关端点（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { smartTriageUnderstand, buildRoleWindowPlan } from '../cage-app/workspace_engine.mjs';
import { createArtifactStore } from '../cage-app/artifact_store.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(path.join(root, p))).digest('hex');
const tmp = (t, tag) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `${tag}-`)); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const call = (port, method, p, body) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, (res) => {
    const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString('utf8') }));
  });
  req.on('error', reject); if (data) req.write(data); req.end();
});
const fakeDetect = (ids) => () => ({ ok: true, platform: 'test', availableIds: ids, totalProbed: 10, tools: ids.map((id) => ({ id, available: true, version: `${id} 1.0` })) });

test('① smartTriageUnderstand：简单指令走本地快路径；多子句/含糊大指令升级且拆解覆盖完整，不假装听懂', async () => {
  const fast = await smartTriageUnderstand({ text: '看看进度' });
  assert.equal(fast.ok, true); assert.equal(fast.tier, 'fast_local'); assert.deepEqual(fast.explicitGoals, ['看看进度']);
  assert.equal(fast.coverageRatio, 1); assert.ok(fast.latencyMs < 50, `快路径应近乎 0ms，实际 ${fast.latencyMs}`); assert.equal(fast.smartEscalated, false);

  const big = await smartTriageUnderstand({ text: '全面升级一下画像，然后加经验质疑，还要跑测试验证' });
  assert.equal(big.tier, 'smart_escalate');
  assert.ok(big.explicitGoals.length >= 3 && big.escalationReasons.includes('MULTI_CLAUSE') && big.escalationReasons.includes('CROSS_MODULE_BIG_CHANGE'));
  assert.equal(big.coverageRatio, 1, JSON.stringify(big.goalMap)); assert.deepEqual(big.uncoveredGoals, []);
  for (const m of ['persona_panel', 'experience_skeptic', 'test_runner']) assert.ok(big.recruitedModules.includes(m), m);
  assert.ok(big.implicitSubtext.length >= 1);
  assert.equal(big.smartEscalationReady, false, '无聪明上游必须诚实标 false'); assert.equal(big.smartEscalated, false); assert.ok(big.note);

  const vague = await smartTriageUnderstand({ text: '搞一下那个东西，烦死了' });
  assert.equal(vague.tier, 'smart_escalate'); assert.ok(vague.escalationReasons.includes('VAGUE') && vague.escalationReasons.includes('EMOTIONAL'));
  assert.ok(vague.coverageRatio < 1 && vague.uncoveredGoals.length >= 1, '含糊话不得谎报完全覆盖');

  const calls = [];
  const up = await smartTriageUnderstand({ text: big.explicitGoals.join('，'), persona: { familiarity: { surface: 0.5, deep: 0.3, overall: 0.4 }, catchphrases: [{ item: '说白了' }], hobbies: [{ item: '骑行' }], style: { brevity: 'terse' } }, deps: { smartUpstream: async (x) => { calls.push(x); return { implicitSubtext: ['想要一次交付可验证'] }; } } });
  assert.equal(calls.length, 1); assert.equal(up.smartEscalationReady, true); assert.equal(up.smartEscalated, true);
  assert.ok(up.implicitSubtext.includes('想要一次交付可验证')); assert.deepEqual(up.personaView.catchphrases, ['说白了']);
  const bad = await smartTriageUnderstand({ text: '全面升级一下画像，然后加经验质疑，还要跑测试验证', deps: { smartUpstream: async () => { throw new Error('offline'); } } });
  assert.equal(bad.smartEscalationReady, false); assert.equal(bad.tier, 'smart_escalate'); assert.ok(bad.explicitGoals.length >= 3, '上游挂了仍给完整本地拆解');
  assert.equal((await smartTriageUnderstand({ text: '  ' })).ok, false);
});

test('② buildRoleWindowPlan：多窗口分工 + 一键 DS/本机模型路由 + 一句话挂视窗 + 保存为 Mode 再载入', (t) => {
  const real = buildRoleWindowPlan({ prompt: '让DS接管路由，加一个我的画像视窗，再加一个卡带导出视窗' });
  assert.equal(real.ok, true); assert.equal(real.roleWindows.length, 4);
  assert.deepEqual(real.roleWindows.map((w) => w.id), ['entry_understanding', 'chores_router', 'code_execution', 'review_audit']);
  assert.equal(real.hostTools.checked, true, '必须真实调用 detectHostTools'); assert.ok(real.hostTools.availableIds.includes('node'), '本机至少有 node');
  assert.equal(real.takeover.requested, true); assert.equal(real.takeover.target, 'deepseek');
  const chores = real.roleWindows.find((w) => w.id === 'chores_router'); assert.deepEqual([chores.provider, chores.routedBy], ['deepseek', 'ds_takeover']);
  assert.equal(real.roleWindows.find((w) => w.id === 'code_execution').provider, 'anthropic');
  assert.deepEqual(real.addedPanels.map((a) => a.id), ['persona_panel', 'cartridge_panel']);

  const local = buildRoleWindowPlan({ prompt: '让本机电脑模型接管路由', deps: { detectHostTools: fakeDetect(['node', 'ollama']) } });
  const lc = local.roleWindows.find((w) => w.id === 'chores_router'); assert.deepEqual([lc.provider, lc.routedBy, local.takeover.target], ['ollama', 'host_detected_ollama', 'local_ollama']);
  const noLocal = buildRoleWindowPlan({ prompt: '让本机电脑模型接管路由', deps: { detectHostTools: fakeDetect(['node']) } });
  assert.equal(noLocal.roleWindows.find((w) => w.id === 'chores_router').provider, 'deepseek'); assert.ok(noLocal.notes.join('').includes('ollama'), '本机没有 ollama 要诚实说明');

  const over = buildRoleWindowPlan({ prompt: '加一个经验质疑视窗，加一个模型分工窗口，加一个实时监控视窗', modelRouting: { code_execution: 'anthropic:claude-opus' }, deps: { skipHostDetect: true } });
  assert.equal(over.roleWindows.find((w) => w.id === 'code_execution').model, 'claude-opus'); assert.equal(over.hostTools.checked, false);
  assert.deepEqual(over.addedPanels.map((a) => a.id), ['skeptic_panel', 'role_windows_panel', 'live_monitor']);
  assert.deepEqual(buildRoleWindowPlan({ prompt: '你好', deps: { skipHostDetect: true } }).addedPanels, []);
  const custom = buildRoleWindowPlan({ prompt: '', windows: [{ id: 'a', label: '甲', provider: 'x', model: 'm1' }, { id: 'b', label: '乙' }], deps: { skipHostDetect: true } });
  assert.deepEqual(custom.roleWindows.map((w) => [w.id, w.provider]), [['a', 'x'], ['b', 'deepseek']]);

  const store = createArtifactStore(tmp(t, 'fwc-art'));
  const saved = store.saveArtifact({ kind: 'workspace_spec', name: 'Mode·分工', payload: { spec: { archetype: 'ds_minimal' }, roleWindows: real.roleWindows, routing: real.routing, addedPanels: real.addedPanels }, tags: ['workspace', 'mode'] });
  assert.equal(saved.ok, true);
  const back = store.getArtifact(saved.id).artifact.payload;
  assert.deepEqual(back.roleWindows, real.roleWindows); assert.deepEqual(back.addedPanels, real.addedPanels); assert.deepEqual(back.routing, real.routing);
});

test('③ 真网关：mode-plan / /workspace 页面接线 / governor reply 带 triage+personaFamiliarity / world_facade 不变', async (t) => {
  const before = sha('core/world_facade.mjs');
  const dir = tmp(t, 'fwc-app');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {}; const { port } = await app.start(); console.log = log;
  t.after(async () => { await app.stop(); });
  const ok = async (method, p, body) => { const r = await call(port, method, p, body); assert.equal(r.status, 200, `${method} ${p} -> ${r.status} ${r.text.slice(0, 200)}`); return JSON.parse(r.text); };

  const plan = await ok('POST', '/api/workspace/mode-plan', { prompt: '让DS接管路由，加一个我的画像视窗，加一个经验质疑视窗' });
  assert.equal(plan.ok, true); assert.equal(plan.takeover.target, 'deepseek'); assert.equal(plan.hostTools.checked, true);
  assert.deepEqual(plan.addedPanels.map((a) => a.id), ['persona_panel', 'skeptic_panel']); assert.equal(plan.saved, null);
  assert.equal(plan.spec.archetype, 'ds_minimal', '“经验/ds”字样不得误触发整体换形态');

  const sv = await ok('POST', '/api/workspace/mode-plan', { prompt: '让DS接管路由，加一个模型分工窗口', save: true, name: '我的分工 Mode' });
  assert.ok(sv.saved?.id && sv.saved.kind === 'workspace_spec');
  const got = await ok('GET', '/api/artifacts/' + encodeURIComponent(sv.saved.id));
  assert.equal(got.artifact.kind, 'workspace_spec'); assert.equal(got.artifact.name, '我的分工 Mode'); assert.ok(got.artifact.tags.includes('mode'));
  assert.deepEqual(got.artifact.payload.roleWindows, sv.roleWindows); assert.deepEqual(got.artifact.payload.addedPanels.map((a) => a.id), ['role_windows_panel']); assert.ok(got.artifact.payload.spec.archetype);
  assert.ok((await ok('GET', '/api/artifacts?kind=workspace_spec&q=mode')).items.some((i) => i.id === sv.saved.id));

  const page = await call(port, 'GET', '/workspace'); assert.equal(page.status, 200); const h = page.text;
  for (const id of ['customizeInput', 'govAskInput', 'govChatPanel', 'waterfallPanel', 'layerTreePanel', 'subGovernorModal', 'savedModal', 'saveBtn', 'savedBtn', 'tierEasy', 'tierNormal', 'tierHard', 'featureTreeNav', 'featureTreeFilter', 'vaultPanel', 'singleFeaturePanel']) assert.ok(h.includes(`id="${id}"`), id);
  for (const id of ['personaPanel', 'rolePanel', 'skepticPanel', 'cartridgePanel', 'monitorPanel', 'panelDock', 'roleDsBtn', 'roleLocalBtn', 'modeSaveBtn', 'modeList', 'personaClearBtn']) assert.ok(h.includes(`id="${id}"`), id);
  for (const needle of ['dshFlow', 'triageBlock', '入口分诊与言外之意', '实时动作块', 'aria-expanded', '一键结晶升维卡带', '/api/cartridge/crystallize', '/api/cartridge/boost-prompt', '/api/user/persona', '/api/workspace/mode-plan', '/api/experience/challenge', "kind: 'workspace_spec'", 'data-chal', '❓ 质疑', 'verdict', 'actionSignal']) assert.ok(h.includes(needle), needle);
  assert.ok(/\/api\/artifacts/.test(h) && h.includes('workspace_spec'));
  assert.ok(!/https?:\/\//.test(h), '无外链/CDN'); assert.ok(!/outline\s*:\s*none/i.test(h), '不得有 outline:none'); assert.ok(h.includes(':focus-visible'));
  assert.ok(/class="skel"[^>]*><i><\/i><i><\/i><i><\/i><\/div>/.test(h), '3 行骨架屏');
  assert.ok(h.includes("e.key === 'Escape'") && h.includes("addEventListener('click', closeAll)") && h.includes('e.target === m'), '弹窗三重必关');
  assert.ok(!/<script[^>]+\bsrc\s*=\s*["'](?!\/assets\/newtype_shell\.js["'])/i.test(h) && !/<script[^>]+\bsrc\s*=\s*(?!["'])/i.test(h), '仅允许同源 /assets/newtype_shell.js 的 <script src>');
  assert.ok(!/<link[^>]+\bhref\s*=\s*["'](?!\/assets\/newtype_theme\.css["'])/i.test(h) && !/<link[^>]+\bhref\s*=\s*(?!["'])/i.test(h), '仅允许同源 /assets/newtype_theme.css 的 <link href>');

  await ok('POST', '/api/user/persona', { utterance: '其实我喜欢骑行，说白了就是想快点' });
  const fast = await ok('POST', '/api/governor/reply', { text: '看看进度', level: 'L0' });
  assert.equal(fast.triage.tier, 'fast_local'); assert.ok(fast.personaFamiliarity && typeof fast.personaFamiliarity.overall === 'number');
  assert.ok(fast.triage.personaView.familiarity, '熟稔视图随分诊透出');
  const big = await ok('POST', '/api/governor/reply', { text: '全面升级一下画像，然后加经验质疑，还要跑测试验证', level: 'L0' });
  assert.equal(big.triage.tier, 'smart_escalate'); assert.equal(big.triage.coverageRatio, 1); assert.equal(big.triage.smartEscalationReady, false);
  assert.ok(big.waterfall.length >= 4 && big.levels.L0.ok, '既有瀑布流与 L0–L3 不受影响');

  assert.equal(sha('core/world_facade.mjs'), before, 'world_facade.mjs 不得被改动');
});

test('④ 红线：零依赖 / 切行 / 无吞异常 / 禁 mtimeMs', () => {
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).dependencies, {});
  for (const f of ['cage-app/workspace_engine.mjs', 'cage-app/proxy.mjs']) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert.ok(!/split\(['"]\\n['"]\)/.test(src), `${f} 切行必须 .split(/\\r?\\n/)`);
    assert.ok(!new RegExp('mtime' + 'Ms').test(src));
    assert.ok(!/catch\s*(?:\([^)]*\))?\s*\{\s*(?:return\s+(?:null|false|undefined|''|""|\[\]|\{\})\s*;?)?\s*\}/.test(src), `${f} 无吞异常（SWALLOWED_CATCH=0）`);
  }
});
