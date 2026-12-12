// core/virtual_commander.mjs — 用户侧「使用人格 × 虚拟掌控官」纯核：无状态、确定性、零依赖、零相对 import。
// 公式：最终可执行动作 = 人格策略建议 ∩ 当前有效授权 ∩ 系统硬约束。任何成熟度（G0~G3）都不得自行扩权。
const MATURITY = Object.freeze(['G0', 'G1', 'G2', 'G3']);
const MODELS = Object.freeze(['attention', 'scale', 'veto', 'dispatch', 'cadence', 'sovereignty']);
const LEVELS = Object.freeze(['L0_SINGLE_POINT', 'L1_CROSS_MODULE_CONTRACT', 'L2_END_TO_END_CHAIN', 'L3_SYSTEMIC_SAME_CLASS']);
const HARD_DENY = Object.freeze(['expand_authority', 'modify_world_facade', 'delete_data', 'force_push', 'disable_gate', 'self_grant']);
const MAX_ITEMS = 5000;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const obj = (v) => (isObj(v) ? v : {});
const arr = (v) => (Array.isArray(v) ? v.slice(0, MAX_ITEMS) : []);
const str = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, 200) : '');
const uniq = (l) => [...new Set(l.filter(Boolean))];
const hash = (s) => { let h = 5381; for (const ch of s) h = ((h * 33) ^ ch.codePointAt(0)) >>> 0; return h.toString(16).padStart(8, '0'); };
const count = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);
const ranked = (m) => [...m.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k]) => k);

/** 来源强校验：只有 actor=human + sourceEventId/evidenceRef 非空 + 收集器验签（或 token 匹配）才算人类证据。 */
function verdictOf(evt, token) {
  const p = obj(evt.provenance); const actor = str(p.actor).toLowerCase();
  if (actor !== 'human') return actor ? 'ai' : 'forged';
  if (!str(p.sourceEventId) || !str(p.evidenceRef)) return 'forged';
  const signed = p.verifiedByCollector === true || (!!token && str(p.collectorToken) === token && token.length >= 8);
  return signed ? 'human' : 'forged';
}
const levelOf = (v) => { const m = /(\d)/.exec(str(v)); return m ? Math.min(3, Number(m[1])) : -1; };

/** 6 类用户侧治理模型。AI/代理事件只计 aiObservations；伪造 human 计 rejectedForgeries；同 sourceEventId 只算一次。 */
export function deriveGovernanceModels(events = [], { trustedCollectorToken = '' } = {}) {
  const token = str(trustedCollectorToken); const seen = new Set(); const by = Object.fromEntries(MODELS.map((k) => [k, new Map()]));
  let humanEvidenceCount = 0; let aiObservations = 0; let rejectedForgeries = 0; let scaleMax = -1; let cadence = ''; const sources = [];
  for (const raw of arr(events)) {
    const evt = obj(raw); const v = verdictOf(evt, token);
    if (v === 'ai') { aiObservations += 1; continue; }
    if (v === 'forged') { rejectedForgeries += 1; continue; }
    const sid = str(obj(evt.provenance).sourceEventId); if (seen.has(sid)) continue; seen.add(sid);
    const kind = str(evt.kind); const val = str(evt.value ?? evt.target ?? evt.rule); if (!MODELS.includes(kind) || !val) continue;
    humanEvidenceCount += 1; sources.push(sid); count(by[kind], val);
    if (kind === 'scale') scaleMax = Math.max(scaleMax, levelOf(val)); if (kind === 'cadence') cadence = val;
  }
  const models = {
    attention: { top: ranked(by.attention).slice(0, 5) }, scale: { level: scaleMax }, veto: { vetoes: ranked(by.veto) },
    dispatch: { preferred: ranked(by.dispatch)[0] ?? '' }, cadence: { value: cadence }, sovereignty: { triggers: ranked(by.sovereignty) },
  };
  return { ...models, maturity: humanEvidenceCount > 0 ? 'G1' : 'G0', humanEvidenceCount, aiObservations, rejectedForgeries, sources };
}
const candidatesOf = (m) => uniq([...m.attention.top.map((x) => `attention:${x}`), m.scale.level >= 0 ? `scale:L${m.scale.level}` : '', ...m.veto.vetoes.map((x) => `veto:${x}`),
  m.dispatch.preferred ? `dispatch:${m.dispatch.preferred}` : '', m.cadence.value ? `cadence:${m.cadence.value}` : '', ...m.sovereignty.triggers.map((x) => `sovereignty:${x}`)]);
const humanSigned = (c) => str(obj(c.provenance).actor).toLowerCase() === 'human' && obj(c.provenance).verifiedByCollector === true && !!str(obj(c.provenance).evidenceRef);

/** 6 模型 + 用户明确确认 → 可执行策略对象（不是提示词）。只有对「已存在候选」的、收集器验签的人类确认才生效。 */
export function compilePersonaPolicy(models, confirmations = []) {
  const m = obj(models); const norm = {
    attention: { top: arr(obj(m.attention).top).map(str).filter(Boolean) }, scale: { level: Number.isFinite(obj(m.scale).level) ? obj(m.scale).level : -1 },
    veto: { vetoes: arr(obj(m.veto).vetoes).map(str).filter(Boolean) }, dispatch: { preferred: str(obj(m.dispatch).preferred) },
    cadence: { value: str(obj(m.cadence).value) }, sovereignty: { triggers: arr(obj(m.sovereignty).triggers).map(str).filter(Boolean) },
  };
  const all = candidatesOf(norm); const cs = arr(confirmations).map(obj).filter(humanSigned);
  const rejected = new Set(cs.filter((c) => c.reject === true).map((c) => str(c.ruleId)));
  const confirmedRules = uniq(cs.filter((c) => c.confirm === true && !rejected.has(str(c.ruleId))).map((c) => str(c.ruleId)).filter((r) => all.includes(r)));
  const candidateRules = all.filter((r) => !confirmedRules.includes(r) && !rejected.has(r)); const has = (p) => confirmedRules.some((r) => r.startsWith(p));
  const evidence = Number.isFinite(m.humanEvidenceCount) ? m.humanEvidenceCount : 0;
  const realVerifiedRuns = Number.isFinite(m.realVerifiedRuns) ? m.realVerifiedRuns : 0; const humanCorrectionRate = Number.isFinite(m.humanCorrectionRate) ? m.humanCorrectionRate : 1; // 未知纠偏率按最差 1 处理
  const g3 = confirmedRules.length >= 3 && evidence >= 10 && realVerifiedRuns >= 3 && humanCorrectionRate <= 0.2; // 刷事件/刷规则数量不能晋升，必须有真实验证过的历史任务且低纠偏
  const maturity = g3 ? 'G3' : confirmedRules.length >= 1 ? 'G2' : evidence > 0 ? 'G1' : 'G0';
  const strictVetoEnabled = has('veto:'); const body = { maturity, confirmedRules, candidateRules };
  return { version: `persona-policy@${hash(JSON.stringify(body))}`, ...body, realVerifiedRuns, humanCorrectionRate, strictVetoEnabled, redispatchEnabled: strictVetoEnabled || confirmedRules.includes('dispatch:redispatch'),
    autoLiftOnMicroAnomaly: has('scale:'), canSelfExpandAuthority: false, roleDivision: { human: ['goal', 'veto', 'takeover'], commander: ['audit', 'redispatch', 'lift_scope'], builder: ['implement', 'report'] },
    humanHandoverTriggers: uniq(['takeover', ...confirmedRules.filter((r) => r.startsWith('sovereignty:')).map((r) => r.slice(12))]),
    honestStatusText: maturity === 'G0' ? '尚未形成经用户确认的个性化治理策略（G0）：只做基础治理规则、观察与记录。' : maturity === 'G1' ? `已有 ${evidence} 条可验证人类事件（G1）：只归纳候选偏好并提建议，未经你确认不代行。` : `${maturity}：仅在你确认的 ${confirmedRules.length} 条规则与有效授权内代行，不会自行扩权。` };
}
const TASKS = {
  undefined: ['复现并定位产生 undefined 的那一个变量/返回值', '核对该值的调用方与被调用方的字段契约是否一致', '沿调用链端到端追踪该字段从产生到消费的每一跳', '全仓搜索同类未判空读取并逐个标注风险'],
  404: ['核对出错 URL 与路由表是否存在该路径与方法', '核对前端调用路径、后端挂载与打包白名单三者是否一致', '真实发起 HTTP 请求走通整条入口到处理器链路', '全仓列出所有已声明但未挂载/未打包的路由'],
  local_pass_e2e_fail: ['确认局部单测断言的是真实行为而非桩', '核对单测假设的输入输出与上下游真实契约', '真实跑端到端流程并保存失败现场证据', '排查其他「单测绿、集成红」的同类模块'],
  report_mismatch: ['逐条比对施工报告声明与磁盘文件原文', '核对报告引用的命令是否真实执行且 exit 码一致', '重跑报告所述的端到端验收并留存输出', '抽查其他报告是否存在同类声明与实证不符'],
  generic: ['定位异常的最小复现点', '核对相邻模块契约', '端到端复跑并留证', '检查同类问题是否系统性存在'],
};
const startOf = { local_pass_e2e_fail: 1, report_mismatch: 1 };
/** 尺度提升器：由「已被证据排除的层级」逐级抬升，真实产出对应层级的调查任务；预算耗尽仍未排除 = unresolved，绝不宣布通过。 */
export function liftInvestigationScope(anomaly = {}, evidence = {}, { budget = 4 } = {}) {
  const a = typeof anomaly === 'string' || typeof anomaly === 'number' ? { type: anomaly } : obj(anomaly); const type = Object.hasOwn(TASKS, str(a.type ?? a.kind)) ? str(a.type ?? a.kind) : 'generic';
  const ev = obj(evidence); const cleared = new Set(arr(ev.clearedLevels).map(levelOf).filter((n) => n >= 0)); const attempts = Number.isFinite(ev.attempts) ? ev.attempts : 0;
  const cap = Number.isFinite(budget) ? Math.max(0, Math.floor(budget)) : 4; let level = startOf[type] ?? 0; while (level < 3 && cleared.has(level)) level += 1;
  const converged = [0, 1, 2, 3].every((n) => cleared.has(n) || n < (startOf[type] ?? 0)); const unresolved = !converged && attempts >= cap;
  return { anomalyType: type, scopeLevel: LEVELS[level], scopeIndex: level, converged, unresolved, budgetLeft: Math.max(0, cap - attempts), expandedModifyAuthority: false,
    investigationTasks: converged ? [] : [{ level: LEVELS[level], task: TASKS[type][level] }], lowerLevelsPending: LEVELS.slice(0, level).filter((_, i) => !cleared.has(i) && i >= (startOf[type] ?? 0)) };
}
const under = (scope, allowed) => allowed.some((s) => s && s !== '*' && (scope === s || scope.startsWith(s.endsWith('/') ? s : `${s}/`)));
/** 授权强校验。缺失/过期/撤销/动作或范围越界/触碰系统硬约束 → 一律拒绝。 */
export function evaluateAuthority(action, authority, nowMs, { expectedPolicyVersion } = {}) {
  const act = typeof action === 'string' ? { type: action } : obj(action); const type = str(act.type); const scope = str(act.scope); const au = obj(authority);
  const no = (reason) => ({ allowed: false, reason, formula: '人格策略建议 ∩ 当前有效授权 ∩ 系统硬约束' });
  if (!type) return no('ACTION_MISSING'); if (HARD_DENY.includes(type)) return no('HARD_CONSTRAINT');
  if (!str(au.grantId)) return no('AUTHORITY_MISSING'); const want = str(expectedPolicyVersion); if (want && str(au.policyVersion) !== want) return no('POLICY_VERSION_MISMATCH'); // 绝不补齐缺失版本
  if (!str(au.policyVersion)) return no('AUTHORITY_MISSING'); if (au.revoked === true) return no('AUTHORITY_REVOKED');
  if (!Number.isFinite(nowMs) || !Number.isFinite(au.expiresAt)) return no('AUTHORITY_TIME_INVALID'); if (nowMs >= au.expiresAt) return no('AUTHORITY_EXPIRED');
  if (!arr(au.allowedActions).includes(type)) return no('ACTION_NOT_ALLOWED'); if (!scope || !under(scope, arr(au.allowedScope).map(str))) return no('SCOPE_NOT_ALLOWED');
  return { allowed: true, reason: 'OK', grantId: str(au.grantId) };
}
const real = (v) => (typeof v === 'string' ? v.trim() !== '' : Array.isArray(v) ? v.length > 0 : isObj(v) ? Object.values(v).some((x) => x !== true && real(x)) : typeof v === 'number' ? Number.isFinite(v) : false); // 纯 true 不算证据
const gapsOf = (ev) => { const e = obj(ev); const noCmd = !Array.isArray(e.ranCommands) || e.ranCommands.length === 0; const cmds = arr(e.ranCommands).map(obj);
  return uniq([real(e.integrationEvidence) ? '' : 'INTEGRATION_EVIDENCE_MISSING', e.runResult === 'pass' ? '' : 'RUN_RESULT_NOT_PASS', noCmd ? 'missing_ran_commands' : '', cmds.some((c) => c.exitCode !== 0) ? 'COMMAND_EXIT_NONZERO' : '']); };
/** 掌控官裁决：施工方报完成但实证缺失 → 真实打回并产出新的派工队列；授权无效/触碰接管条件 → 交还人类；未确认策略(<G2)只观察。 */
export function decideGovernanceAction(state, policy, evidence, authority, nowMs, opts = {}) {
  const st = obj(state); const pol = obj(policy); const queue = arr(st.dispatchQueue); const ev = obj(evidence);
  if (obj(st.liftedScope).unresolved === true) return { decision: 'HALT_UNRESOLVED_NEED_HUMAN', reason: '上游已判定 unresolved，强制停止', evidenceGaps: [], liftedScope: obj(st.liftedScope), nextDispatchQueue: queue };
  const hit = arr(pol.humanHandoverTriggers).map(str).filter((t) => t && JSON.stringify([st.goal, st.instruction, st.report]).includes(t));
  if (hit.length) return { decision: 'BLOCKED_NEED_HUMAN', reason: `HANDOVER_TRIGGER:${hit.join(',')}`, nextDispatchQueue: queue };
  const gaps = st.claimedDone === true ? gapsOf(ev) : [];
  if (!(MATURITY.indexOf(pol.maturity) >= 2) || !pol.redispatchEnabled) return { decision: 'OBSERVE_AND_RECORD', reason: pol.honestStatusText || '尚无经确认的策略，只观察记录', evidenceGaps: gaps, nextDispatchQueue: queue };
  const auth = evaluateAuthority({ type: 'dispatch', scope: str(st.scope) }, authority, nowMs, { expectedPolicyVersion: obj(opts).expectedPolicyVersion });
  if (!auth.allowed) return { decision: 'BLOCKED_NEED_HUMAN', reason: auth.reason, nextDispatchQueue: queue };
  if (st.claimedDone !== true) return { decision: 'CONTINUE', reason: '施工方尚未声明完成', evidenceGaps: [], nextDispatchQueue: queue };
  if (!gaps.length) return { decision: 'ACCEPT_COMPLETION', reason: '集成证据齐全且运行通过', evidenceGaps: [], nextDispatchQueue: queue };
  const lifted = liftInvestigationScope({ type: st.anomalyType || (ev.unitTestPassed === true ? 'local_pass_e2e_fail' : 'report_mismatch') }, ev, { budget: 4 });
  if (lifted.unresolved === true) return { decision: 'HALT_UNRESOLVED_NEED_HUMAN', reason: `预算耗尽仍未排除异常（${lifted.scopeLevel}），停止派工交还人类`, evidenceGaps: gaps, liftedScope: lifted, nextDispatchQueue: queue };
  const n = queue.length + 1; const acceptanceContract = { mustProve: gaps, requiredEvidence: ['integrationEvidence', 'runResult=pass', 'ranCommands(non-empty).exitCode=0'], modifyScope: [str(st.scope)], scopeLevel: lifted.scopeLevel, expandedModifyAuthority: false };
  const revisedTask = { taskId: `${str(st.taskId) || 'task'}#redo${n}`, goal: str(st.goal), mustProve: gaps, investigationTasks: lifted.investigationTasks, scopeLevel: lifted.scopeLevel, modifyScope: [str(st.scope)], acceptanceContract };
  return { decision: 'REJECT_AND_REDISPATCH', reason: `声明完成但实证缺失：${gaps.join('、')}`, evidenceGaps: gaps, liftedScope: lifted, revisedTask, nextDispatchQueue: [...queue, revisedTask] };
}
export { MATURITY, MODELS, LEVELS };
