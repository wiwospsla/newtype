// core/mental_simulator.mjs — 思维中间层（零 import · 纯函数 · 不读盘写盘 · 拆掉本层其他模块照跑）
// 世界模型形状 →[① 目的势面裁剪 ② 见微知著换坐标跃迁 ③ Dyna-Mind 脑内反事实预演]→ ④ 行为树编译 → ⑤ 回执预测误差校准
const arr = (v) => (Array.isArray(v) ? v : []);
const strs = (v) => arr(v).map((x) => String(x ?? '').trim()).filter(Boolean);
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const num = (v, d) => (v == null || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const nodeOf = (n) => ({ id: String(n.id), label: String(n.label ?? n.id), domain: String(n.domain ?? ''), pre: strs(n.pre), post: strs(n.post), tags: strs(n.tags), action: String(n.action || n.id), reliability: clamp01(num(n.reliability, 0.5)), isSorry: n.isSorry === true });
const nodesOf = (ws) => arr(ws).filter((n) => n && typeof n === 'object' && n.id).map(nodeOf);
const stepOf = (s) => { const o = typeof s === 'string' ? { action: s } : s && typeof s === 'object' ? s : {}; return { ...o, action: String(o.action ?? o.id ?? ''), pre: strs(o.pre), post: strs(o.post), irreversible: o.irreversible === true || o.rollbackCost === 'irreversible' }; };
/** 回执行归一：兼容 {ok} / {status} / {payload:{...}}；明确失败状态字符串判失败 */
const FAIL_STATUS_RE = /^(?:error|err|fail|failed|failure|rejected|aborted|timeout|timed_out|denied|blocked)$/i;
const rcpt = (r) => {
  const x = r && typeof r === 'object' ? { ...(r.payload && typeof r.payload === 'object' ? r.payload : {}), ...r } : {};
  const rawSt = x.status ?? x.httpStatus;
  const st = num(rawSt, null);
  const strFail = typeof rawSt === 'string' && FAIL_STATUS_RE.test(rawSt.trim());
  return { action: String(x.action ?? x.tool ?? x.name ?? ''), ok: typeof x.ok === 'boolean' ? x.ok : st !== null ? st < 400 : !strFail && x.success !== false && !x.error };
};

/** ① 目的势面裁剪：给世界形状戴上目的 P 的眼镜。potential=1/到目标的因果深度；inHorizon=【直接可执行】前置全被初始 knownFacts 覆盖且非 sorry（missing 即 directMissing）；closureReachable=【闭包可达】前置被 knownFacts 或前序节点产出的 post 覆盖（closureMissing 只列闭包后仍缺的）；residualR=没照到的显式剩余（按直接缺失） */
export function projectPurposePotential(_o = {}) { const { worldNodes = [], goalPosts = [], knownFacts = [] } = _o ?? {};
  const ns = nodesOf(worldNodes); const goals = new Set(strs(goalPosts)); const facts = new Set(strs(knownFacts));
  const producers = new Map();
  for (const n of ns) for (const p of n.post) (producers.get(p) ?? producers.set(p, []).get(p)).push(n);
  const depth = new Map(); let frontier = ns.filter((n) => n.post.some((p) => goals.has(p)));
  for (let d = 1; frontier.length; d++) {
    const next = [];
    for (const n of frontier) if (!depth.has(n.id)) { depth.set(n.id, d); for (const p of n.pre) next.push(...arr(producers.get(p)).filter((x) => !depth.has(x.id))); }
    frontier = next;
  }
  // 前向闭包：从 knownFacts 出发，只有前置全满足的非 sorry 节点才能“发火”并产出 post；graphConnected 只说图上相连，reachableGoal 才说真能走通
  const have = new Set(facts); const fired = new Set();
  for (let again = true; again;) { again = false; for (const n of ns) if (!fired.has(n.id) && !n.isSorry && n.pre.every((p) => have.has(p))) { fired.add(n.id); n.post.forEach((p) => have.add(p)); again = true; } }
  const nodes = ns.map((n) => {
    const missing = n.pre.filter((p) => !facts.has(p)); const closureMissing = n.pre.filter((p) => !have.has(p)); const d = depth.get(n.id);
    return { id: n.id, potential: d ? r6(1 / d) : 0, inHorizon: missing.length === 0 && !n.isSorry, inClosureHorizon: fired.has(n.id), directMissing: missing, closureMissing, closureReachable: closureMissing.length === 0 && !n.isSorry, residualR: [...missing.map((p) => `missing:${p}`), ...(n.isSorry ? [`sorry:${n.id}`] : [])] };
  });
  const graphConnected = nodes.some((x) => x.potential > 0);
  const reachableGoal = ns.some((n) => fired.has(n.id) && n.post.some((p) => goals.has(p)));
  const frontierIds = nodes.filter((x) => x.inHorizon && x.potential > 0).sort((a, b) => b.potential - a.potential || a.id.localeCompare(b.id)).map((x) => x.id);
  return { ok: true, nodes, horizon: nodes.filter((x) => x.inHorizon).map((x) => x.id), closureHorizon: nodes.filter((x) => x.closureReachable).map((x) => x.id), reachableNodes: [...fired], frontier: frontierIds, residualR: [...new Set(nodes.flatMap((x) => x.residualR))],
    graphConnected, reachableGoal, missingHardPre: graphConnected && !reachableGoal ? [...new Set(ns.filter((n) => depth.has(n.id)).flatMap((n) => n.pre).filter((p) => !have.has(p)))] : [] };
}

/** ② 见微知著换坐标跃迁（换纤维图册 + 辅助引理）：常规路全堵才触发；找共享 post 且带正交维度（标签/领域不在死路里）的可借节点，最多 3 个 */
export function proposeCoordinateJump(_o = {}) { const { blockedRoutes = [], worldNodes = [], goalPosts = [] } = _o ?? {};
  const blocked = arr(blockedRoutes).filter((b) => b && typeof b === 'object');
  if (!blocked.length) return { ok: true, triggered: false, jumpCandidates: [], exhausted: false };
  const goals = new Set(strs(goalPosts));
  const deadIds = new Set(blocked.map((b) => String(b.id ?? b.nodeId ?? '')));
  const deadTags = new Set(blocked.flatMap((b) => [...strs(b.tags), ...(b.domain ? [String(b.domain)] : [])]));
  const deadPosts = new Set(blocked.flatMap((b) => strs(b.post)));
  const cands = [];
  for (const n of nodesOf(worldNodes)) {
    if (deadIds.has(n.id) || n.isSorry || n.reliability <= 0) continue;
    const sharedGoal = n.post.filter((p) => goals.has(p));
    const shared = [...new Set([...sharedGoal, ...n.post.filter((p) => deadPosts.has(p))])];
    const axes = [...n.tags, ...(n.domain ? [n.domain] : [])]; const ortho = axes.filter((t) => !deadTags.has(t));
    if (!shared.length || !ortho.length) continue;
    const score = r6(n.reliability * (sharedGoal.length ? 1 : 0.6) * (ortho.length / axes.length));
    cands.push({ id: n.id, fromDomain: n.domain, sharedPosts: shared, orthogonalTags: ortho, score, auxiliaryLemma: `借用【${n.domain || '异域'}】${n.label}：经共享 post「${shared.join('/')}」绕开已堵维度[${[...deadTags].join(',') || '无'}]（辅助引理·换纤维图册）` });
  }
  cands.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const jumpCandidates = cands.slice(0, 3);
  return { ok: true, triggered: true, blockedCount: blocked.length, jumpCandidates, exhausted: jumpCandidates.length === 0 };
}

const IRREV = /rm\s+-rf|drop\s+(table|database)|force[-\s]?push|reset\s+--hard|format\s+[a-z]:|truncate\s+table|不可逆|删库/i;
const hit = (pat, text) => { if (pat instanceof RegExp) { pat.lastIndex = 0; return pat.test(text); } const p = String(typeof pat === 'string' ? pat : pat?.pattern ?? pat?.text ?? pat?.rule ?? '').trim().toLowerCase(); return p !== '' && text.toLowerCase().includes(p); };
/** 单步风险 = (历史同动作失败数 + 2×(1−节点可靠度)) / (历史同动作次数 + 2)：无历史时退化为 1−可靠度，历史越多越信回执 */
const stepRisk = (s, hist) => { if (!s.action) return r6(1 - clamp01(num(s.reliability, 0.8))); /* 空 action 无身份，绝不与同为空的无名回执串通 */ const h = hist.filter((r) => r.action === s.action); return r6((h.filter((r) => !r.ok).length + (1 - clamp01(num(s.reliability, 0.8))) * 2) / (h.length + 2)); };

/** ③ Dyna-Mind 脑内反事实预演：不烧 token，用节点可靠度 + 历史回执失败率 + 负空间禁区快进推演每条候选路径 */
export function simulatePathsCounterfactual(_o = {}) { const { candidatePaths = [], tabooPatterns = [], receiptHistory = [], maxRisk = 0.6 } = _o ?? {};
  const hist = arr(receiptHistory).map(rcpt); const taboos = arr(tabooPatterns);
  const ranked = []; const prunedReasons = []; const needsPrereq = [];
  arr(candidatePaths).forEach((p, i) => {
    if (!p || typeof p !== 'object') return;
    const id = String(p.id ?? `path-${i}`); const steps = arr(p.steps).map(stepOf);
    if (!steps.length) { prunedReasons.push({ id, verdict: 'PRUNED_EMPTY', reason: '路径没有任何步骤' }); return; }
    const text = [id, ...steps.map((s) => `${s.action} ${s.post.join(' ')}`)].join(' | ');
    const bad = taboos.find((t) => hit(t, text)); const irr = steps.find((s) => s.irreversible || IRREV.test(s.action));
    if (bad !== undefined || irr) { prunedReasons.push({ id, verdict: 'PRUNED_TABOO_OR_IRREVERSIBLE', reason: bad !== undefined ? `命中负空间禁区:${String(bad?.pattern ?? bad?.text ?? bad?.rule ?? bad).slice(0, 60)}` : `不可逆高危动作:${irr.action}` }); return; }
    // 缺硬前置（missingPre / unresolved / preSatisfied===false）的路径只能去补前置或先探查，绝不当 winner 行动方案
    const missingPre = [...new Set([...strs(p.missingPre), ...strs(p.unresolved)])];
    if (missingPre.length > 0 || p.preSatisfied === false) { const row = { id, verdict: 'NEEDS_PROBE_OR_PREREQ', missingPre, reason: `缺硬前置:${missingPre.join('/') || '(preSatisfied=false)'}，先补前置或探查` }; needsPrereq.push(row); prunedReasons.push(row); return; }
    const succ = steps.reduce((a, s) => a * (1 - stepRisk(s, hist)), 1);
    const predictedRisk = r6(1 - succ); const expectedValue = r6(succ * num(p.gain, 1) - predictedRisk * num(p.failCost, 0.5) - 0.02 * steps.length);
    if (predictedRisk > maxRisk) { prunedReasons.push({ id, verdict: 'PRUNED_HIGH_RISK', reason: `预测风险 ${predictedRisk} > 上限 ${maxRisk}` }); return; }
    ranked.push({ ...p, id, steps, predictedRisk, expectedValue });
  });
  ranked.sort((a, b) => b.expectedValue - a.expectedValue || a.id.localeCompare(b.id));
  return { ok: true, winner: ranked[0] ?? null, ranked, prunedReasons, needsPrereq, verdict: ranked.length ? 'WINNER' : needsPrereq.length ? 'NEEDS_PROBE_OR_PREREQ' : 'NO_SAFE_PATH' };
}

/** ④ 胜出路径冻结编译为可执行行为树：Selector[ Sequence{pre,steps[{action,post,verifyHook}],rollback}, fallbackBranch ] */
export function compileWinnerToBehaviorTree(winner, { fallbackPlan = null } = {}) {
  if (!winner || typeof winner !== 'object' || !arr(winner.steps).length) return { ok: false, error: 'NO_WINNER', tree: null };
  const seq = (id, plan) => {
    const steps = arr(plan.steps).map(stepOf); const made = new Set(); const pre = new Set(strs(plan.pre));
    for (const s of steps) { s.pre.forEach((p) => { if (!made.has(p)) pre.add(p); }); s.post.forEach((p) => made.add(p)); }
    return { type: 'Sequence', id, pre: [...pre], steps: steps.map((s) => ({ action: s.action, post: s.post, verifyHook: String(s.verifyHook || `verify:${s.post.join('&') || s.action}`) })), rollback: [...steps].reverse().map((s) => String(s.rollback || `undo:${s.action}`)) };
  };
  const id = String(winner.id ?? 'winner');
  const fallbackBranch = arr(fallbackPlan?.steps).length ? seq(`${id}:fallback`, fallbackPlan) : { type: 'Action', action: 'escalate_to_human', post: ['escalated'], reason: 'NO_FALLBACK_PLAN' };
  return { ok: true, pathId: id, stepCount: winner.steps.length, tree: { type: 'Selector', children: [seq(id, winner), fallbackBranch] } };
}

/** ⑤ 预测误差校准：脑内预演 vs 网关真实回执；预测与现实相反 = surpriseSignal，供反哺世界模型可靠度与经验飞轮 */
export function calibrateSimulatorFromReceipt(prediction, actualReceipt) {
  if (!prediction || typeof prediction !== 'object' || !actualReceipt || typeof actualReceipt !== 'object') return { ok: false, error: 'INVALID_CALIBRATION_INPUT' };
  const pSucc = 1 - clamp01(num(prediction.predictedRisk, 0.5)); const real = rcpt(actualReceipt);
  const predictedOk = typeof prediction.predictedOk === 'boolean' ? prediction.predictedOk : pSucc >= 0.5;
  const surpriseSignal = predictedOk !== real.ok; const predictionError = r6(Math.abs(pSucc - (real.ok ? 1 : 0)));
  const action = real.action || String(prediction.action ?? '');
  return { ok: true, predictionError, surpriseSignal, direction: !surpriseSignal ? 'CALIBRATED' : predictedOk ? 'OVER_OPTIMISTIC' : 'OVER_PESSIMISTIC',
    learning: surpriseSignal ? { target: 'world_model_reliability', pathId: String(prediction.pathId ?? ''), action, delta: r6((real.ok ? 1 - pSucc : -pSucc) * 0.5) } : null, receiptRow: { action, ok: real.ok },
    atlasFeedback: surpriseSignal ? { domain: String(prediction.domain || 'gateway_runtime'), id: String(prediction.id || `exec:${action}`), action, supports: real.ok, sourceTier: 'physical_test', ref: `surprise:${actualReceipt.hash ? `receipt#${actualReceipt.seq ?? ''}:${String(actualReceipt.hash).slice(0, 12)}` : prediction.pathId || action}`, surpriseDelta: r6((real.ok ? 1 - pSucc : -pSucc) * 0.5) } : null };
}

/** 从世界节点反推候选路径：对每个能产出目标 post 的节点，沿 pre 逐级拉最可靠的生产者成链；拉不到的前置记入 unresolved（预演时每缺一个成功率减半） */
export function derivePathsFromWorld(_o = {}) { const { worldNodes = [], goalPosts = [], knownFacts = [], maxPaths = 6 } = _o ?? {};
  const ns = nodesOf(worldNodes).filter((n) => !n.isSorry); const goals = new Set(strs(goalPosts));
  const best = (p, used) => ns.filter((n) => n.post.includes(p) && !used.has(n.id)).sort((a, b) => b.reliability - a.reliability || a.id.localeCompare(b.id))[0];
  const paths = [];
  for (const g of ns.filter((n) => n.post.some((p) => goals.has(p)))) {
    const used = new Set([g.id]); const chain = [g]; const have = new Set(strs(knownFacts)); const unresolved = [];
    let i = 0;
    for (; i < chain.length && chain.length < 8; i++) for (const p of chain[i].pre) {
      if (have.has(p)) continue;
      const b = best(p, used);
      if (b) { used.add(b.id); chain.push(b); b.post.forEach((x) => have.add(x)); } else if (!unresolved.includes(p)) unresolved.push(p);
    }
    // 链长到 8 提前截断时，剩余未展开节点的前置不能静默丢：不在 have 里的一律记入 unresolved
    for (; i < chain.length; i++) for (const p of chain[i].pre) if (!have.has(p) && !unresolved.includes(p)) unresolved.push(p);
    paths.push({ id: `via:${g.id}`, unresolved, steps: chain.reverse().map((n) => ({ nodeId: n.id, action: n.action, pre: n.pre, post: n.post, reliability: n.reliability })) });
  }
  return { ok: true, paths: paths.slice(0, Math.max(0, num(maxPaths, 6))) };
}
