// core/goodview_ops_geometry.mjs — 好视图几何类算子 4 个（零 import · 纯确定性函数 · <=195 行）
// laplacianScaleLift 拉普拉斯重整化升维 / nonAbelianCommutator 非交换换序子 / counterfactualQuotient 反事实商 / spectralCycleDetect 周期震荡检测
// 每个算子都产出 actionSignal { whatToDo, whichTool, expectedBehavior, injectPrompt }：结果必须能驱动 AI 下一步，不只吐数字。
const num = (v, d = 0) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d);
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const sig = (op, whatToDo, whichTool, expectedBehavior) => ({ whatToDo, whichTool, expectedBehavior, injectPrompt: `[好视图算子·${op}] ${whatToDo}（建议工具：${whichTool}；期望行为：${expectedBehavior}）` });
const bad = (op, error) => ({ ok: false, error, actionSignal: sig(op, `输入不合法(${error})，补全参数后重算，不要凭空下结论`, op, '带上完整参数重新调用该算子') });

/**
 * 拉普拉斯重整化升维：L=D-A，z=e^{-τL}s0 用多步显式欧拉逼近（k=max(1,ceil(2τ·dmax))，η=τ/k，I-ηL 特征值∈[0,1] 不发散）；
 * 各连通分量内从单点起做最小极差凝聚：每次合并并集极差(max z-min z)最小且严格<threshold 的两簇，并列取最小节点编号裁决。
 * 输入 adjacency（n×n 对称非负矩阵）或 edges [[i,j,w]]，加 n 与 s0。
 */
export function laplacianScaleLift(o) { const { adjacency = null, edges = [], n = null, s0 = [], tau = 1, threshold = 1 } = o && typeof o === 'object' ? o : {};
  const sv = Array.isArray(s0) ? s0.map((x) => num(x, NaN)) : [];
  const N = Number.isInteger(n) ? n : Array.isArray(adjacency) ? adjacency.length : sv.length;
  if (!(N >= 1) || sv.length !== N || sv.some((x) => !Number.isFinite(x))) return bad('laplacianScaleLift', 'BAD_S0_OR_SIZE');
  const t = num(tau, NaN); const th = num(threshold, NaN);
  if (!(t > 0) || !(th > 0)) return bad('laplacianScaleLift', 'BAD_TAU_OR_THRESHOLD');
  const A = Array.from({ length: N }, () => new Array(N).fill(0));
  const put = (i, j, w) => { if (i === j || !(w > 0) || !(i >= 0 && i < N && j >= 0 && j < N)) return; A[i][j] = Math.max(A[i][j], w); A[j][i] = Math.max(A[j][i], w); };
  if (Array.isArray(adjacency)) for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) put(i, j, Math.max(num(adjacency[i]?.[j]), num(adjacency[j]?.[i])));
  for (const e of Array.isArray(edges) ? edges : []) put(num(e?.[0], -1), num(e?.[1], -1), num(e?.[2], 1));
  const deg = A.map((row) => row.reduce((a, b) => a + b, 0));
  const dmax = Math.max(0, ...deg); const k = Math.max(1, Math.ceil(2 * t * dmax)); const eta = t / k;
  let z = sv.slice();
  for (let s = 0; s < k; s++) z = z.map((zi, i) => zi - eta * (deg[i] * zi - A[i].reduce((a, w, j) => a + w * z[j], 0))); // z ← (I-ηL)z
  const comp = new Array(N).fill(-1); let cc = 0; // 连通分量（按最小节点编号编号）
  for (let i = 0; i < N; i++) { if (comp[i] >= 0) continue; const st = [i]; comp[i] = cc; while (st.length) { const u = st.pop(); for (let v = 0; v < N; v++) if (A[u][v] > 0 && comp[v] < 0) { comp[v] = cc; st.push(v); } } cc++; }
  const clusters = [];
  for (let c = 0; c < cc; c++) {
    let cl = []; for (let i = 0; i < N; i++) if (comp[i] === c) cl.push([i]);
    const range = (a, b) => { const v = [...a, ...b].map((i) => z[i]); return Math.max(...v) - Math.min(...v); };
    for (;;) {
      let best = null;
      for (let a = 0; a < cl.length; a++) for (let b = a + 1; b < cl.length; b++) {
        const r = range(cl[a], cl[b]); if (!(r < th)) continue;
        if (!best || r < best.r - 1e-12) best = { a, b, r }; // 簇按最小节点编号升序排列，扫描序即并列裁决序
      }
      if (!best) break;
      const merged = [...cl[best.a], ...cl[best.b]].sort((x, y) => x - y);
      cl = cl.filter((_, idx) => idx !== best.a && idx !== best.b); cl.push(merged); cl.sort((x, y) => x[0] - y[0]);
    }
    clusters.push(...cl);
  }
  clusters.sort((x, y) => x[0] - y[0]);
  const macroSignals = clusters.map((nodes, id) => { const v = nodes.map((i) => z[i]); return { id, nodes, mean: r6(v.reduce((a, b) => a + b, 0) / v.length), range: r6(Math.max(...v) - Math.min(...v)) }; });
  const compressionRatio = r6(clusters.length / N);
  const actionSignal = compressionRatio < 1
    ? sig('laplacianScaleLift', `把 ${N} 个节点按 ${clusters.length} 个宏观簇处理，先逐簇验证而不是逐节点`, 'laplacianScaleLift', `工作量降到 ${(compressionRatio * 100).toFixed(0)}%，每簇抽 1 个代表验证后再推广`)
    : sig('laplacianScaleLift', '各节点信号差异都超过阈值，无法合并，保持逐点处理', 'laplacianScaleLift', '不要强行粗粒化，逐点验证');
  return { ok: true, z: z.map(r6), clusters, macroSignals, compressionRatio, steps: k, actionSignal };
}

const mm = (A, B) => A.map((row) => B[0].map((_, j) => row.reduce((s, v, k) => s + v * B[k][j], 0)));
const isMat = (M) => Array.isArray(M) && M.length > 0 && M.every((r) => Array.isArray(r) && r.length === M.length && r.every((x) => Number.isFinite(Number(x))));

/** 非交换换序子：[A,B]=AB-BA 的 Frobenius 范数；matrices 或对向量 state 的函数算子均可。范数>eps = 顺序会改变结果，必须固定顺序 */
export function nonAbelianCommutator(o) { const { opA, opB, state = null, eps = 1e-9 } = o && typeof o === 'object' ? o : {};
  let ab; let ba;
  if (typeof opA === 'function' && typeof opB === 'function') {
    if (!Array.isArray(state) || state.some((x) => !Number.isFinite(Number(x)))) return bad('nonAbelianCommutator', 'FUNCTION_OPS_NEED_VECTOR_STATE');
    ab = opB(opA(state.map(Number))); ba = opA(opB(state.map(Number)));
    if (!Array.isArray(ab) || !Array.isArray(ba) || ab.length !== ba.length) return bad('nonAbelianCommutator', 'OPS_MUST_RETURN_SAME_LENGTH_VECTOR');
    ab = [ab.map(Number)]; ba = [ba.map(Number)];
  } else {
    if (!isMat(opA) || !isMat(opB) || opA.length !== opB.length) return bad('nonAbelianCommutator', 'BAD_MATRICES');
    const a = opA.map((r) => r.map(Number)); const b = opB.map((r) => r.map(Number)); ab = mm(a, b); ba = mm(b, a); // 约定 [A,B]=AB-BA
  }
  const diff = ab.map((row, i) => row.map((v, j) => v - ba[i][j]));
  const norm = Math.sqrt(diff.flat().reduce((s, v) => s + v * v, 0));
  const commutes = !(norm > num(eps, 1e-9));
  const actionSignal = commutes
    ? sig('nonAbelianCommutator', '两步可交换，先后顺序不影响结果，可并行或任意排序', 'nonAbelianCommutator', '不必为顺序花验证成本')
    : sig('nonAbelianCommutator', `两步不可交换(‖[A,B]‖=${r6(norm)})，必须固定先后顺序并每步验证`, 'run_node_test', '按既定顺序逐步执行，不要并行或调换，每步后立即验证');
  return { ok: true, commutes, commutatorNorm: r6(norm), commutator: diff.map((r) => r.map(r6)), actionSignal };
}

const dist = (a, b) => { const x = [].concat(a); const y = [].concat(b); return x.length !== y.length ? Infinity : Math.max(0, ...x.map((v, i) => Math.abs(num(v, NaN) - num(y[i], NaN)))); };

/** 反事实商：动作按「结果是否与基线（不做）等价」取商。等价于基线的动作 = 去掉也不影响结果，是冗余步；其余按结果归类 */
export function counterfactualQuotient(o) { const { baseline, actions = [], tol = 1e-9 } = o && typeof o === 'object' ? o : {};
  const list = Array.isArray(actions) ? actions.filter((a) => a && a.id !== undefined) : [];
  if (baseline === undefined || !list.length) return bad('counterfactualQuotient', 'NEED_BASELINE_AND_ACTIONS');
  const t = Math.max(0, num(tol, 1e-9)); const redundant = []; const classes = [];
  for (const a of list) {
    const d0 = dist(a.outcome, baseline);
    if (Number.isNaN(d0)) return bad('counterfactualQuotient', 'NON_NUMERIC_OUTCOME');
    if (d0 <= t) { redundant.push(String(a.id)); continue; }
    const cls = classes.find((c) => dist(c.outcome, a.outcome) <= t);
    if (cls) cls.ids.push(String(a.id)); else classes.push({ outcome: a.outcome, ids: [String(a.id)] });
  }
  const effectiveCount = classes.length;
  const actionSignal = redundant.length
    ? sig('counterfactualQuotient', `动作 ${redundant.join('、')} 去掉后结果不变，删掉或跳过，把精力给真正改变结果的 ${effectiveCount} 类动作`, 'counterfactualQuotient', '只执行每个等价类里的一个代表动作，冗余动作不再重复做')
    : sig('counterfactualQuotient', `${list.length} 个动作分成 ${effectiveCount} 类不同后果，每类只需验证一个代表`, 'counterfactualQuotient', '每个等价类取一个代表执行，不重复尝试同后果动作');
  return { ok: true, redundant, classes: classes.map((c) => ({ ids: c.ids, outcome: c.outcome })), effectiveCount, quotientRatio: r6(effectiveCount / list.length), actionSignal };
}

/** 对基向量组做修正 Gram-Schmidt（两遍、自动丢弃线性相关向量），返回 y 投影后的残差平方和；比解法方程稳，且联合基共线(Σ指示=1)也安全 */
function residualSS(y, basis) {
  const Q = [];
  for (const v0 of basis) {
    let v = v0.slice();
    for (let pass = 0; pass < 2; pass++) for (const q of Q) { const d = v.reduce((s, x, i) => s + x * q[i], 0); v = v.map((x, i) => x - d * q[i]); }
    const nv = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
    if (nv > 1e-9) Q.push(v.map((x) => x / nv));
  }
  let r = y.slice();
  for (const q of Q) { const d = r.reduce((s, x, i) => s + x * q[i], 0); r = r.map((x, i) => x - d * q[i]); }
  return { R: r.reduce((s, x) => s + x * x, 0), resid: r };
}

/**
 * 联合线性+模 p 相位残差周期震荡检测（N≥6）：先对 {1,n} 回归得 R0；R0≤ε → 恒/线性趋势，严格 oscillating:false；
 * 否则对 p∈[2,⌊N/2⌋] 加 p 个相位指示基求 R_p；存在 R_p≤0.15·R0 即判震荡，取 R_p/R0 最小的 p 为 dominantPeriod。另附 R0 残差的实数 DFT 主周期作参考。
 */
export function spectralCycleDetect(series = [], o) { const { epsilon = 1e-9, ratio = 0.15 } = o && typeof o === 'object' ? o : {};
  const y = Array.isArray(series) ? series.map((x) => num(x, NaN)) : [];
  const N = y.length;
  if (N < 6 || y.some((x) => !Number.isFinite(x))) return bad('spectralCycleDetect', 'NEED_6_FINITE_POINTS');
  const idx = y.map((_, i) => i); const one = y.map(() => 1);
  const { R: R0, resid } = residualSS(y, [one, idx]);
  if (R0 <= num(epsilon, 1e-9)) {
    return { ok: true, oscillating: false, dominantPeriod: null, R0, residualRatios: {}, dftPeriod: null, actionSignal: sig('spectralCycleDetect', '序列是常量或纯线性趋势，没有周期震荡，继续当前方向推进', 'spectralCycleDetect', '正常推进，不必换路径') };
  }
  const ratios = {}; let bestP = null; let bestRatio = Infinity;
  for (let p = 2; p <= Math.floor(N / 2); p++) {
    const ind = Array.from({ length: p }, (_, c) => idx.map((n) => (n % p === c ? 1 : 0)));
    const q = residualSS(y, [one, idx, ...ind]).R / R0; ratios[p] = r6(q);
    if (q < bestRatio - 1e-12) { bestRatio = q; bestP = p; }
  }
  let dftK = 0; let dftBest = -1; // R0 残差的实数 DFT，k=1..⌊N/2⌋ 取功率最大的频点（仅参考）
  for (let k = 1; k <= Math.floor(N / 2); k++) {
    const re = resid.reduce((s, x, n) => s + x * Math.cos((2 * Math.PI * k * n) / N), 0); const im = resid.reduce((s, x, n) => s - x * Math.sin((2 * Math.PI * k * n) / N), 0);
    const pw = re * re + im * im; if (pw > dftBest + 1e-12) { dftBest = pw; dftK = k; }
  }
  const oscillating = bestRatio <= num(ratio, 0.15);
  const dominantPeriod = oscillating ? bestP : null;
  const actionSignal = oscillating
    ? sig('spectralCycleDetect', `最近结果以周期 ${dominantPeriod} 来回震荡，停止重复同类修补，回退到上个稳定点并换一条路径`, 'creative_bridge', '下一步必须改变策略(换文件/换假设/先跑测试取证)，不再重复上 2 步的做法')
    : sig('spectralCycleDetect', '没有发现稳定周期，震荡不成立，按当前进度继续', 'spectralCycleDetect', '继续推进并保持每步验证');
  return { ok: true, oscillating, dominantPeriod, bestRatio: r6(bestRatio), R0: r6(R0), residualRatios: ratios, dftPeriod: dftK ? r6(N / dftK) : null, actionSignal };
}
