// cage-app/topology_fiber.mjs — 拓扑纤维底座（零外部依赖）：Point × Process → 4 向触觉 + 5-Mode 认知 + 全量自由肢体
// plantSentinelWeb：先从入口种子跑波前扩展，再给每个未覆盖连通分量插观察哨，直到 coveredRatio===1（宇宙 = 本仓全部 .mjs，不含 node_modules/data/backups）。
// attachPoint：任意点（文件 / API 端点 / 步骤 / 审计轮次）× 5 过程，都拿到同一套完整触觉与肢体，换位置不删减。只读，不写盘。
import fs from 'node:fs';
import path from 'node:path';
import { createExoskeletonRegistry, runTranslationMode, translateSelfState, composeGlobalGoodView, expandPerspectiveSurface } from '../core/cognitive_exoskeleton.mjs';
import { scanRepoFacts } from '../tools/shishan_scanner.mjs';

export const PHASES = ['observe', 'plan', 'execute', 'verify', 'audit'];
const SKIP = new Set(['node_modules', '.git', 'data', 'data_review', 'backups', 'dist', 'coverage']);
const IMPORT_RE = /(?:from\s*|import\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g;
const ENTRY_RE = /process\.argv\[1\]|^#!/m; // CLI / 门禁入口标记
const isTest = (f) => /(?:^|\/)tests?\/|\.test\.mjs$/.test(f);
const toPosix = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim();

function walk(root, dir = '', out = []) {
  let ents; try { ents = fs.readdirSync(path.join(root, dir), { withFileTypes: true }); } catch { return out; }
  for (const e of ents.sort((a, b) => a.name.localeCompare(b.name))) {
    const r = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) { if (!SKIP.has(e.name) && !e.name.startsWith('.')) walk(root, r, out); } else if (e.name.endsWith('.mjs')) out.push(r);
  }
  return out;
}

/** 读全仓 .mjs：返回 { files, text, edges }；edges 只认静态相对 import，指向仓内真实文件才算。 */
function loadGraph(root) {
  const files = walk(root); const set = new Set(files); const text = new Map(); const edges = [];
  for (const f of files) {
    const t = fs.readFileSync(path.join(root, f), 'utf8'); text.set(f, t);
    for (const m of t.matchAll(IMPORT_RE)) {
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]));
      const hit = [base, `${base}.mjs`, `${base}/index.mjs`].find((c) => set.has(c)); if (hit && hit !== f) edges.push({ from: f, to: hit });
    }
  }
  return { files, text, edges };
}
const adjacency = (files, edges) => { const adj = new Map(files.map((f) => [f, new Set()])); for (const { from, to } of edges) { adj.get(from)?.add(to); adj.get(to)?.add(from); } return adj; };
const componentsOf = (nodes, adj) => { const seen = new Set(); const out = []; for (const n of nodes) { if (seen.has(n)) continue; const comp = []; const q = [n]; seen.add(n); while (q.length) { const x = q.pop(); comp.push(x); for (const y of adj.get(x) ?? []) if (!seen.has(y)) { seen.add(y); q.push(y); } } out.push(comp.sort()); } return out; };
const coveredBy = (seeds, edges, facts, registry) => new Set(expandPerspectiveSurface({ seeds, edges, facts, registry, maxHops: 200 }).hops.flatMap((h) => h.files));

const LAYERS = ['entry', 'core', 'plane', 'gate', 'tool'];
const layerOf = (f) => (/^gates\//.test(f) ? 'gate' : /^core\//.test(f) ? 'core' : /^tools\//.test(f) ? 'tool' : /^cage-app\//.test(f) && f !== 'cage-app/proxy.mjs' ? 'plane' : 'entry');

/**
 * 立体超图拓扑晶格：每个生产节点一条 N 元超边 [调用方/入口, 核心节点, 下游依赖, 绑定测试, 触发视角]。
 * 真孤岛 = 生产节点既不是入口/CLI，也没有任何调用方、下游依赖。只读，不写盘。
 */
export function buildHypergraphLattice(rootDir) {
  const root = path.resolve(rootDir ?? '.'); const g = loadGraph(root); const facts = scanRepoFacts(root);
  const view = composeGlobalGoodView(facts, createExoskeletonRegistry()); const hitsOf = new Map();
  for (const [perspective, xs] of Object.entries(view.byPerspective ?? {})) for (const x of xs) { const s = hitsOf.get(x.file) ?? new Set(); s.add(perspective); hitsOf.set(x.file, s); }
  const prod = g.files.filter((f) => !isTest(f)); const layers = Object.fromEntries(LAYERS.map((l) => [l, 0])); const hyperedges = []; const trueIslands = [];
  for (const f of prod) {
    const callers = [...new Set(g.edges.filter((e) => e.to === f).map((e) => e.from))].sort();
    const downstream = [...new Set(g.edges.filter((e) => e.from === f).map((e) => e.to))].sort();
    const layer = layerOf(f); layers[layer]++;
    if (!callers.length && !downstream.length && !ENTRY_RE.test(g.text.get(f))) { trueIslands.push(f); continue; }
    const perspectives = [...(hitsOf.get(f) ?? [])].sort();
    hyperedges.push({ core: f, layer, members: { callers: callers.filter((c) => !isTest(c)), entries: callers.filter((c) => !isTest(c) && ENTRY_RE.test(g.text.get(c))), core: f, downstream, boundTests: callers.filter(isTest), perspectives }, arity: 1 + callers.length + downstream.length + perspectives.length });
  }
  const connectedRatio = prod.length ? Math.round(((prod.length - trueIslands.length) / prod.length) * 1000) / 1000 : 1;
  return { ok: trueIslands.length === 0 && hyperedges.length > 0, totalProdNodes: prod.length, hyperedgeCount: hyperedges.length, trueIslands, connectedRatio, layers, hyperedges, zeroIslands: trueIslands.length === 0 };
}

export function createTopologyFiber({ rootDir, dataDir = null, registry = null, limbProvider = null } = {}) {
  const root = path.resolve(rootDir ?? '.'); const reg = registry ?? createExoskeletonRegistry();
  let cache = null; const state = () => { if (!cache || Date.now() - cache.at > 30000) { const g = loadGraph(root); cache = { at: Date.now(), ...g, facts: scanRepoFacts(root), view: null }; } return cache; };
  const limbList = () => { const l = typeof limbProvider === 'function' ? limbProvider() : limbProvider?.list?.() ?? null; return Array.isArray(l) ? l : reg.limbs(); };

  const plantSentinelWeb = (rootOverride = root) => {
    if (path.resolve(rootOverride) !== root) throw new Error('plantSentinelWeb 的 rootDir 必须与 createTopologyFiber 一致');
    const { files, text, edges, facts } = state(); const adj = adjacency(files, edges);
    const entries = files.filter((f) => ENTRY_RE.test(text.get(f)) || /^gates\//.test(f) || isTest(f));
    const seeds = ['cage-app/proxy.mjs', ...entries.filter((f) => !isTest(f))].filter((f) => adj.has(f));
    let covered = coveredBy(seeds, edges, facts, reg); const seededRatio = files.length ? covered.size / files.length : 1; const sentinels = []; const trueIslands = [];
    for (let guard = 0; guard < files.length + 1; guard++) {
      const uncovered = files.filter((f) => !covered.has(f)); if (!uncovered.length) break;
      for (const comp of componentsOf(uncovered, adj)) {
        const rep = [...comp].sort((a, b) => (adj.get(b).size - adj.get(a).size) || a.localeCompare(b))[0];
        const legit = comp.some((f) => ENTRY_RE.test(text.get(f)) || isTest(f));
        sentinels.push({ node: rep, componentSize: comp.length, legitEntry: legit });
        if (!legit && comp.length === 1 && adj.get(rep).size === 0) trueIslands.push(rep);
      }
      covered = coveredBy([...seeds, ...sentinels.map((s) => s.node)], edges, facts, reg);
    }
    const coveredRatio = files.length ? covered.size / files.length : 1;
    return { ok: coveredRatio === 1, coveredRatio, seededRatio: Math.round(seededRatio * 1000) / 1000, sentinelCount: sentinels.length, sentinels, legitEntries: sentinels.filter((s) => s.legitEntry).map((s) => s.node), trueIslands, totalNodes: files.length, edgeCount: edges.length, uncovered: files.filter((f) => !covered.has(f)) };
  };

  const attachPoint = ({ point, processPhase = 'observe', utterance = '', readFiles = [], ranCommands = [] } = {}) => {
    const p = toPosix(point); if (!p) throw new Error('point 不能为空');
    if (!PHASES.includes(processPhase)) throw new Error(`processPhase 必须是 ${PHASES.join('/')}，收到 ${processPhase}`);
    const st = state(); const known = st.files.includes(p);
    // 非文件点（API 端点 / 步骤名）：把字面出现过它的文件当作上游引用者
    const mentions = known ? [] : st.files.filter((f) => st.text.get(f).includes(p));
    const up = known ? [...new Set(st.edges.filter((e) => e.to === p).map((e) => e.from))].sort() : mentions;
    const down = known ? [...new Set(st.edges.filter((e) => e.from === p).map((e) => e.to))].sort() : [];
    const up2 = new Set(); for (const u of up) for (const e of st.edges) if (e.to === u && e.from !== p && !up.includes(e.from)) up2.add(e.from);
    const consequences = [...up.filter((f) => !isTest(f)).map((file) => ({ file, hop: 1, via: p })), ...[...up2].filter((f) => !isTest(f)).sort().map((file) => ({ file, hop: 2 }))];
    st.view ??= composeGlobalGoodView(st.facts, reg); const hits = Object.entries(st.view.byPerspective).flatMap(([perspective, xs]) => xs.filter((x) => x.file === p).map((x) => ({ perspective, line: x.line, issue: x.issue })));
    const reads = (Array.isArray(readFiles) ? readFiles : []).map(String); const ran = Array.isArray(ranCommands) ? ranCommands : [];
    const input = { text: utterance || p, proposal: utterance || p, readFiles: reads, ranCommands: ran, impactFiles: consequences.map((c) => c.file), facts: st.facts };
    const mirror = translateSelfState({ proposal: utterance || `在 ${p} 做 ${processPhase}`, readFiles: reads, unreadFiles: known && !reads.includes(p) && processPhase !== 'observe' ? [p] : [], ranCommands: ran, impactFiles: input.impactFiles });
    const all = limbList();
    return { point: p, pointKind: known ? 'file' : 'virtual', processPhase, rootDir: root, dataDir,
      tactile: { upstreamCallers: up, downstreamDeps: down, boundTests: up.filter(isTest), perspectiveHits: hits, secondOrderConsequences: consequences },
      cognition: { modes: reg.modes().map(([id]) => id), translate: (mode, extra = {}) => runTranslationMode(mode, { ...input, ...extra }, reg).output, selfCheck: (opts = {}) => translateSelfState({ proposal: input.proposal, readFiles: reads, ranCommands: ran, impactFiles: input.impactFiles, ...opts }), mirror, goodViewZone: mirror.goodViewZone },
      limbs: { allLimbsOpen: true, removedLimbs: [], total: all.length, available: all, invoke: (id, args) => { if (typeof limbProvider?.invoke !== 'function') throw new Error('未注入 limbProvider.invoke，无法调度肢体'); return limbProvider.invoke(id, args, { point: p, processPhase }); } } };
  };
  return { plantSentinelWeb, attachPoint, PHASES };
}
