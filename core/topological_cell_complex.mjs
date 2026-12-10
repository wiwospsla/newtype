// core/topological_cell_complex.mjs — 点/线/面拓扑胞腔复形（纯计算、不写盘、零 import）。
// 0-cell 点=原子事实/状态；1-cell 线=有向因果桥 {from,to,weight,distance}；2-cell 面=由闭合 1-cell 环路围成的二维不变量（共识面）。三维各管各的，面绝不拍扁成点/线缩写。
// betti0=连通分量数；betti1=max(0,(E-V+betti0)-independentFacesRank)，rank 为各面边界在 F2 上的真实线性独立秩（重复/相关面不重复扣减）；eulerChar=V-E+F。
// 浓缩：自洽面(holonomyError<=0.1)是可收缩圆盘，把边界环+面压成一个代表点 face:<id>，外挂线改挂代表点；
// 含内部弦边(非边界边两端都在面顶点集)拒收 NON_CONTRACTIBLE_INTERIOR；先在深拷贝商复形试算，betti0/betti1 有变拒收 TOPOLOGY_DISTORTION_REJECTED；
// Δbetti0=Δbetti1=Δeuler=0（distortion=0）。原件整份存档在 cx.condensed，expandFaceLossless 100% 还原。
export const HOLONOMY_LIMIT = 0.1;
const isStr = (s) => typeof s === 'string' && s.trim() !== '';
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const fail = (reason, extra = {}) => ({ ok: false, reason, ...extra });
const clone = (v) => JSON.parse(JSON.stringify(v));
const finite = (x) => typeof x === 'number' && Number.isFinite(x);

export function createCellComplex() { return { cells0: {}, cells1: {}, cells2: {}, condensed: {} }; }

/** 0-cell：原子事实/状态点 */
export function addPoint(cx, { id, label = '', coords = [] } = {}) {
  if (!isStr(id)) return fail('INVALID_ID');
  if (own(cx.cells0, id)) return fail('DUPLICATE_POINT');
  cx.cells0[id] = { id, label: String(label), coords: Array.isArray(coords) ? coords.filter(finite) : [] };
  return { ok: true, id };
}

/** 1-cell：有向因果桥；weight=1/(1+distance)，端点必须已存在，不许自环 */
export function addLine(cx, { id, from, to, distance = 0, relation = 'causes' } = {}) {
  if (!isStr(id)) return fail('INVALID_ID');
  if (own(cx.cells1, id)) return fail('DUPLICATE_LINE');
  if (!own(cx.cells0, from) || !own(cx.cells0, to)) return fail('MISSING_ENDPOINT');
  if (from === to) return fail('SELF_LOOP');
  if (!finite(distance) || distance < 0) return fail('INVALID_DISTANCE');
  cx.cells1[id] = { id, from, to, weight: 1 / (1 + distance), distance, relation: String(relation) };
  return { ok: true, id };
}

/** 边界线集合是否构成一条闭合环路：边互异且都存在、每个顶点度恰为 2、且连成一整个环（不是两个分离的环） */
function closedLoop(cx, ids) {
  if (!Array.isArray(ids) || ids.length < 2 || new Set(ids).size !== ids.length) return false;
  if (!ids.every((e) => own(cx.cells1, e))) return false;
  const adj = {};
  for (const e of ids) { const { from, to } = cx.cells1[e]; (adj[from] ??= []).push(e); (adj[to] ??= []).push(e); }
  if (!Object.values(adj).every((l) => l.length === 2)) return false;
  const seen = new Set([ids[0]]); const stack = [ids[0]];
  while (stack.length) {
    const { from, to } = cx.cells1[stack.pop()];
    for (const v of [from, to]) for (const n of adj[v]) if (!seen.has(n)) { seen.add(n); stack.push(n); }
  }
  return seen.size === ids.length;
}

/** 2-cell：闭合环路围成的不变量面；边界不闭合一律拒收 OPEN_BOUNDARY */
export function addFace(cx, { id, boundaryEdges, invariant = '', holonomyError = 0 } = {}) {
  if (!isStr(id)) return fail('INVALID_ID');
  if (own(cx.cells2, id)) return fail('DUPLICATE_FACE');
  if (!finite(holonomyError) || holonomyError < 0) return fail('INVALID_HOLONOMY');
  if (!closedLoop(cx, boundaryEdges)) return fail('OPEN_BOUNDARY');
  cx.cells2[id] = { id, boundaryEdges: [...boundaryEdges], invariant: String(invariant), holonomyError };
  return { ok: true, id };
}

function components(cx) {
  const p = {}; const find = (x) => (p[x] === x ? x : (p[x] = find(p[x])));
  for (const id of Object.keys(cx.cells0)) p[id] = id;
  for (const { from, to } of Object.values(cx.cells1)) p[find(from)] = find(to);
  return new Set(Object.keys(p).map(find)).size;
}

/** F2 高斯消元：各面边界边集合按对称差(XOR)消元，返回在 1-chain 空间中真实线性独立的秩（重复/线性相关面不重复计数） */
function f2Rank(vectors) {
  const basis = new Map(); let rank = 0;
  for (const vec of vectors) {
    const cur = new Set(vec);
    while (cur.size) {
      const pivot = [...cur].sort()[0]; const row = basis.get(pivot);
      if (!row) { basis.set(pivot, cur); rank++; break; }
      for (const e of row) { if (cur.has(e)) cur.delete(e); else cur.add(e); }
    }
  }
  return rank;
}

/** 精确拓扑不变量：betti1=max(0,(E-V+betti0)-independentFacesRank)，未填补环洞数即“思维盲区”数 */
export function computeTopologicalInvariants(cx) {
  const V = Object.keys(cx.cells0).length; const E = Object.keys(cx.cells1).length; const F = Object.keys(cx.cells2).length;
  const betti0 = components(cx); const independentFacesRank = f2Rank(Object.values(cx.cells2).map((g) => g.boundaryEdges));
  const betti1 = Math.max(0, (E - V + betti0) - independentFacesRank);
  return { V, E, F, betti0, betti1, eulerChar: V - E + F, unfilledHoles: betti1, independentFacesRank };
}

const gap = (a, b) => Math.abs(a.betti0 - b.betti0) + Math.abs(a.betti1 - b.betti1) + Math.abs(a.eulerChar - b.eulerChar);

/** 不失真浓缩：自洽面 → 单个粗粒化代表点 face:<id>；记录浓缩前后不变量差 distortion（应恒为 0） */
export function condenseFaceLossless(cx, faceId) {
  const face = cx.cells2[faceId];
  if (!face) return fail(own(cx.condensed, faceId) ? 'ALREADY_CONDENSED' : 'NO_SUCH_FACE');
  if (face.holonomyError > HOLONOMY_LIMIT) return fail('INCONSISTENT_FACE', { holonomyError: face.holonomyError });
  const bound = new Set(face.boundaryEdges);
  if (Object.values(cx.cells2).some((g) => g.id !== faceId && g.boundaryEdges.some((e) => bound.has(e)))) return fail('SHARED_BOUNDARY');
  const repId = `face:${faceId}`;
  if (own(cx.cells0, repId)) return fail('REP_ID_CONFLICT');
  const before = computeTopologicalInvariants(cx);
  const lines = face.boundaryEdges.map((e) => cx.cells1[e]);
  const vids = [...new Set(lines.flatMap((l) => [l.from, l.to]))]; const vset = new Set(vids);
  if (Object.values(cx.cells1).some((l) => !bound.has(l.id) && vset.has(l.from) && vset.has(l.to))) return { ok: false, error: 'NON_CONTRACTIBLE_INTERIOR' };
  const pts = vids.map((v) => cx.cells0[v]); const dim = Math.max(0, ...pts.map((p) => p.coords.length));
  const coords = Array.from({ length: dim }, (_, i) => pts.reduce((s, p) => s + (p.coords[i] ?? 0), 0) / pts.length);
  const removed = { points: clone(pts), lines: clone(lines), face: clone(face) };
  const quotient = (c) => { // 把边界环+面压成代表点；返回被改挂的外挂线原端点
    const rewired = [];
    for (const l of Object.values(c.cells1)) {
      if (bound.has(l.id) || !(vset.has(l.from) || vset.has(l.to))) continue;
      rewired.push({ id: l.id, from: l.from, to: l.to });
      if (vset.has(l.from)) l.from = repId;
      if (vset.has(l.to)) l.to = repId;
    }
    for (const e of bound) delete c.cells1[e];
    for (const v of vids) delete c.cells0[v];
    delete c.cells2[faceId];
    c.cells0[repId] = { id: repId, label: repId, coords: [...coords], rep: true, invariant: face.invariant };
    return rewired;
  };
  const trial = clone({ cells0: cx.cells0, cells1: cx.cells1, cells2: cx.cells2 }); quotient(trial);
  const probe = computeTopologicalInvariants(trial);
  if (!(probe.betti0 === before.betti0 && probe.betti1 === before.betti1 && probe.eulerChar === before.eulerChar)) return { ok: false, error: 'TOPOLOGY_DISTORTION_REJECTED' };
  const rewired = quotient(cx);
  const after = computeTopologicalInvariants(cx); const distortion = gap(before, after);
  cx.condensed[faceId] = { repId, before, after, distortion, removed, rewired };
  if (distortion !== 0) { expandFaceLossless(cx, faceId); return { ok: false, error: 'TOPOLOGY_DISTORTION_REJECTED', distortion }; } // Δbetti/Δeuler 任一非 0 即回滚，兑现“不失真”承诺
  return { ok: true, repId, before, after, distortion };
}

/** 无损还原：删代表点，原样放回点/线/面并恢复外挂线原端点 */
export function expandFaceLossless(cx, faceId) {
  const rec = cx.condensed[faceId];
  if (!rec) return fail('NOT_CONDENSED');
  if (!own(cx.cells0, rec.repId)) return fail('REP_MISSING');
  delete cx.cells0[rec.repId];
  for (const p of rec.removed.points) cx.cells0[p.id] = clone(p);
  for (const l of rec.removed.lines) cx.cells1[l.id] = clone(l);
  for (const r of rec.rewired) { cx.cells1[r.id].from = r.from; cx.cells1[r.id].to = r.to; }
  cx.cells2[faceId] = clone(rec.removed.face);
  delete cx.condensed[faceId];
  const invariants = computeTopologicalInvariants(cx);
  return { ok: true, invariants, distortion: gap(rec.before, invariants) };
}

/** 平面内锚点重心定位（纯函数）：所有定位都在链接。输入到 >=2 个已知锚点的链接距离，按 1/d² 权重归一化为重心坐标（和严格=1，浮点残差并入最近锚点）；
 * 命中锚点(d<=eps)直接返回该锚点权重 1；给了 anchorCoords[id]=[x,y] 且每个参与锚点都有坐标才插值 position，否则 position=null。 */
export function locateInPlaneByAnchors({ anchorDistances = [], anchorCoords = {}, eps = 1e-6 } = {}) {
  const rows = []; const seen = new Set();
  for (const a of Array.isArray(anchorDistances) ? anchorDistances : []) {
    if (a === null || typeof a !== 'object' || !isStr(a.id) || seen.has(a.id)) continue;
    if (!finite(a.distance) || a.distance < 0) return { ok: false, error: 'INVALID_DISTANCE' };
    seen.add(a.id); rows.push({ id: a.id, d: a.distance });
  }
  if (rows.length < 2) return { ok: false, error: 'INSUFFICIENT_ANCHORS' };
  const tol = finite(eps) && eps >= 0 ? eps : 1e-6; const near = rows.reduce((m, r) => (r.d < m.d ? r : m), rows[0]); const exact = near.d <= tol;
  const raw = rows.map((r) => (exact ? (r === near ? 1 : 0) : 1 / (r.d * r.d))); const total = raw.reduce((s, w) => s + w, 0);
  const w = raw.map((x) => x / total); const k = rows.indexOf(near); w[k] = 1 - w.reduce((s, x, i) => (i === k ? s : s + x), 0);
  const barycentricWeights = Object.fromEntries(rows.map((r, i) => [r.id, w[i]]));
  const cs = rows.map((r) => (isRec(anchorCoords) ? anchorCoords[r.id] : null));
  const planar = cs.every((c) => Array.isArray(c) && c.length >= 2 && finite(c[0]) && finite(c[1]));
  const position = planar ? [0, 1].map((j) => cs.reduce((s, c, i) => s + w[i] * c[j], 0)) : null;
  return { ok: true, readOnly: true, exact, barycentricWeights, position, nearestAnchor: near.id };
}
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
