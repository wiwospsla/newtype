// cage-app/virtual_commander_engine.mjs — 虚拟掌控官有状态编排引擎（零外部依赖）。
// 复用 core/virtual_commander.mjs（裁决）· core/safe_io.mjs（原子落盘）· human_thinking_atlas.runEpistemicLoop · web_body_dispatch.dispatchFromAnyPoint，不另造执行引擎。
import fs from 'node:fs';
import path from 'node:path';
import { deriveGovernanceModels, compilePersonaPolicy, liftInvestigationScope, evaluateAuthority, decideGovernanceAction, MODELS } from '../core/virtual_commander.mjs';
import { writeJsonAtomic } from '../core/safe_io.mjs';
import { runEpistemicLoop } from '../core/human_thinking_atlas.mjs';
import { dispatchFromAnyPoint } from './web_body_dispatch.mjs';

const CORRUPT = { ok: false, error: 'CORRUPT_COMMANDER_STORE' };
const MAX_RUNS = 200; const MAX_EVENTS = 5000;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const obj = (v) => (isObj(v) ? v : {});
const str = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, 300) : '');
const clone = (v) => JSON.parse(JSON.stringify(v ?? null));
const fresh = () => ({ version: 1, seq: 0, events: [], confirmations: [], revokedGrants: [], takenOver: false, takeover: null, dispatchQueue: [], runs: [] });
const shapeOk = (s) => isObj(s) && ['events', 'confirmations', 'revokedGrants', 'dispatchQueue', 'runs'].every((k) => Array.isArray(s[k])) && Number.isFinite(s.seq);

export function createVirtualCommander({ rootDir, dataDir, collector = null, dispatcher = null, now = Date.now } = {}) {
  const file = path.join(path.resolve(dataDir ?? '.'), 'commander_state.json'); let corrupt = false; let state = fresh();
  if (fs.existsSync(file)) { try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); if (shapeOk(s)) state = s; else corrupt = true; } catch { corrupt = true; } }
  const save = () => writeJsonAtomic(file, state);
  const note = (name, out) => { try { collector?.record?.({ kind: 'commander', name, source: 'virtual_commander_engine', status: out?.ok === false ? 'bad' : 'ok', output: { decision: out?.decision ?? null } }); } catch { /* 记账失败不影响裁决 */ } };
  const dispatch = dispatcher ?? (async ({ task, goal }) => dispatchFromAnyPoint({ entryPoint: '/commander', instruction: `${str(goal)}\n【打回重做】${JSON.stringify(task.mustProve)}`, rootDir, dataDir, collector }));
  const view = () => { const models = deriveGovernanceModels(state.events); const policy = compilePersonaPolicy(models, state.confirmations); return { models, policy }; };
  const signed = (extra) => ({ actor: 'human', kind: 'user_utterance', verifiedByCollector: true, ...extra });

  /** 可信服务端入口：只有这里会给人类事件签 verifiedByCollector。调用方自带的 provenance 一律不信；声明 actor 为 ai/agent 的只记为 AI 观察。 */
  function recordHumanGovernanceEvent(evt) {
    if (corrupt) return CORRUPT; const e = obj(evt); const kind = str(e.kind); const value = str(e.value ?? e.target ?? e.rule); const ref = str(obj(e.provenance).evidenceRef ?? e.evidenceRef);
    if (!MODELS.includes(kind) || !value) return { ok: false, error: 'BAD_EVENT', models: MODELS };
    if (!ref) return { ok: false, error: 'EVIDENCE_REF_REQUIRED' };
    if (state.events.length >= MAX_EVENTS) return { ok: false, error: 'EVENT_STORE_FULL' };
    const claimedAi = /^(ai|agent|model|llm)/i.test(str(obj(e.provenance).actor ?? e.actor)); state.seq += 1;
    const provenance = claimedAi ? { actor: 'ai', kind: 'ai_inference', sourceEventId: `evt-${state.seq}`, evidenceRef: ref, derivedFrom: str(obj(e.provenance).derivedFrom) }
      : signed({ sourceEventId: `evt-${state.seq}`, evidenceRef: ref, derivedFrom: str(obj(e.provenance).derivedFrom) });
    state.events.push({ kind, value, provenance }); save(); note('record_event', { ok: true });
    return { ok: true, sourceEventId: provenance.sourceEventId, counted: !claimedAi };
  }
  const evidence = () => { if (corrupt) return CORRUPT; const { models, policy } = view(); return { ok: true, models, candidateRules: policy.candidateRules, confirmedRules: policy.confirmedRules, maturity: policy.maturity, humanEvidenceCount: models.humanEvidenceCount, aiObservations: models.aiObservations, rejectedForgeries: models.rejectedForgeries }; };
  const learnUsagePersona = () => { if (corrupt) return CORRUPT; const v = view(); return { ok: true, ...v, honestStatusText: v.policy.honestStatusText }; };
  /** 本人确认/驳回候选偏好。只接受已被人类证据归纳出的候选，防止凭空确认。 */
  function correctPreference(ruleId, { confirm = false, reject = false, note: why = '' } = {}) {
    if (corrupt) return CORRUPT; const id = str(ruleId); const { policy } = view();
    if (!id || ![...policy.candidateRules, ...policy.confirmedRules].includes(id)) return { ok: false, error: 'UNKNOWN_RULE', candidateRules: policy.candidateRules };
    if (confirm === reject) return { ok: false, error: 'CONFIRM_XOR_REJECT' };
    state.seq += 1; state.confirmations.push({ ruleId: id, confirm: confirm === true, reject: reject === true, note: str(why), provenance: signed({ sourceEventId: `conf-${state.seq}`, evidenceRef: `correct:${id}` }) });
    save(); const after = view().policy; return { ok: true, maturity: after.maturity, policy: after };
  }
  const runInput = (p) => { const r = obj(p.executionReport); const g = obj(p.grant); const ev = obj(p.evidence);
    return { goal: str(p.goal), instruction: str(p.instruction), report: r, claimedDone: r.claimedDone === true, scope: str(r.scope ?? (Array.isArray(g.allowedScope) ? g.allowedScope[0] : '')), anomalyType: str(obj(p.anomaly).type ?? p.anomaly), anomaly: obj(p.anomaly), evidence: { ...ev, unitTestPassed: ev.unitTestPassed ?? r.unitTestPassed }, grant: clone(g) }; };
  const authorityOf = (g, policy) => ({ ...g, policyVersion: g.policyVersion || policy.version, revoked: g.revoked === true || state.revokedGrants.includes(str(g.grantId)) });
  const judge = (inp, policy, queue, t) => decideGovernanceAction({ ...inp, taskId: inp.taskId, dispatchQueue: queue }, policy, inp.evidence, authorityOf(inp.grant, policy), t);

  async function runCommander(p = {}) {
    if (corrupt) return CORRUPT; const key = str(obj(p).idempotencyKey);
    if (key) { const hit = state.runs.find((r) => r.key === key); if (hit) return { ok: true, idempotent: true, runId: hit.runId, decision: hit.decision.decision, run: clone(hit) }; }
    if (state.takenOver) { const out = { ok: false, error: 'TAKEN_OVER', decision: 'BLOCKED_NEED_HUMAN', reason: '已被人类接管，零新增自动副作用' }; note('run', out); return out; }
    const { models, policy } = view(); const inp = { ...runInput(p), taskId: `task-${state.seq + 1}` }; const t = now();
    const lifted = liftInvestigationScope(inp.anomaly.type ? inp.anomaly : inp.anomalyType, inp.evidence, { budget: 4 });
    const epistemic = runEpistemicLoop({ symptom: inp.goal, context: { instruction: inp.instruction }, observations: Array.isArray(inp.evidence.observations) ? inp.evidence.observations : [], personaPolicy: { takeoverTriggers: policy.humanHandoverTriggers, version: policy.version } });
    const decision = judge(inp, policy, state.dispatchQueue, t); state.seq += 1;
    const run = { runId: `run-${state.seq}`, key, at: t, input: inp, policyVersion: policy.version, maturity: policy.maturity, lifted, epistemic: { discriminatingProbe: epistemic.discriminatingProbe, nextDecision: epistemic.nextDecision }, decision, dispatched: [], redecision: null };
    if (decision.decision === 'REJECT_AND_REDISPATCH') state.dispatchQueue = decision.nextDispatchQueue.map((x) => ({ status: 'queued', ...x }));
    state.runs.push(run); if (state.runs.length > MAX_RUNS) state.runs.shift(); save();
    if (decision.decision === 'REJECT_AND_REDISPATCH' && !state.takenOver) {
      const task = state.dispatchQueue.find((x) => x.taskId === decision.revisedTask.taskId); let res = null;
      try { res = obj(await dispatch({ task: clone(task), goal: inp.goal, decision })); task.status = 'dispatched'; } catch (e) { task.status = 'dispatch_failed'; res = { ok: false, error: str(e?.message ?? e) }; }
      run.dispatched.push({ taskId: task.taskId, status: task.status, ok: res.ok !== false });
      if (isObj(res.evidence)) { const next = { ...inp, claimedDone: res.claimedDone !== false, evidence: { ...inp.evidence, ...res.evidence } }; run.redecision = judge(next, policy, state.dispatchQueue, now()); if (run.redecision.decision === 'REJECT_AND_REDISPATCH') state.dispatchQueue = run.redecision.nextDispatchQueue; }
      save();
    }
    note('run', { ok: true, decision: run.decision.decision });
    return { ok: true, idempotent: false, runId: run.runId, decision: decision.decision, maturity: policy.maturity, liftedScope: lifted, models, run: clone(run), dispatchQueue: clone(state.dispatchQueue) };
  }
  /** 一键接管：立刻撤销授权、冻结全部未执行派工、此后零新增自动副作用。 */
  function takeover({ grantId = '', reason = '' } = {}) {
    if (corrupt) return CORRUPT; const gid = str(grantId); const grants = new Set(state.runs.map((r) => str(r.input?.grant?.grantId)).filter(Boolean)); if (gid) grants.add(gid);
    state.revokedGrants = [...new Set([...state.revokedGrants, ...grants])]; let frozen = 0;
    for (const x of state.dispatchQueue) if (x.status === 'queued') { x.status = 'frozen'; frozen += 1; }
    state.takenOver = true; state.takeover = { at: now(), reason: str(reason), grantId: gid }; save(); note('takeover', { ok: true });
    return { ok: true, takenOver: true, revokedGrants: state.revokedGrants, frozen, evaluate: evaluateAuthority({ type: 'dispatch', scope: 'x' }, { grantId: gid || 'all', policyVersion: 'takeover', revoked: true }, now()) };
  }
  /** 纯只读回放：只用存下的输入重新计算裁决，绝不派工、不写盘。 */
  function replayRun(runId) {
    if (corrupt) return CORRUPT; const r = state.runs.find((x) => x.runId === str(runId)); if (!r) return { ok: false, error: 'RUN_NOT_FOUND' };
    const { policy } = view(); const again = judge(clone(r.input), policy, [], r.at);
    return { ok: true, replay: true, sideEffects: 0, run: clone(r), recomputedDecision: again.decision, consistent: again.decision === r.decision.decision || policy.version !== r.policyVersion };
  }
  const status = () => (corrupt ? CORRUPT : { ok: true, ...(({ policy }) => ({ maturity: policy.maturity, policyVersion: policy.version, honestStatusText: policy.honestStatusText }))(view()), takenOver: state.takenOver, takeover: clone(state.takeover), queue: { total: state.dispatchQueue.length, queued: state.dispatchQueue.filter((x) => x.status === 'queued').length, frozen: state.dispatchQueue.filter((x) => x.status === 'frozen').length }, runs: state.runs.map((r) => ({ runId: r.runId, decision: r.decision.decision, at: r.at })).slice(-20) });
  return { recordHumanGovernanceEvent, learnUsagePersona, evidence, correctPreference, runCommander, takeover, replayRun, status, isCorrupt: () => corrupt };
}
