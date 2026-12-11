// cage-app/multiscale_navigator.mjs — HNSW 分层小世界 × Multigrid V-Cycle × 地标三角方位：立体小→大铺点与方位直达（零依赖，只读不写盘）
// L0 = 11 类全息节点 + 原始邻接（无向）；L1 = 每簇（kind，code 按 core/cage-app/tools/gates 目录）连接度前 3 的枢纽 + 跨簇高速边；L2 = 全图度数前 8 的全局地标（含 proxy.mjs/package.json），顶层全互联。
// V-Cycle：fromNode(L0) → 升维到最近 L1/L2 枢纽 → 沿高速边跃迁 → 降维回落 toNode(L0)；每一步都是真实边（L0 边或高速边），不可达如实返回 ok:false。
import fs from 'node:fs';
import path from 'node:path';
import { scanAllMovableNodes, membraneLayerOf, movFrozen } from './topology_fiber.mjs';
import { detectMotionTrends } from './spiderweb_host.mjs';
import { composeGlobalGoodView } from '../core/cognitive_exoskeleton.mjs';
import { scanRepoFacts } from '../tools/shishan_scanner.mjs';
import { noteFault } from '../core/safe_io.mjs';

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

// ───────── 局部/放大连点圈面：Focus+Context × Semantic Zoom × 暂停/重点标红/进度（只读，不写盘）─────────
const LASSO_SEED_CAP = 12; const LASSO_RING_CAP = 40; const LASSO_CORE_CAP = 200; const LASSO_SHELL_CAP = 60; const SEV_RANK = { critical: 0, high: 1, medium: 2 }; const WALL_MOMENTUM = 0.5;
const tensionCache = new Map();
function lassoTensions(root) { // file -> { type, priority }；30s 缓存，扫描失败只回传 error，不拦圈面
  const hit = tensionCache.get(root); if (hit && Date.now() - hit.at < 30000) return hit.value;
  let value; try { value = { map: new Map(composeGlobalGoodView(scanRepoFacts(root)).globalTensions.map((t) => [String(t.file ?? '').replace(/\\/g, '/'), { type: t.type, priority: t.priority }])), error: null }; } catch (e) { value = { map: new Map(), error: String(e?.message ?? e) }; }
  if (tensionCache.size >= 8) tensionCache.delete(tensionCache.keys().next().value); tensionCache.set(root, { at: Date.now(), value }); return value;
}
/** 从 seeds 向外扩 hops 跳，返回新增节点（不含 seeds），最多 cap 个，按 id 排序保证确定性。 */
function lassoExpand(adj, seeds, hops, cap) {
  const seen = new Set(seeds); let frontier = [...seeds]; const out = [];
  for (let h = 0; h < hops && out.length < cap; h++) {
    const next = []; for (const u of frontier) for (const v of [...(adj.get(u) ?? [])].sort()) if (!seen.has(v)) { seen.add(v); next.push(v); }
    next.sort(); for (const v of next) if (out.length < cap) out.push(v); frontier = next;
  }
  return out;
}
function lassoRedFlags(root, nodes, kindOf, adj, dataDir) {
  const frozen = movFrozen(root); const ten = lassoTensions(root); const mom = new Map(); let momentumError = null;
  try { const t = detectMotionTrends(root, { dataDir }); for (const x of [...t.activeMovers, ...t.latentTargets]) mom.set(x.id, Math.max(mom.get(x.id) ?? 0, x.momentum)); } catch (e) { momentumError = String(e?.message ?? e); noteFault(`lasso.momentum:${root}`, e, null); /* 趋势不可用：不编造动量，但把错误回传，不让调用方把「检测挂了」当成「没有高动量墙」 */ }
  const flags = [];
  for (const id of nodes) {
    const kind = kindOf.get(id); const layer = membraneLayerOf(id, kind); const add = (k, severity, reasons) => flags.push({ node: id, kind: k, layer, reasons, severity });
    if (layer === 'wall' && (mom.get(id) ?? 0) >= WALL_MOMENTUM) add('WALL_HIGH_MOMENTUM', 'high', [`处于泡壁且动量 ${mom.get(id)} ≥ ${WALL_MOMENTUM}：外侧入口正在被改动`]);
    if (frozen.has(id)) add('FROZEN_FILE', 'critical', ['命中 gates/frozen.json 冻结文件：只能经 FROZEN_UPDATE=1 + BUGLOG 受控流程更新']);
    const t = ten.map.get(id); if (t) add('CROSS_VIEW_TENSION', t.priority >= 4 ? 'critical' : t.priority >= 3 ? 'high' : 'medium', [`跨视角张力 ${t.type}（优先级 ${t.priority}）`]);
    if (kind === 'code' && ![...(adj.get(id) ?? [])].some((x) => kindOf.get(x) === 'test')) add('BARE_CODE_NO_TEST', 'medium', ['代码节点没有任何绑定测试']);
  }
  return { flags: flags.sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity] || a.node.localeCompare(b.node) || a.kind.localeCompare(b.kind)), tensionError: ten.error, momentumError };
}

/**
 * 连点圈面：把 points 用 V-Cycle 串起来 → 按 zoom 取圈 → 圈内自动标红 → 高危红标生成暂停卡点 → 对照 verifiedNodes 算进度。
 * zoom：local（只取点+桥+1 跳）/ focus（点+桥+radius 跳核心 + 外围 1 跳上下文壳）/ global（核心投影到 L1/L2 全局锚点）。
 */
export function lassoFocusSurface(rootDir, { points = [], zoom = 'focus', radius = 1, verifiedNodes = [], dataDir = null } = {}) {
  const root = path.resolve(rootDir ?? '.'); const z = ['local', 'focus', 'global'].includes(zoom) ? zoom : 'focus';
  const r = z === 'local' ? 1 : Math.min(3, Math.max(1, Math.floor(Number(radius)) || 1));
  const list = (v) => (Array.isArray(v) ? [...new Set(v.map(norm).filter(Boolean))] : []);
  const pyr = buildMultiscalePyramid(root); const x = idxOf(pyr); const g = scanAllMovableNodes(root); const kindOf = new Map(g.nodes.map((n) => [n.id, n.kind]));
  const asked = list(points); const known = asked.filter((p) => x.adj.has(p)); const seeds = known.slice(0, LASSO_SEED_CAP); const droppedPoints = known.slice(LASSO_SEED_CAP); const unknownPoints = asked.filter((p) => !x.adj.has(p));
  const empty = { ok: false, readOnly: true, rootDir: root, zoom: z, radius: r, points: seeds, unknownPoints, lassoNodes: [], connectingBridges: [], contextShell: [], globalAnchorHubs: [], redFlags: [], pauseCheckpoints: [], surfaceProgress: null };
  if (!seeds.length) return { ...empty, error: asked.length ? `points 全部不在蛛网内: ${asked.join(', ')}` : 'points 不能为空', summary: '没有可圈的有效点' };
  const connectingBridges = []; const bridgeNodes = new Set();
  for (let i = 0; i < seeds.length; i++) for (let j = i + 1; j < seeds.length; j++) {
    const nav = navigateSmallToLarge(pyr, seeds[i], seeds[j]);
    if (nav.ok) { connectingBridges.push({ from: seeds[i], to: seeds[j], path: nav.vCyclePath, hops: nav.vCycleHops, flatBfsHops: nav.flatBfsHops, highPointsVisited: nav.highPointsVisited }); for (const n of nav.vCyclePath) if (!seeds.includes(n)) bridgeNodes.add(n); }
    else connectingBridges.push({ from: seeds[i], to: seeds[j], path: [], hops: null, flatBfsHops: null, highPointsVisited: [], error: nav.error });
  }
  const base = [...seeds, ...[...bridgeNodes].sort()].slice(0, LASSO_CORE_CAP); const baseSet = new Set(base); const bridgeTrimmed = bridgeNodes.size + seeds.length > LASSO_CORE_CAP; for (const n of [...bridgeNodes]) if (!baseSet.has(n)) bridgeNodes.delete(n); const ring = lassoExpand(x.adj, base, r, LASSO_CORE_CAP - base.length);
  const coreIds = [...base, ...ring].slice(0, LASSO_CORE_CAP); const coreSet = new Set(coreIds);
  const contextShell = z === 'focus' ? lassoExpand(x.adj, coreIds, 1, LASSO_SHELL_CAP).filter((n) => !coreSet.has(n)) : [];
  const lassoNodes = coreIds.map((id) => ({ id, kind: kindOf.get(id), layer: membraneLayerOf(id, kindOf.get(id)), role: seeds.includes(id) ? 'seed' : bridgeNodes.has(id) ? 'bridge' : 'ring' }));
  let globalAnchorHubs = [];
  if (z === 'global') { const m = new Map(); for (const id of coreIds) for (const [tier, b] of [['L2', x.nearL2], ['L1', x.nearL1]]) if (b.dist.has(id)) { const a = b.src.get(id); const e = m.get(a) ?? { id: a, tier: x.lmSet.has(a) ? 'L2' : 'L1', kind: kindOf.get(a), covers: 0, minHops: Infinity }; e.covers++; e.minHops = Math.min(e.minHops, b.dist.get(id)); m.set(a, e); } globalAnchorHubs = [...m.values()].sort((a, b) => b.covers - a.covers || a.id.localeCompare(b.id)); }
  const { flags, tensionError, momentumError } = lassoRedFlags(root, coreIds, kindOf, x.adj, dataDir);
  const verified = new Set(list(verifiedNodes)); const redFlags = flags.map((f) => ({ ...f, cleared: verified.has(f.node) }));
  const seenPause = new Set(); const pauseCheckpoints = [];
  for (const f of redFlags) if ((f.severity === 'critical' || f.severity === 'high') && !f.cleared && !seenPause.has(f.node)) { seenPause.add(f.node); pauseCheckpoints.push({ atNode: f.node, kind: f.kind, severity: f.severity, whyPause: f.reasons.join('；'), requiredCheckBeforeResume: `先用 POST /api/topology/adjust 看 ${f.node} 的 1 跳牵连，跑其绑定测试取基线，核对完把它放进 verifiedNodes 再继续` }); }
  const redNodes = [...new Set(redFlags.map((f) => f.node))]; const clearedNodes = redNodes.filter((n) => verified.has(n)); const verifiedCount = coreIds.filter((n) => verified.has(n)).length;
  const nextRedFlag = redFlags.find((f) => !f.cleared) ?? null;
  const surfaceProgress = { totalInLasso: coreIds.length, verifiedCount, redFlagCount: redNodes.length, clearedRedFlags: clearedNodes.length, remainingRedFlags: redNodes.length - clearedNodes.length, progressRatio: coreIds.length ? Math.round((verifiedCount / coreIds.length) * 1000) / 1000 : 0, shouldPause: pauseCheckpoints.length > 0, nextRedFlag };
  const summary = `${z} 圈面：${seeds.length} 点 + ${bridgeNodes.size} 桥接 → 圈内 ${coreIds.length} 节点${contextShell.length ? `（上下文壳 ${contextShell.length}）` : ''}；红标 ${redNodes.length}，待暂停核对 ${pauseCheckpoints.length}，进度 ${surfaceProgress.progressRatio}`;
  return { ok: true, readOnly: true, rootDir: root, zoom: z, radius: r, points: seeds, unknownPoints, lassoNodes, connectingBridges, contextShell, globalAnchorHubs, redFlags, pauseCheckpoints, surfaceProgress, tensionError, momentumError, droppedPoints, bridgeTrimmed, summary };
}

// ───────── 维纪律（0D→1D→2D→3D）：1D 接触吹胀 + 2D 推迟格林函数因果光锥涟漪 + 3D 测试墙泄漏点（只读不写盘）─────────
const RIPPLE_EXPORT_RE = /export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)|export\s*\{([^}]*)\}/g; const RIPPLE_IMPORT_RE = /import\s*\{([^}]*)\}\s*from\s*['"](\.{1,2}\/[^'"]+)['"]/g;
const RIPPLE_ENV_RE = /process\.env(?:\.([A-Z0-9_]{3,})\b|\[\s*['"]([A-Z0-9_]{3,})['"]\s*\])/g; const RIPPLE_STREAM_RE = /\b[A-Za-z0-9_\-]+\.(?:jsonl|sqlite)\b|\b(?:policy_snapshot|short_chains)\.json\b/g;
const RIPPLE_WRITE_RE = /\b(?:writeFileSync|appendFileSync|renameSync|unlinkSync|rmSync|writeJsonAtomic|createWriteStream|writeFile|appendFile)\s*\(/; const RIPPLE_CACHE_RE = /\bcache\b|Cache\b|new Map\(|\bTTL\b|_TTL/;
const RIPPLE_TEXT_KINDS = new Set(['code', 'ui', 'config', 'test', 'script', 'ci']);
const rippleExports = (t) => { const s = new Set(); for (const m of t.matchAll(RIPPLE_EXPORT_RE)) { if (m[1]) s.add(m[1]); else for (const p of m[2].split(',')) { const n = p.trim().split(/\s+as\s+/).pop().trim(); if (n) s.add(n); } } return s; };
const rippleOf = (t, re) => new Set([...t.matchAll(re)].map((m) => m[1] || m[2] || m[0]));
const rippleRead = (root, id, kind) => { if (!RIPPLE_TEXT_KINDS.has(kind)) return ''; try { return fs.readFileSync(path.join(root, id), 'utf8'); } catch { return ''; } };
const rippleResolve = (from, rel) => { const b = path.posix.normalize(path.posix.join(path.posix.dirname(from), rel)); return [b, `${b}.mjs`, `${b}/index.mjs`]; };
const rippleMissing = (a, ta, b, tb) => { // a 里 import { x } from b，但 b 没导出 x（b 有 export * 则不判）
  if (!tb || /export\s*\*/.test(tb)) return []; const ex = rippleExports(tb); const out = [];
  for (const m of ta.matchAll(RIPPLE_IMPORT_RE)) if (rippleResolve(a, m[2]).includes(b)) for (const p of m[1].split(',')) { const n = p.trim().split(/\s+as\s+/)[0].trim(); if (n && !ex.has(n)) out.push(`${a} 导入了 ${b} 未导出的 ${n}`); }
  return out;
};
const rippleWall = (root, id, nb, kindOf, tSelf) => {
  const kind = kindOf.get(nb); const tN = rippleRead(root, nb, kind); const dyn = /^(env|stream|route):/.test(nb);
  const inter = (a, b) => [...a].filter((v) => b.has(v)).sort(); const names = (ex, t) => [...ex].filter((n) => n.length >= 3 && new RegExp(`(?<![\\w$])${n.replace(/\$/g, '\\$')}(?![\\w$])`).test(t));
  const sharedExportsUsed = [...new Set([...names(rippleExports(tN), tSelf), ...names(rippleExports(tSelf), tN)])].sort();
  const sharedStreams = inter(rippleOf(tSelf, RIPPLE_STREAM_RE), rippleOf(tN, RIPPLE_STREAM_RE)); const sharedEnvs = inter(rippleOf(tSelf, RIPPLE_ENV_RE), rippleOf(tN, RIPPLE_ENV_RE));
  if (dyn && nb.startsWith('stream:') && tSelf.includes(nb.slice(7))) sharedStreams.push(nb); if (dyn && nb.startsWith('env:') && tSelf.includes(nb.slice(4))) sharedEnvs.push(nb);
  const mutability = { selfWritesDisk: RIPPLE_WRITE_RE.test(tSelf), neighborWritesDisk: RIPPLE_WRITE_RE.test(tN), selfHasCache: RIPPLE_CACHE_RE.test(tSelf), neighborHasCache: RIPPLE_CACHE_RE.test(tN) };
  const hints = [...rippleMissing(id, tSelf, nb, tN), ...rippleMissing(nb, tN, id, tSelf)];
  if (mutability.neighborWritesDisk && mutability.selfHasCache) hints.push(`${nb} 会写盘而 ${id} 带缓存：缓存可能读到旧值`);
  if (mutability.selfWritesDisk && mutability.neighborHasCache) hints.push(`${id} 会写盘而 ${nb} 带缓存：邻居缓存可能读到旧值`);
  if (mutability.selfWritesDisk && mutability.neighborWritesDisk && sharedStreams.length) hints.push(`双方都写盘且共享数据流 ${sharedStreams.join(', ')}：写冲突风险`);
  return { neighbor: nb, kind, layer: membraneLayerOf(nb, kind), sharedExportsUsed, sharedStreams, sharedEnvs, mutability, contractMismatchHints: hints };
};
/** 1D 接触吹胀：nodeId 的 1 跳接触邻居（≤maxContacts），逐条展开双方内部态切面。 */
export function unfoldContactWall(rootDir, nodeId, { maxContacts = 12 } = {}) {
  const root = path.resolve(rootDir ?? '.'); const id = norm(nodeId); const x = idxOf(buildMultiscalePyramid(root));
  if (!x.adj.has(id)) return { ok: false, error: 'NODE_NOT_FOUND', node: id };
  const kindOf = new Map(scanAllMovableNodes(root).nodes.map((n) => [n.id, n.kind])); const kind = kindOf.get(id); const tSelf = rippleRead(root, id, kind);
  const cap = Math.max(1, Math.floor(Number(maxContacts)) || 12); const contacts = [...x.adj.get(id)].sort();
  const unfoldedWalls = contacts.slice(0, cap).map((nb) => rippleWall(root, id, nb, kindOf, tSelf));
  return { ok: true, node: id, kind, layer: membraneLayerOf(id, kind), contactCount: contacts.length, unfoldedWalls };
}
function rippleCone(start, next, maxHops, decay, minAmp) { // BFS 逐圈传播，amplitude=decay^hop，低于 minAmp 自然截断
  const seen = new Map([[start, 0]]); let frontier = [start]; const out = [];
  for (let hop = 1; hop <= maxHops && frontier.length; hop++) {
    const amplitude = Math.round(decay ** hop * 1000) / 1000; if (amplitude < minAmp) break; const nf = [];
    for (const u of frontier) for (const v of next(u)) if (!seen.has(v)) { seen.set(v, hop); nf.push(v); }
    nf.sort(); for (const v of nf) out.push({ id: v, hop, amplitude }); frontier = nf;
  }
  return out;
}
function rippleCycles(out, start, allowed, cap = 20) { // 沿有向依赖边找回到 start 的闭环（长度 2..4）
  const found = []; const dfs = (path_) => {
    if (found.length >= cap) return; const u = path_.at(-1);
    for (const v of [...(out.get(u) ?? [])].sort()) { if (v === start && path_.length >= 2) { found.push([...path_]); if (found.length >= cap) return; } else if (path_.length < 4 && allowed.has(v) && !path_.includes(v)) dfs([...path_, v]); }
  }; dfs([start]);
  return found.map((p) => ({ path: [...p, start], length: p.length, bidirectional: p.length === 2 }));
}
/** 0D→1D→2D（推迟格林函数过去/未来光锥 + 环形回声）→3D（测试墙 vs 无遮挡泄漏点）。只读。 */
export function propagateCausalRipple(rootDir, nodeId, { maxHops = 3, decay = 0.65, minAmplitude = 0.15 } = {}) {
  const root = path.resolve(rootDir ?? '.'); const id = norm(nodeId); const pyr = buildMultiscalePyramid(root); const x = idxOf(pyr);
  if (!x.adj.has(id)) return { ok: false, error: 'NODE_NOT_FOUND', node: id };
  const hops = Math.min(8, Math.max(1, Math.floor(Number(maxHops)) || 3)); const dk = Number(decay) > 0 && Number(decay) < 1 ? Number(decay) : 0.65; const minAmp = Number.isFinite(Number(minAmplitude)) ? Number(minAmplitude) : 0.15;
  const g = scanAllMovableNodes(root); const kindOf = new Map(g.nodes.map((n) => [n.id, n.kind])); const isDyn = (n) => ['env', 'route', 'data_stream'].includes(kindOf.get(n));
  const outE = new Map(); const inE = new Map(); for (const e of g.edges) { if (!kindOf.has(e.from) || !kindOf.has(e.to)) continue; addTo(outE, e.from, e.to); addTo(inE, e.to, e.from); }
  const kind = kindOf.get(id); const lf = lassoRedFlags(root, [id], kindOf, x.adj, null); const frozen = movFrozen(root).has(id);
  const dim0 = { node: id, kind, layer: membraneLayerOf(id, kind), degree: x.adj.get(id).size, isFrozen: frozen, redFlags: lf.flags.map((f) => ({ kind: f.kind, severity: f.severity, reasons: f.reasons })) };
  const dim1 = unfoldContactWall(root, id);
  const pastNext = (u) => [...(outE.get(u) ?? [])].sort(); // 前因：我依赖/调用/读取的东西
  const futureNext = (u) => { const s = new Set(inE.get(u) ?? []); for (const d of outE.get(u) ?? []) if (isDyn(d)) for (const w of inE.get(d) ?? []) if (w !== u) s.add(w); return [...s].sort(); }; // 后果：依赖我的 + 经共享 env/stream/route 间接牵连的
  const pastCone = rippleCone(id, pastNext, hops, dk, minAmp).map((n) => ({ ...n, kind: kindOf.get(n.id) })); const futureCone = rippleCone(id, futureNext, hops, dk, minAmp).map((n) => ({ ...n, kind: kindOf.get(n.id) }));
  const inFuture = new Set([id, ...futureCone.map((n) => n.id)]); const echoCycles = rippleCycles(outE, id, inFuture);
  const longRangeTargets = []; for (const lm of x.lmIds) if (lm !== id && !inFuture.has(lm)) { const nav = navigateSmallToLarge(pyr, id, lm); if (nav.ok) longRangeTargets.push({ id: lm, kind: kindOf.get(lm), vCycleHops: nav.vCycleHops, flatBfsHops: nav.flatBfsHops, viaHighPoints: nav.highPointsVisited }); }
  longRangeTargets.sort((a, b) => b.vCycleHops - a.vCycleHops || a.id.localeCompare(b.id));
  const boundTests = (n) => [...(x.adj.get(n) ?? [])].filter((t) => kindOf.get(t) === 'test').sort(); const codeCone = futureCone.filter((n) => n.kind === 'code' && n.amplitude >= minAmp);
  const shielded = codeCone.filter((n) => boundTests(n.id).length).map((n) => ({ ...n, boundTests: boundTests(n.id) })); const unshieldedLeaks = codeCone.filter((n) => !boundTests(n.id).length);
  const testSet = new Set([...shielded.flatMap((n) => n.boundTests), ...(kind === 'code' ? boundTests(id) : [])]);
  const dim3 = { shieldedCount: shielded.length, shieldedByTests: shielded, unshieldedLeaks, deterministicBoundarySize: codeCone.length + testSet.size, readyToEdit: !frozen && unshieldedLeaks.length === 0 };
  return { ok: true, readOnly: true, node: id, params: { maxHops: hops, decay: dk, minAmplitude: minAmp }, dim0, dim1, dim2: { pastCone, futureCone, longRangeTargets: longRangeTargets.slice(0, 8), echoCycles }, dim3, summary: `${id}：过去光锥 ${pastCone.length} / 未来光锥 ${futureCone.length} / 回声环 ${echoCycles.length} / 测试墙内 ${shielded.length} / 无遮挡泄漏点 ${unshieldedLeaks.length}${frozen ? '（冻结文件，需受控流程）' : ''}` };
}
const addTo = (m, k, v) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(v); };

// ───────── 全子自治多步边界包络：整体局部可拆出 + 独立意志 + 未走走廊 + 咽喉点（只读不写盘）─────────
const HOLON_CLOSURE_MAX = 6; const HOLON_HUB_DEGREE = 8; const HOLON_CHOKE_CANDIDATES = 40;
const holonReach = (adj, start, hops, banned = null) => { // 多源有界 BFS，可屏蔽 banned 节点；返回 id -> hop
  const dist = new Map([[start, 0]]); let frontier = [start];
  for (let h = 1; h <= hops && frontier.length; h++) { const nf = []; for (const u of frontier) for (const v of adj.get(u) ?? []) if (v !== banned && !dist.has(v)) { dist.set(v, h); nf.push(v); } frontier = nf; }
  return dist;
};
/** 全子自治包络：localAutonomy（独立意志）+ detachableClosure（可拆闭包）+ multiStepEnvelope（1..horizon 环 / 未走走廊 / 咽喉点）。只读。 */
export function computeHolonEnvelope(rootDir, nodeId, { horizon = 3, executedNodes = [] } = {}) {
  const root = path.resolve(rootDir ?? '.'); const id = norm(nodeId); const x = idxOf(buildMultiscalePyramid(root));
  if (!x.adj.has(id)) return { ok: false, error: 'NODE_NOT_FOUND', node: id };
  const hz = Math.min(6, Math.max(1, Math.floor(Number(horizon)) || 3)); const done = new Set((Array.isArray(executedNodes) ? executedNodes : []).map(norm).filter(Boolean));
  const g = scanAllMovableNodes(root); const kindOf = new Map(g.nodes.map((n) => [n.id, n.kind])); const kind = kindOf.get(id);
  const imports = new Map(); for (const e of g.edges) if (e.kind === 'import' && kindOf.get(e.from) === 'code' && kindOf.get(e.to) === 'code') { if (!imports.has(e.from)) imports.set(e.from, new Set()); imports.get(e.from).add(e.to); }
  const closureOf = (start) => { const seen = new Set([start]); const q = [start]; for (let i = 0; i < q.length; i++) for (const v of imports.get(q[i]) ?? []) if (!seen.has(v)) { seen.add(v); q.push(v); } return [...seen].sort(); };
  const deps = [...(imports.get(id) ?? [])].sort(); const boundTests = [...x.adj.get(id)].filter((t) => kindOf.get(t) === 'test').sort();
  const lightDeps = deps.every((d) => closureOf(d).length <= 3);
  const autonomyLevel = deps.length === 0 ? 'STANDALONE_HOLON' : deps.length <= 3 && lightDeps ? 'SEMI_AUTONOMOUS' : 'COUPLED_NODE';
  const localAutonomy = { internalDepCount: deps.length, internalDeps: deps, zeroRelativeDeps: deps.length === 0, inPureCore: id.startsWith('core/'), hasOwnTest: boundTests.length > 0, boundTests, autonomyLevel };
  const requiredFiles = closureOf(id); const detachableClosure = { requiredFiles, closureSize: requiredFiles.length, cleanlyDetachable: requiredFiles.length <= HOLON_CLOSURE_MAX };
  const dist = holonReach(x.adj, id, hz); const frozen = movFrozen(root); const deg = (n) => x.adj.get(n)?.size ?? 0;
  const rings = []; for (let h = 1; h <= hz; h++) { const ids = [...dist].filter(([, d]) => d === h).map(([n]) => n).sort(); if (!ids.length) break; const byKind = {}; for (const n of ids) byKind[kindOf.get(n)] = (byKind[kindOf.get(n)] ?? 0) + 1; rings.push({ hop: h, nodeCount: ids.length, kindCount: Object.keys(byKind).length, byKind }); }
  const reach = [...dist].filter(([, d]) => d >= 1).map(([n, d]) => ({ id: n, hop: d }));
  const untakenCorridors = reach.filter((r) => !done.has(r.id) && !frozen.has(r.id)).map((r) => { const nk = new Set([...x.adj.get(r.id)].map((v) => kindOf.get(v))); return { id: r.id, kind: kindOf.get(r.id), hop: r.hop, degree: deg(r.id), crossKindCoverage: nk.size, freedom: deg(r.id) * (1 + nk.size) }; })
    .sort((a, b) => b.freedom - a.freedom || a.id.localeCompare(b.id)).slice(0, 8);
  const cand = reach.filter((r) => r.hop < hz).map((r) => { const reasons = []; if (frozen.has(r.id)) reasons.push('FROZEN_FILE'); if (deg(r.id) >= HOLON_HUB_DEGREE) reasons.push('HIGH_COUPLING'); if (kindOf.get(r.id) === 'code' && ![...x.adj.get(r.id)].some((t) => kindOf.get(t) === 'test')) reasons.push('NO_TEST'); return { ...r, reasons }; })
    .filter((r) => r.reasons.length).sort((a, b) => deg(b.id) - deg(a.id) || a.id.localeCompare(b.id)).slice(0, HOLON_CHOKE_CANDIDATES);
  const chokePoints = cand.map((r) => { const without = holonReach(x.adj, id, hz, r.id); const lost = [...dist.keys()].filter((n) => n !== r.id && !without.has(n)).length; return { id: r.id, kind: kindOf.get(r.id), hop: r.hop, reasons: r.reasons, blocksNodes: lost, advice: `守住或绕开 ${r.id}：它是 ${lost} 个更远节点的必经点（${r.reasons.join('+')}）` }; })
    .filter((c) => c.blocksNodes > 0).sort((a, b) => b.blocksNodes - a.blocksNodes || a.id.localeCompare(b.id)).slice(0, 8);
  const multiStepEnvelope = { horizon: hz, rings, untakenCorridors, chokePoints };
  const summary = `${id}：${autonomyLevel}（仓内依赖 ${deps.length}）；拆出闭包 ${requiredFiles.length} 文件${detachableClosure.cleanlyDetachable ? '，可干净拆出' : '，需带闭包拆出'}；${rings.length} 环可达，未走走廊 ${untakenCorridors.length}，咽喉点 ${chokePoints.length}`;
  return { ok: true, readOnly: true, node: id, kind, layer: membraneLayerOf(id, kind), localAutonomy, detachableClosure, multiStepEnvelope, summary };
}
