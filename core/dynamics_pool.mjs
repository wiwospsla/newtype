// core/dynamics_pool.mjs — 动力学演化池（零依赖 · 零相对 import · 纯函数不改入参 · 独立可拆卸）
// 四件事：Exner 河床阻力(valveClosed) / 自适应连败重连 / 复制-变异份额演化 / 因果信用分配（只更新被引用条目）。
const n = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const CLOSE_AT = 0.95;

/** Exner 河床阻力：过关冲刷（降阻）、失败淤积（升阻）、随龄自然淤积；>=0.95 封阀（valveClosed）。 */
export function updateBedResistance(R, { passed = 0, failed = 0, ageDecay = 0.01 } = {}) {
  const next = r6(clamp(n(R, 0.5) - 0.15 * n(passed) + 0.25 * n(failed) + n(ageDecay, 0.01), 0.05, 1.0));
  return { resistance: next, valveClosed: next >= CLOSE_AT };
}

/**
 * 自适应网络重连：边 edgeId 连败 >= 2 且给了备选目标 -> 断开原边，新增一条指向 altTarget 的边。
 * edges: [{ id, from, to }]；返回新数组，入参不改。
 */
export function rewireMethodEdge(edges, edgeId, { failedStreak = 0, altTarget = '' } = {}) {
  const list = Array.isArray(edges) ? edges.map((e) => ({ ...e })) : [];
  const idx = list.findIndex((e) => e?.id === edgeId);
  if (idx < 0) return { ok: false, rewired: false, reason: 'NO_EDGE', edges: list };
  if (n(failedStreak) < 2) return { ok: true, rewired: false, reason: 'STREAK_BELOW_2', edges: list };
  const target = String(altTarget ?? '').trim();
  if (!target) return { ok: true, rewired: false, reason: 'NO_ALT_TARGET', edges: list };
  const cut = list[idx];
  const added = { id: `${cut.id}~rewired`, from: cut.from, to: target, rewiredFrom: cut.id, failedStreak: n(failedStreak) };
  list.splice(idx, 1, added);
  return { ok: true, rewired: true, cut, added, edges: list };
}

/**
 * 复制子方程：share' = share * (fitness / avgFitness)，再归一化到总和 1。
 * avgFitness = 份额加权平均适应度。给 opts.prevAvgFitness 且均值下滑时，对 Top-2 方法产出变异体候选（share=0，不入池）。
 */
export function stepReplicatorPool(methods, { prevAvgFitness = null } = {}) {
  const ms = (Array.isArray(methods) ? methods : []).map((m) => ({ ...m, share: Math.max(0, n(m?.share)), fitness: Math.max(0, n(m?.fitness)) }));
  const total = ms.reduce((s, m) => s + m.share, 0);
  const avg = total > 0 ? ms.reduce((s, m) => s + m.share * m.fitness, 0) / total : 0;
  const raw = ms.map((m) => (avg > 0 ? m.share * (m.fitness / avg) : m.share));
  const sum = raw.reduce((s, x) => s + x, 0);
  const next = ms.map((m, i) => ({ ...m, share: r6(sum > 0 ? raw[i] / sum : 0) }));
  const declined = prevAvgFitness !== null && prevAvgFitness !== undefined && avg < n(prevAvgFitness);
  const mutants = declined
    ? [...next].sort((a, b) => b.fitness - a.fitness).slice(0, 2)
      .map((m) => ({ id: `${m.id}~mut`, parentId: m.id, share: 0, fitness: m.fitness, candidate: true }))
    : [];
  return { methods: next, avgFitness: r6(avg), declined, mutants };
}

/**
 * 因果信用分配：只有真被引用（citedExpIds）的条目更新 Beta(alpha, beta)；passed 则 alpha+1，否则 beta+1。
 * expIds: 经验 id 数组，或 [{ id, alpha, beta }]；缺省先验 Beta(1,1)。未引用条目原样返回（零变化）。
 */
export function assignCausalCredit(expIds, citedExpIds, passed) {
  const cited = new Set((Array.isArray(citedExpIds) ? citedExpIds : []).map(String));
  const credits = {};
  const updated = [];
  const unchanged = [];
  for (const e of Array.isArray(expIds) ? expIds : []) {
    const id = String(typeof e === 'object' && e ? e.id : e);
    const a = n(e?.alpha, 1);
    const b = n(e?.beta, 1);
    if (cited.has(id)) {
      credits[id] = { alpha: a + (passed === true ? 1 : 0), beta: b + (passed === true ? 0 : 1) };
      updated.push(id);
    } else {
      credits[id] = { alpha: a, beta: b };
      unchanged.push(id);
    }
  }
  const ignored = [...cited].filter((id) => !(id in credits));
  return { credits, updated, unchanged, ignored };
}
