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
    defineRule(action, { pre = {}, effect = {} } = {}) {
      rules.set(String(action), { pre: clone(pre), effect: clone(effect) });
      return api;
    },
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
      const modelDiff = { action: a, effectAdded, effectRemoved, preRelaxed: preAdded, rule: clone(rule) };
      return { match: false, predicted: pred.state, modelDiff };
    },
    snapshot() { return { state: clone(state), rules: Object.fromEntries([...rules].map(([k, v]) => [k, clone(v)])) }; },
    restore(s) {
      state = clone(s?.state);
      rules.clear();
      for (const [k, v] of Object.entries(s?.rules ?? {})) rules.set(k, clone(v));
      return true;
    },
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
  let ver = 0; // worldState 写入版本；memoFail 节点在状态未变时不重复展开失败子树，防大 DAG 指数重跑
  const failed = new Map();
  const exec = (n) => {
    if (n?.memoFail && failed.get(n) === ver) return FAILURE;
    const st = exec0(n);
    if (n?.memoFail && st === FAILURE) failed.set(n, ver);
    return st;
  };
  const exec0 = (n) => {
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
      if (r && typeof r === 'object' && r.state && typeof r.state === 'object') { Object.assign(ws, r.state); ver++; }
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
      if (!(k in effect) || !looseEq(effect[k], v)) continue;
      const name = n.action || n.id;
      if (!out.has(name)) out.set(name, { name, pre: kvObj(n.preStates), effect });
    }
    return [...out.values()];
  };
  const preOk = (ws, pre) => Object.entries(pre).every(([pk, pv]) => pk in ws && looseEq(ws[pk], pv));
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
        { type: 'Action', name: c.name, handler: (ws) => (preOk(ws, c.pre) ? { ok: true, state: { ...c.effect } } : false) },
      ],
    }));
    if (depth > 0) grafted.push({ goal: key, depth, repairs: cands.map((c) => c.name) });
    return { type: 'Selector', name: `Achieve:${key}`, children: [goal, ...seqs] };
  };

  const tree = achieve(String(goalKey), goalVal, 0, new Set());
  return { tree, grafted, maxDepthReached };
}

// ───────── Batch 5C：消费中间思维形状 → 动态生成活行为树 → 执行并产出结构化反馈 ─────────
const shapeOk = (s) => s !== null && typeof s === 'object' && Array.isArray(s.nodes) && Array.isArray(s.edges)
  && Array.isArray(s.constraints) && typeof s.shapeDigest === 'string' && s.shapeDigest !== '';
const badShape = () => ({ ok: false, error: 'INVALID_THOUGHT_SHAPE' });

/** 形状 → 行为树。边是推理路径：Sequence[各前提(已成立 或 递归嫁接上游边), outList 未成立, 运行时冲突复检, Action]。
 *  编译期被 out_guard / conflict 阻断的边不入树；运行时每个 Action 前再按 live worldState 复检 conflict/out_guard/protected。
 *  备选 = 仅结论直达 goal 的非根同目标边；validInference===false / 探索性假设边进 ignoredExploratoryEdges 不执行。byConclusion 索引 + 子树记忆化，大 DAG 不指数膨胀。 */
export function compileShapeToBehaviorTree(shape, { worldModel = null, handlers = {}, ledger = null } = {}) {
  if (!shapeOk(shape)) return badShape();
  const led = ledger ?? { modes: new Map(), dynamic: [], noExec: [], postFail: [] };
  const on = new Set(shape.nodes.filter((n) => n.state === 'accepted').map((n) => n.id));
  const isExplo = (e) => e.validInference === false || e.epistemicStatus === 'EXPLORATORY_HYPOTHESIS';
  const ignoredExploratoryEdges = shape.edges.filter(isExplo).map((e) => e.id);
  const rules = shape.edges.filter((e) => e.kind !== 'incompatible' && e.conclusion !== null && !isExplo(e));
  const goal = typeof shape.goal === 'string' && shape.nodes.some((n) => n.id === shape.goal) ? shape.goal : null;
  const guards = shape.constraints.filter((c) => c.type === 'out_guard');
  const conflicts = shape.constraints.filter((c) => c.type === 'conflict');
  const prot = new Set(shape.constraints.filter((c) => c.type === 'protected').flatMap((c) => c.protectedIds ?? c.targets));
  const clashWith = (e, hot) => conflicts.some((c) => c.targets.includes(e.conclusion)
    && c.targets.some((t) => t !== e.conclusion && hot(t)));
  const blockedBy = (e) => guards.some((c) => c.id === `out_guard:${e.id}` && c.targets.some((t) => on.has(t)))
    || clashWith(e, (t) => on.has(t) || e.premises.includes(t));
  const blockedSet = new Set(rules.filter(blockedBy).map((e) => e.id));
  const blocked = [...blockedSet];
  const free = rules.filter((e) => !blockedSet.has(e.id));
  const score = new Map((shape.affordances ?? []).map((a) => [a.actionId, a.score]));
  const rank = (a, b) => (score.get(b.id) ?? 0) - (score.get(a.id) ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  free.sort(rank);
  const byConclusion = new Map();
  for (const e of free) byConclusion.set(e.conclusion, [...(byConclusion.get(e.conclusion) ?? []), e]);
  const consumed = new Set(free.flatMap((e) => e.premises));
  const rootList = free.filter((e) => !consumed.has(e.conclusion));
  // 有明确 goal：只让直达 goal 的边做根（上游链由 path 递归嫁接），非目标根边不得短路 primary
  const roots = goal !== null ? free.filter((e) => e.conclusion === goal) : rootList.length > 0 ? rootList : free;
  const cond = (id) => ({ type: 'Condition', name: `has:${id}`, check: (ws) => ws[id] === true });
  const absent = (id) => ({ type: 'Condition', name: `not:${id}`, check: (ws) => ws[id] !== true });
  const dynamicHit = (ws, e) => guards.some((c) => c.id === `out_guard:${e.id}` && c.targets.some((t) => ws[t] === true))
    || clashWith(e, (t) => ws[t] === true) || (prot.has(e.conclusion) && ws[e.conclusion] !== true);
  const dyn = (e) => ({
    type: 'Condition', name: `dyn:${e.id}`,
    check: (ws) => { if (!dynamicHit(ws, e)) return true; led.dynamic.push(e.id); return false; },
  });
  const finish = (ws, e, r, mode) => {
    const okFlag = r !== null && typeof r === 'object' ? r.ok : r;
    const st = r !== null && typeof r === 'object' && r.state && typeof r.state === 'object' ? r.state : {};
    if (Object.entries(st).some(([k, v]) => prot.has(k) && ws[k] !== v)) { led.dynamic.push(e.id); return false; }
    if (!okFlag) return false;
    led.modes.set(e.id, mode);
    return r;
  };
  const action = (e) => ({
    type: 'Action', name: `act:${e.id}`,
    handler: (ws, node) => {
      const h = handlers?.[e.id] ?? handlers?.[node.name];
      if (typeof h === 'function') return finish(ws, e, h(clone(ws), e), 'EXTERNAL_EXECUTED');
      if (worldModel?.getRule(e.id)) {
        return worldModel.predict(e.id).ok ? finish(ws, e, { ok: true, state: { [e.conclusion]: true } }, 'SIMULATED_WORLD_RULE') : false;
      }
      led.noExec.push(e.id);
      return false;
    },
  });
  const post = (e) => ({
    type: 'Condition', name: `post:${e.conclusion}`,
    check: (ws) => {
      if (ws[e.conclusion] === true) return true;
      led.postFail.push(e.id);
      return false;
    },
  });
  const memo = new Map();
  let cycleSkips = 0;
  const path = (e, stack, prefix) => {
    if (prefix === 'sub' && memo.has(e.id)) return memo.get(e.id);
    const before = cycleSkips;
    const next = new Set(stack).add(e.id);
    const need = e.premises.map((p) => {
      const ups = (byConclusion.get(p) ?? []).filter((u) => (next.has(u.id) ? (cycleSkips++, false) : true));
      if (ups.length === 0) return cond(p);
      return { type: 'Selector', name: `need:${p}`, memoFail: true, children: [cond(p), ...ups.map((u) => path(u, next, 'sub'))] };
    });
    const node = { type: 'Sequence', name: `${prefix}:${e.id}`, memoFail: true,
      children: [...need, ...e.outList.map(absent), dyn(e), action(e), post(e)] };
    if (prefix === 'sub' && cycleSkips === before) memo.set(e.id, node);
    return node;
  };
  const rootIds = new Set(roots.map((e) => e.id));
  const alts = free.filter((e) => !rootIds.has(e.id) && goal !== null && e.conclusion === goal);
  const primary = { type: 'Selector', name: 'primary', children: roots.map((e) => path(e, new Set(), 'branch')) };
  const fallback = { type: 'Selector', name: 'fallback', children: alts.map((e) => path(e, new Set(), 'branch')) };
  const tree = { type: 'Selector', name: 'ShapeRoot', children: [primary, fallback] };
  return {
    ok: true, tree, blocked, roots: roots.map((e) => e.id), shapeDigest: shape.shapeDigest, ledger: led,
    ignoredExploratoryEdges, goal,
  };
}

const edgeIdOf = (name) => String(name).slice(String(name).indexOf(':') + 1);

// 归因：多前提规则观测到 ¬结论时不得默认归罪第一个前提（A∧B→C 观察到 ¬C 无法区分 A 错 / B 错 / 规则错 / 执行错）
function attribute(edge, observed) {
  const hit = edge.premises.find((p) => observed?.[p] === false);
  if (hit !== undefined) return { contradictedPremiseId: hit, ambiguousCause: false };
  if (observed?.[edge.conclusion] !== false) return { contradictedPremiseId: null, ambiguousCause: false };
  if (edge.premises.length === 1) return { contradictedPremiseId: edge.premises[0], ambiguousCause: false };
  if (edge.premises.length === 0) return { contradictedPremiseId: null, ambiguousCause: false };
  return {
    contradictedPremiseId: null, ambiguousCause: true, candidateCauses: [...edge.premises, 'rule_invalid', 'execution_error'],
  };
}

export function executeShapeExtension(shape, { worldModel = null, handlers = {}, actualObserver = null } = {}) {
  const ledger = { modes: new Map(), dynamic: [], noExec: [], postFail: [] };
  const compiled = compileShapeToBehaviorTree(shape, { worldModel, handlers, ledger });
  if (!compiled.ok) return compiled;
  const ws = { ...(worldModel ? worldModel.state : {}) };
  for (const n of shape.nodes) ws[n.id] = n.state === 'accepted';
  const run = runBehaviorTree(compiled.tree, ws, handlers);
  const won = run.trace.filter((t) => t.status === SUCCESS);
  const chosen = won.find((t) => t.type === 'Sequence' && t.node.startsWith('branch:'));
  const executedActions = won.filter((t) => t.type === 'Action').map((t) => edgeIdOf(t.node));
  const goalMet = compiled.goal === null || ws[compiled.goal] === true;
  const success = run.status === SUCCESS && goalMet;
  const executionMode = success && chosen ? ledger.modes.get(edgeIdOf(chosen.node)) ?? null
    : ledger.noExec.length > 0 ? 'NO_EXECUTOR_BLOCKED' : null;
  const reason = success ? null
    : run.status === SUCCESS || ledger.postFail.length > 0 ? 'GOAL_POSTCONDITION_NOT_MET'
      : ledger.noExec.length > 0 && ledger.dynamic.length === 0 ? 'NO_HANDLER_OR_RULE'
        : ledger.dynamic.length > 0 ? 'BLOCKED_BY_DYNAMIC_CONFLICT' : 'NO_EXECUTABLE_BRANCH';
  const out = {
    ok: success, status: success ? SUCCESS : 'FAILURE', reason, executionMode,
    chosenBranch: success && chosen ? chosen.node : null, executedActions,
    trace: run.trace, blocked: compiled.blocked, ignoredExploratoryEdges: compiled.ignoredExploratoryEdges,
    dynamicBlocked: [...new Set(ledger.dynamic)], noExecutor: [...new Set(ledger.noExec)],
    shapeDigest: shape.shapeDigest, feedback: null,
  };
  if (reason === 'GOAL_POSTCONDITION_NOT_MET') out.error = reason;
  const action = success && chosen ? edgeIdOf(chosen.node) : null;
  if (!success || !worldModel || typeof actualObserver !== 'function' || action === null) return out;
  const edge = shape.edges.find((e) => e.id === action);
  const predicted = worldModel.predict(action);
  const observed = actualObserver(action, { predicted: predicted.state, state: worldModel.state, shape });
  const rec = worldModel.reconcile(action, observed);
  const attr = rec.match ? { contradictedPremiseId: null, ambiguousCause: false } : attribute(edge, observed);
  out.feedback = { action, predicted: predicted.state, observed, match: rec.match, modelDiff: rec.modelDiff, ...attr };
  return out;
}
