// tests/regression/vroid_bridge_mvp.test.mjs — VRoid/VRM 真子进程 stdio JSON-RPC 闭环 + 零外链预览页 + /api/vroid/action 真 HTTP
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createExternalBridgeManager } from '../../cage-app/external_bridge_engine.mjs';
import { createCageApp } from '../../cage-app/proxy.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const ADAPTER = path.join(ROOT, 'tools', 'vroid_bridge_adapter.mjs');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const savedKey = process.env.DEEPSEEK_API_KEY; const savedHome = process.env.DSH_HOME; const emptyHome = mk('vroid-home-'); delete process.env.DEEPSEEK_API_KEY; process.env.DSH_HOME = emptyHome;
test.after(() => { if (savedKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = savedKey; if (savedHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = savedHome; fs.rmSync(emptyHome, { recursive: true, force: true }); });

test('VRoid 真子进程闭环：discover→connect→probe(native UNAVAILABLE)→open→snapshot→setParameter→setLayer→exportVRM→restore→detach，独立读盘证实', async () => {
  const d = mk('vroid-rt-'); const file = path.join(d, 'work', 'model.vrm'); const id = 'vroid_stdio'; const m = createExternalBridgeManager({ dataDir: path.join(d, 'bridge'), defaultTimeoutMs: 8000 });
  try {
    assert.equal(m.attachStdioProcessAdapter(id, { command: process.execPath, args: [ADAPTER, '--file', file, '--workdir', path.join(d, 'work')] }).ok, true);
    const dis = await m.discover(id); assert.equal(dis.state, 'DISCOVERED'); assert.equal(dis.data.nativeVroidGuiEdit, 'UNAVAILABLE'); assert.equal(typeof dis.data.vroidStudio.installed, 'boolean');
    const cn = await m.connect(id); assert.equal(cn.state, 'HANDSHAKING'); assert.ok(cn.data.pid > 0 && cn.data.pid !== process.pid, '真跨进程');
    const p = await m.probe(id); assert.equal(p.healthy, true); assert.equal(p.transport, 'CONNECTED'); assert.equal(p.target, 'CONNECTED');
    assert.equal(p.capabilities.nativeVroidGuiEdit, 'UNAVAILABLE', '原生 GUI 捏人绝不假绿'); assert.equal(p.data.nativeVroidGuiEdit, 'UNAVAILABLE'); assert.equal(p.data.vrmModelPipeline, 'VERIFIED');
    for (const k of ['open', 'snapshot', 'setParameter', 'setLayer', 'exportVRM', 'restore', 'inspect']) assert.equal(p.capabilities[k], 'AVAILABLE', k);
    assert.equal((await m.attach(id)).state, 'ATTACHED'); assert.ok(fs.existsSync(file), 'open/attach 真的初始化了 .vrm 文件');
    const original = fs.readFileSync(file); const sha0 = sha(original); assert.equal(original.subarray(0, 4).toString('latin1'), 'glTF'); assert.equal(original.readUInt32LE(0), 0x46546c67); assert.equal(original.readUInt32LE(8), original.length);
    assert.equal(original.readUInt32LE(12) % 4, 0, 'JSON chunk 4 字节对齐'); const gltf = JSON.parse(original.subarray(20, 20 + original.readUInt32LE(12)).toString('utf8')); assert.equal(gltf.asset.version, '2.0'); assert.ok(gltf.extensions.VRM && gltf.extensions.VRMC_vrm);
    const settle = async (r) => { assert.equal(r.ok, true, JSON.stringify(r)); const v = await m.reconcile(id, r.receiptId, () => ({ matches: true, sha256: sha(fs.readFileSync(file)) })); assert.equal(v.verified, true); return r; };
    await settle(await m.execute(id, { type: 'open' }));
    const snap = await m.snapshot(id, {}); assert.equal(snap.ok, true); const rec = JSON.parse(fs.readFileSync(path.join(d, 'bridge', 'bridge_snapshots', `${snap.snapshotId}.json`), 'utf8')); assert.match(rec.payload.vrmSha256, /^[0-9a-f]{64}$/); assert.equal(rec.payload.vrmSha256, sha0, '快照 SHA-256 等于独立计算值');
    const bad = await m.execute(id, { type: 'setParameter', name: 'heightScale', value: 2.5 }); assert.equal(bad.ok, false); assert.match(bad.detail, /OUT_OF_RANGE/); assert.equal(m.listBridges().bridges.find((b) => b.id === id).state, 'ATTACHED');
    const ps = await settle(await m.execute(id, { type: 'setParameter', name: 'heightScale', value: 1.18 })); assert.equal(ps.result.value, 1.18);
    assert.equal(sha(fs.readFileSync(file)), sha0, '改参数只动工作清单，导出前 .vrm 字节不变');
    const ly = await settle(await m.execute(id, { type: 'setLayer', layer: 'accent_trim', on: true })); assert.equal(ly.result.on, true);
    const ex = await settle(await m.execute(id, { type: 'exportVRM' })); const exported = fs.readFileSync(file);
    assert.equal(exported.subarray(0, 4).toString('latin1'), 'glTF'); assert.equal(exported.readUInt32LE(8), exported.length); assert.notEqual(sha(exported), sha0, '导出后 SHA-256 真的变了'); assert.equal(sha(exported), ex.result.sha256);
    const g2 = JSON.parse(exported.subarray(20, 20 + exported.readUInt32LE(12)).toString('utf8')); assert.equal(g2.extras.newtype.parameters.heightScale, 1.18); assert.equal(g2.extras.newtype.layers.accent_trim.on, true); assert.equal(g2.nodes[0].scale[1], 1.18);
    const rb = await m.rollback(id, snap.snapshotId); assert.equal(rb.ok, true); const back = fs.readFileSync(file);
    assert.ok(back.equals(original), '字节 100% 还原'); assert.equal(sha(back), sha0); assert.equal(rb.result.matchesSnapshot, true);
    assert.equal(JSON.parse(fs.readFileSync(`${file}.manifest.json`, 'utf8')).parameters.heightScale, 1, '参数清单同步还原');
    const dt = await m.detach(id); assert.deepEqual([dt.ok, dt.state, dt.externalSoftwareUntouched], [true, 'DISCONNECTED', true]);
  } finally { await m.detach(id); fs.rmSync(d, { recursive: true, force: true }); }
});

test('适配器协议纪律：stdout 仅 JSON-RPC 行；越界/未知参数/未知图层/坏色/伪造原生 GUI 编辑一律拒绝；篡改快照拒绝还原', async () => {
  const d = mk('vroid-proto-'); const { spawn } = await import('node:child_process'); const file = path.join(d, 'm.vrm');
  const c = spawn(process.execPath, [ADAPTER, '--file', file, '--workdir', d], { stdio: ['pipe', 'pipe', 'pipe'] }); const lines = []; let buf = ''; c.stdout.on('data', (x) => { buf += x; });
  const call = async (method, params, n) => { c.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`); for (let i = 0; i < 200; i += 1) { const parts = buf.split(/\r?\n/); if (parts.length > 1 && parts.slice(0, -1).some((l) => JSON.parse(l).id === n)) { lines.push(...parts.slice(0, -1)); buf = parts[parts.length - 1]; return JSON.parse(lines.find((l) => JSON.parse(l).id === n)); } await new Promise((r) => setTimeout(r, 25)); } throw new Error('NO_REPLY'); };
  try {
    assert.equal((await call('attach', {}, 1)).result.attached, true);
    for (const [i, [params, re]] of [[{ type: 'setParameter', name: 'heightScale', value: 0.5 }, /OUT_OF_RANGE/], [{ type: 'setParameter', name: 'heightScale', value: 1.5 }, /OUT_OF_RANGE/], [{ type: 'setParameter', name: 'eyeSize', value: 1 }, /UNKNOWN_PARAMETER/], [{ type: 'setLayer', layer: 'hat', on: true }, /UNKNOWN_LAYER/], [{ type: 'setLayer', layer: 'base_coat', color: 'red' }, /BAD_COLOR/], [{ type: 'nativeVroidGuiEdit' }, /UNAVAILABLE/]].entries()) {
      const r = await call('execute', params, 10 + i); assert.equal(r.result.ok, false); assert.match(r.result.error, re);
    }
    assert.equal((await call('nope', {}, 30)).error.code, -32601);
    const snap = (await call('snapshot', {}, 31)).result.captured; fs.appendFileSync(path.join(snap.versionDir, 'model.vrm'), 'x');
    const t = await call('rollback', { payload: snap }, 32); assert.match(t.error.message, /SNAPSHOT_TAMPERED/);
    assert.ok(lines.every((l) => JSON.parse(l).jsonrpc === '2.0'), 'stdout 每一行都是 JSON-RPC');
  } finally { c.kill(); fs.rmSync(d, { recursive: true, force: true }); }
});

test('真实 HTTP：GET /vroid-preview（200、零外链、零 innerHTML、零滑栏）+ POST /api/vroid/action 全链路与 SHA-256 还原', async () => {
  const d = mk('vroid-http-'); const up = http.createServer((q, s) => { q.resume(); q.on('end', () => { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{}'); }); }); await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 }); const { port } = await app.start(); const base = `http://127.0.0.1:${port}`;
  const act = async (body) => { const r = await fetch(`${base}/api/vroid/action`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, j: await r.json() }; };
  try {
    const page = await fetch(`${base}/vroid-preview`); assert.equal(page.status, 200); assert.match(page.headers.get('content-type'), /text\/html/); const html = await page.text();
    assert.match(html, /<canvas/); assert.match(html, /id="nt-shell"/); assert.match(html, /\/assets\/newtype_theme\.css/); assert.match(html, /\/assets\/newtype_shell\.js/); assert.match(html, /UNAVAILABLE/);
    assert.doesNotMatch(html, /innerHTML/); assert.doesNotMatch(html, /type=["']range["']/i); assert.doesNotMatch(html, /(?:src|href)=["']https?:/i); assert.doesNotMatch(html, /https?:\/\//); assert.equal(html.includes(".split('\\n')"), false);
    const o = await act({ action: 'open' }); assert.equal(o.status, 200); assert.equal(o.j.nativeVroidGuiEdit, 'UNAVAILABLE'); assert.equal(o.j.evidence.capabilities.nativeVroidGuiEdit, 'UNAVAILABLE'); const sha0 = o.j.independentSha256; assert.match(sha0, /^[0-9a-f]{64}$/);
    const s = await act({ action: 'snapshot' }); assert.equal(s.status, 200); assert.equal(s.j.snapshotSha256, sha0);
    assert.equal((await act({ action: 'setParameter', name: 'heightScale', value: 1.18 })).status, 200); assert.equal((await act({ action: 'setParameter', name: 'heightScale', value: 3 })).status, 400);
    assert.equal((await act({ action: 'setLayer', layer: 'accent_trim', on: true })).status, 200);
    const e = await act({ action: 'exportVRM' }); assert.equal(e.status, 200); assert.equal(e.j.changed, true); assert.notEqual(e.j.sha256After, sha0); assert.equal(sha(fs.readFileSync(e.j.file)), e.j.sha256After);
    const r = await act({ action: 'restore', snapshotId: s.j.snapshotId }); assert.equal(r.status, 200); assert.equal(r.j.restoredExactly, true); assert.equal(sha(fs.readFileSync(r.j.file)), sha0);
    assert.equal((await act({ action: 'inspect' })).j.working.parameters.heightScale, 1); assert.equal((await act({ action: 'bogus' })).status, 400);
  } finally { await act({ action: 'detach' }); await app.stop(); up.close(); up.closeAllConnections?.(); fs.rmSync(d, { recursive: true, force: true }); }
  for (const f of ['tools/vroid_bridge_adapter.mjs', 'cage-app/vroid_action_engine.mjs', 'tests/regression/vroid_bridge_mvp.test.mjs', 'cage-app/vroid_preview_ui.html']) assert.equal(fs.readFileSync(path.join(ROOT, f), 'utf8').includes(".split('\\n')"), false, f);
  const pack = fs.readFileSync(path.join(ROOT, 'tools/pack_release.mjs'), 'utf8'); for (const f of ['tools/vroid_bridge_adapter.mjs', 'cage-app/vroid_preview_ui.html']) assert.ok(pack.includes(f), f);
});

// ───────── GPT-6.3 Top5 硬验收（5 条）─────────
const CUSTOM_BIN = Buffer.from(Array.from({ length: 64 }, (_, i) => (i * 37 + 11) & 0xff)); const EXTRA_CHUNK = Buffer.from('NEWTYPE-KEEP-ME-1234'); // 20 字节，4 对齐
/** 构造「标准外部 VRM」：无任何 extras.newtype，带自定义 BIN chunk 与一个未知类型 chunk，用来证明导入/导出不丢二进制。 */
function buildStandardVrm() {
  const g = { asset: { version: '2.0', generator: 'external-vroid-studio-like' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: 'Root', scale: [1, 1, 1], children: [1] }, { name: 'Body', mesh: 0 }],
    meshes: [{ name: 'BodyMesh', primitives: [{ attributes: { POSITION: 0 } }] }], materials: [{ name: 'Skin', pbrMetallicRoughness: { baseColorFactor: [0.9, 0.8, 0.7, 1] } }], buffers: [{ byteLength: CUSTOM_BIN.length }], extensions: { VRMC_vrm: { specVersion: '1.0', meta: { name: 'external' } } }, extensionsUsed: ['VRMC_vrm'] };
  let json = Buffer.from(JSON.stringify(g), 'utf8'); json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const chunk = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32LE(data.length, 0); h.writeUInt32LE(type, 4); return Buffer.concat([h, data]); };
  const body = Buffer.concat([chunk(0x4e4f534a, json), chunk(0x004e4942, CUSTOM_BIN), chunk(0x12345678, EXTRA_CHUNK)]); const head = Buffer.alloc(12); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + body.length, 8); return Buffer.concat([head, body]);
}
function readChunks(buf) { const out = []; let o = 12; while (o < buf.length) { const l = buf.readUInt32LE(o); out.push({ type: buf.readUInt32LE(o + 4), data: buf.subarray(o + 8, o + 8 + l) }); o += 8 + l; } return out; }
async function withApp(dir, fn) {
  const up = http.createServer((q, s) => { q.resume(); q.on('end', () => { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{}'); }); }); await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: dir, port: 0 }); const { port } = await app.start(); const base = `http://127.0.0.1:${port}`;
  const act = async (body) => { const r = await fetch(`${base}/api/vroid/action`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, j: await r.json() }; };
  try { return await fn({ base, act }); } finally { await act({ action: 'detach' }); await app.stop(); up.close(); up.closeAllConnections?.(); }
}
const undoDepth = (d) => JSON.parse(fs.readFileSync(path.join(d, 'vroid', 'undo_history.json'), 'utf8')).stack.length;

test('硬验收1 · restore 同时支持顶层 snapshotId 与 params.snapshotId；两处冲突必返 400 CONFLICTING_SNAPSHOT_ID（不静默挑一个）', async () => {
  const d = mk('vroid-conf-'); try { await withApp(d, async ({ act }) => {
    await act({ action: 'open' }); const s = await act({ action: 'snapshot' }); const id = s.j.snapshotId; const sha0 = s.j.snapshotSha256; assert.match(sha0, /^[0-9a-f]{64}$/);
    const other = (await act({ action: 'snapshot' })).j.snapshotId; assert.notEqual(other, id);
    const c = await act({ action: 'restore', snapshotId: id, params: { snapshotId: other } }); assert.equal(c.status, 400); assert.equal(c.j.error, 'CONFLICTING_SNAPSHOT_ID'); assert.equal(c.j.ok, false);
    const top = await act({ action: 'restore', snapshotId: id }); assert.equal(top.status, 200); assert.equal(top.j.restoredExactly, true);
    const inner = await act({ action: 'restore', params: { snapshotId: id } }); assert.equal(inner.status, 200); assert.equal(inner.j.restoredExactly, true); assert.equal(inner.j.sha256After, sha0);
    const same = await act({ action: 'restore', snapshotId: id, params: { snapshotId: id } }); assert.equal(same.status, 200, '两处相同不算冲突');
    assert.equal((await act({ action: 'restore' })).status, 400, '缺 snapshotId 必须拒绝');
  }); } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('硬验收2 · 写操作前自动快照并持久化 undo_history.json；改参+导出后 undo 精准还原 SHA-256，重启应用后仍可撤销', async () => {
  const d = mk('vroid-undo-'); try {
    let sha0; let shaExported;
    await withApp(d, async ({ act }) => {
      const o = await act({ action: 'open' }); sha0 = o.j.independentSha256; assert.equal((await act({ action: 'undo' })).j.error, 'NOTHING_TO_UNDO');
      const p = await act({ action: 'setParameter', name: 'heightScale', value: 1.18 }); assert.equal(p.status, 200); assert.match(p.j.autoSnapshotId, /\S+/); assert.equal(undoDepth(d), 1, '改参前已自动快照并落盘');
      const e = await act({ action: 'exportVRM' }); assert.equal(e.j.changed, true); shaExported = e.j.sha256After; assert.notEqual(shaExported, sha0); assert.equal(undoDepth(d), 2);
      assert.equal((await act({ action: 'setParameter', name: 'heightScale', value: 9 })).status, 400); assert.equal(undoDepth(d), 2, '失败的写操作不占撤销位');
    });
    await withApp(d, async ({ act }) => { // 全新应用实例 = 重启后
      const u1 = await act({ action: 'undo' }); assert.equal(u1.status, 200); assert.equal(u1.j.restoredExactly, true); assert.equal(u1.j.sha256Before, shaExported); assert.equal(u1.j.sha256After, sha0, '撤销导出：独立读盘 SHA-256 回到导出前');
      assert.equal(sha(fs.readFileSync(u1.j.file)), sha0); const u2 = await act({ action: 'undo' }); assert.equal(u2.j.ok, true); assert.equal(u2.j.working.parameters.heightScale, 1, '再撤销一步：身高还原'); assert.equal(undoDepth(d), 0);
    });
    fs.writeFileSync(path.join(d, 'vroid', 'undo_history.json'), '{坏'); await withApp(d, async ({ act }) => { const r = await act({ action: 'setParameter', name: 'heightScale', value: 1.1 }); assert.equal(r.j.error, 'UNDO_HISTORY_CORRUPT'); assert.equal(fs.readFileSync(path.join(d, 'vroid', 'undo_history.json'), 'utf8'), '{坏', '损坏账本绝不静默覆写'); });
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('硬验收3 · 标准外部 VRM（无 extras.newtype、自带 BIN chunk）经 importVRM：原文件字节不变、工作副本保留 BIN/未知 chunk，可改可导出可还原', async () => {
  const d = mk('vroid-std-'); const src = path.join(mk('vroid-src-'), 'external.vrm'); const original = buildStandardVrm(); fs.writeFileSync(src, original); const srcSha = sha(original);
  try { await withApp(d, async ({ act }) => {
    assert.equal((await act({ action: 'importVRM', sourcePath: path.join(path.dirname(src), 'x.txt') })).status, 400, '非 .vrm 拒绝');
    const im = await act({ action: 'importVRM', sourcePath: src }); assert.equal(im.status, 200, JSON.stringify(im.j)); const work = im.j.file; assert.notEqual(path.resolve(work), path.resolve(src)); assert.equal(sha(fs.readFileSync(work)), srcSha, '工作副本首次 = 原文件字节');
    const st = im.j.result.model; assert.deepEqual([st.nodes, st.meshes, st.materials, st.imported, st.isFixturePlaceholder], [2, 1, 1, true, false], '真实导入不标夹具');
    const snap = (await act({ action: 'snapshot' })).j.snapshotId;
    assert.equal((await act({ action: 'setParameter', name: 'heightScale', value: 1.2 })).status, 200); assert.equal((await act({ action: 'setLayer', layer: 'base_coat', on: true, color: '#2f6fd6' })).status, 200);
    const ex = await act({ action: 'exportVRM' }); assert.equal(ex.status, 200); const out = fs.readFileSync(work); assert.notEqual(sha(out), srcSha); assert.equal(out.readUInt32LE(8), out.length);
    const ch = readChunks(out); assert.deepEqual(ch.map((c) => c.type), [0x4e4f534a, 0x004e4942, 0x12345678]); assert.ok(ch[1].data.equals(CUSTOM_BIN), '原 BIN chunk 字节毫发无损'); assert.ok(ch[2].data.equals(EXTRA_CHUNK), '未知 chunk 原样保留');
    const g = JSON.parse(ch[0].data.toString('utf8')); assert.equal(g.extras?.newtype, undefined, '不写私有 extras.newtype'); assert.equal(g.meshes.length, 1); assert.equal(g.nodes[1].mesh, 0); assert.ok(g.nodes[0].scale.every((v) => Math.abs(v - 1.2) < 1e-9), '真实根节点 scale 被改'); assert.deepEqual(g.extensions.VRMC_vrm, { specVersion: '1.0', meta: { name: 'external' } });
    assert.ok(Math.abs(g.materials[0].pbrMetallicRoughness.baseColorFactor[2] - 0xd6 / 255) < 1e-9, '材质底色被改');
    const rb = await act({ action: 'restore', snapshotId: snap }); assert.equal(rb.j.restoredExactly, true); assert.equal(sha(fs.readFileSync(work)), srcSha); assert.equal(sha(fs.readFileSync(src)), srcSha, '外部原文件全程只读');
  }); } finally { fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(path.dirname(src), { recursive: true, force: true }); }
});

test('硬验收4 · applyNaturalCommand 单事务：同时改高身高并换蓝色外套；听不懂诚实拒绝；中途失败整体回滚', async () => {
  const d = mk('vroid-nl-'); try { await withApp(d, async ({ act }) => {
    await act({ action: 'open' }); const r = await act({ action: 'applyNaturalCommand', text: '让角色高一点，换成蓝色外套' }); assert.equal(r.status, 200, JSON.stringify(r.j));
    assert.equal(r.j.working.parameters.heightScale, 1.1); assert.deepEqual([r.j.working.layers.base_coat.on, r.j.working.layers.base_coat.color], [true, '#2f6fd6']); assert.equal(r.j.steps.length, 2); assert.equal(undoDepth(d), 1, '整条人话 = 一次事务 = 一个撤销位');
    const u = await act({ action: 'undo' }); assert.equal(u.j.working.parameters.heightScale, 1); assert.equal(u.j.working.layers.base_coat.color, '#3a6ea5', '一次撤销回到事务前');
    const bad = await act({ action: 'applyNaturalCommand', text: '给我唱首歌' }); assert.equal(bad.status, 400); assert.equal(bad.j.error, 'UNRECOGNIZED_COMMAND'); assert.ok(bad.j.supported.length > 0); assert.equal(undoDepth(d), 0, '听不懂不留快照');
    assert.equal((await act({ action: 'applyNaturalCommand', text: '高一点又矮一点' })).j.error, 'CONFLICTING_INSTRUCTION');
    const sha0 = (await act({ action: 'inspect' })).j.independentSha256; fs.mkdirSync(`${path.join(d, 'vroid', 'model.vrm')}.tmp`); // 占住导出临时文件路径，让第 2 步必败
    const f = await act({ action: 'applyNaturalCommand', text: '高一点，导出角色' }); assert.equal(f.status, 400); assert.equal(f.j.error, 'TRANSACTION_ROLLED_BACK'); assert.equal(f.j.failedStep, 'exportVRM'); assert.equal(f.j.rolledBack, true);
    const after = await act({ action: 'inspect' }); assert.equal(after.j.working.parameters.heightScale, 1, '第 1 步的改动被一并回滚'); assert.equal(after.j.independentSha256, sha0); assert.equal(undoDepth(d), 0);
  }); } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('硬验收5 · GET /api/reports/commander/latest.txt：200 text/plain utf-8 含 8 节标题；运行后落盘并可按 runId 取；预览页零硬编码 VERIFIED/零外链/零 innerHTML/零滑栏', async () => {
  const d = mk('vroid-rpt-'); const TITLES = ['【一、一句话结论】', '【二、刚刚实际完成了什么（带证据）】', '【三、还没通过 / 暂不支持的（绝不瞒报）】', '【四、真实测试与核验结果】', '【五、小白体验自查】', '【六、当前卡点与风险】', '【七、下一步自动要干什么】', '【八、什么时候需要你回来拍板】'];
  try { await withApp(d, async ({ base, act }) => {
    const r = await fetch(`${base}/api/reports/commander/latest.txt`); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'text/plain; charset=utf-8'); const live = await r.text();
    let at = -1; for (const t of TITLES) { const i = live.indexOf(t); assert.ok(i > at, `缺或乱序：${t}`); at = i; } assert.match(live, /nativeVroidGuiEdit=UNAVAILABLE/); assert.match(live, /未提供|现场实时生成/);
    await act({ action: 'open' }); await act({ action: 'applyNaturalCommand', text: '高一点' });
    const run = await (await fetch(`${base}/api/commander/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ goal: '看看角色工坊现状' }) })).json(); assert.ok(run.runId, JSON.stringify(run)); assert.equal(run.reportPersisted, true);
    assert.ok(fs.existsSync(path.join(d, 'reports', `commander_${run.runId}.txt`))); assert.ok(fs.existsSync(path.join(d, 'reports', 'commander_latest.txt')));
    const latest = await (await fetch(`${base}/api/reports/commander/latest.txt`)).text(); assert.ok(latest.includes(run.runId), '最新汇报就是刚结算的这次运行'); for (const t of TITLES) assert.ok(latest.includes(t));
    const one = await fetch(`${base}/api/reports/commander?runId=${encodeURIComponent(run.runId)}`); assert.equal(one.status, 200); assert.ok((await one.text()).includes(run.runId));
    assert.equal((await fetch(`${base}/api/reports/commander?runId=run-nope`)).status, 404); assert.equal((await fetch(`${base}/api/reports/commander`)).status, 400);
    const home = await (await fetch(`${base}/assets/newtype_shell.js`)).text(); for (const k of ['nt-hub-vroid', '/vroid-preview', '开始制作角色', '查看最新统御官汇报', '下载汇报 TXT', '/api/reports/commander/latest.txt']) assert.ok(home.includes(k), k);
  }); } finally { fs.rmSync(d, { recursive: true, force: true }); }
  const html = fs.readFileSync(path.join(ROOT, 'cage-app', 'vroid_preview_ui.html'), 'utf8');
  assert.doesNotMatch(html, /vrmModelPipeline\s*[=:]\s*['"]?\s*VERIFIED/); assert.doesNotMatch(html, /VERIFIED/); assert.doesNotMatch(html, /innerHTML/); assert.doesNotMatch(html, /type=["']range["']/i); assert.doesNotMatch(html, /https?:\/\//); assert.doesNotMatch(html, /overflow\s*:\s*(auto|scroll)/);
  for (const k of ['↶ 撤销上一步', '开始修改', '<details>', '查看技术详情', '高一点', '矮一点', '蓝色外套', '红色点缀', '导出角色', '第 ']) assert.ok(html.includes(k), k); assert.ok(html.indexOf('<details>') < html.indexOf('64 位 SHA-256'), 'SHA-256 折叠在技术详情里');
  for (const f of ['cage-app/commander_report_txt.mjs', 'cage-app/vroid_action_engine.mjs', 'cage-app/assets/newtype_shell.js', 'tests/regression/vroid_bridge_mvp.test.mjs']) assert.equal(fs.readFileSync(path.join(ROOT, f), 'utf8').includes(".split('\\n')"), false, f);
});
