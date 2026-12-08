// 外部杂乱数据炼油厂 + 血统防火墙（纯核：只用 node:fs / node:path，零相对 import）。
// 流程：血统防火墙(拦 AI 二次转述) → 大包五查(不过关进隔离区) → 按主题键独立多源三角验证 → 信誉加权 + 时间半衰期保鲜。
import fs from 'node:fs';
import path from 'node:path';

export const ORIGIN_TIERS = Object.freeze({ physical_test: 0.95, official_doc: 0.90, human_primary: 0.80, community: 0.55, ai_generated: 0.0 });
export const LICENSE_TIERS = Object.freeze(['A_OPEN', 'B_SEMI', 'C_FINGERPRINT']);
const FIRST_HAND = Object.freeze(['physical_test', 'human_primary', 'official_doc']);
const LEVELS = Object.freeze(['low', 'mid', 'high']);
const QUARANTINE_CAP = 500;
// 实操/因果词：纯情绪吐槽不含这些词，也没有显式 when/action/result 三件套
const ACTIONABLE = /因为|所以|导致|造成|如果|则|必须|需要|应当|设置|使用|修复|升级|避免|because|therefore|cause|\bif\b|\bthen\b|should|must|\buse\b|\bset\b|fix|avoid|upgrade/i;

const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const round = (n) => Math.round(n * 100) / 100;
const safe = (s) => (/^(__proto__|constructor|prototype)$/.test(s) ? '~' + s : s); // 外部给的键不许污染原型
const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ');

export const createRefineryStore = () => ({ version: 1, refined: {}, quarantine: [], sources: {}, stats: { ingested: 0, promoted: 0, quarantined: 0, blockedAiCollapse: 0 } });

/** 缺文件 / 坏盘 / 结构不对 → 安全空仓；除 ENOENT 与 JSON 语法错以外的真异常（如无权限）照实上抛。 */
export function loadRefineryStore(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { if (e?.code === 'ENOENT') return createRefineryStore(); throw e; }
  let j;
  try { j = JSON.parse(raw); } catch (e) { if (e instanceof SyntaxError) return createRefineryStore(); throw e; }
  if (!isRec(j) || !isRec(j.refined) || !isRec(j.sources) || !Array.isArray(j.quarantine)) return createRefineryStore();
  const base = createRefineryStore();
  return { version: 1, refined: j.refined, quarantine: j.quarantine, sources: j.sources, stats: { ...base.stats, ...(isRec(j.stats) ? j.stats : {}) } };
}

/** 原子写盘：先写 tmp 再 renameSync 替换，半截写入不会留下坏文件。 */
export function saveRefineryStore(file, store) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 1), 'utf8');
  fs.renameSync(tmp, file);
  return { ok: true, file };
}

function ensureSource(store, sid) {
  const k = safe(sid);
  if (!Object.hasOwn(store.sources, k)) store.sources[k] = { hits: 0, misses: 0, reputation: 0.5, lastVerifiedAt: null };
  return store.sources[k];
}

/** 三角验证定级：冲突(有支持又有反例)=DISPUTED 上抛不平均；>=3 独立源或 physical_test=升格；否则 UNREPRODUCED(置信封顶 0.55)。 */
function judge(store, e) {
  const ids = Object.keys(e.tiers);
  if (e.counterExamples.length > 0 && ids.length > 0) {
    Object.assign(e, { status: 'DISPUTED', confidence: null, baseConfidence: null, uncertainty: 1, escalate: true });
    return;
  }
  const avgRep = ids.length ? ids.reduce((s, id) => s + ensureSource(store, id).reputation, 0) / ids.length : 0.5;
  const best = ids.reduce((m, id) => Math.max(m, e.tiers[id]), 0);
  const verified = ids.length >= 3 || e.physical;
  const c = Math.min(verified ? 0.99 : 0.55, (verified ? Math.max(best, 0.75) : Math.min(best, 0.55)) * (0.6 + 0.4 * avgRep));
  Object.assign(e, { status: verified ? 'TRIANGULATED_VERIFIED' : 'UNREPRODUCED', confidence: round(c), baseConfidence: round(c), uncertainty: round(1 - c), escalate: false });
}

export function refineExternalItem(store, item = {}) {
  if (!isRec(store) || !isRec(item)) throw new TypeError('refineExternalItem: store 与 item 必须是对象');
  const now = Number.isFinite(item.now) ? item.now : Date.now();
  store.stats.ingested++;
  const origin = str(item.origin);
  const endorse = (Array.isArray(item.endorsedBy) ? item.endorsedBy : []).filter((o) => FIRST_HAND.includes(o));
  // ① 血统防火墙：AI 二次转述没有一手背书，直接物理拦截，连隔离区都不进
  if (origin === 'ai_generated' && endorse.length === 0) {
    store.stats.blockedAiCollapse++;
    return { ok: false, verdict: 'BLOCKED_AI_COLLAPSE', reason: '禁止纯AI二次转述直接污染主世界模型' };
  }
  // ② 大包五查：证据指针 / 核心结论 / 适用边界 / 来源合法 / 非纯情绪
  const claim = str(item.claim); const sourceRef = str(item.sourceRef); const boundary = str(item.boundary);
  const failedChecks = [];
  if (!sourceRef) failedChecks.push('sourceRef');
  if (!claim) failedChecks.push('claim');
  if (!boundary) failedChecks.push('boundary');
  if (!Object.hasOwn(ORIGIN_TIERS, origin)) failedChecks.push('origin');
  // 反例本身就是"此结论不成立"的陈述，不要求带实操词；其余四查照旧
  if (item.counterExample !== true && ![item.when, item.action, item.result].every((x) => str(x)) && !ACTIONABLE.test(claim)) failedChecks.push('actionable');
  if (failedChecks.length) {
    store.quarantine.push({ verdict: 'QUARANTINED', failedChecks, sourceId: str(item.sourceId) || sourceRef, claim, sourceRef, origin, at: now });
    if (store.quarantine.length > QUARANTINE_CAP) store.quarantine.splice(0, store.quarantine.length - QUARANTINE_CAP);
    store.stats.quarantined++;
    return { ok: false, verdict: 'QUARANTINED', failedChecks };
  }
  // ③ 按主题键归并 + 独立 sourceId 三角验证
  const sid = safe(str(item.sourceId) || sourceRef);
  ensureSource(store, sid);
  const key = safe(norm(str(item.topicKey) || claim));
  const e = Object.hasOwn(store.refined, key) ? store.refined[key]
    : (store.refined[key] = { topicKey: key, claim, boundary, tiers: {}, counterExamples: [], fiberTags: [], level: 'mid', physical: false, license: 'C_FINGERPRINT', status: 'UNREPRODUCED', lastVerifiedAt: now });
  const prev = e.status;
  if (item.counterExample === true) {
    if (!e.counterExamples.some((c) => c.sourceId === sid)) e.counterExamples.push({ sourceId: sid, sourceRef, claim });
  } else {
    const tier = origin === 'ai_generated' ? Math.max(...endorse.map((o) => ORIGIN_TIERS[o])) : ORIGIN_TIERS[origin];
    e.tiers[sid] = Math.max(e.tiers[sid] ?? 0, tier);
    if (origin === 'physical_test') e.physical = true;
  }
  for (const t of Array.isArray(item.fiberTags) ? item.fiberTags : []) if (typeof t === 'string' && t && !e.fiberTags.includes(t)) e.fiberTags.push(t);
  if (LEVELS.includes(item.level)) e.level = item.level;
  if (LICENSE_TIERS.includes(item.license)) e.license = item.license;
  e.lastVerifiedAt = now;
  judge(store, e);
  if (e.status === 'TRIANGULATED_VERIFIED' && prev !== 'TRIANGULATED_VERIFIED') store.stats.promoted++;
  return { ok: true, verdict: e.status, key, status: e.status, confidence: e.confidence, uncertainty: e.uncertainty, independentSources: Object.keys(e.tiers).length, counterExamples: e.counterExamples.length, escalate: e.escalate };
}

/** 外部源信誉校准：命中升权、打脸重罚（miss 权重 2），并刷新该源所支撑条目的复核时间。 */
export function recordSourceOutcome(store, sourceId, { matchedReality, now = Date.now() } = {}) {
  if (typeof matchedReality !== 'boolean') throw new TypeError('recordSourceOutcome: matchedReality 必须是 boolean');
  const sid = safe(str(sourceId));
  if (!sid) throw new TypeError('recordSourceOutcome: sourceId 不能为空');
  const s = ensureSource(store, sid);
  if (matchedReality) s.hits++; else s.misses++;
  s.reputation = round((s.hits + 1) / (s.hits + 2 * s.misses + 2));
  s.lastVerifiedAt = now;
  for (const e of Object.values(store.refined)) if (Object.hasOwn(e.tiers, sid)) { e.lastVerifiedAt = now; judge(store, e); }
  return { ok: true, sourceId: sid, hits: s.hits, misses: s.misses, reputation: s.reputation };
}

/** 时间半衰期保鲜：置信按 0.5^(age/半衰期) 温和衰减(下限 0.25 倍)，超过一个半衰期的条目进 staleKeys 等重新核验。 */
export function applySourceDecay(store, { now = Date.now(), halfLifeMs = 30 * 86400_000 } = {}) {
  if (!(halfLifeMs > 0)) throw new RangeError('applySourceDecay: halfLifeMs 必须 > 0');
  const staleKeys = [];
  for (const [key, e] of Object.entries(store.refined)) {
    const age = Math.max(0, now - (Number.isFinite(e.lastVerifiedAt) ? e.lastVerifiedAt : now));
    if (age >= halfLifeMs) staleKeys.push(key);
    if (e.status !== 'DISPUTED' && Number.isFinite(e.baseConfidence)) e.uncertainty = round(1 - e.baseConfidence * Math.max(0.25, 0.5 ** (age / halfLifeMs)));
  }
  return { ok: true, staleKeys };
}

/** 纯只读摘要（API / MCP / UI 共用），不改传入的 store。 */
export function refinerySnapshot(store) {
  const refined = Object.entries(store.refined);
  const byStatus = { UNREPRODUCED: 0, TRIANGULATED_VERIFIED: 0, DISPUTED: 0 };
  for (const [, e] of refined) byStatus[e.status] = (byStatus[e.status] ?? 0) + 1;
  return {
    readOnly: true, version: store.version, stats: { ...store.stats }, byStatus,
    entries: refined.slice(0, 50).map(([key, e]) => ({ key, status: e.status, confidence: e.confidence, uncertainty: e.uncertainty, independentSources: Object.keys(e.tiers).length, counterExamples: e.counterExamples.length, level: e.level, fiberTags: [...e.fiberTags] })),
    quarantine: { count: store.quarantine.length, recent: store.quarantine.slice(-5).map((q) => ({ ...q })) },
    sources: Object.entries(store.sources).map(([sourceId, s]) => ({ sourceId, hits: s.hits, misses: s.misses, reputation: s.reputation })),
    originTiers: ORIGIN_TIERS, licenseTiers: LICENSE_TIERS,
  };
}
