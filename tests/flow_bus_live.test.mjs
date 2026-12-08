// tests/flow_bus_live.test.mjs — 生产三流事件扇出总线：缺物证拒收 / 一次事件真落三个盘文件 / compile-view 读真实账 / 真通电体检全空（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFlowBus } from '../core/flow_bus.mjs';
import { createWorldFacade, checkArchitectureHealth } from '../core/world_facade.mjs';
import { loadStateLedger } from '../core/state_compiler.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `flow-${n}-`));
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const EVT = { id: 'e1', cue: 'run_node_test', action: 'tests/a.test.mjs', outcome: 'pass', contextKey: 'caged_coder', verbatimRef: 'sha256:abc', scope: 'test:a', claim: 'green', nodeId: 'run:abc', label: 'a.test', passed: true, profile: { P: 1, C: 1, O: 0.2, L: 0.8 } };

test('① flow_bus.mjs <= 145 行且零相对 import；facade <= 220', () => {
  const t = src('core/flow_bus.mjs');
  assert.ok(t.split('\n').length <= 145, `${t.split('\n').length} 行`);
  assert.ok(!/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]\.[^'"]*['"]/.test(t), '不许有相对 import');
  assert.ok(src('core/world_facade.mjs').split('\n').length <= 220);
});

test('② emitProductionEvent：缺 verbatimRef 拒收且不落盘；合法事件一次真落 3 个独立盘文件；端口缺失优雅跳过互不拖死', () => {
  const dir = tmp('emit'); const f = createWorldFacade(dir);
  for (const bad of [{ ...EVT, verbatimRef: undefined }, { ...EVT, verbatimRef: '  ' }, null]) assert.deepEqual(f.flowBus.emitProductionEvent(bad), { ok: false, error: 'MISSING_VERBATIM_REF' });
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.json')), [], '被拒收的不留痕');
  const r = f.flowBus.emitProductionEvent(EVT);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.fannedOut.ledger.ok, true); assert.equal(r.fannedOut.belief.persisted, true); assert.equal(r.fannedOut.scene.ok, true);
  for (const n of ['state_ledger.json', 'beliefs.json', 'scene_world.json']) assert.ok(fs.existsSync(path.join(dir, n)), n);
  assert.equal(loadStateLedger(path.join(dir, 'state_ledger.json')).events[0].verbatimRef, 'sha256:abc');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'beliefs.json'), 'utf8')).active['test:a'].claim, 'green');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'scene_world.json'), 'utf8')).nodes['run:abc'].rawRefs, ['sha256:abc']);
  // 未通过的事件：只进账本，不进信念
  const r2 = f.flowBus.emitProductionEvent({ ...EVT, id: 'e2', outcome: 'fail', verbatimRef: 'sha256:def', nodeId: undefined, passed: false });
  assert.deepEqual([r2.fannedOut.ledger.ok, r2.fannedOut.belief.skipped, r2.fannedOut.scene.skipped], [true, true, true]);
  // 单个端口抛错不拖死别的支；端口没注入就跳过
  const bus = createFlowBus({ dataDir: dir, ports: { ingestAndSaveLedger: () => { throw new Error('boom'); }, growAndSaveScene: () => ({ ok: true }) } });
  const r3 = bus.emitProductionEvent(EVT);
  assert.deepEqual([r3.fannedOut.ledger.ok, r3.fannedOut.ledger.error, r3.fannedOut.belief.skipped, r3.fannedOut.scene.ok], [false, 'boom', true, true]);
  assert.deepEqual(createFlowBus().emitProductionEvent(EVT).fannedOut.ledger, { skipped: true, reason: 'PORT_NOT_INJECTED' });
});

test('③ GET /api/world/compile-view：盘上无账 => source:empty；盘上有真实事件 => source:production 且读出刚落盘的事件', async (t) => {
  const dir = tmp('api');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const empty = await getJson(port, '/api/world/compile-view');
  assert.equal(empty.json.source, 'empty');
  assert.ok(!fs.existsSync(path.join(dir, 'state_ledger.json')), '只读端点不写盘');
  createWorldFacade(dir).flowBus.emitProductionEvent(EVT);
  const prod = await getJson(port, '/api/world/compile-view?scale=L3&budgetI=0.7');
  assert.equal(prod.status, 200); assert.equal(prod.json.source, 'production');
  assert.deepEqual(prod.json.paretoFront.map((s) => s.key), ['run_node_test::tests/a.test.mjs']);
  assert.deepEqual(prod.json.paretoFront[0].rawRefs, ['sha256:abc'], '读出的是刚落盘的真实事件，不是 demo');
});

test('④ 真通电体检：D:/newtype 与当前仓库 reverseDeps / orphans / fakeWired 全空', () => {
  const ok = { ok: true, reverseDeps: [], orphans: [], fakeWired: [] };
  assert.deepEqual(checkArchitectureHealth('D:/newtype'), ok);
  assert.deepEqual(checkArchitectureHealth(root), ok);
});
