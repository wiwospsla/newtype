// core/field_to_chain_bridge.mjs — 场态松弛 ↔ 离散链态 的可插拔协议轻核（纯计算、不写盘、零 import）。
// 物理失败回执 → 归因边排斥尖刺 s_e+ = min(1, s_e + eta*severity*share)，曲率 κ_e+ = min(1, κ_0 + beta*s_e+)；
// 路线排斥能量 E = baseEnergy + lambda*Σ s_e；硬冲突进 forbidden 门禁；外部扩散/JEPA 提议器可热插拔，但必须过同一套 forbidden 门禁。
// 未闭环的前置不假装通过：保留在 FieldDraft.holes（sorry 洞）。幂等：回执 id 重放返回 duplicate；修订号落后返回 stale。
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const isStr = (s) => typeof s === 'string' && s.trim() !== '';
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** 归因规整：接受 [{edgeId,share,baseCurvature?}] 或 {edgeId:share}；丢弃非法边，返回 [{edgeId,share,base}] */
function normAttribution(a) {
  const rows = Array.isArray(a) ? a : isRec(a) ? Object.entries(a).map(([edgeId, share]) => ({ edgeId, share })) : [];
  return rows.filter((r) => isRec(r) && isStr(r.edgeId)).map((r) => ({ edgeId: r.edgeId, share: clamp(num(r.share, 0), 0, 1), base: clamp(num(r.baseCurvature, 0), 0, 1) }));
}

export function createFieldBridge({ runId = 'run-1', beta = 0.4, eta = 0.8, lambda = 1.0, externalProposer = null } = {}) {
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
      for (const e of edges) { const cur = num(state.curvatures[e], num(state.baseCurvatures[e], 0)); state.baseCurvatures[e] ??= 0; state.curvatures[e] = Math.max(0, cur - beta * 0.5); }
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

const lc = (v) => String(v ?? '').toLowerCase();
const textOf = (v) => (isStr(v) ? v : isRec(v) ? [v.text, v.title, ...(Array.isArray(v.tags) ? v.tags : [])].filter(isStr).join(' ') : '');

/** 立体世界锚定（纯函数）：①一场景多重对应——同一 scene 同时映射到每根竖立锚柱，逐柱保留独立匹配度，不折总分；②见微知著——微小线索命中某柱关键词，就沿该柱点亮场景/线索里尚未暴露的隐性不变量（hiddenRisks）；③多方法交叉验证——<2 种独立方法=单角度不算确认，有 pass 有 fail=冲突，>=2 种全 pass 才 TRIANGULATED_CONFIRMED */
export function evaluateStereoWorldAnchor({ scene, clues = [], anchors = [], methods = [] } = {}) {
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
