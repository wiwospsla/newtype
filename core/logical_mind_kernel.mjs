// core/logical_mind_kernel.mjs — 第一性原理逻辑思维底盘：M = <K, R, H, W, A>
// 五类状态 K/R/H/W/A；八项原语 represent/distinguish/relate/abstractFCA/deduce/hypothesize/testDung/reviseAGM；
// 四项运行机制 propagateTMS/competeWorkspace/selectAction/verifyProof。零依赖、零 import、不调用 LLM。

const NEG = /^[¬~]/;
const EPS = 1e-12;

export function createLogicalMind({ workspaceCapacity = 5 } = {}) {
  if (!Number.isInteger(workspaceCapacity) || workspaceCapacity < 1) throw new RangeError('workspaceCapacity must be int >= 1');
  return {
    K: new Map(),
    R: new Map(),
    H: new Map(),
    attacks: [],
    W: { capacity: workspaceCapacity, goal: null, focus: [] },
    A: new Map(),
  };
}

const isBase = (p) => p.isBaseEvidence && !p.retracted;
const sorted = (xs) => [...xs].sort();

function mustProp(M, id, who) {
  const p = M.K.get(id);
  if (!p) throw new Error(`${who}: unknown proposition ${id}`);
  return p;
}

// ---------- 原语 1：represent ----------
export function represent(M, spec) {
  const { id, predicate, args = [], isBaseEvidence = false, entrenchment = 0.5, source = null } = spec ?? {};
  const isProtected = Boolean(spec?.protected);
  if (typeof id !== 'string' || id === '') throw new TypeError('represent: id must be non-empty string');
  if (typeof predicate !== 'string' || predicate === '') throw new TypeError('represent: predicate must be non-empty string');
  if (M.K.has(id)) throw new Error(`represent: duplicate id ${id}`);
  if (!(entrenchment >= 0 && entrenchment <= 1)) throw new RangeError('represent: entrenchment must be in [0,1]');
  const negated = NEG.test(predicate);
  const core = negated ? predicate.slice(1) : predicate;
  const prop = {
    id, predicate, args: [...args], core, polarity: negated ? -1 : 1,
    key: JSON.stringify([core, args.map(String)]),
    status: 'undecided', accepted: false,
    isBaseEvidence: Boolean(isBaseEvidence), retracted: false, entrenchment, source, protected: isProtected,
    justifications: [], proof: null, promotedToFact: false, wfs: 'out',
  };
  prop.accepted = isBase(prop);
  M.K.set(id, prop);
  refreshStatus(M);
  return prop;
}

// ---------- 原语 2：distinguish ----------
export function distinguish(M, pId, qId) {
  const p = mustProp(M, pId, 'distinguish');
  const q = mustProp(M, qId, 'distinguish');
  const sameKey = p.key === q.key;
  const identical = sameKey && p.polarity === q.polarity;
  const negation = sameKey && p.polarity !== q.polarity;
  let declared = false;
  for (const r of M.R.values()) {
    if (r.kind !== 'incompatible') continue;
    if ((r.from === pId && r.to === qId) || (r.from === qId && r.to === pId)) declared = true;
  }
  const incompatible = negation || declared;
  const relation = identical ? 'identical' : negation ? 'negation' : incompatible ? 'incompatible' : 'different';
  return { relation, identical, negation, incompatible };
}
// ---------- 原语 3：relate ----------
export function relate(M, spec) {
  const { id, kind = 'implies', from = null, to = null, outList = [], defeasible = false } = spec ?? {};
  if (typeof id !== 'string' || id === '') throw new TypeError('relate: id must be non-empty string');
  if (M.R.has(id)) throw new Error(`relate: duplicate rule ${id}`);
  const premises = spec.premises ?? (from === null ? [] : [from]);
  const conclusion = spec.conclusion ?? (kind === 'incompatible' ? null : to);
  if (kind !== 'incompatible' && conclusion === null) throw new Error(`relate: rule ${id} has no conclusion`);
  const refs = [...premises, ...outList, ...(conclusion === null ? [] : [conclusion])];
  if (kind === 'incompatible') refs.push(from, to);
  for (const ref of refs) mustProp(M, ref, 'relate');
  const rule = { id, kind, premises: [...premises], outList: [...outList], conclusion, defeasible: Boolean(defeasible), from, to };
  M.R.set(id, rule);
  return rule;
}

// ---------- 原语 4：abstractFCA（Wille 形式概念分析） ----------
export function abstractFCA(ctx) {
  const objects = [...(ctx?.objects ?? [])];
  const attributes = [...(ctx?.attributes ?? [])];
  const row = (o) => (ctx.incidence && Object.hasOwn(ctx.incidence, o) ? ctx.incidence[o] : []);
  const inc = new Map(objects.map((o) => [o, new Set(row(o))]));
  const deriveAttributes = (O) => {
    const objs = [...O];
    return attributes.filter((a) => objs.every((o) => inc.get(o)?.has(a)));
  };
  const deriveObjects = (Y) => {
    const ys = [...Y];
    return objects.filter((o) => ys.every((a) => inc.get(o).has(a)));
  };
  const closure = (Y) => deriveAttributes(deriveObjects(Y));
  const intents = new Map();
  const keyOf = (xs) => JSON.stringify(xs);
  const add = (xs) => {
    const k = keyOf(xs);
    if (intents.has(k)) return false;
    intents.set(k, xs);
    return true;
  };
  add(attributes);
  for (const o of objects) add(deriveAttributes([o]));
  for (let grew = true; grew;) {
    grew = false;
    const list = [...intents.values()];
    for (const a of list) {
      for (const b of list) {
        const meet = a.filter((x) => b.includes(x));
        if (add(meet)) grew = true;
      }
    }
  }
  const concepts = [...intents.values()]
    .sort((x, y) => x.length - y.length || keyOf(x).localeCompare(keyOf(y)))
    .map((intent) => ({ extent: deriveObjects(intent), intent: [...intent] }));
  return { objects, attributes, deriveAttributes, deriveObjects, closure, concepts };
}
// ---------- 推理引擎（有根前向不动点 + Doyle TMS） ----------
function refreshStatus(M) {
  const acc = new Map();
  for (const p of M.K.values()) {
    if (!p.accepted) continue;
    const e = acc.get(p.key) ?? { pos: false, neg: false };
    if (p.polarity > 0) e.pos = true; else e.neg = true;
    acc.set(p.key, e);
  }
  const clash = new Set();
  for (const r of M.R.values()) {
    if (r.kind === 'incompatible' && M.K.get(r.from)?.accepted && M.K.get(r.to)?.accepted) clash.add(r.from).add(r.to);
  }
  for (const p of M.K.values()) {
    const e = acc.get(p.key);
    const opposed = e ? (p.polarity > 0 ? e.neg : e.pos) : false;
    if (p.accepted && (opposed || clash.has(p.id))) p.status = 'conflicted';
    else if (p.accepted) p.status = 'accepted';
    else p.status = opposed ? 'rejected' : 'undecided';
  }
  syncHypotheses(M);
}

// 假设晋升必须绑定仍然 accepted 的基础证据；支撑证据一旦撤回/冲突，promotedToFact 自动撤销
function syncHypotheses(M) {
  for (const h of M.H.values()) {
    if (!h.promotedToFact) continue;
    const ok = h.supportingEvidenceIds.every((id) => {
      const e = M.K.get(id);
      return Boolean(e) && isBase(e) && e.status === 'accepted';
    });
    if (!ok) { h.promotedToFact = false; h.supportingEvidenceIds = []; }
  }
}

// Γ(J)：规则仅在 outList 与 J 无交时可用，求最小前向闭包（J 越大可用规则越少，单调递减）
function gamma(rules, seed, J) {
  const S = new Set(seed);
  const support = new Map();
  for (let changed = true; changed;) {
    changed = false;
    for (const r of rules) {
      const c = r.conclusion;
      if (c === null || S.has(c) || r.outList.some((o) => J.has(o))) continue;
      if (!r.premises.every((x) => S.has(x))) continue;
      support.set(c, r.id);
      S.add(c);
      changed = true;
    }
  }
  return { S, support };
}

// 交替不动点（Well-Founded Semantics）：T 单调增、U 单调减，有限步收敛；被中间状态阻断的规则在 U 缩小后可恢复。
// S=T（确定成立），U\T=undecided（奇负循环 A(out:[A])、偶负循环 A(out:[B]),B(out:[A]) 等），U 之外为假。
function settleRules(rules, seed) {
  let T = new Set();
  for (;;) {
    const up = gamma(rules, seed, T);
    const low = gamma(rules, seed, up.S);
    if (low.S.size === T.size && [...low.S].every((x) => T.has(x))) {
      return { S: low.S, support: low.support, U: up.S, undecided: sorted([...up.S].filter((x) => !low.S.has(x))) };
    }
    T = low.S;
  }
}

const settle = (M, seed) => settleRules([...M.R.values()], seed);

function buildProof(M, target, support) {
  const steps = [];
  const seen = new Set();
  const base = new Set();
  const visit = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    if (isBase(M.K.get(id))) { base.add(id); return; }
    const r = M.R.get(support.get(id));
    r.premises.forEach(visit);
    steps.push({ ruleId: r.id, premises: [...r.premises], outList: [...r.outList], conclusion: id });
  };
  visit(target);
  const ruleIds = steps.map((s) => s.ruleId);
  const defeasible = steps.some((s) => M.R.get(s.ruleId).defeasible);
  return { targetId: target, baseEvidence: sorted(base), steps, ruleIds, defeasible };
}

function commit(M, S, support, U = S) {
  for (const p of M.K.values()) {
    p.accepted = S.has(p.id);
    p.wfs = S.has(p.id) ? 'in' : U.has(p.id) ? 'undecided' : 'out';
    p.proof = null;
    p.justifications = [];
  }
  for (const r of M.R.values()) {
    if (r.conclusion === null || !S.has(r.conclusion)) continue;
    if (!r.premises.every((x) => S.has(x)) || r.outList.some((o) => U.has(o))) continue;
    M.K.get(r.conclusion).justifications.push({
      id: `j:${r.id}`, inList: [...r.premises], outList: [...r.outList], ruleId: r.id, defeasible: r.defeasible,
    });
  }
  for (const id of S) {
    const p = M.K.get(id);
    if (!isBase(p) && support.has(id)) p.proof = buildProof(M, id, support);
  }
  refreshStatus(M);
}

const baseSet = (M) => new Set([...M.K.values()].filter(isBase).map((p) => p.id));
const acceptedIds = (M) => sorted([...M.K.values()].filter((p) => p.accepted).map((p) => p.id));

export function snapshot(M) {
  const statuses = {};
  for (const id of sorted(M.K.keys())) statuses[id] = M.K.get(id).status;
  return { accepted: acceptedIds(M), statuses };
}
// ---------- 原语 5：deduce（仅从基础证据出发，无根循环不自证） ----------
export function deduce(M) {
  const { S, support, U, undecided } = settle(M, baseSet(M));
  commit(M, S, support, U);
  return { accepted: acceptedIds(M), derived: sorted([...S].filter((id) => !isBase(M.K.get(id)))), undecided };
}

// ---------- 机制 1：propagateTMS ----------
// 旧派生结论绝不当种子：每次只从 B_t（基础且未撤回的证据）出发，按完整规则集做确定性不动点重算。
// 因此规则增删或证据撤回后，结果与 recomputeFromScratch 逐项相等。
export function propagateTMS(M) {
  return deduce(M);
}

// 非破坏式：克隆 K，清空派生状态，仅凭基础证据重算，返回快照（H 用空表隔离，不会被联动改写）
export function recomputeFromScratch(M) {
  const K = new Map();
  for (const [id, p] of M.K) K.set(id, { ...p, accepted: isBase(p), proof: null, justifications: [] });
  const clone = { ...M, K, H: new Map() };
  deduce(clone);
  return snapshot(clone);
}

export function retract(M, id) {
  const p = mustProp(M, id, 'retract');
  p.retracted = true;
  return propagateTMS(M);
}

// ---------- 原语 8：reviseAGM ----------
// 返回 false 表示target仍被接受却无可收缩的非受保护基础证据（protected 信念不可收缩）
function contract(M, target, retracted) {
  for (let guard = 0; target.accepted && guard <= M.K.size; guard++) {
    const pool = isBase(target) ? [target.id] : (target.proof?.baseEvidence ?? []);
    const movable = pool.map((id) => M.K.get(id)).filter((p) => !p.protected);
    if (movable.length === 0) return false;
    const victim = movable.reduce((lo, p) => (p.entrenchment < lo.entrenchment ? p : lo));
    victim.retracted = true;
    retracted.push(victim.id);
    propagateTMS(M);
  }
  return !target.accepted;
}

// 深快照：K 与 H 的每个对象连同其内部数组/对象一并记录，回滚时原对象原地还原（引用不变）
function cloneData(v) {
  if (Array.isArray(v)) return v.map(cloneData);
  if (v !== null && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v))) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cloneData(x)]));
  }
  return v;
}

const takeSnap = (M) => Object.fromEntries(['K', 'H'].map((k) => [k, [...M[k]].map(([id, o]) => [id, o, cloneData(o)])]));

function restoreSnap(M, snap) {
  for (const key of ['K', 'H']) {
    M[key].clear();
    for (const [id, obj, copy] of snap[key]) {
      for (const k of Object.keys(obj)) delete obj[k];
      Object.assign(obj, cloneData(copy));
      M[key].set(id, obj);
    }
  }
}

// 后置条件：新信念 accepted；全局遍历 accepted 集合，不允许 conflicted、同键反极性或互斥对同时 accepted
function revisionOk(M, p) {
  if (!p.accepted || p.status !== 'accepted') return false;
  const acc = [...M.K.values()].filter((q) => q.accepted);
  if (acc.some((q) => q.status === 'conflicted')) return false;
  if (acc.some((q) => acc.some((r) => r.key === q.key && r.polarity !== q.polarity))) return false;
  return ![...M.R.values()].some((r) => r.kind === 'incompatible' && M.K.get(r.from)?.accepted && M.K.get(r.to)?.accepted);
}

export function reviseAGM(M, { propositionId, negateOf, isBaseEvidence = true, priority = 'new_wins' }) {
  const old = mustProp(M, negateOf, 'reviseAGM');
  const snap = takeSnap(M);
  const fail = (error) => {
    restoreSnap(M, snap);
    return { ok: false, error, propositionId, negateOf, retracted: [] };
  };
  try {
    let fresh = M.K.get(propositionId);
    if (!fresh) {
      fresh = represent(M, { id: propositionId, predicate: old.polarity > 0 ? `¬${old.core}` : old.core, args: old.args });
    }
    if (fresh.key !== old.key || fresh.polarity === old.polarity) throw new Error('reviseAGM: proposition must negate negateOf');
    const retracted = [];
    const conflict = old.accepted;
    const newWins = priority === 'new_wins' || (priority === 'entrenchment' && fresh.entrenchment >= old.entrenchment);
    const adopt = !conflict || newWins;
    if (adopt) {
      fresh.isBaseEvidence = Boolean(isBaseEvidence);
      fresh.retracted = false;
      if (conflict && !contract(M, old, retracted)) return fail('CANNOT_CONTRACT_PROTECTED_BELIEF');
    } else {
      fresh.retracted = true;
    }
    propagateTMS(M);
    if (adopt && !revisionOk(M, fresh)) return fail('REVISION_POSTCONDITION_FAILED');
    return { ok: true, propositionId, negateOf, retracted, adopted: fresh.accepted, status: fresh.status };
  } catch (e) {
    restoreSnap(M, snap);
    throw e;
  }
}

// ---------- 原语 6：hypothesize ----------
export function hypothesize(M, { id, prior, explains = [], predicts = {} }) {
  if (typeof id !== 'string' || id === '') throw new TypeError('hypothesize: id must be non-empty string');
  if (M.H.has(id)) throw new Error(`hypothesize: duplicate id ${id}`);
  if (!(prior >= 0 && prior <= 1)) throw new RangeError('hypothesize: prior must be in [0,1]');
  const h = {
    id, prior, explains: [...explains], predicts: { ...predicts },
    argumentAccepted: false, promotedToFact: false, supportingEvidenceIds: [],
  };
  M.H.set(id, h);
  return h;
}

// 晋升必须绑定真实 supportingEvidenceIds（全部是 K 中 accepted 的基础证据且属于 explains）；证据撤回后自动撤销
export function promoteToFact(M, hypId, supportingEvidenceIds) {
  const h = M.H.get(hypId);
  const ids = Array.isArray(supportingEvidenceIds) ? [...supportingEvidenceIds] : [supportingEvidenceIds];
  const es = ids.map((id) => M.K.get(id));
  if (!h || es.some((e) => !e)) throw new Error('promoteToFact: unknown hypothesis or evidence');
  const ok = ids.length > 0 && es.every((e) => isBase(e) && e.status === 'accepted' && h.explains.includes(e.id));
  if (ok) { h.promotedToFact = true; h.supportingEvidenceIds = ids; }
  return ok;
}

// ---------- 原语 7：testDung（Grounded Semantics，lfp 特征函数） ----------
export function testDung(M, { args, attacks, evidenceAttacks = [] } = {}) {
  const persistent = (attacks ?? M.attacks).map(([x, y]) => [x, y]);
  const edges = [...persistent, ...evidenceAttacks];
  const nodes = new Set([...(args ?? [...M.H.keys()]), ...edges.flat()]);
  const attackers = new Map([...nodes].map((n) => [n, new Set()]));
  for (const [from, to] of edges) attackers.get(to).add(from);
  const defended = (S, a) => [...attackers.get(a)].every((b) => [...S].some((c) => attackers.get(b).has(c)));
  let G = new Set();
  for (;;) {
    const next = new Set([...nodes].filter((a) => defended(G, a)));
    if (next.size === G.size && [...next].every((a) => G.has(a))) break;
    G = next;
  }
  const IN = sorted(G);
  const OUT = sorted([...nodes].filter((a) => !G.has(a) && [...attackers.get(a)].some((b) => G.has(b))));
  const UNDEC = sorted([...nodes].filter((a) => !G.has(a) && !OUT.includes(a)));
  if (attacks) M.attacks = persistent; // 临时证据攻击边只存在于本次求值副本，绝不写入持久边
  for (const h of M.H.values()) h.argumentAccepted = G.has(h.id);
  return { IN, OUT, UNDEC };
}
// ---------- 机制 2：competeWorkspace（GWT 有限容量门控，不修改 K） ----------
const isPlain = (v) => [Object.prototype, null].includes(Object.getPrototypeOf(v));

// 深复制 + 深冻结：Map/Set/typed array → 只读数组；Date → ISO 字符串；RegExp → {source, flags}；
// 函数与其他宿主对象（WeakMap/Promise/类实例等）剥离为 undefined/null；环引用保持结构
function freezeCopy(v, seen = new WeakMap()) {
  if (typeof v === 'function') return undefined;
  if (v === null || typeof v !== 'object') return v;
  if (seen.has(v)) return seen.get(v);
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (v instanceof RegExp) return Object.freeze({ source: v.source, flags: v.flags });
  const fill = (out, items) => {
    seen.set(v, out);
    for (const x of items) out.push(freezeCopy(x, seen));
    return Object.freeze(out);
  };
  if (Array.isArray(v)) return fill([], v);
  if (v instanceof Set) return fill([], v);
  if (v instanceof Map) return fill([], [...v].map(([k, x]) => [k, x]));
  if (ArrayBuffer.isView(v)) return fill([], Array.from(v));
  if (!isPlain(v)) return null;
  const out = {};
  seen.set(v, out);
  for (const [k, x] of Object.entries(v)) out[k] = freezeCopy(x, seen);
  return Object.freeze(out);
}

// 只读 Map 视图：只暴露读取方法，没有 set/delete/clear
function readOnlyMap(map) {
  return Object.freeze({
    get: (k) => map.get(k), has: (k) => map.has(k), get size() { return map.size; },
    keys: () => map.keys(), values: () => map.values(), entries: () => map.entries(),
    forEach: (fn) => map.forEach((v, k) => fn(v, k)), [Symbol.iterator]: () => map.entries(),
  });
}

export function competeWorkspace(M, { goal = null, salienceFn = null } = {}) {
  const score = salienceFn ?? ((p) => p.entrenchment);
  const views = new Map([...M.K].map(([id, p]) => [id, freezeCopy(p)]));
  const view = Object.freeze({ K: readOnlyMap(views), W: freezeCopy(M.W), goal });
  const ranked = [...views.values()]
    .map((p, order) => ({ id: p.id, s: Number(score(p, view, goal)), order }))
    .filter((x) => Number.isFinite(x.s))
    .sort((a, b) => b.s - a.s || a.order - b.order);
  M.W.goal = goal;
  M.W.focus = ranked.slice(0, M.W.capacity).map((x) => x.id);
  return { goal, focus: [...M.W.focus] };
}

// ---------- 机制 3：selectAction（香农熵 + 期望信息增益） ----------
export function registerAction(M, spec) {
  const { id, cost = 0, utility = 0, observationModel = {}, execute = () => null } = spec ?? {};
  if (typeof id !== 'string' || id === '' || id === 'STOP') throw new TypeError('registerAction: invalid id');
  const action = { id, cost, utility, observationModel, execute };
  M.A.set(id, action);
  return action;
}

function posteriorError(code, detail) {
  const e = new Error(`${code}: ${detail}`);
  e.code = code;
  return e;
}

// 观测概率必须有限且在 [0,1]；联合似然和为 0 时显式抛 ZERO_LIKELIHOOD_OBSERVATION，绝不均匀化
export function posterior(M) {
  const hs = [...M.H.values()];
  const weights = hs.map((h) => {
    let w = h.prior;
    for (const [pid, pr] of Object.entries(h.predicts)) {
      if (typeof pr !== 'number' || !Number.isFinite(pr) || pr < 0 || pr > 1) {
        throw posteriorError('INVALID_PREDICTION_PROBABILITY', `${h.id}.${pid}`);
      }
      const status = M.K.get(pid)?.status;
      if (status === 'accepted') w *= pr;
      else if (status === 'rejected') w *= 1 - pr;
    }
    return w;
  });
  const z = weights.reduce((a, b) => a + b, 0);
  if (hs.length > 0 && !(z > 0 && Number.isFinite(z))) throw posteriorError('ZERO_LIKELIHOOD_OBSERVATION', 'joint likelihood is 0');
  const out = {};
  hs.forEach((h, i) => { out[h.id] = weights[i] / z; });
  return out;
}

export function entropy(dist) {
  let h = 0;
  for (const p of dist) if (p > 0) h -= p * Math.log2(p);
  return h;
}

const PROB_TOL = 1e-6;

function invalidModel() {
  const e = new Error('INVALID_PROBABILITY_MODEL');
  e.code = 'INVALID_PROBABILITY_MODEL';
  return e;
}

// 概率必须有限非负且归一化（和 ≈ 1，容差 1e-6）
function checkDist(values) {
  const ok = values.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0);
  if (!ok || Math.abs(values.reduce((a, b) => a + b, 0) - 1) > PROB_TOL) throw invalidModel();
}

export function expectedInfoGain(post, observationModel) {
  const ids = Object.keys(post);
  if (ids.length === 0) return 0;
  checkDist(ids.map((h) => post[h]));
  if (Object.keys(observationModel ?? {}).length === 0) return 0;
  for (const h of ids) {
    const row = observationModel[h];
    if (row === null || typeof row !== 'object') throw invalidModel();
    checkDist(Object.values(row));
  }
  const obs = new Set(ids.flatMap((h) => Object.keys(observationModel[h] ?? {})));
  const joint = [...obs].map((o) => ids.map((h) => post[h] * (observationModel[h]?.[o] ?? 0)));
  const total = joint.flat().reduce((a, b) => a + b, 0);
  if (total <= 0) return 0;
  let expected = 0;
  for (const row of joint) {
    const po = row.reduce((a, b) => a + b, 0);
    if (po > 0) expected += (po / total) * entropy(row.map((v) => v / po));
  }
  const ig = entropy(ids.map((h) => post[h])) - expected;
  return Math.abs(ig) < EPS ? 0 : Math.max(0, ig);
}

export function selectAction(M, { weights = {}, allowStop = true } = {}) {
  const w = { ig: 1, u: 1, c: 1, ...weights };
  const finite = (x) => typeof x === 'number' && Number.isFinite(x);
  const badScore = !Object.values(w).every(finite) || [...M.A.values()].some((a) => !finite(a.cost) || !finite(a.utility));
  if (badScore) return { ok: false, error: 'INVALID_ACTION_SCORE_PARAMS', chosen: null };
  let post;
  try {
    post = posterior(M);
  } catch (e) {
    if (e.code) return { ok: false, error: e.code, chosen: null };
    throw e;
  }
  const scores = {};
  const details = {};
  let best = null;
  for (const a of M.A.values()) {
    let ig;
    try {
      ig = expectedInfoGain(post, a.observationModel);
    } catch (e) {
      if (e.code === 'INVALID_PROBABILITY_MODEL') return { ok: false, error: e.code, actionId: a.id, chosen: null };
      throw e;
    }
    const parts = [w.ig * ig, w.u * a.utility, w.c * a.cost];
    const score = parts[0] + parts[1] - parts[2];
    if (!parts.every(finite) || !finite(score)) {
      return { ok: false, error: 'INVALID_ACTION_SCORE_PARAMS', actionId: a.id, chosen: null };
    }
    scores[a.id] = score;
    details[a.id] = { ig, utility: a.utility, cost: a.cost };
    if (best === null || score > scores[best.id]) best = a;
  }
  const stopRecommended = allowStop && (best === null || scores[best.id] < 0);
  if (stopRecommended) {
    return { ok: true, chosen: { id: 'STOP', stop: true, execute: () => null }, scores, details, stopRecommended };
  }
  return { ok: true, chosen: best, scores, details, stopRecommended: false };
}

// ---------- 机制 4：verifyProof（独立校验器，不信任 proof 内任何自报字段） ----------
export function verifyProof(proof, { baseEvidenceIds = [], rules = [], targetId } = {}) {
  if (!proof || !Array.isArray(proof.steps) || !Array.isArray(proof.baseEvidence)) return false;
  const raw = rules instanceof Map ? [...rules.values()] : Array.isArray(rules) ? rules : Object.values(rules);
  const list = raw.map((r) => ({
    id: r.id, premises: [...(r.premises ?? [])], outList: [...(r.outList ?? [])],
    conclusion: r.conclusion ?? null, defeasible: Boolean(r.defeasible),
  }));
  const byId = new Map(list.map((r) => [r.id, r]));
  const trusted = new Set(baseEvidenceIds);
  if (!proof.baseEvidence.every((id) => trusted.has(id))) return false;
  const { S: real, U: over } = settleRules(list, trusted); // 独立重建：real=确定成立集，over=可能成立上界（含 undecided）
  const same = (a, b) => JSON.stringify(sorted(a ?? [])) === JSON.stringify(sorted(b ?? []));
  const proved = new Set(proof.baseEvidence);
  const used = [];
  for (const step of proof.steps) {
    const rule = byId.get(step?.ruleId);
    if (!rule || rule.conclusion !== step.conclusion) return false;
    if (!same(step.premises, rule.premises) || !same(step.outList, rule.outList)) return false;
    if (proved.has(rule.conclusion)) return false; // 重复推导已证结论的冗余步骤
    if (!rule.premises.every((x) => proved.has(x))) return false;
    if (rule.outList.some((o) => proved.has(o) || real.has(o) || over.has(o))) return false; // 规则被 outList 阻断
    proved.add(rule.conclusion);
    used.push(rule);
  }
  if (JSON.stringify(proof.ruleIds) !== JSON.stringify(used.map((r) => r.id))) return false;
  if (proof.defeasible !== used.some((r) => r.defeasible)) return false;
  if (targetId === undefined || !proved.has(targetId) || !real.has(targetId)) return false;
  if (proof.targetId !== undefined && proof.targetId !== targetId) return false;
  // 依赖闭包：自 targetId 反向追溯，所有步骤的结论必须落在闭包内，否则含无关冗余步骤
  const needed = new Set([targetId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const step of proof.steps) {
      if (!needed.has(step.conclusion)) continue;
      for (const x of byId.get(step.ruleId).premises) if (!needed.has(x)) { needed.add(x); grew = true; }
    }
  }
  return proof.steps.every((step) => needed.has(step.conclusion));
}

// ---------- TEM：结构与内容分离（抽象结构模式 + 内容绑定） ----------
// 先预检全部绑定与规则 ID，再写入；任何失败 M.K 与 M.R 零部分写入（未绑定槽位仍抛 unbound，同样发生在写入之前）
export function instantiateSchema(M, schema, binding) {
  const slots = new Set([...schema.base, ...schema.steps.flatMap((s) => [...s.premises, s.conclusion])]);
  for (const slot of slots) {
    if (typeof binding?.[slot] !== 'string' || !Object.hasOwn(binding, slot)) throw new Error(`instantiateSchema: slot ${slot} unbound`);
  }
  if ([...slots].some((slot) => binding[slot] === '')) return { ok: false, error: 'INVALID_BINDING_CONTENT' };
  const ruleIds = schema.steps.map((s, i) => `${schema.name}#${i}@${binding[s.conclusion]}`);
  if (new Set(ruleIds).size !== ruleIds.length || ruleIds.some((id) => M.R.has(id))) return { ok: false, error: 'RULE_ID_CONFLICT' };
  const newProps = [];
  const newRules = [];
  try {
    for (const slot of slots) {
      const content = binding[slot];
      if (M.K.has(content)) continue;
      represent(M, { id: content, predicate: content, isBaseEvidence: schema.base.includes(slot) });
      newProps.push(content);
    }
    schema.steps.forEach((s, i) => {
      relate(M, {
        id: ruleIds[i], kind: 'implies',
        premises: s.premises.map((x) => binding[x]), conclusion: binding[s.conclusion], defeasible: Boolean(s.defeasible),
      });
      newRules.push(ruleIds[i]);
    });
  } catch (e) {
    for (const id of newRules) M.R.delete(id);
    for (const id of newProps) M.K.delete(id);
    refreshStatus(M);
    throw e;
  }
  return Object.fromEntries([...slots].map((s) => [s, binding[s]]));
}

// ---------- Batch 5C：中间思维形状（关系拓扑 × 约束 × 可干预边）导出 / 变换 / 世界反馈回灌 ----------
const SHAPE_VERSION = 1;

// cyrb53 确定性 53 位结构摘要（零依赖；只要拓扑/约束/节点状态/可干预动作变，摘要必变）
function digestOf(v) {
  const s = JSON.stringify(v);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

const shapeCore = (s) => ({ nodes: s.nodes, edges: s.edges, constraints: s.constraints, affordances: s.affordances });
const withDigest = (s) => ({ ...s, shapeDigest: digestOf(shapeCore(s)) });

// 边在节点状态下是否激活：前提全 accepted 且 outList 无 accepted（incompatible 边：两端同时 accepted）
function edgeActive(states, e) {
  const on = (id) => states.get(id) === 'accepted';
  if (e.kind === 'incompatible') return on(e.from) && on(e.to);
  return e.premises.every(on) && !e.outList.some(on);
}

export function exportThoughtShape(M, { goal = null } = {}) {
  const nodes = sorted(M.K.keys()).map((id) => {
    const p = M.K.get(id);
    return { id, state: p.status, isBaseEvidence: isBase(p), entrenchment: p.entrenchment };
  });
  const states = new Map(nodes.map((n) => [n.id, n.state]));
  const edges = sorted(M.R.keys()).map((id) => {
    const r = M.R.get(id);
    const e = {
      id, kind: r.kind, from: r.from, to: r.to, premises: [...r.premises], outList: [...r.outList],
      conclusion: r.conclusion, defeasible: r.defeasible, active: false,
    };
    return { ...e, active: edgeActive(states, e) };
  });
  const constraints = [];
  for (const e of edges) {
    if (e.kind === 'incompatible') constraints.push({ id: `conflict:${e.id}`, type: 'conflict', targets: sorted([e.from, e.to]) });
    if (e.outList.length > 0) constraints.push({ id: `out_guard:${e.id}`, type: 'out_guard', targets: sorted(e.outList) });
  }
  for (const id of sorted(M.K.keys())) {
    if (M.K.get(id).protected) constraints.push({ id: `protected:${id}`, type: 'protected', targets: [id], protectedIds: [id] });
  }
  const affordances = sorted(M.A.keys()).map((actionId) => {
    const a = M.A.get(actionId);
    return { actionId, cost: a.cost, utility: a.utility, score: a.utility - a.cost };
  });
  return withDigest({ version: SHAPE_VERSION, goal, nodes, edges, constraints, affordances, shapeDigest: null });
}

const bad = (error) => ({ ok: false, error });
const validShape = (s) => s !== null && typeof s === 'object' && Array.isArray(s.nodes) && Array.isArray(s.edges)
  && Array.isArray(s.constraints) && typeof s.shapeDigest === 'string';

// 纯函数：深拷贝后施加拓扑变换，概念节点（nodes 的 id/state）一律不动，原 shape 绝不被修改
export function transformThoughtShape(shape, op = {}) {
  if (!validShape(shape)) return bad('INVALID_THOUGHT_SHAPE');
  const next = cloneData(shape);
  const states = new Map(next.nodes.map((n) => [n.id, n.state]));
  const known = (ids) => ids.every((id) => states.has(id));
  const edge = next.edges.find((e) => e.id === op?.edgeId);
  if (op?.op === 'lift_constraint') {
    const targets = Array.isArray(op.targets) ? sorted(op.targets.map(String)) : [];
    const type = op.type ?? 'conflict';
    if (targets.length < 1 || !known(targets) || !['conflict', 'out_guard', 'protected'].includes(type)) return bad('INVALID_TRANSFORM_OP');
    if (type === 'out_guard' && !edge) return bad('INVALID_TRANSFORM_OP'); // out_guard 必须绑定真实边，编译器按 out_guard:<edgeId> 取
    const id = type === 'out_guard' ? `out_guard:${edge.id}` : op.id ?? `${type}:lift:${targets.join('|')}`;
    if (next.constraints.some((c) => c.id === id)) return bad('CONSTRAINT_EXISTS');
    if (type === 'out_guard') edge.outList = sorted(new Set([...edge.outList, ...targets]));
    next.constraints.push(type === 'protected' ? { id, type, targets, protectedIds: [...targets] } : { id, type, targets });
    if (type === 'out_guard') for (const e of next.edges) e.active = edgeActive(states, e);
    return { ok: true, shape: withDigest(next), shapeDigest: withDigest(next).shapeDigest };
  }
  if (!['invert', 'prune_edge', 'rewire'].includes(op?.op) || !edge) return bad('INVALID_TRANSFORM_OP');
  if (op.op === 'prune_edge') {
    next.edges = next.edges.filter((e) => e !== edge);
    next.constraints = next.constraints.filter((c) => c.id !== `out_guard:${edge.id}` && c.id !== `conflict:${edge.id}`);
  } else if (op.op === 'invert') {
    if (edge.kind === 'incompatible') [edge.from, edge.to] = [edge.to, edge.from];
    else {
      // 逆变换不是等价推理：保留全部原前提作候选目标，显式标探索性假设，不冒充有效推理
      const old = [...edge.premises];
      if (old.length === 0 || edge.conclusion === null) return bad('INVALID_TRANSFORM_OP');
      Object.assign(edge, {
        premises: [edge.conclusion], conclusion: old[0], from: edge.conclusion, to: old[0], candidateTargets: old,
        originalPremises: old, originalConclusion: edge.conclusion,
        epistemicStatus: 'EXPLORATORY_HYPOTHESIS', defeasible: true, validInference: false,
      });
    }
  } else {
    const premises = Array.isArray(op.premises) ? op.premises.map(String) : edge.premises;
    const conclusion = op.conclusion ?? edge.conclusion;
    if (!known(premises) || (conclusion !== null && !known([conclusion]))) return bad('INVALID_TRANSFORM_OP');
    Object.assign(edge, { premises, conclusion, from: premises[0] ?? null, to: conclusion });
  }
  for (const e of next.edges) e.active = edgeActive(states, e);
  const out = withDigest(next);
  return { ok: true, shape: out, shapeDigest: out.shapeDigest };
}

// 外部世界偏差回灌：match===false 时经 reviseAGM / retract + propagateTMS 真改主体信念，并重导出下一轮形状（goal 全程保留）
// 多前提规则观测到 ¬C 且归因不唯一：绝不默认撤第一个前提，而是登记竞争溯因假设，等待区分性观测
export function ingestWorldFeedback(M, feedback = {}) {
  const goal = feedback?.goal ?? M.W.goal;
  const prev = exportThoughtShape(M, { goal });
  const done = (revised, extra = {}) => {
    const nextShape = exportThoughtShape(M, { goal });
    const nextShapeDigest = nextShape.shapeDigest;
    return {
      ok: true, revised, prevShapeDigest: prev.shapeDigest, nextShapeDigest,
      shapeChanged: prev.shapeDigest !== nextShapeDigest, nextShape, ...extra,
    };
  };
  if (feedback === null || typeof feedback !== 'object') return bad('INVALID_FEEDBACK');
  if (feedback.match !== false) return done(false);
  const { contradictedPremiseId, newEvidenceId } = feedback;
  const multi = Array.isArray(contradictedPremiseId) && contradictedPremiseId.length > 1;
  const pid = Array.isArray(contradictedPremiseId) && !multi ? contradictedPremiseId[0] : contradictedPremiseId;
  const single = !multi && typeof pid === 'string';
  if (!single && newEvidenceId === undefined && (feedback.ambiguousCause === true || multi)) {
    const causes = (multi ? contradictedPremiseId : feedback.candidateCauses ?? []).map(String);
    const abduced = [];
    for (const cause of causes) {
      const id = `abduce:${feedback.action ?? 'world'}:${cause}`;
      if (!M.H.has(id)) hypothesize(M, { id, prior: 1 / causes.length, explains: [] });
      abduced.push(id);
    }
    return done(false, {
      abducedHypotheses: abduced, ambiguousCauses: causes, reason: 'AMBIGUOUS_CAUSE_NEED_DISCRIMINATING_PROBE',
    });
  }
  const p = single ? M.K.get(pid) : null;
  if (!p) return bad('UNKNOWN_CONTRADICTED_PREMISE');
  if (feedback.ambiguousCause === true && newEvidenceId === undefined) {
    return bad('AMBIGUOUS_CAUSE_NEEDS_EXPLICIT_COUNTER_EVIDENCE');
  }
  if (newEvidenceId === undefined && isBase(p) && !p.protected) {
    retract(M, pid);
    return done(true, { method: 'retract', retracted: [pid] });
  }
  const r = reviseAGM(M, { propositionId: newEvidenceId ?? `fb:neg:${pid}`, negateOf: pid });
  if (!r.ok) return bad(r.error);
  return done(true, { method: 'reviseAGM', retracted: r.retracted });
}
