// core/blueprint_reconciler.mjs — 总设计师白模 + 工程师一键对撞定位 + 灵活监控员动态配额与失速跃迁（纯计算，零 import，不写盘）
// 六个闭式函数（后两个 = 流动传感 / 见微知著：propagateLockRipple 锁链波及、formatFlowDashboard 一行 4D 仪表盘）：
//   createDesiredBlueprint     规范化应然白模（实体去重 + 跨膜锁链去重，至少 1 个实体）
//   reconcileActualToDesired   应然 vs 实然互斥穷尽对撞：c + d + m = N；D = (m + 0.5d + o) / (N + 1 + o) ∈ [0,1)，任一类错误增加都严格增分且永不饱和
//   updateEntityWithMass       有界饱和结合能质量：M = 1 + e/(1+e) + l/(2(1+l)) ∈ [1,2.5)；x' = clamp(x + (y-x)/M, 0, 1)，每步误差收缩 <= 3/5
//   evaluateSupervisorQuota    监控员：INIT / CONVERGED / FIXED_POINT / OSCILLATION_CYCLE / REGRESSING / STALL_LOW_PROGRESS / PROGRESSING / SLOW_STEP + 动态整数配额 + 速度 v / 加速度 accel / 接触时间 tau

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const nonNegInt = (v) => Math.max(0, Math.floor(num(v, 0)));
const r6 = (x) => Math.round(x * 1e6) / 1e6; // 流动量保留 6 位小数，消除 0.6-0.4 之类的浮点毛刺
const fmt = (x) => (x == null || !Number.isFinite(Number(x)) ? 'NA' : String(Number(Number(x).toFixed(3))));
const idOf = (x) => String(x !== null && typeof x === 'object' ? (x.id ?? '') : (x ?? '')).trim();
const isLocated = (s) => (typeof s === 'string' && s.trim() !== '') || (s !== null && typeof s === 'object' && !Array.isArray(s) && Object.keys(s).length > 0);

/** 规范化应然白模：实体按 id 去重（首个胜出），锁链按 from|to|kind 去重；无实体 → EMPTY_BLUEPRINT */
export function createDesiredBlueprint(_o = {}) { const { id = 'bp', goal = '', entities = [], locks = [] } = _o ?? {};
  const seen = new Set(); const ents = [];
  for (const raw of Array.isArray(entities) ? entities : []) {
    const eid = idOf(raw);
    if (!eid || seen.has(eid)) continue;
    seen.add(eid);
    const o = raw !== null && typeof raw === 'object' ? raw : {};
    ents.push({ id: eid, kind: String(o.kind ?? 'file'), targetLod: num(o.targetLod ?? 300, 300), reqRef: String(o.reqRef ?? ''), coords: o.coords ?? null });
  }
  if (ents.length === 0) return { ok: false, error: 'EMPTY_BLUEPRINT' };
  const lkSeen = new Set(); const lks = [];
  for (const l of Array.isArray(locks) ? locks : []) {
    const from = String(l?.from ?? '').trim(); const to = String(l?.to ?? '').trim(); const kind = String(l?.kind ?? 'depends');
    const key = `${from}\u0000${to}\u0000${kind}`;
    if (!from || !to || lkSeen.has(key)) continue;
    lkSeen.add(key); lks.push({ from, to, kind });
  }
  return { ok: true, id: String(id), goal: String(goal), entities: ents, locks: lks };
}

/**
 * 一键对撞：每个应然实体唯一归类 MISSING / DRIFT / CONVERGED，实然多余 → ORPHAN。
 * 定位闸：selfLocation 无效 → located:false，stage:'NEED_LOCALIZATION'（差集诊断照出）。
 * actualEntities 项可为 { id, lod, drifted } 或纯字符串 id（字符串/缺 lod 视为已满额存在）。
 */
export function reconcileActualToDesired(desired, { selfLocation = null, actualEntities = [] } = {}) {
  if (!desired || desired.ok === false || !Array.isArray(desired.entities) || desired.entities.length === 0) return { ok: false, error: 'INVALID_DESIRED' };
  const actual = new Map();
  for (const a of Array.isArray(actualEntities) ? actualEntities : []) {
    const aid = idOf(a);
    if (!aid) continue;
    const o = a !== null && typeof a === 'object' ? a : {};
    actual.set(aid, { lod: o.lod === undefined ? Infinity : num(o.lod, 0), drifted: o.drifted === true });
  }
  const want = new Set(); const convergedIds = []; const driftIds = []; const missingIds = [];
  for (const e of desired.entities) {
    const eid = idOf(e);
    if (!eid || want.has(eid)) continue;
    want.add(eid);
    const got = actual.get(eid);
    if (!got) missingIds.push(eid);
    else if (got.lod < num(e.targetLod ?? 300, 300) || got.drifted) driftIds.push(eid);
    else convergedIds.push(eid);
  }
  const orphanIds = [...actual.keys()].filter((k) => !want.has(k));
  const N = want.size; const c = convergedIds.length; const d = driftIds.length; const m = missingIds.length; const o = orphanIds.length;
  const D = (m + 0.5 * d + o) / (N + 1 + o);
  const located = isLocated(selfLocation);
  const stage = !located ? 'NEED_LOCALIZATION' : D === 0 ? 'ALIGNED' : 'RECONCILING';
  const nextWorkSlot = m > 0 ? { id: missingIds[0], status: 'MISSING' } : d > 0 ? { id: driftIds[0], status: 'DRIFT' } : null;
  return { ok: true, located, stage, N, counts: { converged: c, drift: d, missing: m, orphan: o }, D, convergedIds, driftIds, missingIds, orphanIds, nextWorkSlot };
}

/** 结合能质量惯性：独立证据 e 与已验证锁 l 越多，质量越大步长越稳；M ∈ [1, 2.5) 保证单调收敛、不越界、不锁死 */
export function updateEntityWithMass(_o = {}) { const { current = 0, observed = 0, indepEvidenceCount = 0, verifiedLockCount = 0 } = _o ?? {};
  const x = clamp(num(current, 0), 0, 1); const y = clamp(num(observed, 0), 0, 1);
  const e = nonNegInt(indepEvidenceCount); const l = nonNegInt(verifiedLockCount);
  const mass = 1 + e / (1 + e) + l / (2 * (1 + l));
  const delta = (y - x) / mass;
  return { ok: true, mass, delta, next: clamp(x + delta, 0, 1) };
}

/**
 * 灵活监控员 + 流动传感（Optic Flow / Tau Theory）：history 每帧 { D, stateSig }。判定顺序：
 * INIT → CONVERGED(D=0) → 状态重现(相邻=FIXED_POINT / 隔步=OSCILLATION_CYCLE) → REGRESSING(v < -eps：正在远离目标 + escalateScale)
 *   → 隔步低进展(D_{t-2}-D_t <= 2eps → STALL_LOW_PROGRESS + escalateScale) → PROGRESSING / SLOW_STEP
 * 流动量（保留 6 位小数，消除浮点毛刺）：v = D_{t-1} - D_t（首帧 0，>0 = 靠近）；vPrev = D_{t-2} - D_{t-1}；accel = v - vPrev；
 *   tau = D_t / v（仅 v > eps 才有值 = 按当前速度还剩几步碰上目标；否则 null）。
 * 配额：v > eps 扩 ceil(q*1.25)，否则缩 floor(q*0.7)；夹在 [max(1,qMin), qMax]，永不为 0。
 */
export function evaluateSupervisorQuota(_o = {}) { const { history = [], currentQuota = 4, qMin = 1, qMax = 12, eps = 0.01 } = _o ?? {};
  const lo = Math.max(1, Math.floor(num(qMin, 1))); const hi = Math.max(lo, Math.floor(num(qMax, 12)));
  const e = Math.max(0, num(eps, 0.01)); const q = num(currentQuota, lo);
  const h = (Array.isArray(history) ? history : []).map((f) => ({ D: num(f?.D, 1), sig: f?.stateSig == null ? null : String(f.stateSig) }));
  const t = h.length - 1; const cur = t >= 0 ? h[t] : { D: 1, sig: null };
  const v = r6((t >= 1 ? h[t - 1].D : cur.D) - cur.D); const vPrev = r6(t >= 2 ? h[t - 2].D - h[t - 1].D : 0);
  const accel = r6(t >= 2 ? v - vPrev : 0); const tau = v > e ? Number((cur.D / v).toFixed(3)) : null;
  const out = (status) => ({ ok: true, status, t, D: t >= 0 ? cur.D : null, v, vPrev, accel, tau, escalateScale: status === 'STALL_LOW_PROGRESS' || status === 'REGRESSING', nextQuota: clamp(v > e ? Math.ceil(q * 1.25) : Math.floor(q * 0.7), lo, hi), eps: e, qMin: lo, qMax: hi });
  if (t < 0) return out('INIT');
  if (cur.D === 0) return out('CONVERGED');
  let j = -1;
  if (cur.sig !== null) for (let i = t - 1; i >= 0; i--) if (h[i].sig === cur.sig) { j = i; break; }
  if (j >= 0) return out(t - j === 1 ? 'FIXED_POINT' : 'OSCILLATION_CYCLE');
  if (v < -e) return out('REGRESSING');
  if (t >= 2 && h[t - 2].D - cur.D <= 2 * e) return out('STALL_LOW_PROGRESS');
  return out(v > e ? 'PROGRESSING' : 'SLOW_STEP');
}

/** 锁链波及（见微知著）：以 changedIds 为种子，沿 desired.locks（双向）做最多 maxHops 跳的 BFS；impactedIds 不含种子；hops = 实际走到的最深跳数 */
export function propagateLockRipple(desired, changedIds = [], { maxHops = 2 } = {}) {
  if (!desired || desired.ok === false || !Array.isArray(desired.locks)) return { ok: false, error: 'INVALID_DESIRED' };
  const cap = nonNegInt(maxHops); const adj = new Map();
  const link = (a, b) => { if (!adj.has(a)) adj.set(a, []); adj.get(a).push(b); };
  for (const l of desired.locks) { link(l.from, l.to); link(l.to, l.from); }
  const seeds = [...new Set((Array.isArray(changedIds) ? changedIds : []).map(idOf).filter(Boolean))];
  const seen = new Set(seeds); const impactedIds = []; let frontier = seeds; let hops = 0;
  while (frontier.length > 0 && hops < cap) {
    const next = [];
    for (const id of frontier) for (const nb of adj.get(id) ?? []) if (!seen.has(nb)) { seen.add(nb); next.push(nb); impactedIds.push(nb); }
    if (next.length === 0) break;
    frontier = next; hops++;
  }
  return { ok: true, seeds, impactedIds, hops };
}

/** 一行 4D 流动仪表盘：距离 D / 速度 v / 加速度 accel / 预计接触 τ / 当前空腔 / 锁链波及 / 状态 / 配额（reconcile 取自 reconcileActualToDesired，quota 取自 evaluateSupervisorQuota） */
export function formatFlowDashboard(reconcile, quota, ripple = null) {
  const r = reconcile ?? {}; const s = quota ?? {};
  const slot = r.nextWorkSlot ? `${r.nextWorkSlot.id}(${r.nextWorkSlot.status})` : '无';
  const hit = Array.isArray(ripple?.impactedIds) && ripple.impactedIds.length > 0 ? ripple.impactedIds.join(',') : '无';
  return `[4D流动仪表盘] D=${fmt(r.D ?? s.D)} v=${fmt(s.v)} accel=${fmt(s.accel)} τ=${s.tau == null ? '∞' : fmt(s.tau)} 空腔=${slot} 波及=${hit} 状态=${s.status ?? 'NA'} 配额=${fmt(s.nextQuota)}`;
}
