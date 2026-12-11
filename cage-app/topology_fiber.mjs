// cage-app/topology_fiber.mjs — 拓扑纤维底座（零外部依赖）：Point × Process → 4 向触觉 + 5-Mode 认知 + 全量自由肢体
// plantSentinelWeb：先从入口种子跑波前扩展，再给每个未覆盖连通分量插观察哨，直到 coveredRatio===1（宇宙 = 本仓全部 .mjs，不含 node_modules/data/backups）。
// attachPoint：任意点（文件 / API 端点 / 步骤 / 审计轮次）× 5 过程，都拿到同一套完整触觉与肢体，换位置不删减。只读，不写盘。
import fs from 'node:fs';
import path from 'node:path';
import { createExoskeletonRegistry, runTranslationMode, translateSelfState, composeGlobalGoodView, expandPerspectiveSurface } from '../core/cognitive_exoskeleton.mjs';
import { scanRepoFacts } from '../tools/shishan_scanner.mjs';
import { noteFault } from '../core/safe_io.mjs';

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

/** 根目录必须存在且是目录，否则显式抛 ROOT_UNREADABLE，不伪装成空仓。 */
function assertRootReadable(root) {
  let ok = false; try { ok = fs.statSync(root).isDirectory(); } catch (e) { const err = new Error(`ROOT_UNREADABLE: ${root} (${e?.code ?? e?.message})`); err.code = 'ROOT_UNREADABLE'; throw err; }
  if (!ok) { const err = new Error(`ROOT_UNREADABLE: ${root} 不是目录`); err.code = 'ROOT_UNREADABLE'; throw err; }
}

/** 读全仓 .mjs：返回 { files, text, edges }；edges 只认静态相对 import，指向仓内真实文件才算。 */
function loadGraph(root) {
  assertRootReadable(root); const files = walk(root).filter((f) => { try { fs.accessSync(path.join(root, f), fs.constants.R_OK); return true; } catch (e) { noteFault(`topology_fiber.loadGraph:${f}`, e, null); return false; } }); const set = new Set(files); const text = new Map(); const edges = [];
  for (const f of files) {
    let t; try { t = fs.readFileSync(path.join(root, f), 'utf8'); } catch (e) { noteFault(`topology_fiber.loadGraph:${f}`, e, null); continue; }
    text.set(f, t);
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
  let flowCache = null; const flowState = () => { if (!flowCache || Date.now() - flowCache.at > 30000) { const g = scanAllMovableNodes(root); flowCache = { at: Date.now(), g, flow: analyzeBoundary(root, g, { dataDir }) }; } return flowCache; };
  const limbList = () => { const l = typeof limbProvider === 'function' ? limbProvider() : limbProvider?.list?.() ?? null; return Array.isArray(l) ? l : reg.limbs(); };

  const plantSentinelWeb = (rootOverride = root) => {
    if (path.resolve(rootOverride) !== root) throw new Error('plantSentinelWeb 的 rootDir 必须与 createTopologyFiber 一致');
    assertRootReadable(root);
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
    const mentions = known || p.length < 3 ? [] : st.files.filter((f) => st.text.get(f).includes(p));
    const up = known ? [...new Set(st.edges.filter((e) => e.to === p).map((e) => e.from))].sort() : mentions;
    const down = known ? [...new Set(st.edges.filter((e) => e.from === p).map((e) => e.to))].sort() : [];
    const up2 = new Set(); for (const u of up) for (const e of st.edges) if (e.to === u && e.from !== p && !up.includes(e.from)) up2.add(e.from);
    const consequences = [...up.filter((f) => !isTest(f)).map((file) => ({ file, hop: 1, via: p })), ...[...up2].filter((f) => !isTest(f)).sort().map((file) => ({ file, hop: 2 }))];
    st.view ??= composeGlobalGoodView(st.facts, reg); const hits = Object.entries(st.view.byPerspective).flatMap(([perspective, xs]) => xs.filter((x) => x.file === p).map((x) => ({ perspective, line: x.line, issue: x.issue })));
    const reads = (Array.isArray(readFiles) ? readFiles : []).map(String); const ran = Array.isArray(ranCommands) ? ranCommands : [];
    const input = { text: utterance || p, proposal: utterance || p, readFiles: reads, ranCommands: ran, impactFiles: consequences.map((c) => c.file), facts: st.facts };
    const mirror = translateSelfState({ proposal: utterance || `在 ${p} 做 ${processPhase}`, readFiles: reads, unreadFiles: known && !reads.includes(p) && processPhase !== 'observe' ? [p] : [], ranCommands: ran, impactFiles: input.impactFiles });
    const all = limbList();
    const fs_ = flowState(); const kindOf = new Map(fs_.g.nodes.map((n) => [n.id, n.kind])); const layerOfId = (id) => membraneLayerOf(id, kindOf.get(id));
    const nb = new Set(); for (const e of fs_.g.edges) { if (e.from === p) nb.add(e.to); else if (e.to === p) nb.add(e.from); }
    const layer = kindOf.has(p) ? layerOfId(p) : /^\/api\//.test(p) ? 'wall' : 'interior';
    const membrane = { layer, flowRegime: fs_.flow.worldLocalization.flowRegime, pressureGradient: fs_.flow.worldLocalization.pressureGradient, wallNeighbors: [...nb].filter((x) => layerOfId(x) === 'wall').sort(), interiorNeighbors: [...nb].filter((x) => layerOfId(x) === 'interior').sort() };
    return { point: p, pointKind: known ? 'file' : 'virtual', processPhase, rootDir: root, dataDir,
      membrane,
      tactile: { upstreamCallers: up, downstreamDeps: down, boundTests: up.filter(isTest), perspectiveHits: hits, secondOrderConsequences: consequences },
      cognition: { modes: reg.modes().map(([id]) => id), translate: (mode, extra = {}) => runTranslationMode(mode, { ...input, ...extra }, reg).output, selfCheck: (opts = {}) => translateSelfState({ proposal: input.proposal, readFiles: reads, ranCommands: ran, impactFiles: input.impactFiles, ...opts }), mirror, goodViewZone: mirror.goodViewZone },
      limbs: { allLimbsOpen: true, removedLimbs: [], total: all.length, available: all, invoke: (id, args) => { if (typeof limbProvider?.invoke !== 'function') throw new Error('未注入 limbProvider.invoke，无法调度肢体'); return limbProvider.invoke(id, args, { point: p, processPhase }); } } };
  };
  return { plantSentinelWeb, attachPoint, PHASES };
}

// ───────── 异构全节点蛛网（8 类可动节点）+ 防“越想越傻”中心调节器（参考 arXiv:2606.18855 / 2507.14417 / 2604.00025）─────────
// 只读，不写盘，零外部依赖。节点 = 仓内所有可能会动的制品；边 = import / API 路径 / 文本里的仓内相对路径引用。
const MOV_SKIP = new Set(['node_modules', '.git', 'data', 'data_review', 'backups', 'dist', 'coverage']);
const MOV_DIRS = new Set(['core', 'cage-app', 'tools', 'gates', 'tests', 'rules', '.github', '.claude', '.gate-meta']);
const MOV_CONFIG = new Set(['package.json', 'gates/frozen.json', '.gate-meta/last-red.json', 'BUGLOG.yaml', 'docker-compose.yml', '.coderabbit.yaml', 'Dockerfile']);
const MOV_RULE_DOC = new Set(['NEWTYPE_4ROLE_WORKFLOW.md', 'AUDITOR_CHARTER_V1.md', 'PROGRAMMER_IRON_LAWS.md', 'ANTI_GOODHART_LAWS.md', 'README.md', 'PROJECT_INTRO.txt']);
export const MOVABLE_KINDS = ['code', 'ui', 'config', 'ci', 'rule_doc', 'agent_skill', 'script', 'test'];
const MOV_IMPORT = /(?:from\s*|import\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g;
const MOV_API = /\/api\/[A-Za-z0-9_\-./:]*[A-Za-z0-9_]/g;
const MOV_PATH = /[A-Za-z0-9_.\-\/\\]+\.(?:mjs|md|json|ya?ml|html|cmd|txt)\b|\bDockerfile\b/g;

function movKind(f) {
  if (/^tests\/.+\.test\.mjs$/.test(f)) return 'test';
  if (/^(?:core|cage-app|tools|gates)\/[^/]+\.mjs$/.test(f)) return 'code';
  if (/^cage-app\/[^/]+\.html$/.test(f)) return 'ui';
  if (MOV_CONFIG.has(f)) return 'config';
  if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(f)) return 'ci';
  if (MOV_RULE_DOC.has(f) || /^rules\/[^/]+\.md$/.test(f)) return 'rule_doc';
  if (/^\.claude\/agents\/.+\.md$/.test(f) || /^\.claude\/skills\/.+\.md$/.test(f)) return 'agent_skill';
  if (/^(?:tools\/)?[^/]+\.cmd$/.test(f)) return 'script';
  return null;
}
function movWalk(root, dir, out) {
  let ents; try { ents = fs.readdirSync(path.join(root, dir), { withFileTypes: true }); } catch { return; }
  for (const e of ents.sort((a, b) => a.name.localeCompare(b.name))) {
    const r = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) { if (!MOV_SKIP.has(e.name) && (dir || MOV_DIRS.has(e.name))) movWalk(root, r, out); } else if (movKind(r)) out.push(r);
  }
}
const movNorm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim();

/** 扫全仓 8 类可动节点并织异构边：返回 { totalMovableNodes, byKind, nodes: [{id, kind}], edges: [{from, to, kind}] }。 */
const SCAN_TTL_MS = 10000; const scanCache = new Map();
export function scanAllMovableNodes(rootDir) {
  const root = path.resolve(rootDir ?? '.'); assertRootReadable(root);
  const hit = scanCache.get(root); if (hit && Date.now() - hit.at <= SCAN_TTL_MS) return hit.value;
  const value = scanAllMovableNodesUncached(root); scanCache.delete(root); scanCache.set(root, { at: Date.now(), value });
  while (scanCache.size > 16) scanCache.delete(scanCache.keys().next().value);
  return value;
}
function scanAllMovableNodesUncached(root) {
  const files = []; movWalk(root, '', files);
  const set = new Set(files); const text = new Map(); const kinds = new Map(files.map((f) => [f, movKind(f)]));
  for (const f of files) { try { text.set(f, fs.readFileSync(path.join(root, f), 'utf8')); } catch (e) { noteFault(`topology_fiber.scan:${f}`, e, null); text.set(f, ''); } }
  const seen = new Set(); const edges = [];
  const add = (from, to, kind) => { if (from === to || !set.has(to)) return; const k = `${from}\0${to}`; if (seen.has(k)) return; seen.add(k); edges.push({ from, to, kind }); };
  const codeFiles = files.filter((f) => kinds.get(f) === 'code');
  for (const f of files) {
    const t = text.get(f); const k = kinds.get(f);
    if (k === 'code' || k === 'test') for (const m of t.matchAll(MOV_IMPORT)) {
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]));
      const hit = [base, `${base}.mjs`, `${base}/index.mjs`].find((c) => set.has(c)); if (hit) add(f, hit, 'import');
    }
    if (k === 'ui') for (const m of new Set(t.match(MOV_API) ?? [])) for (const c of codeFiles) if (text.get(c).includes(m)) add(f, c, 'api');
    if (k !== 'code' && k !== 'ui') for (const m of new Set(t.match(MOV_PATH) ?? [])) {
      const p = movNorm(m).replace(/^\/+/, ''); if (set.has(p)) add(f, p, 'ref'); else if (!p.includes('/')) for (const c of files) if (c === p) add(f, c, 'ref');
    }
  }
  const dyn = scanDynamicNodes(files, kinds, text); edges.push(...dyn.edges);
  const byKind = Object.fromEntries([...MOVABLE_KINDS, ...DYNAMIC_KINDS].map((k) => [k, 0])); for (const k of kinds.values()) byKind[k]++;
  for (const n of dyn.nodes) byKind[n.kind]++;
  const nodes = [...files.map((id) => ({ id, kind: kinds.get(id) })), ...dyn.nodes];
  return { totalMovableNodes: nodes.length, byKind, nodes, edges, dynamicSummary: { envCount: byKind.env, routeCount: byKind.route, dataStreamCount: byKind.data_stream } };
}
// 3 类动态运行时节点：env（环境变量开关）/ route（HTTP 端点）/ data_stream（运行时状态文件）。边方向：读写/定义/调用它的文件 -> 动态节点。
export const DYNAMIC_KINDS = ['env', 'route', 'data_stream'];
const DYN_ENV = /process\.env(?:\.([A-Z0-9_]{3,})\b|\[\s*['"]([A-Z0-9_]{3,})['"]\s*\])/g;
const DYN_ROUTE = /['"`](\/(?:api|v1)\/[A-Za-z0-9_\-./:]*[A-Za-z0-9_]|\/metrics|\/workspace|\/studio|\/warden)(?![A-Za-z0-9_])/g;
const DYN_STREAM = /\b[A-Za-z0-9_\-]+\.(?:jsonl|sqlite)\b|\b(?:policy_snapshot|short_chains)\.json\b/g;
function scanDynamicNodes(files, kinds, text) {
  const nodes = new Map(); const edges = []; const seen = new Set();
  const link = (from, kind, id, edgeKind) => { if (!nodes.has(id)) nodes.set(id, { id, kind }); const k = `${from}\0${id}`; if (!seen.has(k)) { seen.add(k); edges.push({ from, to: id, kind: edgeKind }); } };
  for (const f of files) {
    const k = kinds.get(f); const t = text.get(f); const isCode = k === 'code'; const isUi = k === 'ui';
    if (isCode) {
      for (const m of t.matchAll(DYN_ENV)) link(f, 'env', `env:${m[1] || m[2]}`, 'env');
      for (const m of t.matchAll(DYN_STREAM)) link(f, 'data_stream', `stream:${m[0]}`, 'stream');
    }
    if ((isCode && f.startsWith('cage-app/')) || isUi) for (const m of t.matchAll(DYN_ROUTE)) link(f, 'route', `route:${m[1]}`, 'route');
  }
  return { nodes: [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id)), edges };
}

const movGroup = (ids, kindOf) => { const o = Object.fromEntries(MOVABLE_KINDS.map((k) => [k, []])); for (const id of [...ids].sort()) (o[kindOf.get(id)] ??= []).push(id); return o; };
export function movFrozen(root) {
  try { const out = new Set(); const walkJ = (v) => { if (typeof v === 'string') out.add(movNorm(v)); else if (Array.isArray(v)) v.forEach(walkJ); else if (v && typeof v === 'object') { for (const [k, x] of Object.entries(v)) { out.add(movNorm(k)); walkJ(x); } } }; walkJ(JSON.parse(fs.readFileSync(path.join(root, 'gates', 'frozen.json'), 'utf8'))); return out; } catch (e) { if (e?.code === 'ENOENT') return new Set(); return noteFault('topology_fiber.frozen', e, new Set()); }
}

/**
 * 防“越想越傻”中心调节器：从任意可动节点出发，按真实异构图拉出 1 跳直接牵连 + 2 跳次级牵连，
 * 给出精确验真命令与 ≤3 条有界调节动作。node 不在蛛网内时 found:false，不编造牵连。
 */
export function centralAdjustFromNode(rootDir, node, { changeIntent = '' } = {}) {
  const root = path.resolve(rootDir ?? '.'); let n = movNorm(node);
  if (/^[A-Za-z]:\//.test(n) || n.startsWith('/')) { const r = movNorm(path.relative(root, n)); if (!r.startsWith('..')) n = r; }
  const g = scanAllMovableNodes(root); const kindOf = new Map(g.nodes.map((x) => [x.id, x.kind])); const found = kindOf.has(n);
  const guard = { maxGroundedSteps: 3, rule: '禁止脱离蛛网空想：只改 directRing 内核实过的文件，每步必跑 requiredVerifyCommands 拿实测反馈' };
  const empty = movGroup([], kindOf);
  if (!found) return { node: n, kind: null, found: false, changeIntent: String(changeIntent ?? ''), directRing: empty, secondaryRing: empty, requiredVerifyCommands: [], antiOverthinkGuard: guard, rebalanceActions: [{ risk: 'high', action: `${n || '(空)'} 不在蛛网 8 类可动节点内：先确认路径（相对仓根）再调节，不要凭空推断牵连`, files: [] }] };
  const adj = new Map(g.nodes.map((x) => [x.id, new Set()])); for (const e of g.edges) { adj.get(e.from).add(e.to); adj.get(e.to).add(e.from); }
  const d1 = new Set(adj.get(n)); const d2 = new Set(); for (const a of d1) for (const b of adj.get(a)) if (b !== n && !d1.has(b)) d2.add(b);
  const direct = movGroup(d1, kindOf); const secondary = movGroup(d2, kindOf);
  const frozen = movFrozen(root); const touched = [n, ...d1]; const frozenHit = touched.filter((f) => frozen.has(f));
  const tests = [...new Set([...(kindOf.get(n) === 'test' ? [n] : []), ...direct.test, ...(direct.test.length ? [] : secondary.test.slice(0, 3))])].slice(0, 6);
  const cmds = tests.map((t) => `node --test ${t}`);
  if (touched.some((f) => ['rule_doc', 'config'].includes(kindOf.get(f)))) cmds.push('node gates/l0_precommit.mjs');
  if (frozenHit.length) cmds.push('node gates/l2_release.mjs');
  const cross = [...d1].filter((f) => kindOf.get(f) !== kindOf.get(n));
  const acts = [];
  if (frozenHit.length) acts.push({ score: 3, risk: 'high', action: `涉及冻结文件 ${frozenHit.join(', ')}：改前确认冻结口径，改后必跑 node gates/l2_release.mjs`, files: frozenHit });
  if (tests.length) acts.push({ score: 2, risk: 'medium', action: `先读并跑绑定测试 ${tests.join(', ')} 取基线，再改 ${n}`, files: tests });
  if (cross.length) acts.push({ score: 2, risk: 'medium', action: `${n}（${kindOf.get(n)}）牵连跨类节点 ${cross.slice(0, 5).join(', ')}：同步核对口径${changeIntent ? `（意图：${String(changeIntent).slice(0, 80)}）` : ''}`, files: cross.slice(0, 5) });
  acts.push({ score: 1, risk: 'low', action: d1.size ? `只在 directRing（${d1.size} 个）内改动，secondaryRing（${d2.size} 个）仅读不改` : `${n} 在蛛网中无牵连：只改它本身并跑 node gates/l0_precommit.mjs`, files: [n] });
  if (!d1.size && !cmds.length) cmds.push('node gates/l0_precommit.mjs');
  const rebalanceActions = acts.sort((a, b) => b.score - a.score).slice(0, 3).map(({ score, ...r }) => r);
  return { node: n, kind: kindOf.get(n), found: true, changeIntent: String(changeIntent ?? ''), directRing: direct, secondaryRing: secondary, requiredVerifyCommands: [...new Set(cmds)], antiOverthinkGuard: guard, rebalanceActions };
}

// ───────── 泡内/泡壁拓扑区分 + 蛛网外侧测流速（参考 Nature Communications 2025 侧线流速梯度感知 + 主动推理马尔可夫毯）─────────
// wall = 直接接触外部世界的边界层；interior = 内部计算/核/状态。流速全部来自真实可观测量（mtime、日志尾部），只读，不写盘。
const WALL_KINDS = new Set(['ui', 'ci', 'script', 'config', 'route']);
const WALL_CODE_RE = /(?:^|\/)(?:proxy|mcp_bridge|mcp_server|cli)\.mjs$|_routes\.mjs$/;
const FLUX_LOGS = ['execution_receipts.jsonl', 'decisions.jsonl', 'plane_events.jsonl'];
const FLUX_TAIL_BYTES = 65536;
export const FLOW_REGIMES = ['CALM_INTERIOR', 'STEADY_CURRENT', 'BOUNDARY_SURGE', 'HIGH_TURBULENCE'];
const r3 = (x) => Math.round(x * 1000) / 1000;
/** 节点属于泡壁还是泡内：ui/ci/script/config 与对外入口/路由/MCP 代码 = wall，其余 = interior。 */
export const membraneLayerOf = (id, kind) => (WALL_KINDS.has(kind) || (kind === 'code' && WALL_CODE_RE.test(id)) ? 'wall' : 'interior');

/** 有界尾部读取：只读文件末尾 maxBytes，丢掉可能被截断的首行；缺文件返回 []。 */
function tailLines(file, maxBytes = FLUX_TAIL_BYTES) {
  let fd; try {
    fd = fs.openSync(file, 'r'); const size = fs.fstatSync(fd).size; const len = Math.min(size, maxBytes); const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len); const lines = buf.toString('utf8').split(/\r?\n/);
    if (size > len) lines.shift(); return lines.filter((l) => l.trim());
  } catch { return []; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch (e) { noteFault('topology_fiber.close', e, null); } }
}
function isErrorEvent(o) {
  const p = o?.payload && typeof o.payload === 'object' ? o.payload : {};
  const status = Number(o?.status ?? p.status); const flags = [o?.outcome, o?.result, o?.verdict, o?.level, p.outcome, p.result, p.verdict, p.level, o?.kind, p.kind].map((x) => String(x ?? ''));
  return o?.ok === false || p.ok === false || !!o?.error || !!p.error || (Number.isFinite(status) && status >= 400) || flags.some((s) => /error|fail/i.test(s));
}
function measureRuntimeFlux(dataDir, windowMs, now) {
  const out = { dataDirPresent: false, recentEvents: 0, errorEvents: 0, errorRate: 0, eventsPerMin: 0, bySource: Object.fromEntries(FLUX_LOGS.map((f) => [f, 0])) };
  if (!dataDir) return out; const dir = path.resolve(dataDir); try { out.dataDirPresent = fs.statSync(dir).isDirectory(); } catch { return out; }
  for (const name of FLUX_LOGS) for (const line of tailLines(path.join(dir, name))) {
    let o; try { o = JSON.parse(line); } catch { continue; } if (!o || typeof o !== 'object') continue;
    const t = Date.parse(o.ts ?? o.at ?? o.time ?? ''); if (Number.isFinite(t) && now - t > windowMs) continue; // 有时间戳且早于窗口 → 不算近期
    out.recentEvents++; out.bySource[name]++; if (isErrorEvent(o)) out.errorEvents++;
  }
  out.errorRate = out.recentEvents ? r3(out.errorEvents / out.recentEvents) : 0; out.eventsPerMin = r3(out.recentEvents / (windowMs / 60000)); return out;
}
function analyzeBoundary(root, g, { dataDir = null, windowMs = 3600000, now = Date.now() } = {}) {
  const win = Number.isFinite(Number(windowMs)) && Number(windowMs) > 0 ? Number(windowMs) : 3600000;
  const layerOf = new Map(g.nodes.map((n) => [n.id, membraneLayerOf(n.id, n.kind)])); const wallByKind = {}; let wallCount = 0; let interiorCount = 0;
  const active = [];
  for (const n of g.nodes) {
    if (layerOf.get(n.id) === 'wall') { wallCount++; wallByKind[n.kind] = (wallByKind[n.kind] ?? 0) + 1; } else interiorCount++;
    let m = 0; try { m = fs.statSync(path.join(root, n.id)).mtimeMs; } catch { continue; }
    if (now - m <= win) active.push({ id: n.id, kind: n.kind, layer: layerOf.get(n.id), ageMs: Math.max(0, Math.round(now - m)) });
  }
  const wallChanged = active.filter((a) => a.layer === 'wall').length; const interiorChanged = active.length - wallChanged;
  const hotspots = active.sort((a, b) => a.ageMs - b.ageMs || a.id.localeCompare(b.id)).slice(0, 5);
  const changeFlux = { windowMs: win, activeNodes: wallChanged + interiorChanged, wallChanged, interiorChanged, changesPerHour: r3((wallChanged + interiorChanged) / (win / 3600000)), hotspots };
  const runtimeFlux = measureRuntimeFlux(dataDir, win, now);
  const wallActiveRatio = wallCount ? r3(wallChanged / wallCount) : 0;
  const pressureGradient = r3(Math.min(1, 0.4 * wallActiveRatio + 0.6 * runtimeFlux.errorRate));
  const turbulent = (runtimeFlux.recentEvents >= 3 && runtimeFlux.errorRate >= 0.3) || runtimeFlux.eventsPerMin >= 60;
  const flowRegime = turbulent ? 'HIGH_TURBULENCE' : (wallActiveRatio >= 0.25 || pressureGradient >= 0.25) ? 'BOUNDARY_SURGE' : (changeFlux.activeNodes > 0 || runtimeFlux.recentEvents > 0) ? 'STEADY_CURRENT' : 'CALM_INTERIOR';
  const ext = runtimeFlux.recentEvents > 0;
  const dominantDirection = !wallChanged && !interiorChanged ? (ext ? 'exterior->wall(ui/api)' : 'balanced') : interiorChanged > 2 * wallChanged ? 'interior->wall(core_refactor)' : (wallChanged > 2 * interiorChanged || ext) ? 'exterior->wall(ui/api)' : 'balanced';
  const positioningAdvice = { CALM_INTERIOR: '内外平静：可沿 interior 稳步推进，改前仍先读 directRing', STEADY_CURRENT: '稳定层流：顺着最近变更的热点游，改动后只跑受影响节点的绑定测试', BOUNDARY_SURGE: '泡壁高流速冲击：先稳住 wall 侧（路由/UI/配置）并跑门禁，再动 interior', HIGH_TURBULENCE: '高湍流：停止扩大改动面，先查错误回执定位出错的泡壁入口，修稳后再继续' }[flowRegime];
  return { ok: true, readOnly: true, rootDir: root, windowMs: win, totalMovableNodes: g.totalMovableNodes, wallCount, interiorCount, wallByKind, wallActiveRatio, changeFlux, runtimeFlux, worldLocalization: { pressureGradient, flowRegime, dominantDirection, positioningAdvice } };
}
/** 泡内 vs 泡壁切分 + 蛛网外侧测流速（只读、有界尾部读取）。 */
export function measureBoundaryFlow(rootDir, opts = {}) {
  const root = path.resolve(rootDir ?? '.'); return analyzeBoundary(root, scanAllMovableNodes(root), opts);
}
