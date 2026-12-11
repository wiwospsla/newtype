// core/sheaf_glue.mjs — 大包《L1 胶合层 / 泡理论 v2》（零依赖 · 独立完整）
//
// 核心铁律：
//   1. 独立分散又完整 = 局部截面 + 限制映射 + 重叠处胶合条件；冲突一律上抛，绝不自动平均和稀泥！
//   2. 泡 = 计算时的一次自指姿态（局部截面），不是持久节点；跃迁 = 换 chart（坐标系），不是移动；
//      旧坐标作废、新坐标生效，但对象是同一个 -> objectId 必须保持不变，靠 recordTransition 留痕。
//   3. 曲率 = 胶合阻碍的度量。胶合不上不许平均，只能靠显式「桥联络」一段段走；
//      桥是"额外数据"，因此桥必须自带可验签章 —— 空口 bridge 一律 BRIDGE_UNTRUSTED（Fail-Closed）。
//
// 兼容：createLocalSection / restrictSection / checkGlue / recordSection / querySectionsByScope 签名不变
// 新增：recordTransition / listTransitions / signBridge / verifyBridge / applyBridge / checkGlueWithBridges
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { verifyEvidence, signEvidence, signWithKey, PROVENANCE } from './verified_seal.mjs';

export const SECTIONS_FILE = 'sheaf_sections.json';
export const TRANSITIONS_FILE = 'sheaf_transitions.json';

const norm = (s) => String(s ?? '').trim().toLowerCase();
const hash8 = (o) => crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 8);
const asArray = (v) => (Array.isArray(v) ? v : []);

function readJson(file, fb) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fb; } }
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** 定义一次计算的开集（scope：对象/维度/时间窗）+ 局部截面（values） */
export function createLocalSection(_o = {}) { const { id = '', scope = [], values = {}, source = 'bubble', chart = 'default', objectId = '' } = _o ?? {};
  const openSet = [...new Set((Array.isArray(scope) ? scope : Object.keys(values || {})).map(norm).filter(Boolean))].sort();
  const cleanVals = {};
  for (const k of openSet) if (values && Object.prototype.hasOwnProperty.call(values, k)) cleanVals[k] = values[k];
  const oid = String(objectId || `obj-${hash8({ openSet, cleanVals })}`);
  return {
    id: id || `sec-${hash8({ openSet, cleanVals, chart })}`,
    objectId: oid,
    chart: String(chart),
    source: String(source),
    scope: openSet,
    values: cleanVals,
    ts: new Date().toISOString(),
  };
}

/** 限制映射（restriction）：只把对目标开集有用的那片投过去，不泄露全局态 */
export function restrictSection(section, targetScope = []) {
  const want = new Set((Array.isArray(targetScope) ? targetScope : []).map(norm).filter(Boolean));
  const overlap = (section?.scope || []).map(norm).filter((k) => want.has(k));
  const restricted = {};
  for (const k of overlap) {
    if (section?.values && Object.prototype.hasOwnProperty.call(section.values, k)) restricted[k] = section.values[k];
    else {
      const srcKey = (section?.scope || []).find((s) => norm(s) === k);
      if (srcKey && section?.values && Object.prototype.hasOwnProperty.call(section.values, srcKey)) restricted[k] = section.values[srcKey];
    }
  }
  return { from: section?.id || '', objectId: section?.objectId || '', chart: section?.chart || 'default', scope: overlap, values: restricted };
}

// ── 跃迁（transition）：换坐标系，不换对象 ──────────────────────────────────
/**
 * 记录一次跃迁：section 从 section.chart 换到 toChart。
 * - 对象同一性必须保持：新旧截面 objectId 一致，否则直接抛错（那是"移动"，不是"跃迁"）
 * - 旧坐标作废、新坐标生效：新截面用 toChart 坐标系重标 scope/values（chartMap 可做坐标变换）
 * - 可留痕可重放：写 sheaf_transitions.json（同 id 幂等覆盖，保留最近 500 条）
 */
export function recordTransition(dataDir, { section, toChart = '', chartMap = null, scope = null, values = null, reason = '' } = {}) {
  if (!section || typeof section !== 'object') throw new Error('recordTransition: 缺少 section');
  const fromChart = String(section.chart || 'default');
  const target = String(toChart || '');
  if (!target) throw new Error('recordTransition: 缺少 toChart');
  const objectId = String(section.objectId || section.id || '');
  const mapped = typeof chartMap === 'function' ? (chartMap(section) || {}) : (chartMap && typeof chartMap === 'object' ? chartMap : {});
  const nextSection = createLocalSection({
    id: String(mapped.id || `${section.id}@${target}`),
    objectId, // ★ 同一对象，跃迁不许换身份
    chart: target,
    source: mapped.source || section.source || 'bubble',
    scope: [...new Set(asArray(scope ?? mapped.scope ?? section.scope).map(norm).filter(Boolean))].sort(),
    values: values ?? mapped.values ?? section.values ?? {},
  });
  if (String(nextSection.objectId) !== objectId) throw new Error('recordTransition: 跃迁不得更换对象同一性');
  const rec = {
    id: `tr-${hash8({ objectId, fromChart, target, scope: nextSection.scope })}`,
    objectId,
    from: { sectionId: section.id, chart: fromChart, scope: asArray(section.scope), values: section.values || {} },
    to: { sectionId: nextSection.id, chart: target, scope: nextSection.scope, values: nextSection.values },
    sameIdentity: true,
    reason: String(reason),
    ts: new Date().toISOString(),
  };
  if (dataDir) {
    const file = path.join(String(dataDir), TRANSITIONS_FILE);
    const list = asArray(readJson(file, []));
    writeJson(file, [...list.filter((x) => x.id !== rec.id), rec].slice(-500));
  }
  return { ...rec, section: nextSection };
}

export function listTransitions(dataDir, { objectId = '' } = {}) {
  const list = asArray(readJson(path.join(String(dataDir), TRANSITIONS_FILE), []));
  return objectId ? list.filter((t) => t.objectId === String(objectId)) : list;
}

// ── 桥联络（bridge）：胶合不上的地方，只能靠显式数据一段段走 ────────────────
/**
 * 签发一枚桥（额外数据 = 必须有可验证的来源）。
 * 桥声明：在键 key 上，A 侧值 leftValue 与 B 侧值 rightValue 之间成立 relation（默认 equivalence）。
 * 桥内容用 Ed25519 签章封存；手写一份无签章的 bridge 过不了 applyBridge。
 */
export function signBridge(dataDir, { from = '', to = '', key = '', leftValue = null, rightValue = null, relation = 'equivalence', note = '' } = {}, keyPair = null) {
  const body = {
    from: String(from),
    to: String(to),
    key: norm(key),
    left: leftValue ?? null,
    right: rightValue ?? null,
    relation: String(relation || 'equivalence'),
    note: String(note || ''),
  };
  if (!body.key) throw new Error('signBridge: 缺少 key');
  const doc = JSON.stringify(body);
  const opts = { claim: doc, docId: `bridge:${body.from}->${body.to}:${body.key}`, docContent: doc, span: [0, doc.length], provenance: PROVENANCE.USER_LOCAL };
  const sealed = keyPair ? signWithKey(keyPair, opts) : signEvidence(dataDir, opts);
  return {
    id: `br-${hash8({ body, sig: sealed.evidence.sig })}`,
    from: body.from,
    to: body.to,
    key: body.key,
    leftValue: body.left,
    rightValue: body.right,
    relation: body.relation,
    note: body.note,
    signed_at: sealed.evidence.signed_at,
    signer: sealed.evidence.signer,
    provenance: PROVENANCE.USER_LOCAL,
    sig: sealed.evidence.sig,
    doc,
    doc_sha256: sealed.evidence.doc_sha256,
    claim_hash: sealed.claim_hash,
  };
}

/** 校验一枚桥：必须自带有效签章 + 内容哈希一致 + 声明与签名内容逐字相符，否则 BRIDGE_UNTRUSTED */
export function verifyBridge(dataDir, bridge) {
  if (!bridge || typeof bridge !== 'object') return { ok: false, status: 'RED', reason: 'missing_bridge' };
  if (!bridge.doc || !bridge.sig || !bridge.signer) return { ok: false, status: 'RED', reason: 'bridge_without_signature' };
  const record = {
    claim_hash: bridge.claim_hash,
    provenance: PROVENANCE.USER_LOCAL,
    evidence: {
      doc_id: `bridge:${bridge.from}->${bridge.to}:${norm(bridge.key)}`,
      doc_sha256: bridge.doc_sha256,
      span: [0, String(bridge.doc).length],
      signer: bridge.signer,
      signed_at: bridge.signed_at,
      provenance: PROVENANCE.USER_LOCAL,
      sig: bridge.sig,
    },
  };
  const v = verifyEvidence(dataDir, record, { actualClaim: bridge.doc, actualDocContent: bridge.doc });
  if (v.status !== 'GREEN') return { ok: false, status: 'RED', reason: `bridge_untrusted:${v.reason}`, detail: v };
  let parsed;
  try { parsed = JSON.parse(bridge.doc); } catch { return { ok: false, status: 'RED', reason: 'bridge_doc_corrupt' }; }
  const mismatch =
    norm(parsed.key) !== norm(bridge.key) ||
    String(parsed.from) !== String(bridge.from) ||
    String(parsed.to) !== String(bridge.to) ||
    JSON.stringify(parsed.left) !== JSON.stringify(bridge.leftValue ?? null) ||
    JSON.stringify(parsed.right) !== JSON.stringify(bridge.rightValue ?? null);
  if (mismatch) return { ok: false, status: 'RED', reason: 'bridge_declaration_mismatch' };
  return { ok: true, status: 'GREEN', reason: 'bridge_verified', signer: bridge.signer };
}

/**
 * 桥联络：把桥应用到一组截面上，打通"无重叠 / 有曲率"的胶合。
 * - 桥未验签 -> BRIDGE_UNTRUSTED，整批不放行（Fail-Closed）
 * - 桥只做"等价声明"，绝不改写任何一侧的值、绝不平均：冲突键装上桥后如实标注双方原始值
 * - 假桥（不覆盖冲突双方值，或两侧值相同 = 什么都没打通）-> 不放行
 * 返回 { verdict:'BRIDGED'|'CONFLICT'|'BRIDGE_UNTRUSTED'|'CONSISTENT', bridged, bridgesApplied[], conflicts[], globalSection, curvature }
 */
export function applyBridge(sections = [], bridges = [], { dataDir = '', verify = true } = {}) {
  const list = asArray(sections).filter((s) => s && typeof s === 'object');
  const rejected = [];
  const accepted = [];
  for (const b of asArray(bridges).filter(Boolean)) {
    const v = verify ? verifyBridge(dataDir, b) : { ok: true, status: 'GREEN', reason: 'verify_skipped' };
    if (!v.ok) rejected.push({ bridgeId: b.id || '', key: b.key || '', reason: v.reason });
    else accepted.push(b);
  }
  if (rejected.length) {
    return {
      verdict: 'BRIDGE_UNTRUSTED', bridged: false, bridgesApplied: [], rejectedBridges: rejected,
      conflicts: [], overlapKeys: [], curvature: 1, globalSection: null,
      reason: 'bridge_must_be_signed_by_trusted_key',
    };
  }
  const base = checkGlue(list);
  if (base.verdict === 'CONSISTENT') {
    return { ...base, bridged: false, bridgesApplied: [], rejectedBridges: [] };
  }
  if (base.verdict === 'UNCERTAIN') {
    // 无重叠：桥是唯一通路，桥把两侧值分别保留（绝不合并成一个值）
    const explained = {};
    const knownKeys = new Set();
    for (const s of list) {
      for (const k of asArray(s.scope)) knownKeys.add(norm(k));
      for (const k of Object.keys(s.values && typeof s.values === 'object' ? s.values : {})) knownKeys.add(norm(k));
    }
    const effective = accepted.filter((b) => knownKeys.has(norm(b.key)));
    for (const b of effective) explained[norm(b.key)] = { a: b.leftValue ?? null, b: b.rightValue ?? null, relation: b.relation };
    if (!effective.length) {
      return { verdict: 'UNCERTAIN', bridged: false, bridgesApplied: [], rejectedBridges: [], conflicts: [], overlapKeys: [], curvature: 1, globalSection: null, reason: accepted.length ? 'bridge_key_outside_scopes' : 'disjoint_scopes_need_bridge' };
    }
    return {
      verdict: 'BRIDGED', bridged: true,
      bridgesApplied: effective.map((b) => ({ bridgeId: b.id || `br:${b.from}->${b.to}:${b.key}`, key: b.key, relation: b.relation })),
      rejectedBridges: [], conflicts: [], overlapKeys: [], curvature: 0, globalSection: explained,
      reason: 'disjoint_scopes_bridged_by_explicit_data',
    };
  }
  // 有曲率（CONFLICT）：逐键用桥解释差异，桥必须真的覆盖冲突双方
  const used = [];
  const remaining = [];
  const explained = {};
  for (const c of base.conflicts || []) {
    const b = accepted.find((x) => norm(x.key) === norm(c.key));
    if (!b) { remaining.push(c); continue; }
    const sides = new Set(c.claims.map((cl) => JSON.stringify(cl.value)));
    const declLeft = JSON.stringify(b.leftValue ?? null);
    const declRight = JSON.stringify(b.rightValue ?? null);
    const covers = declLeft !== declRight && [...sides].every((s) => s === declLeft || s === declRight);
    if (!covers) { remaining.push({ ...c, reason: 'bridge_does_not_cover_conflicting_values' }); continue; }
    used.push({ bridgeId: b.id || `br:${b.from}->${b.to}:${b.key}`, key: c.key, relation: b.relation || 'equivalence', claims: c.claims });
    explained[norm(c.key)] = { a: b.leftValue ?? null, b: b.rightValue ?? null, relation: b.relation || 'equivalence' };
  }
  if (remaining.length) {
    return {
      verdict: 'CONFLICT', bridged: used.length > 0, bridgesApplied: used, rejectedBridges: [],
      conflicts: remaining, overlapKeys: base.overlapKeys, curvature: base.curvature, globalSection: null,
      reason: 'conflict_not_covered_by_bridge',
    };
  }
  return {
    verdict: 'BRIDGED', bridged: true, bridgesApplied: used, rejectedBridges: [],
    conflicts: [], overlapKeys: base.overlapKeys, curvature: 0, globalSection: explained,
    reason: 'curvature_resolved_by_explicit_bridge_data',
  };
}

/** checkGlue + 桥一步到位（旧 checkGlue 行为完全不变，这里是它的扩展包） */
export function checkGlueWithBridges(sections = [], bridges = [], opts = {}) {
  const base = checkGlue(sections);
  if (base.verdict === 'CONSISTENT') return { ...base, bridged: false, bridgesApplied: [] };
  return applyBridge(sections, bridges, { ...opts, verify: true }); // 禁止透传 verify:false 后门
}

// ── 胶合检查器（核心，语义与旧版逐字兼容） ──────────────────────────────────
/**
 * 返回：{ verdict: 'CONSISTENT' | 'CONFLICT' | 'UNCERTAIN', curvature, overlapKeys, conflicts[], globalSection }
 * - 重叠处值不同 => CONFLICT（上抛冲突列表，绝不平均！curvature = 冲突键数 / 重叠键数）
 * - 无任何重叠且多于1个截面 => UNCERTAIN（缺桥联络，无法直接胶合）
 * - 重叠处全部一致 => CONSISTENT（curvature = 0，成功胶合出全局截面）
 */
export function checkGlue(sections = []) {
  const list = asArray(sections).filter((s) => s && typeof s === 'object');
  if (!list.length) return { verdict: 'UNCERTAIN', curvature: 1, overlapKeys: [], conflicts: [], globalSection: {} };
  const keyOwners = new Map();
  for (const sec of list) {
    const keys = (sec.scope && sec.scope.length ? sec.scope : Object.keys(sec.values || {}));
    for (const k of keys) {
      const nk = norm(k);
      if (!nk) continue;
      let value;
      if (sec.values && Object.prototype.hasOwnProperty.call(sec.values, nk)) value = sec.values[nk];
      else if (sec.values && Object.prototype.hasOwnProperty.call(sec.values, k)) value = sec.values[k];
      const arr = keyOwners.get(nk) || [];
      arr.push({ id: sec.id, source: sec.source, chart: sec.chart, objectId: sec.objectId, value });
      keyOwners.set(nk, arr);
    }
  }
  const overlapKeys = [];
  const conflicts = [];
  const globalSection = {};
  for (const [k, entries] of keyOwners.entries()) {
    const defined = entries.filter((e) => e.value !== undefined);
    if (entries.length >= 2) overlapKeys.push(k);
    if (!defined.length) continue;
    const uniq = new Map();
    for (const e of defined) {
      const sig = JSON.stringify(e.value);
      if (!uniq.has(sig)) uniq.set(sig, e);
    }
    if (uniq.size > 1) {
      conflicts.push({ key: k, claims: [...uniq.values()] }); // ★ 冲突绝不平均，上抛原始主张
    } else {
      globalSection[k] = defined[0].value;
    }
  }
  if (conflicts.length > 0) {
    const curvature = Number((conflicts.length / Math.max(1, overlapKeys.length)).toFixed(3));
    return { verdict: 'CONFLICT', curvature, overlapKeys, conflicts, globalSection: null };
  }
  if (list.length >= 2 && overlapKeys.length === 0) {
    return { verdict: 'UNCERTAIN', curvature: 1, overlapKeys: [], conflicts: [], globalSection: null, reason: 'disjoint_scopes_need_bridge' };
  }
  return { verdict: 'CONSISTENT', curvature: 0, overlapKeys, conflicts: [], globalSection };
}

/** 截面账本：按开集保存与检索局部截面（同 id 覆盖，保留最近 200 条） */
export function recordSection(dataDir, section) {
  const file = path.join(String(dataDir), SECTIONS_FILE);
  const list = asArray(readJson(file, []));
  const next = [...list.filter((x) => x.id !== section.id), section].slice(-200);
  writeJson(file, next);
  return section;
}

export function querySectionsByScope(dataDir, targetScope = []) {
  const list = asArray(readJson(path.join(String(dataDir), SECTIONS_FILE), []));
  const want = new Set(asArray(targetScope).map(norm).filter(Boolean));
  return list.filter((s) => asArray(s.scope).some((k) => want.has(norm(k))));
}
