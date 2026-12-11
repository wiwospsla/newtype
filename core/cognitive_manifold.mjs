// core/cognitive_manifold.mjs — 6 维人类认知纤维丛 + 跨维联络桥 + 和乐曲率自检（大包《公式即桥_独立轴的联络_v1》）。
// 铁律：6 条纤维一等平等、不可换算，绝不加权平均成单个总分；每条纤维独立保有状态/原生度量/证据/诊断。
// 联络桥只定义“平移对照规则”，不消灭独立性；和乐检验=绕多维一圈回来看各维是否自洽，冲突上抛不平均。纯计算、不写盘、零 import。
export const COGNITIVE_FIBERS = Object.freeze(['logic', 'math', 'spatial_physical', 'pragmatic', 'aesthetic', 'subjective']);
export const FIBER_STATUSES = Object.freeze(['pass', 'warn', 'fail']);
export const DEFAULT_REQUIRED_FIBERS = Object.freeze(['logic', 'math', 'spatial_physical', 'pragmatic', 'aesthetic']);
const EPS = 1e-9;
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v) => (Number.isFinite(v) ? v : 0);
const over = (v, limit) => Math.max(0, num(v) - limit);
const FIBER_ID_RE = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;
const customIds = (m) => (isRec(m?.customFibers) ? Object.keys(m.customFibers) : []);
const isFiber = (m, f) => typeof f === 'string' && (COGNITIVE_FIBERS.includes(f) || (isRec(m?.customFibers) && Object.hasOwn(m.customFibers, f)));
const allFibers = (m) => [...COGNITIVE_FIBERS, ...customIds(m)]; // 6 个种子纤维 + 全部已注册自定义纤维

/** 创建空多维态：fibers 按纤维名各存一份独立评估，bridges 存跨维联络。 */
export function createManifoldState(subject = '') {
  return { version: 1, subject: String(subject ?? ''), fibers: {}, bridges: [] };
}

const validManifold = (m) => isRec(m) && isRec(m.fibers) && Array.isArray(m.bridges);
export const HIERARCHY_LEVELS = Object.freeze(['low', 'mid', 'high']);

/** 开放动态纤维：fiberId 须是合法标识且不与种子纤维重名；重复注册幂等（保留已有 hierarchy）。 */
export function registerFiber(manifold, fiberId, { description = '', parentFiber = null } = {}) {
  const id = typeof fiberId === 'string' ? fiberId.trim() : '';
  if (!validManifold(manifold) || !FIBER_ID_RE.test(id) || COGNITIVE_FIBERS.includes(id) || id === '__proto__') return { ok: false, error: 'INVALID_FIBER_ID' };
  if (parentFiber !== null && !isFiber(manifold, parentFiber)) return { ok: false, error: 'UNKNOWN_PARENT_FIBER' };
  const cf = (manifold.customFibers ??= {});
  const old = Object.hasOwn(cf, id) ? cf[id] : null;
  cf[id] = { id, description: String(description ?? ''), parentFiber, hierarchy: old?.hierarchy ?? { low: [], mid: [], high: [] } };
  return { ok: true, fiberId: id, customCount: Object.keys(cf).length };
}

const hierOf = (m, f) => (Object.hasOwn(m.customFibers ?? {}, f) ? m.customFibers[f].hierarchy : ((m.seedHierarchy ??= {})[f] ??= { low: [], mid: [], high: [] }));

/** 低→高升华：>=2 条低维实证引用 + 非空原则，写入 hierarchy[targetLevel]（mid|high）。 */
export function liftFiberPrinciple(manifold, fiberId, { lowRefs = [], principle = '', targetLevel = 'mid' } = {}) {
  const refs = (Array.isArray(lowRefs) ? lowRefs : []).map((r) => (typeof r === 'string' ? r.trim() : '')).filter(Boolean);
  const p = typeof principle === 'string' ? principle.trim() : '';
  if (!validManifold(manifold) || !isFiber(manifold, fiberId)) return { ok: false, error: 'INVALID_FIBER' };
  if (!['mid', 'high'].includes(targetLevel)) return { ok: false, error: 'INVALID_LEVEL' };
  if (new Set(refs).size < 2 || !p) return { ok: false, error: 'INSUFFICIENT_EVIDENCE' };
  const h = hierOf(manifold, fiberId);
  h.low = [...new Set([...h.low, ...refs])];
  const entry = { principle: p, lowRefs: [...new Set(refs)] };
  h[targetLevel] = [...h[targetLevel].filter((x) => x.principle !== p), entry];
  return { ok: true, fiber: fiberId, level: targetLevel, entry, counts: { low: h.low.length, mid: h.mid.length, high: h.high.length } };
}

/** 高→低降维：把 high/mid 原则投影成可直接核对的低维检查项清单。 */
export function projectHighToLow(manifold, fiberId, { context = '' } = {}) {
  if (!validManifold(manifold) || !isFiber(manifold, fiberId)) return { ok: false, error: 'INVALID_FIBER' };
  const h = hierOf(manifold, fiberId); const ctx = String(context ?? '').trim();
  const checks = [];
  for (const level of ['high', 'mid']) for (const e of h[level]) {
    checks.push({ fiber: fiberId, level, check: `${ctx ? `[${ctx}] ` : ''}核对原则「${e.principle}」是否成立`, evidenceHint: e.lowRefs.join(' | ') });
  }
  return { ok: true, fiber: fiberId, context: ctx, checks };
}

/** 纤维 ∩ 世界模型交叠整理：纤维需要的领域在世界模型缺失/不确定度 u>=0.45 → 待整理；已验证高维原则 → 可反哺升级。 */
export function reconcileOverlap(manifold, atlasOrWorlds) {
  if (!validManifold(manifold)) return { ok: false, error: 'INVALID_MANIFOLD' };
  const worlds = isRec(atlasOrWorlds?.worlds) ? atlasOrWorlds.worlds : (isRec(atlasOrWorlds) ? atlasOrWorlds : {});
  const overlapWorklist = []; const worldUpgrades = [];
  for (const f of allFibers(manifold)) {
    const nodes = isRec(worlds[f]?.nodes) ? Object.values(worlds[f].nodes) : null;
    const hi = hierOf(manifold, f).high;
    const need = Object.hasOwn(manifold.customFibers ?? {}, f) || hi.length > 0 || Boolean(manifold.fibers[f]);
    if (!need) continue;
    if (!nodes || !nodes.length) overlapWorklist.push({ fiber: f, domain: f, reason: 'WORLD_MODEL_MISSING', suggestedAction: `为 ${f} 建立世界模型节点并补独立 ref 证据` });
    else for (const n of nodes) if ((n?.epistemic?.u ?? 1) >= 0.45) overlapWorklist.push({ fiber: f, domain: f, nodeId: n.id, reason: 'HIGH_UNCERTAINTY', u: n.epistemic?.u ?? 1, suggestedAction: `补物理实测/规范证据压低 ${n.id} 的不确定度` });
    for (const e of hi) worldUpgrades.push({ fiber: f, domain: f, principle: e.principle, lowRefs: [...e.lowRefs], suggestedAction: '作为已验证高维原则反哺世界模型节点（经 upsertWorldNode 落带 ref 的证据）' });
  }
  return { ok: true, overlapWorklist, worldUpgrades };
}

/** 登记某条纤维的独立评估；非法纤维/状态拒收；无 evidenceRef 一律标 ungrounded（空口白话不算已验证）。 */
export function recordFiberEvaluation(manifold, fiber, { status, metrics = {}, evidenceRef = '', note = '' } = {}) {
  if (!validManifold(manifold) || !isFiber(manifold, fiber) || !FIBER_STATUSES.includes(status) || !isRec(metrics)) return { ok: false, error: 'INVALID_FIBER_EVAL' };
  const ref = typeof evidenceRef === 'string' ? evidenceRef.trim() : '';
  const entry = { status, metrics: { ...metrics }, evidenceRef: ref, ungrounded: ref === '', note: String(note ?? '') };
  manifold.fibers[fiber] = entry;
  return { ok: true, fiber, entry };
}

/** 注册跨维联络：transport(fromMetrics,toMetrics)→{consistent,curvature,conflict?}；同名覆盖；from/to 必须是两条不同的合法纤维。 */
export function registerAxisBridge(manifold, { from, to, name, transport } = {}) {
  const nm = typeof name === 'string' ? name.trim() : '';
  if (!validManifold(manifold) || !COGNITIVE_FIBERS.includes(from) || !COGNITIVE_FIBERS.includes(to) || from === to || !nm || typeof transport !== 'function') return { ok: false, error: 'INVALID_BRIDGE' };
  const i = manifold.bridges.findIndex((b) => b.name === nm);
  const bridge = { name: nm, from, to, transport };
  if (i >= 0) manifold.bridges[i] = bridge; else manifold.bridges.push(bridge);
  return { ok: true, name: nm, bridgeCount: manifold.bridges.length };
}

/** 标准联络桥：逻辑结论 vs 数理预算 / 空间物理几何；功能 vs 审美冗余。度量缺省按 0 处理（没量到就不凭空判冲突，缺维由 missingFibers 管）。 */
export const STANDARD_BRIDGES = Object.freeze([
  { name: 'claim_vs_budget', from: 'logic', to: 'math', transport: (_f, t) => { const c = over(t.budgetRatio, 1); return { consistent: c === 0, curvature: c, ...(c ? { conflict: `数理维超预算 ${t.budgetRatio} 倍，逻辑结论不能只凭嘴说稳` } : {}) }; } },
  { name: 'claim_vs_geometry', from: 'logic', to: 'spatial_physical', transport: (_f, t) => { const c = over(t.spanRatio, 1); return { consistent: c === 0, curvature: c, ...(c ? { conflict: `空间物理维超限 ${t.spanRatio} 倍（跨度/承载/尺寸）` } : {}) }; } },
  { name: 'function_vs_form', from: 'pragmatic', to: 'aesthetic', transport: (_f, t) => { const c = over(t.redundancyRatio, 0.3); return { consistent: c === 0, curvature: c, ...(c ? { conflict: `审美维冗余臃肿 ${t.redundancyRatio}（超过 0.3 上限），堆料不等于更好用` } : {}) }; } },
]);
/** 把标准联络桥登记进多维态。 */
export function registerStandardBridges(manifold) {
  return STANDARD_BRIDGES.map((b) => registerAxisBridge(manifold, b));
}

function runBridge(b, fa, fb) {
  try {
    const r = b.transport({ ...fa.metrics }, { ...fb.metrics });
    const consistent = isRec(r) && r.consistent === true;
    const curvature = isRec(r) && Number.isFinite(r.curvature) ? r.curvature : (consistent ? 0 : 1);
    return { name: b.name, from: b.from, to: b.to, consistent: consistent && Math.abs(curvature) <= EPS, curvature, ...(isRec(r) && r.conflict ? { conflict: String(r.conflict) } : {}) };
  } catch (e) { // 桥自己崩了也要曝光成冲突，不吞错
    return { name: b.name, from: b.from, to: b.to, consistent: false, curvature: 1, conflict: `BRIDGE_THROWS: ${String(e?.message ?? e)}` };
  }
}

/** 和乐检验：缺维→DIMENSIONAL_COLLAPSE；跨维曲率非零→NONZERO_CURVATURE_CONFLICT（上抛不平均）；有纤维 fail→FIBER_FAILURE；必需纤维无证据→UNGROUNDED_FIBERS；否则 HOLONOMY_TRIVIAL_COHERENT。返回多维向量，无总分。 */
export function evaluateHolonomy(manifold, { requiredFibers = DEFAULT_REQUIRED_FIBERS } = {}) {
  if (!validManifold(manifold)) return { ok: false, error: 'INVALID_MANIFOLD' };
  const all = allFibers(manifold);
  const req = (Array.isArray(requiredFibers) ? requiredFibers : []).filter((f) => isFiber(manifold, f));
  if (Array.isArray(requiredFibers) && requiredFibers.length > 0 && req.length === 0) return { ok: false, error: 'INVALID_REQUIRED_FIBERS', invalidFibers: requiredFibers };
  const required = req.length ? [...new Set(req)] : [...DEFAULT_REQUIRED_FIBERS];
  const vector = Object.fromEntries(all.map((f) => [f, manifold.fibers[f] ? { ...manifold.fibers[f] } : { status: 'missing', metrics: {}, evidenceRef: '', ungrounded: false, note: '' }]));
  const missingFibers = required.filter((f) => !manifold.fibers[f]);
  const failedFibers = all.filter((f) => manifold.fibers[f]?.status === 'fail');
  const warnFibers = all.filter((f) => manifold.fibers[f]?.status === 'warn');
  const ungroundedFibers = required.filter((f) => manifold.fibers[f]?.ungrounded === true);
  const bridgeResults = []; const skippedBridges = [];
  for (const b of manifold.bridges) {
    const fa = manifold.fibers[b.from]; const fb = manifold.fibers[b.to];
    if (!fa || !fb) { skippedBridges.push({ name: b.name, from: b.from, to: b.to, reason: 'FIBER_MISSING' }); continue; }
    bridgeResults.push(runBridge(b, fa, fb));
  }
  const curvatures = bridgeResults.filter((r) => !r.consistent); // consistent 已在 runBridge 里折进 |curvature|<=EPS
  const flags = [];
  if (missingFibers.length) flags.push('DIMENSIONAL_COLLAPSE');
  if (curvatures.length) flags.push('NONZERO_CURVATURE_CONFLICT');
  if (failedFibers.length) flags.push('FIBER_FAILURE');
  if (ungroundedFibers.length) flags.push('UNGROUNDED_FIBERS');
  const verdict = flags[0] ?? 'HOLONOMY_TRIVIAL_COHERENT';
  const directive = {
    DIMENSIONAL_COLLAPSE: `只覆盖了部分维度，必须补测：${missingFibers.join(',')}（不许只用一维线性文本硬撑）`,
    NONZERO_CURVATURE_CONFLICT: `跨维冲突不许平均掩盖：${curvatures.map((c) => `${c.name}(${c.conflict ?? c.curvature})`).join('；')}`,
    FIBER_FAILURE: `这些维度自己就失败了：${failedFibers.join(',')}`,
    UNGROUNDED_FIBERS: `这些维度没有证据引用，只算空口：${ungroundedFibers.join(',')}`,
    HOLONOMY_TRIVIAL_COHERENT: '绕多维一圈回来各维自洽',
  }[verdict];
  return { ok: true, readOnly: true, verdict, flags, requiredFibers: required, vector, missingFibers, failedFibers, warnFibers, ungroundedFibers, curvatures, bridgeResults, skippedBridges, directive };
}

const fill = (m, spec) => { for (const [f, s] of Object.entries(spec)) recordFiberEvaluation(m, f, { evidenceRef: `selfcheck:${f}`, ...s }); return m; };
const allPass = () => Object.fromEntries(COGNITIVE_FIBERS.map((f) => [f, { status: 'pass', metrics: { budgetRatio: 0.8, spanRatio: 0.7, redundancyRatio: 0.1 } }]));

/** 内置自检：①1 维线性坍缩被拦 ②造桥跨维曲率冲突被精确曝光 ③6 维自洽通过。 */
export function manifoldSelfCheck() {
  const run = (spec) => { const m = createManifoldState('selfcheck'); registerStandardBridges(m); return evaluateHolonomy(fill(m, spec)); };
  const collapse = run({ logic: { status: 'pass' } });
  const conflict = run({ ...allPass(), math: { status: 'fail', metrics: { budgetRatio: 1.4 } }, spatial_physical: { status: 'warn', metrics: { spanRatio: 1.3 } }, aesthetic: { status: 'warn', metrics: { redundancyRatio: 0.6 } } });
  const coherent = run(allPass());
  const ok = collapse.verdict === 'DIMENSIONAL_COLLAPSE' && conflict.verdict === 'NONZERO_CURVATURE_CONFLICT' && conflict.curvatures.length === 3 && coherent.verdict === 'HOLONOMY_TRIVIAL_COHERENT';
  return { ok, cases: { collapse: { verdict: collapse.verdict, missingFibers: collapse.missingFibers }, conflict: { verdict: conflict.verdict, curvatures: conflict.curvatures.map((c) => c.name) }, coherent: { verdict: coherent.verdict } } };
}
