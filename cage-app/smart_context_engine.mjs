// cage-app/smart_context_engine.mjs — 统一认知调度器：任务个性化 PageRank 动态 Repo Map + 4 级证据覆盖率驱动渐进精读 + 真实 SHA-256 工具回执（零外部依赖，只读）
// 复用 topology_fiber.scanAllMovableNodes 的真实代码/路由/测试图；回执由本宿主 fs.readFileSync 真读后签发，可直接喂给 core/truth_grounding_gate 的 world.toolReceipts
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { scanAllMovableNodes, membraneLayerOf } from './topology_fiber.mjs';
import { createGoodViewOperatorsHub } from './goodview_operators_hub.mjs';

const DYNAMIC = new Set(['route', 'env', 'data_stream']);
const KIND_W = { code: 1, ui: 0.7, test: 0.6, config: 0.5, script: 0.5, rule_doc: 0.4 };
const FALLBACK_SEEDS = ['cage-app/proxy.mjs', 'cage-app/exoskeleton_routes.mjs', 'cage-app/governor_taskflow_studio.mjs'];
const RECEIPT_MAX_AGE_MS = 10 * 60 * 1000;
const estTokens = (s) => Math.ceil(String(s ?? '').length / 3);
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** 个性化 PageRank：重启概率只落在 seedIds 上（无种子则退化为均匀）；边按无向使用，让任务节点的调用方与被调用方都获得相关性。返回按分数降序的 [{ id, score }]。 */
export function computePersonalizedPageRank(nodes, edges, seedIds, { damping = 0.85, iterations = 15 } = {}) {
  const ids = (Array.isArray(nodes) ? nodes : []).map((n) => (typeof n === 'string' ? n : n?.id)).filter(Boolean); const n = ids.length; if (!n) return [];
  const idx = new Map(ids.map((id, i) => [id, i])); const adj = ids.map(() => new Set());
  for (const e of Array.isArray(edges) ? edges : []) { const a = idx.get(e?.from); const b = idx.get(e?.to); if (a !== undefined && b !== undefined && a !== b) { adj[a].add(b); adj[b].add(a); } }
  const seeds = [...new Set((Array.isArray(seedIds) ? seedIds : []).filter((s) => idx.has(s)))];
  const p = new Float64Array(n); if (seeds.length) for (const s of seeds) p[idx.get(s)] = 1 / seeds.length; else p.fill(1 / n);
  let r = Float64Array.from(p); const d = Math.min(0.99, Math.max(0, Number(damping) || 0.85));
  for (let it = 0; it < Math.max(1, Math.min(100, Number(iterations) || 15)); it += 1) {
    const next = new Float64Array(n); let dangling = 0;
    for (let i = 0; i < n; i += 1) { if (!adj[i].size) { dangling += r[i]; continue; } const share = r[i] / adj[i].size; for (const j of adj[i]) next[j] += share; }
    for (let i = 0; i < n; i += 1) next[i] = (1 - d) * p[i] + d * (next[i] + dangling * p[i]);
    r = next;
  }
  return ids.map((id, i) => ({ id, score: r[i] })).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
}

const tokensOf = (task) => [...new Set((String(task).match(/[A-Za-z][A-Za-z0-9_]{2,}/g) ?? []).flatMap((w) => { const lw = w.toLowerCase(); return [lw, ...lw.split('_').filter((x) => x.length > 2)]; }))].slice(0, 40);

export function gatherContext({ task = '', rootDir, dataDir = null, tokenBudget = 6000, maxRounds = 3, routeList = [], taskId = null } = {}) {
  const root = path.resolve(rootDir ?? '.'); const text = String(task ?? '').slice(0, 16384); const budget = Math.max(200, Number(tokenBudget) || 6000);
  const gaps = []; const toolReceipts = []; const excerpts = []; const levelsRead = []; const tid = taskId ?? `ctx-${sha256(text).slice(0, 12)}`;
  const graph = scanAllMovableNodes(root); const nodes = graph.nodes.filter((x) => !DYNAMIC.has(x.kind)); const kindOf = new Map(nodes.map((x) => [x.id, x.kind]));
  const fileText = new Map(); const read = (f) => { if (fileText.has(f)) return fileText.get(f); let t = null; try { t = fs.readFileSync(path.join(root, f), 'utf8'); } catch { t = null; } fileText.set(f, t); return t; };
  const receipted = new Set(); const receipt = (f) => { const t = read(f); if (t === null) return false; if (!receipted.has(f)) { receipted.add(f); toolReceipts.push({ taskId: tid, receiptId: `${tid}:${toolReceipts.length}`, tool: 'fs.readFileSync', target: f, claim: `read ${f}`, observedAt: Date.now(), maxAgeMs: RECEIPT_MAX_AGE_MS, digest: sha256(t), result: 'ok', verifiedByHost: true }); } return true; };
  // 1) 任务种子：路径 / 文件名词干 / export 符号命中真实节点；零命中回退高频入口并记缺口
  const pathHits = new Set((text.match(/[\w./-]+\.(?:mjs|json|html|md|cmd|yaml)\b/g) ?? []).map((m) => m.replace(/^\.\//, '')));
  const tokens = tokensOf(text); const hit = new Map();
  for (const x of nodes) {
    const low = x.id.toLowerCase(); let h = 0;
    for (const ph of pathHits) if (x.id === ph || x.id.endsWith(`/${ph}`)) h += 5;
    for (const t of tokens) if (low.includes(t)) h += t.includes('_') || t.length > 6 ? 2 : 1;
    if (x.kind === 'code' && tokens.length) { const body = read(x.id) ?? ''; for (const m of body.matchAll(/export\s+(?:async\s+)?(?:function\*?|const|class)\s+([A-Za-z_$][\w$]*)/g)) if (tokens.some((t) => m[1].toLowerCase() === t)) h += 2; }
    if (h > 0) hit.set(x.id, h);
  }
  let seedIds = [...hit.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([id]) => id);
  if (!seedIds.length) { seedIds = FALLBACK_SEEDS.filter((f) => kindOf.has(f)); gaps.push({ code: 'NO_SEED_HIT', detail: '任务里没有命中任何真实文件/符号，已回退高频入口文件' }); }
  // 2) 个性化 PageRank 排序（按节点类型加权：业务代码压过测试/文档）
  const ranked = computePersonalizedPageRank(nodes, graph.edges, seedIds).map((r) => ({ ...r, score: r.score * (KIND_W[kindOf.get(r.id)] ?? 0.3) })).sort((a, b) => b.score - a.score);
  const fileRank = ranked.filter((r) => ['code', 'test'].includes(kindOf.get(r.id)));
  const importersOf = (f) => graph.edges.filter((e) => e.to === f && e.kind === 'import').map((e) => e.from); const importsOf = (f) => graph.edges.filter((e) => e.from === f && e.kind === 'import').map((e) => e.to);
  // 3) 4 级渐进精读，每轮只读下一档，受 tokenBudget 约束
  const repoMap = ranked.slice(0, 15).map((r) => ({ id: r.id, kind: kindOf.get(r.id), score: Number(r.score.toFixed(6)), seed: seedIds.includes(r.id) }));
  const stages = [
    ['L0', () => repoMap.length > 0],
    ['L1', () => { let any = false; for (const r of fileRank.filter((x) => kindOf.get(x.id) === 'code').slice(0, 8)) { if (!receipt(r.id)) continue; const sig = [...read(r.id).matchAll(/^export\s[^\r\n{=]{0,140}/gm)].slice(0, 10).map((m) => m[0].trim()); excerpts.push({ level: 'L1', file: r.id, exports: sig, importedBy: importersOf(r.id).slice(0, 5), imports: importsOf(r.id).slice(0, 5) }); any = true; } return any; }],
    ['L2', () => { let any = false; for (const r of fileRank.filter((x) => kindOf.get(x.id) === 'code').slice(0, 4)) { if (!receipt(r.id)) continue; const lines = read(r.id).split(/\r?\n/); let at = lines.findIndex((l) => tokens.some((t) => l.toLowerCase().includes(t)) && /\S/.test(l)); if (at < 0) at = lines.findIndex((l) => /^export\s/.test(l)); at = Math.max(0, at); const from = Math.max(0, at - 2); const to = Math.min(lines.length, from + 14); excerpts.push({ level: 'L2', file: r.id, lines: [from + 1, to], code: lines.slice(from, to).map((l) => l.slice(0, 160)).join('\n') }); any = true; } return any; }],
    ['L3', () => { let any = false; const core = fileRank.filter((x) => kindOf.get(x.id) === 'code').slice(0, 4).map((x) => x.id); const tests = new Set(); const callers = new Set();
      for (const c of core) { for (const f of importersOf(c)) (kindOf.get(f) === 'test' ? tests : callers).add(f); }
      for (const t of [...tests].slice(0, 4)) if (receipt(t)) { excerpts.push({ level: 'L3', file: t, relation: 'related_test', testNames: [...read(t).matchAll(/\btest\(\s*['"`]([^'"`]{1,100})/g)].slice(0, 5).map((m) => m[1]) }); any = true; }
      for (const f of [...callers].filter((x) => !core.includes(x)).slice(0, 4)) if (receipt(f)) { excerpts.push({ level: 'L3', file: f, relation: 'direct_caller' }); any = true; }
      if (!tests.size && core.length) gaps.push({ code: 'NO_RELATED_TEST', detail: `核心文件 ${core.slice(0, 2).join('、')} 没找到直接引用它的测试` }); return any; }],
  ];
  const measure = () => estTokens(JSON.stringify({ repoMap, excerpts, toolReceipts, gaps }));
  let stopReason = 'MAX_ROUNDS'; let idle = 0; const rounds = Math.max(1, Math.min(4, Number(maxRounds) || 3)); const plan = [['L0', 'L1'], ['L2'], ['L3']];
  for (let round = 0; round < rounds; round += 1) {
    let gained = false;
    for (const [name, run] of stages.filter(([n]) => (plan[round] ?? [stages[Math.min(round, 3)][0]]).includes(n))) { const before = [excerpts.length, toolReceipts.length]; if (run()) { gained = true; if (!levelsRead.includes(name)) levelsRead.push(name); } if (measure() > budget) { excerpts.length = before[0]; toolReceipts.length = before[1]; levelsRead.splice(levelsRead.indexOf(name), 1); stopReason = 'BUDGET_EXHAUSTED'; break; } }
    if (stopReason === 'BUDGET_EXHAUSTED') break;
    idle = gained ? 0 : idle + 1; if (idle >= 2) { stopReason = 'NO_NEW_EVIDENCE_2_ROUNDS'; break; }
    if (levelsRead.length === 4) { stopReason = 'ALL_LEVELS_READ'; break; }
  }
  while (measure() > budget && excerpts.length) { excerpts.pop(); const keep = new Set(excerpts.map((x) => x.file)); toolReceipts.splice(0, toolReceipts.length, ...toolReceipts.filter((r) => keep.has(r.target))); stopReason = 'BUDGET_EXHAUSTED'; }
  while (measure() > budget && repoMap.length > 0) { repoMap.pop(); stopReason = 'BUDGET_EXHAUSTED'; }
  { const unread = ['L0', 'L1', 'L2', 'L3'].filter((l) => !levelsRead.includes(l)); if (unread.length) gaps.push({ code: 'LEVEL_NOT_READ', detail: `${unread.join('/')} 未读完（${stopReason}）` }); }
  while (measure() > budget && gaps.length) gaps.shift();
  const routeIds = [...new Set([...graph.nodes.filter((x) => x.kind === 'route').map((x) => x.id.replace(/^route:/, '')), ...(Array.isArray(routeList) ? routeList.map(String) : [])])];
  let allowedDeps = []; try { const pj = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); allowedDeps = Object.keys({ ...pj.dependencies, ...pj.devDependencies }); } catch { allowedDeps = []; }
  const estimatedTokens = measure(); const coverage = { levels: Object.fromEntries(['L0', 'L1', 'L2', 'L3'].map((l) => [l, levelsRead.includes(l)])), ratio: levelsRead.length / 4, seedCount: seedIds.length, receiptCount: toolReceipts.length };
  return { ok: true, task: text, taskId: tid, dataDir, seedIds, repoMap, levelsRead, excerpts, toolReceipts, worldSnapshot: { taskId: tid, files: nodes.map((x) => x.id), routes: routeIds, allowedDeps }, gaps, coverage, stopReason, usage: { estimatedTokens, budget } };
}

// ── 阶段 2：立体事实空间（同次扫描快照 + 有向图投影 + 反向依赖失效重算；全程只读）──
const REL_IMPORT = /(?:from\s*|import\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g; const lastScan = new Map();
const deepFreeze = (o) => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; };
const relOf = (x) => String(x ?? '').trim().replace(/^repo:/, '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, ''); const fileHash = (root, rel) => { try { return createHash('sha256').update(fs.readFileSync(path.join(root, rel))).digest('hex'); } catch { return null; } };
/** 同次只扫一次 scanAllMovableNodes；保留全部节点与原始有向边；预算内读文件并签发 SHA-256 宿主回执，没读到的标 UNREAD 并记 gaps。 */
export function buildFactSnapshot({ rootDir, task = '', tokenBudget = 6000, nowMs = Date.now(), revision = 1, maxAgeMs = 300000 } = {}) {
  const root = path.resolve(rootDir ?? '.'); const graph = scanAllMovableNodes(root); const b = Number(tokenBudget); const budget = Number.isFinite(b) && b >= 0 ? b : 6000; const text = String(task ?? '').slice(0, 16384);
  const files = graph.nodes.filter((x) => !DYNAMIC.has(x.kind)); const pathHits = (text.match(/[\w./-]+\.(?:mjs|json|html|md|cmd|yaml)\b/g) ?? []).map((m) => m.replace(/^\.\//, '')); const tokens = tokensOf(text);
  const seeds = files.filter((x) => pathHits.some((h) => x.id === h || x.id.endsWith(`/${h}`)) || tokens.some((t) => x.id.toLowerCase().includes(t))).map((x) => x.id);
  const derived = new Map(); const digests = new Map(); const receipts = []; const gaps = []; const missingDeps = []; const unreadByBudget = []; let used = 0; let full = false; const kindOf = new Map(graph.nodes.map((x) => [x.id, x.kind])); const have = new Set(graph.nodes.map((x) => x.id));
  const mk = (id, digest) => ({ receiptId: `rcpt:${revision}:${sha256(id).slice(0, 16)}`, nodeId: `repo:${id}`, filePath: id, digest, observedAt: nowMs, maxAgeMs, revision, verifiedByHost: true });
  for (const { id } of computePersonalizedPageRank(files, graph.edges, seeds).map((r) => ({ id: r.id }))) {
    const cost = estTokens(JSON.stringify(mk(id, '0'.repeat(64)))); if (full || used + cost > budget) { full = true; unreadByBudget.push(id); continue; }
    let body = null; try { body = fs.readFileSync(path.join(root, id)); } catch { gaps.push({ code: 'READ_FAILED', nodeId: `repo:${id}` }); continue; }
    used += cost; const d = createHash('sha256').update(body).digest('hex'); digests.set(id, d); receipts.push(mk(id, d));
    if (['code', 'test'].includes(kindOf.get(id))) { const hits = new Set(); for (const m of body.toString('utf8').matchAll(REL_IMPORT)) { const base = path.posix.normalize(path.posix.join(path.posix.dirname(id), m[1])); const cand = [base, `${base}.mjs`, `${base}/index.mjs`].find((c) => have.has(c)); if (cand) { if (cand !== id) hits.add(cand); } else { missingDeps.push({ from: `repo:${id}`, target: `repo:${base}`, spec: m[1] }); gaps.push({ code: 'MISSING_DEPENDENCY', nodeId: `repo:${id}`, target: `repo:${base}` }); } } derived.set(id, hits); }
  }
  // 对磁盘实时校验：用本次真读的文件正文重新推导 import 边，与（可能是 10s 旧缓存的）扫描图比对；不一致则以磁盘为准修正 import 边并标记拓扑不可信
  const curImports = new Map(); for (const e of graph.edges) if (e.kind === 'import') { if (!curImports.has(e.from)) curImports.set(e.from, new Set()); curImports.get(e.from).add(e.to); }
  const edgeDrift = [...derived].some(([id, set]) => { const c = curImports.get(id) ?? new Set(); return c.size !== set.size || [...set].some((t) => !c.has(t)); });
  const diskDrift = gaps.some((g) => g.code === 'READ_FAILED') || unreadByBudget.some((id) => !fs.existsSync(path.join(root, id)));
  const srcEdges = edgeDrift ? [...graph.edges.filter((e) => !(e.kind === 'import' && derived.has(e.from))), ...[...derived].flatMap(([from, set]) => [...set].map((to) => ({ from, to, kind: 'import' })))] : graph.edges;
  for (const id of unreadByBudget) gaps.push({ code: 'UNREAD', nodeId: `repo:${id}`, reason: 'BUDGET_EXHAUSTED' });
  const prev = lastScan.get(root); const scanStale = edgeDrift || diskDrift || Boolean(prev && prev.ref === graph && [...digests].some(([id, d]) => prev.digests.has(id) && prev.digests.get(id) !== d)); lastScan.set(root, { ref: graph, digests: new Map([...digests, ...(prev?.ref === graph ? prev.digests : [])]) });
  if (scanStale) gaps.push({ code: 'SCAN_CACHE_STALE', detail: 'topology_fiber 10s 扫描缓存与磁盘内容不一致，边可能是旧的' });
  const nodes = graph.nodes.map((x) => ({ nodeId: `repo:${x.id}`, id: x.id, kind: x.kind, layer: membraneLayerOf(x.id, x.kind), readState: DYNAMIC.has(x.kind) ? 'VIRTUAL' : digests.has(x.id) ? 'READ' : 'UNREAD', digest: digests.get(x.id) ?? null }));
  const edges = srcEdges.map((e) => ({ from: `repo:${e.from}`, to: `repo:${e.to}`, kind: e.kind })); const facts = nodes.filter((x) => x.digest).map((x) => ({ factId: `fact:${x.nodeId}`, nodeId: x.nodeId, kind: 'file_digest', digest: x.digest }));
  return deepFreeze({ snapshotId: sha256(JSON.stringify([root, revision, nowMs, nodes, edges])).slice(0, 16), revision, observedAt: nowMs, rootDir: root, task: text, maxAgeMs, nodes, edges, facts, receipts, gaps, missingDeps, scanStale, topologyTrusted: !scanStale, budgetExhausted: unreadByBudget.length > 0 });
}
const adjOf = (edges, a, b) => { const m = new Map(); for (const e of edges) { if (!m.has(e[a])) m.set(e[a], new Set()); m.get(e[a]).add(e[b]); } return m; };
const reach = (m, start) => { const seen = new Set(); const st = [start]; while (st.length) for (const y of m.get(st.pop()) ?? []) if (!seen.has(y)) { seen.add(y); st.push(y); } seen.delete(start); return [...seen].sort(); };
const cyclic = (fwd, x, color = new Map()) => { color.set(x, 1); for (const y of fwd.get(x) ?? []) { const c = color.get(y); if (c === 1 || (!c && cyclic(fwd, y, color))) return true; } color.set(x, 2); return false; };
function resolveAnchor(snap, input) {
  const raw = String(input ?? '').trim(); if (/^plan:/.test(raw)) return { plan: true }; const rel = relOf(raw); const hit = snap.nodes.filter((n) => n.id === rel); const suf = hit.length ? hit : snap.nodes.filter((n) => n.id.endsWith(`/${rel}`));
  if (rel && suf.length === 1) return { node: suf[0] }; if (suf.length > 1) return { ambiguous: suf.map((n) => n.nodeId) };
  const dep = rel ? snap.missingDeps.find((d) => d.target === `repo:${rel}` || d.target.endsWith(`/${rel}`)) : null; return dep ? { missingDep: dep.target } : null;
}
function checkReceipt(snap, node, rc, nowMs) { // 外部回执：绑定 → 版本 → 真实读盘摘要 → 时效，逐项拒用
  if (!rc || typeof rc !== 'object') return { reason: 'MALFORMED_RECEIPT', state: 'UNKNOWN' }; if (rc.nodeId !== node.nodeId) return { reason: 'NODE_BINDING_MISMATCH', state: 'UNKNOWN' };
  if (rc.revision !== snap.revision) return { reason: 'REVISION_MISMATCH', state: 'STALE' }; const disk = fileHash(snap.rootDir, node.id); if (disk === null || rc.digest !== disk) return { reason: 'DIGEST_MISMATCH', state: 'UNKNOWN' };
  const age = nowMs - Number(rc.observedAt); return !Number.isFinite(age) || age < 0 || age > Math.min(Number(rc.maxAgeMs) || snap.maxAgeMs, snap.maxAgeMs) ? { reason: 'RECEIPT_EXPIRED', state: 'STALE' } : null;
}
function computeProjection(snap, hub, nodeId, { nowMs = Date.now(), boundary = null, role = 'architect', perspective = 'structural', verifyReceipt = null, state = {} } = {}) {
  const hit = resolveAnchor(snap, nodeId); const base = { ok: true, topologyStale: snap.topologyTrusted === false, namespace: hit?.plan ? 'plan' : 'repo', revision: snap.revision, upstream: [], downstream: [], lateral: [], impactPaths: [], hasCycle: false, receiptRejected: false, rejectReason: null, role, perspective };
  const coord = (n, evidenceState, observedAt = snap.observedAt) => ({ nodeId: n, namespace: base.namespace, layer: null, role, perspective, revision: snap.revision, observedAt, evidenceState });
  if (!hit?.node) { const id = hit?.missingDep ?? `repo:${relOf(nodeId)}`; const up = hit?.missingDep ? [...new Set(snap.missingDeps.filter((d) => d.target === id).map((d) => d.from))].sort() : []; return { ...base, nodeId: id, evidenceState: 'MISSING', reason: hit?.plan ? 'PLAN_NODE_NOT_IN_REPO_SNAPSHOT' : hit?.ambiguous ? 'AMBIGUOUS_ANCHOR' : hit?.missingDep ? 'MISSING_DEPENDENCY' : 'NODE_NOT_IN_SNAPSHOT', upstream: up, coordinates: coord(id, 'MISSING'), dependsOnNodes: [id, ...up] }; }
  const node = hit.node; const fwd = adjOf(snap.edges, 'from', 'to'); const rev = adjOf(snap.edges, 'to', 'from'); const upstream = reach(rev, node.nodeId); const downstream = reach(fwd, node.nodeId); const related = new Set([...upstream, ...downstream]);
  const lateral = [...new Set([...(rev.get(node.nodeId) ?? [])].flatMap((p) => [...(fwd.get(p) ?? [])]))].filter((s) => s !== node.nodeId && !related.has(s) && snap.nodes.find((n) => n.nodeId === s)?.layer === node.layer).sort();
  const impactPaths = []; const walk = (x, trail) => { const nx = [...(fwd.get(x) ?? [])].sort().filter((y) => !trail.includes(y)); if (!nx.length || trail.length >= 12) { if (trail.length > 1 && impactPaths.length < 200) impactPaths.push(trail); return; } for (const y of nx) walk(y, [...trail, y]); }; walk(node.nodeId, [node.nodeId]);
  const own = snap.receipts.find((r) => r.nodeId === node.nodeId); const bad = verifyReceipt ? checkReceipt(snap, node, verifyReceipt, nowMs) : null; const rc = verifyReceipt && !bad ? verifyReceipt : verifyReceipt ? null : own; const obs = Number((bad ? verifyReceipt?.observedAt : rc?.observedAt) ?? snap.observedAt);
  const ttl = Number(rc?.maxAgeMs) || snap.maxAgeMs; const ev = hub.evaluateSituation({ boundary: boundary ?? { id: 'fact_space_freshness', freshnessTtlMs: ttl }, state: { ...(state && typeof state === 'object' ? state : {}), tags: [`layer:${node.layer}`, `kind:${node.kind}`, 'namespace:repo'] }, nowMs, observedAtMs: obs, maxSignals: 1 });
  const zone = ev.vetoedByBoundary ? ev.zone : ev.results?.[0]?.value?.zone ?? null; const age = nowMs - Number(rc?.observedAt);
  const evidenceState = node.readState === 'VIRTUAL' ? 'UNKNOWN' : bad ? bad.state : !rc ? 'UNREAD' : !Number.isFinite(age) || age < 0 || age > ttl || zone === 'STALE_EXPIRED' ? 'STALE' : zone === 'OUT_OF_DOMAIN' ? 'OUT_OF_BOUNDARY' : ev.ok === false || !zone ? 'UNKNOWN' : snap.topologyTrusted === false ? 'STALE' : 'VERIFIED';
  return { ...base, nodeId: node.nodeId, kind: node.kind, evidenceState, topologyStale: snap.topologyTrusted === false, upstream, downstream, lateral, impactPaths, hasCycle: cyclic(fwd, node.nodeId), receipt: rc ?? null, receiptRejected: Boolean(bad), rejectReason: bad?.reason ?? null, boundary: { zone, ok: ev.ok, vetoedByBoundary: ev.vetoedByBoundary === true, error: ev.error ?? null }, coordinates: { ...coord(node.nodeId, evidenceState, Number.isFinite(obs) ? obs : snap.observedAt), layer: node.layer }, dependsOnNodes: [node.nodeId, ...upstream, ...downstream] };
}
/** 唯一事实宿主的三个只读方法：openFactSpace / projectNode / refreshFactSpace（goodViewHub 缺省则自建，评估仍真走 evaluateSituation）。 */
export function createFactSpaceApi({ rootDir, goodViewHub = null } = {}) {
  const hub = goodViewHub ?? createGoodViewOperatorsHub(); let seq = 0; const keyOf = (r, p, role, v) => `${r}|${p}|${role}|${v}`;
  const openFactSpace = ({ rootDir: r, task = '', tokenBudget = 6000, nowMs = Date.now(), maxAgeMs = 300000 } = {}) => { const snap = buildFactSnapshot({ rootDir: r ?? rootDir, task, tokenBudget, nowMs, revision: 1, maxAgeMs }); return { ok: true, id: `fs-${snap.snapshotId.slice(0, 8)}-${(seq += 1)}`, rootDir: snap.rootDir, task: snap.task, history: [snap], currentRevision: 1, current: snap, projections: [] }; };
  const projectNode = (space, nodeId, o = {}) => {
    if (!space?.current) return { ok: false, error: 'BAD_FACT_SPACE' }; const nowMs = o.nowMs ?? Date.now(); const res = computeProjection(space.current, hub, nodeId, { ...o, nowMs }); if (res.evidenceState === 'MISSING') return { ...res, projectionId: null };
    const id = `proj:${sha256(keyOf(res.nodeId, '', res.role, res.perspective)).slice(0, 12)}`; const rec = { id, nodeId: res.nodeId, revision: space.current.revision, observedAt: res.coordinates.observedAt, invalidated: false, dependsOnNodes: res.dependsOnNodes, params: { boundary: o.boundary ?? null, role: res.role, perspective: res.perspective, state: o.state }, result: res, invalidationLog: [] };
    const at = space.projections.findIndex((p) => p.id === id); if (at >= 0) space.projections[at] = rec; else space.projections.push(rec); return { ...res, projectionId: id };
  };
  const refreshFactSpace = (space, { nowMs = Date.now(), tokenBudget = 6000, maxAgeMs } = {}) => {
    if (!space?.current) return { ok: false, error: 'BAD_FACT_SPACE' }; const prev = space.current; const next = buildFactSnapshot({ rootDir: space.rootDir, task: space.task, tokenBudget, nowMs, revision: prev.revision + 1, maxAgeMs: maxAgeMs ?? prev.maxAgeMs });
    const pd = new Map(prev.nodes.map((n) => [n.nodeId, n])); const nd = new Map(next.nodes.map((n) => [n.nodeId, n])); const changedNodes = [...nd].filter(([id, n]) => pd.has(id) && (pd.get(id).readState !== n.readState || pd.get(id).digest !== n.digest)).map(([id]) => id).sort(); // READ↔UNREAD 与摘要变化都算变化
    const addedNodes = [...nd.keys()].filter((id) => !pd.has(id)).sort(); const removedNodes = [...pd.keys()].filter((id) => !nd.has(id)).sort(); const ek = (e) => `${e.from}\0${e.to}\0${e.kind}`; const pe = new Map(prev.edges.map((e) => [ek(e), e])); const ne = new Map(next.edges.map((e) => [ek(e), e]));
    const changedEdges = [...[...ne].filter(([k]) => !pe.has(k)).map(([, e]) => ({ ...e, change: 'added' })), ...[...pe].filter(([k]) => !ne.has(k)).map(([, e]) => ({ ...e, change: 'removed' }))];
    const expiredEvidence = prev.receipts.filter((r) => !(nowMs - r.observedAt <= r.maxAgeMs)).map((r) => r.nodeId); const hot = new Set([...changedNodes, ...addedNodes, ...removedNodes, ...expiredEvidence, ...changedEdges.flatMap((e) => [e.from, e.to])]);
    const ownExpired = (p) => { const evTtl = Number(p.result?.receipt?.maxAgeMs) || prev.maxAgeMs; const bTtl = Number(p.params?.boundary?.freshnessTtlMs); const ttl = Number.isFinite(bTtl) && bTtl > 0 ? Math.min(evTtl, bTtl) : evTtl; return [p.result?.observedAt, p.result?.receipt?.observedAt, p.observedAt].some((t) => t !== undefined && t !== null && !(nowMs - Number(t) <= ttl)); }; // 投影自身持有的证据时效（不只看上一版回执）
    const expiredProjectionIds = space.projections.filter(ownExpired).map((p) => p.id);
    const trustFlipped = Boolean(prev.topologyTrusted) !== Boolean(next.topologyTrusted); const hit = space.projections.filter((p) => trustFlipped || expiredProjectionIds.includes(p.id) || p.dependsOnNodes.some((n) => hot.has(n))); const redone = hit.map((p) => ({ p, res: computeProjection(next, hub, p.nodeId, { ...p.params, nowMs }) })); // 先全部算完再原子切换，任何一步抛错旧版本原样保留
    for (const { p, res } of redone) { p.invalidationLog.push({ revision: next.revision, byNodes: p.dependsOnNodes.filter((n) => hot.has(n)), ...(trustFlipped ? { byTopologyTrust: next.topologyTrusted } : {}) }); Object.assign(p, { revision: next.revision, observedAt: res.coordinates.observedAt, dependsOnNodes: res.dependsOnNodes, result: res, invalidated: false }); }
    space.history.push(next); space.current = next; space.currentRevision = next.revision; const recomputedIds = hit.map((p) => p.id); const stableIds = space.projections.filter((p) => !recomputedIds.includes(p.id)).map((p) => p.id);
    return { ok: true, prevRevision: prev.revision, newRevision: next.revision, changedNodes, addedNodes, removedNodes, changedEdges, expiredEvidence, expiredProjectionIds, trustFlipped, invalidatedIds: recomputedIds, recomputedIds, stableIds, scanStale: next.scanStale };
  };
  return { openFactSpace, projectNode, refreshFactSpace };
}
