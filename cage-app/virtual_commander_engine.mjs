// cage-app/virtual_commander_engine.mjs — 虚拟掌控官有状态编排引擎（零外部依赖）。
// 复用 core/virtual_commander.mjs（裁决）· core/safe_io.mjs（原子落盘）· human_thinking_atlas.runEpistemicLoop · web_body_dispatch.dispatchFromAnyPoint，不另造执行引擎。
import fs from 'node:fs';
import path from 'node:path';
import { deriveGovernanceModels, compilePersonaPolicy, liftInvestigationScope, evaluateAuthority, decideGovernanceAction, MODELS } from '../core/virtual_commander.mjs';
import { writeJsonAtomic, noteFault } from '../core/safe_io.mjs';
import { runEpistemicLoop } from '../core/human_thinking_atlas.mjs';
import { dispatchFromAnyPoint } from './web_body_dispatch.mjs';
import { buildCommanderReportTxt } from './commander_report_txt.mjs';

const CORRUPT = { ok: false, error: 'CORRUPT_COMMANDER_STORE' };
const MAX_RUNS = 200; const MAX_EVENTS = 5000; const MAX_QUEUE = 100;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const obj = (v) => (isObj(v) ? v : {});
const str = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, 300) : '');
const clone = (v) => JSON.parse(JSON.stringify(v ?? null));
const fresh = () => ({ version: 1, seq: 0, events: [], confirmations: [], revokedGrants: [], takenOver: false, takeoverGen: 0, takeover: null, dispatchQueue: [], runs: [] });
/** 默认派工指令：调查任务 / 证据缺口 / 验收契约放前面（防截断），原始上下文放最后，一项都不丢。 */
export function buildDispatchInstruction({ task = {}, goal = '', decision = {}, input = {} } = {}) {
  const t = obj(task); const d = obj(decision); const i = obj(input); const lifted = obj(d.liftedScope);
  const pack = { taskId: t.taskId, acceptanceContract: t.acceptanceContract ?? { mustProve: t.mustProve ?? [], modifyScope: t.modifyScope ?? [], expandedModifyAuthority: false }, evidenceGaps: d.evidenceGaps ?? t.mustProve ?? [],
    investigationTasks: lifted.investigationTasks ?? t.investigationTasks ?? [], originalContext: { goal: String(goal ?? ''), instruction: i.instruction ?? '', scope: i.scope ?? '', anomaly: i.anomaly ?? {}, report: i.report ?? {} } };
  return `【打回重做·完整派工包（验收契约在前，原始上下文在后）】${JSON.stringify(pack)}`;
}
const shapeOk = (s) => isObj(s) && ['events', 'confirmations', 'revokedGrants', 'dispatchQueue', 'runs'].every((k) => Array.isArray(s[k])) && Number.isFinite(s.seq);

export function createVirtualCommander({ rootDir, dataDir, collector = null, dispatcher = null, now = Date.now } = {}) {
  const file = path.join(path.resolve(dataDir ?? '.'), 'commander_state.json'); let corrupt = false; let state = fresh();
  if (fs.existsSync(file)) { try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); if (shapeOk(s)) state = s; else corrupt = true; } catch (e) { noteFault('virtual_commander.load', e, null); corrupt = true; } }
  const save = () => writeJsonAtomic(file, state); const collectorErrors = [];
  const note = (name, out) => { try { collector?.record?.({ kind: 'commander', name, source: 'virtual_commander_engine', status: out?.ok === false ? 'bad' : 'ok', output: { decision: out?.decision ?? null } }); } catch (e) { noteFault('virtual_commander.collector', e, null); collectorErrors.push({ name, message: str(e?.message ?? e) }); if (collectorErrors.length > 50) collectorErrors.shift(); } };
  const dispatch = dispatcher ?? (async (args) => dispatchFromAnyPoint({ entryPoint: '/commander', instruction: buildDispatchInstruction(args), rootDir, dataDir, collector }));
  const stats = () => { const corr = state.confirmations.filter((c) => c.reject === true).length + (state.takenOver ? 1 : 0); // 只有带独立验证标记的真实历史 run 才算「真实验证」
    return { realVerifiedRuns: state.runs.filter((r) => ['INDEPENDENTLY_VERIFIED', 'DELIVERED'].includes(r.deliveryPhase)).length, humanCorrectionRate: state.runs.length ? corr / state.runs.length : 1 }; };
  const view = () => { const models = deriveGovernanceModels(state.events); const policy = compilePersonaPolicy({ ...models, ...stats() }, state.confirmations); return { models, policy }; };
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
  const authorityOf = (g) => ({ ...g, revoked: g.revoked === true || state.revokedGrants.includes(str(g.grantId)) });
  const judge = (inp, policy, queue, t) => decideGovernanceAction({ ...inp, taskId: inp.taskId, dispatchQueue: queue }, policy, inp.evidence, authorityOf(inp.grant), t, { expectedPolicyVersion: policy.version }); // 授权必须自带且等于当前策略版本，绝不自动补齐
  const capQ = (q) => q.slice(-MAX_QUEUE); const finalOf = (r) => (r.abortedByTakeover ? 'BLOCKED_NEED_HUMAN' : (r.redecision ?? r.decision).decision);

  /** 6 阶段交付状态：只报告真实到达的最高阶段，不把「派出去了」说成「做完了」。无交付生命周期的裁决（观察/继续）为 null。 */
  const phaseOf = (run, res, ev) => {
    const fin = (run.redecision ?? run.decision).decision; const first = run.decision.decision; const verified = (e) => (obj(e).independentlyVerified === true ? (obj(e).delivered === true ? 'DELIVERED' : 'INDEPENDENTLY_VERIFIED') : 'EXECUTED');
    if (fin === 'HALT_UNRESOLVED_NEED_HUMAN') return 'HALTED_UNRESOLVED'; if (fin === 'BLOCKED_NEED_HUMAN') return 'BLOCKED_NEED_HUMAN';
    if (first === 'ACCEPT_COMPLETION') return verified(ev);
    if (first !== 'REJECT_AND_REDISPATCH') return null;
    const d0 = run.dispatched[0]; if (!d0 || d0.status !== 'dispatched' || !d0.ok) return 'TASK_GENERATED';
    if (isObj(res.evidence)) return fin === 'ACCEPT_COMPLETION' ? verified({ ...ev, ...res.evidence, delivered: res.delivered === true }) : 'EXECUTED';
    return res.accepted === true ? 'EXECUTOR_ACCEPTED' : 'DISPATCH_SUBMITTED';
  };
  /** 每次运行结算后原子落盘汇报：reports/commander_<runId>.txt 与 commander_latest.txt（tmp+rename）；落盘失败只记故障，不影响裁决返回。 */
  const writeTxtAtomic = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; try { fs.writeFileSync(tmp, text, 'utf8'); fs.renameSync(tmp, file); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (e2) { noteFault('commander_report.cleanup', e2, null); } throw e; } };
  const reportDir = path.join(path.resolve(dataDir ?? '.'), 'reports'); const safeId = (id) => String(id ?? '').replace(/[^\w.-]/g, '');
  const persistReport = (res, extra = {}) => { try { const txt = buildCommanderReportTxt({ run: res, blocker: /BLOCKED|HALTED/.test(String(res.deliveryPhase ?? '')) ? String(res.reason ?? res.finalDecision ?? '被卡住') : '', ...extra }); writeTxtAtomic(path.join(reportDir, `commander_${safeId(res.runId)}.txt`), txt); writeTxtAtomic(path.join(reportDir, 'commander_latest.txt'), txt); return true; } catch (e) { noteFault('commander_report.persist', e, null); return false; } };
  const readReport = (runId) => { const f = runId ? path.join(reportDir, `commander_${safeId(runId)}.txt`) : path.join(reportDir, 'commander_latest.txt'); try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
  async function runCommander(p = {}) { const res = await runCommanderCore(p); if (res?.ok && res.runId && !res.idempotent) res.reportPersisted = persistReport(res, { nextStep: str(obj(p).nextStep) }); return res; }
  async function runCommanderCore(p = {}) {
    if (corrupt) return CORRUPT; const key = str(obj(p).idempotencyKey);
    if (key) { const hit = state.runs.find((r) => r.key === key); if (hit) return { ok: true, idempotent: true, runId: hit.runId, decision: hit.decision.decision, initialDecision: hit.decision.decision, finalDecision: finalOf(hit), deliveryPhase: hit.deliveryPhase ?? null, run: clone(hit) }; }
    if (state.takenOver) { const out = { ok: false, error: 'TAKEN_OVER', decision: 'BLOCKED_NEED_HUMAN', initialDecision: 'BLOCKED_NEED_HUMAN', finalDecision: 'BLOCKED_NEED_HUMAN', deliveryPhase: 'BLOCKED_NEED_HUMAN', reason: '已被人类接管，零新增自动副作用' }; note('run', out); return out; }
    const { models, policy } = view(); const inp = { ...runInput(p), taskId: `task-${state.seq + 1}` }; const t = now();
    const lifted = liftInvestigationScope(inp.anomaly.type ? inp.anomaly : inp.anomalyType, inp.evidence, { budget: 4 });
    const epistemic = runEpistemicLoop({ symptom: inp.goal, context: { instruction: inp.instruction }, observations: Array.isArray(inp.evidence.observations) ? inp.evidence.observations : [], personaPolicy: { takeoverTriggers: policy.humanHandoverTriggers, version: policy.version } });
    const queueSnapshot = clone(state.dispatchQueue); const decision = judge(inp, policy, state.dispatchQueue, t); state.seq += 1; let res = {};
    const run = { runId: `run-${state.seq}`, key, at: t, input: inp, policyVersion: policy.version, policySnapshot: clone(policy), authoritySnapshot: clone(authorityOf(inp.grant)), queueSnapshot, deliveryPhase: null, maturity: policy.maturity, lifted, epistemic: { discriminatingProbe: epistemic.discriminatingProbe, nextDecision: epistemic.nextDecision }, decision, dispatched: [], redecision: null };
    if (decision.decision === 'REJECT_AND_REDISPATCH') state.dispatchQueue = capQ(decision.nextDispatchQueue.map((x) => ({ status: 'queued', ...x })));
    state.runs.push(run); if (state.runs.length > MAX_RUNS) state.runs.shift(); save();
    if (decision.decision === 'REJECT_AND_REDISPATCH' && !state.takenOver) {
      const task = state.dispatchQueue.find((x) => x.taskId === decision.revisedTask.taskId); run.deliveryPhase = 'TASK_GENERATED'; const genBefore = state.takeoverGen;
      try { res = obj(await dispatch({ task: clone(task), goal: inp.goal, decision: clone(decision), input: clone(inp) })); if (state.takeoverGen === genBefore && !state.takenOver) task.status = 'dispatched'; } catch (e) { task.status = 'dispatch_failed'; res = { ok: false, error: str(e?.message ?? e) }; }
      if (state.takeoverGen !== genBefore || state.takenOver) { // await 期间被人工接管：丢弃迟到结果，不入队、不再裁决
        run.abortedByTakeover = true; run.deliveryPhase = 'BLOCKED_NEED_HUMAN'; run.dispatched.push({ taskId: task.taskId, status: task.status, ok: false, discarded: true }); save(); note('run', { ok: true, decision: 'BLOCKED_NEED_HUMAN' });
        return { ok: true, idempotent: false, runId: run.runId, decision: decision.decision, initialDecision: decision.decision, finalDecision: 'BLOCKED_NEED_HUMAN', deliveryPhase: 'BLOCKED_NEED_HUMAN', abortedByTakeover: true, maturity: policy.maturity, run: clone(run), dispatchQueue: clone(state.dispatchQueue) };
      }
      run.dispatched.push({ taskId: task.taskId, status: task.status, ok: res.ok !== false });
      if (isObj(res.evidence)) { const next = { ...inp, claimedDone: res.claimedDone !== false, evidence: { ...inp.evidence, ...res.evidence } }; run.redecision = judge(next, policy, state.dispatchQueue, now()); if (run.redecision.decision === 'REJECT_AND_REDISPATCH') state.dispatchQueue = capQ(run.redecision.nextDispatchQueue); }
    }
    run.deliveryPhase = phaseOf(run, res, inp.evidence); save();
    note('run', { ok: true, decision: run.decision.decision });
    return { ok: true, idempotent: false, runId: run.runId, decision: decision.decision, initialDecision: decision.decision, finalDecision: finalOf(run), deliveryPhase: run.deliveryPhase, maturity: policy.maturity, liftedScope: lifted, models, run: clone(run), dispatchQueue: clone(state.dispatchQueue) };
  }
  /** 一键接管：立刻撤销授权、冻结全部未执行派工、此后零新增自动副作用。 */
  function takeover({ grantId = '', reason = '' } = {}) {
    if (corrupt) return CORRUPT; const gid = str(grantId); const grants = new Set(state.runs.map((r) => str(r.input?.grant?.grantId)).filter(Boolean)); if (gid) grants.add(gid);
    state.revokedGrants = [...new Set([...state.revokedGrants, ...grants])]; let frozen = 0;
    for (const x of state.dispatchQueue) if (x.status === 'queued') { x.status = 'frozen'; frozen += 1; }
    state.takenOver = true; state.takeoverGen += 1; state.takeover = { at: now(), reason: str(reason), grantId: gid }; save(); note('takeover', { ok: true });
    return { ok: true, takenOver: true, revokedGrants: state.revokedGrants, frozen, evaluate: evaluateAuthority({ type: 'dispatch', scope: 'x' }, { grantId: gid || 'all', policyVersion: 'takeover', revoked: true }, now()) };
  }
  /** 纯只读回放：只用存下的输入重新计算裁决，绝不派工、不写盘。 */
  function replayRun(runId) {
    if (corrupt) return CORRUPT; const r = state.runs.find((x) => x.runId === str(runId)); if (!r) return { ok: false, error: 'RUN_NOT_FOUND' };
    const { policy } = view();
    if (policy.version !== r.policyVersion) return { ok: true, replay: true, sideEffects: 0, comparable: false, consistent: false, reason: 'POLICY_VERSION_CHANGED', historicalPolicyVersion: r.policyVersion ?? null, currentPolicyVersion: policy.version, recomputedDecision: null, run: clone(r) };
    const au = obj(r.authoritySnapshot ?? r.input?.grant); const again = decideGovernanceAction({ ...clone(r.input), dispatchQueue: clone(r.queueSnapshot ?? []) }, r.policySnapshot ?? policy, r.input?.evidence, { ...au, revoked: au.revoked === true }, r.at, { expectedPolicyVersion: r.policyVersion });
    return { ok: true, replay: true, sideEffects: 0, comparable: true, reason: 'SAME_POLICY_VERSION', run: clone(r), recomputedDecision: again.decision, consistent: again.decision === r.decision.decision, initialDecision: r.decision.decision, finalDecision: finalOf(r), authoritySnapshot: clone(au) };
  }
  const status = () => (corrupt ? CORRUPT : { ok: true, ...(({ policy }) => ({ maturity: policy.maturity, policyVersion: policy.version, honestStatusText: policy.honestStatusText }))(view()), takenOver: state.takenOver, takeover: clone(state.takeover), collectorErrors: clone(collectorErrors), queue: { total: state.dispatchQueue.length, queued: state.dispatchQueue.filter((x) => x.status === 'queued').length, frozen: state.dispatchQueue.filter((x) => x.status === 'frozen').length }, runs: state.runs.map((r) => ({ runId: r.runId, decision: r.decision.decision, at: r.at })).slice(-20) });
  return { recordHumanGovernanceEvent, learnUsagePersona, evidence, correctPreference, runCommander, takeover, replayRun, status, readReport, persistReport, isCorrupt: () => corrupt };
}
