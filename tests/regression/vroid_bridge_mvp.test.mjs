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
