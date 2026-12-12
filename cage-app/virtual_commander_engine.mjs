// cage-app/virtual_commander_engine.mjs — 虚拟掌控官有状态编排引擎（零外部依赖）。
// 复用 core/virtual_commander.mjs（裁决）· core/safe_io.mjs（原子落盘）· human_thinking_atlas.runEpistemicLoop · web_body_dispatch.dispatchFromAnyPoint，不另造执行引擎。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { deriveGovernanceModels, compilePersonaPolicy, liftInvestigationScope, evaluateAuthority, decideGovernanceAction, MODELS } from '../core/virtual_commander.mjs';
import { writeJsonAtomic, noteFault } from '../core/safe_io.mjs';
import { runEpistemicLoop } from '../core/human_thinking_atlas.mjs';
import { dispatchFromAnyPoint } from './web_body_dispatch.mjs';
import { buildCommanderReportTxt } from './commander_report_txt.mjs'; import { withAtomicSqliteLock } from './compute_space_plan.mjs';

const CORRUPT = { ok: false, error: 'CORRUPT_COMMANDER_STORE' };
const MAX_RUNS = 200; const MAX_EVENTS = 5000; const MAX_QUEUE = 100;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const obj = (v) => (isObj(v) ? v : {});
const str = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, 300) : '');
const clone = (v) => JSON.parse(JSON.stringify(v ?? null));
const fresh = () => ({ version: 1, seq: 0, events: [], confirmations: [], revokedGrants: [], takenOver: false, takeoverGen: 0, takeover: null, dispatchQueue: [], runs: [], grants: {}, irreversibleConfirmations: {}, activeGoal: '', activeGoalDigest: '', sovereigntyVersion: 0 });
const sha = (v) => crypto.createHash('sha256').update(String(v ?? '')).digest('hex');
const strList = (v) => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]).map((x) => str(x)).filter(Boolean);
const hm = (key, ...parts) => crypto.createHmac('sha256', key).update(parts.map(String).join('\0')).digest('hex'); const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** 本机可信密钥：dataDir/sovereignty_secret.key（随机 32 字节 hex，0o600，wx 排他创建）。读到坏内容直接抛错，调用方一律按不可信处理。 */
export function sovereigntySecret(dataDir) {
  const f = path.join(path.resolve(dataDir ?? '.'), 'sovereignty_secret.key'); fs.mkdirSync(path.dirname(f), { recursive: true });
  try { fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 }); } catch (e) { if (e?.code !== 'EEXIST') throw e; } // 已存在则沿用，绝不覆写
  const k = fs.readFileSync(f, 'utf8').trim(); if (!/^[0-9a-f]{64}$/.test(k)) throw new Error('BAD_SOVEREIGNTY_SECRET'); return k;
}
/** 生成真实的人类确认凭据 { ref, at, hmac }：HMAC-SHA256 绑定 action/ref/at，只有持本机密钥者能签。 */
export function createHumanProof({ dataDir, action, ref, at = Date.now(), payloadDigest = '' } = {}) { const pd = str(payloadDigest); return { ref: str(ref), at: Number(at), payloadDigest: pd, hmac: hm(sovereigntySecret(dataDir), 'human', str(action), str(ref), Number(at), pd) }; }
const verifyProof = (key, act, p, t, pd) => typeof p.at === 'number' && Number.isFinite(p.at) && Math.abs(t - p.at) <= 600000 && typeof p.payloadDigest === 'string' && p.payloadDigest === pd && same(p.hmac, hm(key, 'human', act, str(p.ref), p.at, pd)); export const humanPayloadDigest = (act, p = {}) => sha(JSON.stringify([str(act), str(p.goal), strList(p.allowedActions), strList(p.allowedScope), str(p.grantId), str(p.effectId), str(p.action), str(p.scope), Number(p.expiresAt) || 0, str(p.policyVersion), p.vetoOld === false ? 0 : 1])); // 具体授权内容摘要（goal/allowedActions/allowedScope/grantId/effectId/action/scope/expiresAt/policyVersion）：凭据绑定它，拿 A 授权的凭据签 B 授权必被拒。
/** 默认派工指令：调查任务 / 证据缺口 / 验收契约放前面（防截断），原始上下文放最后，一项都不丢。 */
export function buildDispatchInstruction({ task = {}, goal = '', decision = {}, input = {} } = {}) {
  const t = obj(task); const d = obj(decision); const i = obj(input); const lifted = obj(d.liftedScope);
  const pack = { taskId: t.taskId, acceptanceContract: t.acceptanceContract ?? { mustProve: t.mustProve ?? [], modifyScope: t.modifyScope ?? [], expandedModifyAuthority: false }, evidenceGaps: d.evidenceGaps ?? t.mustProve ?? [],
    investigationTasks: lifted.investigationTasks ?? t.investigationTasks ?? [], originalContext: { goal: String(goal ?? ''), instruction: i.instruction ?? '', scope: i.scope ?? '', anomaly: i.anomaly ?? {}, report: i.report ?? {} } };
  return `【打回重做·完整派工包（验收契约在前，原始上下文在后）】${JSON.stringify(pack)}`;
}
const shapeOk = (s) => isObj(s) && ['events', 'confirmations', 'revokedGrants', 'dispatchQueue', 'runs'].every((k) => Array.isArray(s[k])) && Number.isFinite(s.seq);
export function createVirtualCommander({ rootDir, dataDir, collector = null, dispatcher = null, now = Date.now, verifyHumanProof = null } = {}) {
  const file = path.join(path.resolve(dataDir ?? '.'), 'commander_state.json'); let corrupt = false; let state = fresh();
  if (fs.existsSync(file)) { try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); if (shapeOk(s)) state = { ...fresh(), ...s, grants: obj(s.grants), irreversibleConfirmations: obj(s.irreversibleConfirmations) }; else corrupt = true; } catch (e) { noteFault('virtual_commander.load', e, null); corrupt = true; } }
  /** 回读磁盘并并入他实例已落盘的紧停/撤权/已消费令牌：绝不让内存旧快照覆盖掉人类紧停。无盘以内存为准。 */
  const pullDisk = () => { let d; try { d = JSON.parse(fs.readFileSync(file, 'utf8')); if (!shapeOk(d)) throw new SyntaxError('BAD_SHAPE'); } catch (e) { if (e?.code === 'ENOENT') return true; noteFault('virtual_commander.pull_disk', e, null); corrupt = true; return false; }
    if (d.takenOver === true && !state.takenOver) { state.takenOver = true; state.takeover = d.takeover ?? null; state.emergencyStoppedAt = d.emergencyStoppedAt; for (const x of state.dispatchQueue) if (x.status === 'queued') x.status = 'frozen'; } state.takeoverGen = Math.max(state.takeoverGen, Number(d.takeoverGen) || 0); state.revokedGrants = [...new Set([...state.revokedGrants, ...(Array.isArray(d.revokedGrants) ? d.revokedGrants : [])])];
    for (const [k, c] of Object.entries(obj(d.irreversibleConfirmations))) if (isObj(c)) { if (!isObj(state.irreversibleConfirmations[k])) state.irreversibleConfirmations[k] = c; else if (c.consumed === true) { state.irreversibleConfirmations[k].consumed = true; state.irreversibleConfirmations[k].consumedAt = c.consumedAt; } }  for (const [k, g] of Object.entries(obj(d.grants))) if (isObj(g)) { if (!isObj(state.grants[k])) state.grants[k] = g; else if (g.revoked === true) { state.grants[k].revoked = true; state.grants[k].revokedReason = g.revokedReason ?? state.grants[k].revokedReason; } }
    if (Number(d.sovereigntyVersion || 0) > Number(state.sovereigntyVersion || 0)) { state.activeGoal = str(d.activeGoal); state.activeGoalDigest = str(d.activeGoalDigest); state.sovereigntyVersion = Number(d.sovereigntyVersion); } state.seq = Math.max(state.seq, Number(d.seq) || 0); return true; }; // 持锁回读：并入他实例的紧停/撤权/新授权/新令牌/更高版本目标；非 ENOENT 的读取或解析异常 => corrupt 并返回 false
  const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); const withLock = (fn) => withAtomicSqliteLock(`${file}.lock.db`, fn); // 跨进程原子互斥锁：复用 compute_space_plan 的 node:sqlite 租约锁（owner_id + 活 PID 永不误抢 + 死 PID CAS 接管）；持锁内「回读并入紧停 -> 写盘」，并发进程不会把紧停覆写回 false。
  const diskBad = () => { if (!corrupt) { try { if (!shapeOk(JSON.parse(fs.readFileSync(file, 'utf8')))) corrupt = true; } catch (e) { if (e?.code !== 'ENOENT') { noteFault('virtual_commander.disk_corrupt', e, null); corrupt = true; } } } return corrupt; }; // 磁盘账本现状检查（每个受管入口与每次 save 都实时读盘）：JSON 解析失败或形状错 => 置 corrupt（粘性），之后一律 fail-closed，绝不覆盖损坏原件。
  const writeRetry = (f, s) => { for (let i = 0; ; i++) { try { return writeJsonAtomic(f, s); } catch (e) { if (i >= 4 || !['EPERM', 'EBUSY'].includes(e?.code)) throw e; nap(15); } } }; const collectorErrors = []; const save = () => withLock(() => { if (diskBad() || !pullDisk()) return false; writeRetry(file, state); return true; }); const tx = (fn, nm) => { const r = withLock(() => { if (diskBad() || !pullDisk()) return CORRUPT; const o = fn(); if (o?.ok) writeRetry(file, state); return o; }); if (nm && r?.ok) note(nm, r); return r; }; // tx：持锁完整事务（回读并入他实例 -> 判定/分配 seq,grantId,sovereigntyVersion -> 原子写盘），fn 返回 ok 才落盘；note 在锁外。 // Windows 上无锁只读方恰在 readFileSync 时，renameSync 会瞬态 EPERM/EBUSY：仅对这两类重试，最多 5 次尝试、间隔 15ms，其余错误立即抛出。
  const note = (name, out) => { try { collector?.record?.({ kind: 'commander', name, source: 'virtual_commander_engine', status: out?.ok === false ? 'bad' : 'ok', output: { decision: out?.decision ?? null } }); } catch (e) { noteFault('virtual_commander.collector', e, null); collectorErrors.push({ name, message: str(e?.message ?? e) }); if (collectorErrors.length > 50) collectorErrors.shift(); } };
  const dispatch = dispatcher ?? (async (args) => dispatchFromAnyPoint({ entryPoint: '/commander', instruction: buildDispatchInstruction(args), rootDir, dataDir, collector }));
  const stats = () => { const corr = state.confirmations.filter((c) => c.reject === true).length + (state.takenOver ? 1 : 0); // 只有带独立验证标记的真实历史 run 才算「真实验证」
    return { realVerifiedRuns: state.runs.filter((r) => ['INDEPENDENTLY_VERIFIED', 'DELIVERED'].includes(r.deliveryPhase)).length, humanCorrectionRate: state.runs.length ? corr / state.runs.length : 1 }; };
  const view = () => { const models = deriveGovernanceModels(state.events); const policy = compilePersonaPolicy({ ...models, ...stats() }, state.confirmations); return { models, policy }; };
  const signed = (extra) => ({ actor: 'human', kind: 'user_utterance', verifiedByCollector: true, ...extra });
  /** 可信服务端入口：只有这里会给人类事件签 verifiedByCollector。调用方自带的 provenance 一律不信；声明 actor 为 ai/agent 的只记为 AI 观察。 */
  function recordHumanGovernanceEvent(evt) {
    if (diskBad()) return CORRUPT; const e = obj(evt); const kind = str(e.kind); const value = str(e.value ?? e.target ?? e.rule); const ref = str(obj(e.provenance).evidenceRef ?? e.evidenceRef);
    if (!MODELS.includes(kind) || !value) return { ok: false, error: 'BAD_EVENT', models: MODELS };
    if (!ref) return { ok: false, error: 'EVIDENCE_REF_REQUIRED' };
    if (state.events.length >= MAX_EVENTS) return { ok: false, error: 'EVENT_STORE_FULL' };
    const claimedAi = /^(ai|agent|model|llm)/i.test(str(obj(e.provenance).actor ?? e.actor)); state.seq += 1;
    const provenance = claimedAi ? { actor: 'ai', kind: 'ai_inference', sourceEventId: `evt-${state.seq}`, evidenceRef: ref, derivedFrom: str(obj(e.provenance).derivedFrom) }
      : signed({ sourceEventId: `evt-${state.seq}`, evidenceRef: ref, derivedFrom: str(obj(e.provenance).derivedFrom) });
    state.events.push({ kind, value, provenance }); if (!save()) return CORRUPT; note('record_event', { ok: true });
    return { ok: true, sourceEventId: provenance.sourceEventId, counted: !claimedAi };
  }
  const evidence = () => { if (diskBad()) return CORRUPT; const { models, policy } = view(); return { ok: true, models, candidateRules: policy.candidateRules, confirmedRules: policy.confirmedRules, maturity: policy.maturity, humanEvidenceCount: models.humanEvidenceCount, aiObservations: models.aiObservations, rejectedForgeries: models.rejectedForgeries }; };
  const learnUsagePersona = () => { if (diskBad()) return CORRUPT; const v = view(); return { ok: true, ...v, honestStatusText: v.policy.honestStatusText }; };
  /** 本人确认/驳回候选偏好。只接受已被人类证据归纳出的候选，防止凭空确认。 */
  function correctPreference(ruleId, { confirm = false, reject = false, note: why = '' } = {}) {
    if (diskBad()) return CORRUPT; const id = str(ruleId); const { policy } = view();
    if (!id || ![...policy.candidateRules, ...policy.confirmedRules].includes(id)) return { ok: false, error: 'UNKNOWN_RULE', candidateRules: policy.candidateRules };
    if (confirm === reject) return { ok: false, error: 'CONFIRM_XOR_REJECT' };
    state.seq += 1; state.confirmations.push({ ruleId: id, confirm: confirm === true, reject: reject === true, note: str(why), provenance: signed({ sourceEventId: `conf-${state.seq}`, evidenceRef: `correct:${id}` }) });
    if (!save()) return CORRUPT; const after = view().policy; return { ok: true, maturity: after.maturity, policy: after };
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
    if (diskBad()) return CORRUPT; const key = str(obj(p).idempotencyKey); if (!pullDisk()) return CORRUPT;
    if (key) { const hit = state.runs.find((r) => r.key === key); if (hit) return { ok: true, idempotent: true, runId: hit.runId, decision: hit.decision.decision, initialDecision: hit.decision.decision, finalDecision: finalOf(hit), deliveryPhase: hit.deliveryPhase ?? null, run: clone(hit) }; }
    if (state.takenOver) { const out = { ok: false, error: 'TAKEN_OVER', decision: 'BLOCKED_NEED_HUMAN', initialDecision: 'BLOCKED_NEED_HUMAN', finalDecision: 'BLOCKED_NEED_HUMAN', deliveryPhase: 'BLOCKED_NEED_HUMAN', reason: '已被人类接管，零新增自动副作用' }; note('run', out); return out; }
    const { models, policy } = view(); const inp = { ...runInput(p), taskId: `task-${state.seq + 1}` }; const t = now();
    const lifted = liftInvestigationScope(inp.anomaly.type ? inp.anomaly : inp.anomalyType, inp.evidence, { budget: 4 });
    const epistemic = runEpistemicLoop({ symptom: inp.goal, context: { instruction: inp.instruction }, observations: Array.isArray(inp.evidence.observations) ? inp.evidence.observations : [], personaPolicy: { takeoverTriggers: policy.humanHandoverTriggers, version: policy.version } });
    const queueSnapshot = clone(state.dispatchQueue); const decision = judge(inp, policy, state.dispatchQueue, t); state.seq += 1; let res = {};
    const run = { runId: `run-${state.seq}`, key, at: t, input: inp, policyVersion: policy.version, policySnapshot: clone(policy), authoritySnapshot: clone(authorityOf(inp.grant)), queueSnapshot, deliveryPhase: null, maturity: policy.maturity, lifted, epistemic: { discriminatingProbe: epistemic.discriminatingProbe, nextDecision: epistemic.nextDecision }, decision, dispatched: [], redecision: null };
    if (decision.decision === 'REJECT_AND_REDISPATCH') state.dispatchQueue = capQ(decision.nextDispatchQueue.map((x) => ({ status: 'queued', ...x })));
    state.runs.push(run); if (state.runs.length > MAX_RUNS) state.runs.shift(); if (!save()) return CORRUPT;
    if (decision.decision === 'REJECT_AND_REDISPATCH' && !state.takenOver) {
      const task = state.dispatchQueue.find((x) => x.taskId === decision.revisedTask.taskId); run.deliveryPhase = 'TASK_GENERATED'; const genBefore = state.takeoverGen;
      try { res = obj(await dispatch({ task: clone(task), goal: inp.goal, decision: clone(decision), input: clone(inp) })); pullDisk(); if (state.takeoverGen === genBefore && !state.takenOver) task.status = 'dispatched'; } catch (e) { pullDisk(); task.status = 'dispatch_failed'; res = { ok: false, error: str(e?.message ?? e) }; }
      if (state.takeoverGen !== genBefore || state.takenOver) { // await 期间被人工接管：丢弃迟到结果，不入队、不再裁决
        run.abortedByTakeover = true; run.deliveryPhase = 'BLOCKED_NEED_HUMAN'; run.dispatched.push({ taskId: task.taskId, status: task.status, ok: false, discarded: true }); if (!save()) return CORRUPT; note('run', { ok: true, decision: 'BLOCKED_NEED_HUMAN' });
        return { ok: true, idempotent: false, runId: run.runId, decision: decision.decision, initialDecision: decision.decision, finalDecision: 'BLOCKED_NEED_HUMAN', deliveryPhase: 'BLOCKED_NEED_HUMAN', abortedByTakeover: true, maturity: policy.maturity, run: clone(run), dispatchQueue: clone(state.dispatchQueue) };
      }
      run.dispatched.push({ taskId: task.taskId, status: task.status, ok: res.ok !== false });
      if (isObj(res.evidence)) { const next = { ...inp, claimedDone: res.claimedDone !== false, evidence: { ...inp.evidence, ...res.evidence } }; run.redecision = judge(next, policy, state.dispatchQueue, now()); if (run.redecision.decision === 'REJECT_AND_REDISPATCH') state.dispatchQueue = capQ(run.redecision.nextDispatchQueue); }
    }
    run.deliveryPhase = phaseOf(run, res, inp.evidence); if (!save()) return CORRUPT;
    note('run', { ok: true, decision: run.decision.decision });
    return { ok: true, idempotent: false, runId: run.runId, decision: decision.decision, initialDecision: decision.decision, finalDecision: finalOf(run), deliveryPhase: run.deliveryPhase, maturity: policy.maturity, liftedScope: lifted, models, run: clone(run), dispatchQueue: clone(state.dispatchQueue) };
  }
  /** 一键接管/紧停：磁盘置 takenOver、递增 takeoverGen、撤销指定授权（未指定则撤销全部），此后零新增自动副作用。 */
  function takeover({ grantId = '', reason = '', mode = 'emergency_stop' } = {}) {
    return tx(() => { const gid = str(grantId); const grants = new Set(state.runs.map((r) => str(r.input?.grant?.grantId)).filter(Boolean)); if (gid) grants.add(gid);
    for (const g of Object.values(state.grants)) if (!gid || g.grantId === gid) { g.revoked = true; grants.add(g.grantId); }
    state.revokedGrants = [...new Set([...state.revokedGrants, ...grants])]; let frozen = 0;
    for (const x of state.dispatchQueue) if (x.status === 'queued') { x.status = 'frozen'; frozen += 1; }
    state.takenOver = true; state.takeoverGen += 1; state.emergencyStoppedAt = now(); state.takeover = { at: now(), reason: str(reason), grantId: gid, mode: str(mode) };
    return { ok: true, takenOver: true, revokedGrants: state.revokedGrants, frozen, evaluate: evaluateAuthority({ type: 'dispatch', scope: 'x' }, { grantId: gid || 'all', policyVersion: 'takeover', revoked: true }, now()) }; }, 'takeover');
  }
  const NEED_HUMAN = { ok: false, error: 'HUMAN_CONFIRMATION_REQUIRED' }; const UNTRUSTED = { ok: false, error: 'UNTRUSTED_HUMAN_PROOF' }; const refOf = (ref, proof) => str(isObj(proof) ? proof.ref : ref);
  /** 可信人类确认核验：必须 confirmedByHuman===true，且带 HMAC 通过的 humanProof，或 humanProofRef 经注入的 verifyHumanProof 核验；任意自填字符串一律 UNTRUSTED_HUMAN_PROOF。返回 null=通过。 */
  const vetHuman = (act, confirmedByHuman, ref, proof, pd) => {
    const p = isObj(proof) ? proof : null; const r = str(p ? p.ref : ref); if (confirmedByHuman !== true || !r) return { ...NEED_HUMAN };
    try { return (p ? verifyProof(sovereigntySecret(dataDir), act, p, now(), pd) : typeof verifyHumanProof === 'function' && verifyHumanProof({ action: act, ref: r, payloadDigest: pd }) === true) ? null : { ...UNTRUSTED }; } catch (e) { noteFault('virtual_commander.human_proof', e, null); return { ...UNTRUSTED }; }
  };
  /** 签发人类授权：严禁 AI 自签，必须 confirmedByHuman===true 且带 humanProofRef；原子落盘并切换当前目标。 */
  function issueHumanGrant({ goal, allowedActions, allowedScope, policyVersion = '', expiresAt, confirmedByHuman = false, humanProofRef = '', humanProof = null } = {}) {
    return tx(() => { const bad = vetHuman('issueHumanGrant', confirmedByHuman, humanProofRef, humanProof, humanPayloadDigest('issueHumanGrant', { goal, allowedActions, allowedScope, policyVersion, expiresAt })); if (bad) return bad;
    const g = str(goal); if (!g || !Number.isFinite(Number(expiresAt))) return { ok: false, error: 'BAD_GRANT' };
    state.seq += 1; state.sovereigntyVersion += 1; const grantId = `grant-${state.seq}`;
    const rec = { grantId, goal: g, goalDigest: sha(g), allowedActions: strList(allowedActions), allowedScope: strList(allowedScope), policyVersion: str(policyVersion), expiresAt: Number(expiresAt), confirmedByHuman: true, humanProofVerified: true, humanProofRef: refOf(humanProofRef, humanProof), revoked: false, issuedAt: now() };
    state.grants[grantId] = { ...rec, sovSeal: hm(sovereigntySecret(dataDir), 'grant', rec.grantId, rec.goalDigest, rec.expiresAt, JSON.stringify(rec.allowedActions), JSON.stringify(rec.allowedScope)) };
    state.activeGoal = g; state.activeGoalDigest = sha(g); return { ok: true, grantId, goalDigest: state.activeGoalDigest, sovereigntyVersion: state.sovereigntyVersion }; }, 'issue_grant');
  }
  /** 不可逆动作的一次性二次确认令牌：强绑定 grant/effect/goal/action/scope，由 dispatchEffectWithVerdict 门禁单次消费。 */
  function issueIrreversibleConfirmation({ grantId, effectId, goal, action, scope, expiresAt, confirmedByHuman = false, humanProofRef = '', humanProof = null } = {}) {
    return tx(() => { const bad = vetHuman('issueIrreversibleConfirmation', confirmedByHuman, humanProofRef, humanProof, humanPayloadDigest('issueIrreversibleConfirmation', { goal, grantId, effectId, action, scope, expiresAt })); if (bad) return bad;
    const g = state.grants[str(grantId)]; if (!g || g.revoked === true || state.takenOver) return { ok: false, error: 'GRANT_INVALID_OR_REVOKED' };
    if (!str(effectId) || !str(goal) || !Number.isFinite(Number(expiresAt))) return { ok: false, error: 'BAD_CONFIRMATION' };
    const confirmToken = crypto.randomUUID(); const c = { confirmToken, grantId: g.grantId, effectId: str(effectId), goalDigest: sha(str(goal)), action: str(action), scope: str(scope), policyVersion: g.policyVersion, expiresAt: Number(expiresAt), confirmedByHuman: true, humanProofVerified: true, humanProofRef: refOf(humanProofRef, humanProof), consumed: false };
    state.irreversibleConfirmations[confirmToken] = { ...c, sovSeal: hm(sovereigntySecret(dataDir), 'confirm', c.confirmToken, c.grantId, c.effectId, c.goalDigest, c.action, c.scope, c.expiresAt) };
    return { ok: true, confirmToken }; }, 'issue_confirm');
  }
  /** 人类覆写目标：立刻切换 activeGoal，作废绑定旧目标的授权（新目标须重新经 issueHumanGrant 授权）。 */
  function overrideHumanGoal({ newGoal, vetoOldGoals = true, confirmedByHuman = false, humanProofRef = '', humanProof = null } = {}) {
    return tx(() => { const bad = vetHuman('overrideHumanGoal', confirmedByHuman, humanProofRef, humanProof, humanPayloadDigest('overrideHumanGoal', { goal: newGoal, vetoOld: vetoOldGoals })); if (bad) return bad; const g = str(newGoal); if (!g) return { ok: false, error: 'BAD_GOAL' };
    state.activeGoal = g; state.activeGoalDigest = sha(g); state.sovereigntyVersion += 1; let vetoed = 0;
    if (vetoOldGoals !== false) for (const x of Object.values(state.grants)) if (x.goalDigest !== state.activeGoalDigest && x.revoked !== true) { x.revoked = true; x.revokedReason = 'GOAL_OVERRIDDEN'; state.revokedGrants = [...new Set([...state.revokedGrants, x.grantId])]; vetoed += 1; }
    return { ok: true, activeGoalDigest: state.activeGoalDigest, vetoed, sovereigntyVersion: state.sovereigntyVersion }; }, 'override_goal');
  }
  /** 纯只读回放：只用存下的输入重新计算裁决，绝不派工、不写盘。 */
  function replayRun(runId) {
    if (diskBad()) return CORRUPT; const r = state.runs.find((x) => x.runId === str(runId)); if (!r) return { ok: false, error: 'RUN_NOT_FOUND' };
    const { policy } = view();
    if (policy.version !== r.policyVersion) return { ok: true, replay: true, sideEffects: 0, comparable: false, consistent: false, reason: 'POLICY_VERSION_CHANGED', historicalPolicyVersion: r.policyVersion ?? null, currentPolicyVersion: policy.version, recomputedDecision: null, run: clone(r) };
    const au = obj(r.authoritySnapshot ?? r.input?.grant); const again = decideGovernanceAction({ ...clone(r.input), dispatchQueue: clone(r.queueSnapshot ?? []) }, r.policySnapshot ?? policy, r.input?.evidence, { ...au, revoked: au.revoked === true }, r.at, { expectedPolicyVersion: r.policyVersion });
    return { ok: true, replay: true, sideEffects: 0, comparable: true, reason: 'SAME_POLICY_VERSION', run: clone(r), recomputedDecision: again.decision, consistent: again.decision === r.decision.decision, initialDecision: r.decision.decision, finalDecision: finalOf(r), authoritySnapshot: clone(au) };
  }
  const status = () => (diskBad() ? CORRUPT : { ok: true, ...(({ policy }) => ({ maturity: policy.maturity, policyVersion: policy.version, honestStatusText: policy.honestStatusText }))(view()), takenOver: state.takenOver, takeover: clone(state.takeover), collectorErrors: clone(collectorErrors), queue: { total: state.dispatchQueue.length, queued: state.dispatchQueue.filter((x) => x.status === 'queued').length, frozen: state.dispatchQueue.filter((x) => x.status === 'frozen').length }, runs: state.runs.map((r) => ({ runId: r.runId, decision: r.decision.decision, at: r.at })).slice(-20) });
  return { recordHumanGovernanceEvent, learnUsagePersona, evidence, correctPreference, runCommander, takeover, issueHumanGrant, issueIrreversibleConfirmation, overrideHumanGoal, replayRun, status, readReport, persistReport, isCorrupt: () => corrupt };
}
