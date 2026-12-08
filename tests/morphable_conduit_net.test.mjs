// tests/morphable_conduit_net.test.mjs — 可收缩·可变形·可卷曲神经传导网：神经性质 + 收缩传递无损展开 + 塑性 + 通电（全部夹具跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConduitNet, loadConduitNet, saveConduitNet, connectPipe, foldSubgraph, unfoldSubgraph, rewireNet, curlAtCurvature, propagateLiquidPulse, adaptConduitFromOutcome, conduitNetSnapshot } from '../core/morphable_conduit_net.mjs';
import { handleMcpMessage } from '../tools/mcp_server.mjs';
import { assembleBriefViaEffectBus } from '../tools/coder_brief_plugins.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `conduit-${n}-`));
const rm = (...ds) => () => ds.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
const EMPTY = { version: 1, nodes: {}, pipes: {}, folded: {}, ticks: 0 };
const pipe = (net, id, from, to, o = {}) => { const r = connectPipe(net, { id, from, to, weight: 1, tau: 0, ...o }); assert.equal(r.ok, true); return r; };
const chain = () => { const n = createConduitNet(); pipe(n, 'p1', 'src', 'a'); pipe(n, 'p2', 'a', 'b'); pipe(n, 'p3', 'b', 'dst'); return n; };
const rpc = (dataDir, method, params) => handleMcpMessage({ jsonrpc: '2.0', id: 1, method, params }, { dataDir }).result;
const call = (dataDir, name) => JSON.parse(rpc(dataDir, 'tools/call', { name, arguments: {} }).content[0].text);

test('① 核心 <=195 行、零相对 import、核心零吞错；world_facade 没被碰', () => {
  const s = src('core/morphable_conduit_net.mjs'); const n = s.split(/\r?\n/).length;
  assert.ok(n <= 195, `${n} 行`);
  assert.ok(!/from\s+['"]\./.test(s) && !/import\(/.test(s), '零相对 import');
  assert.ok(!/node:child_process|node:http|node:net/.test(s), '纯核不碰进程/网络');
  assert.ok(!/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(s), '核心不许空 catch 吞错');
  assert.ok(!/morphable_conduit_net/.test(src('core/world_facade.mjs')), 'world_facade 未被改动接线');
});

test('② 神经性质：tanh 饱和 / 抑制极性 / 曲率阻抗 / 不应期 / 侧抑制 / 非法管 / 只读', () => {
  const hub = createConduitNet(); const seeds = {};
  for (let i = 0; i < 6; i++) { pipe(hub, `h${i}`, `s${i}`, 'T'); seeds[`s${i}`] = 1; }
  const sat = propagateLiquidPulse(hub, { seeds, steps: 1 });
  assert.ok(Object.values(sat.activations).every((v) => Math.abs(v) <= 1), 'tanh 饱和不超 [-1,1]');
  assert.ok(sat.activations.T > 0.95 && sat.activations.T <= 1, `6 路汇入第 1 步即饱和 T=${sat.activations.T}`);
  const decayed = propagateLiquidPulse(hub, { seeds, steps: 3 }).activations.T;
  assert.ok(decayed < sat.activations.T && decayed > 0, `源进入不应期后无新输入，T 按阻尼衰减 ${decayed}`);

  const A = createConduitNet(); pipe(A, 'e', 'x', 't', { weight: 0.6, tau: 1 });
  const base = propagateLiquidPulse(A, { seeds: { x: 1 } }).activations.t; assert.ok(base > 0);
  pipe(A, 'i', 'inh', 't', { weight: 0.4, tau: 1, polarity: -1 });
  assert.ok(propagateLiquidPulse(A, { seeds: { x: 1, inh: 1 } }).activations.t < base, '抑制管压低目标激活');
  const C = createConduitNet(); pipe(C, 'i', 'x', 't', { weight: 0.6, tau: 1, polarity: -1 });
  assert.ok(propagateLiquidPulse(C, { seeds: { x: 1 } }).activations.t < 0, '纯抑制管让目标为负');

  const run = (curv) => { const n = createConduitNet(); pipe(n, 'p', 'x', 't', { weight: 0.6, tau: 1 }); if (curv) curlAtCurvature(n, 'p', { curvature: curv, bridgeHint: '造桥' }); return propagateLiquidPulse(n, { seeds: { x: 1 } }); };
  const straight = run(0); const curled = run(1);
  assert.ok(curled.activations.t < straight.activations.t * 0.4, '高曲率显著降低直通幅度');
  assert.deepEqual(straight.curledAlerts, []);
  assert.deepEqual([curled.curledAlerts.length, curled.curledAlerts[0].pipeId, curled.curledAlerts[0].bridgeHint], [1, 'p', '造桥']);
  assert.ok(Math.abs(curled.curledAlerts[0].impedance - 0.3) < 1e-9, '阻抗 1-0.7*1');

  const ring = (ref) => { const n = createConduitNet(); pipe(n, 'r1', 'a', 'b', { tau: 1 }); pipe(n, 'r2', 'b', 'a', { tau: 1 }); for (const id of Object.keys(n.nodes)) n.nodes[id].refractory = ref; return n; };
  const withRef = ring(2); const frozen = JSON.stringify(withRef);
  const aRef = propagateLiquidPulse(withRef, { seeds: { a: 1 }, steps: 3 }).activations.a;
  const aFree = propagateLiquidPulse(ring(-1), { seeds: { a: 1 }, steps: 3 }).activations.a;
  assert.ok(aRef < aFree, `不应期压住回环自激 ${aRef} < ${aFree}`);
  assert.equal(JSON.stringify(withRef), frozen, '脉冲传导纯只读不破坏拓扑');
  for (const ref of [2, -1]) assert.ok(Object.values(propagateLiquidPulse(ring(ref), { seeds: { a: 1 }, steps: 50 }).activations).every((v) => Math.abs(v) <= 1), '长跑不爆炸');

  const lat = createConduitNet(); pipe(lat, 'z1', 'x', 'z', { weight: 0 }); pipe(lat, 'z2', 'y', 'z', { weight: 0 });
  const pulse = (o) => propagateLiquidPulse(lat, { seeds: { x: 1, y: 0.2 }, steps: 1, ...o }).activations.y;
  assert.ok(pulse({}) < pulse({ inhibition: 0 }), '强节点侧抑制弱节点');

  const bad = createConduitNet();
  for (const spec of [{ from: 'a', to: 'a' }, { from: '', to: 'b' }, { to: 'b' }, { from: 'a', to: 'b', polarity: 0 }, { from: 'a', to: 'b', polarity: 2 }]) assert.deepEqual(connectPipe(bad, spec), { ok: false, error: 'INVALID_PIPE' });
  assert.deepEqual(bad, EMPTY, '非法管不留任何残渣');
  const clamped = connectPipe(bad, { from: 'a', to: 'b', weight: 5, curvature: -3 }).pipe;
  assert.deepEqual([clamped.weight, clamped.curvature, clamped.polarity], [1, 0, 1]);
  assert.deepEqual([bad.nodes.a.threshold > 0, bad.nodes.a.refractory > 0], [true, true], '自动建节点带 threshold / refractory');
});

test('③ 收缩成泡仍可中继传递，展开 100% 还原', (t) => {
  const net = chain(); const before = structuredClone(net);
  assert.ok(propagateLiquidPulse(net, { seeds: { src: 1 } }).activations.dst > 0);
  const f = foldSubgraph(net, 'mid', ['a', 'b']);
  assert.deepEqual([f.ok, f.bubble], [true, 'bubble:mid']);
  assert.ok(net.nodes['bubble:mid'] && !net.nodes.a && !net.nodes.b);
  assert.deepEqual(Object.keys(net.folded.mid.nodes).sort(), ['a', 'b']); assert.deepEqual(Object.keys(net.folded.mid.pipes), ['p2']);
  assert.deepEqual([net.pipes.p1.to, net.pipes.p3.from], ['bubble:mid', 'bubble:mid'], '外部边重定向到泡');
  const through = propagateLiquidPulse(net, { seeds: { src: 1 } });
  assert.ok(through.activations.dst > 0, '收缩后信号仍穿泡传到 dst'); assert.deepEqual([...through.activePipes].sort(), ['p1', 'p3']);
  assert.ok(propagateLiquidPulse(net, { seeds: { a: 1 } }).activations.dst > 0, '种子落在泡内成员也能传出');
  assert.deepEqual(foldSubgraph(net, 'mid', ['src']), { ok: false, error: 'INVALID_FOLD' });
  assert.deepEqual(foldSubgraph(net, 'g2', ['ghost']), { ok: false, error: 'INVALID_FOLD' });
  const dd = mk('fold'); t.after(rm(dd)); const file = path.join(dd, 'n.json'); saveConduitNet(file, net);
  const reloaded = loadConduitNet(file); assert.deepEqual(reloaded, net, '折叠态原子落盘往返一致');
  assert.deepEqual(unfoldSubgraph(reloaded, 'mid').restoredNodes.sort(), ['a', 'b']);
  assert.deepEqual(reloaded, before, '磁盘往返后展开仍 100% 还原原节点与原管');
  assert.deepEqual(unfoldSubgraph(net, 'mid').restoredPipes, ['p2']); assert.deepEqual(net, before);
  assert.deepEqual(unfoldSubgraph(net, 'mid'), { ok: false, error: 'NOT_FOLDED' });
});

test('④ 赫布/反赫布塑性 + 修形状 + 原子磁盘往返 + 坏盘降级', (t) => {
  const net = createConduitNet(); pipe(net, 'p', 'x', 'y', { weight: 0.5, tau: 1 });
  const up = adaptConduitFromOutcome(net, { activePipes: ['p', 'ghost'], passed: true });
  assert.deepEqual([up.strengthened, net.pipes.p.weight.toFixed(4), net.ticks], [['p'], '0.5750', 1]);
  net.pipes.p.weight = 0.5; const flips = [];
  for (let i = 0; i < 3; i++) flips.push(adaptConduitFromOutcome(net, { activePipes: ['p'], passed: false, lr: 0.5 }).flipped.length);
  assert.deepEqual(flips, [0, 0, 1]); assert.deepEqual([net.pipes.p.polarity, net.pipes.p.weight, net.ticks], [-1, 0.3, 4]);
  assert.ok(propagateLiquidPulse(net, { seeds: { x: 1 } }).activations.y < 0, '连续失败后的管变成避坑抑制');

  const r = createConduitNet(); pipe(r, 'dead', 'a', 'b', { weight: 0.01 }); pipe(r, 'live', 'b', 'c', { weight: 0.5 }); pipe(r, 'trap', 'c', 'd', { weight: 0.7 });
  const out = rewireNet(r, { flipPipeIds: ['trap', 'nope'], addPipes: [{ id: 'new', from: 'd', to: 'e', weight: 0.4 }, { from: 'q', to: 'q' }] });
  assert.deepEqual([out.pruned, out.flipped, out.added, out.rejected], [['dead'], ['trap'], ['new'], ['?']]);
  assert.deepEqual(Object.keys(r.pipes).sort(), ['live', 'new', 'trap']);
  assert.deepEqual([r.pipes.trap.polarity, r.pipes.live.weight, r.pipes.live.polarity], [-1, 0.5, 1]);
  const snap = conduitNetSnapshot(r); assert.deepEqual([snap.readOnly, snap.pipeCount, snap.inhibitoryCount], [true, 3, 1]);

  const dd = mk('disk'); t.after(rm(dd)); const file = path.join(dd, 'sub', 'net.json');
  saveConduitNet(file, r); assert.deepEqual(loadConduitNet(file), r); assert.deepEqual(fs.readdirSync(path.dirname(file)), ['net.json'], '原子写盘不留 tmp');
  for (const bad of ['{坏盘', '[]', '{"nodes":[],"pipes":{}}']) { fs.writeFileSync(file, bad); assert.deepEqual(loadConduitNet(file), EMPTY, bad); }
  assert.deepEqual(loadConduitNet(path.join(dd, 'nope.json')), EMPTY);
  assert.throws(() => saveConduitNet(path.join(file, 'x.json'), r), '写不进去直接抛，不吞错');
});

test('⑤ 通电：HTTP 只读端点、MCP conduit_net_status、简报插件、UI 入口、接线体检全空', async (t) => {
  const dd = mk('http'); t.after(rm(dd));
  const app = createCageApp({ dataDir: dd, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); });
  const get = async () => (await fetch(`http://127.0.0.1:${port}/api/world/conduit-net`)).json();
  const snapDir = () => fs.readdirSync(dd).sort().join('|'); const before = snapDir();
  const key = (j) => [j.ok, j.readOnly, j.persisted, j.pipeCount, j.nodeCount, j.inhibitoryCount];
  assert.deepEqual(key(await get()), [true, true, false, 0, 0, 0]); assert.deepEqual(key(call(dd, 'conduit_net_status')), [true, true, false, 0, 0, 0]);
  assert.equal(snapDir(), before, '缺文件时端点与 MCP 都不许新建文件');
  const net = chain(); net.pipes.p2.polarity = -1; const file = path.join(dd, 'conduit_net.json'); saveConduitNet(file, net);
  const bytes = fs.readFileSync(file); const after = snapDir();
  assert.deepEqual(key(await get()), [true, true, true, 3, 4, 1]); assert.deepEqual(key(call(dd, 'conduit_net_status')), [true, true, true, 3, 4, 1]);
  assert.ok(rpc(dd, 'tools/list', {}).tools.some((x) => x.name === 'conduit_net_status'));
  assert.ok(bytes.equals(fs.readFileSync(file)) && snapDir() === after, 'GET / MCP 0 字节写盘');

  const pd = mk('brief'); t.after(rm(pd));
  const args = { workspace: pd, dataDir: pd, task: '修复 alpha 模块', toolForm: { toolIds: [], modes: [], pruned: { selected: 0, registry: 0 }, missingCaps: [] }, boundaryCheck: { action: 'PROCEED', reason: 'ok' } };
  assert.ok(!assembleBriefViaEffectBus(args).brief.includes('[神经传导网]'), '无盘=本段为空');
  const pn = createConduitNet(); pipe(pn, 'g1', 'alpha', 'beta', { weight: 0.9 }); curlAtCurvature(pn, 'g1', { curvature: 0.9, bridgeHint: '先搭桥' });
  saveConduitNet(path.join(pd, 'conduit_net.json'), pn);
  const on = assembleBriefViaEffectBus(args).brief;
  assert.match(on, /\[神经传导网\] 高激活:beta\(兴奋/); assert.match(on, /卷曲警示:g1→先搭桥/);
  assert.ok(!assembleBriefViaEffectBus(args, { disabledPlugins: ['conduit_net_pulse'] }).brief.includes('[神经传导网]'), '插件可热拔');

  const ui = src('cage-app/user_ui.html');
  assert.match(ui, /\['conduit-net',\s*'[^']+',/, 'ORGANS 里要有 conduit-net');
  assert.match(ui, /'lossless-lessons', 'conduit-net', 'self-evolution', 'refinery', 'atlas'\];/, 'WORLD_JSON 插在 refinery 之前且末尾保持');
  for (const rel of ['cage-app/admin_api.mjs', 'tools/mcp_server.mjs', 'tools/coder_brief_plugins.mjs']) assert.match(src(rel), /from '\.\.\/core\/morphable_conduit_net\.mjs'/, rel);
  assert.deepEqual(checkArchitectureHealth(REPO), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
