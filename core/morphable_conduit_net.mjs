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
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { if (e instanceof SyntaxError) return createConduitNet(); throw e; }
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
    else if (a || b) { rec.boundary[pid] = { from: p.from, to: p.to }; net.pipes[pid] = { ...p, from: a ? bid : p.from, to: b ? bid : p.to }; }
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
  for (const spec of list(addPipes)) { const r = connectPipe(net, spec ?? {}); if (r.ok) added.push(r.pipe.id); else rejected.push(String(spec?.id ?? '?')); }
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
export function connectPipe(net, { id, from, to, fiber = 'logic', direction = 'world_to_state', weight = 0.6, polarity = 1, tau = 1.0, curvature = 0 } = {}) {
  if (!isId(from) || !isId(to) || from === to || (polarity !== 1 && polarity !== -1)) return { ok: false, error: 'INVALID_PIPE' };
  const pid = isId(id) ? id : `${from}->${to}`;
  for (const n of [from, to]) net.nodes[n] ??= { id: n, threshold: 0.05, refractory: 2 };
  net.pipes[pid] = { id: pid, from, to, fiber, direction, weight: clamp(num(weight, 0.6), 0, 1), polarity, tau: Math.max(0, num(tau, 1)), curvature: clamp(num(curvature, 0), 0, 1) };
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
      if ((p.curvature ?? 0) >= 0.5) curled[p.id] = { pipeId: p.id, curvature: p.curvature, impedance: imp, bridgeHint: p.bridgeHint ?? '' };
    }
    for (const n of emitted) lastFired[n] = step;
    for (const id of new Set([...Object.keys(act), ...Object.keys(delta)])) act[id] = Math.tanh(damping * (act[id] ?? 0) + (delta[id] ?? 0));
    const top = Object.entries(act).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0];
    if (top) for (const id of Object.keys(act)) if (id !== top[0] && Math.abs(act[id]) < 0.5 * Math.abs(top[1])) act[id] *= 1 - inhibition * Math.abs(top[1]);
  }
  const activations = Object.fromEntries(Object.entries(act).filter(([, v]) => Math.abs(v) >= 1e-6).map(([k, v]) => [k, Number(v.toFixed(6))]));
  const topActivated = Object.entries(activations).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 5).map(([id, activation]) => ({ id, activation }));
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

/** 只读摘要：供 API / MCP / UI */
export function conduitNetSnapshot(net) {
  const pipes = Object.values(net.pipes);
  return { ok: true, readOnly: true, version: net.version, nodeCount: Object.keys(net.nodes).length, pipeCount: pipes.length, inhibitoryCount: pipes.filter((p) => p.polarity === -1).length, curledCount: pipes.filter((p) => (p.curvature ?? 0) >= 0.5).length, bubbles: Object.keys(net.folded), foldedNodeCount: Object.values(net.folded).reduce((n, g) => n + Object.keys(g.nodes).length, 0), ticks: net.ticks, strongestPipes: pipes.sort((a, b) => b.weight - a.weight).slice(0, 5).map((p) => ({ id: p.id, from: p.from, to: p.to, weight: p.weight, polarity: p.polarity })) };
}
