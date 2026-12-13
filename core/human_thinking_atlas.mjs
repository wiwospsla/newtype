// core/human_thinking_atlas.mjs — 人类 8 项基础思维能力地图 + AI 思维错位/“问题看小了”诊断器 + 规律生创有序穷举 + thinkStep 统一协议
// 纯函数、零依赖、零相对 import；全部判定基于结构化字段与计数规则，不靠关键词猜意图；同输入必同输出（确定性）；null/undefined/乱类型入参不崩。
// 唯一例外：STATE_CHANGE_UNTRACKED / AUTHORITY_UNDEFINED 需要判断“是否写/改/外部动作”，对字符串形式的 action 用一个动词表判定，对象形式 {kind,before,verify} 走结构化字段。
export const THINKING_CAPABILITIES = Object.freeze(
  ['fact_vs_judgment', 'goal_definition', 'causal_tracing', 'boundary_and_scale', 'contradiction_spotting', 'tradeoff_comparison',
  'evidence_and_uncertainty', 'authority_and_outcome']);

const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
const label = (x) => { if (typeof x === 'string') return x.trim().slice(0, 120); if (x == null) return '';
  if (typeof x !== 'object') return String(x).slice(0, 120);
  try { return String(x.name ?? x.id ?? x.title ?? x.text ?? JSON.stringify(x)).slice(0, 120); } catch { return '[unserializable]'; } };
const list = (x) => (Array.isArray(x) ? x : x == null || x === '' ? [] : [x]).map(label).filter(Boolean);
const rawList = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]).filter((a) => a != null && a !== '');
const str = (x) => label(x);
const uniq = (a) => [...new Set(a)];
const MUTATING = /^(write|edit|modify|update|delete|remove|deploy|send|post|push|publish|exec|execute|写|改|删|发|部署|执行)/i;
const EXTERNAL = new Set(['external', 'send', 'post', 'push', 'publish', 'deploy', 'network', 'api']);

function normalize(input) {
  const i = typeof input === 'string' ? { goal: input } : obj(input);
  return {
    goal: str(i.goal), scope: uniq(list(i.currentScope)), targets: uniq(list(i.affectedTargets)), stakeholders: uniq(list(i.stakeholders)),
    actions: rawList(i.actions), evidence: list(i.evidence), risks: list(i.risks), constraints: list(i.constraints),
      timeHorizon: str(i.timeHorizon),
    successMetric: str(i.successMetric), alternatives: list(i.alternatives), authority: i.authority ?? null, fallback: i.fallback ?? null,
      riskObjs: rawList(i.risks),
  };
}
const actKind = (a) => (a && typeof a === 'object' ? str(a.kind ?? a.type ?? a.tool).toLowerCase() : str(a).toLowerCase());
const isMutating = (a) => (a && typeof a === 'object' ? a.write === true || a.external === true || MUTATING.test(actKind(a))
  || EXTERNAL.has(actKind(a)) : MUTATING.test(str(a)));
const isExternal = (a) => (a && typeof a === 'object' ? a.external === true
  || EXTERNAL.has(actKind(a)) : /^(send|post|push|publish|deploy|发|部署)/i.test(str(a)));
const tracked = (a) => a && typeof a === 'object' && !!str(a.before ?? a.stateBefore) && !!str(a.verify ?? a.after ?? a.verification);
const hasAuthority = (au) => (typeof au === 'string' ? au.trim() !== '' : !!au && typeof au === 'object'
  && !!str(au.grantedBy ?? au.owner ?? au.by));
const covers = (scope, t) => scope.some((s) => t === s || t.startsWith(s.endsWith('/') ? s : `${s}/`));

const CATALOG = [
  ['SYMPTOM_AS_ROOT', '把症状当根因', 5, '补因果链：症状 → 机制 → 根因', '这个现象由哪条机制产生？去掉它现象会消失吗？',
    (n) => (n.evidence.length === 0 && n.risks.length === 0 ? [`evidence=0 且 risks=0，没有任何机制依据（goal=“${n.goal}”）`] : [])],
  ['SCOPE_TOO_NARROW', '把大问题看小了', 8, '从单点扩到端到端任务链与全部受影响对象', '这个改动还会波及哪些没列进范围的对象与上下游？',
    (n) => { const out = n.targets.filter((t) => !covers(n.scope, t));
    if (out.length) return [`affectedTargets 超出 currentScope：${out.slice(0, 5).join('、')}`];
    return n.scope.length <= 1 && n.stakeholders.length < 2
    && n.actions.length > 0 ? [`只盯 ${n.scope.length} 个范围、${n.stakeholders.length} 个相关方，未覆盖端到端任务链`] : []; }],
  ['MEANS_AS_END', '把手段当目的', 7, '先写用户成功标准，再选手段', '做成什么样用户才算达到目的？怎么量？',
    (n) => (!n.goal || !n.successMetric || /^[\w./-]+\.(mjs|js|ts|py)$/.test(n.goal)
    ? [`goal=“${n.goal}”，successMetric=“${n.successMetric}”`] : [])],
  ['EVIDENCE_AS_ASSERTION', '把断言当证据', 9, '为每条结论挂文件原文/命令输出', '哪条命令输出或文件原文能证明这个结论？',
    (n) => ((n.actions.length > 0 || n.goal) && n.evidence.length === 0 ? [`actions=${n.actions.length}，evidence=0`] : [])],
  ['STATE_CHANGE_UNTRACKED', '状态变更无前后核验', 6, '为每个写/改动作记录事前状态与事后核验', '动手前状态是什么？动手后用什么验证真的变了？',
    (n) => { const bad = n.actions.filter((a) => isMutating(a) && !tracked(a));
    return bad.length ? [`${bad.length} 个写/改动作缺 before 或 verify：${bad.slice(0, 3).map(label).join('、')}`] : []; }],
  ['AUTHORITY_UNDEFINED', '授权未定义', 9, '声明谁授权、用户能否随时接管', '谁授权了这个外部动作？用户能随时叫停并接管吗？',
    (n) => (n.actions.some(isExternal) && !hasAuthority(n.authority) ? ['存在外部动作但 authority 未声明 grantedBy'] : [])],
  ['SINGLE_PATH_ASSUMED', '只假设一条路径', 7, '至少再给 1 条备选和失败回退', '这条路失败了怎么办？还有别的路吗？',
    (n) => (n.alternatives.length < 2 && !n.fallback
    && !n.riskObjs.some((r) => r && typeof r === 'object' && (r.mitigation || r.fallback))
    ? [`alternatives=${n.alternatives.length}，无 fallback`] : [])],
  ['TIME_HORIZON_MISSING', '缺时间尺度', 4, '补 1 步/多步/长期三档后果', '一周、一个月后这件事会变成什么样？',
    (n) => ((n.actions.some(isExternal) || n.actions.length > 1 || n.stakeholders.length > 0)
    && !n.timeHorizon ? ['有持续/外部影响但 timeHorizon 为空'] : [])],
];
const NARROW_CODES = new Set(['SCOPE_TOO_NARROW', 'MEANS_AS_END', 'SINGLE_PATH_ASSUMED', 'TIME_HORIZON_MISSING']);

/** 8 类思维错位诊断；入参任意类型都不抛。 */
export function diagnoseThinkingErrors(input) {
  const n = normalize(input); const diagnostics = [];
  for (const [code, name, weight, expandDirection, nextQuestion, hit] of CATALOG) {
    const ev = hit(n); if (!ev.length) continue;
    diagnostics.push({ code, name, evidence: ev.join('；'),
      confidence: Math.min(0.95, Math.round((0.6 + 0.07 * ev.length + weight / 100) * 100) / 100), expandDirection, nextQuestion,
      severity: weight });
  }
  diagnostics.sort((a, b) => b.severity - a.severity || (a.code < b.code ? -1 : 1));
  return { ok: true, errorCount: diagnostics.length, narrowedProblem: diagnostics.some((d) => NARROW_CODES.has(d.code)), diagnostics,
    expandPlan: diagnostics.map((d) => ({ code: d.code, expandDirection: d.expandDirection, ask: d.nextQuestion })) };
}

const cap = (v, fallback, lo, hi) => { const x = Math.floor(Number(v));
  return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : fallback; };
const SCALES = ['local', 'end_to_end', 'system', 'long_term'];
const PRINCIPLES = [['separation', '分离：把冲突的两面放到不同时间/模块'], ['inversion', '反转：把代价项变成可利用的输入'], ['prior_action', '预先作用：在冲突发生前先做缓冲/校验'],
  ['localization', '局部化：只在受影响的最小范围承担代价']];
const CATEGORIES = [['fact', (n) => n.constraints.length, '哪些是已验证的事实，哪些只是判断？'],
  ['judgment', (n) => n.risks.length || n.alternatives.length, '这个判断有没有备选与风险支撑？'],
  ['goal', (n) => n.goal && n.successMetric, '目标和成功标准到底是什么？'], ['means', (n) => n.actions.length, '用什么手段、做哪几步？'],
  ['authority', (n) => hasAuthority(n.authority), '谁授权，能否随时接管？'], ['evidence', (n) => n.evidence.length, '证据是哪条命令输出或文件原文？'],
  ['outcome', (n) => n.successMetric || n.timeHorizon, '结果怎么量，多久后复查？']];

function operators(n) {
  const subjects = (n.stakeholders.length ? n.stakeholders : ['user', 'agent']).slice(0, 4);
  const scopes = uniq([...n.scope, ...n.targets, ...(n.scope.length ? [] : ['local', 'end_to_end'])]).slice(0, 4);
  const controls = ['human_takeover', 'agent_autonomous', 'shared_review'];
  const improve = n.successMetric || n.goal || 'goal';
    const costs = (n.risks.length ? n.risks : n.constraints.length ? n.constraints : ['complexity']).slice(0, 3);
  const morphology = []; for (const s of subjects) for (const sc of scopes) for (const c of controls) {
    if (n.stakeholders.includes(s) && n.scope.includes(sc) && c === 'agent_autonomous') continue; // 已覆盖组合不重复生成
    morphology.push({ title: `${s} × ${sc} × ${c}`, premise: `主体 ${s} 在范围 ${sc} 下由 ${c} 控制`, contradiction: `${c} 的收益 vs 对 ${sc} 的失控风险`,
      verifiablePrediction: `在 ${sc} 上用 ${c} 执行后，${improve} 的核验命令输出应通过且 ${s} 可随时叫停`, cost: 1 + controls.indexOf(c) });
  }
  const triz = []; for (const c of costs) for (const [p, desc] of PRINCIPLES) triz.push(
    { title: `${p}:${c}`, premise: desc, contradiction: `提升「${improve}」 vs 抬高「${c}」`,
    verifiablePrediction: `采用 ${p} 后，「${c}」的度量不高于基线而「${improve}」的度量上升`, cost: 2 });
  const sets = [n.scope, n.actions.map(label), uniq([...n.targets.filter((t) => !covers(n.scope, t)), ...n.stakeholders]),
    n.timeHorizon ? n.risks : []]; const seen = new Set(); const lift = [];
  SCALES.forEach((sc, k) => { const fresh = sets[k].filter((x) => !seen.has(x)); sets[k].forEach((x) => seen.add(x));
    if (k > 0 && fresh.length) lift.push({ title: `${SCALES[k - 1]} → ${sc}`, premise: `${sc} 尺度新出现：${fresh.slice(0, 4).join('、')}`,
    contradiction: `${SCALES[k - 1]} 看不到的依赖/风险在 ${sc} 才暴露`, verifiablePrediction: `对 ${fresh[0]} 做一次实际检查，应发现与 ${SCALES[k - 1]} 结论不同的依赖或风险`,
    cost: 1 + k }); });
  const inquiry = CATEGORIES.filter(([, ok]) => !ok(n)).map(
    ([cat, , q]) => ({ title: `缺范畴:${cat}`, premise: q, contradiction: `没有 ${cat} 就无法判断结论成立`,
    verifiablePrediction: `补上 ${cat} 后，诊断中对应错误数应减少至少 1 个`, cost: 1 }));
  return [['morphology', morphology], ['triz_inversion', triz], ['scale_lift', lift], ['category_inquiry', inquiry]];
}

/** 4 组规律算子有序穷举：算子轮流取一条，直到预算用完；同输入同顺序。 */
export function generateStructuredInsights(input, { maxCandidates = 12 } = {}) {
  const budget = cap(maxCandidates, 12, 0, 64); const groups = operators(normalize(input)); const candidates = []; const seen = new Set();
  for (let round = 0; candidates.length < budget && groups.some(([, g]) => round < g.length); round++) {
    for (const [operator, g] of groups) { const c = g[round]; if (!c || candidates.length >= budget) continue;
      const key = `${operator}|${c.title}`; if (seen.has(key)) continue; seen.add(key);
      candidates.push({ id: `${operator}#${candidates.length + 1}`, operator, ...c }); }
  }
  return { ok: true, maxCandidates: budget, count: candidates.length, operators: groups.map(([o]) => o), candidates };
}

/** 统一思考协议：缺项检查 → 诊断 → 规律生创 → 8 项能力账本；有缺项或任一诊断未解则拒绝给完整决策。 */
export function thinkStep(input, opts = {}) {
  const n = normalize(input); const o = obj(opts);
  const missing = [['goal', n.goal], ['currentScope', n.scope.length], ['successMetric', n.successMetric]].filter(([, v]) => !v).map(
    ([k]) => k);
  const diagnosis = diagnoseThinkingErrors(input); const insights = generateStructuredInsights(input, { maxCandidates: o.maxCandidates });
  const hit = (...codes) => diagnosis.diagnostics.some((d) => codes.includes(d.code));
    const has = (op) => insights.candidates.some((c) => c.operator === op);
  const rows = { fact_vs_judgment: [n.constraints.length > 0 || n.evidence.length > 0, hit('EVIDENCE_AS_ASSERTION')],
    goal_definition: [!!n.goal, hit('MEANS_AS_END')], causal_tracing: [n.risks.length > 0 || n.evidence.length > 0, hit('SYMPTOM_AS_ROOT')],
    boundary_and_scale: [n.scope.length > 0 && has('scale_lift'), hit('SCOPE_TOO_NARROW')],
    contradiction_spotting: [has('triz_inversion') && (n.risks.length > 0 || n.constraints.length > 0), hit('STATE_CHANGE_UNTRACKED')],
    tradeoff_comparison: [n.alternatives.length > 0, hit('SINGLE_PATH_ASSUMED')],
    evidence_and_uncertainty: [n.evidence.length > 0 && !!n.timeHorizon, hit('TIME_HORIZON_MISSING')],
    authority_and_outcome: [hasAuthority(n.authority) || !!n.successMetric, hit('AUTHORITY_UNDEFINED')] };
  const capabilityLedger = THINKING_CAPABILITIES.map(
    (capability) => ({ capability, used: rows[capability][0], unresolved: rows[capability][1] }));
  const blocked = missing.length > 0 || diagnosis.errorCount > 0;
  return { ok: true, verdict: blocked ? 'BLOCKED_NEED_EXPANSION' : 'READY_WITH_EVIDENCE', missing,
    narrowedProblem: diagnosis.narrowedProblem, expandPlan: diagnosis.expandPlan, diagnosis, insights, capabilityLedger };
}

const hash = (s) => { let h = 5381; for (const ch of s) h = ((h * 33) ^ ch.codePointAt(0)) >>> 0; return h.toString(16).padStart(8, '0'); };
// 注意：本文件的 compilePersonaPolicy 仅输出「领域参考建议」；治理授权的唯一权威归属 core/virtual_commander.mjs（compilePersonaPolicy + evaluateAuthority），此处结果不得用于放行任何动作。
/** 人格画像 → 可版本化/可审阅/可撤销的决策策略（不塞整篇提示词）；同画像同 version，画像变则 version 变。 */
export function compilePersonaPolicy(profile = {}) {
  const p = obj(profile); const priorities = uniq(list(p.priorities ?? p.values));
    const unacceptableConsequences = uniq(list(p.unacceptableConsequences ?? p.redLines));
    const takeoverTriggers = uniq(list(p.takeoverTriggers ?? p.takeover));
  return { version: `persona-policy@${hash(JSON.stringify([priorities, unacceptableConsequences, takeoverTriggers]))}`, priorities,
    unacceptableConsequences, takeoverTriggers, revocable: true, directCommandOverridesAll: true };
}
const DEFAULT_HYPS = [['H1', 'render', '渲染层：数据正确但显示/样式/DOM 出错', ['dom_snapshot']],
  ['H2', 'data', '数据层：存储或读写结果本身已错', ['storage_readback', 'network_trace']],
  ['H3', 'contract', '接口契约层：前后端字段/协议不一致', ['network_trace', 'schema_diff']],
  ['H4', 'state', '状态污染层：上一次残留状态/缓存污染本次结果', ['storage_readback', 'dom_snapshot']]];
const toHyp = (h, i) => { const o = typeof h === 'string' ? { claim: h } : obj(h);
  return { id: str(o.id) || `H${i + 1}`, layer: str(o.layer), claim: str(o.claim ?? o.name ?? o.text),
  probes: uniq(list(o.probes ?? o.probe)) }; };
/** 竞争假设 → 判别 → 真观测 → 反证修订 → 决策。无 evidenceRef 的观测一律不计（自报不算证据）；反证推翻 currentDecision 依赖的假设必改 nextDecision。 */
export function runEpistemicLoop(input) {
  const { symptom = '', context = {}, hypotheses = [], observations = [], personaPolicy = null, currentDecision = null } = obj(input);
  const hyps = (Array.isArray(hypotheses) && hypotheses.length ? hypotheses.map(toHyp) :
    DEFAULT_HYPS.map(([id, layer, claim, probes]) => ({ id, layer, claim: `${claim}（症状：${str(symptom)}）`, probes })));
  const obs = rawList(observations).map(obj);
    const valid = obs.filter((o) => typeof o.supports === 'boolean' && str(o.evidenceRef) && hyps.some((h) => h.id === str(o.hypothesisId)))
    ;
  const ignoredObservations = obs.filter((o) => !valid.includes(o)).map(
    (o) => ({ hypothesisId: str(o.hypothesisId),
    reason: typeof o.supports !== 'boolean' ? 'supports 非布尔' : !str(o.evidenceRef) ? '缺 evidenceRef，自报不算证据' : '未知 hypothesisId' }));
  const refs = (id, v) => valid.filter((o) => str(o.hypothesisId) === id && o.supports === v).map((o) => str(o.evidenceRef));
  const rows = hyps.map((h) => { const against = refs(h.id, false); const forRefs = refs(h.id, true);
    return { ...h, status: against.length ? 'falsified' : forRefs.length ? 'supported' : 'open', evidenceAgainst: against,
    evidenceFor: forRefs }; });
  const alive = rows.filter((r) => r.status !== 'falsified');
    const falsified = rows.filter((r) => r.status === 'falsified').map((r) => r.id);
    const supported = rows.filter((r) => r.status === 'supported').map((r) => r.id);
  const probes = uniq(alive.flatMap((r) => r.probes)); let discriminatingProbe = null; let best = -1;
  for (const p of probes) { const k = alive.filter((r) => r.probes.includes(p)).length; const power = Math.min(k, alive.length - k);
    if (power > best) { best = power; discriminatingProbe = p; } }
  const lead = alive.find((r) => r.status === 'supported') ?? alive[0] ?? null;
    const cur = typeof currentDecision === 'string' ? { action: currentDecision, dependsOn: '' } : currentDecision
    && typeof currentDecision === 'object' ? { ...currentDecision, dependsOn: str(currentDecision.dependsOn) } : null;
  const overturned = cur && cur.dependsOn && falsified.includes(cur.dependsOn);
    const pol = personaPolicy && typeof personaPolicy === 'object' ? personaPolicy : null;
  const text = JSON.stringify([symptom, context]);
    const takeover = pol ? (pol.takeoverTriggers ?? []).filter((t) => t && text.includes(t)) : [];
  const fresh = lead ? { action: lead.status === 'supported'
    ? `按已被实证支持的 ${lead.id} 修复：${lead.claim}` : `先执行判别检查 ${discriminatingProbe ?? '最小复现'} 再决定（当前领先假设 ${lead.id}）`, dependsOn: lead.id } :
    { action: 'EXPAND_HYPOTHESES：全部假设已被反证，补充新假设后重跑', dependsOn: '' };
  const nextDecision = overturned || !cur ? fresh : cur; const origin = overturned ? rows.find((r) => r.id === cur.dependsOn) : null;
  return { ok: true, steps: ['diagnose', 'hypothesize', 'discriminate', 'observe', 'revise', 'decide'], symptom: str(symptom),
    hypotheses: rows, falsified, supported, discriminatingProbe, ignoredObservations, decisionChanged: !!overturned,
    nextDecision: { ...nextDecision, ...(takeover.length ? { requiresHumanTakeover: true, takeoverBy: takeover } : {}) },
    revisionReason: overturned ? `原决策依赖的 ${cur.dependsOn} 被反证推翻（证据：${origin.evidenceAgainst.join('、')}），转向 ${fresh.dependsOn || '扩展假设'}` :
      '', personaPolicyVersion: pol?.version ?? null };
}

const rng = (x) => (Array.isArray(x) && x.length === 2 && x.every((v) => typeof v === 'number' && Number.isFinite(v))
  && x[0] <= x[1] ? x : null);
const safe = (f) => { try { return f(); } catch { return undefined; } };
/** 微积分级形而上链（真计算）：①约束消融 ②区间/互斥辩证求解 ③中心差分一/二阶导（无 modelFn 不编造）④⑤结构化实证→runEpistemicLoop→反证后沿 dependsOn 撤销下游并重算。纯函数、确定性、任意入参不抛。 */
export function runMetaphysicalChain(input) {
  const i = obj(input); const thesis = str(i.thesis); const domain = str(i.domain); const subject = thesis || domain || '未命名命题';
    const antithesis = str(i.antithesis);
  const cs = rawList(i.constraints).map((c) => {
    const o = obj(c); return c && typeof c === 'object' ? { ...o, id: str(o.id ?? o.name) } : { id: str(c) }; }).filter((c) => c.id);
  // 逐项移除 c，重新判定目标是否仍成立：true=仍成立(冗余) false=不成立(必要) undefined=无法判定
  const holdsWithout = (c) => { const rest = cs.filter((x) => x !== c).map((x) => x.id);
    const r = typeof c.test === 'function' ? safe(() => !!c.test({ removed: c.id, remaining: rest, thesis })) :
      typeof i.goalHolds === 'function' ? safe(() => !!i.goalHolds(rest)) : undefined;
    return r !== undefined ? r : typeof c.blocksGoalWhenRemoved === 'boolean' ? !c.blocksGoalWhenRemoved : typeof c.necessary === 'boolean'
      ? !c.necessary : undefined; };
  const abl = cs.map((c) => [c.id, holdsWithout(c)]); const necessaryInvariants = abl.filter(([, h]) => h === false).map(([id]) => id);
    const redundantConstraints = abl.filter(([, h]) => h === true).map(([id]) => id);
    const undetermined = abl.filter(([, h]) => h === undefined).map(([id]) => id);
  const ra = rng(i.thesisRange); const rb = rng(i.antithesisRange); const tc = list(i.thesisConstraints);
    const ac = list(i.antithesisConstraints); const both = !!(ra && rb);
  const conflictSet = rawList(i.mutuallyExclusive).filter((p) => Array.isArray(p) && p.length === 2).map((p) => p.map(str)).filter(
    ([a, b]) => (tc.includes(a) && ac.includes(b)) || (tc.includes(b) && ac.includes(a))).map((pair) => ({ kind: 'exclusive', pair }));
  let sol = null; if (both) { const lo = Math.max(ra[0], rb[0]); const hi = Math.min(ra[1], rb[1]);
    if (lo <= hi) sol = { range: [lo, hi], value: (lo + hi) / 2 };
    else conflictSet.push({ kind: 'range', thesisRange: ra, antithesisRange: rb }); }
  const formal = both || (tc.length > 0 && ac.length > 0);
  const dialectic = conflictSet.length ? { status: 'INCOMPATIBLE_CONFLICT', feasible: false, feasibleSolution: null, conflictSet } : formal
    ? { status: 'SYNTHESIZED', feasible: true, feasibleSolution: sol ?? { keeps: uniq([...tc, ...ac]) }, conflictSet: [] } :
    { status: 'UNSOLVED', feasible: null, feasibleSolution: null, conflictSet: [], reason: 'NO_FORMAL_BOUNDS' };
  const cal = obj(i.calculus); const fn = [i.modelFn, cal.modelFn].find((f) => typeof f === 'function'); const x0 = Number(i.x0 ?? cal.x0);
    const h = Number(i.h ?? cal.h ?? 1e-4);
  let calculus = { computed: false, firstDerivative: null, secondDerivative: null, reason: 'NO_COMPUTATIONAL_MODEL' };
  if (fn) { const v = Number.isFinite(x0) && Number.isFinite(h)
    && h > 0 ? safe(() => [x0 - h, x0, x0 + h].map((x) => Number(fn(x)))) : null;
    calculus = !(Number.isFinite(x0) && h > 0 && Number.isFinite(h)) ? { ...calculus, reason: 'BAD_WORKING_POINT' } : !v
    || !v.every(Number.isFinite) ? { ...calculus, reason: 'MODEL_NON_FINITE' } :
    { computed: true, method: 'central_difference', x0, h, f0: v[1], firstDerivative: (v[2] - v[0]) / (2 * h),
    secondDerivative: (v[2] - 2 * v[1] + v[0]) / (h * h) }; }
  const premises = rawList(i.premises).map(
    (p, k) => { const o = obj(p); return { id: str(o.id) || `P${k + 1}`, claim: str(o.claim ?? o.text ?? p) }; });
  // 字符串不算实证，必须结构化 {evidenceRef,supports,targetId}
  const observations = rawList(i.observations ?? i.evidence).filter((o) => o && typeof o === 'object').map(
    (o) => ({ ...o, hypothesisId: str(o.targetId ?? o.hypothesisId) }));
  const loop = premises.length ? runEpistemicLoop({ symptom: subject, hypotheses: premises, observations }) : null;
    const falsified = loop?.falsified ?? [];
  const concl = rawList(i.conclusions).map(obj).map(
    (c) => ({ id: str(c.id), claim: str(c.claim), dependsOn: list(c.dependsOn), fallbackClaim: str(c.fallbackClaim),
    recomputeFn: typeof c.recomputeFn === 'function' ? c.recomputeFn : null })).filter((c) => c.id); const dead = new Set(falsified);
    const killed = [];
  for (let grew = true; grew;) { grew = false;
    for (const c of concl) if (!dead.has(c.id) && c.dependsOn.some((d) => dead.has(d))) { dead.add(c.id); killed.push(c.id); grew = true; }
    }
  const invalidatedConclusions = concl.filter((c) => killed.includes(c.id)).map(
    (c) => ({ id: c.id, claim: c.claim, because: c.dependsOn.filter((d) => dead.has(d)) }));
    const survivingConclusions = concl.filter((c) => !dead.has(c.id)).map((c) => c.id);
  // 反证后重算四态：只有真执行 recomputeFn 且产出 claim 才是 RECOMPUTED(recomputed:true)；仅套用静态 fallbackClaim 是 FALLBACK_APPLIED(recomputed:false，绝不冒充重算)；无依据或
  // 无可用来源是 NEEDS_RECOMPUTE；无失效结论是 NOT_REQUIRED。
  // 重算依据只取已被实证支持的存活前提 verifiedSurvivingPremises；存活但未证的 openPremises 单列，不得当依据。
  const survivingPremises = premises.filter((p) => !dead.has(p.id)).map((p) => p.id);
    const verifiedSurvivingPremises = survivingPremises.filter((id) => (loop?.supported ?? []).includes(id));
    const openPremises = survivingPremises.filter((id) => !verifiedSurvivingPremises.includes(id));
  const globalFn = typeof i.recomputeFn === 'function' ? i.recomputeFn : null; const revisedConclusions = []; const needsRecompute = [];
  for (const c of concl.filter((x) => killed.includes(x.id))) {
    const fn = c.recomputeFn ?? globalFn; let claim = ''; let how = 'NEEDS_RECOMPUTE';
    if (verifiedSurvivingPremises.length) { if (fn) {
      const r = safe(() => fn({ conclusion: { id: c.id, claim: c.claim }, survivingPremises: [...verifiedSurvivingPremises],
      verifiedSurvivingPremises: [...verifiedSurvivingPremises], openPremises: [...openPremises], falsified: [...falsified] }));
      claim = str(r && typeof r === 'object' ? r.claim : r); if (claim) how = 'RECOMPUTED'; } if (!claim && c.fallbackClaim) {
      claim = c.fallbackClaim; how = 'FALLBACK_APPLIED'; } }
    if (claim) revisedConclusions.push({ id: c.id, claim, before: c.claim, basedOn: [...verifiedSurvivingPremises],
      openPremises: [...openPremises], recomputed: how === 'RECOMPUTED', recomputeStatus: how }); else needsRecompute.push(c.id); }
  const recomputeStatus = !killed.length ? 'NOT_REQUIRED' : needsRecompute.length ? 'NEEDS_RECOMPUTE' :
    revisedConclusions.some((r) => r.recomputeStatus === 'FALLBACK_APPLIED') ? 'FALLBACK_APPLIED' : 'RECOMPUTED';
    const recomputed = recomputeStatus === 'RECOMPUTED';
  const recomputeDiff = revisedConclusions.length
    ? { before: invalidatedConclusions.filter((c) => revisedConclusions.some((r) => r.id === c.id)).map(
    (c) => ({ id: c.id, claim: c.claim })), after: revisedConclusions.map((r) => ({ id: r.id, claim: r.claim })),
    changed: revisedConclusions.some((r) => r.claim !== r.before) } : null;
  const ungrounded = [...(premises.length ? (loop.hypotheses.filter((p) => p.status === 'open').map((p) => `前提无结构化实证：${p.id}`)) :
    ['NO_PREMISES：未提供可被证伪的前提']), ...undetermined.map((id) => `约束无法判定必要性：${id}`), ...(dialectic.status === 'UNSOLVED' ? ['辩证双方无可计算边界'] : [])]
    ;
  const verdict = falsified.length ? 'PREMISE_FALSIFIED' : dialectic.status === 'INCOMPATIBLE_CONFLICT' ? 'INCOMPATIBLE_CONFLICT' :
    ungrounded.length ? 'NEEDS_GROUNDING' : 'SYNTHESIZED';
  const flags = { ablation: abl.length > undetermined.length, dialectic: dialectic.status !== 'UNSOLVED', calculus: calculus.computed,
    epistemic: !!loop && (loop.supported.length + falsified.length) > 0 }; const level = Object.values(flags).filter(Boolean).length;
    const missing = Object.keys(flags).filter((k) => !flags[k]);
  const trapped = /^[\w./-]+\.(mjs|js|ts|py)$/.test(thesis);
    const higherOrderFrame = trapped ? `把「${subject}」从执行层上提：按“目的—约束—验证”重新定义` : `把「${subject}」写成可验证的契约`;
    const tension = `正题「${subject}」 vs 反题「${antithesis || '未给出'}」`;
  const stages = [{ order: 1, name: 'ontology', necessaryInvariants, redundantConstraints, undetermined },
    { order: 2, name: 'dialectic', tension, ...dialectic }, { order: 3, name: 'calculus', ...calculus },
    { order: 4, name: 'category_lift', trappedInToolLayer: trapped, higherOrderFrame },
    { order: 5, name: 'meta_epistemic', falsified, supported: loop?.supported ?? [], ungroundedAssumptions: ungrounded }];
  return { ok: true, depthLevel: `COMPUTED_${level}_OF_4`, computedDepth: { ...flags, level, missing }, stages, necessaryInvariants,
    redundantConstraints, undetermined, tension, dialectic, status: dialectic.status, feasible: dialectic.feasible,
    feasibleSolution: dialectic.feasibleSolution, conflictSet: dialectic.conflictSet, calculus, higherOrderFrame, falsified,
    invalidatedConclusions, survivingConclusions, recomputed, recomputeStatus, revisedConclusions, recomputeDiff, survivingPremises,
    verifiedSurvivingPremises, openPremises, needsRecompute, ungroundedAssumptions: ungrounded, verdict,
    actionableShift: verdict === 'SYNTHESIZED' ? `按可行综合解推进「${subject}」` : verdict === 'PREMISE_FALSIFIED'
    ? `前提 ${falsified.join('、')} 已被反证，下游 ${killed.join('、') || '无'} 失效，${recomputed ? '已按已实证前提真重算' : recomputeStatus === 'FALLBACK_APPLIED'
    ? '仅套用静态回退(FALLBACK_APPLIED，未真重算)' : '需重算(NEEDS_RECOMPUTE)'}` : verdict === 'INCOMPATIBLE_CONFLICT'
    ? '正反约束不可兼容，需放宽其一或缩小范围，不得假装综合' : `先补：${ungrounded[0]}` };
}
