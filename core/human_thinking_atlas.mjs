// core/human_thinking_atlas.mjs — 人类 8 项基础思维能力地图 + AI 思维错位/“问题看小了”诊断器 + 规律生创有序穷举 + thinkStep 统一协议
// 纯函数、零依赖、零相对 import；全部判定基于结构化字段与计数规则，不靠关键词猜意图；同输入必同输出（确定性）；null/undefined/乱类型入参不崩。
// 唯一例外：STATE_CHANGE_UNTRACKED / AUTHORITY_UNDEFINED 需要判断“是否写/改/外部动作”，对字符串形式的 action 用一个动词表判定，对象形式 {kind,before,verify} 走结构化字段。
export const THINKING_CAPABILITIES = Object.freeze(['fact_vs_judgment', 'goal_definition', 'causal_tracing', 'boundary_and_scale', 'contradiction_spotting', 'tradeoff_comparison', 'evidence_and_uncertainty', 'authority_and_outcome']);

const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
const label = (x) => { if (typeof x === 'string') return x.trim().slice(0, 120); if (x == null) return ''; if (typeof x !== 'object') return String(x).slice(0, 120); try { return String(x.name ?? x.id ?? x.title ?? x.text ?? JSON.stringify(x)).slice(0, 120); } catch { return '[unserializable]'; } };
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
    actions: rawList(i.actions), evidence: list(i.evidence), risks: list(i.risks), constraints: list(i.constraints), timeHorizon: str(i.timeHorizon),
    successMetric: str(i.successMetric), alternatives: list(i.alternatives), authority: i.authority ?? null, fallback: i.fallback ?? null, riskObjs: rawList(i.risks),
  };
}
const actKind = (a) => (a && typeof a === 'object' ? str(a.kind ?? a.type ?? a.tool).toLowerCase() : str(a).toLowerCase());
const isMutating = (a) => (a && typeof a === 'object' ? a.write === true || a.external === true || MUTATING.test(actKind(a)) || EXTERNAL.has(actKind(a)) : MUTATING.test(str(a)));
const isExternal = (a) => (a && typeof a === 'object' ? a.external === true || EXTERNAL.has(actKind(a)) : /^(send|post|push|publish|deploy|发|部署)/i.test(str(a)));
const tracked = (a) => a && typeof a === 'object' && !!str(a.before ?? a.stateBefore) && !!str(a.verify ?? a.after ?? a.verification);
const hasAuthority = (au) => (typeof au === 'string' ? au.trim() !== '' : !!au && typeof au === 'object' && !!str(au.grantedBy ?? au.owner ?? au.by));
const covers = (scope, t) => scope.some((s) => t === s || t.startsWith(s.endsWith('/') ? s : `${s}/`));

const CATALOG = [
  ['SYMPTOM_AS_ROOT', '把症状当根因', 5, '补因果链：症状 → 机制 → 根因', '这个现象由哪条机制产生？去掉它现象会消失吗？', (n) => (n.evidence.length === 0 && n.risks.length === 0 ? [`evidence=0 且 risks=0，没有任何机制依据（goal=“${n.goal}”）`] : [])],
  ['SCOPE_TOO_NARROW', '把大问题看小了', 8, '从单点扩到端到端任务链与全部受影响对象', '这个改动还会波及哪些没列进范围的对象与上下游？', (n) => { const out = n.targets.filter((t) => !covers(n.scope, t)); if (out.length) return [`affectedTargets 超出 currentScope：${out.slice(0, 5).join('、')}`]; return n.scope.length <= 1 && n.stakeholders.length < 2 && n.actions.length > 0 ? [`只盯 ${n.scope.length} 个范围、${n.stakeholders.length} 个相关方，未覆盖端到端任务链`] : []; }],
  ['MEANS_AS_END', '把手段当目的', 7, '先写用户成功标准，再选手段', '做成什么样用户才算达到目的？怎么量？', (n) => (!n.goal || !n.successMetric || /^[\w./-]+\.(mjs|js|ts|py)$/.test(n.goal) ? [`goal=“${n.goal}”，successMetric=“${n.successMetric}”`] : [])],
  ['EVIDENCE_AS_ASSERTION', '把断言当证据', 9, '为每条结论挂文件原文/命令输出', '哪条命令输出或文件原文能证明这个结论？', (n) => ((n.actions.length > 0 || n.goal) && n.evidence.length === 0 ? [`actions=${n.actions.length}，evidence=0`] : [])],
  ['STATE_CHANGE_UNTRACKED', '状态变更无前后核验', 6, '为每个写/改动作记录事前状态与事后核验', '动手前状态是什么？动手后用什么验证真的变了？', (n) => { const bad = n.actions.filter((a) => isMutating(a) && !tracked(a)); return bad.length ? [`${bad.length} 个写/改动作缺 before 或 verify：${bad.slice(0, 3).map(label).join('、')}`] : []; }],
  ['AUTHORITY_UNDEFINED', '授权未定义', 9, '声明谁授权、用户能否随时接管', '谁授权了这个外部动作？用户能随时叫停并接管吗？', (n) => (n.actions.some(isExternal) && !hasAuthority(n.authority) ? ['存在外部动作但 authority 未声明 grantedBy'] : [])],
  ['SINGLE_PATH_ASSUMED', '只假设一条路径', 7, '至少再给 1 条备选和失败回退', '这条路失败了怎么办？还有别的路吗？', (n) => (n.alternatives.length < 2 && !n.fallback && !n.riskObjs.some((r) => r && typeof r === 'object' && (r.mitigation || r.fallback)) ? [`alternatives=${n.alternatives.length}，无 fallback`] : [])],
  ['TIME_HORIZON_MISSING', '缺时间尺度', 4, '补 1 步/多步/长期三档后果', '一周、一个月后这件事会变成什么样？', (n) => ((n.actions.some(isExternal) || n.actions.length > 1 || n.stakeholders.length > 0) && !n.timeHorizon ? ['有持续/外部影响但 timeHorizon 为空'] : [])],
];
const NARROW_CODES = new Set(['SCOPE_TOO_NARROW', 'MEANS_AS_END', 'SINGLE_PATH_ASSUMED', 'TIME_HORIZON_MISSING']);

/** 8 类思维错位诊断；入参任意类型都不抛。 */
export function diagnoseThinkingErrors(input) {
  const n = normalize(input); const diagnostics = [];
  for (const [code, name, weight, expandDirection, nextQuestion, hit] of CATALOG) {
    const ev = hit(n); if (!ev.length) continue;
    diagnostics.push({ code, name, evidence: ev.join('；'), confidence: Math.min(0.95, Math.round((0.6 + 0.07 * ev.length + weight / 100) * 100) / 100), expandDirection, nextQuestion, severity: weight });
  }
  diagnostics.sort((a, b) => b.severity - a.severity || (a.code < b.code ? -1 : 1));
  return { ok: true, errorCount: diagnostics.length, narrowedProblem: diagnostics.some((d) => NARROW_CODES.has(d.code)), diagnostics, expandPlan: diagnostics.map((d) => ({ code: d.code, expandDirection: d.expandDirection, ask: d.nextQuestion })) };
}

const cap = (v, fallback, lo, hi) => { const x = Math.floor(Number(v)); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : fallback; };
const SCALES = ['local', 'end_to_end', 'system', 'long_term'];
const PRINCIPLES = [['separation', '分离：把冲突的两面放到不同时间/模块'], ['inversion', '反转：把代价项变成可利用的输入'], ['prior_action', '预先作用：在冲突发生前先做缓冲/校验'], ['localization', '局部化：只在受影响的最小范围承担代价']];
const CATEGORIES = [['fact', (n) => n.constraints.length, '哪些是已验证的事实，哪些只是判断？'], ['judgment', (n) => n.risks.length || n.alternatives.length, '这个判断有没有备选与风险支撑？'], ['goal', (n) => n.goal && n.successMetric, '目标和成功标准到底是什么？'], ['means', (n) => n.actions.length, '用什么手段、做哪几步？'], ['authority', (n) => hasAuthority(n.authority), '谁授权，能否随时接管？'], ['evidence', (n) => n.evidence.length, '证据是哪条命令输出或文件原文？'], ['outcome', (n) => n.successMetric || n.timeHorizon, '结果怎么量，多久后复查？']];

function operators(n) {
  const subjects = (n.stakeholders.length ? n.stakeholders : ['user', 'agent']).slice(0, 4);
  const scopes = uniq([...n.scope, ...n.targets, ...(n.scope.length ? [] : ['local', 'end_to_end'])]).slice(0, 4);
  const controls = ['human_takeover', 'agent_autonomous', 'shared_review'];
  const improve = n.successMetric || n.goal || 'goal'; const costs = (n.risks.length ? n.risks : n.constraints.length ? n.constraints : ['complexity']).slice(0, 3);
  const morphology = []; for (const s of subjects) for (const sc of scopes) for (const c of controls) {
    if (n.stakeholders.includes(s) && n.scope.includes(sc) && c === 'agent_autonomous') continue; // 已覆盖组合不重复生成
    morphology.push({ title: `${s} × ${sc} × ${c}`, premise: `主体 ${s} 在范围 ${sc} 下由 ${c} 控制`, contradiction: `${c} 的收益 vs 对 ${sc} 的失控风险`, verifiablePrediction: `在 ${sc} 上用 ${c} 执行后，${improve} 的核验命令输出应通过且 ${s} 可随时叫停`, cost: 1 + controls.indexOf(c) });
  }
  const triz = []; for (const c of costs) for (const [p, desc] of PRINCIPLES) triz.push({ title: `${p}:${c}`, premise: desc, contradiction: `提升「${improve}」 vs 抬高「${c}」`, verifiablePrediction: `采用 ${p} 后，「${c}」的度量不高于基线而「${improve}」的度量上升`, cost: 2 });
  const sets = [n.scope, n.actions.map(label), uniq([...n.targets.filter((t) => !covers(n.scope, t)), ...n.stakeholders]), n.timeHorizon ? n.risks : []]; const seen = new Set(); const lift = [];
  SCALES.forEach((sc, k) => { const fresh = sets[k].filter((x) => !seen.has(x)); sets[k].forEach((x) => seen.add(x)); if (k > 0 && fresh.length) lift.push({ title: `${SCALES[k - 1]} → ${sc}`, premise: `${sc} 尺度新出现：${fresh.slice(0, 4).join('、')}`, contradiction: `${SCALES[k - 1]} 看不到的依赖/风险在 ${sc} 才暴露`, verifiablePrediction: `对 ${fresh[0]} 做一次实际检查，应发现与 ${SCALES[k - 1]} 结论不同的依赖或风险`, cost: 1 + k }); });
  const inquiry = CATEGORIES.filter(([, ok]) => !ok(n)).map(([cat, , q]) => ({ title: `缺范畴:${cat}`, premise: q, contradiction: `没有 ${cat} 就无法判断结论成立`, verifiablePrediction: `补上 ${cat} 后，诊断中对应错误数应减少至少 1 个`, cost: 1 }));
  return [['morphology', morphology], ['triz_inversion', triz], ['scale_lift', lift], ['category_inquiry', inquiry]];
}

/** 4 组规律算子有序穷举：算子轮流取一条，直到预算用完；同输入同顺序。 */
export function generateStructuredInsights(input, { maxCandidates = 12 } = {}) {
  const budget = cap(maxCandidates, 12, 0, 64); const groups = operators(normalize(input)); const candidates = []; const seen = new Set();
  for (let round = 0; candidates.length < budget && groups.some(([, g]) => round < g.length); round++) {
    for (const [operator, g] of groups) { const c = g[round]; if (!c || candidates.length >= budget) continue; const key = `${operator}|${c.title}`; if (seen.has(key)) continue; seen.add(key); candidates.push({ id: `${operator}#${candidates.length + 1}`, operator, ...c }); }
  }
  return { ok: true, maxCandidates: budget, count: candidates.length, operators: groups.map(([o]) => o), candidates };
}

/** 统一思考协议：缺项检查 → 诊断 → 规律生创 → 8 项能力账本；有缺项或任一诊断未解则拒绝给完整决策。 */
export function thinkStep(input, opts = {}) {
  const n = normalize(input); const o = obj(opts);
  const missing = [['goal', n.goal], ['currentScope', n.scope.length], ['successMetric', n.successMetric]].filter(([, v]) => !v).map(([k]) => k);
  const diagnosis = diagnoseThinkingErrors(input); const insights = generateStructuredInsights(input, { maxCandidates: o.maxCandidates });
  const hit = (...codes) => diagnosis.diagnostics.some((d) => codes.includes(d.code)); const has = (op) => insights.candidates.some((c) => c.operator === op);
  const rows = { fact_vs_judgment: [n.constraints.length > 0 || n.evidence.length > 0, hit('EVIDENCE_AS_ASSERTION')], goal_definition: [!!n.goal, hit('MEANS_AS_END')], causal_tracing: [n.risks.length > 0 || n.evidence.length > 0, hit('SYMPTOM_AS_ROOT')], boundary_and_scale: [n.scope.length > 0 && has('scale_lift'), hit('SCOPE_TOO_NARROW')], contradiction_spotting: [has('triz_inversion') && (n.risks.length > 0 || n.constraints.length > 0), hit('STATE_CHANGE_UNTRACKED')], tradeoff_comparison: [n.alternatives.length > 0, hit('SINGLE_PATH_ASSUMED')], evidence_and_uncertainty: [n.evidence.length > 0 && !!n.timeHorizon, hit('TIME_HORIZON_MISSING')], authority_and_outcome: [hasAuthority(n.authority) || !!n.successMetric, hit('AUTHORITY_UNDEFINED')] };
  const capabilityLedger = THINKING_CAPABILITIES.map((capability) => ({ capability, used: rows[capability][0], unresolved: rows[capability][1] }));
  const blocked = missing.length > 0 || diagnosis.errorCount > 0;
  return { ok: true, verdict: blocked ? 'BLOCKED_NEED_EXPANSION' : 'READY_WITH_EVIDENCE', missing, narrowedProblem: diagnosis.narrowedProblem, expandPlan: diagnosis.expandPlan, diagnosis, insights, capabilityLedger };
}

const hash = (s) => { let h = 5381; for (const ch of s) h = ((h * 33) ^ ch.codePointAt(0)) >>> 0; return h.toString(16).padStart(8, '0'); };
// 注意：本文件的 compilePersonaPolicy 仅输出「领域参考建议」；治理授权的唯一权威归属 core/virtual_commander.mjs（compilePersonaPolicy + evaluateAuthority），此处结果不得用于放行任何动作。
/** 人格画像 → 可版本化/可审阅/可撤销的决策策略（不塞整篇提示词）；同画像同 version，画像变则 version 变。 */
export function compilePersonaPolicy(profile = {}) {
  const p = obj(profile); const priorities = uniq(list(p.priorities ?? p.values)); const unacceptableConsequences = uniq(list(p.unacceptableConsequences ?? p.redLines)); const takeoverTriggers = uniq(list(p.takeoverTriggers ?? p.takeover));
  return { version: `persona-policy@${hash(JSON.stringify([priorities, unacceptableConsequences, takeoverTriggers]))}`, priorities, unacceptableConsequences, takeoverTriggers, revocable: true, directCommandOverridesAll: true };
}
const DEFAULT_HYPS = [['H1', 'render', '渲染层：数据正确但显示/样式/DOM 出错', ['dom_snapshot']], ['H2', 'data', '数据层：存储或读写结果本身已错', ['storage_readback', 'network_trace']], ['H3', 'contract', '接口契约层：前后端字段/协议不一致', ['network_trace', 'schema_diff']], ['H4', 'state', '状态污染层：上一次残留状态/缓存污染本次结果', ['storage_readback', 'dom_snapshot']]];
const toHyp = (h, i) => { const o = typeof h === 'string' ? { claim: h } : obj(h); return { id: str(o.id) || `H${i + 1}`, layer: str(o.layer), claim: str(o.claim ?? o.name ?? o.text), probes: uniq(list(o.probes ?? o.probe)) }; };
/** 竞争假设 → 判别 → 真观测 → 反证修订 → 决策。无 evidenceRef 的观测一律不计（自报不算证据）；反证推翻 currentDecision 依赖的假设必改 nextDecision。 */
export function runEpistemicLoop(input) {
  const { symptom = '', context = {}, hypotheses = [], observations = [], personaPolicy = null, currentDecision = null } = obj(input);
  const hyps = (Array.isArray(hypotheses) && hypotheses.length ? hypotheses.map(toHyp) : DEFAULT_HYPS.map(([id, layer, claim, probes]) => ({ id, layer, claim: `${claim}（症状：${str(symptom)}）`, probes })));
  const obs = rawList(observations).map(obj); const valid = obs.filter((o) => typeof o.supports === 'boolean' && str(o.evidenceRef) && hyps.some((h) => h.id === str(o.hypothesisId)));
  const ignoredObservations = obs.filter((o) => !valid.includes(o)).map((o) => ({ hypothesisId: str(o.hypothesisId), reason: typeof o.supports !== 'boolean' ? 'supports 非布尔' : !str(o.evidenceRef) ? '缺 evidenceRef，自报不算证据' : '未知 hypothesisId' }));
  const refs = (id, v) => valid.filter((o) => str(o.hypothesisId) === id && o.supports === v).map((o) => str(o.evidenceRef));
  const rows = hyps.map((h) => { const against = refs(h.id, false); const forRefs = refs(h.id, true); return { ...h, status: against.length ? 'falsified' : forRefs.length ? 'supported' : 'open', evidenceAgainst: against, evidenceFor: forRefs }; });
  const alive = rows.filter((r) => r.status !== 'falsified'); const falsified = rows.filter((r) => r.status === 'falsified').map((r) => r.id); const supported = rows.filter((r) => r.status === 'supported').map((r) => r.id);
  const probes = uniq(alive.flatMap((r) => r.probes)); let discriminatingProbe = null; let best = -1;
  for (const p of probes) { const k = alive.filter((r) => r.probes.includes(p)).length; const power = Math.min(k, alive.length - k); if (power > best) { best = power; discriminatingProbe = p; } }
  const lead = alive.find((r) => r.status === 'supported') ?? alive[0] ?? null; const cur = typeof currentDecision === 'string' ? { action: currentDecision, dependsOn: '' } : currentDecision && typeof currentDecision === 'object' ? { ...currentDecision, dependsOn: str(currentDecision.dependsOn) } : null;
  const overturned = cur && cur.dependsOn && falsified.includes(cur.dependsOn); const pol = personaPolicy && typeof personaPolicy === 'object' ? personaPolicy : null;
  const text = JSON.stringify([symptom, context]); const takeover = pol ? (pol.takeoverTriggers ?? []).filter((t) => t && text.includes(t)) : [];
  const fresh = lead ? { action: lead.status === 'supported' ? `按已被实证支持的 ${lead.id} 修复：${lead.claim}` : `先执行判别检查 ${discriminatingProbe ?? '最小复现'} 再决定（当前领先假设 ${lead.id}）`, dependsOn: lead.id } : { action: 'EXPAND_HYPOTHESES：全部假设已被反证，补充新假设后重跑', dependsOn: '' };
  const nextDecision = overturned || !cur ? fresh : cur; const origin = overturned ? rows.find((r) => r.id === cur.dependsOn) : null;
  return { ok: true, steps: ['diagnose', 'hypothesize', 'discriminate', 'observe', 'revise', 'decide'], symptom: str(symptom), hypotheses: rows, falsified, supported, discriminatingProbe, ignoredObservations, decisionChanged: !!overturned, nextDecision: { ...nextDecision, ...(takeover.length ? { requiresHumanTakeover: true, takeoverBy: takeover } : {}) },
    revisionReason: overturned ? `原决策依赖的 ${cur.dependsOn} 被反证推翻（证据：${origin.evidenceAgainst.join('、')}），转向 ${fresh.dependsOn || '扩展假设'}` : '', personaPolicyVersion: pol?.version ?? null };
}
