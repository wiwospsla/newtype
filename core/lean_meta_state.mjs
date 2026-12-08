// core/lean_meta_state.mjs — Lean 4【元】深层齿轮（纯函数，零 import，不读盘不写盘）
// ① TransparencyMode ② Coercion ③ WHNF + E-graph ④ LocalContext vs ScopedEnvExtension ⑤ TacticM 快照回滚 ⑥ CoreM→MetaM→TermElabM→TacticM 单子栈
// 失败一律返回 { ok:false, error }；回调（桥接器 / kernelCheck）抛错时先回滚快照再原样抛出，绝不吞错。
export const TRANSPARENCY_MODES = Object.freeze(['reducible', 'instances', 'default', 'all']);

const str = (v) => (typeof v === 'string' ? v.trim() : '');
const strs = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const uniq = (a) => [...new Set(a)];
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const BAD_KEY = new Set(['__proto__', 'constructor', 'prototype']);
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, structuredClone(o[k])]));
const K_RED = ['id', 'label', 'domain', 'scope'];
const K_INST = [...K_RED, 'pre', 'post', 'constraints'];
const K_DEF = [...K_INST, 'action', 'summary', 'reliability', 'metaType'];

// ---- ① Transparency：同一节点按 4 级透明度裁剪（'all' = 完整深拷贝，含 rawRefs / evidenceRefs / edges）----
export function applyTransparency(node, mode = 'default') {
  if (!TRANSPARENCY_MODES.includes(mode)) return { ok: false, error: 'INVALID_TRANSPARENCY' };
  if (!isRec(node)) return { ok: false, error: 'INVALID_NODE' };
  if (mode === 'all') return structuredClone(node);
  return { ...pick(node, mode === 'reducible' ? K_RED : mode === 'instances' ? K_INST : K_DEF), isSorry: node.isSorry === true };
}

// ---- ② Coercion：异构外部数据 -> 统一类型（桥接器可动态注册；桥接器函数不进快照深拷贝，按引用保留）----
const base = (r) => (isRec(r) ? { id: r.id, label: r.label, domain: r.domain, origin: r.origin, evidenceRef: str(r.evidenceRef) || str(r.ref), constraints: r.constraints, pre: r.pre, post: r.post, action: r.action } : {});
const textOf = (r, ...ks) => { if (!isRec(r)) return str(r); for (const k of ks) if (str(r[k])) return str(r[k]); return ''; };
const DEFAULT_BRIDGES = [
  ['raw_text', 'WorldClaim', (r) => ({ ...base(r), text: textOf(r, 'text', 'content', 'claim') })],
  ['error_log', 'FailureCase', (r) => ({ ...base(r), text: textOf(r, 'error', 'message', 'text') })],
  ['repo_artifact', 'StructuralFact', (r) => { const b = base(r); return { ...b, evidenceRef: b.evidenceRef || textOf(r, 'path'), text: `${textOf(r, 'path')} ${textOf(r, 'summary', 'text')}` }; }],
  ['chat_turn', 'UserConstraint', (r) => { const b = base(r); const text = textOf(r, 'text', 'content'); return { ...b, text, origin: str(b.origin) || 'user', evidenceRef: b.evidenceRef || textOf(r, 'turnId'), constraints: strs(b.constraints).length ? b.constraints : [text] }; }],
];
const DEFAULT_TARGET = { raw_text: 'WorldClaim', error_log: 'FailureCase', repo_artifact: 'StructuralFact', chat_turn: 'UserConstraint' };

export function registerCoercion(state, { from, to, bridge } = {}) {
  const f = str(from); const t = str(to);
  if (!isRec(state) || !isRec(state.coercions) || !f || !t || typeof bridge !== 'function') return { ok: false, error: 'INVALID_COERCION' };
  state.coercions[`${f}->${t}`] = bridge;
  return { ok: true, key: `${f}->${t}` };
}
export function createMetaState() {
  const state = { coercions: {}, scopedExtensions: {}, openScopes: [], localContext: [], sorryHoles: [], egraph: { classes: {} } };
  for (const [from, to, bridge] of DEFAULT_BRIDGES) registerCoercion(state, { from, to, bridge });
  return state;
}
const validState = (s) => isRec(s) && isRec(s.coercions) && isRec(s.scopedExtensions) && isRec(s.egraph) && isRec(s.egraph.classes) && Array.isArray(s.openScopes) && Array.isArray(s.localContext) && Array.isArray(s.sorryHoles);
const targetOf = (raw) => { if (isRec(raw) && str(raw.targetType)) return str(raw.targetType); const k = isRec(raw) ? str(raw.kind) || 'raw_text' : 'raw_text'; return Object.hasOwn(DEFAULT_TARGET, k) ? DEFAULT_TARGET[k] : ''; };

// ---- ③ WHNF：弱头范式（去前缀 / 耗时数字 / 标点 / 多余空白，同义词归一）----
const PREFIX = /^\s*(?:\[[^\]\n]*\]|(?:error|warn|warning|info|debug|fatal|错误|警告|提示)\s*[:：])\s*/i;
export function normalizeWHNF(text) {
  let s = String(text ?? '').toLowerCase();
  for (let prev = null; prev !== s;) { prev = s; s = s.replace(PREFIX, ''); }
  return s.replace(/\d+(?:\.\d+)?\s*(?:ms|毫秒|秒|分钟|minutes?|mins?|seconds?|secs?|s)(?![a-z])/g, ' ')
    .replace(/crlf|换行符/g, ' eol ').replace(/超时|time\s*out/g, ' timeout ').replace(/预算|budget/g, ' budget ')
    .replace(/[^\p{L}\p{N}_\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

/** 把任意外部条目按 targetType 精化成统一形状；桥接器抛错原样上抛（不吞） */
export function coerceExternalData(state, rawItem, targetType) {
  const t = str(targetType);
  if (!validState(state) || !t) return { ok: false, error: 'NO_COERCION_PATH' };
  const from = isRec(rawItem) ? str(rawItem.kind) : '';
  const key = from ? `${from}->${t}` : Object.keys(state.coercions).find((k) => k.endsWith(`->${t}`));
  if (!key || !Object.hasOwn(state.coercions, key)) return { ok: false, error: 'NO_COERCION_PATH' };
  const out = state.coercions[key](isRec(rawItem) ? structuredClone(rawItem) : rawItem);
  if (!isRec(out)) return { ok: false, error: 'COERCION_FAILED' };
  const text = str(out.text) || str(out.label); const whnf = normalizeWHNF(text);
  if (!whnf) return { ok: false, error: 'EMPTY_ITEM' };
  return { ok: true, item: { id: str(out.id) || `${t}:${whnf}`, label: str(out.label) || text.slice(0, 80), domain: str(out.domain) || 'general', text, whnf, origin: str(out.origin),
    evidenceRefs: uniq([...strs(out.evidenceRefs), str(out.evidenceRef)].filter(Boolean)), constraints: strs(out.constraints), pre: strs(out.pre), post: strs(out.post), action: str(out.action),
    summary: str(out.summary) || text.slice(0, 200), reliability: Number.isFinite(out.reliability) ? out.reliability : 0, metaType: t, kind: from || key.split('->')[0],
    rawRefs: strs(out.rawRefs), edges: Array.isArray(out.edges) ? structuredClone(out.edges) : [] } };
}

/** E-graph：按 (domain, whnf) 归并等价条目；保留首个 canonical，累计 count / aliases / evidenceRefs */
export function mergeIntoEGraph(egraph, items) {
  if (!isRec(egraph) || !isRec(egraph.classes) || !Array.isArray(items)) return { ok: false, error: 'INVALID_EGRAPH' };
  let mergedDuplicates = 0; let skipped = 0;
  for (const raw of items) {
    const text = isRec(raw) ? str(raw.text) || str(raw.label) : ''; const whnf = isRec(raw) ? str(raw.whnf) || normalizeWHNF(text) : '';
    if (!whnf) { skipped += 1; continue; }
    const domain = str(raw.domain) || 'general'; const key = `${domain}|${whnf}`;
    const refs = uniq([...strs(raw.evidenceRefs), str(raw.evidenceRef)].filter(Boolean));
    if (!Object.hasOwn(egraph.classes, key)) { egraph.classes[key] = { key, domain, whnf, canonical: structuredClone({ ...raw, domain, whnf }), count: 1, aliases: [], evidenceRefs: refs }; continue; }
    const c = egraph.classes[key]; mergedDuplicates += 1; c.count += 1;
    if (text && text !== c.canonical.text && !c.aliases.includes(text)) c.aliases.push(text);
    c.evidenceRefs = uniq([...c.evidenceRefs, ...refs]);
  }
  const classes = structuredClone(Object.values(egraph.classes));
  return { ok: true, classCount: classes.length, mergedDuplicates, skipped, classes };
}

// ---- ④ LocalContext（临时假设，只进 state.localContext）vs ScopedEnvExtension（作用域事实，只进 scopedExtensions[scope]）----
const okScope = (s) => { const v = str(s); return v && !BAD_KEY.has(v) ? v : ''; };
export function openScope(state, scope) {
  const s = okScope(scope);
  if (!validState(state) || !s) return { ok: false, error: 'INVALID_SCOPE' };
  if (!Object.hasOwn(state.scopedExtensions, s)) state.scopedExtensions[s] = [];
  if (!state.openScopes.includes(s)) state.openScopes.push(s);
  return { ok: true, openScopes: [...state.openScopes] };
}
export function closeScope(state, scope) {
  const s = okScope(scope);
  if (!validState(state) || !s) return { ok: false, error: 'INVALID_SCOPE' };
  state.openScopes = state.openScopes.filter((x) => x !== s); // 事实保留在 scopedExtensions，只是不再激活
  return { ok: true, openScopes: [...state.openScopes] };
}
const putFact = (list, fact) => { const i = fact.id ? list.findIndex((f) => f.id === fact.id) : -1; if (i >= 0) list[i] = fact; else list.push(fact); };
export function addScopedFact(state, scope, fact) {
  const s = okScope(scope);
  if (!validState(state) || !s || !isRec(fact) || !(str(fact.id) || str(fact.label) || str(fact.text))) return { ok: false, error: 'INVALID_FACT' };
  putFact((state.scopedExtensions[s] = Object.hasOwn(state.scopedExtensions, s) ? state.scopedExtensions[s] : []), { ...structuredClone(fact), scope: s, isSorry: fact.isSorry === true });
  return { ok: true, scope: s, size: state.scopedExtensions[s].length };
}
export function addLocalHyp(state, hyp) {
  if (!validState(state) || !isRec(hyp) || !(str(hyp.id) || str(hyp.label) || str(hyp.text))) return { ok: false, error: 'INVALID_HYP' };
  putFact(state.localContext, { ...structuredClone(hyp), scope: '$local', isSorry: hyp.isSorry === true });
  return { ok: true, size: state.localContext.length };
}
export function clearLocalContext(state) {
  if (!validState(state)) return { ok: false, error: 'INVALID_STATE' };
  const cleared = state.localContext.length; state.localContext = [];
  return { ok: true, cleared };
}
/** 只返回已打开作用域的事实 + 当前 localContext；未打开的作用域一个字都不漏 */
export function queryActiveFacts(state, { transparency = 'default' } = {}) {
  if (!TRANSPARENCY_MODES.includes(transparency)) return { ok: false, error: 'INVALID_TRANSPARENCY' };
  if (!validState(state)) return { ok: false, error: 'INVALID_STATE' };
  const facts = [...state.openScopes.flatMap((s) => (Object.hasOwn(state.scopedExtensions, s) ? state.scopedExtensions[s] : [])), ...state.localContext];
  return { ok: true, openScopes: [...state.openScopes], facts: facts.map((f) => applyTransparency(f, transparency)) };
}

// ---- ⑤ TacticM：深拷贝快照 + 无损回滚（桥接器函数按引用保留，其余全部 structuredClone）----
export function saveMetaState(state) {
  if (!validState(state)) return { ok: false, error: 'INVALID_STATE' };
  const { coercions, ...rest } = state;
  return { ...structuredClone(rest), coercions: { ...coercions } };
}
/** 返回一个全新的 state（快照本身不被后续修改污染） */
export function restoreMetaState(snapshot) {
  if (!validState(snapshot)) return { ok: false, error: 'INVALID_SNAPSHOT' };
  const { coercions, ...rest } = snapshot;
  return { ...structuredClone(rest), coercions: { ...coercions } };
}

// ---- ⑥ 单子栈 CoreM(校验/快照) → MetaM(E-graph 归并) → TermElabM(Coercion 精化) → TacticM(kernelCheck 提交，抛错回滚) ----
const defaultKernel = (it) => it.evidenceRefs.length > 0 && it.origin !== 'ai_generated';
export function runMetaPipeline(state, rawInputs, { scope = 'general', kernelCheck = null, transparency = 'default' } = {}) {
  const s = okScope(scope); // CoreM：入口校验
  if (!validState(state) || !s || !Array.isArray(rawInputs)) return { ok: false, error: 'INVALID_PIPELINE_INPUT' };
  if (!TRANSPARENCY_MODES.includes(transparency)) return { ok: false, error: 'INVALID_TRANSPARENCY' };
  if (kernelCheck !== null && typeof kernelCheck !== 'function') return { ok: false, error: 'INVALID_KERNEL_CHECK' };
  const check = kernelCheck ?? defaultKernel;
  const snap = saveMetaState(state);
  try {
    const items = []; const rejected = [];
    rawInputs.forEach((raw, index) => { // TermElabM：失败进 rejected，不阻断其余条目
      const r = coerceExternalData(state, raw, targetOf(raw));
      if (r.ok) items.push(r.item); else rejected.push({ index, error: r.error });
    });
    const merged = mergeIntoEGraph(state.egraph, items); // MetaM：等价类归并
    openScope(state, s);
    let committedCount = 0; const sorryHoles = [];
    for (const key of uniq(items.map((it) => `${it.domain}|${it.whnf}`))) { // TacticM：逐等价类过 kernel
      const c = state.egraph.classes[key];
      const fact = { ...structuredClone(c.canonical), evidenceRefs: [...c.evidenceRefs], count: c.count, aliases: [...c.aliases] };
      state.sorryHoles = state.sorryHoles.filter((h) => !(h.key === key && h.scope === s));
      if (Boolean(check(structuredClone(fact)))) { addScopedFact(state, s, { ...fact, isSorry: false }); committedCount += 1; continue; }
      const hole = { ...fact, key, scope: s, isSorry: true }; // 缺证据：显式 sorry，绝不冒充已证实
      state.sorryHoles.push(hole); sorryHoles.push(structuredClone(hole));
    }
    return { ok: true, scope: s, committedCount, sorryHoles, mergedDuplicates: merged.mergedDuplicates, rejected, activeView: queryActiveFacts(state, { transparency }).facts };
  } catch (e) { Object.assign(state, restoreMetaState(snap)); throw e; }
}

// ---- ⑦ 见微知著溯因（视界论：由视界裂纹反推剩余 r；ICML 2026《LLMs can't jump》：跳出局部补丁，先核验高维不变量）----
// 每条猜想一律 isSorry:true（未证实），只给正交轴与低成本探针；纯函数，不改 state、不读盘不写盘。
const CLUE_RULES = [
  [/\beol\b/, 'EOL_CONTRACT', '全局跨平台换行契约不变量：仓内所有读写点对 CRLF/LF 的处理口径一致', '平台/换行/编码', '拿一份 CRLF 样本和一份 LF 样本各跑一遍同一解析，对比输出是否逐字相同'],
  [/\bbudget\b|\bcost\b|超过上限|上限|exceed/, 'COST_PARETO', '全局拓扑-成本帕累托边界不变量：预算上限与结构复杂度之间存在不可同时突破的前沿', '成本/拓扑', '把预算减半与加倍各跑一次最小用例，看失败点是否随预算线性移动'],
  [/不存在|missing|undefined|not found|enoent/, 'TRUTH_SOURCE_DRIFT', '接口契约真值源漂移不变量：调用方依赖的名字/路径与真值源（磁盘或导出表）已不一致', '契约/真值源', '用 grep 对照调用方与被调用方的导出名和路径，逐字核对一次'],
];
const CLUE_GENERIC = ['SCOPE_BOUNDARY_MISSING', '作用域边界缺失不变量：该异常发生在某个未声明的作用域边界之外，局部补丁只会把症状推到邻近作用域', '作用域/边界', '列出异常涉及的全部作用域，在最小复现里逐个开关 openScope 看症状是否迁移'];
export function abduceFromSmallClue(state, { clue = '', domain = 'general', observedAt = '' } = {}) {
  if (!validState(state)) return { ok: false, error: 'INVALID_STATE' };
  const whnf = normalizeWHNF(clue);
  if (!whnf) return { ok: false, error: 'EMPTY_CLUE' };
  const dom = str(domain) || 'general'; const at = str(observedAt);
  const words = whnf.split(' ').filter((w) => w.length > 1);
  const facts = [...Object.values(state.scopedExtensions).flat(), ...state.sorryHoles];
  const related = facts.filter((f) => { const w = f.whnf || normalizeWHNF(f.text || f.label || ''); return words.some((x) => w.split(' ').includes(x)); }).map((f) => f.id || f.key || f.label).filter(Boolean);
  const hit = CLUE_RULES.filter(([re]) => re.test(whnf));
  const picked = (hit.length ? hit : [[null, ...CLUE_GENERIC]]).slice(0, 3);
  const conjectures = picked.map(([, tag, hypothesis, orthogonalAxis, lowCostProbe]) => ({ id: `abduce:${dom}:${tag}`, isSorry: true, hypothesis, orthogonalAxis, lowCostProbe, domain: dom, observedAt: at, relatedFacts: uniq(related).slice(0, 3) }));
  return { ok: true, whnf, conjectures, jumpSuggestion: `别在报错现场打局部补丁：先用「${conjectures[0].lowCostProbe}」这类低成本探针核验全局不变量，探针不过再回头改代码。` };
}
