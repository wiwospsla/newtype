// core/world_model_bt.mjs — 大包《符号世界模型 + 行为树经验子树》（零依赖 · 独立可拆卸）
//
// 核心铁律：
//   1. 世界模型 = 状态(键值) + 转移规则 { pre, effect }；predict 只算不改，reconcile 用实测修规则。
//   2. 预测 !== 实测 就自动把差值写回规则的 pre/effect，并返回 modelDiff，绝不静默吞掉。
//   3. 行为树四节点：Selector（主路失败切备选）/ Sequence / Condition / Action；返回 SUCCESS|FAILURE + 轨迹。
//   4. 拆掉本层，其他模块照跑；本层不碰文件，纯内存。
export const SUCCESS = 'SUCCESS';
export const FAILURE = 'FAILURE';

const clone = (o) => JSON.parse(JSON.stringify(o ?? {}));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sorted = (o) => Object.fromEntries(Object.entries(o ?? {}).sort(([a], [b]) => a.localeCompare(b)));

export function createWorldModel(initialState = {}) {
  let state = clone(initialState);
  const rules = new Map(); // action -> { pre:{k:v}, effect:{k:v} }
  const pre_ok = (rule) => Object.entries(rule.pre).every(([k, v]) => state[k] === v);

  const api = {
    get state() { return clone(state); },
    defineRule(action, { pre = {}, effect = {} } = {}) { rules.set(String(action), { pre: clone(pre), effect: clone(effect) }); return api; },
    getRule(action) { const r = rules.get(String(action)); return r ? clone(r) : null; },
    /** 预测：不改状态。pre 不满足 => ok:false，状态原样。 */
    predict(action) {
      const rule = rules.get(String(action));
      if (!rule) return { ok: false, reason: 'UNKNOWN_ACTION', state: clone(state) };
      if (!pre_ok(rule)) return { ok: false, reason: 'PRE_NOT_MET', state: clone(state) };
      return { ok: true, state: { ...clone(state), ...clone(rule.effect) } };
    },
    /** 用实测状态对账：不一致就修规则，并把世界状态对齐到实测。 */
    reconcile(action, realState) {
      const a = String(action);
      const pred = api.predict(a);
      const real = clone(realState);
      const before = clone(state);
      if (same(sorted(pred.state), sorted(real))) { state = real; return { match: true, modelDiff: null }; }
      const rule = rules.get(a) ?? { pre: {}, effect: {} };
      const effectAdded = {}; const effectRemoved = []; const preAdded = {};
      for (const [k, v] of Object.entries(real)) {
        if (before[k] !== v) { if (rule.effect[k] !== v) effectAdded[k] = v; rule.effect[k] = v; }
      }
      for (const k of Object.keys(rule.effect)) {
        if (real[k] === before[k] && k in before) { effectRemoved.push(k); delete rule.effect[k]; }
        else if (!(k in real)) { effectRemoved.push(k); delete rule.effect[k]; }
      }
      if (!pred.ok && pred.reason === 'PRE_NOT_MET') {
        for (const [k, v] of Object.entries(rule.pre)) if (before[k] !== v) { preAdded[k] = before[k]; rule.pre[k] = before[k]; }
      }
      rules.set(a, rule);
      state = real;
      return { match: false, predicted: pred.state, modelDiff: { action: a, effectAdded, effectRemoved, preRelaxed: preAdded, rule: clone(rule) } };
    },
    snapshot() { return { state: clone(state), rules: Object.fromEntries([...rules].map(([k, v]) => [k, clone(v)])) }; },
    restore(s) { state = clone(s?.state); rules.clear(); for (const [k, v] of Object.entries(s?.rules ?? {})) rules.set(k, clone(v)); return true; },
  };
  return api;
}

/**
 * 跑行为树。节点：{ type:'Selector'|'Sequence'|'Condition'|'Action', name, children?, check?, handler? }
 * Condition 用 node.check(state) 或 handlers[node.name](state)；Action 用 handlers[node.name](state) => true|false|{ok,state?}
 * @returns {{ status:'SUCCESS'|'FAILURE', trace:{node,type,status}[] }}
 */
export function runBehaviorTree(node, worldState = {}, handlers = {}) {
  const trace = [];
  const ws = worldState;
  const exec = (n) => {
    const type = String(n?.type ?? '');
    const name = String(n?.name ?? type);
    const log = (status) => { trace.push({ node: name, type, status }); return status; };
    if (type === 'Selector') {
      for (const c of n.children ?? []) if (exec(c) === SUCCESS) return log(SUCCESS);
      return log(FAILURE);
    }
    if (type === 'Sequence') {
      for (const c of n.children ?? []) if (exec(c) === FAILURE) return log(FAILURE);
      return log(SUCCESS);
    }
    if (type === 'Condition' || type === 'Action') {
      const fn = typeof n.check === 'function' ? n.check : typeof n.handler === 'function' ? n.handler : handlers?.[name];
      if (typeof fn !== 'function') return log(FAILURE);
      let r;
      try { r = fn(ws, n); } catch { return log(FAILURE); }
      if (r && typeof r === 'object' && r.state && typeof r.state === 'object') Object.assign(ws, r.state);
      return log((r && typeof r === 'object' ? r.ok : r) ? SUCCESS : FAILURE);
    }
    return log(FAILURE);
  };
  const status = exec(node);
  return { status, trace };
}

// ───────── Batch2：反应式 PPA（Postcondition-Precondition-Action）自动长树 ─────────
const parseKV = (s) => { const i = String(s).indexOf('='); return i > 0 ? [s.slice(0, i), s.slice(i + 1)] : null; };
const kvObj = (arr) => Object.fromEntries((arr ?? []).map(parseKV).filter(Boolean));
const looseEq = (a, b) => String(a) === String(b);

/**
 * 编译 PPA 行为树：Achieve(k=v) = Selector[ Condition(k=v 已成立), Sequence[ …各前置的 Achieve 子树, Action ] … ]。
 * 前置条件不满足时，自动反查 worldModel 规则 + graph 因果规则（postStates 用 'k=v' 字面）动态嫁接修复子树，深度 <= maxDepth，防环。
 * 图谱规则：preStates/postStates 里 'k=v' 形式的条目才会被识别成状态；其余条目忽略。
 * @returns {{ tree, grafted:{goal,depth,repairs:string[]}[], maxDepthReached:boolean }}
 */
export function compileReactivePPA({ goalKey, goalVal, worldModel = null, graph = null, maxDepth = 4 } = {}) {
  const wmRules = worldModel ? Object.entries(worldModel.snapshot().rules) : [];
  const gRules = graph ? [...graph.nodes.values()].filter((n) => n.layer === 'CausalRule' && !n.archived) : [];
  const grafted = [];
  let maxDepthReached = false;

  const candidatesFor = (k, v) => {
    const out = new Map();
    for (const [name, r] of wmRules) if (k in r.effect && looseEq(r.effect[k], v)) out.set(name, { name, pre: r.pre, effect: r.effect });
    for (const n of gRules) {
      const effect = kvObj(n.postStates);
      if (k in effect && looseEq(effect[k], v)) { const name = n.action || n.id; if (!out.has(name)) out.set(name, { name, pre: kvObj(n.preStates), effect }); }
    }
    return [...out.values()];
  };
  const cond = (k, v) => ({ type: 'Condition', name: `${k}=${v}`, check: (ws) => k in ws && looseEq(ws[k], v) });

  const achieve = (k, v, depth, visiting) => {
    const key = `${k}=${v}`;
    const goal = cond(k, v);
    if (visiting.has(key)) return goal;
    if (depth >= maxDepth) { maxDepthReached = true; return goal; }
    const cands = candidatesFor(k, v);
    if (!cands.length) return goal;
    const next = new Set(visiting).add(key);
    const seqs = cands.map((c) => ({
      type: 'Sequence', name: `PPA:${c.name}`,
      children: [
        ...Object.entries(c.pre).map(([pk, pv]) => achieve(pk, pv, depth + 1, next)),
        { type: 'Action', name: c.name, handler: (ws) => (Object.entries(c.pre).every(([pk, pv]) => pk in ws && looseEq(ws[pk], pv)) ? { ok: true, state: { ...c.effect } } : false) },
      ],
    }));
    if (depth > 0) grafted.push({ goal: key, depth, repairs: cands.map((c) => c.name) });
    return { type: 'Selector', name: `Achieve:${key}`, children: [goal, ...seqs] };
  };

  const tree = achieve(String(goalKey), goalVal, 0, new Set());
  return { tree, grafted, maxDepthReached };
}
