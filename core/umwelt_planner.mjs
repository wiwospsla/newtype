// core/umwelt_planner.mjs — 规划层·找办法：post 逆向索引 → 逆向拼链(防环/跳过已知事实) → 缺口三分法(能力/信息归 agent 自办，只有价值权衡才交给人)
// 零相对 import、零 npm 依赖、纯计算不写盘。节点形状同 living_world_atlas：{ id, domain, pre, action, post, fallback, reliability, u, extendability, cost }
// 五维估算 est：P=reliability（行得通的概率） C=1-u（把握） O=extendability（可扩展） L=1-cost（轻省程度） I=u（外部验证能带来的信息价值）。
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const clamp01 = (v, d = 0) => Math.min(1, Math.max(0, num(v, d)));
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const strs = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const list = (v) => (Array.isArray(v) ? v : []);
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export const LEVELS = Object.freeze(['L0', 'L1', 'L2', 'L3']);
export const GAP_ACTIONS = Object.freeze({
  capability: Object.freeze({ owner: 'agent', action: 'SYNTHESIZE_OR_BORROW_CHAIN' }), // 缺链：自己合成/借链，绝不问用户
  information: Object.freeze({ owner: 'agent', action: 'EXTERNAL_PROBE_FIRST' }), // 不确定：先自己外部查证
  value: Object.freeze({ owner: 'human', action: 'ONE_CLICK_CHOICE' }), // 多条互不支配好路径：只有这种才让人点一下
});

/** 把联邦节点/逻辑库节点规整成规划用形状；缺 id 或 __proto__ 拒收（返回 null） */
export function normalizeNode(n) {
  if (!isRec(n)) return null;
  const id = str(n.id); if (!id || id === '__proto__') return null;
  const ep = isRec(n.epistemic) ? n.epistemic : {};
  return { id, domain: str(n.domain) || 'default', pre: strs(n.pre), action: str(n.action), post: strs(n.post), fallback: str(n.fallback),
    reliability: clamp01(n.reliability, 0.5), u: clamp01(n.u ?? ep.u, 0.5), extendability: clamp01(n.extendability, 0.5), cost: clamp01(n.cost, 0.3),
    needsEvidence: n.needsEvidence === true || n.sourceTier === 'guess' };
}

/** 联邦 atlas → 扁平节点数组（形状不对给空数组） */
export function nodesOfAtlas(atlas) {
  return isRec(atlas) && isRec(atlas.worlds) ? Object.values(atlas.worlds).flatMap((w) => (isRec(w) && isRec(w.nodes) ? Object.values(w.nodes) : [])) : [];
}

/** 从任务文字里找出被点名的目的态（节点 post 出现在文字里）；最多 max 个 */
export function extractGoalPosts(text, nodes, { max = 3 } = {}) {
  const t = str(text).toLowerCase(); if (t.length < 2) return [];
  const hit = new Set();
  for (const raw of list(nodes)) { const n = normalizeNode(raw); if (n) for (const p of n.post) if (p.length >= 2 && t.includes(p.toLowerCase())) hit.add(p); }
  return [...hit].slice(0, Math.max(1, max));
}

/** ① 逆向索引：postKey -> 产出它的节点们（reliability 降序，同分 u 小者优先），Map 按目的态 O(1) 反查 */
export function buildPostIndex(nodes) {
  const index = new Map();
  for (const raw of list(nodes)) {
    const n = normalizeNode(raw); if (!n) continue;
    for (const p of new Set(n.post)) { const l = index.get(p); if (l) l.push(n); else index.set(p, [n]); }
  }
  for (const l of index.values()) l.sort((a, b) => b.reliability - a.reliability || a.u - b.u || (a.id < b.id ? -1 : 1));
  return index;
}

/** ② 逆向拼链：goal 沿 post→pre 递归展开；knownFacts 已满足则不展开；visiting 防环；steps 为后序=可执行拓扑序 */
export function planBackwardDag({ goalPosts = [], knownFacts = [], nodes = [], maxDepth = 5 } = {}) {
  const goals = [...new Set(strs(goalPosts))];
  if (!Array.isArray(goalPosts) || !goals.length) return { ok: false, error: 'EMPTY_GOAL' };
  const index = buildPostIndex(nodes); const known = new Set(strs(knownFacts)); const cap = Math.max(1, Math.floor(num(maxDepth, 5)));
  const state = new Map(); const chosen = new Set(); const picked = []; const missingPre = [];
  const lack = (post, neededBy, reason) => { state.set(post, 'done'); missingPre.push({ post, neededBy, reason }); };
  const visit = (post, depth, neededBy) => {
    if (known.has(post)) return;
    if (state.get(post) === 'visiting') { missingPre.push({ post, neededBy, reason: 'CYCLE' }); return; } // 环：不死循环，记为未满足
    if (state.has(post)) return;
    const node = index.get(post)?.[0];
    if (!node) return lack(post, neededBy, 'NO_PRODUCER');
    if (depth >= cap) return lack(post, neededBy, 'DEPTH_LIMIT');
    state.set(post, 'visiting');
    if (!chosen.has(node.id)) { chosen.add(node.id); for (const p of node.pre) visit(p, depth + 1, node.id); picked.push(node); }
    state.set(post, 'done');
  };
  let remaining = 2048; // Bounded AND/OR search, with branch-local facts and steps.
  function* satisfy(posts, facts, route, active, depth, forced) {
    const [post, ...rest] = posts;
    if (post === undefined) { yield { facts, route }; return; }
    if (facts.has(post) && !forced) { yield* satisfy(rest, facts, route, active, depth); return; }
    if (active.has(post) || depth >= cap) return;
    for (const node of forced ? [forced] : index.get(post) ?? []) {
      if (remaining <= 0) return;
      remaining--;
      for (const branch of satisfy(node.pre, facts, route, new Set([...active, post]), depth + 1)) {
        const nextFacts = new Set([...branch.facts, ...node.post]);
        yield* satisfy(rest, nextFacts, [...branch.route, node], active, depth);
      }
    }
  }
  const solve = (posts, forced) => satisfy(posts, known, [], new Set(), 0, forced).next().value;
  const solution = solve(goals);
  const candidatePlans = []; if (solution) {
    for (const goal of goals) {
      const producers = known.has(goal) ? [] : index.get(goal) ?? [];
      if (producers.length < 2) continue;
      for (const producer of producers) {
        const alternative = solve([goal, ...goals.filter((g) => g !== goal)], producer);
        if (!alternative) continue;
        const route = alternative.route; // Conservative chain score. Atlas reliability is not a calibrated probability.
        const reliability = Math.max(0, 1 - route.reduce((sum, node) => sum + (1 - node.reliability), 0));
        const cost = route.reduce((sum, node) => sum + node.cost, 0);
        candidatePlans.push({ id: producer.id, post: goal, reliability, cost, u: Math.max(...route.map((node) => node.u)), nodeIds: route.map((node) => node.id) });
      }
    }
  } else {
    for (const g of goals) visit(g, 0, 'GOAL');
    if (remaining <= 0) missingPre.push({ post: goals[0], neededBy: 'GOAL', reason: 'SEARCH_LIMIT' });
  }
  const steps = (solution?.route ?? picked).map((n, i) => ({ step: i + 1, nodeId: n.id, domain: n.domain, action: n.action, pre: n.pre, post: n.post, fallback: n.fallback, reliability: n.reliability, u: n.u,
    needsEvidence: n.needsEvidence, est: { P: r6(n.reliability), C: r6(1 - n.u), O: n.extendability, L: r6(1 - n.cost), I: n.u } }));
  return { ok: true, goalPosts: goals, steps, missingPre, candidatePlans, feasible: missingPre.length === 0 };
}

const dominates = (a, b) => a.reliability >= b.reliability && a.cost <= b.cost && a.u <= b.u && (a.reliability > b.reliability || a.cost < b.cost || a.u < b.u);
/** 互不支配（Pareto 前沿）：reliability 越大、cost 越小、u 越小越好；三项完全相同的只留第一个 */
export function paretoFront(plans) {
  const l = list(plans).filter(isRec).map((p) => ({ id: str(p.id), post: str(p.post), reliability: clamp01(p.reliability, 0.5), cost: Math.max(0, num(p.cost, 0.3)), u: clamp01(p.u, 0.5) }));
  return l.filter((p, i) => !l.some((q, j) => j !== i && (dominates(q, p) || (j < i && q.reliability === p.reliability && q.cost === p.cost && q.u === p.u))));
}

/** ③ 缺口三分法：能力缺口/信息缺口 owner=agent 自己办；只有 >=2 条互不支配好路径的价值缺口才 owner=human 一次点击选 */
export function classifyPlanGaps({ steps = [], missingPre = [], candidatePlans = [], uncertaintyThreshold = 0.45 } = {}) {
  const thr = clamp01(uncertaintyThreshold, 0.45);
  const capabilityGaps = list(missingPre).filter(isRec).map((m) => ({ post: str(m.post), neededBy: str(m.neededBy), reason: str(m.reason) || 'NO_PRODUCER', ...GAP_ACTIONS.capability }));
  const informationGaps = list(steps).filter((s) => isRec(s) && (num(s.u, 0) >= thr || s.needsEvidence === true))
    .map((s) => ({ nodeId: str(s.nodeId), u: num(s.u, 0), reason: num(s.u, 0) >= thr ? 'HIGH_UNCERTAINTY' : 'NEEDS_EVIDENCE', ...GAP_ACTIONS.information }));
  const byPost = new Map();
  for (const p of list(candidatePlans).filter(isRec)) { const k = str(p.post); byPost.set(k, [...(byPost.get(k) ?? []), p]); }
  const valueGaps = [];
  for (const [post, ps] of byPost) { const f = paretoFront(ps); if (f.length >= 2) valueGaps.push({ post, options: f.map((x) => x.id), ...GAP_ACTIONS.value }); }
  return { ok: true, capabilityGaps, informationGaps, valueGaps, askHuman: valueGaps.length > 0 };
}

function summarize(level, plan, gaps) {
  const goal = plan.goalPosts.join('、'); const c = gaps.capabilityGaps.length; const i = gaps.informationGaps.length; const v = gaps.valueGaps.length;
  if (level === 'L3') return JSON.stringify({ goal: plan.goalPosts, steps: plan.steps.map((s) => ({ step: s.step, nodeId: s.nodeId, domain: s.domain, pre: s.pre, post: s.post, est: s.est })), missingPre: plan.missingPre, gaps });
  if (level === 'L2') return `目标「${goal}」：${plan.steps.map((s) => `${s.step}.${s.nodeId}[P${s.est.P} C${s.est.C} L${s.est.L}]`).join(' → ') || '无需动作'}｜能力缺口${c}(agent自补) 信息缺口${i}(先外部自查) 价值权衡${v}${v ? `(人选:${gaps.valueGaps.map((g) => g.options.join('|')).join(';')})` : ''}`;
  if (level === 'L1') return `要得到「${goal}」，因果链：${plan.steps.map((s) => `${s.pre.join('+') || '现成条件'}→(${s.action || s.nodeId})→${s.post.join('/')}`).join('；') || '已具备，无需动作'}｜缺${c}环我自己合成/借链，${i}处先自己查证${v ? `，${v}处需你选路` : ''}`;
  return `想做到「${goal}」：我排出了 ${plan.steps.length} 步。${c ? `有 ${c} 处现在没办法，我会自己去找。` : ''}${i ? `有 ${i} 处没把握，我先自己查证。` : ''}${v ? `有 ${v} 处好办法不止一条，需要你点一下选。` : '不需要你做选择。'}`;
}

/** ④ 一站式入口：索引 → 逆向拼链 → 缺口三分 → 按 subjectLevel(L0 大白话/L1 因果/L2 工程权衡/L3 全白盒) 出 humanSummary；纯内存 */
export function buildUmweltPlan({ goalPosts, knownFacts, nodes, subjectLevel = 'L1', uncertaintyThreshold = 0.45, maxDepth = 5 } = {}) {
  const level = LEVELS.includes(subjectLevel) ? subjectLevel : 'L1';
  const plan = planBackwardDag({ goalPosts, knownFacts, nodes, maxDepth });
  if (!plan.ok) return { ...plan, readOnly: true, subjectLevel: level };
  const gaps = classifyPlanGaps({ steps: plan.steps, missingPre: plan.missingPre, candidatePlans: plan.candidatePlans, uncertaintyThreshold });
  return { ok: true, readOnly: true, subjectLevel: level, ...plan, gaps, humanSummary: summarize(level, plan, gaps) };
}

/** 内置自检：多跳拼链 / 已知跳过 / 抗环 / 空目标 / 三分缺口 */
export function umweltPlannerSelfCheck() {
  const N = (id, pre, post, o = {}) => ({ id, domain: 'demo', pre, post, action: id, reliability: 0.8, u: 0.1, cost: 0.2, ...o });
  const chain = [N('n_goal', ['mid'], ['goal']), N('n_mid', ['raw'], ['mid'], { u: 0.6 }), N('n_raw', [], ['raw'])];
  const ids = (r) => r.steps.map((s) => s.nodeId).join('>');
  const cyc = planBackwardDag({ goalPosts: ['loopA'], nodes: [N('l1', ['loopB'], ['loopA']), N('l2', ['loopA'], ['loopB'])] });
  const ghost = buildUmweltPlan({ goalPosts: ['goal', 'ghost'], nodes: chain });
  const two = buildUmweltPlan({ goalPosts: ['x'], nodes: [N('fast', [], ['x'], { reliability: 0.6, cost: 0.1 }), N('safe', [], ['x'], { reliability: 0.95, cost: 0.6 })] });
  const checks = {
    chainOrder: ids(planBackwardDag({ goalPosts: ['goal'], nodes: chain })) === 'n_raw>n_mid>n_goal',
    knownSkipped: ids(planBackwardDag({ goalPosts: ['goal'], knownFacts: ['mid'], nodes: chain })) === 'n_goal',
    cycleTerminates: cyc.ok === true && cyc.feasible === false && cyc.missingPre.some((m) => m.reason === 'CYCLE'),
    emptyGoalRejected: planBackwardDag({ goalPosts: [] }).error === 'EMPTY_GOAL',
    capabilityGapAgent: ghost.gaps.capabilityGaps.some((g) => g.post === 'ghost' && g.owner === 'agent'),
    informationGapAgent: ghost.gaps.informationGaps.some((g) => g.nodeId === 'n_mid' && g.owner === 'agent'),
    valueGapHuman: two.gaps.valueGaps.length === 1 && two.gaps.valueGaps[0].owner === 'human',
  };
  return { ok: Object.values(checks).every(Boolean), checks };
}

/** 接入层共用入口：atlas(或 nodes 覆盖) + 显式 goals/任务文字 → 规划；提不出目标=idle 并附内置自检（不报错、不写盘） */
export function planFromAtlas(atlas, { goals, intent = '', knownFacts, subjectLevel = 'L1', nodes } = {}) {
  const ns = Array.isArray(nodes) ? nodes : nodesOfAtlas(atlas);
  const goalPosts = strs(goals).length ? strs(goals) : extractGoalPosts(intent, ns);
  if (!goalPosts.length) return { ok: true, readOnly: true, idle: true, nodeCount: ns.length, selfCheck: umweltPlannerSelfCheck() };
  return { nodeCount: ns.length, ...buildUmweltPlan({ goalPosts, knownFacts, nodes: ns, subjectLevel }) };
}
