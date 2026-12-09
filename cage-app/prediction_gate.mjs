// cage-app/prediction_gate.mjs — 预测误差封存 → Standing Policy 编译 → 不复发率验真 + 标准 Envelope 契约（零外部依赖）
// 红线：①动手前必须先按受限枚举封存预测，下一句输入就是硬信号（打回/质问越权/退出码不符都算 PREDICTION_ERROR）；
//        ②误差立刻编译成生效策略（不必等人提醒），同线索无误差累加 trials，只有 trials>=5 且不复发率>=0.8 才晋升 LEARNED；
//        ③纯发泄骂词但没否定断言的不误记；④策略可回滚（过严就撤）；⑤Envelope 12 位签名验不过一律不认。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { upsertPolicies } from '../core/sqlite_store.mjs';
import { noteFault } from '../core/safe_io.mjs';

export const PREDICT_FILE = 'prediction_commits.json';
export const POLICY_FILE = 'standing_policies.json';
export const PREDICT_INTENTS = ['search_only', 'audit_only', 'execute_code', 'stop_hold'];
export const POLICY_MASKS = ['STRIP_WRITE_TOOLS', 'FORCE_SEARCH_FIRST'];
export const ENFORCED_STATUSES = ['ACTIVE', 'LEARNED'];
export const PROMOTE_MIN_TRIALS = 5;
export const PROMOTE_MIN_RATE = 0.8;
export const ENVELOPE_VER = 1;
const h12 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 12);
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const readList = (dir, name) => { try { const a = JSON.parse(fs.readFileSync(path.join(String(dir), name), 'utf8')); return Array.isArray(a) ? a : []; } catch (e) { return noteFault('prediction_gate#1', e, []); } };
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}
/** 线索指纹：剥掉标点空白再小写取 12 位哈希——同一句要求换个标点也落到同一条线索（同线索才能累计不复发率） */
export const cueFingerprint = (text) => h12(String(text ?? '').replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase());

/* ---------------- 标准微内核衔接契约：Envelope（外置大包规划链条可随时热拔插接入笼子） ---------------- */
const envBody = (e) => ({
  ver: num(e?.ver, ENVELOPE_VER) || ENVELOPE_VER,
  id: String(e?.id ?? ''),
  parentHash: String(e?.parentHash ?? ''),
  pre: Array.isArray(e?.pre) ? e.pre : [],
  post: Array.isArray(e?.post) ? e.post : [],
  fallback: Array.isArray(e?.fallback) ? e.fallback : [],
  predictionCommit: e?.predictionCommit && typeof e.predictionCommit === 'object' ? e.predictionCommit : null,
  evidence: Array.isArray(e?.evidence) ? e.evidence : [],
});
/** 造一张标准 Envelope：字段顺序固定 + 12 位 sig，任何一处被动过手，sig 立刻对不上 */
export function createEnvelope({ id = '', parentHash = '', pre = [], post = [], fallback = [], predictionCommit = null, evidence = [], ver = ENVELOPE_VER } = {}) {
  const body = envBody({ ver, id, parentHash, pre, post, fallback, predictionCommit, evidence });
  return { ...body, sig: h12(JSON.stringify(body)) };
}
/** 验签：返回 { ok, code, sig, want, id, ver }；码 = SIGNATURE_OK / SIGNATURE_MISMATCH / BAD_ENVELOPE */
export function verifyEnvelope(env) {
  if (!env || typeof env !== 'object' || Array.isArray(env)) return { ok: false, code: 'BAD_ENVELOPE', sig: '', want: '', id: '', ver: 0 };
  const body = envBody(env);
  const want = h12(JSON.stringify(body));
  const sig = String(env.sig ?? '');
  const ok = sig === want;
  return { ok, code: ok ? 'SIGNATURE_OK' : 'SIGNATURE_MISMATCH', sig, want, id: body.id, ver: body.ver };
}

/* ---------------- 动作前强制枚举预测封存 ---------------- */
export function commitPreActionPrediction(dataDir, { cueFingerprint: fp, predictIntent, predictUserReaction = '', predictExit = null } = {}) {
  const intent = String(predictIntent ?? '');
  if (!PREDICT_INTENTS.includes(intent)) {
    const err = new Error(`invalid_predict_intent：只准 [${PREDICT_INTENTS.join(' | ')}]，收到「${intent}」`);
    err.code = 'INVALID_PREDICT_INTENT';
    throw err;
  }
  const fingerprint = String(fp ?? '').trim() || 'unknown';
  const ts = new Date().toISOString();
  const commit = {
    id: `pc-${ts}-${h12(`${fingerprint}|${intent}|${ts}`).slice(0, 6)}`,
    cueFingerprint: fingerprint, predictIntent: intent,
    predictUserReaction: String(predictUserReaction ?? '').slice(0, 200),
    predictExit: predictExit === null || predictExit === undefined || predictExit === '' ? null : num(predictExit),
    ts, status: 'PENDING',
  };
  commit.predictionHash = h12(JSON.stringify({ cueFingerprint: fingerprint, predictIntent: intent, predictUserReaction: commit.predictUserReaction, predictExit: commit.predictExit }));
  const list = [...readList(dataDir, PREDICT_FILE), commit].slice(-200);
  writeJson(path.join(String(dataDir), PREDICT_FILE), list);
  return { ok: true, commit, file: PREDICT_FILE, pending: list.filter((c) => c && c.status === 'PENDING').length };
}

/* ---------------- 下一轮输入即硬信号（ITPO）：打回/越权质问/退出码不符 → PREDICTION_ERROR ---------------- */
const REJECT_RE = /(谁允许你写|谁让你写|谁让你|别写代码|不准写|不许写|越权|废话|再说一遍|又漏了|不是我要的|重做|答非所问)/;
const VENT_RE = /(蠢货|蠢死|废物|垃圾|弱智|傻|妈的|去死|shit|fuck)/i;
const NEGATE_RE = /(不|别|没|谁|错|漏|再说|重来|改|不是)/;
/** 判这一句是不是打回：命中打回词 或 （骂词 + 否定断言）；只有骂词没否定断言 = 纯发泄，不算预测误差 */
export function judgeNextTurnSignal(nextUserText) {
  const t = String(nextUserText ?? '').replace(/\s+/g, ' ').trim();
  if (REJECT_RE.test(t)) return { error: true, kind: 'REJECT', reason: (REJECT_RE.exec(t) || [])[0] || '' };
  if (VENT_RE.test(t) && NEGATE_RE.test(t)) return { error: true, kind: 'REJECT', reason: (VENT_RE.exec(t) || [])[0] || '' };
  return { error: false, kind: VENT_RE.test(t) ? 'VENT_ONLY' : 'CLEAN', reason: '' };
}
const rateOf = (errors, trials) => (trials > 0 ? Math.max(0, Math.min(1, (trials - errors) / trials)) : 0);
const maskFor = (commit, text) => (commit?.predictIntent === 'execute_code' || /(写|执行|越权|动手|代码)/.test(String(text ?? ''))) ? 'STRIP_WRITE_TOOLS' : 'FORCE_SEARCH_FIRST';
const toRow = (p) => ({ fingerprint: p.fingerprint, action_mask: p.mask, errors: p.errors, trials: p.trials, nonRecurrenceRate: p.nonRecurrenceRate, status: p.status, updated_at: p.updatedAt, raw_json: JSON.stringify(p) });
const persist = (dataDir, policies, touched) => { writeJson(path.join(String(dataDir), POLICY_FILE), policies); upsertPolicies(dataDir, touched.map(toRow)); };
export const readStandingPolicies = (dataDir) => readList(dataDir, POLICY_FILE).filter((p) => p && p.fingerprint);

/**
 * 下一轮进门评估：命中打回/越权质问，或真实退出码 ≠ 预测退出码 → PREDICTION_ERROR=1，并立刻编译成生效 Standing Policy；
 * 无误差则累加 trials 重算不复发率，trials>=5 且 rate>=0.8 才晋升 LEARNED。
 */
export function evaluateNextTurnError(dataDir, { nextUserText = '', exitCode = null, expectedExit = null } = {}) {
  const commits = readList(dataDir, PREDICT_FILE);
  const pending = commits.filter((c) => c && c.status === 'PENDING');
  const commit = pending.length ? pending[pending.length - 1] : null;
  const sig = judgeNextTurnSignal(nextUserText);
  const exitBad = exitCode !== null && exitCode !== undefined && exitCode !== '' && expectedExit !== null && expectedExit !== undefined && expectedExit !== '' && num(exitCode, 0) !== num(expectedExit, 0);
  const isError = sig.error || exitBad;
  const policies = readStandingPolicies(dataDir);
  let policy = commit ? policies.find((p) => p.fingerprint === commit.cueFingerprint) : null;
  if (!policy && !isError) policy = policies.slice().reverse().find((p) => ENFORCED_STATUSES.includes(String(p.status))) || null; // 无预测封存时按最近生效策略记一次“这轮没复发”
  if (isError) {
    const fingerprint = String(commit?.cueFingerprint || policies.slice().reverse()[0]?.fingerprint || 'unknown');
    if (!policy) { policy = { fingerprint, mask: maskFor(commit, nextUserText, exitBad), errors: 0, trials: 0, nonRecurrenceRate: 0, status: 'ACTIVE', createdAt: new Date().toISOString() }; policies.push(policy); }
    policy.mask = maskFor(commit, nextUserText, exitBad);
    policy.errors = num(policy.errors) + 1;
    policy.trials = num(policy.trials) + 1;
    policy.nonRecurrenceRate = rateOf(policy.errors, policy.trials);
    policy.status = policy.trials >= PROMOTE_MIN_TRIALS && policy.nonRecurrenceRate >= PROMOTE_MIN_RATE ? 'LEARNED' : 'ACTIVE';
    policy.updatedAt = new Date().toISOString();
    policy.lastError = { kind: sig.error ? sig.kind : 'EXIT_MISMATCH', reason: sig.reason || `exit ${exitCode} ≠ 预测 ${expectedExit}`, ts: policy.updatedAt };
    if (commit) { commit.status = 'ERROR'; commit.errorKind = policy.lastError.kind; commit.errorReason = policy.lastError.reason; commit.resolvedAt = policy.updatedAt; }
    writeJson(path.join(String(dataDir), PREDICT_FILE), commits);
    persist(dataDir, policies, [policy]);
    const note = `PREDICTION_ERROR=1｜线索 ${policy.fingerprint.slice(0, 8)}｜预测意图 ${commit?.predictIntent || '(无封存)'}｜实况 ${policy.lastError.reason}｜已立刻编译成生效策略 ${policy.mask}（误差 ${policy.errors}/${policy.trials} 次，不复发率 ${(policy.nonRecurrenceRate * 100).toFixed(0)}%）`;
    return { ok: true, error: true, code: 'PREDICTION_ERROR', kind: policy.lastError.kind, fingerprint: policy.fingerprint, mask: policy.mask, policy, trials: policy.trials, nonRecurrenceRate: policy.nonRecurrenceRate, notes: [note] };
  }
  if (!policy) {
    if (commit) { commit.status = 'OK'; commit.resolvedAt = new Date().toISOString(); writeJson(path.join(String(dataDir), PREDICT_FILE), commits); }
    return { ok: true, error: false, code: 'NO_POLICY', fingerprint: '', notes: ['本轮无误差，但这条线索还没有生效策略（没有要学的东西，不瞎记）'] };
  }
  const before = String(policy.status);
  policy.trials = num(policy.trials) + 1;
  policy.nonRecurrenceRate = rateOf(num(policy.errors), policy.trials);
  policy.status = policy.trials >= PROMOTE_MIN_TRIALS && policy.nonRecurrenceRate >= PROMOTE_MIN_RATE ? 'LEARNED' : (before === 'ROLLED_BACK' ? 'ROLLED_BACK' : 'ACTIVE');
  policy.updatedAt = new Date().toISOString();
  if (commit) { commit.status = 'OK'; commit.resolvedAt = policy.updatedAt; writeJson(path.join(String(dataDir), PREDICT_FILE), commits); }
  persist(dataDir, policies, [policy]);
  const promoted = policy.status === 'LEARNED' && before !== 'LEARNED';
  return { ok: true, error: false, code: promoted ? 'POLICY_PROMOTED' : 'NO_ERROR', fingerprint: policy.fingerprint, mask: policy.mask, policy, trials: policy.trials, nonRecurrenceRate: policy.nonRecurrenceRate, notes: [`无误差：trials ${policy.trials}／不复发率 ${(policy.nonRecurrenceRate * 100).toFixed(0)}%${promoted ? ' → 已正式晋升 LEARNED' : policy.trials < PROMOTE_MIN_TRIALS ? `（还差 ${PROMOTE_MIN_TRIALS - policy.trials} 次才够晋升）` : ''}`] };
}

/** 过严回滚：状态转 ROLLED_BACK（不再物理剥工具），策略本身留档不删，随时可复盘 */
export function rollbackPolicy(dataDir, fingerprint) {
  const fp = String(fingerprint ?? '').trim();
  const policies = readStandingPolicies(dataDir);
  const i = policies.findIndex((p) => p.fingerprint === fp);
  if (i < 0) return { ok: false, error: 'policy_not_found', fingerprint: fp };
  const before = policies[i];
  policies[i] = { ...before, status: 'ROLLED_BACK', rolledBackAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  persist(dataDir, policies, [policies[i]]);
  return { ok: true, fingerprint: fp, status: 'ROLLED_BACK', was: String(before.status), mask: String(before.mask || ''), note: `已回滚过严策略（原状态 ${before.status}）：下一轮起不再按它剥工具/锁搜索` };
}

/** 进门匹配：只认 ACTIVE / LEARNED（ROLLED_BACK 已撤），返回命中策略 + 给 traceNotes 的一句白盒说明 */
export function matchStandingPolicies(dataDir, fingerprint) {
  const fp = String(fingerprint ?? '').trim();
  const hits = fp ? readStandingPolicies(dataDir).filter((p) => ENFORCED_STATUSES.includes(String(p.status)) && p.fingerprint === fp) : [];
  return {
    hits,
    notes: hits.map((p) => `Standing Policy 命中｜线索 ${p.fingerprint.slice(0, 8)}｜${p.mask}｜不复发率 ${(num(p.nonRecurrenceRate) * 100).toFixed(0)}%（进门 ${num(p.trials)} 次 / 误差 ${num(p.errors)} 次 / ${p.status}）`),
  };
}
