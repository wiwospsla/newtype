// core/morphable_conduit_net.mjs — 可收缩·可变形·可卷曲的立体神经传导网：链接世界模型（信念/教训）与态（任务/动作）的"管道"。
// 神经性质：兴奋/抑制极性、tanh 非线性饱和、侧抑制、不应期防自激、闭式液态衰减 1/(1+tau)、赫布/反赫布塑性、高曲率卷曲阻抗。
// 收缩成泡后外部连线重定向到 bubble:<group> 继续中继传递，内部原始节点与边原样封存在 folded[group]，展开 100% 还原。
// 零 npm 依赖、零相对 import；propagate / snapshot 纯只读；落盘 tmp+renameSync 原子写；坏盘降级为安全空网。
import fs from 'node:fs';
import path from 'node:path';

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const isId = (s) => typeof s === 'string' && s.trim() !== '';
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const impedance = (curvature) => 1 - 0.7 * curvature;

export const createConduitNet = () => ({ version: 1, nodes: {}, pipes: {}, folded: {}, ticks: 0 });

/** 读盘：缺文件 / 坏 JSON / 结构不对 → 安全空网；其它 IO 错误（权限等）照常抛出，不吞 */
export function loadConduitNet(file) {
  if (!fs.existsSync(file)) return createConduitNet();
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (e) {
    if (e instanceof SyntaxError) return createConduitNet(); throw e; }
  if (!isRec(raw) || !isRec(raw.nodes) || !isRec(raw.pipes)) return createConduitNet();
  return { version: 1, nodes: raw.nodes, pipes: raw.pipes, folded: isRec(raw.folded) ? raw.folded : {}, ticks: num(raw.ticks, 0) };
}

/** 原子写盘：先写同目录 tmp 再 renameSync 替换，半截文件不会出现在正式路径上 */
export function saveConduitNet(file, net) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(net, null, 1), 'utf8');
  fs.renameSync(tmp, file);
  return file;
}

const list = (v) => (Array.isArray(v) ? v : []);
const bubbleOf = (g) => `bubble:${g}`;

/** 收缩：一组节点 → 超节点泡；内部节点与边、边界边原貌封存在 folded[groupId]；外部边重定向到泡，信号仍可穿泡中继 */
export function foldSubgraph(net, groupId, nodeIds) {
  const ids = [...new Set(list(nodeIds))];
  if (!isId(groupId) || net.folded[groupId] || !ids.length || !ids.every((n) => net.nodes[n])) return { ok: false, error: 'INVALID_FOLD' };
  const inG = new Set(ids); const bid = bubbleOf(groupId);
  const rec = { nodes: {}, pipes: {}, boundary: {} };
  for (const n of ids) { rec.nodes[n] = net.nodes[n]; delete net.nodes[n]; }
  for (const [pid, p] of Object.entries(net.pipes)) {
    const a = inG.has(p.from); const b = inG.has(p.to);
    if (a && b) { rec.pipes[pid] = p; delete net.pipes[pid]; }
    else if (a || b) { rec.boundary[pid] = { from: p.from, to: p.to };
      net.pipes[pid] = { ...p, from: a ? bid : p.from, to: b ? bid : p.to }; }
  }
  net.nodes[bid] = { id: bid, threshold: 0.05, refractory: 2, bubble: true, members: ids };
  net.folded[groupId] = rec;
  return { ok: true, bubble: bid, members: ids };
}

/** 展开：删泡，内部节点与内部边原样放回，边界边端点改回原节点（权重等塑性结果保留） */
export function unfoldSubgraph(net, groupId) {
  const rec = net.folded[groupId];
  if (!rec) return { ok: false, error: 'NOT_FOLDED' };
  delete net.nodes[bubbleOf(groupId)];
  Object.assign(net.nodes, rec.nodes); Object.assign(net.pipes, rec.pipes);
  for (const [pid, ends] of Object.entries(rec.boundary)) if (net.pipes[pid]) Object.assign(net.pipes[pid], ends);
  delete net.folded[groupId];
  return { ok: true, restoredNodes: Object.keys(rec.nodes), restoredPipes: Object.keys(rec.pipes) };
}

/** 修形状：剪死管（weight<pruneBelow）、把踩坑管翻成 -1 抑制管、长新管；非法新管进 rejected */
export function rewireNet(net, { pruneBelow = 0.05, flipPipeIds = [], addPipes = [] } = {}) {
  const pruned = []; const flipped = []; const added = []; const rejected = [];
  for (const [pid, p] of Object.entries(net.pipes)) if (p.weight < pruneBelow) { delete net.pipes[pid]; pruned.push(pid); }
  for (const pid of list(flipPipeIds)) if (net.pipes[pid]) { net.pipes[pid].polarity = -1; flipped.push(pid); }
  for (const spec of list(addPipes)) { const r = connectPipe(net, spec ?? {}); if (r.ok) added.push(r.pipe.id);
    else rejected.push(String(spec?.id ?? '?')); }
  return { ok: true, pruned, flipped, added, rejected };
}

/** 高曲率处主动卷曲：阻抗 1-0.7*curvature 压低直通幅度，并记下需要搭桥的提示 */
export function curlAtCurvature(net, pipeId, { curvature, bridgeHint = '' } = {}) {
  const p = net.pipes[pipeId];
  if (!p) return { ok: false, error: 'NO_SUCH_PIPE' };
  p.curvature = clamp(num(curvature, p.curvature), 0, 1);
  if (bridgeHint) p.bridgeHint = String(bridgeHint).slice(0, 200);
  return { ok: true, pipeId, curvature: p.curvature, impedance: impedance(p.curvature), bridgeHint: p.bridgeHint ?? '' };
}

/** 接一根有向传导管：校验端点与极性，自动建节点；weight / curvature 钳位 0..1 */
export function connectPipe(net, { id, from, to, fiber = 'logic', direction = 'world_to_state', weight = 0.6, polarity = 1, tau = 1.0,
  curvature = 0, bandwidth = 1, multiplicity = 1, spike = 0 } = {}) {
  if (!isId(from) || !isId(to) || from === to || (polarity !== 1 && polarity !== -1)) return { ok: false, error: 'INVALID_PIPE' };
  const pid = isId(id) ? id : `${from}->${to}`;
  for (const n of [from, to]) net.nodes[n] ??= { id: n, threshold: 0.05, refractory: 2 };
  net.pipes[pid] = { id: pid, from, to, fiber, direction, weight: clamp(num(weight, 0.6), 0, 1), polarity, tau: Math.max(0, num(tau, 1)),
    curvature: clamp(num(curvature, 0), 0, 1), bandwidth: Math.max(0, num(bandwidth, 1)),
    multiplicity: Math.max(1, Math.floor(num(multiplicity, 1))), spike: clamp(num(spike, 0), 0, 1) };
  return { ok: true, pipe: net.pipes[pid] };
}

/** 闭式液态 + 层扩散脉冲（纯只读，不改 net）：每跳增益 1/(1+tau)*weight*polarity*阻抗；tanh 饱和；弱节点受强节点侧抑制；发射过的节点进入不应期 */
export function propagateLiquidPulse(net, { seeds = {}, steps = 3, damping = 0.85, inhibition = 0.15, threshold = 0.05 } = {}) {
  const toBubble = {};
  for (const n of Object.values(net.nodes)) for (const m of list(n.members)) toBubble[m] = n.id;
  const act = {};
  for (const [id, v] of Object.entries(isRec(seeds) ? seeds : {})) {
    const nid = net.nodes[id] ? id : toBubble[id];
    if (nid) act[nid] = clamp((act[nid] ?? 0) + num(v, 0), -1, 1);
  }
  const lastFired = {}; const active = new Set(); const curled = {};
  const pipes = Object.values(net.pipes).sort((a, b) => (a.id < b.id ? -1 : 1));
  for (let step = 1; step <= Math.max(0, Math.floor(num(steps, 3))); step++) {
    const delta = {}; const emitted = new Set();
    for (const p of pipes) {
      const src = net.nodes[p.from]; const s = act[p.from] ?? 0;
      if (!src || !net.nodes[p.to] || Math.abs(s) < Math.max(threshold, num(src.threshold, 0))) continue;
      if (lastFired[p.from] !== undefined && step - lastFired[p.from] <= num(src.refractory, 2)) continue;
      const imp = impedance(p.curvature ?? 0);
      delta[p.to] = (delta[p.to] ?? 0) + s * (1 / (1 + p.tau)) * p.weight * p.polarity * imp;
      emitted.add(p.from); active.add(p.id);
      if ((p.curvature ?? 0) >= 0.5) curled[p.id] = { pipeId: p.id, curvature: p.curvature, impedance: imp, bridgeHint: p.bridgeHint ?? '' }
        ;
    }
    for (const n of emitted) lastFired[n] = step;
    for (const id of new Set([...Object.keys(act), ...Object.keys(delta)])) act[id] = Math.tanh(damping * (act[id] ?? 0) + (delta[id] ?? 0))
      ;
    const top = Object.entries(act).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0];
    if (top) for (const id of Object.keys(act)) if (id !== top[0] && Math.abs(act[id]) < 0.5 * Math.abs(top[1])) act[id] *= 1 - inhibition *
      Math.abs(top[1]);
  }
  const activations = Object.fromEntries(Object.entries(act).filter(([, v]) => Math.abs(v) >= 1e-6).map(
    ([k, v]) => [k, Number(v.toFixed(6))]));
  const topActivated = Object.entries(activations).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 5).map(
    ([id, activation]) => ({ id, activation }));
  return { ok: true, readOnly: true, activations, topActivated, curledAlerts: Object.values(curled), activePipes: [...active] };
}

/** 赫布 / 反赫布塑性：成功 → 活跃管权重向 1 靠拢；失败 → 按 (1-lr) 衰减，兴奋管跌破 0.1 自动翻成 -1 抑制管（避坑阻尼，翻后权重重置 0.3 保证有压制力） */
export function adaptConduitFromOutcome(net, { activePipes = [], passed = true, lr = 0.15 } = {}) {
  const rate = clamp(num(lr, 0.15), 0, 1); const strengthened = []; const weakened = []; const flipped = [];
  for (const pid of new Set(list(activePipes))) {
    const p = net.pipes[pid];
    if (!p) continue;
    if (passed === true) { p.weight = clamp(p.weight + rate * (1 - p.weight), 0, 1); strengthened.push(pid); continue; }
    p.weight = clamp(p.weight * (1 - rate), 0, 1); weakened.push(pid);
    if (p.weight < 0.1 && p.polarity === 1) { p.polarity = -1; p.weight = 0.3; flipped.push(pid); }
  }
  net.ticks += 1;
  return { ok: true, ticks: net.ticks, strengthened, weakened, flipped };
}

// ───── 高度(layer 1|2|3) × 宽度(column) 层级坐标：L3 目标柱 → L2 子目标柱 → L1 检查柱；每个节点自带参考系，不靠全局大杂烩定位 ─────
const HIER = (n) => isRec(n) && [1, 2, 3].includes(n.layer);
const get = (net, id) => (Object.hasOwn(net.nodes, id) ? net.nodes[id] : undefined);
const hierNodes = (net) => Object.values(net.nodes).filter(HIER).sort((a, b) => (a.id < b.id ? -1 : 1));
const tdId = (a, b) => `td:${a}->${b}`;
const r6 = (v) => Number(v.toFixed(6));
const grams = (s) => {
  const out = new Set();
  for (const w of String(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    out.add(w); for (let i = 0; i + 1 < w.length; i++) out.add(w.slice(i, i + 2)); }
  return out;
};

/** 登记层级节点：先全量校验再落地（拒收不留残渣）；父层必须严格更高；自动在父柱 ownsChildren 登记并长出 top_down_excite 管；改挂父柱会摘掉旧管 */
export function registerHierarchicalNode(
  net, { id, layer = 1, column = 'general', parentId = null, tags = [], horizonH = [], residualR = [] } = {}) {
  const bad = { ok: false, error: 'INVALID_HIER_NODE' };
  if (!isId(id) || id === '__proto__' || ![1, 2, 3].includes(layer) || !isId(column)) return bad;
  const prev = get(net, id); const parent = parentId === null ? null : get(net, parentId);
  if (prev?.bubble || (parentId !== null && (!HIER(parent) || parent.layer <= layer))) return bad;
  if (list(prev?.ownsChildren).some((c) => (get(net, c)?.layer ?? 0) >= layer)) return bad;
  const node = prev ?? (net.nodes[id] = { id, threshold: 0.05, refractory: 2 });
  if (isId(prev?.parentId) && prev.parentId !== parentId) {
    const old = get(net, prev.parentId);
    if (old) old.ownsChildren = list(old.ownsChildren).filter((c) => c !== id);
    delete net.pipes[tdId(prev.parentId, id)];
  }
  Object.assign(node, { layer, column, parentId, ownsChildren: [...list(node.ownsChildren)], tags: list(tags).map(String),
    horizonH: [...list(horizonH)], residualR: [...list(residualR)] });
  if (parent) {
    parent.ownsChildren = [...new Set([...list(parent.ownsChildren), id])];
    if (!net.pipes[tdId(parentId, id)]) connectPipe(
      net, { id: tdId(parentId, id), from: parentId, to: id, fiber: 'top_down_excite', direction: 'top_down', weight: 0.8, tau: 0 });
  }
  return { ok: true, node };
}

/** 自定位：只读自己的层/柱/父/子/同层邻居坐标 */
export function locateSelf(net, nodeId) {
  const n = get(net, nodeId);
  if (!HIER(n)) return { ok: false, error: 'NODE_NOT_FOUND' };
  return { ok: true, id: n.id, layer: n.layer, column: n.column, parentId: n.parentId ?? null, ownsChildren: [...list(n.ownsChildren)],
    peersInSameLayer: hierNodes(net).filter((m) => m.layer === n.layer && m.id !== n.id).map((m) => m.id), horizonH: [...list(n.horizonH)],
    residualR: [...list(n.residualR)] };
}

/** 横向定位他者：候选只限同层(lateral_peer)与直属上下邻(parent/child)，按 词+2-gram 对 id/column/tags 的覆盖度排序 */
export function locatePeer(net, fromId, query = '') {
  const me = get(net, fromId);
  if (!HIER(me)) return { ok: false, error: 'NODE_NOT_FOUND' };
  const rel = new Map();
  for (const m of hierNodes(net)) if (m.layer === me.layer && m.id !== me.id) rel.set(m.id, 'lateral_peer');
  if (HIER(get(net, me.parentId))) rel.set(me.parentId, 'parent');
  for (const c of list(me.ownsChildren)) if (HIER(get(net, c))) rel.set(c, 'child');
  const q = grams(query);
  const peers = [...rel].map(([id, relation]) => {
    const m = net.nodes[id]; const g = grams(`${m.id} ${m.column} ${list(m.tags).join(' ')}`); let hit = 0;
    for (const x of q) if (g.has(x)) hit++;
    return { id, layer: m.layer, column: m.column, relation, score: q.size ? r6(hit / q.size) : 0 };
  }).filter((p) => p.score > 0).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
  return { ok: true, from: me.id, query: String(query), peers };
}

/**
 * 分层双向大循环（内外统一，纯只读）：①下激发 L3→L2→L1 只走 top_down_excite 管 ②同层异柱横向共振 ③上行误差：<=localCapacity 当层消化，超出的残差沿 parentId 上涌，到 L3 才唤醒；internal 模式额外把 L1 最
 * 近一次 residualR 当自生误差
 */
export function runHierarchicalCycle(net, { mode = 'external', topGoalSeeds = {}, bottomErrors = {}, localCapacity = 0.4, steps = 2 } = {})
  {
  if (mode !== 'internal' && mode !== 'external') return { ok: false, error: 'INVALID_CYCLE_MODE' };
  const cap = clamp(num(localCapacity, 0.4), 0, 1);
  const view = (f) => ({ ...net, pipes: Object.fromEntries(Object.entries(net.pipes).filter(([, p]) => f(p))) });
  const nodeOf = (id) => { const n = get(net, id); return HIER(n) ? n : null; };
  const seeds = Object.fromEntries(Object.entries(isRec(topGoalSeeds) ? topGoalSeeds : {}).filter(([id]) => nodeOf(id)));
  const down = propagateLiquidPulse(view((p) => p.fiber === 'top_down_excite'), { seeds, steps }).activations;
  const topDownExcited = Object.fromEntries(Object.entries(down).filter(([id]) => nodeOf(id) && !(id in seeds)));
  const side = (p) => { const a = nodeOf(p.from); const b = nodeOf(p.to);
    return a && b && a.layer === b.layer && a.column !== b.column && p.fiber !== 'top_down_excite'; };
  const lat = propagateLiquidPulse(view(side), { seeds: down, steps: 1 });
  const lateralResonance = Object.fromEntries(lat.activePipes.map((pid) => [net.pipes[pid].to, lat.activations[net.pipes[pid].to] ?? 0]));
  const own = mode === 'internal' ? hierNodes(net).filter((n) => n.layer === 1 && list(n.residualR).length).map(
    (n) => [n.id, Math.abs(num(list(n.residualR).at(-1), 0))]) : [];
  const locallyAbsorbed = []; const escalatedErrors = []; const woke = new Set();
  for (const [id, v] of Object.entries(Object.fromEntries([...own, ...Object.entries(isRec(bottomErrors) ? bottomErrors : {})]))) {
    let cur = nodeOf(id); let res = Math.abs(num(v, 0));
    while (cur) {
      const up = nodeOf(cur.parentId);
      if (res <= cap || !up || up.layer <= cur.layer) {
        locallyAbsorbed.push({ id: cur.id, layer: cur.layer, source: id, magnitude: r6(res) }); break; }
      res -= cap; escalatedErrors.push({ source: id, from: cur.id, to: up.id, layer: up.layer, residual: r6(res) });
      if (up.layer === 3) woke.add(up.id);
      cur = up;
    }
  }
  return { ok: true, mode, topDownExcited, lateralResonance, locallyAbsorbed, escalatedErrors, awakenedL3: [...woke].sort() };
}

/**
 * 多层收缩感知（重整化群 / 泡理论，纯只读）：在浅拷贝快照上按 groups 逐组 foldSubgraph（后一组可把前一组的 bubble:<g> 当成员 → 多层嵌套），再在粗粒度泡网跑 propagateLiquidPulse；原 net 零改动，想看微观细节对原网
 *  unfold 即可。groups 接受 [{id,nodes}] 或 {id:[nodes]}
 */
export function renormalizeMultiScaleConduit(net, { groups = [], seeds = {}, steps = 3 } = {}) {
  const coarse = { ...net, nodes: { ...net.nodes }, pipes: { ...net.pipes }, folded: { ...net.folded } };
  const spec = Array.isArray(groups) ? groups : Object.entries(isRec(groups) ? groups : {}).map(([id, nodes]) => ({ id, nodes }));
  const foldedGroups = []; const rejectedGroups = [];
  for (const g of spec) {
    const r = foldSubgraph(coarse, g?.id, g?.nodes);
    if (r.ok) foldedGroups.push({ group: g.id, bubble: r.bubble, members: r.members }); else rejectedGroups.push(String(g?.id ?? '?'));
  }
  const macroActivations = propagateLiquidPulse(coarse, { seeds, steps }).activations;
  const topBubbles = Object.entries(macroActivations).filter(([id]) => coarse.nodes[id]?.bubble).sort(
    (a, b) => Math.abs(b[1]) - Math.abs(a[1]) || (a[0] < b[0] ? -1 : 1)).slice(0, 5).map(
    ([id, activation]) => ({ id, activation, members: [...list(coarse.nodes[id].members)] }));
  const highCurvatureBridges = Object.values(coarse.pipes).filter((p) => (p.curvature ?? 0) >= 0.6).sort((a, b) => (a.id < b.id ? -1 : 1)).
    map((p) => ({ pipeId: p.id, from: p.from, to: p.to, curvature: p.curvature, impedance: r6(impedance(p.curvature)),
    bridgeHint: p.bridgeHint || '高曲率阻塞：需 Lean 元 Coercion 搭桥，或见微知著换坐标跃迁' }));
  return { ok: true, scale: 'macro_contracted', foldedGroups, rejectedGroups, macroActivations, highCurvatureBridges, topBubbles };
}

/** 压缩映射松弛（纯只读）：入边预算 D_v=max(1,Σ|w|·g·k/rho)，增益 a_e=极性·w·g·k·(1-0.7κ)/D_to，Σ|a_e|<=rho<1 → tanh 同步迭代严格压缩；R<=(1-rho)·eps 停机 */
export function relaxContractiveField(net, { bias = {}, rho = 0.85, eps = 1e-4, maxIter = 40 } = {}) {
  const r = clamp(num(rho, 0.85), 0.01, 0.99); const tol = (1 - r) * num(eps, 1e-4); const ids = Object.keys(net.nodes).sort();
    const cap = {};
  const edges = Object.values(net.pipes).filter((p) => net.nodes[p.from] && net.nodes[p.to]);
  const cw = (p) => Math.abs(num(p.weight, 0)) * Math.max(0, num(p.bandwidth, 1)) * Math.max(1, num(p.multiplicity, 1));
  for (const p of edges) cap[p.to] = (cap[p.to] ?? 0) + cw(p);
    const gains = edges.map((p) => ({ from: p.from, to: p.to,
    a: (p.polarity * cw(p) * impedance(p.curvature ?? 0)) / Math.max(1, cap[p.to] / r) }));
  let x = Object.fromEntries(ids.map((id) => [id, 0])); const residuals = []; let converged = false;
  for (let it = 0; it < Math.max(1, Math.floor(num(maxIter, 40))) && !converged; it++) {
    const s = Object.fromEntries(ids.map((id) => [id, num(isRec(bias) ? bias[id] : 0, 0)]));
      for (const e of gains) s[e.to] += e.a * x[e.from];
    const nx = Object.fromEntries(ids.map((id) => [id, Math.tanh(s[id])]));
    residuals.push(ids.reduce((m, id) => Math.max(m, Math.abs(nx[id] - x[id])), 0)); x = nx; converged = residuals.at(-1) <= tol;
  }
  return { ok: true, converged, iterations: residuals.length, residual: residuals.at(-1), rho: r, activations: x, residuals };
}

/** 一维正交粗粒化 Q=(1..1)/√n：macro=(Σv)²/n，discarded=Σ(v-均值)²（独立算补空间）；conserved 校验 ‖v‖²=macro+discarded，明确丢了多少微观能量 */
export function projectOrthogonalEnergy(values = []) {
  const v = (Array.isArray(values) ? values : []).map((x) => num(x, 0)); const n = v.length;
    const mean = n ? v.reduce((s, x) => s + x, 0) / n : 0;
  const normSq = v.reduce((s, x) => s + x * x, 0); const macroEnergy = n * mean * mean;
    const discardedEnergy = v.reduce((s, x) => s + (x - mean) ** 2, 0);
  return { normSq, macroEnergy, discardedEnergy, conserved: Math.abs(normSq - (macroEnergy + discardedEnergy)) < 1e-6 };
}
/** 只读摘要：供 API / MCP / UI */
export function conduitNetSnapshot(net) {
  const pipes = Object.values(net.pipes);
  return { ok: true, readOnly: true, version: net.version, nodeCount: Object.keys(net.nodes).length, pipeCount: pipes.length,
    inhibitoryCount: pipes.filter((p) => p.polarity === -1).length, curledCount: pipes.filter((p) => (p.curvature ?? 0) >= 0.5).length,
    bubbles: Object.keys(net.folded), foldedNodeCount: Object.values(net.folded).reduce((n, g) => n + Object.keys(g.nodes).length, 0),
    ticks: net.ticks, layerCounts: { L1: hierNodes(net).filter((n) => n.layer === 1).length,
    L2: hierNodes(net).filter((n) => n.layer === 2).length, L3: hierNodes(net).filter((n) => n.layer === 3).length },
    columns: [...new Set(hierNodes(net).map((n) => n.column))].sort(),
    strongestPipes: pipes.sort((a, b) => b.weight - a.weight).slice(0, 5).map(
    (p) => ({ id: p.id, from: p.from, to: p.to, weight: p.weight, polarity: p.polarity })) };
}
