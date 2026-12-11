// cage-app/multidim_correspondence.mjs — 多维分层语义 × 形状对照（纯只读，不写盘，零依赖）
// 语言部分对照（分部件 MaxSim 晚交互）× 形状部分对照（子形状包含/同构 + 蛛网拓扑特征）× 拓扑邻近，再按 out/bucket/in 分桶放大缩小。
import fs from 'node:fs';
import path from 'node:path';
import { expandTokens, bm25Score, decomposeLanguageParts, SEMANTIC_MIN_SCORE } from './semantic_rank.mjs';
import { computeShapeSimilarity, extractRepoShapes, bucketShapesByZoom } from './shape_search_engine.mjs';
import { scanAllMovableNodes, membraneLayerOf } from './topology_fiber.mjs';
import { noteFault } from '../core/safe_io.mjs';

const r4 = (n) => Math.round(n * 1e4) / 1e4; const clamp01 = (n) => Math.min(1, Math.max(0, Number(n) || 0));
const degreeBucket = (d) => (d >= 8 ? 'hub' : d >= 3 ? 'mid' : 'leaf');
const PART_NORM_MIN = 0.3; const TENSION_GAP = 0.5;

/** 节点的可检索描述：路径 + 种类 + 导出名 + 路由 + 首行注释；动态节点（env/route/stream）只用 id。 */
function describe(root, id, kind) {
  if (/^(env|route|stream):/.test(id)) return id;
  let src = ''; try { src = fs.readFileSync(path.join(root, id), 'utf8').slice(0, 48000); } catch (e) { noteFault(`correspondence.read:${id}`, e, null); }
  const names = [...src.matchAll(/^\s*export\s+(?:async\s+)?(?:function\*?|const|class)\s+([A-Za-z0-9_$]+)/gm)].map((m) => m[1]).slice(0, 40);
  const routes = [...new Set(src.match(/\/api\/[A-Za-z0-9_\-./:]*[A-Za-z0-9_]/g) ?? [])].slice(0, 20);
  return `${id} ${kind} ${names.join(' ')} ${routes.join(' ')} ${(src.match(/^\s*(?:\/\/|\/\*\*?|#)\s*(.{4,160})/m) ?? [])[1] ?? ''}`;
}

/**
 * @param {string} rootDir
 * @param {{query?:string,targetShape?:{features?:string[],vector?:object},zoom?:'out'|'bucket'|'in',bucketBy?:'kind'|'layer'|'directory',topK?:number}} opts
 */
export function alignMultiDimCorrespondence(rootDir, { query = '', targetShape = {}, zoom = 'bucket', bucketBy = 'kind', topK = 10 } = {}) {
  const root = path.resolve(String(rootDir ?? '.'));
  const dec = decomposeLanguageParts(query); const parts = dec.clauses;
  const ts = targetShape && typeof targetShape === 'object' ? targetShape : {};
  const tFeat = (Array.isArray(ts.features) ? ts.features : ts.features instanceof Set ? [...ts.features] : []).map(String);
  const tVec = ts.vector && typeof ts.vector === 'object' ? ts.vector : {};
  const shapeOn = tFeat.length > 0 || Object.keys(tVec).length > 0; const lingOn = parts.length > 0;
  const k = Math.min(50, Math.max(1, Math.floor(Number(topK)) || 10));
  if (!lingOn && !shapeOn) return { ok: false, readOnly: true, error: 'query 与 targetShape 至少提供一个', queryParts: [], buckets: [], emptyBuckets: [], topMatches: [], tensions: [] };
  const g = scanAllMovableNodes(root); const adj = new Map(g.nodes.map((n) => [n.id, new Set()]));
  for (const e of g.edges) if (adj.has(e.from) && adj.has(e.to)) { adj.get(e.from).add(e.to); adj.get(e.to).add(e.from); }
  const repo = shapeOn ? new Map(extractRepoShapes({ rootDir: root }).map((s) => [s.file, s])) : new Map();
  const rows = g.nodes.map((n) => {
    const layer = membraneLayerOf(n.id, n.kind); const deg = adj.get(n.id).size; const rs = repo.get(n.id);
    return { id: n.id, kind: n.kind, layer, degree: deg, doc: lingOn ? describe(root, n.id, n.kind) : '', shape: { features: [`kind:${n.kind}`, `layer:${layer}`, `degree:${degreeBucket(deg)}`, ...(rs?.features ?? [])], vector: rs?.vector ?? {} } };
  });
  // 第 1 层：语言部分对照。每个子句对全部节点打 BM25，按子句内最高分归一；原始分低于 SEMANTIC_MIN_SCORE 或归一分低于 0.3 一律记 0（防假对齐）
  const docs = rows.map((r) => r.doc);
  const partScores = parts.map((p) => { const raw = bm25Score(p.text, docs); const mx = raw.reduce((a, b) => Math.max(a, b), 0); return raw.map((s) => (mx > 0 && s >= SEMANTIC_MIN_SCORE && s / mx >= PART_NORM_MIN ? r4(s / mx) : 0)); });
  for (const [i, r] of rows.entries()) {
    const hits = parts.map((p, j) => ({ part: p.text, role: p.role, score: partScores[j][i], matched: partScores[j][i] > 0 }));
    const docToks = new Set(expandTokens(r.doc));
    r.ling = lingOn ? r4(hits.reduce((a, h) => a + h.score, 0) / hits.length) : null;
    r.linguisticLayer = { score: r.ling, matchedParts: hits.filter((h) => h.matched).map((h) => h.part), unmatchedParts: hits.filter((h) => !h.matched).map((h) => h.part) };
    r.clauseHits = hits.map((h, j) => ({ ...h, hitTokens: h.matched ? expandTokens(parts[j].text).filter((t) => docToks.has(t)).slice(0, 12) : [] }));
    // 第 2 层：形状部分对照
    if (shapeOn) {
      const have = new Set(r.shape.features); const sub = clamp01(computeShapeSimilarity({ features: tFeat, vector: tVec }, r.shape, 'sub')); const eq = clamp01(computeShapeSimilarity({ features: tFeat, vector: tVec }, r.shape, 'eq'));
      r.shp = r4(0.7 * sub + 0.3 * eq);
      r.shapeLayer = { score: r.shp, simSub: r4(sub), simEq: r4(eq), degreeBucket: degreeBucket(r.degree), matchedFeatures: tFeat.filter((f) => have.has(f)), missingFeatures: tFeat.filter((f) => !have.has(f)) };
    } else { r.shp = null; r.shapeLayer = null; }
    const dims = [r.ling, r.shp].filter((x) => x !== null); r.primary = dims.reduce((a, b) => a + b, 0) / dims.length;
  }
  // 第 3 层：拓扑邻近（到前 3 个主锚点的跳数，≤2 跳）+ 几何平均融合（任一维接近 0 都拖低总分，不被另一维高分掩盖）
  const hop = new Map(); let frontier = rows.filter((r) => r.primary > 0).sort((a, b) => b.primary - a.primary || a.id.localeCompare(b.id)).slice(0, 3).map((r) => r.id);
  for (const id of frontier) hop.set(id, 0);
  for (let h = 1; h <= 2; h++) { const next = []; for (const u of frontier) for (const v of adj.get(u)) if (!hop.has(v)) { hop.set(v, h); next.push(v); } frontier = next; }
  for (const r of rows) {
    r.topo = hop.has(r.id) ? r4(1 / (1 + hop.get(r.id))) : 0.05;
    const dims = [r.ling, r.shp, r.topo].filter((x) => x !== null); r.score = r4(Math.pow(dims.reduce((a, x) => a * Math.max(x, 0.01), 1), 1 / dims.length));
    r.relevant = r.primary > 0; r.tension = lingOn && shapeOn && Math.abs(r.ling - r.shp) > TENSION_GAP ? (r.ling > r.shp ? 'LEXICAL_WITHOUT_SHAPE' : 'SHAPE_WITHOUT_LEXICAL') : null;
  }
  // 第 4 层：分桶放大缩小（score=0 的节点只用来确定桶全集 → emptyBuckets 盲区）
  const z = ['out', 'bucket', 'in'].includes(zoom) ? zoom : 'bucket';
  const b = bucketShapesByZoom(rows.map((r) => ({ id: r.id, kind: r.kind, layer: r.layer, score: r.relevant ? r.score : 0 })), { zoom: z, bucketBy, topK: k });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const topMatches = b.topMatches.map(({ id }) => {
    const r = byId.get(id); const base = { id, kind: r.kind, layer: r.layer, linguisticScore: r.ling, shapeScore: r.shp, topologyProximity: r.topo, correspondenceScore: r.score, correspondenceTension: r.tension, linguisticLayer: r.linguisticLayer, shapeLayer: r.shapeLayer };
    if (z !== 'in') return base;
    const neighbors = [...adj.get(id)].sort().slice(0, 8).map((n) => ({ id: n, kind: byId.get(n).kind })); const tests = neighbors.filter((n) => n.kind === 'test').map((n) => `node --test ${n.id}`);
    return { ...base, clauseHits: r.clauseHits, neighbors, verifyAdvice: tests.length ? tests : [`POST /api/topology/adjust {"node":"${id}"} 看 1 跳牵连，再补/跑绑定测试`] };
  });
  const tensions = rows.filter((r) => r.relevant && r.tension).sort((a, c) => c.score - a.score || a.id.localeCompare(c.id)).slice(0, 20).map((r) => ({ id: r.id, tension: r.tension, linguisticScore: r.ling, shapeScore: r.shp }));
  return { ok: true, readOnly: true, rootDir: root, zoom: z, bucketBy: b.bucketBy, scanned: rows.length, queryParts: parts, languageParts: { actions: dec.actions, targets: dec.targets, constraints: dec.constraints }, buckets: b.buckets, emptyBuckets: b.emptyBuckets, coverage: b.coverage, topMatches, tensions };
}
