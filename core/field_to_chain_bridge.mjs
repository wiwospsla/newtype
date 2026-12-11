// core/field_to_chain_bridge.mjs — 场态松弛 ↔ 离散链态 的可插拔协议轻核（纯计算、不写盘、零 import）。
// 物理失败回执 → 归因边排斥尖刺 s_e+ = min(1, s_e + eta*severity*share)，曲率 κ_e+ = min(1, κ_0 + beta*s_e+)；
// 路线排斥能量 E = baseEnergy + lambda*Σ s_e；硬冲突进 forbidden 门禁；外部扩散/JEPA 提议器可热插拔，但必须过同一套 forbidden 门禁。
// 未闭环的前置不假装通过：保留在 FieldDraft.holes（sorry 洞）。幂等：回执 id 重放返回 duplicate；修订号落后返回 stale。
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const isStr = (s) => typeof s === 'string' && s.trim() !== '';
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** 归因规整：接受 [{edgeId,share,baseCurvature?}] 或 {edgeId:share}；丢弃非法边，返回 [{edgeId,share,base}] */
function normAttribution(a) {
  const rows = Array.isArray(a) ? a : isRec(a) ? Object.entries(a).map(([edgeId, share]) => ({ edgeId, share })) : [];
  return rows.filter((r) => isRec(r) && isStr(r.edgeId)).map((r) => ({ edgeId: r.edgeId, share: clamp(num(typeof r.share === 'string' && r.share.trim() !== '' ? Number(r.share) : r.share, 0), 0, 1), base: clamp(num(r.baseCurvature, 0), 0, 1) }));
}

export function createFieldBridge(opts) {
  const { runId = 'run-1', beta = 0.4, eta = 0.8, lambda = 1.0, externalProposer = null } = opts ?? {};
  const state = { runId, revision: 0, spikes: {}, baseCurvatures: {}, curvatures: {}, forbidden: [], promoted: [], sorry: [], seenReceipts: new Set() };
  const ref = () => ({ runId: state.runId, revision: state.revision });
  const hits = (edges) => (Array.isArray(edges) ? edges : []).filter((e) => state.forbidden.includes(e));

  /** 物理失败回执入账：invalid / duplicate / stale / applied（顺序固定：先校验，再幂等，再陈旧） */
  function applyFailure(receipt) {
    const r = isRec(receipt) ? receipt : {};
    const attribution = normAttribution(r.attribution);
    if (!isStr(r.id) || !isStr(r.evidenceRef) || attribution.length === 0) return { status: 'invalid' };
    if (state.seenReceipts.has(r.id)) return { status: 'duplicate' };
    if (num(r.ref?.revision, state.revision) < state.revision) return { status: 'stale', current: ref() };
    const severity = clamp(num(r.severity, 0), 0, 1);
    for (const { edgeId, share, base } of attribution) {
      state.baseCurvatures[edgeId] ??= base;
      state.spikes[edgeId] = Math.min(1, num(state.spikes[edgeId], 0) + eta * severity * share);
      state.curvatures[edgeId] = Math.min(1, state.baseCurvatures[edgeId] + beta * state.spikes[edgeId]);
      if (r.hard === true && share > 0 && !state.forbidden.includes(edgeId)) state.forbidden.push(edgeId);
    }
    state.seenReceipts.add(r.id);
    state.revision += 1;
    return { status: 'applied', ref: ref(), edges: attribution.map((x) => x.edgeId) };
  }

  /** 路线排斥能量：E = baseEnergy + lambda*Σ spikes[e]；同时报告是否命中 forbidden */
  function scoreRouteEnergy(routeEdgeIds = [], baseEnergy = 0) {
    const edges = Array.isArray(routeEdgeIds) ? routeEdgeIds : [];
    const spike = edges.reduce((s, e) => s + num(state.spikes[e], 0), 0);
    const blocked = hits(edges);
    return { energy: num(baseEnergy, 0) + lambda * spike, spike, forbidden: blocked.length > 0, hits: blocked };
  }

  /** 产出 FieldDraft { ref, sketch, forbidden, holes }：外部提议器优先（过 forbidden 门禁），否则本地最低排斥能量的安全路线 */
  function propose({ candidateRoutes = [], holes = [] } = {}) {
    const routes = (Array.isArray(candidateRoutes) ? candidateRoutes : []).filter((c) => isRec(c) && isStr(c.id));
    const open = [...(Array.isArray(holes) ? holes : [])];
    const draft = (sketch) => ({ ref: ref(), sketch, forbidden: [...state.forbidden], holes: sketch ? open : [...open, 'NO_SAFE_ROUTE'] });
    const pick = (c, source) => ({ routeId: c.id, edges: [...(c.edges ?? [])], energy: scoreRouteEnergy(c.edges, c.baseEnergy).energy, source });
    if (typeof externalProposer === 'function') {
      let ext = null;
      try { ext = externalProposer({ candidateRoutes: routes, holes: [...open], ref: ref(), spikes: { ...state.spikes }, forbidden: [...state.forbidden] }); } catch (e) { open.push(`EXTERNAL_PROPOSER_ERROR:${String(e?.message || e).slice(0, 80)}`); }
      if (isRec(ext) && isStr(ext.id)) {
        if (hits(ext.edges).length === 0) return draft(pick(ext, 'external'));
        open.push(`EXTERNAL_PROPOSAL_FORBIDDEN:${ext.id}`);
      }
    }
    const safe = routes.filter((c) => !scoreRouteEnergy(c.edges, c.baseEnergy).forbidden)
      .map((c) => pick(c, 'local')).sort((a, b) => a.energy - b.energy || (a.routeId < b.routeId ? -1 : 1));
    return draft(safe[0] ?? null);
  }

  /** Lean 元 × 模型元双向互促一步：通过 → 降曲率并登记可晋升原语；被拒 → 打尖刺 + 缺失前提登记为显式 sorry 洞，逼模型元下一轮绕路并填洞 */
  function dualMetaStep({ modelProposal, leanCheck } = {}) {
    const p = isRec(modelProposal) ? modelProposal : {}; const c = isRec(leanCheck) ? leanCheck : {};
    const edges = [...new Set((Array.isArray(p.edges) ? p.edges : []).filter(isStr))];
    if (!isStr(p.id) || edges.length === 0 || typeof c.ok !== 'boolean') return { action: 'INVALID', ref: ref() };
    if (c.ok) {
      // 曲率是派生量 κ=base+beta*spike：降曲率必须同步降 base 并衰减 spike，否则下一次轻微回执会从旧尖刺一键复活旧峰值
      for (const e of edges) {
        state.baseCurvatures[e] = r6(clamp(num(state.baseCurvatures[e], 0) - beta * 0.5, 0, 1));
        state.spikes[e] = r6(clamp(num(state.spikes[e], 0) * 0.5, 0, 1));
        state.curvatures[e] = r6(clamp(state.baseCurvatures[e] + beta * state.spikes[e], 0, 1));
      }
      if (!state.promoted.includes(p.id)) state.promoted.push(p.id);
      state.revision += 1;
      return { action: 'PROMOTE_TO_LEMMAS', ref: ref(), promoted: p.id, edges, curvatures: Object.fromEntries(edges.map((e) => [e, state.curvatures[e]])) };
    }
    const missing = (Array.isArray(c.missingPre) ? c.missingPre : []).filter(isStr).map((m) => `sorry:${m}`);
    const cex = c.counterexample !== undefined && c.counterexample !== null && c.counterexample !== '';
    const failure = applyFailure({ id: isStr(c.id) ? c.id : `dual:${p.id}:${c.evidenceRef ?? 'lean'}`, ref: p.ref, stepId: p.id, site: 'lean', evidenceRef: isStr(c.evidenceRef) ? c.evidenceRef : 'lean-check', severity: num(c.severity, 1), hard: cex, attribution: edges.map((edgeId) => ({ edgeId, share: 1 / edges.length })) });
    for (const m of missing) if (!state.sorry.includes(m)) state.sorry.push(m);
    return { action: 'REFINE_FIELD_WITH_SORRY', ref: ref(), failure: failure.status, edges, sorryHoles: [...state.sorry], counterexample: cex ? c.counterexample : null, forbidden: [...state.forbidden] };
  }

  const snapshot = () => ({ ok: true, readOnly: true, runId: state.runId, revision: state.revision, spikes: { ...state.spikes }, baseCurvatures: { ...state.baseCurvatures }, curvatures: { ...state.curvatures }, forbidden: [...state.forbidden], promoted: [...state.promoted], sorryHoles: [...state.sorry], receiptCount: state.seenReceipts.size, params: { beta, eta, lambda }, externalProposer: typeof externalProposer === 'function' });
  return { state, applyFailure, scoreRouteEnergy, propose, dualMetaStep, snapshot };
}

const bad = (m) => { throw new TypeError(`computeIntersectionProximity: ${m}`); };

/** 连续靠近 / 交点距离刻度（纯函数）：连续在态、离散在定，独立锚柱绝不加权平均。
 * trajectory=[{distances:{锚柱id:d>=0}}]；锚柱可带上游全域排斥证书 exclusion:{peerId,lowerBound,proofRef}（断言 max(d_自己,d_peer)>=lowerBound 恒成立）。
 * D_t=max_i d_i（L∞）；v_t=D_{t-1}-D_t、v_i=d_i(t-1)-d_i(t)（正=靠近）；状态顺序：REACHED(D<=eps) → EMPTY_INTERSECTION_CONFLICT(有效证书) → APPROACHING(v>0 且各 v_i>=0) → STALLED_OR_DIVERGING。
 * 拉锯 tradeoff 只是信号；单点/无锚柱/空轨迹 status:null+reason；坏帧/NaN/负值/重复锚柱/坏证书/被轨迹证伪的证书一律 throw。 */
export function computeIntersectionProximity(opts) {
  const { trajectory = [], anchors = [], eps = 0.05 } = opts ?? {};
  if (typeof eps !== 'number' || !Number.isFinite(eps) || eps < 0) bad('eps 必须是 >=0 的有限数');
  if (!Array.isArray(trajectory) || !Array.isArray(anchors)) bad('trajectory / anchors 必须是数组');
  const ids = [];
  for (const a of anchors) { if (!isRec(a) || !isStr(a.id)) bad('锚柱缺 id'); if (ids.includes(a.id)) bad(`重复锚柱 ${a.id}`); ids.push(a.id); }
  const frames = trajectory.map((f, k) => {
    const d = isRec(f) && isRec(f.distances) ? f.distances : bad(`第 ${k} 帧缺 distances`);
    if (Object.keys(d).some((id) => !ids.includes(id))) bad(`第 ${k} 帧含未知锚柱`);
    return ids.map((id) => { const x = d[id]; if (typeof x !== 'number' || !Number.isFinite(x) || x < 0) bad(`第 ${k} 帧 ${id} 距离非法：${String(x)}`); return x; });
  });
  const certs = anchors.filter((a) => a.exclusion !== undefined).map((a) => {
    const x = a.exclusion; const ia = ids.indexOf(a.id);
    if (!isRec(x) || !isStr(x.peerId) || !isStr(x.proofRef) || typeof x.lowerBound !== 'number' || !Number.isFinite(x.lowerBound) || x.peerId === a.id || !ids.includes(x.peerId)) bad(`锚柱 ${a.id} 的排斥证书格式非法`);
    const ip = ids.indexOf(x.peerId); const effective = x.lowerBound > eps;
    if (effective && frames.some((f) => Math.max(f[ia], f[ip]) < x.lowerBound)) bad(`锚柱 ${a.id} 的排斥证书被轨迹证伪（存在帧 max(d)<lowerBound）`);
    return { anchorId: a.id, peerId: x.peerId, lowerBound: x.lowerBound, proofRef: x.proofRef, effective };
  });
  const n = frames.length; const out = (o) => ({ ok: true, readOnly: true, eps, frames: n, ...o });
  if (ids.length === 0) return out({ status: null, reason: 'NO_ANCHORS' });
  if (n === 0) return out({ status: null, reason: 'EMPTY_TRAJECTORY' });
  const Ds = frames.map((f) => Math.max(...f)); const last = frames[n - 1]; const prev = frames[n - 2];
  const pillars = ids.map((id, i) => ({ id, d: last[i], v: n > 1 ? prev[i] - last[i] : null }));
  let stalledSteps = 0; for (let k = n - 1; k >= 1 && Ds[k - 1] - Ds[k] <= 0; k--) stalledSteps++;
  const certificate = certs.find((c) => c.effective) ?? null;
  const base = { D: Ds[n - 1], violations: ids.filter((id, i) => last[i] > eps), pillars, tradeoff: n > 1 && pillars.some((p) => p.v > 0) && pillars.some((p) => p.v < 0), stalledSteps, certificate };
  if (n < 2) return out({ ...base, v: null, status: null, reason: 'SINGLE_POINT_NO_MOMENTUM' });
  const v = Ds[n - 2] - Ds[n - 1];
  if (base.D <= eps) return out({ ...base, v, status: 'INTERSECTION_REACHED', reason: 'D<=eps' });
  if (certificate) return out({ ...base, v, status: 'EMPTY_INTERSECTION_CONFLICT', reason: 'VALID_GLOBAL_EXCLUSION_CERTIFICATE' });
  if (v > 0 && pillars.every((p) => p.v >= 0)) return out({ ...base, v, status: 'APPROACHING', reason: 'ALL_PILLARS_CLOSING' });
  return out({ ...base, v, status: 'STALLED_OR_DIVERGING', reason: v < 0 ? 'D_INCREASED' : v > 0 ? 'TRADEOFF_PILLAR_REGRESSING' : 'NO_PROGRESS' });
}

const lc = (v) => String(v ?? '').toLowerCase();
const textOf = (v) => (isStr(v) ? v : isRec(v) ? [v.text, v.title, ...(Array.isArray(v.tags) ? v.tags : [])].filter(isStr).join(' ') : '');

/** 立体世界锚定（纯函数）：①一场景多重对应——同一 scene 同时映射到每根竖立锚柱，逐柱保留独立匹配度，不折总分；②见微知著——微小线索命中某柱关键词，就沿该柱点亮场景/线索里尚未暴露的隐性不变量（hiddenRisks）；③多方法交叉验证——<2 种独立方法=单角度不算确认，有 pass 有 fail=冲突，>=2 种全 pass 才 TRIANGULATED_CONFIRMED */
export function evaluateStereoWorldAnchor(opts) {
  const { scene, clues = [], anchors = [], methods = [] } = opts ?? {};
  const sceneText = lc(textOf(scene)); const list = (v) => (Array.isArray(v) ? v : []).filter(isStr);
  const pillars = (Array.isArray(anchors) ? anchors : []).filter((a) => isRec(a) && isStr(a.id)).map((a) => ({ id: a.id, pillar: isStr(a.pillar) ? a.pillar : a.id, domain: isStr(a.domain) ? a.domain : '', invariants: list(a.invariants), keywords: list(a.keywords).map(lc) }));
  const hit = (a, t) => a.keywords.filter((k) => t.includes(k));
  const correspondences = pillars.map((a) => { const matched = hit(a, sceneText); return { anchorId: a.id, pillar: a.pillar, domain: a.domain, matched, score: a.keywords.length ? matched.length / a.keywords.length : 0, invariants: [...a.invariants] }; })
    .sort((x, y) => y.score - x.score || (x.anchorId < y.anchorId ? -1 : 1));
  const clueTexts = (Array.isArray(clues) ? clues : []).map(textOf).filter(isStr); const allText = [sceneText, ...clueTexts.map(lc)].join(' ');
  const abductiveInferences = pillars.flatMap((a) => {
    const lit = clueTexts.filter((c) => hit(a, lc(c)).length > 0); if (lit.length === 0) return [];
    const exposed = a.invariants.filter((i) => allText.includes(lc(i))); const hidden = a.invariants.filter((i) => !exposed.includes(i));
    return [{ anchorId: a.id, pillar: a.pillar, triggeredBy: lit, hiddenRisks: hidden.map((i) => `${a.pillar}:${i}`), inferredStructure: { exposedInvariants: exposed, hiddenInvariants: hidden } }];
  });
  const byName = {};
  for (const m of Array.isArray(methods) ? methods : []) {
    const name = isRec(m) ? (m.name ?? m.method) : null; if (!isStr(name) || (m.result !== 'pass' && m.result !== 'fail')) continue;
    byName[name] = byName[name] === 'fail' || m.result === 'fail' ? 'fail' : 'pass';
  }
  const names = Object.keys(byName).sort(); const passed = names.filter((n) => byName[n] === 'pass'); const failed = names.filter((n) => byName[n] === 'fail');
  const conflictPairs = passed.flatMap((p) => failed.map((f) => ({ pass: p, fail: f })));
  const verdict = names.length < 2 ? 'SINGLE_METHOD_UNCONFIRMED' : conflictPairs.length > 0 ? 'CONFLICT_DETECTED' : failed.length > 0 ? 'ALL_METHODS_REFUTED' : 'TRIANGULATED_CONFIRMED';
  return { ok: true, readOnly: true, correspondences, abductiveInferences, triangulation: { verdict, independentMethods: names.length, passed, failed, conflictPairs } };
}
