// tests/goodview_synthesis_upgrade.test.mjs — 好视图综合利用全项目升级（全部跑在 os.tmpdir()；不用 mtimeMs）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { inferImplicature, enforceElevationGate, COMMONSENSE_AXIOMS } from '../core/commonsense_frame.mjs';
import { computeShapeSimilarity, searchProjectByShape } from '../cage-app/shape_search_engine.mjs';
import { openDynamicStore, tailJsonl, classifyMemoryTier } from '../cage-app/dynamic_storage.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const post = (port, p, body) => new Promise((resolve, reject) => {
  const data = Buffer.from(JSON.stringify(body));
  const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', agent: false, headers: { 'content-type': 'application/json', 'content-length': data.length } }, (res) => {
    const c = []; res.on('data', (x) => c.push(x));
    res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
  });
  req.on('error', reject); req.end(data);
});
const tmp = (t, p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const view = (claim, sourceGroup, score, w = 1, extra = {}) => ({ id: `${claim}-${sourceGroup}-${score}`, claim, sourceGroup, score, w, ...extra });

test('① 带符号闭式 S 与上升门禁', () => {
  assert.equal(COMMONSENSE_AXIOMS.length, 6);
  const one = inferImplicature({ views: [view('x', 'A', 0.9), view('x', 'A', 0.8)] });
  assert.equal(one.insufficient[0].n, 1); assert.equal(one.insufficient[0].S, 0); assert.equal(one.implicatures.length, 0);
  const two = inferImplicature({ views: [view('x', 'A', 0.9), view('x', 'B', 0.6)] });
  assert.equal(two.implicatures[0].S, 1); assert.equal(two.implicatures[0].verdict, 'CONFIRMED_IMPLICATURE');
  const veto = inferImplicature({ views: [view('x', 'A', 0.9), view('x', 'B', 0.9), view('x', 'C', 0, -1, { literal: true })] });
  assert.equal(veto.vetoed[0].S, -1); assert.equal(veto.vetoed[0].verdict, 'VETOED'); assert.equal(veto.implicatures.length, 0);
  const weak = inferImplicature({ views: [view('x', 'A', 0.9), view('x', 'B', 0.49)] });
  assert.equal(weak.insufficient[0].S, 0);
  const ax = inferImplicature({ utterance: '界面又乱了', userProfile: { implies: ['full_global_layout'] } });
  assert.ok(ax.implicatures.some((i) => i.claim === 'full_global_layout'));
  assert.ok(ax.humanAdvice.includes('话外之意'));
  const g = enforceElevationGate({ rootPattern: 'a', dynamicUpgrade: 'b' });
  assert.deepEqual([g.ok, g.verdict, g.missing], [false, 'NEEDS_ELEVATION', ['crossRepoScope', 'revisitAntiPatterns']]);
  assert.deepEqual(enforceElevationGate({ rootPattern: 'a', dynamicUpgrade: 'b', crossRepoScope: 'c', revisitAntiPatterns: ['d'] }), { ok: true, verdict: 'ELEVATED' });
});

test('② 形状相似度与全项目查找', () => {
  const F_Q = ['a', 'b']; const F_B = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  assert.equal(computeShapeSimilarity({ features: F_Q }, { features: F_B }, 'eq'), 0.25);
  assert.equal(computeShapeSimilarity({ features: F_Q }, { features: F_B }, 'sub'), 1);
  assert.equal(computeShapeSimilarity({ features: [], vector: { x: 0.2 } }, { features: ['z'], vector: { x: 0.7, y: 1 } }, 'sub'), 0.5);
  const r = searchProjectByShape({ rootDir: ROOT, dataDir: path.join(ROOT, 'data'), queryFeatures: ['full_file_read'], mode: 'sub', minScore: 0.5, limit: 500 });
  assert.ok(r.ok && r.scanned > 50 && r.matched > 0);
  assert.ok(r.matches.every((m) => m.features.includes('full_file_read')));
  assert.ok(r.matches.some((m) => m.file === 'cage-app/state_plane.mjs'));
  assert.ok(r.summary.includes('full_file_read'));
});

test('③ dynamic_storage：WAL + FTS5 BM25 / tailJsonl / 分层', (t) => {
  const dir = tmp(t, 'dyn-');
  const store = openDynamicStore(path.join(dir, 'mem.db'));
  assert.equal(store.journalMode(), 'wal');
  const s1 = store.syncItems('lesson', [{ id: '1', text: 'sqlite wal checkpoint lesson', hits: 6 }, { id: '2', text: 'unrelated banana note' }]);
  assert.deepEqual([s1.added, s1.updated, s1.unchanged], [2, 0, 0]);
  const s2 = store.syncItems('lesson', [{ id: '1', text: 'sqlite wal checkpoint lesson' }, { id: '2', text: 'banana changed text' }]);
  assert.deepEqual([s2.added, s2.updated, s2.unchanged], [0, 1, 1]);
  const hit = store.search('checkpoint wal');
  assert.equal(hit.length, 1); assert.equal(hit[0].id, '1'); assert.ok(hit[0].score > 0); assert.ok(['hot', 'warm', 'cold'].includes(hit[0].memoryTier));
  assert.equal(store.search('apple').length, 0);

  const f = path.join(dir, 'big.jsonl');
  const lines = Array.from({ length: 500 }, (_, i) => (i === 490 ? '{bad json' : JSON.stringify({ n: i })));
  fs.writeFileSync(f, lines.join('\n') + '\n');
  const tail = tailJsonl(f, { limit: 20 });
  assert.equal(tail.rows.length, 19); assert.equal(tail.badLines, 1);
  assert.deepEqual(tail.rows.map((r) => r.n), [...Array(10).keys()].map((i) => 480 + i).concat([...Array(9).keys()].map((i) => 491 + i)));
  const small = tailJsonl(f, { limit: 20, maxBytes: 100 });
  assert.ok(small.bytesRead <= 101 && small.truncatedHead && small.rows.every((r) => r.n >= 490));
  assert.equal(tailJsonl(path.join(dir, 'nope.jsonl')).exists, false);

  const now = Date.parse('2026-06-01T00:00:00Z'); const ago = (d) => new Date(now - d * 86400000).toISOString();
  assert.equal(classifyMemoryTier({ hits: 0, ts: ago(1) }, now), 'hot');
  assert.equal(classifyMemoryTier({ hits: 9, ts: ago(400) }, now), 'hot');
  assert.equal(classifyMemoryTier({ hits: 1, ts: ago(30) }, now), 'warm');
  assert.equal(classifyMemoryTier({ hits: 0, ts: ago(200) }, now), 'cold');
  store.close(); // 先关连接，Windows 上才能删临时目录
});

test('④ 端点 200 + 红线', async (t) => {
  const dir = tmp(t, 'gv-');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start();
  console.log = log;
  t.after(() => app.stop());
  const a = await post(port, '/api/search/shape', { queryFeatures: ['full_file_read'], mode: 'sub', limit: 5 });
  assert.equal(a.status, 200); assert.ok(a.json.ok && a.json.matches.length > 0);
  const b = await post(port, '/api/commonsense/infer', { utterance: '界面又乱了', views: [view('full_global_layout', 'A', 0.9), view('full_global_layout', 'B', 0.7)], proposal: {} });
  assert.equal(b.status, 200); assert.equal(b.json.implicatures[0].S, 1); assert.equal(b.json.elevation.verdict, 'NEEDS_ELEVATION');

  const cs = fs.readFileSync(path.join(ROOT, 'core/commonsense_frame.mjs'), 'utf8');
  assert.ok(cs.split(/\r?\n/).length <= 186 && cs.split(/\r?\n/).filter((l, i, arr) => !(i === arr.length - 1 && l === '')).length <= 185);
  assert.ok(!/^\s*(import|export)[^;]*from\s+['"]\./m.test(cs) && !/^\s*import\s/m.test(cs));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.dependencies, {});
  const facade = fs.readFileSync(path.join(ROOT, 'core/world_facade.mjs'));
  assert.ok(crypto.createHash('sha256').update(facade).digest('hex').length === 64);
  assert.ok(!/oak_triad|commonsense|shape_search|dynamic_storage/.test(facade.toString('utf8')), 'world_facade 未被触碰');
});
