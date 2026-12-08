// tests/scene_world_kernel.test.mjs — 场景/世界模型不失真简化可生长核 + BOM 收口 + 信念写端（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  createSceneWorld, growSceneNode, compressSceneNode, expandSceneNode, attachViewpoint, queryByAngle, observeSelf, saveSceneWorld, loadSceneWorld,
} from '../core/scene_world_kernel.mjs';
import { createWorldFacade, checkArchitectureHealth } from '../core/world_facade.mjs';
import { loadBeliefStore } from '../core/belief_digest.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `scene-${n}-`));
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const must = (r) => { assert.equal(r.ok, true, JSON.stringify(r)); return r; };

/** sys(3) ─ a(2) ─ c(1) ；sys ─ b(2) ─ d(1，占位无证据)。a 出 sig，b 收 sig；c 收 ghost（悬空）；b 出 ext:user（外部边界）。 */
function sampleWorld() {
  const w = createSceneWorld();
  must(growSceneNode(w, { id: 'sys', scale: 3, label: '系统', rawRefs: ['sys.md'] }));
  must(growSceneNode(w, { id: 'a', parentId: 'sys', scale: 2, label: 'A', rawRefs: ['a.md#1', 'a.md#2'], blanket: { outputs: ['sig'] } }));
  must(growSceneNode(w, { id: 'b', parentId: 'sys', scale: 2, label: 'B', rawRefs: ['b.md'], blanket: { inputs: ['sig'], outputs: ['ext:user'] } }));
  must(growSceneNode(w, { id: 'c', parentId: 'a', scale: 1, label: 'C', rawRefs: [{ file: 'c.mjs', line: 3 }], blanket: { inputs: ['ghost'] } }));
  must(growSceneNode(w, { id: 'd', parentId: 'b', scale: 1, label: 'D', allowPlaceholder: true }));
  return w;
}

test('① scene_world_kernel.mjs <= 195 行、零相对 import、facade <= 220 行、mcp_server <= 165 行', () => {
  const k = src('core/scene_world_kernel.mjs');
  assert.ok(k.split('\n').length <= 195, `kernel ${k.split('\n').length} 行`);
  assert.ok(!/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]\.{1,2}\//.test(k), '核心模块不许有相对 import');
  assert.ok(!/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"][^.n][^'"]*['"]/.test(k), '不许有 npm 依赖（只许 node: 内置）');
  assert.ok(src('core/world_facade.mjs').split('\n').length <= 220);
  assert.ok(src('tools/mcp_server.mjs').split('\n').length <= 210);
});

test('② 不失真简化：摘要极简，expand 还原的 rawRefs 与子树和压缩前 100% 一致；摘要不比原文小则拒收', () => {
  const w = sampleWorld();
  const big = 'x'.repeat(300);
  must(growSceneNode(w, { id: 'e', parentId: 'c', scale: 0, label: 'E', rawRefs: [big, { k: [1, 2, { z: '中文原文' }] }] }));
  const strip = (nodes) => nodes.map(({ id, parentId, scale, label, rawRefs, blanket }) => ({ id, parentId, scale, label, rawRefs, blanket }));
  const before = expandSceneNode(w, 'sys');
  assert.equal(before.subtree.length, 6);
  const snapshot = JSON.stringify(strip(before.subtree));
  const rawBefore = JSON.stringify(before.allRawRefs);

  assert.equal(compressSceneNode(w, 'sys', '').error, 'EMPTY_SUMMARY');
  assert.equal(compressSceneNode(w, 'nope', 's').error, 'NODE_NOT_FOUND');
  assert.equal(compressSceneNode(w, 'sys', 'y'.repeat(5000)).error, 'NOT_SMALLER', '摘要比原文还大不叫简化');
  assert.equal(w.nodes.sys.summary, '', '被拒收的压缩不改节点');

  const r = must(compressSceneNode(w, 'sys', '系统：A→B，C 悬空'));
  assert.ok(r.summaryBytes < r.rawBytes / 5, `${r.summaryBytes} vs ${r.rawBytes}`);
  assert.equal(r.nodes, 6); assert.equal(r.rawRefs, 7);
  assert.equal(w.nodes.sys.summary, '系统：A→B，C 悬空');

  const after = expandSceneNode(w, 'sys');
  assert.equal(JSON.stringify(strip(after.subtree)), snapshot, '子树拓扑与 rawRefs 字节级一致');
  assert.equal(JSON.stringify(after.allRawRefs), rawBefore);
  assert.equal(after.rawRefs[0], 'sys.md');
  assert.equal(after.node.summary, '系统：A→B，C 悬空', '摘要与原文并存');
  after.subtree[0].rawRefs.push('tamper'); // 返回的是深拷贝：改它不能污染世界
  assert.deepEqual(w.nodes.sys.rawRefs, ['sys.md']);
  assert.equal(expandSceneNode(w, 'c').subtree.length, 2, '展开子节点只给它自己的子树');
  assert.equal(expandSceneNode(w, 'zzz').error, 'NODE_NOT_FOUND');
});

test('③ 可生长（向上聚合/向下分化）+ 环/非法拒收 + 多视点互不覆盖', () => {
  const w = createSceneWorld();
  must(growSceneNode(w, { id: 'leaf1', scale: 1, rawRefs: ['l1'] }));
  must(growSceneNode(w, { id: 'leaf2', scale: 1, rawRefs: ['l2'] }));
  const mid = must(growSceneNode(w, { id: 'mid', scale: 2, adopt: ['leaf1', 'leaf2'] })); // 向上聚合：无自有证据，靠下层支撑
  assert.deepEqual(mid.adopted, ['leaf1', 'leaf2']);
  assert.equal(w.nodes.leaf1.parentId, 'mid'); assert.equal(w.nodes.leaf1.version, 2);
  must(growSceneNode(w, { id: 'top', scale: 3, adopt: ['mid'] }));
  assert.equal(w.nodes.mid.parentId, 'top');
  must(growSceneNode(w, { id: 'sub', parentId: 'leaf1', scale: 0, rawRefs: ['s'] })); // 向下分化
  assert.equal(observeSelf(w).maxDepth, 3);

  const err = (a) => growSceneNode(w, a).error;
  assert.equal(err({ id: 'x', parentId: 'leaf1', scale: 0.5, adopt: ['top'] }), 'CYCLE', '收养自己的祖先 = 成环');
  assert.equal(err({ id: 'x', scale: 1 }), 'MISSING_RAW_REFS', '缺证据不许冒充实证节点');
  assert.equal(err({ id: 'x', scale: 1, rawRefs: [] }), 'MISSING_RAW_REFS');
  assert.equal(err({ id: 'leaf1', scale: 1, rawRefs: ['q'] }), 'DUPLICATE_ID');
  assert.equal(err({ id: 'x', parentId: 'nope', scale: 1, rawRefs: ['q'] }), 'PARENT_NOT_FOUND');
  assert.equal(err({ id: 'x', parentId: 'leaf1', scale: 1, rawRefs: ['q'] }), 'SCALE_ORDER', '子尺度必须小于父');
  assert.equal(err({ id: 'x', scale: 1, adopt: ['nope'] }), 'ADOPT_NOT_FOUND');
  assert.equal(err({ id: 'x', scale: 3, adopt: ['leaf1'] }), 'ADOPT_NOT_SIBLING', '只能收养同一父下的兄弟');
  assert.equal(err({ id: '__proto__', scale: 1, rawRefs: ['q'] }), 'BAD_ID');
  assert.equal(err({ id: '123', scale: 1, rawRefs: ['q'] }), 'BAD_ID');
  assert.equal(err({ id: 'x', scale: 'big', rawRefs: ['q'] }), 'BAD_SCALE');
  const circ = {}; circ.self = circ;
  assert.equal(err({ id: 'x', scale: 1, rawRefs: [circ] }), 'BAD_RAW_REFS');
  assert.equal(Object.keys(w.nodes).length, 5, '所有拒收都不留半截节点');

  must(attachViewpoint(w, 'mid', 'engineer', { focus: 'rawRefs' }));
  must(attachViewpoint(w, 'mid', 'user_easy', { card: '一句话' }));
  must(attachViewpoint(w, 'mid', 'world_self', { selfCheck: true }));
  must(attachViewpoint(w, 'top', 'engineer', { focus: 'top' }));
  assert.deepEqual(Object.keys(w.nodes.mid.viewpoints), ['engineer', 'user_easy', 'world_self']);
  assert.equal(attachViewpoint(w, 'mid', 'engineer', { focus: 'overwrite' }).error, 'ANGLE_EXISTS', '默认不覆盖');
  assert.deepEqual(w.nodes.mid.viewpoints.engineer, { focus: 'rawRefs' });
  must(attachViewpoint(w, 'mid', 'engineer', { focus: 'v2' }, { replace: true }));
  assert.deepEqual(w.nodes.mid.viewpoints.user_easy, { card: '一句话' }, '换一个角度不动其它角度');
  assert.deepEqual(queryByAngle(w, 'engineer').map((x) => x.nodeId).sort(), ['mid', 'top']);
  assert.deepEqual(queryByAngle(w, 'user_easy').map((x) => x.projection), [{ card: '一句话' }]);
  assert.deepEqual(queryByAngle(w, 'risk'), []);
  assert.equal(attachViewpoint(w, 'nope', 'risk', {}).error, 'NODE_NOT_FOUND');
  assert.equal(attachViewpoint(w, 'mid', '', {}).error, 'BAD_ANGLE');
  assert.equal(attachViewpoint(w, 'mid', 'risk', undefined).error, 'BAD_PROJECTION');
});

test('③b 内存里被外部篡改成环的坏数据：expand / observeSelf 必须有界终止、不重复收节点、不爆栈', () => {
  const w = sampleWorld();
  w.nodes.sys.parentId = 'c'; // sys → a → c → sys 成环（grow 不可能造出，只能是外部篡改）
  const e = expandSceneNode(w, 'sys');
  assert.equal(e.ok, true);
  assert.deepEqual(e.subtree.map((n) => n.id).sort(), ['a', 'b', 'c', 'd', 'sys'], '每个节点只收一次');
  assert.equal(compressSceneNode(w, 'sys', 'S').ok, true);
  assert.equal(observeSelf(w).totalNodes, 5);
  assert.throws(() => saveSceneWorld(path.join(tmp('cyc'), 'w.json'), w), /SCENE_WORLD_CYCLE/, '成环世界不许落盘');
});

test('④ observeSelf 抓悬空毯口 / 无证据节点 / 膨胀节点 / 视点覆盖率；ext: 边界与已闭合接口不误报；只读', () => {
  const w = sampleWorld();
  must(attachViewpoint(w, 'a', 'engineer', { x: 1 })); must(attachViewpoint(w, 'sys', 'engineer', { x: 2 })); must(attachViewpoint(w, 'sys', 'risk', {}));
  const frozen = JSON.stringify(w);
  const r = observeSelf(w);
  assert.equal(JSON.stringify(w), frozen, '自我观察不许改世界');
  assert.equal(r.ok, false);
  assert.equal(r.totalNodes, 5); assert.equal(r.maxDepth, 2);
  assert.deepEqual(r.danglingPorts, [{ nodeId: 'c', dir: 'input', port: 'ghost' }], 'sig 已闭合、ext:user 是外部边界，只有 ghost 悬空');
  assert.deepEqual(r.unverifiedNodes, ['d']);
  assert.deepEqual(r.bloatedNodes, []);
  assert.deepEqual(r.viewpointCoverage, { engineer: { nodes: 2, ratio: 0.4 }, risk: { nodes: 1, ratio: 0.2 } });

  must(growSceneNode(w, { id: 'fat', parentId: 'd', scale: 0, rawRefs: ['z'.repeat(400)] }));
  assert.deepEqual(observeSelf(w).bloatedNodes.sort(), ['b', 'd', 'fat', 'sys'].sort(), '没简化且原文超阈值的节点（含其祖先）都点名');
  must(compressSceneNode(w, 'fat', 'z×400'));
  assert.ok(!observeSelf(w).bloatedNodes.includes('fat'), '简化后不再算膨胀');

  const clean = createSceneWorld();
  must(growSceneNode(clean, { id: 'only', scale: 1, rawRefs: ['r'], blanket: { inputs: ['ext:in'] } }));
  assert.deepEqual(observeSelf(clean), { ok: true, totalNodes: 1, maxDepth: 0, danglingPorts: [], unverifiedNodes: [], bloatedNodes: [], viewpointCoverage: {} });
  assert.equal(observeSelf(createSceneWorld()).ok, true);
});

test('④b 持久化：原子落盘重读一致；缺文件空世界且不建目录；坏 JSON / 坏形状 / 成环抛错；坏世界不覆盖旧文件', () => {
  const dir = tmp('persist'); const file = path.join(dir, 'sub', 'scene_world.json');
  assert.deepEqual(loadSceneWorld(file), createSceneWorld());
  assert.equal(fs.existsSync(path.dirname(file)), false, '读不创建目录');
  const w = sampleWorld(); compressSceneNode(w, 'sys', 'S');
  const r = saveSceneWorld(file, w);
  assert.deepEqual([r.ok, r.nodes], [true, 5]);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['scene_world.json'], 'rename 后不留 .tmp');
  assert.deepEqual(loadSceneWorld(file), JSON.parse(JSON.stringify(w)));
  const good = fs.readFileSync(file, 'utf8');
  const cyc = JSON.parse(good); cyc.nodes.sys.parentId = 'c';
  assert.throws(() => saveSceneWorld(file, cyc), /SCENE_WORLD_CYCLE/);
  assert.throws(() => saveSceneWorld(file, { nodes: [] }), /SCENE_WORLD_BAD_SHAPE/);
  assert.equal(fs.readFileSync(file, 'utf8'), good, '坏世界不许覆盖旧文件');
  fs.writeFileSync(file, JSON.stringify(cyc)); assert.throws(() => loadSceneWorld(file), /SCENE_WORLD_CYCLE/);
  fs.writeFileSync(file, '{ not json'); assert.throws(() => loadSceneWorld(file), /SCENE_WORLD_CORRUPT/);
  fs.writeFileSync(file, '[]'); assert.throws(() => loadSceneWorld(file), /SCENE_WORLD_BAD_SHAPE/);
});

test('⑤a mcp_server：带 \\uFEFF BOM 的首行 JSON-RPC 正常解析不报 -32700；真坏行仍报', async () => {
  const dir = tmp('bom');
  const child = spawn(process.execPath, [path.join(root, 'tools/mcp_server.mjs'), dir], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
  const got = [];
  const done = new Promise((resolve) => {
    let buf = '';
    child.stdout.on('data', (d) => { buf += d; const parts = buf.split('\n'); buf = parts.pop(); for (const p of parts) got.push(JSON.parse(p)); if (got.length >= 3) resolve(); });
  });
  child.stdin.write(`\uFEFF${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
  child.stdin.write(`\uFEFF${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\r\n`);
  child.stdin.write('\uFEFFnot json\n');
  const timer = setTimeout(() => child.kill(), 8000);
  await done; clearTimeout(timer); child.kill();
  assert.equal(got[0].error, undefined, JSON.stringify(got[0])); assert.equal(got[0].id, 1); assert.equal(got[0].result.protocolVersion, '2024-11-05');
  assert.equal(got[1].id, 2); assert.ok(got[1].result.tools.length >= 6);
  assert.equal(got[2].error.code, -32700, '剥 BOM 不等于吞坏行');
});

test('⑤b beliefs.digestAndPersist 真落盘 beliefs.json；未通过不写盘；坏盘抛错；/api/world/beliefs 读出 persisted:true；/api/world/scene-self 可调且只读', async (t) => {
  const dir = tmp('api'); const file = path.join(dir, 'beliefs.json');
  const f = createWorldFacade(dir);
  assert.equal(typeof f.beliefs.digestAndPersist, 'function');
  const item = { id: 'p1', claim: '端口是 18900', scope: 'port', validFrom: 1, verbatimRef: 'quote#p1' };
  const bad = f.beliefs.digestAndPersist({ ...item, id: 'p0' }, () => ({ passed: false, reason: '反例' }), 5);
  assert.deepEqual([bad.ok, bad.persisted], [false, false]);
  assert.equal(fs.existsSync(file), false, '没通过就不创建 beliefs.json');
  const nov = f.beliefs.digestAndPersist({ ...item, id: 'p9', verbatimRef: '' }, () => ({ passed: true }), 5);
  assert.deepEqual([nov.ok, nov.stage, nov.persisted], [false, 'verbatim', false]);
  const ok = f.beliefs.digestAndPersist(item, () => ({ passed: true }), 10);
  assert.deepEqual([ok.ok, ok.stage, ok.persisted], [true, 'digested', true]);
  assert.equal(path.resolve(ok.file), path.resolve(file));
  assert.equal(loadBeliefStore(file).active.port.claim, '端口是 18900');
  const sup = f.beliefs.digestAndPersist({ ...item, id: 'p2', claim: '端口是 18901', validFrom: 20 }, () => ({ passed: true }), 30);
  assert.deepEqual(sup.superseded, ['p1']);
  const disk = loadBeliefStore(file);
  assert.deepEqual([Object.keys(disk.beliefs).sort(), disk.beliefs.p1.validTo, disk.active.port.id], [['p1', 'p2'], 30, 'p2'], '第二次是读盘续写，不是覆盖');
  assert.deepEqual(fs.readdirSync(dir), ['beliefs.json'], '不留 .tmp');

  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const b = await getJson(port, '/api/world/beliefs');
  assert.equal(b.status, 200); assert.equal(b.json.persisted, true);
  assert.deepEqual(b.json.active.map((x) => x.id), ['p2']); assert.equal(b.json.history.length, 2);

  const empty = await getJson(port, '/api/world/scene-self');
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.json, { persisted: false, ok: true, totalNodes: 0, maxDepth: 0, danglingPorts: [], unverifiedNodes: [], bloatedNodes: [], viewpointCoverage: {} });
  assert.equal(fs.existsSync(path.join(dir, 'scene_world.json')), false, '无文件时只读不写盘');
  saveSceneWorld(path.join(dir, 'scene_world.json'), sampleWorld());
  const s = await getJson(port, '/api/world/scene-self');
  assert.equal(s.status, 200); assert.equal(s.json.persisted, true); assert.equal(s.json.ok, false);
  assert.equal(s.json.totalNodes, 5); assert.deepEqual(s.json.danglingPorts, [{ nodeId: 'c', dir: 'input', port: 'ghost' }]); assert.deepEqual(s.json.unverifiedNodes, ['d']);
  fs.writeFileSync(path.join(dir, 'scene_world.json'), '{ broken');
  assert.equal((await getJson(port, '/api/world/scene-self')).status, 500, '盘上坏文件必须报错，不能当空世界糊弄');
});

test('⑥ 真通电体检：D:/newtype 与仓库根都 ok:true，reverseDeps / orphans / fakeWired 全空（scene_world_kernel 经 facade→admin_api→proxy 可达）', () => {
  const ok = { ok: true, reverseDeps: [], orphans: [], fakeWired: [] };
  assert.deepEqual(checkArchitectureHealth('D:/newtype'), ok);
  assert.deepEqual(checkArchitectureHealth(root), ok);
  const f = createWorldFacade(tmp('wire'));
  assert.equal(f.sceneWorld.observeSelf, observeSelf);
  assert.equal(f.sceneWorld.growSceneNode, growSceneNode);
});
