// core/oak_triad_subject.mjs —— OaK/FC-STOMP 元主体 × 接势顺流 × 三元反对称凯莱嵌合 统一轻核。零 import、纯计算、不写盘。
// ① computeMomentumRide  接势顺流 + 侧漂抑制 + 单界面阻抗匹配（无奇点：零侧漂不除零，||u|| <= U 恒成立）
// ② createOakSubject / evaluateOakFeatures / spawnRewardRespectingSubtasks / evaluateOptionPromotion  OaK 主体自举
// ③ stepTriadCayley      主体A×世界W×工具L 三元反对称凯莱隐式步进（R=0,r=0,b=0 精确守恒；r>0 严格收缩；永不发散）
const num = (x, d = 0) => { const v = Number(x); return Number.isFinite(v) ? v : d; };
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const vec = (a, n) => Array.from({ length: n }, (_, i) => num(Array.isArray(a) ? a[i] : 0));
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
const norm = (a) => Math.sqrt(dot(a, a));
const nz = (x) => x + 0; // -0 → 0

/** ① 接势顺流：顺势(gp>=1)时 a===0 零出力借势；其余预算按勾股分给前向补足 a 与侧漂抑制 b，||u||^2 = a^2 + ||anti||^2 <= U^2。 */
export function computeMomentumRide({ envSlope = [0, 0], targetDir = [1, 0], uMax = 1, zIn = 1, zExt = 1, incidentEnergy = 1 } = {}) {
  const n = Math.max(1, Array.isArray(envSlope) ? envSlope.length : 0, Array.isArray(targetDir) ? targetDir.length : 0);
  const t = vec(targetDir, n); const tn = norm(t);
  if (!(tn > 0) || !Number.isFinite(tn)) throw new Error('INVALID_TARGET');
  const p = t.map((x) => x / tn); const g = vec(envSlope, n); const U = Math.max(0, num(uMax));
  const gp = dot(g, p); const gPerp = g.map((x, i) => nz(x - gp * p[i])); const normPerp = norm(gPerp);
  const a = Math.min(U, Math.max(0, 1 - gp));
  const b = Math.sqrt(Math.max(0, U * U - a * a));
  const antiDrift = gPerp.map((x) => nz(normPerp <= b ? -x : -(b / normPerp) * x));
  const u = p.map((x, i) => nz(a * x + antiDrift[i]));
  const zi = num(zIn); const ze = num(zExt);
  const zMatch = (zi > 0 && ze > 0) ? (4 * zi * ze) / ((zi + ze) ** 2) : 0;
  return { p, gp, gPerp, a, b, u, uNorm: norm(u), uMax: U, ridesFree: a === 0, zMatch, absorbedEnergy: zMatch * Math.max(0, num(incidentEnergy)) };
}

const asFeature = (f) => { const o = typeof f === 'string' ? { id: f } : { ...(f ?? {}) }; return { ...o, id: String(o.id ?? ''), utility: num(o.utility, 0.5), age: Math.max(0, num(o.age)) }; };
const asOption = (o) => (typeof o === 'string' ? { id: o, status: 'CANDIDATE' } : { status: 'CANDIDATE', ...(o ?? {}) });

/** ② 创建 OaK 主体（纯内存对象）：特征池 features、被剪枝 pruned、选项 options、自生子任务 subtasks。 */
export function createOakSubject({ id = 'oak', features = [], options = [] } = {}) {
  return { id: String(id), features: features.map(asFeature).filter((f) => f.id), pruned: [], options: options.map(asOption), subtasks: [], generation: 0 };
}

/** 特征 Generate-and-Test：Hoeffding 单边界 c；每轮最多剪 1 个最弱特征（下一轮重测，防两个重复特征同删导致信息全失）。 */
export function evaluateOakFeatures(subject, { marginals = {}, n = 1, delta = 0.05 } = {}) {
  const c = Math.sqrt(Math.log(3 / clamp(num(delta, 0.05), 1e-12, 1)) / (2 * Math.max(1, num(n, 1))));
  subject.features ??= []; subject.pruned ??= [];
  for (const f of subject.features) { const m = marginals?.[f.id]; if (m != null && Number.isFinite(Number(m))) f.utility = Number(m); f.age = num(f.age) + 1; }
  const weak = subject.features.filter((f) => f.utility + 2 * c < 0.01).sort((x, y) => x.utility - y.utility);
  const victim = weak[0];
  if (victim) { subject.features = subject.features.filter((f) => f !== victim); subject.pruned.push({ id: victim.id, utility: victim.utility, age: victim.age, c }); }
  subject.generation = num(subject.generation) + 1;
  return { c, prunedIds: victim ? [victim.id] : [], deferredIds: weak.slice(1).map((f) => f.id), kept: subject.features.map((f) => f.id) };
}

/** 自找盲区立子任务：sorry/β1 洞 + 高残差实体 → 带优先级与人类目标约束的 subtasks（按 id 去重，不等人催）。 */
export function spawnRewardRespectingSubtasks(subject, { blindHoles = [], highResidualEntities = [], humanGoal = '' } = {}) {
  subject.subtasks ??= [];
  const goal = String(humanGoal ?? ''); const seen = new Set(subject.subtasks.map((s) => s.id)); const fresh = [];
  const push = (rawId, source, kind, priority) => {
    const id = `${source}:${String(rawId ?? '')}`; if (!String(rawId ?? '') || seen.has(id)) return;
    seen.add(id); fresh.push({ id, source, kind, priority: clamp(priority, 0, 1), humanGoal: goal, rewardPolicy: 'SUBORDINATE_TO_HUMAN_GOAL', status: 'OPEN' });
  };
  for (const h of Array.isArray(blindHoles) ? blindHoles : []) { const o = typeof h === 'string' ? { id: h } : (h ?? {}); const kind = o.kind === 'beta1' ? 'beta1' : 'sorry'; push(o.id, 'blind_hole', kind, kind === 'sorry' ? 0.9 : 0.8); }
  for (const e of Array.isArray(highResidualEntities) ? highResidualEntities : []) { const o = typeof e === 'string' ? { id: e } : (e ?? {}); push(o.id, 'residual', 'residual', 0.3 + 0.6 * clamp(num(o.residual, 1), 0, 1)); }
  fresh.sort((x, y) => y.priority - x.priority);
  subject.subtasks.push(...fresh); subject.subtasks.sort((x, y) => y.priority - x.priority);
  return { spawned: fresh.length, spawnedIds: fresh.map((s) => s.id), subtasks: subject.subtasks.slice(), humanGoal: goal, constrained: goal !== '' };
}

/** 精确二项上尾 Pr[Bin(n,p) >= k]（对数域求和，n 大也不下溢成 NaN）。 */
function binomTailGE(n, k, p) {
  if (k <= 0) return 1; if (k > n) return 0; if (p <= 0) return 0; if (p >= 1) return 1;
  const lf = [0]; for (let i = 1; i <= n; i++) lf.push(lf[i - 1] + Math.log(i));
  let s = 0; for (let i = k; i <= n; i++) s += Math.exp(lf[n] - lf[i] - lf[n - i] + i * Math.log(p) + (n - i) * Math.log(1 - p));
  return Math.min(1, s);
}

/** Option 晋升：精确二项单侧检验（小样本不死锁）+ 马尔可夫乘积误差门；双门皆过才 PROMOTED_TO_OPTION。 */
export function evaluateOptionPromotion({ trials = 0, wins = 0, errors = [], targetSuccess = 0.8, maxMeanError = 0.15, alpha = 0.05 / 3 } = {}) {
  const n = Math.max(0, Math.floor(num(trials))); const w = clamp(Math.floor(num(wins)), 0, n); const al = clamp(num(alpha, 0.05 / 3), 1e-12, 1);
  const pBinom = n >= 1 ? binomTailGE(n, w, clamp(num(targetSuccess, 0.8), 0, 1)) : 1;
  const successGateOk = n >= 1 && pBinom <= al;
  const errs = Array.isArray(errors) ? errors : [];
  const logProd = errs.reduce((s, e) => s + Math.log(1 - clamp(num(e, 1), 0, 1)), 0);
  const logThr = n * Math.log(1 - clamp(num(maxMeanError), 0, 1)) - Math.log(al);
  const errorGateOk = n >= 1 && errs.length === n && logProd >= logThr;
  const promote = successGateOk && errorGateOk;
  return { promote, status: promote ? 'PROMOTED_TO_OPTION' : (!successGateOk ? 'HOLD_SUCCESS_GATE' : 'HOLD_ERROR_GATE'), n, wins: w, pBinom, successGateOk, errorGateOk, prod: Math.exp(logProd), errThreshold: Math.exp(logThr) };
}

const det3 = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
function solve3(A, y) { // 克莱姆法则；A = I - (h/2)M 的对称部分 >= I，h>=0 时恒可逆
  const d = det3(A); if (!Number.isFinite(d) || Math.abs(d) < 1e-300) throw new Error('SINGULAR_CAYLEY');
  return [0, 1, 2].map((c) => det3(A.map((row, i) => row.map((v, j) => (j === c ? y[i] : v)))) / d);
}

/** ③ 三元凯莱隐式步进：z+ = (I - h/2 M)^{-1}((I + h/2 M) z + h b)，M = J - R - rI；J 反对称 → 无阻尼时变换正交，能量精确守恒。 */
export function stepTriadCayley({ z = [0, 0, 0], jAW = 0, jLA = 0, jWL = 0, rA = 0, rW = 0, rL = 0, r = 0, b = [0, 0, 0], h = 0.1 } = {}) {
  const s = vec(z, 3); const f = vec(b, 3); const H = Math.max(0, num(h, 0.1)); const q = Math.max(0, num(r));
  const dA = Math.max(0, num(rA)) + q; const dW = Math.max(0, num(rW)) + q; const dL = Math.max(0, num(rL)) + q;
  const a = num(jAW); const l = num(jLA); const w = num(jWL);
  const M = [[-dA, a, -l], [-a, -dW, w], [l, -w, -dL]]; const half = H / 2;
  const A = M.map((row, i) => row.map((m, j) => (i === j ? 1 : 0) - half * m));
  const B = M.map((row, i) => row.map((m, j) => (i === j ? 1 : 0) + half * m));
  const zNext = solve3(A, B.map((row, i) => dot(row, s) + H * f[i]));
  const energyBefore = 0.5 * dot(s, s); const energyAfter = 0.5 * dot(zNext, zNext);
  const unforced = f.every((x) => x === 0); const conservative = unforced && dA === 0 && dW === 0 && dL === 0;
  const mode = conservative ? 'CONSERVATIVE' : (unforced && q > 0 ? 'DISSIPATIVE' : 'FORCED');
  const conservationError = Math.abs(energyAfter - energyBefore);
  const ok = mode === 'CONSERVATIVE' ? conservationError < 1e-12 * Math.max(1, energyBefore) : (mode === 'DISSIPATIVE' ? (energyBefore === 0 || norm(zNext) < norm(s)) : true);
  return { zNext, energyBefore, energyAfter, normBefore: norm(s), normAfter: norm(zNext), conservationError, mode, ok };
}
