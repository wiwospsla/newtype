// cage-app/compute_space_plan.mjs — 计算空间宿主的领域依赖图 + 预算/团队/期限方案求解 + 有向图展开（零依赖，从 hub 拆出以守 175 行上限）
export const ROADMAP = [['L0', '需求地图/预算模型'], ['L1', '最小可玩垂直原型'], ['L2', '垂直切片'], ['L3', '独立完整版'], ['L4', '工业级大作']].map(([level, goal]) => ({ level, goal }));
// ── 领域依赖图 + 方案求解：预算/团队/期限真实改变推荐阶段、砍范围与优先级；游戏与操作系统用互不同构的真有向图 ──
const OWN = { p: 'product', a: 'architect', u: 'user', c: 'critic' };
const mkGraph = (rows) => rows.map(([id, name, requires, tier, effort, owners]) => ({ id, name, requires, tier, effort, owners: [...owners].map((k) => OWN[k]) }));
export const DOMAIN_GRAPHS = Object.freeze({
  game: { mult: [0.0002, 0.002, 0.02, 0.2, 1], nodes: mkGraph([['concept', '玩法与预算模型', [], 0, 3000, 'pu'], ['engine', '引擎内核/渲染', ['concept'], 0, 40000, 'a'], ['world', '开放世界流式加载', ['engine'], 1, 50000, 'a'], ['npc', 'NPC/AI 行为', ['world'], 1, 40000, 'au'], ['physics', '物理与载具', ['engine'], 1, 25000, 'a'], ['art', '美术管线', ['engine', 'concept'], 1, 60000, 'pu'], ['mission', '任务与叙事', ['npc', 'concept'], 2, 35000, 'pu'], ['audio', '音频与配乐', ['engine'], 2, 10000, 'u'], ['qa', 'QA 与平台认证', ['mission', 'physics', 'art'], 2, 30000, 'ac'], ['online', '联机服务', ['engine', 'qa'], 3, 20000, 'a']]) },
  os: { mult: [0.001, 0.01, 0.1, 0.4, 1], nodes: mkGraph([['boot', '引导与固件', [], 0, 1500, 'a'], ['kernel', '内核调度/IPC', ['boot'], 0, 6000, 'a'], ['mm', '内存管理', ['kernel'], 0, 5000, 'a'], ['irq', '中断与驱动框架', ['kernel'], 1, 8000, 'a'], ['abi', '系统调用 ABI', ['kernel', 'mm'], 1, 3000, 'ac'], ['fs', '文件系统', ['irq', 'mm'], 1, 7000, 'au'], ['shell', '用户态与 shell', ['abi', 'fs'], 1, 4000, 'u'], ['net', '网络栈', ['irq', 'abi'], 2, 9000, 'a'], ['sec', '安全模型/权限', ['abi', 'mm'], 2, 5000, 'c'], ['tool', '工具链与移植', ['abi'], 3, 8000, 'p']]) },
  generic: { mult: [0.15, 0.4, 1, 1, 1], nodes: mkGraph([['need', '需求与验收标准', [], 0, 5, 'pu'], ['design', '方案设计', ['need'], 0, 8, 'a'], ['build', '实现', ['design'], 1, 48, 'a'], ['verify', '验收', ['build', 'need'], 2, 10, 'uc']]) },
});
const DAY_RATE = 500; export const EFFICIENCY = 0.6;
const posNum = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 && v !== null && v !== '' ? Number(v) : d);
/** 预算：未给(undefined/null/空串)才算不设上限；显式 0 就是 0 预算，负数/非数字按 0 处理(不可被当成无限)。 */
const budgetCap = (v) => (v === undefined || v === null || v === '' ? Infinity : Number.isNaN(Number(v)) || Number(v) < 0 ? 0 : Number(v));
export function planProject(goal, { budget, teamSize, deadlineDays } = {}) {
  const domain = /操作系统|内核|\bOS\b|kernel/i.test(goal) ? 'os' : /GTA\s*\d|游戏|开放世界|\bgame\b/i.test(goal) ? 'game' : 'generic'; const g = DOMAIN_GRAPHS[domain];
  const team = posNum(teamSize, 3); const days = posNum(deadlineDays, 30); const cap = Math.min(team * days * EFFICIENCY, budgetCap(budget) / DAY_RATE);
  const stages = ROADMAP.map(({ level }, k) => { const nodes = g.nodes.filter((n) => n.tier <= k); const effort = Math.round(nodes.reduce((s, n) => s + n.effort, 0) * g.mult[k] * 100) / 100; return { level, nodes: nodes.map((n) => n.id), effort, feasible: effort <= cap }; });
  let rec = -1; stages.forEach((s, k) => { if (s.feasible) rec = k; }); while (rec > 0 && stages[rec - 1].nodes.length === stages[rec].nodes.length && stages[rec - 1].effort === stages[rec].effort) rec -= 1;
  const inc = rec >= 0 ? new Set(stages[rec].nodes) : new Set(); const order = []; const left = g.nodes.filter((n) => inc.has(n.id));
  while (left.length) { const ready = left.filter((n) => n.requires.every((r) => !inc.has(r) || order.includes(r))).sort((x, y) => x.tier - y.tier); const pick = ready[0] ?? left[0]; order.push(pick.id); left.splice(left.indexOf(pick), 1); }
  return { domain, teamSize: team, deadlineDays: days, budget: budget ?? null, capacity: Math.round(cap * 100) / 100, stages, feasible: rec >= 0, recommendedStage: rec >= 0 ? stages[rec].level : null, scopeCut: g.nodes.filter((n) => !inc.has(n.id)).map((n) => n.id), priorityOrder: order, reason: rec >= 0 ? '' : 'INSUFFICIENT_CAPACITY', graph: { nodes: g.nodes.map(({ id, name, requires, tier }) => ({ id, name, requires, tier })), edges: g.nodes.flatMap((n) => n.requires.map((r) => [r, n.id])) } };
}
/** 真有向图展开：upstream=传递前置，downstream=传递依赖者，lateral=与焦点共享直接前置但互不依赖的同级节点；roleImpacts 列出各角色在受影响节点上的归属。 */
export function expandNode(domain, focus) {
  const nodes = DOMAIN_GRAPHS[domain]?.nodes ?? []; const f = String(focus).toLowerCase(); const node = nodes.find((n) => n.id === f || n.name.toLowerCase().includes(f) || f.includes(n.id));
  if (!node) return { found: false, upstream: [], downstream: [], lateral: [], roleImpacts: {} };
  const up = (id, acc = new Set()) => { for (const r of nodes.find((n) => n.id === id).requires) if (!acc.has(r)) { acc.add(r); up(r, acc); } return acc; }; const upstream = [...up(node.id)];
  const downstream = nodes.filter((n) => n.id !== node.id && up(n.id).has(node.id)).map((n) => n.id);
  const lateral = nodes.filter((n) => n.id !== node.id && !upstream.includes(n.id) && !downstream.includes(n.id) && n.requires.some((r) => node.requires.includes(r))).map((n) => n.id);
  const touched = nodes.filter((n) => [node.id, ...upstream, ...downstream, ...lateral].includes(n.id));
  return { found: true, node: node.id, upstream, downstream, lateral, roleImpacts: Object.fromEntries(Object.values(OWN).map((r) => [r, touched.filter((n) => n.owners.includes(r)).map((n) => n.id)])) };
}
