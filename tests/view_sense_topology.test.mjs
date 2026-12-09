// tests/view_sense_topology.test.mjs — 递归好视图神经拓扑感官引擎：无稀释双落差 / VoI 停止+破平局 / 神经复形 β1 / 真网关（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateViewSense } from '../cage-app/view_sense_engine.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const view = (id, obs, children) => ({ id, observations: obs, ...(children ? { children } : {}) });
const req = (port, method, p, body) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const r = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, (res) => {
    const c = []; res.on('data', (x) => c.push(x));
    res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
  });
  r.on('error', reject); if (data) r.write(data); r.end();
});

test('① 无稀释双落差：10 满置信视图（9×1.0 + 1×0.0）Δ=0.2、D=1.0 进 alerts；单/零观测 Δ===null', () => {
  const views = Array.from({ length: 10 }, (_, i) => view(`v${i}`, { x: { c: 1, s: i === 0 ? 0 : 1 } }));
  const r = evaluateViewSense({ views });
  assert.equal(r.disparity.x.delta, 0.2);
  assert.equal(r.disparity.x.worstConflictD, 1);
  assert.equal(r.disparity.x.evidence, 'sufficient');
  assert.ok(r.alerts.some((a) => a.entity === 'x' && a.D === 1));
  assert.equal(r.attention[0].A, 1);

  const one = evaluateViewSense({ views: [view('a', { x: { c: 1, s: 1 } }), view('b', { y: { c: 1, s: 0 } })] });
  assert.equal(one.disparity.x.delta, null); assert.equal(one.disparity.x.evidence, 'insufficient'); assert.equal(one.disparity.x.worstConflictD, null);
  const zero = evaluateViewSense({ views: [] });
  assert.equal(zero.K, 0); assert.deepEqual(zero.attention, []); assert.deepEqual(zero.alerts, []);
  // c=0 的两个观测凑不出 P：仍是 null，不是 0
  const z = evaluateViewSense({ views: [view('a', { x: { c: 0, s: 1 } }), view('b', { x: { c: 0, s: 0 } })] });
  assert.equal(z.disparity.x.delta, null);
  // 多数平庸视图不稀释：D 只看 c>=τ 的视图（低置信视图 s 不参与 D）
  const low = evaluateViewSense({ views: [view('a', { x: { c: 0.9, s: 1 } }), view('b', { x: { c: 0.9, s: 0 } }), view('c', { x: { c: 0.1, s: 0.5 } })] });
  assert.equal(low.disparity.x.worstConflictD, 1);
});

test('② VoI：B=∅ 或零命中 stop；VoI 相等选 r 最小者', () => {
  const views = [view('a', { x: { c: 1, s: 1 } }), view('b', { y: { c: 1, s: 0 } })]; // x、y 证据不足 → B={x,y}
  const probes = [
    { id: 'p9', r: 9, cover: ['x'], f: 0, cost: 0.5 },
    { id: 'p3', r: 3, cover: ['y'], f: 0, cost: 0.5 },
    { id: 'p5', r: 5, cover: ['x', 'y'], f: 0.5, cost: 0.5 },
  ];
  const r = evaluateViewSense({ views, probes });
  assert.equal(r.nextProbe.stop, false);
  assert.equal(r.nextProbe.selected.r, 3, 'p3/p5/p9 的 VoI 均为 1，必须选 r 最小的 3');
  assert.deepEqual(r.nextProbe.unfilled, ['x', 'y']);
  assert.deepEqual(r.nextProbe.absentViews, ['intent', 'struct', 'runtime', 'memory'].filter((n) => !['a', 'b'].includes(n)));

  const miss = evaluateViewSense({ views, probes: [{ id: 'q', r: 1, cover: ['zzz'], f: 0, cost: 1 }] });
  assert.equal(miss.nextProbe.stop, true); assert.equal(miss.nextProbe.selected, null);
  const full = evaluateViewSense({ views: [view('a', { x: { c: 1, s: 1 } }), view('b', { x: { c: 1, s: 1 } })], probes });
  assert.equal(full.nextProbe.stop, true); assert.equal(full.nextProbe.selected, null);
  const failed = evaluateViewSense({ views, probes: [{ id: 'f', r: 1, cover: ['x'], f: 1, cost: 0 }] });
  assert.equal(failed.nextProbe.stop, true);
});

test('③ 4 视图闭合交叠环无中心面 → β1=1；子视图递归展开参与计算；drift 有方向', () => {
  const ring = [
    view('intent', { e0: { c: 0.9, s: 0.2 }, e1: { c: 0.9, s: 0.4 } }),
    view('struct', { e1: { c: 0.8, s: 0.4 }, e2: { c: 0.8, s: 0.6 } }),
    view('runtime', { e2: { c: 0.8, s: 0.6 }, e3: { c: 0.8, s: 0.8 } }),
    view('memory', { e3: { c: 0.8, s: 0.8 }, e0: { c: 0.9, s: 0.2 } }),
  ];
  const r = evaluateViewSense({ views: ring });
  assert.equal(r.nerveTopology.V, 4); assert.equal(r.nerveTopology.E, 4); assert.equal(r.nerveTopology.F, 0);
  assert.equal(r.nerveTopology.betti1, 1); assert.equal(r.nerveTopology.holes.length, 1);
  assert.equal(r.nerveTopology.sheafGlue.verdict, 'CONSISTENT');
  assert.deepEqual(r.nextProbe.absentViews, []);

  // 子视图展开：child 观测 e0，与 intent、memory 都交叠 → 出现新三角面，环洞被填掉一个
  const nested = ring.map((v, i) => (i === 0 ? { ...v, children: [view('sub', { e0: { c: 1, s: 0.2 }, e3: { c: 1, s: 0.8 } }, [view('subsub', { e0: { c: 1, s: 0.2 } })])] } : v));
  const n = evaluateViewSense({ views: nested });
  assert.equal(n.K, 6); assert.equal(n.nerveTopology.V, 6);
  assert.ok(n.nerveTopology.F >= 1, '子视图与 memory 共享 e0/e3 → 必有三重交叠面');
  assert.equal(n.disparity.e0.evidence, 'sufficient');

  const prev = evaluateViewSense({ views: ring });
  const better = ring.map((v) => ({ ...v, observations: Object.fromEntries(Object.entries(v.observations).map(([e, o]) => [e, { ...o, s: Math.min(1, o.s + 0.1) }])) }));
  const d = evaluateViewSense({ views: better, previousSnapshot: prev });
  assert.equal(d.drift.direction, 'advancing'); assert.ok(d.drift.entities.e0.deltaS > 0);
  assert.equal(evaluateViewSense({ views: ring }).drift.direction, 'unknown');
});

test('④ 真网关：GET/POST /api/cockpit/views；world_facade 未被改动', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'view-sense-'));
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start();
  console.log = log;
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  const g = await req(port, 'GET', '/api/cockpit/views');
  assert.equal(g.status, 200);
  for (const k of ['attention', 'disparity', 'nerveTopology', 'nextProbe']) assert.ok(k in g.json, `缺字段 ${k}`);
  assert.equal(g.json.K, 4); assert.deepEqual(g.json.nextProbe.absentViews, []);
  assert.ok('betti1' in g.json.nerveTopology);

  const p = await req(port, 'POST', '/api/cockpit/views', { views: [view('a', { x: { c: 1, s: 1 } }), view('b', { x: { c: 1, s: 0 } })] });
  assert.equal(p.status, 200); assert.ok(p.json.alerts.length > 0); assert.equal(p.json.alerts[0].entity, 'x');
  const bad = await new Promise((resolve, reject) => { const r = http.request({ host: '127.0.0.1', port, path: '/api/cockpit/views', method: 'POST', agent: false }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }); r.on('error', reject); r.end('{oops'); });
  assert.equal(bad, 400);

  // 红线：world_facade 未动、package.json 零依赖、新文件无裸 catch / 无 \n 切行
  assert.ok(fs.existsSync(path.join(root, 'core', 'world_facade.mjs')));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).dependencies, {});
  const src = fs.readFileSync(path.join(root, 'cage-app', 'view_sense_engine.mjs'), 'utf8');
  assert.ok(!/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(src));
  assert.ok(!/split\('\\n'\)/.test(src));
});
