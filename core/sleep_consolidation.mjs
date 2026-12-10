// core/sleep_consolidation.mjs — 睡眠整合（零依赖 · 独立可拆卸）
// 铁律：MDL（描述长度 = 节点数 + 边数 + 世界模型规则数）下降才算压缩；
//       合并重复因果规则后，若任何「前态 -> 后态」可达关系丢失 = 退化，整体原样回滚。
// 本层只改传入的 graph / worldModel，不碰文件。
const CAUSAL = new Set(['requires', 'causes']);
const sig = (n) => JSON.stringify([[...(n.preStates ?? [])].sort(), n.action ?? '', [...(n.postStates ?? [])].sort()]);

/** 描述长度：越小越简洁。 */
export function mdlCost(graph, worldModel) {
  const rulesObj = worldModel?.snapshot ? worldModel.snapshot()?.rules : null;
  const rules = rulesObj && typeof rulesObj === 'object' ? Object.keys(rulesObj).length : 0;
  return graph.nodes.size + graph.edges.length + rules;
}

/** 因果可达对 "from>to"（只沿 requires/causes），用于退化检测。
 *  只比较「状态 -> 状态」：规则/情景节点是内部实现，合并掉重复规则不算丢失可达（否则任何合并都被误判退化）。 */
export function reachablePairs(graph, internalIds = null) {
  const internal = internalIds ?? new Set([...graph.nodes.values()].filter((n) => n.layer).map((n) => n.id));
  const adj = new Map();
  for (const e of graph.edges) if (CAUSAL.has(e.relation)) (adj.get(e.from) ?? adj.set(e.from, []).get(e.from)).push(e.to);
  const pairs = new Set();
  for (const start of adj.keys()) {
    const seen = new Set([start]); const q = [start];
    while (q.length) for (const nx of adj.get(q.shift()) ?? []) if (!seen.has(nx)) { seen.add(nx); q.push(nx); if (!internal.has(start) && !internal.has(nx)) pairs.add(`${start}>${nx}`); }
  }
  return pairs;
}

/** 默认压缩器：同签名（pre/action/post 相同）的 CausalRule 合并到置信度最高者，边改指向并去重。 */
export function mergeDuplicateRules(graph) {
  const groups = new Map();
  for (const n of graph.nodes.values()) if (n.layer === 'CausalRule' && !n.archived) (groups.get(sig(n)) ?? groups.set(sig(n), []).get(sig(n))).push(n);
  const alias = new Map();
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const keep = [...list].sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))[0];
    for (const d of list) if (d !== keep) { alias.set(d.id, keep.id); graph.nodes.delete(d.id); }
  }
  if (!alias.size) return 0;
  const seen = new Set();
  graph.edges = graph.edges.map((e) => ({ ...e, from: alias.get(e.from) ?? e.from, to: alias.get(e.to) ?? e.to }))
    .filter((e) => { const k = `${e.from}>${e.relation}>${e.to}`; if (e.from === e.to || seen.has(k)) return false; seen.add(k); return true; });
  return alias.size;
}

/**
 * 睡眠整合：快照 -> 压缩 -> 对账 -> 退化即回滚。
 * @param {{ worldModel?:object, graph:object, compress?:(graph, worldModel)=>number }} p  compress 可注入（测试退化回滚用）
 * @returns {{ consolidated:boolean, rolledBack:boolean, merged:number, mdlBefore:number, mdlAfter:number, lostPairs:string[] }}
 */
export function runSleepConsolidation({ worldModel = null, graph, compress = mergeDuplicateRules } = {}) {
  if (!graph?.nodes || !Array.isArray(graph.edges)) throw new Error('runSleepConsolidation: 需要 graph（createWorldGraph 产物）');
  const snap = { nodes: structuredClone(graph.nodes), edges: structuredClone(graph.edges), wm: worldModel?.snapshot ? worldModel.snapshot() : null };
  const mdlBefore = mdlCost(graph, worldModel);
  const internal = new Set([...graph.nodes.values()].filter((n) => n.layer).map((n) => n.id)); // 压缩前的内部节点集合，前后用同一份比较
  const before = reachablePairs(graph, internal);
  const rollback = (lostPairs = []) => {
    graph.nodes = snap.nodes; graph.edges = snap.edges;
    if (snap.wm && typeof worldModel?.restore === 'function') worldModel.restore(snap.wm);
    return { consolidated: false, rolledBack: true, merged: 0, mdlBefore, mdlAfter: mdlBefore, lostPairs };
  };
  let merged = 0; let after; let mdlAfter;
  try {
    merged = compress(graph, worldModel) || 0;
    after = reachablePairs(graph, internal);
    mdlAfter = mdlCost(graph, worldModel);
  } catch (e) {
    rollback([]);
    throw e;
  }
  const lostPairs = [...before].filter((p) => !after.has(p));
  if (lostPairs.length || mdlAfter > mdlBefore) return rollback(lostPairs);
  return { consolidated: merged > 0 && mdlAfter < mdlBefore, rolledBack: false, merged, mdlBefore, mdlAfter, lostPairs: [] };
}
export const unSleepConsolidation = runSleepConsolidation; // 任务书里首字母被转义吞掉，两个名字都保留
