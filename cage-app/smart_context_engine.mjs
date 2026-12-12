// cage-app/smart_context_engine.mjs — 统一认知调度器：任务个性化 PageRank 动态 Repo Map + 4 级证据覆盖率驱动渐进精读 + 真实 SHA-256 工具回执（零外部依赖，只读）
// 复用 topology_fiber.scanAllMovableNodes 的真实代码/路由/测试图；回执由本宿主 fs.readFileSync 真读后签发，可直接喂给 core/truth_grounding_gate 的 world.toolReceipts
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { scanAllMovableNodes } from './topology_fiber.mjs';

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
