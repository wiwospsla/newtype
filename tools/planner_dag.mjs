// tools/planner_dag.mjs — 大包规划层 DAG 路径拼贴器 + 三层学习（严格外置在 tools/，绝不塞进 proxy.mjs 把核心搞胖）
// 红线：①按 post 建 O(1) 哈希索引查产物（未命中再用「目的态归一+包含」兜一次，仍是查索引、不做相似度搜索），pre 不满足就递归当子目标展开（带循环检测与深度上限）；
// ②缺口三分法：缺链=能力（agent 自己合成）、缺数据=信息（agent 自己去查），只有多条等价价值冲突才问用户一次；
// ③五维 P/C/O/L/I + Pareto 剪枝，给主路径 + 互不支配备选集，每个节点打成标准 Envelope 直接送进笼子；④三层学习 ΔW = η_d·r·s 与 η_d 自调。
import { createEnvelope } from '../cage-app/prediction_gate.mjs';

export const LEARNING_EPS = 0.25;
export const ETA_MIN = 0.02;
export const ETA_MAX = 0.8;
export const ETA_DEFAULT = 0.1;
export const ALPHA_DEFAULT = 0.1;
const MAX_PATHS = 6;
const MAX_DEPTH = 12;
const FANOUT = 3;
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const clamp01 = (v) => Math.max(0, Math.min(1, num(v, 0)));
const toList = (v) => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]).map((x) => String(x).trim()).filter(Boolean);
const key = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, '');
// 目的话归一：只剥独立量词/动词前缀，避免误伤「有效性报告」这类实词开头
const coreKey = (s) => key(String(s ?? '').replace(/^(?:先|再)?(?:有一份|拥有|拿到|得到|生成|产出|完成|做好|make\s+|get\s+|produce\s+)/i, ''));

/** 目的态 → 链 的 O(1) 哈希倒排索引（产物一给出就查得到，绝不按文本相似度现搜） */
export function buildPostIndex(chains = []) {
  const index = new Map();
  (Array.isArray(chains) ? chains : []).forEach((c, i) => {
    if (!c || typeof c !== 'object') return;
    const chain = { ...c, id: String(c.id || `chain-${i + 1}`) };
    for (const p of toList(chain.post)) {
      const k = key(p);
      if (!k) continue;
      const arr = index.get(k) || [];
      if (!arr.some((x) => x.id === chain.id)) arr.push(chain);
      index.set(k, arr);
    }
  });
  return index;
}
/** 查产物：先哈希精确命中，未命中再用归一后的包含兜一次（只在精确没命中时兜，普通情况仍是 O(1)） */
const lookup = (index, post) => {
  const k = key(post);
  const ck = coreKey(post);
  const direct = index.get(k) || (ck && ck !== k ? index.get(ck) : null);
  if (direct) return direct;
  const out = [];
  for (const [ik, arr] of index) {
    const ick = coreKey(ik);
    if (!(ik.length >= 2 && (k.includes(ik) || ik.includes(k))) && !(ck.length >= 2 && ick.length >= 2 && (ck.includes(ick) || ick.includes(ck)))) continue;
    for (const c of arr) if (!out.some((x) => x.id === c.id)) out.push(c);
  }
  return out;
};

/** 缺口三分法的前两分：缺链=能力（自己合成），缺数据/信息=信息（自己去查）；价值缺口只由等价冲突产生 */
const gapOf = (missing, ctx = {}, reason = '') => {
  const at = String(missing ?? '').trim();
  const k = key(at);
  const hints = (ctx.informationNeeds || []).map(key).filter(Boolean);
  const info = /^(数据|信息|查|data:|info:)/i.test(at) || /(数据|信息|调研|资料|查证)/.test(at) || hints.some((h) => k.includes(h) || h.includes(k));
  return { type: info ? 'information' : 'capability', at, handledBy: info ? 'agent_query' : 'agent_synthesize', ...(reason ? { reason } : {}) };
};

/** 一条链 → 一个规划节点：五维读数 + 等价备选（fallback）+ 符合 createEnvelope 契约的标准信封 */
const nodeOf = (chain, index) => {
  const pre = toList(chain.pre);
  const post = toList(chain.post);
  const fallback = [];
  for (const p of post) for (const c of index.get(key(p)) || []) if (c.id !== chain.id && !fallback.includes(c.id)) fallback.push(c.id);
  const five = {
    P: clamp01(num(chain.successRate ?? chain.confidence, 0.7)), // 目的达成概率（越高越好）
    C: clamp01(num(chain.reuse ?? chain.confidence, 0.6)), // 可复用置信（越高越好）
    O: clamp01(num(chain.risk ?? chain.cost, 0.3)), // 代价/风险（越低越好）
    L: clamp01(num(chain.load ?? chain.time, 0.3)), // 负载/耗时（越低越好）
    I: clamp01(num(chain.info, 0.6)), // 信息充分度（越高越好）
  };
  const node = { id: String(chain.id), actions: toList(chain.actions ?? chain.steps), pre, post, fallback, domain: String(chain.domain || ''), five };
  node.envelope = createEnvelope({ id: node.id, parentHash: String(chain.parentHash || ''), pre, post, fallback, predictionCommit: null, evidence: [{ kind: 'chain_post', value: post }] });
  return node;
};

const scorePath = (nodes, gaps = []) => {
  const avg = (f, d) => (nodes.length ? nodes.reduce((s, n) => s + f(n), 0) / nodes.length : d);
  const penalty = gaps.length;
  return {
    P: clamp01(avg((n) => n.five.P, 0.7) - penalty * 0.12),
    C: clamp01(avg((n) => n.five.C, 0.6) - penalty * 0.04),
    O: clamp01(avg((n) => n.five.O, 0.3)),
    L: clamp01(avg((n) => n.five.L, 0.3)),
    I: clamp01(avg((n) => n.five.I, 0.6) - penalty * 0.2),
  };
};
const totalOf = (s) => Number(((s.P + s.C + (1 - s.O) + (1 - s.L) + s.I) / 5).toFixed(4));
const vecOf = (s) => [num(s.P), num(s.C), 1 - num(s.O), 1 - num(s.L), num(s.I)];
const dominates = (a, b) => {
  const x = vecOf(a);
  const y = vecOf(b);
  let better = false;
  for (let i = 0; i < x.length; i++) {
    if (x[i] < y[i] - 1e-9) return false;
    if (x[i] > y[i] + 1e-9) better = true;
  }
  return better;
};

/** Pareto 剪枝：只留互不支配的（被支配的剪掉并记清被谁支配），绝不把五维压成一维 */
export function paretoPrune(paths = []) {
  const list = (Array.isArray(paths) ? paths : []).filter((p) => p && p.score && typeof p.score === 'object');
  const frontier = list.filter((p) => !list.some((q) => q !== p && dominates(q.score, p.score)));
  const pruned = list.filter((p) => !frontier.includes(p)).map((p) => ({ id: p.id, dominatedBy: frontier.filter((f) => dominates(f.score, p.score)).map((f) => f.id) }));
  return { frontier, pruned, frontierIds: frontier.map((p) => p.id) };
}

/**
 * 拼一张可执行的 DAG：从 goalPost 查 post 索引 → pre 不满足就递归当子目标展开（循环检测防死循环）→
 * 多条带 fallback 的候选路径 → 五维打分 + Pareto 剪枝 → 缺口三分法 → 标准 Envelope 打包。
 */
export function stitchDagPlan({ goalPost, currentState = [], chains = [], userPrefs = {}, domainMeta = {} } = {}) {
  const goals = toList(goalPost);
  if (!goals.length) return { ok: false, code: 'EMPTY_GOAL', message: 'goalPost 不能为空：规划层要的是「目的态/产物」，不是任务名' };
  const index = buildPostIndex(chains);
  const ctx = { informationNeeds: [...toList(domainMeta.informationNeeds), ...toList(userPrefs.informationNeeds)] };
  const avoid = toList(userPrefs.avoidIds);
  const solve = (needs, produced, visited, depth) => {
    const unmet = toList(needs).filter((p) => !produced.has(key(p)));
    if (!unmet.length) return [{ nodes: [], gaps: [] }];
    if (depth > MAX_DEPTH) return [{ nodes: [], gaps: [gapOf(unmet[0], ctx, 'depth_limit')] }];
    const head = unmet[0];
    const rest = unmet.slice(1);
    const cands = lookup(index, head).filter((c) => !avoid.includes(c.id));
    if (!cands.length) return solve(rest, produced, visited, depth + 1).slice(0, FANOUT).map((s) => ({ nodes: s.nodes, gaps: [gapOf(head, ctx), ...s.gaps] }));
    const out = [];
    for (const chain of cands.slice(0, FANOUT)) {
      if (visited.has(chain.id)) continue; // 循环检测：同一条链本轮不再展开
      const v2 = new Set([...visited, chain.id]);
      const nextProduced = new Set([...produced, ...toList(chain.post).map(key)]);
      for (const a of solve(chain.pre, produced, v2, depth + 1).slice(0, FANOUT)) {
        for (const b of solve(rest, nextProduced, v2, depth + 1).slice(0, FANOUT)) out.push({ nodes: [...a.nodes, nodeOf(chain, index), ...b.nodes], gaps: [...a.gaps, ...b.gaps] });
      }
    }
    if (out.length) return out.slice(0, FANOUT); // 候选全被循环检测挡住：退化成缺口继续往下拼，绝不原地死循环
    return solve(rest, produced, visited, depth + 1).slice(0, FANOUT).map((s) => ({ nodes: s.nodes, gaps: [gapOf(head, ctx, 'cycle'), ...s.gaps] }));
  };
  const produced = new Set(toList(currentState).map(key));
  const paths = [];
  const seen = new Set();
  for (const sol of solve(goals, produced, new Set(), 0)) {
    const nodes = [];
    const ids = new Set();
    for (const n of sol.nodes || []) if (!ids.has(n.id)) { ids.add(n.id); nodes.push(n); }
    const sig = nodes.map((n) => n.id).join('>');
    if (seen.has(sig)) continue;
    seen.add(sig);
    paths.push({ id: `path-${paths.length + 1}`, nodes, gaps: sol.gaps || [] });
  }
  if (!paths.length) paths.push({ id: 'path-1', nodes: [], gaps: goals.map((g) => gapOf(g, ctx)) });
  const kept = paths.slice(0, MAX_PATHS);
  for (const p of kept) { p.score = scorePath(p.nodes, p.gaps); p.total = totalOf(p.score); }
  const pareto = paretoPrune(kept);
  const sorted = pareto.frontier.slice().sort((a, b) => b.total - a.total);
  const primary = sorted[0];
  const gaps = { capability: [], information: [], value: [] };
  for (const g of primary.gaps || []) (gaps[g.type] ||= []).push(g);
  const questions = [];
  if (sorted.length > 1 && sorted[0].total - sorted[sorted.length - 1].total <= 0.03) {
    const vg = { type: 'value', at: 'path-choice', handledBy: 'user_choose_once', options: sorted.map((p) => p.id), note: '几条路互不支配且价值相当：能力/信息缺口都已自己补，只剩「选哪条」该你拍一次板' };
    gaps.value.push(vg);
    questions.push({ id: 'q-value-1', ...vg });
  }
  const confidence = clamp01(primary.score.P * 0.5 + primary.score.C * 0.3 + primary.score.I * 0.2 - (primary.gaps || []).length * 0.05);
  return {
    ok: true,
    planId: `dag-${Date.now().toString(36)}`,
    goalPost: goals,
    primary: { id: primary.id, nodes: primary.nodes, score: primary.score, total: primary.total, gaps: primary.gaps || [], envelopes: primary.nodes.map((n) => n.envelope) },
    alternatives: sorted.slice(1).map((p) => ({ id: p.id, total: p.total, score: p.score, nodes: p.nodes.map((n) => n.id) })),
    pareto: { frontier: pareto.frontierIds, pruned: pareto.pruned },
    gaps,
    questions,
    confidence: Number(confidence.toFixed(3)),
    notes: [
      `post 索引 ${index.size} 个目的态 / ${(Array.isArray(chains) ? chains.length : 0)} 条链：查产物 O(1)，不是文本搜索`,
      `候选 ${kept.length} 条 → Pareto 剪枝后 ${pareto.frontierIds.length} 条主/备选（被支配 ${pareto.pruned.length} 条）｜缺口：能力 ${gaps.capability.length}（自己合成）· 信息 ${gaps.information.length}（自己查）· 价值 ${gaps.value.length}（只问这一次）`,
    ],
  };
}

/**
 * 三层学习：L2 权重搜索 ΔW = η_d × r × s（r×|s|×η_d ≤ EPS 的低重复度域标 learnable:false，学不动就不假装学）；
 * L3 元学习按「这次更新让收敛变快了吗」自调域学习率 η_{t+1} = clamp(η_t × exp(α × delta), 0.02, 0.8)。
 */
export function updateThreeLayerLearning(state = {}, { domain = 'default', chainId = '', repeatCount = 1, signal = 1, convergedFaster = false } = {}) {
  const st = state && typeof state === 'object' ? state : {};
  st.domains = st.domains && typeof st.domains === 'object' ? st.domains : {};
  st.meta = st.meta && typeof st.meta === 'object' ? st.meta : { alpha: ALPHA_DEFAULT, updates: 0 };
  const d = st.domains[domain] || (st.domains[domain] = { eta: ETA_DEFAULT, weights: {}, updates: 0 });
  const etaBefore = num(d.eta, ETA_DEFAULT) > 0 ? num(d.eta, ETA_DEFAULT) : ETA_DEFAULT;
  const r = Math.max(0, num(repeatCount, 1));
  const s = num(signal, 1);
  const deltaW = etaBefore * r * s;
  const learnable = r * Math.abs(s) * etaBefore > LEARNING_EPS; // 可学 ⟺ r×|s|×η_d > ε：单条路推不动权重
  const before = num(d.weights[chainId], 0);
  d.weights[chainId] = Number((before + (learnable ? deltaW : 0)).toFixed(6));
  d.updates = num(d.updates) + 1;
  const alpha = num(st.meta.alpha, ALPHA_DEFAULT) > 0 ? num(st.meta.alpha, ALPHA_DEFAULT) : ALPHA_DEFAULT;
  d.eta = Number(Math.max(ETA_MIN, Math.min(ETA_MAX, etaBefore * Math.exp(alpha * (convergedFaster ? 1 : -1)))).toFixed(6));
  const update = { domain, chainId, repeatCount: r, signal: s, deltaW: Number(deltaW.toFixed(6)), learnable, weightBefore: before, weight: d.weights[chainId], etaBefore, etaNext: d.eta, alpha, convergedFaster };
  st.history = [...(Array.isArray(st.history) ? st.history : []), { ts: new Date().toISOString(), ...update }].slice(-200);
  st.meta.updates = num(st.meta.updates) + 1;
  return { state: st, ...update };
}
