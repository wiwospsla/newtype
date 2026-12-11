// core/scene_world_kernel.mjs — 场景/世界模型不失真简化可生长核（零外部依赖 · 零相对 import（只用 node: 内置）· <=195 行）
// 嵌套马尔可夫毯多尺度场景树：每个节点 = 一层场景，blanket 的 inputs/outputs 是它与外界的接口端口。
// 不失真：compress 只写 summary，rawRefs（原文/文件/证据指针）与子树拓扑一个字节都不删；expand 随时 100% 还原。
// 多角度：同一节点可并挂 engineer / user_easy / risk / world_self 等视点，互不覆盖。
// 自我观察：observeSelf 把世界当对象扫一遍，抓悬空毯口、无证据节点、膨胀未简化节点。端口名以 ext: 开头 = 声明的系统外边界，不算悬空。
import fs from 'node:fs';
import path from 'node:path';
const str = (v) => String(v ?? '').trim();
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.hasOwn(o, k);
const BAD = new Set(['__proto__', 'constructor', 'prototype']);
const okId = (s) => /^(?!\d+$)[\w.:/-]+$/.test(s) && !BAD.has(s); // 纯数字 id 会让对象键乱序，一律拒收
const BLOAT_BYTES = 256;
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
/** JSON 深拷贝：保证可落盘，不可序列化返回 undefined */
const clone = (v) => { try { const s = JSON.stringify(v); return s === undefined ? undefined : JSON.parse(s); } catch (e) { if (e instanceof TypeError) return undefined; throw e; } }; // 循环引用 / BigInt 抛 TypeError；undefined/function/Symbol 序列化得 undefined
const ports = (a) => (Array.isArray(a) ? a.map(str).filter(Boolean) : []);
const getNode = (w, id) => (isRec(w) && isRec(w.nodes) && has(w.nodes, id) ? w.nodes[id] : null);
const childrenOf = (w, id) => Object.values(w.nodes).filter((n) => n.parentId === id);
/** 自身 + 全部祖先 id（长度有界，坏数据成环也不会死循环） */
function up(w, id) {
  const out = []; const cap = Object.keys(w.nodes).length;
  for (let c = getNode(w, id); c && out.length <= cap; c = c.parentId === null ? null : getNode(w, c.parentId)) out.push(c.id);
  return out;
}
/** 先序取出 id 为根的整棵子树（含自身） */
function subtree(w, id) {
  const out = []; const seen = new Set();
  const walk = (i) => { if (seen.has(i)) return; seen.add(i); out.push(w.nodes[i]); for (const c of childrenOf(w, i)) walk(c.id); };
  walk(id);
  return out;
}
const rawBytes = (nodes) => nodes.reduce((s, n) => s + Buffer.byteLength(JSON.stringify(n.rawRefs)), 0);

export function createSceneWorld() { return { version: 1, nodes: {} }; }

/** 长出一个节点。向下分化 = 给 parentId；向上聚合 = adopt 若干同级兄弟，新节点插到它们与原父节点之间。 */
export function growSceneNode(world, { id, parentId = null, scale, label = '', rawRefs = [], blanket = {}, adopt = [], allowPlaceholder = false } = {}) {
  const nid = str(id);
  if (!okId(nid)) return fail('BAD_ID');
  if (has(world.nodes, nid)) return fail('DUPLICATE_ID');
  if (!Number.isFinite(scale)) return fail('BAD_SCALE');
  if (!Array.isArray(rawRefs) || !Array.isArray(adopt)) return fail('BAD_ARGS');
  const raw = clone(rawRefs);
  if (raw === undefined) return fail('BAD_RAW_REFS');
  const pid = parentId === null || parentId === undefined ? null : str(parentId);
  const parent = pid === null ? null : getNode(world, pid);
  if (pid !== null && !parent) return fail('PARENT_NOT_FOUND');
  if (parent && !(parent.scale > scale)) return fail('SCALE_ORDER');
  if (pid !== null && up(world, pid).some((a) => adopt.includes(a))) return fail('CYCLE');
  for (const a of adopt) {
    const c = getNode(world, a);
    if (!c) return fail('ADOPT_NOT_FOUND', { id: a });
    if (c.parentId !== pid) return fail('ADOPT_NOT_SIBLING', { id: a });
    if (!(c.scale < scale)) return fail('SCALE_ORDER', { id: a });
  }
  if (!raw.length && !adopt.length && !allowPlaceholder) return fail('MISSING_RAW_REFS'); // 没证据又没下层支撑：不许冒充实证节点
  const bl = isRec(blanket) ? blanket : {};
  const now = Date.now();
  const node = { id: nid, parentId: pid, scale, label: str(label), rawRefs: raw, summary: '', blanket: { inputs: ports(bl.inputs), outputs: ports(bl.outputs) }, viewpoints: {}, version: 1, updatedAt: now };
  world.nodes[nid] = node;
  for (const a of adopt) { const c = world.nodes[a]; c.parentId = nid; c.version += 1; c.updatedAt = now; }
  return { ok: true, node: clone(node), adopted: [...adopt] };
}

/** 把节点及其子树压成极简 summary（给高层/Easy 视角）。只改 summary/version/updatedAt，rawRefs 与拓扑原样保留。 */
export function compressSceneNode(world, nodeId, summary) {
  const n = getNode(world, nodeId);
  if (!n) return fail('NODE_NOT_FOUND');
  const s = str(summary);
  if (!s) return fail('EMPTY_SUMMARY');
  const sub = subtree(world, n.id); const raw = rawBytes(sub);
  if (Buffer.byteLength(s) >= raw) return fail('NOT_SMALLER', { rawBytes: raw }); // 摘要不比原文小就不叫简化
  n.summary = s; n.version += 1; n.updatedAt = Date.now();
  return { ok: true, nodeId: n.id, summaryBytes: Buffer.byteLength(s), rawBytes: raw, nodes: sub.length, rawRefs: sub.reduce((c, x) => c + x.rawRefs.length, 0) };
}

/** 无损展开：返回该节点完整子树（先序）与全部 rawRefs 的深拷贝 */
export function expandSceneNode(world, nodeId) {
  const n = getNode(world, nodeId);
  if (!n) return fail('NODE_NOT_FOUND');
  const sub = subtree(world, n.id).map(clone);
  return { ok: true, node: sub[0], subtree: sub, rawRefs: sub[0].rawRefs, allRawRefs: sub.flatMap((x) => x.rawRefs) };
}

/** OpenUSD 式无损覆盖层：world.layers[layerId] = { order, overrides:{nodeId:{summary,label,viewpoints}} }，order 小的先叠。不碰底层节点/rawRefs/拓扑。 */
export function applyOverlayLayer(world, layerId, overrides, { order } = {}) {
  const lid = str(layerId);
  if (!okId(lid) || !isRec(overrides)) return fail('BAD_ARGS');
  if (has(world.layers ?? {}, lid)) return fail('LAYER_EXISTS');
  const ov = {};
  for (const [nid, o] of Object.entries(overrides)) {
    if (!getNode(world, nid)) return fail('NODE_NOT_FOUND', { id: nid });
    const bad = isRec(o) ? Object.keys(o).find((k) => !['summary', 'label', 'viewpoints'].includes(k)) : '*'; if (bad) return fail('LAYER_FORBIDDEN_FIELD', { id: nid, field: bad });
    const c = clone(o);
    if (c === undefined || (c.viewpoints !== undefined && !isRec(c.viewpoints))) return fail('BAD_OVERRIDES');
    ov[nid] = c;
  }
  const layers = (world.layers ??= {}); layers[lid] = { order: Number.isFinite(order) ? order : Object.keys(layers).length, overrides: ov };
  return { ok: true, layerId: lid, nodes: Object.keys(ov), layers: Object.keys(layers) };
}
export function removeOverlayLayer(world, layerId) { // 无损摘除：摘光后 layers 字段一并删，世界与叠层前逐字节一致
  const lid = str(layerId); if (!has(world.layers ?? {}, lid)) return fail('LAYER_NOT_FOUND'); delete world.layers[lid]; if (!Object.keys(world.layers).length) delete world.layers;
  return { ok: true, layerId: lid, layers: Object.keys(world.layers ?? {}) };
}
export function resolveSceneNode(world, nodeId) { // 按层序合并读出当前生效态（只读副本，不改世界）
  const n = getNode(world, nodeId);
  if (!n) return fail('NODE_NOT_FOUND');
  const out = clone(n); const applied = [];
  for (const [lid, L] of Object.entries(world.layers ?? {}).sort((a, b) => a[1].order - b[1].order)) {
    const o = L.overrides[n.id];
    if (!o) continue;
    applied.push(lid);
    for (const k of ['summary', 'label']) if (has(o, k)) out[k] = str(o[k]);
    for (const [a, p] of Object.entries(o.viewpoints ?? {})) if (!BAD.has(a)) out.viewpoints[a] = clone(p);
  }
  return { ok: true, node: out, layers: applied };
}

/** 给节点挂一个角度的投影。不同角度互不覆盖；同角度重挂必须显式 { replace: true }。 */
export function attachViewpoint(world, nodeId, angle, projection, { replace = false } = {}) {
  const n = getNode(world, nodeId);
  if (!n) return fail('NODE_NOT_FOUND');
  const a = str(angle);
  if (!a || BAD.has(a)) return fail('BAD_ANGLE');
  const p = clone(projection);
  if (p === undefined) return fail('BAD_PROJECTION');
  if (has(n.viewpoints, a) && !replace) return fail('ANGLE_EXISTS');
  n.viewpoints[a] = p; n.version += 1; n.updatedAt = Date.now();
  return { ok: true, nodeId: n.id, angle: a, angles: Object.keys(n.viewpoints) };
}

/** 按角度查：返回所有挂了该角度的节点及其投影 */
export function queryByAngle(world, angle) {
  const a = str(angle);
  return Object.values(world?.nodes ?? {}).filter((n) => has(n.viewpoints, a)).map((n) => ({ nodeId: n.id, label: n.label, scale: n.scale, projection: clone(n.viewpoints[a]) }));
}

/** 世界自我观察（re-entry）：把整棵树当对象扫一遍，只读不改 */
export function observeSelf(world, { maxSummaryBytes = BLOAT_BYTES } = {}) {
  const limitBytes = Number.isFinite(Number(maxSummaryBytes)) && Number(maxSummaryBytes) > 0 ? Number(maxSummaryBytes) : BLOAT_BYTES;
  const nodes = Object.values(world?.nodes ?? {});
  const danglingPorts = [];
  for (const n of nodes) {
    for (const [dir, mine, other] of [['input', n.blanket.inputs, 'outputs'], ['output', n.blanket.outputs, 'inputs']]) {
      for (const p of mine) {
        if (!p.startsWith('ext:') && !nodes.some((m) => m.id !== n.id && m.blanket[other].includes(p))) danglingPorts.push({ nodeId: n.id, dir, port: p });
      }
    }
  }
  const unverifiedNodes = nodes.filter((n) => !n.rawRefs.length && !childrenOf(world, n.id).length).map((n) => n.id);
  const bloatedNodes = nodes.filter((n) => !n.summary && rawBytes(subtree(world, n.id)) > limitBytes).map((n) => n.id);
  const viewpointCoverage = {};
  for (const a of new Set(nodes.flatMap((n) => Object.keys(n.viewpoints)))) {
    const k = nodes.filter((n) => has(n.viewpoints, a)).length;
    viewpointCoverage[a] = { nodes: k, ratio: k / nodes.length };
  }
  const maxDepth = nodes.reduce((m, n) => Math.max(m, up(world, n.id).length - 1), 0);
  return { ok: !danglingPorts.length && !unverifiedNodes.length && !bloatedNodes.length, totalNodes: nodes.length, maxDepth, danglingPorts, unverifiedNodes, bloatedNodes, viewpointCoverage };
}

function validate(w) {
  if (!isRec(w) || !isRec(w.nodes) || (w.layers !== undefined && (!isRec(w.layers) || Object.values(w.layers).some((L) => !isRec(L) || !isRec(L.overrides) || !Number.isFinite(L.order))))) return 'BAD_SHAPE';
  const ids = Object.keys(w.nodes);
  for (const [k, n] of Object.entries(w.nodes)) {
    if (!isRec(n) || n.id !== k || !Number.isFinite(n.scale) || !Array.isArray(n.rawRefs) || !isRec(n.viewpoints)) return 'BAD_SHAPE';
    if (!isRec(n.blanket) || !Array.isArray(n.blanket.inputs) || !Array.isArray(n.blanket.outputs)) return 'BAD_SHAPE';
    if (n.parentId !== null && !has(w.nodes, n.parentId)) return 'BAD_SHAPE';
  }
  for (const id of ids) { let c = w.nodes[id]; let hops = 0; while (c.parentId !== null) { c = w.nodes[c.parentId]; if (++hops > ids.length) return 'CYCLE'; } }
  return '';
}

/** 原子落盘：先写同目录临时文件再 rename；形状不对/成环直接抛错不落盘 */
export function saveSceneWorld(filePath, world) {
  const bad = validate(world);
  if (bad) throw new Error(`SCENE_WORLD_${bad}`);
  const file = path.resolve(String(filePath));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(world, null, 2), 'utf8'); fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  return { ok: true, file, nodes: Object.keys(world.nodes).length };
}

/** 读盘：缺文件 => 空世界；坏 JSON / 形状不对 / 成环 => 抛错（不吞成空世界，否则下次保存会覆盖丢历史） */
export function loadSceneWorld(filePath) {
  let text;
  try { text = fs.readFileSync(path.resolve(String(filePath)), 'utf8'); } catch (e) { if (e?.code === 'ENOENT') return createSceneWorld(); throw e; }
  let w;
  try { w = JSON.parse(text); } catch (e) { throw new Error(`SCENE_WORLD_CORRUPT: ${e.message}`); }
  const bad = validate(w);
  if (bad) throw new Error(`SCENE_WORLD_${bad}`);
  return w;
}
