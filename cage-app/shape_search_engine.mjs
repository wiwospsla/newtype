// cage-app/shape_search_engine.mjs — 全项目级好视图形状查找（零依赖 · 只读）
// Sim_eq  = 1 - max(|F_Q Δ F_B| / max(1, |F_Q ∪ F_B|), d_D)      找同构模块
// Sim_sub = 1 - max(|F_Q \ F_B| / max(1, |F_Q|), d_J)            搜同类坑（目标多出无关特征不稀释）
// d_K = max_{j∈K} |v_Qj - v_Bj|（K 为空取 0）；J = 查询向量里指定的坐标子集，D = 两边坐标并集（缺失按 0）
import fs from 'node:fs';
import path from 'node:path';
import { noteFault } from '../core/safe_io.mjs';

const toSet = (x) => new Set(Array.isArray(x) ? x : x instanceof Set ? [...x] : []);
const clamp01 = (n) => Math.min(1, Math.max(0, Number(n) || 0));
const dist = (keys, a, b) => { let m = 0; for (const k of keys) m = Math.max(m, Math.abs(clamp01(a?.[k]) - clamp01(b?.[k]))); return m; };

/** shape = { features: string[]|Set, vector: {坐标: 0..1} } */
export function computeShapeSimilarity(queryShape = {}, targetShape = {}, mode = 'sub') {
  const FQ = toSet(queryShape?.features); const FB = toSet(targetShape?.features);
  const vQ = queryShape?.vector || {}; const vB = targetShape?.vector || {};
  if (mode === 'eq') {
    let sym = 0; for (const f of FQ) if (!FB.has(f)) sym += 1; for (const f of FB) if (!FQ.has(f)) sym += 1;
    const union = new Set([...FQ, ...FB]).size;
    const dD = dist(new Set([...Object.keys(vQ), ...Object.keys(vB)]), vQ, vB);
    return 1 - Math.max(sym / Math.max(1, union), dD);
  }
  let diff = 0; for (const f of FQ) if (!FB.has(f)) diff += 1;
  const dJ = dist(Object.keys(vQ), vQ, vB); // 模板指定的坐标子集 J = 查询向量声明的坐标
  return 1 - Math.max(diff / Math.max(1, FQ.size), dJ);
}

const SKIP_DIRS = new Set(['node_modules', '.git']);
function listMjs(dir) {
  const out = [];
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return noteFault(`shape.readdir:${dir}`, e, out); }
  for (const e of ents) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) out.push(...listMjs(path.join(dir, e.name))); } else if (e.isFile() && e.name.endsWith('.mjs')) out.push(path.join(dir, e.name));
  }
  return out;
}

const SRC_DIRS = ['core', 'cage-app', 'tools'];
const norm = (n, cap) => clamp01(n / cap);
const FULL_READ_RE = /readFileSync\s*\(/g;

function shapeOfSource(src, rel, importedBy) {
  const lines = src.split(/\r?\n/);
  const reads = (src.match(FULL_READ_RE) || []).length;
  const exportsN = (src.match(/^\s*export\s/gm) || []).length;
  const f = [];
  if (reads > 0) f.push('full_file_read');
  if (/\.jsonl/.test(src) && !/tailJsonl|openSync|createReadStream/.test(src)) f.push('jsonl_unindexed');
  if (/node:sqlite|DatabaseSync/.test(src)) f.push('uses_sqlite');
  if (/rollback|回滚|撤回|undo/i.test(src)) f.push('has_rollback');
  if (exportsN > 0 && !importedBy.has(rel)) f.push('zero_prod_callers');
  if (/\bfetch\s*\(/.test(src) && !/AbortSignal|signal\s*:|timeout/i.test(src)) f.push('no_timeout_fetch');
  if (/<html|text\/html|workspace_ui|panel\.html/i.test(src)) f.push('exports_ui');
  if (/noteFault/.test(src)) f.push('uses_note_fault');
  return { features: f, vector: { linesNorm: norm(lines.length, 2000), readCountNorm: norm(reads, 20), exportCountNorm: norm(exportsN, 40) }, lines: lines.length };
}

/** 扫描 core/ cage-app/ tools/ 全部 .mjs，提取真实形状。零生产调用方 = 没有任何其它 core/cage-app/tools 文件按文件名 import 它。 */
export function extractRepoShapes({ rootDir, dataDir } = {}) {
  void dataDir;
  const root = path.resolve(String(rootDir || '.'));
  const files = SRC_DIRS.flatMap((d) => listMjs(path.join(root, d)));
  const srcs = new Map();
  for (const file of files) {
    try { srcs.set(path.relative(root, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf8')); } catch (e) { noteFault(`shape.read:${file}`, e, null); }
  }
  const importedBy = new Set();
  for (const [rel, src] of srcs) {
    for (const m of src.matchAll(/from\s+['"](\.[^'"]+)['"]|import\s*\(\s*['"](\.[^'"]+)['"]/g)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1] || m[2]));
      importedBy.add(target.endsWith('.mjs') ? target : `${target}.mjs`);
      importedBy.add(target);
    }
  }
  return [...srcs].map(([rel, src]) => ({ file: rel, ...shapeOfSource(src, rel, importedBy) }));
}

export function searchProjectByShape({ rootDir, dataDir, queryFeatures = [], queryVector = {}, mode = 'sub', minScore = 0.5, limit = 30 } = {}) {
  const t0 = process.hrtime.bigint();
  const m = mode === 'eq' ? 'eq' : 'sub';
  const q = { features: queryFeatures, vector: queryVector && typeof queryVector === 'object' ? queryVector : {} };
  const shapes = extractRepoShapes({ rootDir, dataDir });
  const lim = Math.max(1, Math.floor(Number(limit)) || 30);
  const matches = shapes
    .map((s) => ({ file: s.file, score: computeShapeSimilarity(q, s, m), features: s.features, vector: s.vector, lines: s.lines }))
    .filter((x) => x.score >= Number(minScore))
    .sort((a, b) => b.score - a.score || a.file.localeCompare(b.file))
    .slice(0, lim);
  const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
  const want = [...toSet(queryFeatures)].join('、') || '（无特征）';
  const summary = matches.length
    ? `扫了 ${shapes.length} 个文件，${matches.length} 个文件符合「${want}」（${m === 'sub' ? '子形状包含，多出无关特征不扣分' : '整体等价'}），最像的是 ${matches[0].file}（相似度 ${matches[0].score.toFixed(2)}）。`
    : `扫了 ${shapes.length} 个文件，没有文件达到相似度 ${minScore}（查询：${want}）。`;
  return { ok: true, mode: m, scanned: shapes.length, matched: matches.length, elapsedMs, matches, summary };
}

// ───────── 分桶放大 / 缩小：对 { id|file, score, kind?, layer? } 列表按 kind / layer / directory 分桶（多维对照与形状搜索共享）─────────
const BUCKET_KEY = { kind: (x) => String(x.kind ?? 'unknown'), layer: (x) => String(x.layer ?? 'unknown'), directory: (x) => { const id = String(x.id ?? x.file ?? ''); const i = id.lastIndexOf('/'); return i < 0 ? '.' : id.slice(0, i); } };
const ZOOM_ITEMS = { out: 0, bucket: 3, in: 5 };
/** out=只给桶聚合分/代表锚点/覆盖率/空桶；bucket=每个非空桶前 3；in=每桶前 5 + 全局 topMatches。score<=0 的项只用来确定桶全集（空桶盲区），不进桶内排行。 */
export function bucketShapesByZoom(items, { zoom = 'bucket', bucketBy = 'kind', topK = 10 } = {}) {
  const z = Object.hasOwn(ZOOM_ITEMS, zoom) ? zoom : 'bucket'; const by = Object.hasOwn(BUCKET_KEY, bucketBy) ? bucketBy : 'kind';
  const k = Math.min(100, Math.max(1, Math.floor(Number(topK)) || 10)); const all = new Map();
  for (const it of Array.isArray(items) ? items : []) { const key = BUCKET_KEY[by](it); if (!all.has(key)) all.set(key, []); const s = Number(it.score); if (Number.isFinite(s) && s > 0) all.get(key).push({ ...it, score: s }); }
  const order = (a, b) => b.score - a.score || String(a.id ?? a.file).localeCompare(String(b.id ?? b.file));
  const buckets = []; const emptyBuckets = [];
  for (const [key, xs] of [...all].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!xs.length) { emptyBuckets.push(key); continue; }
    xs.sort(order); const top3 = xs.slice(0, 3); const slim = (x) => ({ id: x.id ?? x.file, score: x.score });
    buckets.push({ key, count: xs.length, aggregateScore: Math.round((top3.reduce((a, x) => a + x.score, 0) / top3.length) * 1e4) / 1e4, topAnchor: slim(xs[0]), ...(ZOOM_ITEMS[z] ? { items: xs.slice(0, ZOOM_ITEMS[z]).map(slim) } : {}) });
  }
  buckets.sort((a, b) => b.aggregateScore - a.aggregateScore || a.key.localeCompare(b.key));
  const topMatches = z === 'out' ? [] : [...all.values()].flat().sort(order).slice(0, k);
  return { zoom: z, bucketBy: by, buckets, emptyBuckets, coverage: all.size ? Math.round((buckets.length / all.size) * 1000) / 1000 : 0, topMatches };
}
