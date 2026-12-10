// core/exploration_gene.mjs — 探索基因 × 三态行为人格 × 世界行为空缺自生长（零依赖、零相对 import、纯函数）
// 人格不是预设性格，而是好视图态势 V = { q, gapCount, D } 的函数：
//   q > 0 → REPAIR；否则 gapCount > 0 → EXPLORE（有空缺严禁提前 COMPLETE）；否则 D > eps → COMPLETE；否则 CONVERGED（V = 0 停机）。
// 反贪婪选动作：只在 g_a = |cover(a) ∩ G| > 0 的候选里按 (isUntried, g_a, delta_a) 字典序取最大；无正增益候选 → BLOCKED_NEED_NEW_ACTION。
// 新器官晋升：精确二项尾 pSuccessTail = Pr(Bin(m,p0) >= s)、pSideTail = Pr(Bin(m,cap) <= f)；max(两尾) <= alpha → PROMOTED。
export const REGIMES = Object.freeze(['REPAIR', 'EXPLORE', 'COMPLETE', 'CONVERGED']);
export const GROW_DIRECTIVE = '当前行为库无法覆盖上述世界空缺，必须自生长新行为器官（手搓脚本 / 查 --help / 摇强模型）';
const EPS_DEFAULT = 0.02;
const num = (x, d) => (Number.isFinite(Number(x)) && x !== null && x !== '' ? Number(x) : d);
const strList = (x) => (Array.isArray(x) ? x.map(String) : []);
const r6 = (x) => Math.round(x * 1e6) / 1e6;

/** 三态良基切换：REPAIR > EXPLORE > COMPLETE > CONVERGED，只看 V，不看任何拟人设定 */
export function selectBehavioralRegime({ q = 0, gaps = [], D = 0, eps = EPS_DEFAULT } = {}) {
  const Q = Math.max(0, num(q, 0));
  const G = Array.isArray(gaps) ? gaps : [];
  const Dt = Math.min(1, Math.max(0, num(D, 0)));
  const e = num(eps, EPS_DEFAULT) > 0 ? num(eps, EPS_DEFAULT) : EPS_DEFAULT;
  const regime = Q > 0 ? 'REPAIR' : G.length > 0 ? 'EXPLORE' : Dt > e ? 'COMPLETE' : 'CONVERGED';
  return { regime, V: { q: Q, gapCount: G.length, D: Dt }, eps: e };
}

/** 反贪婪探索动作选择：零覆盖动作一律淘汰（哪怕 delta 再高），无正增益则要求自生长 */
export function pickExploratoryAction({ gaps = [], candidates = [], triedIds = [] } = {}) {
  const G = [...new Set(strList(gaps))];
  if (!G.length) return { status: 'NO_GAPS', action: null, missingGaps: [] };
  const gSet = new Set(G);
  const tried = new Set(strList(triedIds));
  const scored = [];
  for (const c of Array.isArray(candidates) ? candidates : []) {
    if (!c || typeof c !== 'object' || c.id === undefined || c.id === null) continue;
    const id = String(c.id);
    const covered = [...new Set(strList(c.cover))].filter((x) => gSet.has(x));
    if (covered.length === 0) continue;
    scored.push({ id, isUntried: !tried.has(id), g: covered.length, delta: num(c.delta, 0), covers: covered });
  }
  if (!scored.length) return { status: 'BLOCKED_NEED_NEW_ACTION', action: null, missingGaps: G, growDirective: GROW_DIRECTIVE };
  const better = (a, b) => {
    if (a.isUntried !== b.isUntried) return a.isUntried;
    if (a.g !== b.g) return a.g > b.g;
    return a.delta > b.delta;
  };
  let best = scored[0];
  for (const s of scored.slice(1)) if (better(s, best)) best = s;
  return { status: 'OK', action: best, missingGaps: G.filter((x) => !best.covers.includes(x)), ranked: scored.length };
}

// 精确二项：用对数阶乘求 pmf，避免大 m 下阶乘溢出
function logFactorials(n) {
  const t = [0];
  for (let i = 1; i <= n; i += 1) t.push(t[i - 1] + Math.log(i));
  return t;
}
function binomPmf(lf, m, k, p) {
  if (p <= 0) return k === 0 ? 1 : 0;
  if (p >= 1) return k === m ? 1 : 0;
  return Math.exp(lf[m] - lf[k] - lf[m - k] + k * Math.log(p) + (m - k) * Math.log(1 - p));
}
/** Pr(Bin(m,p) >= s) */
export function binomUpperTail(m, s, p) {
  const lf = logFactorials(m);
  let acc = 0;
  for (let k = Math.max(0, s); k <= m; k += 1) acc += binomPmf(lf, m, k, p);
  return Math.min(1, acc);
}
/** Pr(Bin(m,p) <= f) */
export function binomLowerTail(m, f, p) {
  const lf = logFactorials(m);
  let acc = 0;
  for (let k = 0; k <= Math.min(m, f); k += 1) acc += binomPmf(lf, m, k, p);
  return Math.min(1, acc);
}

/** 新行为器官晋升门禁：统计严格达标才 PROMOTED；小样本全优只给试用并明说 smallSampleWarning */
export function evaluateOrganPromotion({ m = 0, s = 0, f = 0, p0 = 0.8, sideEffectCap = 0.1, alpha = 0.05 } = {}) {
  const M = Math.floor(num(m, 0));
  if (M < 1) return { verdict: 'REJECTED', reason: 'NO_TRIALS', m: M, s: 0, f: 0 };
  const S = Math.min(M, Math.max(0, Math.floor(num(s, 0))));
  const F = Math.min(M, Math.max(0, Math.floor(num(f, 0))));
  const pSuccessTail = r6(binomUpperTail(M, S, num(p0, 0.8)));
  const pSideTail = r6(binomLowerTail(M, F, num(sideEffectCap, 0.1)));
  const a = num(alpha, 0.05);
  const base = { m: M, s: S, f: F, p0: num(p0, 0.8), sideEffectCap: num(sideEffectCap, 0.1), alpha: a, pSuccessTail, pSideTail };
  if (Math.max(pSuccessTail, pSideTail) <= a) return { verdict: 'PROMOTED', smallSampleWarning: false, ...base };
  if (M >= 3 && S === M && F === 0) return { verdict: 'PROVISIONAL_PROBATION', smallSampleWarning: true, ...base };
  return { verdict: 'REJECTED', smallSampleWarning: M < 30, ...base };
}

/** 一站式：当前人格态 + 推荐动作（或自生长指令）+ 良基势三元组 V */
export function runExplorationStep({ q = 0, gaps = [], D = 0, eps = EPS_DEFAULT, candidates = [], triedIds = [] } = {}) {
  const G = [...new Set(strList(gaps))];
  const { regime, V } = selectBehavioralRegime({ q, gaps: G, D, eps });
  const pick = pickExploratoryAction({ gaps: G, candidates, triedIds });
  const blocked = pick.status === 'BLOCKED_NEED_NEW_ACTION';
  return {
    regime,
    V,
    gaps: G,
    status: blocked ? 'BLOCKED_NEED_NEW_ACTION' : pick.status === 'OK' ? 'ACTION_SELECTED' : 'NO_GAP_ACTION',
    recommendedAction: pick.status === 'OK' ? pick.action : null,
    missingGaps: pick.missingGaps,
    growDirective: blocked ? GROW_DIRECTIVE : null,
  };
}
