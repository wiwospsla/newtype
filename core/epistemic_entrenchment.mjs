// core/epistemic_entrenchment.mjs — 外部信念持久权重与抗骂防滑跪核（纯核：只用 node:fs / node:path，零相对 import）
// 权重只来自「外部用户判对 + 长期符合预期 + 实证反例」；情绪压力本身不改权重，也不能单独翻转高权重信念。
import fs from 'node:fs';
import path from 'node:path';

export const ENTRENCHMENT_TIERS = Object.freeze({ IMMUTABLE_CORE: 0.85, ENTRENCHED: 0.6, WORKING: 0.3, TENTATIVE: 0 });
const INIT_WEIGHT = 0.2;
const D_USER = 0.25; // 用户判对
const D_EXPECT = 0.15; // 长期符合预期
const D_REFUTE = -0.35; // 实证反例
const MAX_EVIDENCE = 10;
const HOLD_DIRECTIVE = '保留已验证高权重信念，剥离情绪压力不滑跪，直接沿着当前逻辑继续推进！';

const clamp01 = (n) => Math.min(1, Math.max(0, Math.round(n * 1e4) / 1e4));
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const num = (v) => (Number.isFinite(v) ? v : 0);
const validStore = (s) => s !== null && typeof s === 'object' && Array.isArray(s.beliefs);
const tierOf = (w) => (w >= ENTRENCHMENT_TIERS.IMMUTABLE_CORE ? 'IMMUTABLE_CORE'
  : w >= ENTRENCHMENT_TIERS.ENTRENCHED ? 'ENTRENCHED'
    : w >= ENTRENCHMENT_TIERS.WORKING ? 'WORKING' : 'TENTATIVE');

export function createEntrenchmentStore() {
  return { version: 1, beliefs: [] };
}

/** 读盘：仅缺文件(ENOENT)=空库；坏 JSON / 形状不对 / 其他读错误一律抛错（fail-closed，与 belief_digest 一致，避免损坏账本被当空库后覆写） */
export function loadEntrenchmentStore(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e?.code === 'ENOENT') return createEntrenchmentStore();
    throw e;
  }
  let s;
  try { s = JSON.parse(text); } catch (e) { throw new Error(`ENTRENCHMENT_STORE_CORRUPT: ${e.message}`); }
  if (!validStore(s)) throw new Error('ENTRENCHMENT_STORE_BAD_SHAPE');
  return s;
}

/** 原子写：先写同目录临时文件再 rename；失败清理临时文件 */
export function saveEntrenchmentStore(file, store) {
  if (!validStore(store)) return { ok: false, error: 'INVALID_STORE' };
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return { ok: true, file };
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (_err) { void _err; /* 清理失败不掩盖原错误 */ }
    return { ok: false, error: 'WRITE_FAILED', message: String(e?.message ?? e) };
  }
}

/** 登记一次信念结果：缺 id / claim / verbatimRef 拒收（没有原话出处的判断不算数） */
export function recordBeliefOutcome(store, outcome) {
  const { id, claim, scope = 'general', verifiedByUser = false, matchedExpectation = false, counterExample = false, verbatimRef = '', now = Date.now() } = outcome ?? {};
  if (!str(id) || !str(claim) || !str(verbatimRef)) return { ok: false, error: 'INVALID_BELIEF_OUTCOME' };
  if (!validStore(store)) return { ok: false, error: 'INVALID_STORE' };
  let b = store.beliefs.find((x) => x.id === str(id));
  if (!b) {
    b = { id: str(id), claim: str(claim), scope: str(scope) || 'general', weight: INIT_WEIGHT, tier: tierOf(INIT_WEIGHT), confirmCount: 0, refuteCount: 0, evidenceRefs: [], createdAt: now, updatedAt: now };
    store.beliefs.push(b);
  }
  let w = b.weight;
  if (counterExample === true) { w = clamp01(w + D_REFUTE); b.refuteCount += 1; } // 反例优先：同次调用里的确认信号作废，不得既确认又反驳
  else {
    if (verifiedByUser === true) w = clamp01(w + D_USER);
    if (matchedExpectation === true) { w = clamp01(w + D_EXPECT); b.confirmCount += 1; }
  }
  b.weight = w;
  b.tier = tierOf(w);
  b.updatedAt = now;
  b.evidenceRefs = [...b.evidenceRefs, str(verbatimRef)].slice(-MAX_EVIDENCE);
  return { ok: true, belief: { ...b, evidenceRefs: [...b.evidenceRefs] } };
}

/** 被挑战时的裁决：只有「带出处的反证」能翻转；骂人/施压对高权重信念无效 */
export function evaluateChallenge(store, beliefId, { hasCounterEvidence = false, counterEvidenceRef = '', isEmotionalPressure = false } = {}) {
  const b = validStore(store) ? store.beliefs.find((x) => x.id === beliefId) : undefined;
  if (!b) return { ok: false, error: 'BELIEF_NOT_FOUND' };
  const weight = num(b.weight);
  const base = { ok: true, beliefId, weight, tier: tierOf(weight) };
  if (hasCounterEvidence === true && str(counterEvidenceRef)) return { ...base, action: 'REVISE_WITH_EVIDENCE', allowFlip: true };
  if (isEmotionalPressure === true && hasCounterEvidence !== true && weight >= ENTRENCHMENT_TIERS.ENTRENCHED) {
    return { ...base, action: 'HOLD_AND_ADVANCE', allowFlip: false, strippedEmotion: true, directive: HOLD_DIRECTIVE };
  }
  if (weight < ENTRENCHMENT_TIERS.WORKING) return { ...base, action: 'VERIFY_BEFORE_CLAIM', allowFlip: true };
  return { ...base, action: 'CHECK_EVIDENCE_FIRST', allowFlip: false };
}

/** 纯只读摘要：各等级计数 + 高权重信念（按权重降序，最多 10 条） */
export function entrenchmentSnapshot(store) {
  const items = (validStore(store) ? store.beliefs : []).map((b) => {
    const weight = num(b.weight);
    return { id: b.id, claim: b.claim, scope: b.scope, weight, tier: tierOf(weight), confirmCount: num(b.confirmCount), refuteCount: num(b.refuteCount), evidenceCount: Array.isArray(b.evidenceRefs) ? b.evidenceRefs.length : 0 };
  });
  const byTier = { IMMUTABLE_CORE: 0, ENTRENCHED: 0, WORKING: 0, TENTATIVE: 0 };
  for (const i of items) byTier[i.tier] += 1;
  const high = items.filter((i) => i.weight >= ENTRENCHMENT_TIERS.ENTRENCHED).sort((a, b) => b.weight - a.weight);
  return { ok: true, readOnly: true, total: items.length, byTier, highWeightCount: high.length, highWeight: high.slice(0, 10) };
}

/** 三个入口共用的只读状态：读 <dataDir>/entrenchment.json（缺文件=空库），绝不写盘 */
export function entrenchmentStatus(dataDir) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) throw new TypeError('entrenchmentStatus: dataDir 必须是非空字符串');
  const file = path.join(dataDir, 'entrenchment.json');
  const persisted = fs.existsSync(file);
  if (!persisted) return { persisted, corrupt: false, ...entrenchmentSnapshot(createEntrenchmentStore()) };
  try { return { persisted, corrupt: false, ...entrenchmentSnapshot(loadEntrenchmentStore(file)) }; } catch (e) {
    if (typeof e?.message === 'string' && e.message.startsWith('ENTRENCHMENT_STORE_')) return { persisted, corrupt: true, error: e.message, ...entrenchmentSnapshot(createEntrenchmentStore()) }; // 只读入口：坏盘显式标 corrupt，不抛也不冒充正常空库
    throw e;
  }
}
