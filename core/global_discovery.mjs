// core/global_discovery.mjs — 圈 3（主体 → 全局）：依赖完备的最小工具形态发现 + C4 系统上下文坐标
// 零依赖 · 零相对 import · 纯函数（不读盘不写盘）· <=150 行。
// 解决“工具太多上下文爆炸”：只按需求能力挑最小完备工具集，递归补齐 requires 前置，环不死循环，缺的明标。
const str = (v) => String(v ?? '').trim();
const strs = (v) => [...new Set((Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map(str).filter(Boolean))];
const cost = (t) => (Number.isFinite(Number(t?.cost)) && Number(t.cost) >= 0 ? Number(t.cost) : 1);

/** 把注册表规整成 Map<id, tool>；id 为空/重复的丢掉（先到先得，确定性）。 */
function indexRegistry(registry) {
  const byId = new Map();
  for (const t of Array.isArray(registry) ? registry : []) {
    if (!t || typeof t !== 'object') continue;
    const id = str(t.id);
    if (id && !byId.has(id)) byId.set(id, { id, caps: strs(t.caps), requires: strs(t.requires), modeHint: strs(t.modeHint), cost: cost(t) });
  }
  return byId;
}

/** 从 id 出发递归取前置闭包（后序：依赖在前）。visiting 里再遇到 = 环：记下环边，不再往下走。 */
function closureOf(byId, id, acc = { order: [], seen: new Set(), cycles: [], missingDeps: [] }, visiting = []) {
  if (acc.seen.has(id)) return acc;
  if (visiting.includes(id)) { acc.cycles.push([...visiting.slice(visiting.indexOf(id)), id].join('->')); return acc; }
  const t = byId.get(id);
  if (!t) { acc.missingDeps.push(id); return acc; }
  visiting.push(id);
  for (const dep of t.requires) closureOf(byId, dep, acc, visiting);
  visiting.pop();
  if (!acc.seen.has(id)) { acc.seen.add(id); acc.order.push(id); }
  return acc;
}

/**
 * 依赖完备工具发现。
 * 返回 { ok, requiredCaps, toolIds(依赖在前), totalCost, modes, missingCaps, missingDeps, cycles, pruned:{registry,selected} }
 * 选择规则：逐个能力，已被已选工具覆盖就跳过；否则在能提供它的工具里选“（缺前置数, 新增成本, id）”最小者，并连同前置闭包一起收进来。
 * ok = 没有缺失能力 且 没有缺失前置。环不算失败（已安全截断），但会列在 cycles 里。
 */
export function discoverToolForm(registry, requiredCaps = []) {
  const byId = indexRegistry(registry);
  const caps = strs(requiredCaps);
  const chosen = { order: [], seen: new Set(), cycles: [], missingDeps: [] };
  const covered = () => new Set([...chosen.seen].flatMap((id) => byId.get(id).caps));
  const missingCaps = [];
  for (const cap of caps) {
    if (covered().has(cap)) continue;
    const cands = [...byId.values()].filter((t) => t.caps.includes(cap)).map((t) => {
      const probe = closureOf(byId, t.id, { order: [], seen: new Set(chosen.seen), cycles: [], missingDeps: [] });
      const added = probe.order.filter((id) => !chosen.seen.has(id));
      return { id: t.id, miss: probe.missingDeps.length, add: added.reduce((s, id) => s + byId.get(id).cost, 0) };
    }).sort((a, b) => a.miss - b.miss || a.add - b.add || a.id.localeCompare(b.id));
    if (!cands.length) { missingCaps.push(cap); continue; }
    closureOf(byId, cands[0].id, chosen);
  }
  const picked = chosen.order.map((id) => byId.get(id));
  const missingDeps = [...new Set(chosen.missingDeps)]; const cycles = [...new Set(chosen.cycles)];
  return {
    ok: missingCaps.length === 0 && missingDeps.length === 0,
    requiredCaps: caps,
    toolIds: picked.map((t) => t.id),
    totalCost: picked.reduce((s, t) => s + t.cost, 0),
    modes: [...new Set(picked.flatMap((t) => t.modeHint))],
    missingCaps, missingDeps, cycles,
    pruned: { registry: byId.size, selected: picked.length },
  };
}

/** 一个外部节点：字符串 = 只有名字；对象 = { name, contract, ... }。无契约明标 UNSPECIFIED，不替人编契约。 */
function nodes(list, kind) {
  const seen = new Set(); const out = [];
  for (const x of Array.isArray(list) ? list : []) {
    const o = x && typeof x === 'object' && !Array.isArray(x) ? x : { name: x };
    const name = str(o.name ?? o.id);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, kind, contract: str(o.contract) || 'UNSPECIFIED' });
  }
  return out;
}

/**
 * 大工程 C4 System Context 坐标：谁依赖我、我依赖谁、人类角色、外部工具，以及每条边界上的契约。
 * upstreams = 我依赖的（它们给我供给）；downstreams = 依赖我的（它们消费我）。
 */
export function buildC4ContextMap({ systemName, upstreams = [], downstreams = [], externalTools = [], humanRoles = [] } = {}) {
  const name = str(systemName);
  if (!name) return { ok: false, error: 'EMPTY_SYSTEM_NAME' };
  const dependsOn = nodes(upstreams, 'system');
  const dependedBy = nodes(downstreams, 'system');
  const tools = nodes(externalTools, 'external_tool');
  const people = nodes(humanRoles, 'person');
  const boundaries = [
    ...dependsOn.map((n) => ({ from: name, to: n.name, direction: 'I_DEPEND_ON', contract: n.contract })),
    ...dependedBy.map((n) => ({ from: n.name, to: name, direction: 'DEPENDS_ON_ME', contract: n.contract })),
    ...tools.map((n) => ({ from: name, to: n.name, direction: 'I_CALL_TOOL', contract: n.contract })),
    ...people.map((n) => ({ from: n.name, to: name, direction: 'HUMAN_USES_ME', contract: n.contract })),
  ];
  return {
    ok: true, level: 'C4_SYSTEM_CONTEXT', system: name,
    dependsOn, dependedBy, externalTools: tools, humanRoles: people, boundaries,
    undeclaredContracts: boundaries.filter((b) => b.contract === 'UNSPECIFIED').map((b) => `${b.from}->${b.to}`),
    counts: { dependsOn: dependsOn.length, dependedBy: dependedBy.length, externalTools: tools.length, humanRoles: people.length },
  };
}
