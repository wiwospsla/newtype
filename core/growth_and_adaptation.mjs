// core/growth_and_adaptation.mjs — 渐进自主授权 + 自成长/自适应双 Mode 严格分离 + 最小事件信封与动态主导（纯核，零依赖零相对 import）
// 4-1：5–6 次人工培养 → 范围内自主 → 受监督自动；失败/接管立刻降回人工，停得住。
// 4-3：self_growth（自身→外界，必须带实证）与 self_adaptation（外界→自身，候选→审核→版本→可回滚）数据完全独立。
// 4-2：只约束协作信封，不干涉领域私有 payload；首选主导器官被拔掉自动降级，不瘫痪。

export const STAGES = Object.freeze(['HUMAN_GUIDED', 'SCOPED_AUTONOMY', 'SUPERVISED_AUTO']);
export const EVOLUTION_MODES = Object.freeze({ SELF_GROWTH: 'self_growth', SELF_ADAPTATION: 'self_adaptation' });
const short = (s, n = 300) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const clamp01 = (x) => { const n = Number(x); return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.5; };
const RECENT = 6; const MAX_ITEMS = 500;
const cap = (arr) => { while (arr.length > MAX_ITEMS) arr.shift(); return arr; };
const rate = (recent) => (recent.length ? recent.filter(Boolean).length / recent.length : 0);

export function createAutonomyState(domain = 'default', { requiredCultivations = 5, maxAutoBudget = 20, scopes = [] } = {}) {
  const req = Math.min(6, Math.max(1, Math.floor(Number(requiredCultivations)) || 5));
  const bud = Math.max(1, Math.floor(Number(maxAutoBudget)) || 20);
  return { domain: short(domain, 80) || 'default', stage: 'HUMAN_GUIDED', requiredCultivations: req, maxAutoBudget: bud, cultivations: 0, autoUsed: 0, recent: [], lessons: [], committed: [], scopes: (Array.isArray(scopes) ? scopes : []).map((x) => short(x, 120)).filter(Boolean) };
}

/** 兼容入口（纯函数，不改入参）：ok 必须显式 true/false；未报告(undefined)不计入成功率；被 PAUSE_HIGH_RISK 拦住未执行的动作绝不进 recent。新代码请用 decideActionProposal + commitVerifiedOutcome。 */
export function recordCultivationStep(state, { action = '', approvedByHuman = false, ok, highRisk = false, humanTakeover = false, lesson = '' } = {}) {
  const s = { ...state, recent: [...(state?.recent ?? [])], lessons: [...(state?.lessons ?? [])] };
  const from = s.stage; const done = (autonomyDecision, reason) => ({ state: s, stageChanged: s.stage !== from, from, to: s.stage, autonomyDecision, reason });
  if (lesson) { s.lessons.push(short(lesson)); cap(s.lessons); }
  if (humanTakeover === true || (ok === false && highRisk === true)) {
    s.stage = 'HUMAN_GUIDED'; s.cultivations = 0; s.autoUsed = 0; s.recent = [];
    return done('HALT_AND_HANDOVER', humanTakeover === true ? '人工接管：立即降回人工培养' : `高风险动作失败（${short(action, 60)}）：立即降回人工培养`);
  }
  if (s.stage !== 'HUMAN_GUIDED' && highRisk === true) return done('PAUSE_HIGH_RISK', '高风险覆盖动作：自主阶段也必须暂停等人确认（未执行，不计入成功率）');
  if (typeof ok === 'boolean') { s.recent.push(ok); while (s.recent.length > RECENT) s.recent.shift(); }
  if (s.stage === 'HUMAN_GUIDED') {
    if (approvedByHuman === true && ok === true) s.cultivations += 1;
    if (s.cultivations >= s.requiredCultivations && rate(s.recent) >= 0.8) { s.stage = 'SCOPED_AUTONOMY'; return done('AUTO_EXECUTE_IN_SCOPE', `${s.cultivations} 次有效人工培养且近期成功率 ${rate(s.recent).toFixed(2)}：晋升范围内自主`); }
    return done('REQUIRE_HUMAN_CONFIRM', `人工培养 ${s.cultivations}/${s.requiredCultivations}`);
  }
  if (approvedByHuman !== true) s.autoUsed += 1;
  if (s.recent.filter((x) => !x).length >= 2) { s.stage = 'HUMAN_GUIDED'; s.cultivations = 0; s.autoUsed = 0; s.recent = []; return done('HALT_AND_HANDOVER', '近期失败 >= 2 次：撤回自主，回到人工培养'); }
  if (s.stage === 'SCOPED_AUTONOMY' && s.autoUsed >= 5 && rate(s.recent) >= 0.8) { s.stage = 'SUPERVISED_AUTO'; return done('AUTO_EXECUTE_IN_SCOPE', '范围内自主稳定：晋升受监督自动（预算封顶，可随时接管）'); }
  if (s.stage === 'SUPERVISED_AUTO' && s.autoUsed >= s.maxAutoBudget) return done('REQUIRE_HUMAN_CONFIRM', `自动预算 ${s.maxAutoBudget} 用尽：转人工确认`);
  return done('AUTO_EXECUTE_IN_SCOPE', `${s.stage}：范围内自主执行`);
}

const WRITE_VERB = /^(write|edit|modify|update|delete|remove|deploy|send|post|push|publish|exec|execute|写|改|删|发|部署|执行)/i;
const covered = (scopes, sc) => scopes.some((x) => sc === x || sc.startsWith(x.endsWith('/') ? x : `${x}/`));
const idOf = (str) => { let h = 5381; for (const ch of str) h = ((h * 33) ^ ch.codePointAt(0)) >>> 0; return h.toString(36); };

/** 纯事前决策：只回答“该不该动手”，不记任何成功。缺快照的写/高风险 → 先快照；超范围 → 拦；自动预算归零 → 交还人。 */
export function decideActionProposal(state, { action = '', scope = '', highRisk = false, hasSnapshot = false } = {}) {
  const st = state && typeof state === 'object' ? state : createAutonomyState(); const act = short(action, 120); const sc = short(scope, 160); const scopes = Array.isArray(st.scopes) ? st.scopes : [];
  const proposalId = `p-${idOf(`${st.domain}|${act}|${sc}|${st.cultivations}|${st.autoUsed}|${(st.committed ?? []).length}`)}`; const out = (decision, reason) => ({ proposalId, action: act, scope: sc, decision, reason });
  if (st.stage === 'SUPERVISED_AUTO' && st.autoUsed >= st.maxAutoBudget) return out('HALT_AND_HANDOVER', `自动预算 ${st.maxAutoBudget} 已归零：交还人工`);
  if (scopes.length && !covered(scopes, sc)) return out('OUT_OF_SCOPE_BLOCKED', `范围 “${sc}” 不在授权范围 ${scopes.join('、')} 内`);
  if ((highRisk === true || WRITE_VERB.test(act)) && hasSnapshot !== true) return out('REQUIRE_SNAPSHOT_FIRST', '写/高风险动作必须先有快照才能动手');
  if (st.stage === 'HUMAN_GUIDED') return out('REQUIRE_HUMAN_CONFIRM', `人工培养 ${st.cultivations}/${st.requiredCultivations}`);
  return highRisk === true ? out('PAUSE_HIGH_RISK', '高风险覆盖动作：自主阶段也必须暂停等人确认') : out('AUTO_EXECUTE_IN_SCOPE', `${st.stage}：范围内自主执行`);
}

/** 纯事后记账：只有独立核验 + 证据哈希才计入培养/晋升；自报成功、重复回执、无人批准的高风险一律拒计（state 原样返回）。 */
export function commitVerifiedOutcome(state, { proposalId = '', approvedByHuman = false, independentVerified = false, evidenceHash = '', highRisk = false } = {}) {
  const id = short(proposalId, 80); const ev = short(evidenceHash, 128); const base = { ...state, committed: [...(state?.committed ?? [])] };
  const reject = (error) => ({ state: base, counted: false, autonomyDecision: 'REJECT_UNVERIFIED', error, proposalId: id });
  if (!id) return reject('PROPOSAL_ID_REQUIRED');
  if (independentVerified !== true || !ev) return reject('SELF_REPORT_NOT_COUNTED');
  if (base.committed.includes(id)) return reject('DUPLICATE_PROPOSAL');
  if (highRisk === true && approvedByHuman !== true) return reject('HIGH_RISK_NEEDS_HUMAN_APPROVAL');
  base.committed.push(id); cap(base.committed);
  return { ...recordCultivationStep(base, { action: id, approvedByHuman, ok: true }), counted: true, evidenceHash: ev, proposalId: id };
}

export function createEvolutionStore() { return { growth: [], candidates: [], activeAdaptations: [], rejected: [], version: 0, seq: 0 }; }

/** self_growth：必须有 verifiedBy 或 evidenceRef 实证，空话不入库。 */
export function recordSelfGrowth(store, { capability, strategy, verifiedBy, evidenceRef } = {}) {
  const cap_ = short(capability, 120); const strat = short(strategy, 400); const by = short(verifiedBy, 200); const ref = short(evidenceRef, 300);
  if (!cap_ || !strat) return { ok: false, error: 'CAPABILITY_AND_STRATEGY_REQUIRED', mode: EVOLUTION_MODES.SELF_GROWTH };
  if (!by && !ref) return { ok: false, error: 'EVIDENCE_REQUIRED', mode: EVOLUTION_MODES.SELF_GROWTH, hint: '自成长必须带 verifiedBy 或 evidenceRef，防空话假成长' };
  const entry = { id: `g${(store.seq += 1)}`, mode: EVOLUTION_MODES.SELF_GROWTH, capability: cap_, strategy: strat, verifiedBy: by, evidenceRef: ref, ts: new Date().toISOString() };
  store.growth.push(entry); cap(store.growth); return { ok: true, entry };
}

/** self_adaptation：先进候选队列，不直接生效。 */
export function recordAdaptationCandidate(store, { targetEnv, userPreference, observation, confidence = 0.5, scope = '' } = {}) {
  const env = short(targetEnv, 160); const pref = short(userPreference, 300);
  if (!env && !pref) return { ok: false, error: 'TARGET_ENV_OR_PREFERENCE_REQUIRED', mode: EVOLUTION_MODES.SELF_ADAPTATION };
  const c = { id: `a${(store.seq += 1)}`, mode: EVOLUTION_MODES.SELF_ADAPTATION, targetEnv: env, scope: short(scope, 80), userPreference: pref, observation: short(observation, 400), confidence: clamp01(confidence), status: 'CANDIDATE', ts: new Date().toISOString() };
  store.candidates.push(c); cap(store.candidates); return { ok: true, candidate: c };
}

/** 审核批准 → 带版本进 activeAdaptations；rollback 传候选/生效条目 id 或版本号（纯数字）一键撤销。 */
export function approveAdaptation(store, candidateId, { approve = true, rollback = false } = {}) {
  const key = String(candidateId ?? '');
  if (rollback === true) {
    const i = store.activeAdaptations.findIndex((a) => a.id === key || String(a.version) === key);
    if (i < 0) return { ok: false, error: 'ADAPTATION_NOT_ACTIVE', id: key };
    const [gone] = store.activeAdaptations.splice(i, 1); const entry = { ...gone, status: 'ROLLED_BACK', rolledBackAt: new Date().toISOString() };
    store.rejected.push(entry); cap(store.rejected); return { ok: true, rolledBack: true, entry };
  }
  const i = store.candidates.findIndex((c) => c.id === key);
  if (i < 0) return { ok: false, error: 'CANDIDATE_NOT_FOUND', id: key };
  const [c] = store.candidates.splice(i, 1);
  if (approve !== true) { const entry = { ...c, status: 'REJECTED' }; store.rejected.push(entry); cap(store.rejected); return { ok: true, approved: false, entry }; }
  const entry = { ...c, status: 'ACTIVE', version: (store.version += 1), approvedAt: new Date().toISOString() };
  store.activeAdaptations.push(entry); cap(store.activeAdaptations); return { ok: true, approved: true, entry };
}

/** 用户当场显式指令永远优先于已生效的自适应偏好。 */
export function effectivePreference(store, explicit = '', scope = '') {
  const e = short(explicit, 300); if (e) return { value: e, source: 'user_explicit' };
  const sc = short(scope, 80); const last = [...store.activeAdaptations].reverse().find((a) => !a.scope || a.scope === sc); // 绑了 scope 的偏好只在同 scope 生效，防跨软件污染
  return last ? { value: last.userPreference, source: 'self_adaptation', version: last.version, scope: last.scope ?? '' } : { value: '', source: 'none' };
}

/** 最小公共事件信封：只约束协作字段，payload 原样保留。 */
export function createEventEnvelope({ taskId, source, target, type = 'observation', schema = 'generic@1', payload = {}, evidenceRefs = [], authorizationRef = '' } = {}) {
  const missing = [['taskId', taskId], ['source', source], ['target', target]].filter(([, v]) => !short(v)).map(([k]) => k);
  return { v: 1, valid: missing.length === 0, missing, taskId: short(taskId, 120), source: short(source, 80), target: short(target, 80), type: short(type, 40) || 'observation', schema: short(schema, 80) || 'generic@1',
    payload, evidenceRefs: (Array.isArray(evidenceRefs) ? evidenceRefs : []).map((x) => short(x, 300)).filter(Boolean).slice(0, 50), authorizationRef: short(authorizationRef, 200), ts: new Date().toISOString() };
}

const LEADERS = [[/围棋|\bgo\b|棋/i, ['go_player', 'governor', 'exoskeleton']], [/桥|外部软件|bridge|blender|vroid/i, ['bridge', 'governor', 'exoskeleton']], [/代码|修复|bug|code|test/i, ['engineer', 'governor', 'exoskeleton']]];
/** 按领域动态选主导器官；首选被拔掉自动降级，全拔光才返回 null。 */
export function selectTaskLeader({ domain = '', availableOrgans = [] } = {}) {
  const ids = [...new Set((Array.isArray(availableOrgans) ? availableOrgans : []).map((o) => short(typeof o === 'string' ? o : o?.id, 80)).filter(Boolean))];
  const preferred = (LEADERS.find(([re]) => re.test(String(domain ?? '')))?.[1]) ?? ['governor', 'exoskeleton'];
  const ranked = [...preferred.filter((p) => ids.includes(p)), ...ids.filter((x) => !preferred.includes(x)).sort()];
  if (!ranked.length) return { leader: null, degraded: true, preferred, ranked, reason: 'NO_ORGAN_AVAILABLE' };
  const leader = ranked[0]; const degraded = leader !== preferred[0];
  return { leader, degraded, preferred, ranked, reason: degraded ? `首选 ${preferred[0]} 不可用，降级到 ${leader}` : '首选器官在线' };
}
