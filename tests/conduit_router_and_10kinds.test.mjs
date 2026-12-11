// tests/conduit_router_and_10kinds.test.mjs — 10 类独立 kind + 内部神经电流路由器 + HTTP 接线（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createArtifactStore, ARTIFACT_KINDS, isSafeArtifactId } from '../cage-app/artifact_store.mjs';
import { createCartridgeCrystallizer } from '../cage-app/cartridge_crystallizer.mjs';
import { createUniversalBehaviorComposer } from '../cage-app/universal_behavior_composer.mjs';
import { createNeuralConduitRouter } from '../cage-app/neural_conduit_router.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(path.join(root, p))).digest('hex');
const facadeBefore = sha('core/world_facade.mjs');
const facadeFrozen = JSON.parse(fs.readFileSync(path.join(root, 'gates', 'frozen.json'), 'utf8')).files['core/world_facade.mjs'].sha256; // 唯一真源
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'conduit10-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const call = (port, method, p, body) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, (res) => {
    const c = []; res.on('data', (x) => c.push(x));
    res.on('end', () => { const text = Buffer.concat(c).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch { json = null; } resolve({ status: res.statusCode, text, json }); });
  });
  req.on('error', reject); if (data) req.write(data); req.end();
});

test('① 10 类独立 kind：全部可写读按 kind 过滤；三个迁移模块各写专属 kind', (t) => {
  const dir = tmp(t);
  const store = createArtifactStore(dir);
  assert.equal(ARTIFACT_KINDS.length, 10);
  assert.deepEqual([...ARTIFACT_KINDS].sort(), ['autogrown_skill', 'emergent_dimension', 'experience_card', 'handoff_bundle', 'knowledge_cartridge', 'model_capability_radar', 'project_audit_report', 'routing_conduit', 'workflow_preset', 'workspace_spec']);
  const ids = {};
  for (const kind of ARTIFACT_KINDS) {
    const r = store.saveArtifact({ kind, name: `n-${kind}`, payload: { k: kind } });
    assert.equal(r.ok, true, kind); assert.ok(isSafeArtifactId(r.id), r.id); ids[kind] = r.id;
  }
  assert.equal(isSafeArtifactId('model_capability_radar-0123456789abcdef'), true);
  for (const kind of ARTIFACT_KINDS) {
    const l = store.listArtifacts({ kind });
    assert.equal(l.total, 1, kind); assert.equal(l.items[0].id, ids[kind]);
    assert.deepEqual(store.getArtifact(ids[kind]).artifact.payload, { k: kind });
  }
  assert.equal(store.listArtifacts().total, 10);

  const dir2 = tmp(t); const s2 = createArtifactStore(dir2);
  const cr = createCartridgeCrystallizer({ artifactStore: s2 });
  const c = cr.crystallize({ title: '修复前先复现', output: '1. 先读日志取证\n2. 必须先写失败测试再改代码，否则无法验证\n3. 跑测试看真实输出' });
  assert.equal(c.ok, true);
  assert.equal(s2.listArtifacts({ kind: 'knowledge_cartridge' }).total, 1);
  assert.equal(s2.listArtifacts({ kind: 'experience_card' }).total, 0);
  assert.equal(cr.listCartridges().total, 1);
  // 兼容旧桶：旧 experience_card + cartridge tag 仍能被列出
  s2.saveArtifact({ kind: 'experience_card', name: 'cartridge:旧卡带', payload: { schema: 'cartridge/v1', title: '旧卡带', rules: [], steps: [], elevationLinks: [], goodViews: [] }, tags: ['cartridge'] });
  assert.equal(cr.listCartridges().total, 2);

  const dir3 = tmp(t); const s3 = createArtifactStore(dir3);
  const comp = createUniversalBehaviorComposer({ rootDir: root, dataDir: dir3, artifactStore: s3 });
  const g = comp.composeAndRun({ behavior: '调整太阳帆', requiredCapabilities: ['solar_sail_trim'] });
  assert.equal(g.autogrownSkills[0].persisted, true);
  assert.equal(s3.listArtifacts({ kind: 'autogrown_skill' }).total, 1);
  assert.equal(s3.listArtifacts({ kind: 'workflow_preset' }).total, 0);
  const again = createUniversalBehaviorComposer({ rootDir: root, dataDir: dir3, artifactStore: s3 }).composeAndRun({ behavior: '再调太阳帆', requiredCapabilities: ['solar_sail_trim'] });
  assert.equal(again.autogrownSkills.length, 0); // 从 autogrown_skill 恢复
});

test('② 神经电流路由：B 两次成功、A 两次失败后 B 第一、A 被抑制，并持久化 routing_conduit', (t) => {
  const dir = tmp(t); const store = createArtifactStore(dir);
  const router = createNeuralConduitRouter({ dataDir: dir, artifactStore: store });
  const situation = '测试红灯';
  const cands = ['action_A', 'action_B'];
  const base = router.routeAction({ situation, candidates: cands });
  assert.equal(base.ok, true); assert.equal(base.orderedRoutes.length, 2); assert.equal(base.orderedRoutes[0].source, 'prior');
  for (let i = 0; i < 2; i++) assert.equal(router.recordFeedback({ situation, actionId: 'action_B', success: true, latencyMs: 50 }).ok, true);
  for (let i = 0; i < 2; i++) assert.equal(router.recordFeedback({ situation, actionId: 'action_A', success: false, note: '撞墙' }).ok, true);
  const r = router.routeAction({ situation, candidates: cands });
  assert.equal(r.topRoute.actionId, 'action_B'); assert.equal(r.orderedRoutes[0].actionId, 'action_B');
  const a = r.orderedRoutes.find((x) => x.actionId === 'action_A'); const b = r.orderedRoutes[0];
  assert.equal(a.polarity, -1); assert.ok(a.activation < 0); assert.equal(a.source, 'refractory'); assert.ok(b.activation > 0 && b.polarity === 1 && b.source === 'learned');
  for (const k of ['whatToDo', 'whichTool', 'expectedBehavior', 'injectPrompt']) assert.ok(typeof r.actionSignal[k] === 'string' && r.actionSignal[k].length > 0, k);
  assert.match(r.actionSignal.whatToDo, /action_B/);
  const stored = store.listArtifacts({ kind: 'routing_conduit' });
  assert.equal(stored.total, 2); // 每条突触只留最新一份
  const st = router.getStatus();
  assert.equal(st.activeSynapses, 2); assert.equal(st.strongestExcitatory[0].actionId, 'action_B');
  assert.ok(st.inhibitory.some((x) => x.actionId === 'action_A')); assert.equal(st.routingConduitStored, 2);
  // 重启：网文件 + 持久化突触仍能还原排序
  const router2 = createNeuralConduitRouter({ dataDir: dir, artifactStore: store });
  assert.equal(router2.routeAction({ situation, candidates: cands }).topRoute.actionId, 'action_B');
  // 只有 routing_conduit 的情况（删网文件）也能恢复
  fs.rmSync(path.join(dir, 'neural_conduit_net.json'));
  const router3 = createNeuralConduitRouter({ dataDir: dir, artifactStore: store });
  const r3 = router3.routeAction({ situation, candidates: cands });
  assert.equal(r3.topRoute.actionId, 'action_B'); assert.equal(r3.orderedRoutes.find((x) => x.actionId === 'action_A').polarity, -1);
  assert.equal(router.recordFeedback({ situation, actionId: '' }).error, 'MISSING_ACTION');
});

test('③ HTTP 三端点 200 + pack_release 放行 user_persona.json + world_facade 哈希未变', async (t) => {
  const dir = tmp(t);
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start(); console.log = log;
  t.after(async () => { await app.stop(); });
  const sit = { situation: '构建失败', candidates: ['read_log', 'rerun'] };
  const route = await call(port, 'POST', '/api/conduit/route', sit);
  assert.equal(route.status, 200, route.text); assert.equal(route.json.ok, true); assert.equal(route.json.orderedRoutes.length, 2);
  const fb = await call(port, 'POST', '/api/conduit/feedback', { situation: sit.situation, actionId: 'read_log', success: true, latencyMs: 20 });
  assert.equal(fb.status, 200, fb.text); assert.equal(fb.json.persisted, true);
  const after = await call(port, 'POST', '/api/conduit/route', sit);
  assert.equal(after.json.topRoute.actionId, 'read_log');
  const st = await call(port, 'GET', '/api/conduit/status');
  assert.equal(st.status, 200, st.text); assert.equal(st.json.activeSynapses, 1); assert.equal(st.json.routingConduitStored, 1);
  assert.equal((await call(port, 'GET', '/api/artifacts?kind=routing_conduit')).json.total, 1);
  const cat = fs.readFileSync(path.join(root, 'cage-app/feature_catalog.mjs'), 'utf8');
  assert.ok(cat.includes('/api/conduit/route') && cat.includes('/api/conduit/status'));
  const pack = fs.readFileSync(path.join(root, 'tools/pack_release.mjs'), 'utf8');
  const banned = pack.match(/const BANNED = \[([^\]]*)\]/)[1];
  assert.ok(!banned.includes('user_persona.json'));
  for (const k of ['warden_token.txt', 'scold_lessons.json', 'user原话全集.txt', '黑板.md', '全部_大包', 'quotes.sqlite']) assert.ok(banned.includes(k), k);
  assert.equal(sha('core/world_facade.mjs'), facadeBefore);
  assert.equal(facadeBefore, facadeFrozen);
});
