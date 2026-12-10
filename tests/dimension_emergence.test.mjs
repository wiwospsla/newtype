// tests/dimension_emergence.test.mjs — 维度涌现与思维先于工具门禁（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { detectYonedaObstruction, emergeNewDimension, enforceThinkingBeforeTool } from '../core/dimension_emergence.mjs';
import { createUniversalBehaviorComposer } from '../cage-app/universal_behavior_composer.mjs';
import { createArtifactStore } from '../cage-app/artifact_store.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(path.join(root, p))).digest('hex');
const before = sha('core/world_facade.mjs');
const call = (port, method, p, body) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, (res) => {
    const c = []; res.on('data', (x) => c.push(x));
    res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString('utf8') }));
  });
  req.on('error', reject); if (data) req.write(data); req.end();
});
const resid = (n, v = 0.6) => Array.from({ length: n }, () => ({ residual: v }));
const frame = { viewStack: ['并发度', '锁粒度'], irreducibleTension: '并发高时粗锁拖慢、细锁增加开销，两轴无汇率', candidateNewAxis: '争用热区', whyNotJustTool: '单跑压测看不出两轴交叉处的残差' };

test('① 堆叠未达临界不造假维度；达临界精准涌现 A⊗B', () => {
  const low = emergeNewDimension({ axisA: '质量', axisB: '加速度', observations: resid(2) });
  assert.equal(low.emerged, false); assert.equal(low.reason, 'BELOW_CRITICAL_STACK'); assert.equal(low.remainingStack, 1);
  assert.equal(low.newAxis, undefined);
  const none = emergeNewDimension({ axisA: '质量', axisB: '加速度', observations: resid(5, 0.01) });
  assert.equal(none.emerged, false); assert.equal(none.reason, 'NO_IRREDUCIBLE_RESIDUAL');
  const hit = emergeNewDimension({ axisA: '质量', axisB: '加速度', observations: resid(3), proposedName: '力' });
  assert.equal(hit.emerged, true);
  assert.deepEqual(hit.newAxis.parents, ['质量', '加速度']);
  assert.equal(hit.newAxis.formulaBridge, '质量 ⊗ 加速度'); assert.equal(hit.newAxis.gaugeType, 'emergent_bridge');
  assert.equal(hit.newAxis.name, '力'); assert.equal(hit.newAxis.stackCount, 3); assert.ok(hit.newAxis.id && hit.newAxis.createdAt);
});

test('①b 由 a/b/y 读数算残差：交互项 y=a*b 单轴解释不了；可换算的两轴不涌现', () => {
  const xs = [1, 2, 3, 4, 5, 6, 7, 8];
  const A = [1, 5, 2, 6, 3, 7, 4, 8]; const B = [8, 2, 7, 1, 6, 3, 5, 4];
  const inter = A.map((a, i) => ({ a, b: B[i], y: a * B[i] }));
  const d = detectYonedaObstruction({ axisA: 'A', axisB: 'B', observations: inter, residualThreshold: 0.1 });
  assert.equal(d.nonCommensurable, true); assert.ok(d.stackCount >= 3, JSON.stringify(d)); assert.ok(d.obstructed);
  const lin = xs.map((x) => ({ a: x, b: 2 * x, y: 3 * x }));
  const e = emergeNewDimension({ axisA: 'm', axisB: 'cm', observations: lin });
  assert.equal(e.emerged, false); assert.equal(e.reason, 'COMMENSURABLE_AXES_NO_NEW_DIMENSION');
  assert.equal(detectYonedaObstruction({ axisA: 'X', axisB: 'X', observations: resid(5) }).nonCommensurable, false);
});

test('② 思维门禁：缺槽位拦下，齐全放行', () => {
  const lazy = enforceThinkingBeforeTool({});
  assert.equal(lazy.ok, false); assert.equal(lazy.verdict, 'LAZY_TOOL_SHORTCUT_BLOCKED');
  assert.deepEqual(lazy.missing, ['viewStack', 'irreducibleTension', 'candidateNewAxis', 'whyNotJustTool']);
  assert.deepEqual(enforceThinkingBeforeTool({ ...frame, viewStack: ['只有一张'] }).missing, ['viewStack']);
  assert.deepEqual(enforceThinkingBeforeTool({ ...frame, viewStack: ['同', '同'] }).missing, ['viewStack']);
  assert.deepEqual(enforceThinkingBeforeTool({ ...frame, whyNotJustTool: '  ' }).missing, ['whyNotJustTool']);
  assert.equal(enforceThinkingBeforeTool().verdict, 'LAZY_TOOL_SHORTCUT_BLOCKED');
  const ok = enforceThinkingBeforeTool(frame);
  assert.equal(ok.ok, true); assert.equal(ok.verdict, 'THINKING_VERIFIED');
});

test('③ composeAndRun：门禁拦截 / 放行并把新维度写入 artifactStore', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dimemerge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const artifactStore = createArtifactStore(dir);
  const composer = createUniversalBehaviorComposer({ rootDir: root, dataDir: dir, artifactStore });
  const blocked = composer.composeAndRun({ behavior: '我要吃饭喝水', thoughtFrame: {} });
  assert.equal(blocked.ok, false); assert.equal(blocked.verdict, 'LAZY_TOOL_SHORTCUT_BLOCKED'); assert.equal(blocked.recruitedResults, undefined);
  const col = { axisA: '并发度', axisB: '锁粒度', observations: resid(3) };
  const r = composer.composeAndRun({ behavior: '我要吃饭喝水', thoughtFrame: frame, axisCollisions: [col, { ...col, axisB: '锁粒度2', observations: resid(1) }] });
  assert.equal(r.thinkingGate.verdict, 'THINKING_VERIFIED'); assert.equal(r.ok, true);
  assert.equal(r.emergedDimensions[0].emerged, true); assert.equal(r.emergedDimensions[0].persisted, true);
  assert.equal(r.emergedDimensions[1].emerged, false);
  const list = artifactStore.listArtifacts({ kind: 'project_audit_report' });
  const items = list.items.filter((it) => it.tags.includes('emergent_dimension'));
  assert.equal(items.length, 1);
  const again = composer.composeAndRun({ behavior: '我要吃饭喝水', axisCollisions: [col] });
  assert.equal(again.emergedDimensions[0].alreadyRegistered, true);
  assert.equal(artifactStore.listArtifacts({ kind: 'project_audit_report' }).items.filter((it) => it.tags.includes('emergent_dimension')).length, 1);
});

test('④ HTTP /api/world/emerge-dimension 200 并持久化；门禁缺项 422；红线', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dimemerge-gw-'));
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start();
  console.log = log;
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  const ok = await call(port, 'POST', '/api/world/emerge-dimension', { axisA: '并发度', axisB: '锁粒度', observations: resid(3), proposedName: '争用热区', thoughtFrame: frame });
  assert.equal(ok.status, 200, ok.text.slice(0, 300));
  const j = JSON.parse(ok.text);
  assert.equal(j.thinkingGate.verdict, 'THINKING_VERIFIED'); assert.equal(j.obstruction.obstructed, true);
  assert.equal(j.emergence.emerged, true); assert.equal(j.emergence.persisted, true);
  const saved = JSON.parse((await call(port, 'GET', '/api/artifacts?kind=project_audit_report')).text);
  assert.ok(saved.items.some((it) => it.tags.includes('emergent_dimension')));

  const det = JSON.parse((await call(port, 'POST', '/api/world/emerge-dimension', { axisA: 'p', axisB: 'q', observations: resid(1), detectOnly: true })).text);
  assert.equal(det.emergence, undefined); assert.equal(det.obstruction.stackCount, 1);
  const lazy = await call(port, 'POST', '/api/world/emerge-dimension', { thoughtFrame: { viewStack: ['a'] } });
  assert.equal(lazy.status, 422); assert.equal(JSON.parse(lazy.text).verdict, 'LAZY_TOOL_SHORTCUT_BLOCKED');
  assert.equal(sha('core/world_facade.mjs'), before);
});

test('⑤ 红线：<=175 行零相对 import、零依赖、切行、无吞异常、无文件时间戳比较', () => {
  const src = fs.readFileSync(path.join(root, 'core/dimension_emergence.mjs'), 'utf8');
  assert.ok(src.split(/\r?\n/).length <= 175);
  assert.ok(!/from\s+['"]\.\.?\//.test(src) && !/import\(\s*['"]\.\.?\//.test(src));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).dependencies, {});
  for (const p of ['core/dimension_emergence.mjs', 'cage-app/universal_behavior_composer.mjs', 'tests/dimension_emergence.test.mjs']) {
    const s = fs.readFileSync(path.join(root, p), 'utf8');
    assert.ok(!/split\(['"]\\n['"]\)/.test(s), p);
    assert.ok(!s.includes('mtime' + 'Ms'), p);
    assert.ok(!/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(s), p);
  }
  assert.equal(sha('core/world_facade.mjs'), before);
});
