// core/dimension_emergence.mjs — 维度涌现与「思维先于工具」门禁（零依赖、零相对 import、无 catch）
// 原理：两张不可换算的独立好视图轴 A、B 反复碰撞，留下 A 单独解释不了、B 单独解释也不了的持久残差
//   （Yoneda 障碍 / 不可化约和乐误差）。碰撞堆叠达到临界次数后，在 A⊗B 的张量复合桥上长出新轴 C。
// 观测格式（二选一）：
//   { a, b, y }      A 轴读数、B 轴读数、真实结果。残差 = min(只用 A 的最小二乘误差, 只用 B 的最小二乘误差) / y 的量程。
//   { residual }     调用方已算好的和乐残差（0..1 之外也可，按原值比较阈值）。
import crypto from 'node:crypto';

const str = (v) => (v == null ? '' : String(v).trim());
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

/** 一元最小二乘 y ≈ k·x + c；x 无方差时退化为常数预测 */
function fitLine(xs, ys) {
  const mx = mean(xs); const my = mean(ys);
  let sxx = 0; let sxy = 0;
  for (let i = 0; i < xs.length; i += 1) { sxx += (xs[i] - mx) ** 2; sxy += (xs[i] - mx) * (ys[i] - my); }
  const k = sxx > 1e-12 ? sxy / sxx : 0;
  return (x) => k * (x - mx) + my;
}

/** 皮尔逊相关；任一方无方差返回 0（无方差不构成换算关系） */
function corr(xs, ys) {
  const mx = mean(xs); const my = mean(ys);
  let sxx = 0; let syy = 0; let sxy = 0;
  for (let i = 0; i < xs.length; i += 1) { sxx += (xs[i] - mx) ** 2; syy += (ys[i] - my) ** 2; sxy += (xs[i] - mx) * (ys[i] - my); }
  return sxx > 1e-12 && syy > 1e-12 ? sxy / Math.sqrt(sxx * syy) : 0;
}

/** 把观测归一成每条一个残差；返回 { residuals, triples } */
function residualsOf(observations) {
  const list = Array.isArray(observations) ? observations : [];
  const triples = list.filter((o) => o && num(o.a) !== null && num(o.b) !== null && num(o.y) !== null);
  const out = [];
  if (triples.length >= 3) {
    const A = triples.map((o) => o.a); const B = triples.map((o) => o.b); const Y = triples.map((o) => o.y);
    const fa = fitLine(A, Y); const fb = fitLine(B, Y);
    const span = (Y.reduce((m, v) => Math.max(m, v), -Infinity) - Y.reduce((m, v) => Math.min(m, v), Infinity)) || 1;
    for (let i = 0; i < Y.length; i += 1) out.push(Math.min(Math.abs(Y[i] - fa(A[i])), Math.abs(Y[i] - fb(B[i]))) / span);
  }
  for (const o of list) if (o && !(num(o.a) !== null && num(o.b) !== null && num(o.y) !== null) && num(o.residual) !== null) out.push(Math.abs(o.residual));
  return { residuals: out, triples };
}

/**
 * 检测两轴碰撞是否留下不可化约残差。
 * nonCommensurable：两轴同名则不成立；有 a/b 读数且 |corr(a,b)|>=0.98 说明存在换算汇率，也不成立。
 */
export function detectYonedaObstruction({ axisA, axisB, observations = [], residualThreshold = 0.25 } = {}) {
  const A = str(axisA); const B = str(axisB);
  const { residuals, triples } = residualsOf(observations);
  let nonCommensurable = Boolean(A && B && A !== B);
  if (nonCommensurable && triples.length >= 3 && Math.abs(corr(triples.map((o) => o.a), triples.map((o) => o.b))) >= 0.98) nonCommensurable = false;
  const thr = num(residualThreshold) ?? 0.25;
  const stackCount = residuals.filter((r) => r > thr).length;
  const maxResidual = residuals.length ? Math.max(...residuals) : 0;
  return { obstructed: nonCommensurable && stackCount > 0, maxResidual, meanResidual: mean(residuals), stackCount, nonCommensurable };
}

/** 障碍堆叠达临界才长出新轴 C = A ⊗ B；未达临界不编造 */
export function emergeNewDimension({ axisA, axisB, observations = [], criticalStack = 3, residualThreshold = 0.25, proposedName = '' } = {}) {
  const A = str(axisA); const B = str(axisB);
  if (!A || !B) return { emerged: false, reason: 'MISSING_AXIS', remainingStack: Math.max(1, Number(criticalStack) || 3) };
  const crit = Math.max(1, Math.floor(num(criticalStack) ?? 3));
  const d = detectYonedaObstruction({ axisA: A, axisB: B, observations, residualThreshold });
  if (!d.nonCommensurable) return { emerged: false, reason: 'COMMENSURABLE_AXES_NO_NEW_DIMENSION', remainingStack: crit, detection: d };
  if (!d.obstructed) return { emerged: false, reason: 'NO_IRREDUCIBLE_RESIDUAL', remainingStack: crit, detection: d };
  if (d.stackCount < crit) return { emerged: false, reason: 'BELOW_CRITICAL_STACK', remainingStack: crit - d.stackCount, detection: d };
  const formulaBridge = `${A} ⊗ ${B}`;
  const id = `axis_${crypto.createHash('sha256').update(`${A}\u0000${B}`).digest('hex').slice(0, 10)}`;
  return {
    emerged: true,
    newAxis: { id, name: str(proposedName) || formulaBridge, parents: [A, B], formulaBridge, gaugeType: 'emergent_bridge', maxResidual: d.maxResidual, stackCount: d.stackCount, createdAt: new Date().toISOString() },
    detection: d,
  };
}

const SLOT_MIN_LEN = 4;
const isText = (v) => str(v).length >= SLOT_MIN_LEN;

/** 思维先于工具：4 槽位缺任意一项都拦下 */
export function enforceThinkingBeforeTool(thoughtFrame = {}) {
  const f = thoughtFrame && typeof thoughtFrame === 'object' ? thoughtFrame : {};
  const missing = [];
  const views = Array.isArray(f.viewStack) ? [...new Set(f.viewStack.map(str).filter((s) => s.length > 0))] : [];
  if (views.length < 2) missing.push('viewStack');
  if (!isText(f.irreducibleTension)) missing.push('irreducibleTension');
  if (!isText(f.candidateNewAxis)) missing.push('candidateNewAxis');
  if (!isText(f.whyNotJustTool)) missing.push('whyNotJustTool');
  if (missing.length) return { ok: false, verdict: 'LAZY_TOOL_SHORTCUT_BLOCKED', missing };
  return { ok: true, verdict: 'THINKING_VERIFIED', missing: [] };
}
