// core/negative_space.mjs — 大包《负空间单独成层 + 双向汇合检索》（零依赖 · 独立可拆卸）
//
// 核心铁律：
//   1. 反链和禁忌是"排除闸门"，绝不混进正链污染检索；拆掉负空间层检索照跑，只是会踩已知死路。
//   2. 高维不迈步，只画框：P(网 | 目的态) 只用来定方向、剪候选（topNets），绝不逐点搜索。
//   3. 低维在框里迈步：前向(pre)展开 + 后向(post)倒排，两个搜索在中间状态相遇 -> 拼成候选路径。
//   4. 省路不是感觉，是"展开节点数"这个数：每层都报 visitedNodes / savedRatio / prunedCount。
//
// 兼容：createBloomGate / readNegativeSpace / addAntiChain / addTaboo / isDeadEnd / bidirectionalMeet 前 5 个签名不变；
//       bidirectionalMeet 返回新增字段（ok/path/visitedNodes/prunedByNegative 保留原样，只扩不缩）
// 新增：topNets / buildProducerIndex / producers / enablers / joinSearchFronts / searchMetrics / LOOKUP_SCAN_BASELINE
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const NEGATIVE_FILE = 'negative_space.json';
/** 单向全库扫描的等价代价基准（用于算剪枝率：没剪枝时 visitedNodes 就是全部链数） */
export const LOOKUP_SCAN_BASELINE = 'full-scan-all-chains';

const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, '');
const asArray = (v) => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]);
const uniq = (arr) => [...new Set(arr.filter(Boolean))];

// ── 负空间：布隆 O(1) 预筛 ─────────────────────────────────────────────────
/** 轻量确定性布隆过滤器（256 bit，3 哈希）：O(1) 判"这是不是已知死路"。可 when(fn) 增量补键，不重建。 */
export function createBloomGate(keys = []) {
  const bits = new Uint8Array(32); // 256 bits
  const setBit = (k) => {
    const h = crypto.createHash('sha256').update(norm(k)).digest();
    for (let i = 0; i < 3; i++) {
      const idx = ((h[i * 2] << 8) | h[i * 2 + 1]) % 256;
      bits[idx >> 3] |= 1 << (idx & 7);
    }
  };
  const mightContain = (k) => {
    const h = crypto.createHash('sha256').update(norm(k)).digest();
    for (let i = 0; i < 3; i++) {
      const idx = ((h[i * 2] << 8) | h[i * 2 + 1]) % 256;
      if (!(bits[idx >> 3] & (1 << (idx & 7)))) return false;
    }
    return true;
  };
  let count = 0;
  for (const k of Array.isArray(keys) ? keys : []) if (k) { setBit(k); count++; }
  return {
    mightContain,
    add(k) { if (k) { setBit(k); count++; } },
    get size() { return count; },
    bitCount() { let n = 0; for (const b of bits) n += (b & 0xff).toString(2).split('1').length - 1; return n; },
  };
}

const _nsCache = new Map(); // file -> { mtimeMs, size, json }
/** 按 mtimeMs+size 缓存原文解析；每次返回浅拷贝数组，调用方 push 不会污染缓存 */
export function readNegativeSpace(dataDir) {
  const file = path.join(String(dataDir), NEGATIVE_FILE);
  try {
    const st = fs.statSync(file);
    let hit = _nsCache.get(file);
    if (!hit || hit.mtimeMs !== st.mtimeMs || hit.size !== st.size) {
      hit = { mtimeMs: st.mtimeMs, size: st.size, json: JSON.parse(fs.readFileSync(file, 'utf8')) };
      _nsCache.set(file, hit);
    }
    return { antiChains: [...asArray(hit.json?.antiChains)], taboos: [...asArray(hit.json?.taboos)] };
  } catch { _nsCache.delete(file); return { antiChains: [], taboos: [] }; }
}

/** 只读：取持久化禁忌文本（taboos 里的字符串，或对象的 pattern）；文件缺失/损坏返回空数组，绝不抛错、绝不写盘。 */
export const persistedTaboos = (dataDir) => {
  try { return uniq(readNegativeSpace(dataDir).taboos.map((t) => String(typeof t === 'string' ? t : t?.pattern ?? '').trim())); } catch { return []; }
};

function writeNegativeSpace(dataDir, ns) {
  const file = path.join(String(dataDir), NEGATIVE_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(ns, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  _nsCache.delete(file);
  _bloomCache.delete(file); // Windows 文件系统 mtime 粒度粗，写完必须主动清缓存防读到旧快照
}

/** anti-chain 键 = 排序后的 pre 集合 + action（同一死路的同义写法必须落同键，否则布隆预筛会漏） */
export const antiChainKey = (pre = [], action = '') =>
  `${uniq(asArray(pre).map(norm).sort())}=>${norm(action)}`;

export function addAntiChain(dataDir, opts) {
  const { pre = [], action = '', failReason = '', source = 'runtime', net = '' } = opts ?? {};
  const ns = readNegativeSpace(dataDir);
  const key = antiChainKey(pre, action);
  if (!ns.antiChains.some((x) => x.key === key)) {
    ns.antiChains.push({
      key, pre: asArray(pre), action: String(action), failReason: String(failReason),
      source: String(source || 'runtime'), net: String(net || ''), ts: new Date().toISOString(),
    });
    writeNegativeSpace(dataDir, ns);
  }
  return { ok: true, key, totalAntiChains: ns.antiChains.length };
}

/** 禁忌三级：user / team / industry（scope），只做安全子串匹配 */
export function addTaboo(dataDir, opts) {
  const { pattern, reason = '', scope = 'global', level = '' } = opts ?? {};
  const ns = readNegativeSpace(dataDir);
  const p = String(pattern || '').trim();
  const sc = String(level || scope || 'global');
  if (p && !ns.taboos.some((t) => t.pattern === p && String(t.scope) === sc)) {
    ns.taboos.push({ pattern: p, reason: String(reason), scope: sc, ts: new Date().toISOString() });
    writeNegativeSpace(dataDir, ns);
  }
  return { ok: true, totalTaboos: ns.taboos.length };
}

const _bloomCache = new Map(); // file -> { mtimeMs, ns, bloom }
function loadNegativeCached(dataDir) {
  const file = path.join(String(dataDir), NEGATIVE_FILE);
  let mtimeMs = 0;
  try { mtimeMs = fs.statSync(file).mtimeMs; } catch { mtimeMs = 0; }
  const hit = _bloomCache.get(file);
  if (hit && hit.mtimeMs === mtimeMs) return hit;
  const ns = readNegativeSpace(dataDir);
  const entry = { mtimeMs, ns, bloom: createBloomGate(ns.antiChains.map((x) => x.key)) };
  _bloomCache.set(file, entry);
  return entry;
}

/**
 * O(1) 缓存布隆预筛 + 精确反链/禁忌复核。
 * 禁忌匹配只走 split('|') + includes 的安全子串路径，彻底防 ReDoS（绝不 new RegExp 用户可控 pattern）。
 */
export function isDeadEnd(dataDir, { pre = [], action = '' } = {}) {
  const { ns, bloom } = loadNegativeCached(dataDir);
  const key = antiChainKey(pre, action);
  if (bloom.mightContain(key)) {
    const exact = ns.antiChains.find((x) => x.key === key);
    if (exact) return { dead: true, kind: 'anti_chain', reason: exact.failReason, hit: exact };
  }
  const actLow = String(action || '').toLowerCase();
  for (const t of ns.taboos) {
    const tokens = String(t.pattern || '').split('|').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (tokens.some((tok) => actLow.includes(tok))) return { dead: true, kind: 'taboo', reason: t.reason, hit: t };
  }
  return { dead: false };
}

// ── 链的取景：net（网）与 pre/post 归一 ─────────────────────────────────────
const chainId = (c) => String(c?.id ?? c?.name ?? c?.chainId ?? '');
const chainNet = (c) => String(c?.net ?? c?.network ?? c?.domain ?? '').trim().toLowerCase() || chainId(c).toLowerCase();
const chainPres = (c) => uniq(asArray(c?.pre).map(norm));
const chainPosts = (c) => uniq(asArray(c?.post).map(norm));

/**
 * 高维贝叶斯：P(网 | 目的态) —— 只定方向、只画框，不迈步。
 * 先验来自：① 链自带 goals/goalTargets 命中 ② 网的先验权重 prior ③ 后向倒排能产出目的态的密度
 * 用对数线性打分再 softmax 归一成后验概率（纯确定性，无随机，可重放）。
 * @returns {{ net:string, score:number, posterior:number, density:number, goalHit:boolean, chains:number }[]} 长度 <= k
 */
export function topNets(goal, nets = [], k = 2) {
  const g = norm(goal);
  const list = asArray(nets);
  if (!g || !list.length) return [];
  const scored = list.map((n) => {
    const net = String(n?.net ?? n?.name ?? n?.id ?? n ?? '').trim();
    const chains = asArray(n?.chains);
    const prior = Number(n?.prior ?? n?.weight ?? 1) || 1;
    let goalHit = 0;
    let density = 0;
    for (const c of chains) {
      const goals = uniq(asArray(c?.goals ?? c?.goalTargets ?? c?.goal).map(norm));
      if (goals.includes(g)) goalHit += 1;
      if (chainPosts(c).includes(g)) density += 1;
    }
    const score = Math.log(prior + 1) + 2 * goalHit + 0.5 * density;
    return { net, score, density, goalHit: goalHit > 0, chains: chains.length, prior };
  });
  // 后验：softmax(score)，用于"该走哪几个子目标"的判断依据
  const max = Math.max(...scored.map((s) => s.score));
  const exps = scored.map((s) => Math.exp(s.score - max));
  const sum = exps.reduce((a, b) => a + b, 0) || 1;
  const withPost = scored.map((s, i) => ({ ...s, posterior: Number((exps[i] / sum).toFixed(4)) }));
  withPost.sort((a, b) => b.score - a.score || b.posterior - a.posterior || a.net.localeCompare(b.net));
  const kk = Math.max(1, Math.floor(Number(k) || 2));
  // ★ 只剪"薄"网：全部分数相同时保留 k 个而不是清空（宁可不剪，不许把候选砍成空）
  return withPost.slice(0, kk);
}

/** 后向倒排索引：post 状态 -> 能产出它的链（R1） */
export function buildProducerIndex(chains = []) {
  const idx = new Map();
  for (const c of asArray(chains)) {
    for (const po of chainPosts(c)) {
      const arr = idx.get(po) || [];
      arr.push(c);
      idx.set(po, arr);
    }
  }
  return idx;
}

/** producers(post)：单独查一个 post 能单独测（拆掉它就退化为全库扫描） */
export function producers(index, post) {
  if (index instanceof Map) return index.get(norm(post)) || [];
  return buildProducerIndex(index).get(norm(post)) || [];
}

/** 前向展开：当前状态能直接触发的链 */
export function enablers(chains = [], states = []) {
  const s = new Set(asArray(states).map(norm).filter(Boolean));
  return asArray(chains).filter((c) => {
    const pres = chainPres(c);
    return pres.length > 0 && pres.every((p) => s.has(p));
  });
}

/**
 * 双向汇合（五步流水线）：
 *   ① 负空间预筛砍死路 → ② 高维定方向只留 top-k 网 → ③ 后向倒排(post→链) →
 *   ④ 前向展开(pre→链) BFS depth 层 → ⑤ 两个搜索在中间状态相遇，拼成最短可行链
 * 单向代价 ≈ b^d，这个实现是 2 * b^(d/2) 的骨架：两侧各展开一半深度，中间相遇即返回。
 *
 * @param {{startStates?:string[], goalPost?:string, goal?:string, chains?:object[], dataDir?:string, maxDepth?:number, topK?:number, nets?:object[]}} opts
 * @returns {{ ok, path, visitedNodes, savedRatio, searchedNodes, totalChains, prunedByNegative, prunedByNets, depth, meetsAt, metrics }}
 */
export function bidirectionalMeet(opts) {
  const {
    startStates = [], goalPost = '', goal = '', chains = [], dataDir = '',
    maxDepth = 4, topK = 2, nets = null, useTopNets = true,
  } = opts ?? {};
  const startSet = new Set(asArray(startStates).map(norm).filter(Boolean));
  const goalState = norm(goalPost || goal);
  const all = asArray(chains);
  const t0 = typeof process?.hrtime?.bigint === 'function' ? process.hrtime.bigint() : 0n;

  // ① 负空间预筛：布隆 O(1) 砍已知死路（拆掉此层检索照跑，只是会踩坑）
  const prunedByNegative = [];
  const alive = [];
  for (const c of all) {
    if (dataDir) {
      const chk = isDeadEnd(dataDir, { pre: asArray(c.pre), action: chainId(c) });
      if (chk.dead) { prunedByNegative.push({ chainId: chainId(c), reason: chk.reason, kind: chk.kind }); continue; }
    }
    alive.push(c);
  }

  // ② 高维定方向：只保留命中 top-k 网的链（宁可不剪，不许砍成空）
  let prunedByNets = [];
  let direction = [];
  let pool = alive;
  if (useTopNets) {
    const netTable = asArray(nets).length
      ? asArray(nets)
      : [...new Map(alive.map((c) => [chainNet(c), { net: chainNet(c), chains: [] }])).values()]
        .map((n) => ({ ...n, chains: alive.filter((c) => chainNet(c) === n.net) }));
    direction = topNets(goalState, netTable, topK);
    if (direction.length && alive.length) {
      const allowed = new Set(direction.map((d) => norm(d.net)));
      const kept = alive.filter((c) => allowed.has(norm(chainNet(c))));
      if (kept.length) {
        prunedByNets = alive.filter((c) => !allowed.has(norm(chainNet(c)))).map((c) => ({ chainId: chainId(c), net: chainNet(c) }));
        pool = kept;
      }
    }
  }

  // ③ 后向倒排索引（post -> 链）
  const index = buildProducerIndex(pool);
  let visitedNodes = 0;
  const visit = () => { visitedNodes += 1; };
  for (const c of pool) visit(); // 建索引 = 每链读一次

  // 直接一步到底的快速路
  const directHit = pool.find((c) => chainPosts(c).includes(goalState) && chainPres(c).every((p) => startSet.has(p)));
  if (directHit) {
    visit();
    return finish([directHit], { goalState, meetsAt: goalState, depth: 1, direction });
  }

  // ④ 前向 BFS（从当前态出发，最多 maxDepth 层），记录到每个中间状态的最短前缀
  const fwdPaths = new Map(); // state -> chain[]
  let frontier = new Set(startSet);
  const seenStates = new Set(frontier);
  for (let depth = 1; depth <= maxDepth; depth++) {
    const nextFrontier = new Set();
    for (const c of pool) {
      const pres = chainPres(c);
      if (!pres.length || !pres.every((p) => frontier.has(p))) continue;
      visit();
      for (const po of chainPosts(c)) {
        if (fwdPaths.has(po) || startSet.has(po)) continue;
        // 前缀 = 每个前置状态的最短路径拼起来 + 本链
        const prefix = [];
        let ok = true;
        for (const p of pres) {
          if (startSet.has(p)) continue;
          const pp = fwdPaths.get(p);
          if (!pp) { ok = false; break; }
          for (const x of pp) if (!prefix.includes(x)) prefix.push(x);
        }
        if (!ok) continue;
        fwdPaths.set(po, [...prefix, c]);
        nextFrontier.add(po);
      }
    }
    if (!nextFrontier.size) break;
    frontier = nextFrontier;
    for (const s of nextFrontier) seenStates.add(s);
  }

  // ⑤ 后向 BFS（从目的态反推），一旦碰到前向已到达的状态 -> 汇合
  const bwdPaths = new Map(); // state -> chain[]（从该状态到 goal 的链）
  let bFrontier = new Set([goalState]);
  const bSeen = new Set(bFrontier);
  for (let depth = 1; depth <= maxDepth; depth++) {
    const nextB = new Set();
    for (const s of bFrontier) {
      // 前向已经能到 s -> 立刻汇合
      if (fwdPaths.has(s)) {
        const prefix = fwdPaths.get(s);
        const suffix = bwdPaths.get(s) || [];
        return finish([...prefix, ...suffix], { goalState, meetsAt: s, depth: prefix.length + suffix.length, direction });
      }
      for (const c of producers(index, s)) {
        visit();
        const pres = chainPres(c);
        if (!pres.length) continue;
        const suffix = bwdPaths.get(s) || [];
        const chainToGoal = [c, ...suffix];
        for (const p of pres) {
          if (startSet.has(p)) {
            // 后向直接碰到起点 -> 起点侧已经满足，拼成完整链
            const prefix = fwdPaths.get(p) || [];
            return finish([...prefix, ...chainToGoal], { goalState, meetsAt: p, depth: prefix.length + chainToGoal.length, direction });
          }
          if (fwdPaths.has(p) && p !== s) {
            return finish([...fwdPaths.get(p), ...chainToGoal], { goalState, meetsAt: p, depth: c ? 2 : 0, direction });
          }
          if (!bSeen.has(p)) { bwdPaths.set(p, chainToGoal); nextB.add(p); }
        }
      }
    }
    if (!nextB.size) break;
    bFrontier = nextB;
    for (const s of nextB) bSeen.add(s);
  }

  return finish([], { goalState, meetsAt: '', depth: 0, direction });

  // ── 统一收尾：所有节点数/剪枝率指标都在这里算，绝不各算一套 ──────────────
  function finish(path, { meetsAt, depth, direction: dir }) {
    const totalChains = all.length;
    const searchedNodes = visitedNodes;
    // 单向全库扫描的等价代价 = 所有链都访问一次；savedRatio = 1 - 实际/全扫
    const baseline = Math.max(1, totalChains);
    const savedRatio = Number(Math.max(0, Math.min(1, 1 - searchedNodes / baseline)).toFixed(3));
    const prunedCount = prunedByNegative.length + prunedByNets.length;
    const elapsedMs = typeof process?.hrtime?.bigint === 'function'
      ? Number(process.hrtime.bigint() - t0) / 1e6
      : 0;
    const dedupPath = path.filter((c, i) => path.indexOf(c) === i);
    return {
      ok: dedupPath.length > 0,
      path: dedupPath,
      // ★ 保留旧字段名（老调用方按 visitedNodes 读数）
      visitedNodes: searchedNodes,
      savedRatio,
      searchedNodes,
      totalChains,
      baseline: LOOKUP_SCAN_BASELINE,
      meetsAt: meetsAt || '',
      depth: Number(depth) || dedupPath.length,
      direction: dir || [],
      prunedByNegative,
      prunedByNets,
      prunedCount,
      pruneRatio: Number((prunedCount / Math.max(1, totalChains)).toFixed(3)),
      metrics: {
        visitedNodes: searchedNodes,
        savedRatio,
        prunedCount,
        pruneRatio: Number((prunedCount / Math.max(1, totalChains)).toFixed(3)),
        chainCount: dedupPath.length,
        elapsedMs: Number(elapsedMs.toFixed(3)),
      },
    };
  }
}

/** 省路指标的独立入口（R4）：给一批检索结果算出汇总指标 */
export function searchMetrics(results = []) {
  const list = asArray(results).filter(Boolean);
  const ok = list.filter((r) => r.ok);
  const avg = (f) => (list.length ? Number((list.reduce((a, b) => a + (Number(f(b)) || 0), 0) / list.length).toFixed(3)) : 0);
  return {
    runs: list.length,
    hitRate: Number((ok.length / Math.max(1, list.length)).toFixed(3)),
    firstHitUsable: Number((ok.filter((r) => (r.path || []).length <= 2).length / Math.max(1, ok.length)).toFixed(3)),
    avgVisitedNodes: avg((r) => r.visitedNodes ?? r.searchedNodes),
    avgSavedRatio: avg((r) => r.savedRatio),
    avgPruneRatio: avg((r) => r.pruneRatio),
    maxElapsedMs: list.length ? Math.max(...list.map((r) => Number(r.metrics?.elapsedMs) || 0)) : 0,
  };
}
