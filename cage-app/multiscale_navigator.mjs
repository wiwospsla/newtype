// cage-app/multiscale_navigator.mjs — HNSW 分层小世界 × Multigrid V-Cycle × 地标三角方位：立体小→大铺点与方位直达（零依赖，只读不写盘）
// L0 = 11 类全息节点 + 原始邻接（无向）；L1 = 每簇（kind，code 按 core/cage-app/tools/gates 目录）连接度前 3 的枢纽 + 跨簇高速边；L2 = 全图度数前 8 的全局地标（含 proxy.mjs/package.json），顶层全互联。
// V-Cycle：fromNode(L0) → 升维到最近 L1/L2 枢纽 → 沿高速边跃迁 → 降维回落 toNode(L0)；每一步都是真实边（L0 边或高速边），不可达如实返回 ok:false。
import path from 'node:path';
import { scanAllMovableNodes } from './topology_fiber.mjs';

const PY_TTL_MS = 10000; const HUBS_PER_CLUSTER = 3; const LANDMARK_COUNT = 8; const PINNED = ['cage-app/proxy.mjs', 'package.json']; const CODE_DIRS = ['core', 'cage-app', 'tools', 'gates'];
const pyCache = new Map();
const norm = (v) => String(v ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
const clusterOf = (n) => (n.kind !== 'code' ? n.kind : `code:${CODE_DIRS.includes(n.id.split('/')[0]) ? n.id.split('/')[0] : 'other'}`);
const idxOf = (p) => { if (!p?._idx) throw new Error('pyramid 无效：请先用 buildMultiscalePyramid 构建'); return p._idx; };

/** 多源 BFS：dist 跳数、par 回溯父点（指向最近源）、src 最近源。 */
function bfs(adj, sources) {
  const dist = new Map(); const par = new Map(); const src = new Map(); const q = [];
  for (const s of sources) { dist.set(s, 0); src.set(s, s); q.push(s); }
  for (let i = 0; i < q.length; i++) { const u = q[i]; for (const v of adj.get(u) ?? []) if (!dist.has(v)) { dist.set(v, dist.get(u) + 1); par.set(v, u); src.set(v, src.get(u)); q.push(v); } }
  return { dist, par, src };
}
/** 从 n 沿 par 回溯到源：[n, ..., 源]。 */
const chain = (b, n) => { const out = [n]; while (b.par.has(out.at(-1))) out.push(b.par.get(out.at(-1))); return out; };
const addAdj = (m, a, b) => { if (!m.has(a)) m.set(a, new Set()); if (!m.has(b)) m.set(b, new Set()); m.get(a).add(b); m.get(b).add(a); };

function buildUncached(root) {
  const g = scanAllMovableNodes(root); const kindOf = new Map(g.nodes.map((n) => [n.id, n.kind])); const clusterById = new Map(g.nodes.map((n) => [n.id, clusterOf(n)]));
  const adj = new Map(g.nodes.map((n) => [n.id, new Set()]));
  for (const e of g.edges) if (adj.has(e.from) && adj.has(e.to)) addAdj(adj, e.from, e.to);
  const deg = (id) => adj.get(id).size; const byDeg = (a, b) => deg(b) - deg(a) || a.localeCompare(b);
  const clusters = new Map(); for (const [id, c] of clusterById) { if (!clusters.has(c)) clusters.set(c, []); clusters.get(c).push(id); }
  const l1Hubs = [];
  for (const [c, ids] of [...clusters].sort(([a], [b]) => a.localeCompare(b))) for (const id of ids.sort(byDeg).slice(0, HUBS_PER_CLUSTER)) l1Hubs.push({ id, kind: kindOf.get(id), cluster: c, degree: deg(id) });
  const lmIds = [...new Set([...PINNED.filter((a) => adj.has(a)), ...[...adj.keys()].sort(byDeg)])].slice(0, LANDMARK_COUNT);
  const l2Landmarks = lmIds.map((id) => ({ id, kind: kindOf.get(id), degree: deg(id) }));
  const exAdj = new Map(); const exKeys = new Set();
  const link = (a, b) => { if (a === b) return; const k = a < b ? `${a}\0${b}` : `${b}\0${a}`; if (!exKeys.has(k)) { exKeys.add(k); addAdj(exAdj, a, b); } };
  for (let i = 0; i < l1Hubs.length; i++) for (let j = i + 1; j < l1Hubs.length; j++) if (l1Hubs[i].cluster !== l1Hubs[j].cluster) link(l1Hubs[i].id, l1Hubs[j].id); // L1 跨簇高速边
  for (let i = 0; i < lmIds.length; i++) for (let j = i + 1; j < lmIds.length; j++) link(lmIds[i], lmIds[j]); // L2 顶层全互联
  for (const lm of lmIds) for (const h of l1Hubs) if (h.cluster === clusterById.get(lm)) link(lm, h.id); // L2 与同簇 L1 枢纽相连，保证高速网连通
  const lmDist = new Map([...adj.keys()].map((id) => [id, lmIds.map(() => null)]));
  lmIds.forEach((lm, i) => { for (const [id, d] of bfs(adj, [lm]).dist) lmDist.get(id)[i] = d; }); // 立体波地标距离场
  const hubIds = l1Hubs.map((h) => h.id);
  const idx = { adj, exAdj, lmIds, lmSet: new Set(lmIds), hubSet: new Set(hubIds), lmDist, nearL1: bfs(adj, hubIds), nearL2: bfs(adj, lmIds) };
  const counts = { l0: g.nodes.length, l1: l1Hubs.length, l2: l2Landmarks.length }; const expressEdgeCount = exKeys.size;
  const p = { root, counts, l1Hubs, l2Landmarks, expressEdgeCount, summary: `L0 ${counts.l0} 节点 → L1 ${counts.l1} 簇枢纽 → L2 ${counts.l2} 全局地标；跨层高速边 ${expressEdgeCount} 条` };
  return Object.defineProperty(p, '_idx', { value: idx, enumerable: false });
}

/** 构建三层金字塔（10s TTL 缓存，只读）。 */
export function buildMultiscalePyramid(rootDir) {
  const root = path.resolve(rootDir ?? '.'); const hit = pyCache.get(root);
  if (hit && Date.now() - hit.at <= PY_TTL_MS) return hit.value;
  const value = buildUncached(root); pyCache.delete(root); pyCache.set(root, { at: Date.now(), value });
  while (pyCache.size > 8) pyCache.delete(pyCache.keys().next().value);
  return value;
}

/** 任意细点的立体方位：所在层、最近/最远 L2 地标、到各地标的跳数向量。 */
export function locateWithBearing(pyramid, nodeId) {
  const x = idxOf(pyramid); const id = norm(nodeId);
  if (!x.adj.has(id)) return { found: false, node: id, layer: null, nearestHighPoint: null, hopsToHighPoint: null, farthestLandmark: null, hopsToFarthest: null, landmarkVector: [], bearingSummary: `${id || '(空)'} 不在蛛网内，无法定位` };
  const landmarkVector = x.lmIds.map((lm, i) => ({ landmark: lm, hops: x.lmDist.get(id)[i] }));
  let near = null; let far = null;
  for (const v of landmarkVector) if (v.hops !== null) { if (!near || v.hops < near.hops) near = v; if (!far || v.hops > far.hops) far = v; }
  const layer = x.lmSet.has(id) ? 'L2' : x.hubSet.has(id) ? 'L1' : 'L0';
  const bearingSummary = near ? `${id} 位于 ${layer}；最近高点 ${near.landmark}（${near.hops} 跳），最远地标 ${far.landmark}（${far.hops} 跳）` : `${id} 位于 ${layer}；与全部 L2 地标不连通（孤立分量）`;
  return { found: true, node: id, layer, nearestHighPoint: near?.landmark ?? null, hopsToHighPoint: near?.hops ?? null, farthestLandmark: far?.landmark ?? null, hopsToFarthest: far?.hops ?? null, landmarkVector, bearingSummary };
}

/** 小→大→远 V-Cycle 立体直达；toNode 省略则直达 fromNode 的最远 L2 地标。 */
export function navigateSmallToLarge(pyramid, fromNode, toNode = null) {
  const x = idxOf(pyramid); const from = norm(fromNode); const bearingFrom = locateWithBearing(pyramid, from);
  const fail = (error, to = null) => ({ ok: false, error, from, to, vCyclePath: [], vCycleHops: null, flatBfsHops: null, highPointsVisited: [], bearingFrom, bearingTo: null, reachableViaPyramid: false });
  if (!bearingFrom.found) return fail(`起点不在蛛网内: ${from || '(空)'}`);
  const to = toNode === null || toNode === undefined || norm(toNode) === '' ? bearingFrom.farthestLandmark : norm(toNode);
  if (!to) return fail('起点与全部 L2 地标不连通，无法自动选远点');
  const bearingTo = locateWithBearing(pyramid, to); if (!bearingTo.found) return fail(`终点不在蛛网内: ${to}`, to);
  const flatBfsHops = bfs(x.adj, [from]).dist.get(to) ?? null;
  if (from === to) return { ok: true, from, to, vCyclePath: [from], vCycleHops: 0, flatBfsHops, highPointsVisited: [], bearingFrom, bearingTo, reachableViaPyramid: true };
  const ups = [x.nearL2, x.nearL1].filter((b) => b.dist.has(from)).map((b) => chain(b, from)); // 升维候选：from → 最近 L2 / L1
  const downs = [x.nearL2, x.nearL1].filter((b) => b.dist.has(to)).map((b) => chain(b, to).reverse()); // 降维候选：枢纽 → to
  let best = null;
  for (const up of ups) for (const down of downs) {
    const a = up.at(-1); const b = down[0]; const eb = bfs(x.exAdj, [a]); if (!eb.dist.has(b)) continue;
    const mid = chain(eb, b).reverse(); const path_ = [...up, ...mid.slice(1), ...down.slice(1)];
    if (!best || path_.length < best.length) best = path_;
  }
  if (!best) return fail(`${from} 与 ${to} 无法经 L1/L2 高速网连通`, to);
  const seen = new Set(); const highPointsVisited = best.filter((id) => (x.lmSet.has(id) || x.hubSet.has(id)) && !seen.has(id) && seen.add(id));
  return { ok: true, from, to, vCyclePath: best, vCycleHops: best.length - 1, flatBfsHops, highPointsVisited, bearingFrom, bearingTo, reachableViaPyramid: true };
}
