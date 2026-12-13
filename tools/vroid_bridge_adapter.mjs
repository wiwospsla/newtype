#!/usr/bin/env node
// tools/vroid_bridge_adapter.mjs — VRoid/VRM 真子进程适配器（纯 Node，零依赖，stdio JSON-RPC 2.0）。
// 协议：stdout 只发 JSON-RPC 行，stderr 只写日志。用法：node vroid_bridge_adapter.mjs --file <model.vrm> [--workdir <dir>]
// 诚实边界：VRoid Studio 没有官方外部捏人 API → nativeVroidGuiEdit=UNAVAILABLE；这里对真实 .vrm（glTF 2.0 GLB 二进制）做读写/参数/图层/SHA-256 快照/字节级回滚。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { writeJsonAtomic } from '../core/safe_io.mjs'; // 复用仓内原子写盘（tmp+rename），同时接入仓内主网

const argv = process.argv.slice(2); const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const FILE = path.resolve(opt('file', path.join(process.cwd(), 'vroid_work', 'model.vrm'))); const WORK = path.resolve(opt('workdir', path.dirname(FILE)));
const MANIFEST = `${FILE}.manifest.json`; const VERSIONS = path.join(WORK, 'versions');
const HEIGHT = [0.7, 1.4]; const LAYERS = ['base_coat', 'accent_trim']; const MAGIC = 0x46546c67; // 'glTF'
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const log = (...a) => process.stderr.write(`[vroid_adapter] ${a.join(' ')}\n`);
const hex6 = (v) => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
const defaults = () => ({ parameters: { heightScale: 1 }, layers: { base_coat: { on: true, color: '#3a6ea5' }, accent_trim: { on: false, color: '#d4a017' } } });

/** 把参数与图层打成合法 GLB：12 字节头(magic/version=2/总长) + JSON chunk(4 字节对齐、空格补齐) + BIN chunk(最小 4 字节)。 */
function packVrm(m) {
  const gltf = { asset: { version: '2.0', generator: 'newtype-vroid-bridge-adapter' }, extensionsUsed: ['VRM', 'VRMC_vrm'], scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Root', scale: [1, m.parameters.heightScale, 1] }], buffers: [{ byteLength: 4 }],
    extensions: { VRM: { specVersion: '0.0', meta: { title: 'newtype-mvp', version: '1' }, humanoid: { humanBones: [{ bone: 'hips', node: 0 }] } }, VRMC_vrm: { specVersion: '1.0', meta: { name: 'newtype-mvp' } } },
    extras: { newtype: { parameters: m.parameters, layers: m.layers, baseClothing: 'basic_outfit', isFixturePlaceholder: true } } };
  let json = Buffer.from(JSON.stringify(gltf), 'utf8'); const pad = (4 - (json.length % 4)) % 4; json = Buffer.concat([json, Buffer.alloc(pad, 0x20)]);
  const bin = Buffer.alloc(4); const total = 12 + 8 + json.length + 8 + bin.length; const out = Buffer.alloc(total);
  out.writeUInt32LE(MAGIC, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(total, 8);
  out.writeUInt32LE(json.length, 12); out.writeUInt32LE(0x4e4f534a, 16); json.copy(out, 20);
  const o = 20 + json.length; out.writeUInt32LE(bin.length, o); out.writeUInt32LE(0x004e4942, o + 4); bin.copy(out, o + 8); return out;
}
/** 严格解析任意标准 glTF 2.0 / VRM 0.x / VRM 1.0 的 GLB：逐 chunk 读出并原样保留所有非 JSON chunk（BIN 等）；任何头长度/对齐/JSON 异常都抛出。 */
function parseVrm(buf) {
  if (buf.length < 20) throw new Error('VRM_TOO_SHORT'); if (buf.readUInt32LE(0) !== MAGIC) throw new Error('BAD_MAGIC'); if (buf.readUInt32LE(4) !== 2) throw new Error('BAD_GLTF_VERSION');
  if (buf.readUInt32LE(8) !== buf.length) throw new Error('BAD_TOTAL_LENGTH'); const jl = buf.readUInt32LE(12); if (buf.readUInt32LE(16) !== 0x4e4f534a || jl % 4 !== 0 || 20 + jl > buf.length) throw new Error('BAD_JSON_CHUNK');
  const g = JSON.parse(buf.subarray(20, 20 + jl).toString('utf8')); if (g?.asset?.version !== '2.0') throw new Error('NOT_GLTF2');
  const rest = buf.subarray(20 + jl); let o = 0; while (o < rest.length) { if (o + 8 > rest.length) throw new Error('BAD_CHUNK_HEADER'); const l = rest.readUInt32LE(o); if (l % 4 !== 0 || o + 8 + l > rest.length) throw new Error('BAD_CHUNK_LENGTH'); o += 8 + l; }
  const nt = g?.extras?.newtype ?? g?.extras?.newtypeEdits; const d = defaults();
  return { gltf: g, restChunks: Buffer.from(rest), parameters: nt?.parameters ?? d.parameters, layers: nt?.layers ?? d.layers, vrmKind: g.extensions?.VRMC_vrm ? 'VRM1' : g.extensions?.VRM ? 'VRM0' : 'GLTF2', isFixturePlaceholder: nt?.isFixturePlaceholder === true };
}
/** 用新的 JSON 重新装 GLB，其余 chunk 字节原样拼回（BIN/贴图二进制毫发无损）。 */
function repackGlb(gltf, restChunks) {
  let json = Buffer.from(JSON.stringify(gltf), 'utf8'); json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]); const total = 12 + 8 + json.length + restChunks.length; const out = Buffer.alloc(total);
  out.writeUInt32LE(MAGIC, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(total, 8); out.writeUInt32LE(json.length, 12); out.writeUInt32LE(0x4e4f534a, 16); json.copy(out, 20); restChunks.copy(out, 20 + json.length); return out;
}
const rootsOf = (g) => [...new Set(g.scenes?.[g.scene ?? 0]?.nodes ?? [])].filter((i) => g.nodes?.[i]);
const modelStats = (p, buf) => ({ nodes: p.gltf.nodes?.length ?? 0, meshes: p.gltf.meshes?.length ?? 0, materials: p.gltf.materials?.length ?? 0, images: p.gltf.images?.length ?? 0, binBytes: p.restChunks.length, vrmKind: p.vrmKind, isFixturePlaceholder: p.isFixturePlaceholder, imported: !!readManifestSafe()?.imported, bytes: buf.length });
/** 只增量改工作副本：根节点等比缩放(原始缩放×heightScale) + 材质 0 底色 + 扩展元数据；其余 JSON 与全部二进制 chunk 保持原样。 */
function applyEdits(buf, m) {
  const p = parseVrm(buf); const g = p.gltf; const im = m.imported ?? {};
  for (const i of rootsOf(g)) { const o = im.rootScales?.[i] ?? [1, 1, 1]; g.nodes[i].scale = o.map((v) => v * m.parameters.heightScale); }
  const mat = g.materials?.[0]; if (mat) { mat.pbrMetallicRoughness = mat.pbrMetallicRoughness ?? {}; const c = m.layers.base_coat; if (c.on) { const h = c.color.slice(1); mat.pbrMetallicRoughness.baseColorFactor = [0, 2, 4].map((k) => parseInt(h.slice(k, k + 2), 16) / 255).concat(im.material0Alpha ?? 1); } else if (im.material0Base) mat.pbrMetallicRoughness.baseColorFactor = im.material0Base; else delete mat.pbrMetallicRoughness.baseColorFactor; }
  g.extras = { ...(g.extras ?? {}), newtypeEdits: { parameters: m.parameters, layers: m.layers } }; return repackGlb(g, p.restChunks);
}
/** 导入外部真实 .vrm：源文件只读（前后 SHA-256 对账），复制成工作副本并记录原始缩放/底色以便无损还原。 */
function importVrm(sourcePath) {
  const src = path.resolve(String(sourcePath ?? '')); if (!/\.vrm$/i.test(src)) throw new Error('IMPORT_NEEDS_VRM_FILE'); if (src === FILE) throw new Error('IMPORT_SOURCE_IS_WORKCOPY');
  const bytes = fs.readFileSync(src); const before = sha(bytes); const p = parseVrm(bytes); const g = p.gltf; const rootScales = {}; for (const i of rootsOf(g)) rootScales[i] = g.nodes[i].scale ?? [1, 1, 1];
  const mat = g.materials?.[0]?.pbrMetallicRoughness; fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, bytes); if (sha(fs.readFileSync(FILE)) !== before) throw new Error('IMPORT_COPY_MISMATCH');
  const m = { ...defaults(), imported: { sourceName: path.basename(src), sourceSha256: before, rootScales, material0Base: mat?.baseColorFactor?.slice(0, 4) ?? null, material0Alpha: mat?.baseColorFactor?.[3] ?? 1 } }; writeManifest(m);
  if (sha(fs.readFileSync(src)) !== before) throw new Error('SOURCE_MODIFIED'); return { m, before, stats: modelStats(parseVrm(fs.readFileSync(FILE)), bytes) };
}
const readManifest = () => JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
const readManifestSafe = () => { try { return readManifest(); } catch { return null; } };
const writeManifest = (m) => writeJsonAtomic(MANIFEST, m);
function ensure() { // 打开或初始化：已有合法 .vrm 则读回其参数，否则写入全新最小 .vrm
  fs.mkdirSync(path.dirname(FILE), { recursive: true }); let created = false;
  if (!fs.existsSync(FILE)) { const m = defaults(); fs.writeFileSync(FILE, packVrm(m)); writeManifest(m); created = true; }
  const p = parseVrm(fs.readFileSync(FILE)); if (!fs.existsSync(MANIFEST)) { const base = { parameters: p.parameters, layers: p.layers }; if (!p.isFixturePlaceholder && !p.gltf.extras?.newtype) { const rs = {}; for (const i of rootsOf(p.gltf)) rs[i] = p.gltf.nodes[i].scale ?? [1, 1, 1]; const mp = p.gltf.materials?.[0]?.pbrMetallicRoughness; base.imported = { sourceName: path.basename(FILE), sourceSha256: sha(fs.readFileSync(FILE)), rootScales: rs, material0Base: mp?.baseColorFactor?.slice(0, 4) ?? null, material0Alpha: mp?.baseColorFactor?.[3] ?? 1 }; } writeManifest(base); } return created;
}
function state() {
  const buf = fs.readFileSync(FILE); const p = parseVrm(buf); const w = readManifest();
  return { file: FILE, magicOk: true, magic: buf.subarray(0, 4).toString('latin1'), bytes: buf.length, sha256: sha(buf), manifestSha256: sha(fs.readFileSync(MANIFEST)),
    exported: { parameters: p.parameters, layers: p.layers }, working: w, model: modelStats(p, buf), dirty: JSON.stringify({ parameters: w.parameters, layers: w.layers }) !== JSON.stringify({ parameters: p.parameters, layers: p.layers }) };
}
const CAPS = ['open', 'importVRM', 'snapshot', 'setParameter', 'setLayer', 'exportVRM', 'restore', 'inspect', 'nativeVroidGuiEdit'];
const capabilityStatus = () => ({ open: 'VERIFIED', importVRM: 'VERIFIED', snapshot: 'VERIFIED', setParameter: 'VERIFIED', setLayer: 'VERIFIED', exportVRM: 'VERIFIED', restore: 'VERIFIED', inspect: 'VERIFIED', nativeVroidGuiEdit: 'UNAVAILABLE' });
const vroidInstalled = () => { const base = [process.env.LOCALAPPDATA, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.HOME].filter(Boolean);
  const hits = base.flatMap((b) => ['VRoid Studio', 'VRoidStudio', 'VRoid'].map((n) => path.join(b, n))).filter((p) => { try { return fs.existsSync(p); } catch { return false; } }); return { installed: hits.length > 0, paths: hits }; };

const H = {
  discover: () => ({ found: true, vroidStudio: vroidInstalled(), nativeVroidGuiEdit: 'UNAVAILABLE', workdir: WORK, file: FILE, vrmWorkdirExists: fs.existsSync(path.dirname(FILE)), note: 'VRoid Studio 无官方外部捏人 API；此适配器只做 .vrm 文件流' }),
  connect: () => ({ handshake: 'ok', protocol: 'stdio-jsonrpc-2.0', pid: process.pid }),
  probe: () => { const w = fs.existsSync(path.dirname(FILE)) || (fs.mkdirSync(path.dirname(FILE), { recursive: true }), true);
    return { healthy: w, transport: 'CONNECTED', target: 'CONNECTED', capabilities: CAPS.map((type) => ({ type, reversible: type !== 'nativeVroidGuiEdit' })), unavailable: ['nativeVroidGuiEdit'],
      capabilityStatus: capabilityStatus(), nativeVroidGuiEdit: 'UNAVAILABLE', vrmModelPipeline: 'VERIFIED', pid: process.pid }; },
  attach: () => { const created = ensure(); return { attached: true, created, state: state() }; },
  detach: () => ({ released: true, externalSoftwareTouched: false }),
  snapshot: () => { ensure(); const id = `v-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`; const dir = path.join(VERSIONS, id); fs.mkdirSync(dir, { recursive: true });
    const vb = fs.readFileSync(FILE); const mb = fs.readFileSync(MANIFEST); fs.writeFileSync(path.join(dir, 'model.vrm'), vb); writeJsonAtomic(path.join(dir, 'manifest.json'), JSON.parse(mb.toString('utf8')));
    const copy = fs.readFileSync(path.join(dir, 'model.vrm')); if (sha(copy) !== sha(vb)) throw new Error('SNAPSHOT_COPY_MISMATCH');
    return { captured: { versionId: id, versionDir: dir, file: FILE, vrmSha256: sha(vb), manifestSha256: sha(mb), bytes: vb.length } }; },
  rollback: (snap) => { const c = snap?.payload; if (!c?.versionDir || !c.vrmSha256) throw new Error('BAD_SNAPSHOT'); const vb = fs.readFileSync(path.join(c.versionDir, 'model.vrm')); const mb = fs.readFileSync(path.join(c.versionDir, 'manifest.json'));
    if (sha(vb) !== c.vrmSha256 || sha(mb) !== c.manifestSha256) throw new Error('SNAPSHOT_TAMPERED'); fs.writeFileSync(FILE, vb); fs.writeFileSync(MANIFEST, mb);
    const after = sha(fs.readFileSync(FILE)); if (after !== c.vrmSha256) throw new Error('RESTORE_SHA_MISMATCH'); return { restored: true, sha256: after, matchesSnapshot: true, state: state() }; },
  verify: () => { const s = state(); return { verified: s.magicOk, state: s }; },
  execute: (a = {}) => { const t = String(a.type ?? ''); ensure();
    if (t === 'open') return { ok: true, opened: true, created: false, state: state() };
    if (t === 'inspect') return { ok: true, state: state() };
    if (t === 'importVRM') { try { const r = importVrm(a.sourcePath); return { ok: true, imported: true, sourceSha256: r.before, sha256: sha(fs.readFileSync(FILE)), model: r.stats, state: state() }; } catch (e) { return { ok: false, error: `IMPORT_FAILED:${String(e?.message ?? e).slice(0, 80)}` }; } }
    if (t === 'nativeVroidGuiEdit') return { ok: false, error: 'NATIVE_VROID_GUI_EDIT_UNAVAILABLE: VRoid Studio 无官方外部捏人 API，拒绝伪造' };
    const m = readManifest();
    if (t === 'setParameter') { const v = Number(a.value); if (a.name !== 'heightScale') return { ok: false, error: `UNKNOWN_PARAMETER:${String(a.name).slice(0, 40)}` }; if (!Number.isFinite(v) || v < HEIGHT[0] || v > HEIGHT[1]) return { ok: false, error: `PARAMETER_OUT_OF_RANGE: heightScale 必须在 [${HEIGHT[0]}, ${HEIGHT[1]}]` };
      m.parameters.heightScale = v; writeManifest(m); return { ok: true, name: 'heightScale', value: v, state: state() }; }
    if (t === 'setLayer') { const L = m.layers[a.layer]; if (!LAYERS.includes(a.layer) || !L) return { ok: false, error: `UNKNOWN_LAYER:${String(a.layer).slice(0, 40)}` }; if (a.color !== undefined && !hex6(a.color)) return { ok: false, error: 'BAD_COLOR: 需要 #RRGGBB' };
      if (typeof a.on === 'boolean') L.on = a.on; if (a.color !== undefined) L.color = a.color; writeManifest(m); return { ok: true, layer: a.layer, ...L, state: state() }; }
    if (t === 'exportVRM') { const before = sha(fs.readFileSync(FILE)); const buf = m.imported ? applyEdits(fs.readFileSync(FILE), m) : packVrm(m); const tmp = `${FILE}.tmp`; fs.writeFileSync(tmp, buf); fs.renameSync(tmp, FILE); parseVrm(fs.readFileSync(FILE));
      return { ok: true, exported: true, path: FILE, sha256Before: before, sha256: sha(buf), bytes: buf.length, changed: before !== sha(buf), state: state() }; }
    return { ok: false, error: `UNKNOWN_ACTION:${t.slice(0, 40)}` }; },
};

const send = (o) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...o })}\n`);
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch (e) { log('bad json line', e.message); return; }
  try { const f = H[m.method]; if (!f) { send({ id: m.id, error: { code: -32601, message: `METHOD_NOT_FOUND:${String(m.method).slice(0, 40)}` } }); return; } send({ id: m.id, result: f(m.params ?? {}) }); } catch (e) { log(m.method, e.message); send({ id: m.id, error: { code: -32000, message: String(e?.message ?? e) } }); }
});
