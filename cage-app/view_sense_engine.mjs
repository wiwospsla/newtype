// cage-app/view_sense_engine.mjs — 递归好视图神经拓扑感官引擎（纯计算、只读、不写盘）
// 5 个同源感官算子：attention 重合注意力 / disparity 无稀释双落差 / nerveTopology 神经复形+层粘合 / drift 动作前后漂移 / nextProbe VoI 探针。
// 公式（逐字）：A(e)=(1/K)Σ_{k obs}c；Δ=Σ_P c_i c_j|s_i-s_j|/Σ_P c_i c_j（P 空→null）；D=max_H s-min_H s（|H|<2→null，H={c>=τ}）；
// VoI(p)=(1-f)|C∩B|/(cost+c0)，M=max({0}∪VoI)，M===0→stop，否则取 r 最小者（相对 1e-12 容差判「达到 M」，防浮点末位噪声破坏平局）。
// 约定：标量态 s 越大 = 越推进/越对齐（drift 的「推进/退化」据此定向）。
import { createCellComplex, addPoint, addLine, addFace, computeTopologicalInvariants } from '../core/topological_cell_complex.mjs';
import { createManifoldState, registerFiber, reconcileOverlap } from '../core/cognitive_manifold.mjs';
import { createLocalSection, checkGlueWithBridges } from '../core/sheaf_glue.mjs';
import { createSceneWorld, growSceneNode, expandSceneNode } from '../core/scene_world_kernel.mjs';
import { createDesiredBlueprint, reconcileActualToDesired, propagateLockRipple } from '../core/blueprint_reconciler.mjs';
import { getSharedPhysicsWorld } from '../core/unified_physics_world.mjs';
import { noteFault } from '../core/safe_io.mjs';

export const TOP_VIEWS = Object.freeze(['intent', 'struct', 'runtime', 'memory']);
export const ALERT_D = 0.5;
const MAX_VIEWS = 64; // 展开后视图总数封顶，神经复形 O(n^3) 有界
const MAX_DEPTH = 8;
const EPS_REL = 1e-12;
const unit = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1;
const r6 = (x) => (x === null ? null : Math.round(x * 1e6) / 1e6);
const sid = (s) => `view_${String(s).replace(/[^A-Za-z0-9_]/g, '_')}`.slice(0, 48);

/** 把 observations（{e:{c,s}} 或 [{entity,c,s}]）规整成 Map；非法项丢弃并记 warning */
function normObs(raw, viewId, warnings) {
  const out = new Map();
  const items = Array.isArray(raw) ? raw.map((o) => [o?.entity ?? o?.id, o]) : Object.entries(raw && typeof raw === 'object' ? raw : {});
  for (const [k, o] of items) {
    const e = String(k ?? '').trim();
    if (!e) continue;
    if (!o || !unit(o.c) || !unit(o.s)) { warnings.push({ view: viewId, entity: e, issue: 'INVALID_OBSERVATION' }); continue; }
    out.set(e, { c: o.c, s: o.s });
  }
  return out;
}

/** 视图树经 scene_world_kernel 无损展开：children 递归成子树，先序拍平（顶层在前） */
function flattenViews(views, warnings) {
  const world = createSceneWorld(); const meta = new Map(); let seq = 0; const roots = [];
  const grow = (v, parentNode, depth, parentPath) => {
    if (seq >= MAX_VIEWS) { warnings.push({ issue: 'VIEW_LIMIT', limit: MAX_VIEWS }); return; }
    if (!v || typeof v !== 'object') return;
    const id = String(v.id ?? v.name ?? `view${seq}`).trim() || `view${seq}`;
    const path = parentPath ? `${parentPath}/${id}` : id;
    const nodeId = `n${seq++}`;
    const g = growSceneNode(world, { id: nodeId, parentId: parentNode, scale: 1000 - depth * 10, label: path, allowPlaceholder: true });
    if (!g.ok) { warnings.push({ view: path, issue: g.reason || 'GROW_FAILED' }); return; }
    meta.set(nodeId, { id, path, depth, top: depth === 0, kind: String(v.kind ?? ''), obs: normObs(v.observations, path, warnings) });
    if (depth === 0) roots.push(nodeId);
    if (depth + 1 > MAX_DEPTH) { if (Array.isArray(v.children) && v.children.length) warnings.push({ view: path, issue: 'DEPTH_LIMIT' }); return; }
    for (const c of Array.isArray(v.children) ? v.children : []) grow(c, nodeId, depth + 1, path);
  };
  const root = growSceneNode(world, { id: 'root', scale: 2000, label: 'views', allowPlaceholder: true });
  if (!root.ok) return [];
  for (const v of Array.isArray(views) ? views : []) grow(v, 'root', 0, '');
  const ex = expandSceneNode(world, 'root');
  if (!ex.ok) return [];
  return ex.subtree.filter((n) => meta.has(n.id)).map((n) => ({ nodeId: n.id, ...meta.get(n.id) }));
}

/** F2 约化：判断环（边键集合）是否落在 basis 张成的空间之外；是则并入 basis */
function f2Add(basis, vec) {
  const cur = new Set(vec);
  while (cur.size) {
    const pivot = [...cur].sort()[0]; const row = basis.get(pivot);
    if (!row) { basis.set(pivot, cur); return true; }
    for (const e of row) { if (cur.has(e)) cur.delete(e); else cur.add(e); }
  }
  return false;
}

function buildNerve(flat) {
  const cx = createCellComplex(); const ids = flat.map((v, i) => `V${i}`);
  flat.forEach((v, i) => addPoint(cx, { id: ids[i], label: v.path }));
  const ents = flat.map((v) => new Set(v.obs.keys()));
  const edgeKey = (i, j) => `E${i}_${j}`; const edges = [];
  for (let i = 0; i < flat.length; i++) for (let j = i + 1; j < flat.length; j++) {
    let inter = 0; for (const e of ents[i]) if (ents[j].has(e)) inter++;
    if (!inter) continue;
    const union = ents[i].size + ents[j].size - inter;
    if (addLine(cx, { id: edgeKey(i, j), from: ids[i], to: ids[j], distance: 1 - inter / union, relation: 'overlaps' }).ok) edges.push([i, j]);
  }
  const has = new Set(edges.map(([i, j]) => edgeKey(i, j)));
  for (let i = 0; i < flat.length; i++) for (let j = i + 1; j < flat.length; j++) {
    if (!has.has(edgeKey(i, j))) continue;
    for (let k = j + 1; k < flat.length; k++) {
      if (!has.has(edgeKey(i, k)) || !has.has(edgeKey(j, k))) continue;
      let triple = false; for (const e of ents[i]) if (ents[j].has(e) && ents[k].has(e)) { triple = true; break; }
      if (triple) addFace(cx, { id: `F${i}_${j}_${k}`, boundaryEdges: [edgeKey(i, j), edgeKey(i, k), edgeKey(j, k)], invariant: 'triple_overlap', holonomyError: 0 });
    }
  }
  const inv = computeTopologicalInvariants(cx);
  // 环洞代表：生成树外的基本环，剔除能被面张成的，剩下的就是未填补洞
  const holes = [];
  if (inv.betti1 > 0) {
    const basis = new Map(); for (const f of Object.values(cx.cells2)) f2Add(basis, f.boundaryEdges);
    const parent = ids.map((_, i) => i); const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
    const treeAdj = ids.map(() => []); const nonTree = [];
    for (const [i, j] of edges) { if (find(i) !== find(j)) { parent[find(i)] = find(j); treeAdj[i].push([j, edgeKey(i, j)]); treeAdj[j].push([i, edgeKey(i, j)]); } else nonTree.push([i, j]); }
    const pathTo = (a, b) => { // 生成树内 a→b 的边键路径
      const prev = new Map([[a, null]]); const q = [a];
      while (q.length) { const x = q.shift(); if (x === b) break; for (const [y, ek] of treeAdj[x]) if (!prev.has(y)) { prev.set(y, [x, ek]); q.push(y); } }
      const out = []; let cur = b; while (prev.get(cur)) { const [p, ek] = prev.get(cur); out.push(ek); cur = p; }
      return out;
    };
    for (const [i, j] of nonTree) {
      const cyc = [edgeKey(i, j), ...pathTo(i, j)];
      if (f2Add(basis, cyc)) holes.push({ edges: cyc.sort(), views: [...new Set(cyc.flatMap((ek) => ek.slice(1).split('_').map(Number)))].sort((a, b) => a - b).map((n) => flat[n].path) });
    }
  }
  return { cx, inv, holes, faceCount: Object.keys(cx.cells2).length };
}

function pickProbe(probes, B, c0, warnings) {
  const seenR = new Set(); const cands = [];
  for (const p of Array.isArray(probes) ? probes : []) {
    const r = p?.r ?? p?.rank; const f = Number(p?.f ?? p?.failRate ?? 0); const cost = Number(p?.cost ?? 0);
    const cover = p?.cover ?? p?.covers ?? p?.C ?? [];
    if (!Number.isInteger(r) || seenR.has(r) || !Number.isFinite(f) || f < 0 || f > 1 || !Number.isFinite(cost) || cost < 0 || !Array.isArray(cover)) { warnings.push({ issue: 'INVALID_PROBE', probe: String(p?.id ?? r ?? '') }); continue; }
    seenR.add(r);
    const hit = new Set(cover.map((x) => String(x).trim()).filter((x) => B.has(x))).size;
    cands.push({ id: p?.id ?? `probe${r}`, r, voi: (1 - f) * hit / (cost + c0), hit, f, cost });
  }
  const M = cands.reduce((m, c) => Math.max(m, c.voi), 0);
  if (M === 0) return { stop: true, selected: null, M: 0, candidates: cands };
  const top = cands.filter((c) => c.voi >= M - EPS_REL * Math.max(1, M)).sort((a, b) => a.r - b.r);
  return { stop: false, selected: top[0], M, candidates: cands };
}

/** 主入口：对一组（可递归嵌套的）好视图做 5 个同源感官算子 */
export function evaluateViewSense({ views = [], probes = [], tau = 0.7, c0 = 0.5, previousSnapshot = null, targets = [], bridges = [] } = {}) {
  const warnings = [];
  const T = typeof tau === 'number' && tau > 0 && tau <= 1 ? tau : 0.7;
  const C0 = typeof c0 === 'number' && Number.isFinite(c0) && c0 > 0 ? c0 : 0.5;
  const flat = flattenViews(views, warnings); const K = flat.length;
  const present = new Set(flat.filter((v) => v.top).map((v) => v.id));
  const absentViews = TOP_VIEWS.filter((n) => !present.has(n));

  // 每实体的观测列表
  const byEntity = new Map();
  for (const v of flat) for (const [e, o] of v.obs) { if (!byEntity.has(e)) byEntity.set(e, []); byEntity.get(e).push({ view: v.path, c: o.c, s: o.s }); }
  const entities = [...byEntity.keys()].sort();

  const attention = []; const disparity = {}; const alerts = []; const states = {};
  for (const e of entities) {
    const obs = byEntity.get(e);
    const A = obs.reduce((a, o) => a + o.c, 0) / K;
    attention.push({ entity: e, A: r6(A), observedBy: obs.length, K });
    let num = 0; let den = 0;
    for (let i = 0; i < obs.length; i++) for (let j = i + 1; j < obs.length; j++) { const w = obs[i].c * obs[j].c; if (w > 0) { num += w * Math.abs(obs[i].s - obs[j].s); den += w; } }
    const delta = den > 0 ? num / den : null;
    const H = obs.filter((o) => o.c >= T);
    let D = null; let hi = null; let lo = null;
    if (H.length >= 2) { hi = H.reduce((a, b) => (b.s > a.s ? b : a)); lo = H.reduce((a, b) => (b.s < a.s ? b : a)); D = hi.s - lo.s; }
    disparity[e] = { delta: r6(delta), worstConflictD: r6(D), evidence: delta === null ? 'insufficient' : 'sufficient', conflictEvidence: D === null ? 'insufficient' : 'sufficient' };
    if (D !== null && D >= ALERT_D) alerts.push({ kind: 'HIGH_CONFIDENCE_CONFLICT', entity: e, D: r6(D), views: [hi.view, lo.view] });
    const cs = obs.reduce((a, o) => a + o.c, 0);
    states[e] = cs > 0 ? r6(obs.reduce((a, o) => a + o.c * o.s, 0) / cs) : null;
  }
  attention.sort((a, b) => b.A - a.A || (a.entity < b.entity ? -1 : 1));

  // 神经复形 + 纤维 + 层粘合
  const nerve = buildNerve(flat);
  const manifold = createManifoldState('view_sense'); const worlds = {}; const fiberOf = new Map();
  for (const v of flat) {
    const fid = sid(v.path); fiberOf.set(v.path, fid);
    if (!registerFiber(manifold, fid, { description: v.path }).ok) { warnings.push({ view: v.path, issue: 'FIBER_REJECTED' }); continue; }
    worlds[fid] = { nodes: Object.fromEntries([...v.obs].map(([e, o]) => [e, { id: e, epistemic: { u: 1 - o.c } }])) };
  }
  const overlap = reconcileOverlap(manifold, worlds);
  const sections = flat.map((v) => createLocalSection({ id: `sec:${v.path}`, scope: [...v.obs.keys()], values: Object.fromEntries([...v.obs].map(([e, o]) => [e, o.s])), source: v.path, chart: v.path }));
  let glue;
  try { glue = checkGlueWithBridges(sections, bridges, { verify: true }); } catch (err) { glue = noteFault('view_sense.sheafGlue', err, { verdict: 'UNCERTAIN', curvature: 1, overlapKeys: [], conflicts: [], error: String(err?.message || err) }); }
  const nerveTopology = {
    V: nerve.inv.V, E: nerve.inv.E, F: nerve.inv.F, betti0: nerve.inv.betti0, betti1: nerve.inv.betti1,
    holes: nerve.holes.map((h, i) => ({ index: i, views: h.views, edges: h.edges })),
    fibers: { registered: Object.keys(manifold.customFibers ?? {}).length, overlapWorklist: overlap.ok ? overlap.overlapWorklist : [] },
    sheafGlue: { verdict: glue.verdict, curvature: glue.curvature, overlapKeys: glue.overlapKeys ?? [], conflicts: (glue.conflicts ?? []).map((c) => ({ key: c.key, claims: (c.claims ?? []).map((x) => ({ source: x.source, value: x.value })) })), bridged: Boolean(glue.bridged) },
  };

  // 蓝图对撞：「补齐」= 证据充分(Δ 非 null)且无高置信冲突；缺失+漂移 = 目标未补齐集合 B
  const wanted = [...new Set([...entities, ...(Array.isArray(targets) ? targets.map((x) => String(x).trim()).filter(Boolean) : [])])];
  const locks = [];
  for (const v of flat) { const ks = [...v.obs.keys()].sort(); for (let i = 1; i < ks.length; i++) locks.push({ from: ks[i - 1], to: ks[i], kind: 'co_observed' }); }
  const desired = createDesiredBlueprint({ id: 'view_sense', goal: 'all entities cross-verified', entities: wanted, locks });
  let B = new Set(); let rec = null; let ripple = null;
  if (desired.ok) {
    const actual = entities.filter((e) => disparity[e].evidence === 'sufficient').map((e) => ({ id: e, drifted: alerts.some((a) => a.entity === e) }));
    rec = reconcileActualToDesired(desired, { selfLocation: 'view_sense', actualEntities: actual });
    if (rec.ok) B = new Set([...rec.missingIds, ...rec.driftIds]);
    ripple = propagateLockRipple(desired, alerts.map((a) => a.entity), { maxHops: 1 });
  }
  const pick = pickProbe(probes, B, C0, warnings);
  const nextProbe = { stop: pick.stop, selected: pick.selected, M: r6(pick.M), candidates: pick.candidates.map((c) => ({ id: c.id, r: c.r, voi: r6(c.voi) })), unfilled: [...B].sort(), absentViews };
  if (nextProbe.selected) nextProbe.selected = { id: pick.selected.id, r: pick.selected.r, voi: r6(pick.selected.voi), covers: pick.selected.hit };

  // 漂移：与 previousSnapshot 的逐实体 Δs
  const prevStates = previousSnapshot?.snapshot?.states ?? previousSnapshot?.states ?? null;
  let drift = { available: false, entities: {}, direction: 'unknown', mean: null };
  if (prevStates && typeof prevStates === 'object') {
    const ents = {}; let sum = 0; let n = 0;
    for (const e of new Set([...Object.keys(prevStates), ...entities])) {
      const a = prevStates[e]; const b = states[e];
      if (typeof a === 'number' && typeof b === 'number') { const d = b - a; ents[e] = { before: a, after: b, deltaS: r6(d) }; sum += d; n++; }
      else ents[e] = { before: typeof a === 'number' ? a : null, after: typeof b === 'number' ? b : null, deltaS: null, status: typeof a === 'number' ? 'removed' : 'new' };
    }
    const mean = n ? sum / n : null;
    drift = { available: true, entities: ents, mean: r6(mean), compared: n, direction: mean === null ? 'unknown' : mean > 1e-9 ? 'advancing' : mean < -1e-9 ? 'regressing' : 'steady' };
  }

  const world = getSharedPhysicsWorld('default');
  return {
    ok: true, K, tau: T, c0: C0, entities, attention, disparity, alerts, nerveTopology, drift, nextProbe,
    blueprint: rec?.ok ? { stage: rec.stage, counts: rec.counts, D: rec.D } : null,
    ripple: ripple?.ok ? { impactedIds: ripple.impactedIds, hops: ripple.hops } : null,
    physics: { worldId: world.id, entityCount: world.entities?.size ?? 0 },
    snapshot: { states }, warnings,
  };
}
