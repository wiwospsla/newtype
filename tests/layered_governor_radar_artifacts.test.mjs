// tests/layered_governor_radar_artifacts.test.mjs — 统一保存中心 / 递归分层统御官 / 5 维能力雷达 端到端（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createCageApp } from '../cage-app/proxy.mjs';
import { createArtifactStore, ARTIFACT_KINDS } from '../cage-app/artifact_store.mjs';
import { createCapabilityRadar, PROBES, RADAR_DIMS } from '../cage-app/capability_radar.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const call = (port, method, p, body) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, (res) => {
    const c = []; res.on('data', (x) => c.push(x));
    res.on('end', () => { const text = Buffer.concat(c).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch { json = null; } resolve({ status: res.statusCode, text, json }); });
  });
  req.on('error', reject); if (data) req.write(data); req.end();
});
// 确定性“模型”：按题号在指定维度答对、其余答错
const answerKey = { math_1: '391', math_2: '162', code_1: '-Infinity', code_2: '3,3,3', lang_1: '小丽', lang_2: 'A', hum_1: 'A', hum_2: 'B', tool_1: 'B', tool_2: 'B' };
const makeRunner = (strong) => (prompt) => {
  const p = PROBES.find((x) => x.prompt === prompt);
  return strong.includes(p.dim) ? answerKey[p.id] : 'C';
};

test('① 统一保存中心：10 类白名单 / POST-GET-DELETE 全流程 / 路径穿越拦截', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifacts-'));
  const facadePath = path.join(root, 'core', 'world_facade.mjs');
  const facadeHash = () => crypto.createHash('sha256').update(fs.readFileSync(facadePath)).digest('hex');
  const before = facadeHash();
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start(); console.log = log;
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  assert.deepEqual([...ARTIFACT_KINDS], ['routing_conduit', 'knowledge_cartridge', 'emergent_dimension', 'autogrown_skill', 'project_audit_report', 'handoff_bundle', 'experience_card', 'model_capability_radar', 'workspace_spec', 'workflow_preset']);
  const ids = [];
  for (const kind of ARTIFACT_KINDS) {
    const r = await call(port, 'POST', '/api/artifacts', { kind, name: `n-${kind}`, payload: { k: kind }, tags: ['t'] });
    assert.equal(r.status, 200, r.text); assert.equal(r.json.ok, true); assert.match(r.json.sha256, /^[0-9a-f]{64}$/); assert.ok(r.json.savedAt);
    ids.push(r.json.id);
  }
  assert.equal((await call(port, 'POST', '/api/artifacts', { kind: 'evil', name: 'x', payload: 1 })).status, 400);
  assert.equal((await call(port, 'POST', '/api/artifacts', { kind: '../../x', name: 'x', payload: 1 })).json.error, 'INVALID_KIND');

  const list = await call(port, 'GET', '/api/artifacts');
  assert.equal(list.json.total, 10);
  for (const it of list.json.items) assert.ok(!('payload' in it), '列表不返回 payload');
  assert.equal((await call(port, 'GET', '/api/artifacts?kind=handoff_bundle')).json.total, 1);
  assert.equal((await call(port, 'GET', '/api/artifacts?q=n-workspace')).json.total, 1);

  const one = await call(port, 'GET', `/api/artifacts/${ids[0]}`);
  assert.equal(one.status, 200); assert.deepEqual(one.json.artifact.payload, { k: ARTIFACT_KINDS[0] });
  assert.equal((await call(port, 'GET', `/api/artifacts?id=${ids[1]}`)).json.artifact.kind, ARTIFACT_KINDS[1]);
  assert.equal((await call(port, 'GET', '/api/artifacts/workspace_spec-0000000000000000')).status, 404);

  // 路径穿越
  for (const bad of ['..%2F..%2Fpackage', '..%5C..%5Cx', '%2e%2e%2fx', 'a/b']) {
    const g = await call(port, 'GET', `/api/artifacts/${bad}`); assert.ok([400, 404].includes(g.status), bad);
    assert.notEqual(g.status, 200);
    assert.equal((await call(port, 'DELETE', `/api/artifacts/${bad}`)).status === 200, false);
  }
  const store = createArtifactStore(dir);
  assert.equal(store.getArtifact('../../package').error, 'INVALID_ID');
  assert.equal(store.deleteArtifact('..\\x').error, 'INVALID_ID');
  assert.equal(store.saveArtifact({ kind: 'handoff_bundle', name: '../../evil', payload: 1 }).ok, true);
  for (const f of fs.readdirSync(path.join(dir, 'saved_artifacts'))) assert.match(f, /^[a-z0-9_]+-[a-z0-9]+\.json$/);
  assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')).length, 0);

  const del = await call(port, 'DELETE', `/api/artifacts/${ids[0]}`);
  assert.equal(del.status, 200); assert.equal((await call(port, 'DELETE', `/api/artifacts?id=${ids[0]}`)).status, 404);
  assert.equal((await call(port, 'GET', `/api/artifacts/${ids[0]}`)).json.error, 'NOT_FOUND');
  assert.equal(facadeHash(), before);
});

test('② 递归分层统御官：5 大层无空层 / 单层子统御官 / 未知层 404', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'layers-'));
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start(); console.log = log;
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  const tree = await call(port, 'GET', '/api/governor/tree');
  assert.equal(tree.status, 200); assert.equal(tree.json.ok, true);
  assert.deepEqual(tree.json.layers.map((l) => l.id), ['gateway_dataflow', 'control_planes', 'views_and_cognition', 'core_library', 'human_surfaces']);
  for (const l of tree.json.layers) {
    assert.ok(l.children.length > 0, `${l.id} 不得为空层`);
    assert.ok(['green', 'yellow', 'red'].includes(l.status));
    assert.equal(l.issueCount, l.children.filter((c) => c.status !== 'green').length);
    for (const c of l.children) for (const k of ['id', 'name', 'file', 'exists', 'lines', 'status', 'note']) assert.ok(k in c, `${l.id}.${c.id}.${k}`);
  }
  const rank = { green: 0, yellow: 1, red: 2 };
  assert.equal(tree.json.overallStatus, tree.json.layers.map((l) => l.status).sort((a, b) => rank[b] - rank[a])[0], '风险向上冒泡');
  const core = tree.json.layers.find((l) => l.id === 'core_library');
  const realCore = fs.readdirSync(path.join(root, 'core')).filter((f) => f.endsWith('.mjs')).length;
  const realTests = fs.readdirSync(path.join(root, 'tests')).filter((f) => f.endsWith('.test.mjs')).length;
  assert.equal(core.children.find((c) => c.id === 'core_modules').count, realCore);
  assert.ok(core.children.find((c) => c.id === 'test_suites').count >= realTests - 1);

  const lay = await call(port, 'GET', '/api/governor/layer?id=views_and_cognition');
  assert.equal(lay.status, 200); assert.equal(lay.json.layer.id, 'views_and_cognition');
  assert.ok(lay.json.layer.children.some((c) => c.id === 'capability_radar'));
  assert.ok(lay.json.levels.L0 && lay.json.levels.L1 !== undefined && Array.isArray(lay.json.levels.L2));
  assert.ok(Array.isArray(lay.json.faultyChildren) && lay.json.suggestedActions.length > 0);
  assert.equal(lay.json.faultyChildren.some((f) => f.id === 'capability_radar'), true, '还没有雷达档案时子层要点名');

  const unk = await call(port, 'GET', '/api/governor/layer?id=nope');
  assert.equal(unk.status, 404); assert.equal(unk.json.error, 'UNKNOWN_LAYER');
});

test('③ 5 维能力雷达：两个反向 runner → 截然不同雷达 + 自动保存 + 精准推荐 + 统御官短板建议', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-'));
  const strongOf = { 'math-model': ['math', 'code', 'tool_use'], 'human-model': ['humanities', 'language', 'tool_use'] };
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [], radarRunnerFactory: ({ modelId }) => (strongOf[modelId] ? makeRunner(strongOf[modelId]) : null) });
  const log = console.log; console.log = () => {};
  const { port } = await app.start(); console.log = log;
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  assert.equal(PROBES.length, 10);
  for (const d of RADAR_DIMS) assert.equal(PROBES.filter((p) => p.dim === d).length, 2, d);

  const a = (await call(port, 'POST', '/api/radar/probe', { modelId: 'math-model' })).json;
  const b = (await call(port, 'POST', '/api/radar/probe', { modelId: 'human-model' })).json;
  assert.equal(a.ok, true);
  assert.deepEqual(a.scores, { math: 1, code: 1, language: 0, humanities: 0, tool_use: 1 });
  assert.deepEqual(b.scores, { math: 0, code: 0, language: 1, humanities: 1, tool_use: 1 });
  assert.deepEqual(a.weaknesses, ['language', 'humanities']); assert.deepEqual(b.strengths, ['language', 'humanities', 'tool_use']);
  assert.ok(a.savedArtifactId && b.savedArtifactId);
  assert.equal((await call(port, 'GET', `/api/artifacts/${a.savedArtifactId}`)).json.artifact.kind, 'model_capability_radar');

  // 外部模型也可通过 answers 回填测评；离线基准无 runner
  const ext = (await call(port, 'POST', '/api/radar/probe', { modelId: 'ext', answers: answerKey, save: false })).json;
  assert.deepEqual(ext.scores, { math: 1, code: 1, language: 1, humanities: 1, tool_use: 1 }); assert.equal(ext.savedArtifactId, null);
  const off = (await call(port, 'POST', '/api/radar/probe', { save: false })).json;
  assert.equal(off.mode, 'offline_baseline');

  const profiles = (await call(port, 'GET', '/api/radar/profiles')).json.profiles;
  assert.deepEqual(profiles.map((p) => p.modelId).sort(), ['human-model', 'math-model']);

  const radar = createCapabilityRadar({ artifactStore: createArtifactStore(dir) });
  assert.equal(radar.recommendModelForTask({ requiredDims: ['math'] }).recommended, 'math-model');
  assert.equal(radar.recommendModelForTask({ requiredDims: ['humanities'] }).recommended, 'human-model');
  assert.equal(radar.recommendModelForTask({ requiredDims: ['math'], profiles: [{ modelId: 'x', scores: { math: 0.35, humanities: 0.9 } }, { modelId: 'y', scores: { math: 0.95 } }] }).recommended, 'y');
  assert.equal(radar.recommendModelForTask({ requiredDims: ['bogus'] }).error, 'INVALID_DIMS');
  assert.equal(createCapabilityRadar().recommendModelForTask({ requiredDims: ['math'] }).error, 'NO_PROFILES');

  // 慢/崩溃 runner：超时与异常按 0 分，不拖垮
  const slow = createCapabilityRadar({ timeoutMs: 30 });
  const bad = await slow.runDiagnosticProbe({ modelId: 's', runner: () => new Promise(() => {}), save: false });
  assert.deepEqual(Object.values(bad.scores), [0, 0, 0, 0, 0]); assert.equal(bad.errors.length, 10);

  // 统御官：任务命中人文短板 → breakoutAdvice 写入“摇强模型”
  const rep = await call(port, 'POST', '/api/governor/reply', { text: '帮我写一段安慰同事的沟通文案', level: 'L0', modelId: 'math-model' });
  assert.equal(rep.status, 200, rep.text.slice(0, 200));
  assert.match(rep.json.breakoutAdvice, /human-model/); assert.match(rep.json.breakoutAdvice, /摇/);
  const rep2 = await call(port, 'POST', '/api/governor/reply', { text: '帮我修复这个函数的 bug', level: 'L0', modelId: 'math-model' });
  assert.ok(!/human-model/.test(rep2.json.breakoutAdvice), '代码是长板，不应建议换模型');
});

test('④ 页面按钮/面板 + 红线（world_facade 哈希、零依赖、无吞异常、无 mtimeMs）', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-'));
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start(); console.log = log;
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  const ws = await call(port, 'GET', '/workspace');
  for (const id of ['layerTreePanel', 'subGovernorModal', 'saveBtn', 'savedBtn', 'customizeInput', 'govAskBtn']) assert.ok(ws.text.includes(`id="${id}"`), id);
  assert.ok(ws.text.includes('💾 保存') && ws.text.includes('📂 已保存'));
  assert.ok(!/https?:\/\//.test(ws.text));
  const st = await call(port, 'GET', '/studio');
  for (const id of ['saveOutBtn', 'studioSavedBtn', 'runNodeBtn', 'studioLocateInput']) assert.ok(st.text.includes(`id="${id}"`), id);
  assert.ok(st.text.includes('💾 保存') && st.text.includes('📂 已保存'));

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); assert.deepEqual(pkg.dependencies, {});
  const files = ['cage-app/artifact_store.mjs', 'cage-app/hierarchical_governor.mjs', 'cage-app/capability_radar.mjs', 'core/safe_io.mjs'];
  for (const f of files) {
    const text = fs.readFileSync(path.join(root, f), 'utf8');
    assert.ok(!/catch\s*(?:\([^)]*\))?\s*\{\s*(?:return\s+(?:null|false|undefined|''|""|\[\]|\{\})\s*;?)?\s*\}/.test(text), `${f} 无吞异常`);
    assert.ok(!text.includes('mtimeMs'), f);
  }
  const hashes = JSON.parse(JSON.stringify({ ok: fs.existsSync(path.join(root, 'core', 'world_facade.mjs')) }));
  assert.equal(hashes.ok, true);
});
