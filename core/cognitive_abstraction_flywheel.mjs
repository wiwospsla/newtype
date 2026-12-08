// core/cognitive_abstraction_flywheel.mjs — 立体认知升维飞轮（Wake-Sleep）：L1 案例原石 → L2 参数化可执行原语 → L3 冲突分叉跨域原理。
// 对应《经验树_未来图书馆》挂/合/分/枯四动作、《一致性即经验发现》效率分 e=(uses*contextCount)/(length+cost)、DreamCoder Wake-Sleep、Experience Compression Spectrum(arXiv:2604.15877)。
// 挂=Wake（带证据的真实案例入树）；合/分/枯=Sleep（升维抽象 + 修剪）。零 npm 依赖、零相对 import；落盘 tmp+renameSync 原子写；坏 JSON 降级空库，其它 IO 错误照抛不吞。
import fs from 'node:fs';
import path from 'node:path';

const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nz = (v) => typeof v === 'string' && v.trim() !== '';
const J = (v) => JSON.stringify(v) ?? 'undefined';
const pv = (params, k) => (k in params ? J(params[k]) : '∅'); // 缺键与 null 区分开
const uniq = (a) => [...new Set(a)];
const groupBy = (arr, keyFn) => { const m = new Map(); for (const x of arr) { const k = keyFn(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return [...m.values()]; };

export const createFlywheelStore = () => ({ version: 1, l1Cases: [], l2Primitives: {}, l3Principles: {}, decayedIds: [], sleepCycles: 0 });

/** 5 大 Lean 元经验类型：每类经验用不同的"尺子"验、交给不同角色的模型 */
export const EXPERIENCE_META_TYPES = Object.freeze({
  FormalProof: Object.freeze({ leanKind: 'theorem', verifier: '0/1测试裁判', defaultModelRole: 'strong_logic' }),
  ProbabilisticHeuristic: Object.freeze({ leanKind: 'heuristic_prior', verifier: '净增益lift', defaultModelRole: 'fast_cheap' }),
  NonlinearDynamic: Object.freeze({ leanKind: 'dynamical_system', verifier: '和乐胶合', defaultModelRole: 'world_sim' }),
  TacitEmbodied: Object.freeze({ leanKind: 'tacit_exemplar', verifier: '正反例对照', defaultModelRole: 'multimodal_taste' }),
  ValueNormative: Object.freeze({ leanKind: 'norm_axiom', verifier: '用户原话确认', defaultModelRole: 'human_governor' }),
});
const ROLE_HINT = { strong_logic: /opus|reason|think|\bo[13]\b|r1|pro\b|logic/i, fast_cheap: /mini|flash|haiku|lite|fast|cheap|turbo/i, world_sim: /sim|world|opus|reason/i, multimodal_taste: /vision|vl\b|multimodal|omni|4o|gemini/i, human_governor: /human|governor/i };
const DEFAULT_META = 'ProbabilisticHeuristic';

/** 场景-模型路由：按元类型给出角色 + 尺子；availableModels（字符串或 {name,role}）非空时挑最匹配的一个，挑不到 pickedModel=null */
export function routeModelForExperienceType(metaType, { availableModels = [] } = {}) {
  if (!Object.hasOwn(EXPERIENCE_META_TYPES, metaType)) return { ok: false, error: 'INVALID_META_TYPE' };
  const m = EXPERIENCE_META_TYPES[metaType];
  const names = (Array.isArray(availableModels) ? availableModels : []).map((x) => (isRec(x) ? { name: x.name ?? x.id, role: x.role } : { name: x, role: undefined })).filter((x) => nz(x.name));
  const picked = names.find((x) => x.role === m.defaultModelRole) ?? names.find((x) => ROLE_HINT[m.defaultModelRole].test(x.name)) ?? null;
  return { ok: true, metaType, leanKind: m.leanKind, role: m.defaultModelRole, verifier: m.verifier, pickedModel: picked ? picked.name : null };
}

/** 读盘：缺文件 / 坏 JSON / 结构不对 → 空库；权限等 IO 错误照常抛出 */
export function loadFlywheelStore(file) {
  if (!fs.existsSync(file)) return createFlywheelStore();
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { if (e instanceof SyntaxError) return createFlywheelStore(); throw e; }
  if (!isRec(raw) || !Array.isArray(raw.l1Cases)) return createFlywheelStore();
  return {
    version: 1, l1Cases: raw.l1Cases.filter(isRec), l2Primitives: isRec(raw.l2Primitives) ? raw.l2Primitives : {}, l3Principles: isRec(raw.l3Principles) ? raw.l3Principles : {},
    decayedIds: Array.isArray(raw.decayedIds) ? raw.decayedIds : [], sleepCycles: Number.isFinite(raw.sleepCycles) ? raw.sleepCycles : 0,
  };
}

/** 原子写盘：同目录 tmp + renameSync，半截文件不会出现在正式路径上 */
export function saveFlywheelStore(file, store) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 1), 'utf8');
  fs.renameSync(tmp, file);
  return file;
}

/** 动作① 挂（Wake）：无证据（evidenceRef 为空）绝不挂树；同 id 再挂 = 复现计数 +1 */
export function mountL1Case(store, { id, domain, situation, actionPattern, params = {}, outcome = 'pass', cost = 1, evidenceRef = '', metaType = DEFAULT_META } = {}) {
  const okCost = typeof cost === 'number' && Number.isFinite(cost) && cost >= 0;
  if (!Object.hasOwn(EXPERIENCE_META_TYPES, metaType)) return { ok: false, error: 'INVALID_META_TYPE' };
  if (![domain, situation, actionPattern, evidenceRef].every(nz) || !isRec(params) || !['pass', 'fail'].includes(outcome) || !okCost) return { ok: false, error: 'INVALID_L1_CASE' };
  const cid = nz(id) ? id : `${domain}|${situation}|${actionPattern}|${outcome}|${J(params)}`;
  const hit = store.l1Cases.find((c) => c.id === cid);
  if (hit) {
    if (hit.domain !== domain || hit.situation !== situation || hit.actionPattern !== actionPattern || hit.outcome !== outcome) return { ok: false, error: 'ID_CONFLICT' };
    hit.count += 1; hit.evidenceRef = evidenceRef;
    return { ok: true, id: cid, totalL1: store.l1Cases.length, count: hit.count };
  }
  store.l1Cases.push({ id: cid, layer: 1, domain, situation, actionPattern, params, outcome, cost, evidenceRef, count: 1, metaType });
  return { ok: true, id: cid, totalL1: store.l1Cases.length, count: 1 };
}

const alive = (store) => store.l1Cases.filter((c) => !store.decayedIds.includes(c.id));
const sameJson = (a, b) => J(a) === J(b);

/** 动作② 合（Sleep 升维）：同 (domain, actionPattern) 的成功案例复现 >= minConsistency 次 → 抽出变参/不变量，生成或升级 L2 参数化原语。已枯死的 L2 id 不再复活 */
export function compressL1ToL2(store, { minConsistency = 2 } = {}) {
  let promotedCount = 0;
  for (const g of groupBy(alive(store).filter((c) => c.outcome === 'pass'), (c) => `${c.domain}\u0000${c.actionPattern}`)) {
    const uses = g.reduce((s, c) => s + c.count, 0);
    const id = `l2:${g[0].domain}:${g[0].actionPattern}`;
    if (uses < minConsistency || store.decayedIds.includes(id)) continue;
    const keys = uniq(g.flatMap((c) => Object.keys(c.params)));
    const same = (k) => g.every((c) => pv(c.params, k) === pv(g[0].params, k));
    const varyingParams = keys.filter((k) => !same(k)).sort();
    const invariants = Object.fromEntries(keys.filter(same).sort().map((k) => [k, g[0].params[k]]));
    const situations = uniq(g.map((c) => c.situation)).sort();
    const avgCost = g.reduce((s, c) => s + c.cost * c.count, 0) / uses;
    const efficiency = Math.round(((uses * situations.length) / Math.max(1, varyingParams.length + avgCost)) * 1000) / 1000;
    const next = { id, layer: 2, domain: g[0].domain, actionPattern: g[0].actionPattern, paramsSchema: varyingParams, invariants, uses, situations, efficiency, sourceCaseIds: g.map((c) => c.id).sort() };
    if (!sameJson(store.l2Primitives[id], next)) promotedCount += 1;
    store.l2Primitives[id] = next;
  }
  return { ok: true, promotedCount, l2Count: Object.keys(store.l2Primitives).length };
}

/** 动作③ 分（Sleep 升维）：同 (domain, situation) 下 pass 与 fail 并存 → 对比 params（与 actionPattern）找出区分维度，升格 L3；找不到区分维度的只计入 unresolved，不编原理 */
export function splitConflictToL3(store) {
  let splitCount = 0; let unresolved = 0;
  for (const g of groupBy(alive(store), (c) => `${c.domain}\u0000${c.situation}`)) {
    const pass = g.filter((c) => c.outcome === 'pass'); const fail = g.filter((c) => c.outcome === 'fail');
    if (!pass.length || !fail.length) continue;
    const val = (c, k) => (k === 'actionPattern' ? J(c.actionPattern) : pv(c.params, k));
    const sep = (k) => { const f = new Set(fail.map((c) => val(c, k))); return !pass.some((c) => f.has(val(c, k))); };
    const discriminatingKeys = uniq([...pass, ...fail].flatMap((c) => Object.keys(c.params))).concat('actionPattern').filter(sep).sort();
    if (!discriminatingKeys.length) { unresolved += 1; continue; }
    const shown = (cs, k) => uniq(cs.map((c) => val(c, k))).join('|');
    const rule = `在「${g[0].situation}」下：${discriminatingKeys.map((k) => `${k}∈{${shown(pass, k)}} 走通，${k}∈{${shown(fail, k)}} 避开`).join('；')}`;
    const id = `l3:${g[0].domain}:${g[0].situation}`;
    const next = { id, layer: 3, domain: g[0].domain, situation: g[0].situation, discriminatingKeys, rule, passCaseIds: pass.map((c) => c.id).sort(), failCaseIds: fail.map((c) => c.id).sort(), domains: [g[0].domain], crossDomain: false };
    if (!sameJson({ ...store.l3Principles[id], domains: 0, crossDomain: 0 }, { ...next, domains: 0, crossDomain: 0 })) splitCount += 1;
    store.l3Principles[id] = next;
  }
  const sig = (p) => p.discriminatingKeys.join(',');
  for (const grp of groupBy(Object.values(store.l3Principles), sig)) { const domains = uniq(grp.map((p) => p.domain)).sort(); for (const p of grp) { p.domains = domains; p.crossDomain = domains.length > 1; } }
  return { ok: true, splitCount, l3Count: Object.keys(store.l3Principles).length, unresolved };
}

/** 动作④ 枯（Sleep 修剪）：效率分低于 minEfficiency 的 L2 原语枯死移出库，id 记入 decayedIds（之后不会被「合」复活）；L1 原石与 L3 原理不动 */
export function decayLowValue(store, { minEfficiency = 0.5 } = {}) {
  const decayed = [];
  for (const [id, p] of Object.entries(store.l2Primitives)) {
    if (!(p.efficiency < minEfficiency)) continue;
    delete store.l2Primitives[id]; decayed.push(id);
    if (!store.decayedIds.includes(id)) store.decayedIds.push(id);
  }
  return { ok: true, decayedCount: decayed.length, decayed: decayed.sort(), l2Count: Object.keys(store.l2Primitives).length };
}

/** 一轮睡眠：先合 → 再分 → 最后枯，sleepCycles +1；返回三步各自结果 */
export function runSleepCycle(store, { minConsistency = 2, minEfficiency = 0.5 } = {}) {
  const compress = compressL1ToL2(store, { minConsistency }); const split = splitConflictToL3(store); const decay = decayLowValue(store, { minEfficiency });
  store.sleepCycles += 1;
  return { ok: true, sleepCycles: store.sleepCycles, compress, split, decay };
}

const wild = (v) => v === undefined || v === null || v === '*' || (typeof v === 'string' && v.trim() === '');

/** 形状判别树检索（仿 Lean4 RefinedDiscrTree）：'*'/空串=通配；精确层=domain 与 actionPattern 都给定且命中；泛化层=通配命中，或按 requiredKeys 在 paramsSchema/invariants 合一（可跨域）。两层各按 efficiency 降序、合计截断 maxResults；附同域/跨域 L3。只读 */
export function queryByShapeDiscrTree(store, { domain = '*', situation = '*', actionPattern = '*', requiredKeys = [], maxResults = 5 } = {}) {
  const keys = Array.isArray(requiredKeys) ? requiredKeys.filter(nz) : [];
  const cap = Number.isInteger(maxResults) && maxResults > 0 ? maxResults : 5;
  const dOk = (p) => wild(domain) || p.domain === domain;
  const aOk = (p) => wild(actionPattern) || p.actionPattern === actionPattern;
  const sOk = (p) => wild(situation) || (p.situations ?? []).includes(situation);
  const kOk = (p) => keys.every((k) => (p.paramsSchema ?? []).includes(k) || Object.hasOwn(p.invariants ?? {}, k));
  const byEff = (a, b) => b.efficiency - a.efficiency || a.id.localeCompare(b.id);
  const isExact = (p) => !wild(domain) && !wild(actionPattern) && dOk(p) && aOk(p);
  const base = Object.values(store.l2Primitives).filter((p) => sOk(p) && kOk(p));
  const exactAll = base.filter(isExact).sort(byEff);
  const wildAll = base.filter((p) => !isExact(p) && ((dOk(p) && aOk(p)) || (keys.length > 0 && aOk(p)))).sort(byEff);
  const exactMatches = exactAll.slice(0, cap);
  const wildcardMatches = wildAll.slice(0, cap - exactMatches.length);
  const l3Constraints = Object.values(store.l3Principles).filter((p) => (wild(domain) || p.domain === domain || p.crossDomain) && (wild(situation) || p.situation === situation));
  return { ok: true, exactMatches, wildcardMatches, l3Constraints, totalMatched: exactAll.length + wildAll.length };
}

/** 外置领域经验包一键上手：血统防火墙（ai_generated / 非数组 cases 一律拒收）→ 逐条 mountL1Case（无 evidenceRef 的计入 rejectedCount）→ 立即 runSleepCycle 长出 L2/L3 */
export function mountExternalExperiencePack(store, pack) {
  if (pack?.origin === 'ai_generated' || !Array.isArray(pack?.cases)) return { ok: false, error: 'UNTRUSTED_OR_INVALID_PACK' };
  let mountedCount = 0; let rejectedCount = 0;
  for (const c of pack.cases) { if (isRec(c) && mountL1Case(store, c).ok) mountedCount += 1; else rejectedCount += 1; }
  runSleepCycle(store);
  return { ok: true, packName: nz(pack.name) ? pack.name : 'unnamed_pack', mountedCount, rejectedCount, snapshot: flywheelSnapshot(store) };
}

/** 只读快照：各层计数 + 效率分 Top5 的 L2 + 全部 L3 规则；纯函数，不改 store、不写盘 */
export function flywheelSnapshot(store) {
  const l2 = Object.values(store.l2Primitives).sort((a, b) => b.efficiency - a.efficiency || a.id.localeCompare(b.id));
  const l3 = Object.values(store.l3Principles);
  return {
    version: 1, sleepCycles: store.sleepCycles, decayedCount: store.decayedIds.length,
    byMetaType: Object.fromEntries(Object.keys(EXPERIENCE_META_TYPES).map((k) => [k, store.l1Cases.filter((c) => (c.metaType ?? DEFAULT_META) === k).length])),
    counts: { l1: store.l1Cases.length, l1Pass: store.l1Cases.filter((c) => c.outcome === 'pass').length, l1Fail: store.l1Cases.filter((c) => c.outcome === 'fail').length, l2: l2.length, l3: l3.length, crossDomainL3: l3.filter((p) => p.crossDomain).length },
    topL2: l2.slice(0, 5).map((p) => ({ id: p.id, efficiency: p.efficiency, uses: p.uses, paramsSchema: p.paramsSchema })), l3Rules: l3.map((p) => ({ id: p.id, discriminatingKeys: p.discriminatingKeys, rule: p.rule, crossDomain: p.crossDomain })),
  };
}
