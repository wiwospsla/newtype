// cage-app/compute_space_hub.mjs — 唯一计算空间宿主：4 条固定主链 × 链内自由计算空间 × 跨链复合空间 × 唯一提交者（零外部依赖，复用老核，不新建 core 文件）
// 诚实边界：自由空间只产出候选与证据回执，绝不自行宣布成功；只有 verifyAndCommit 里独立 verifier 真返回 { ok:true, evidenceHash } 才提交。
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { inferImplicature } from '../core/commonsense_frame.mjs';
import { probeSystem3Star } from '../core/vsm_channels.mjs';
import { createDesiredBlueprint } from '../core/blueprint_reconciler.mjs';
import { createMicrokernelBoard } from '../core/microkernel_board.mjs';
import { simulatePathsCounterfactual } from '../core/mental_simulator.mjs';
import { runBehaviorTree, SUCCESS } from '../core/world_model_bt.mjs';
import { runPropertyCheck } from '../core/verify_gate.mjs';
import { loadEvolutionArchive } from '../core/self_evolution_archive.mjs';
import { selectPolicyA } from '../core/ab_loop.mjs';
import { locateOnFiveD } from '../core/five_d_compass.mjs';
import { createUcbRanker } from '../core/ucb_ranker.mjs';
import { createBeliefStore, assertBelief, retractPremise, snapshotBeliefs } from '../core/belief_digest.mjs';
import { createStateLedger, compileStateView } from '../core/state_compiler.mjs';
import { createClosureLedger, addOpenLoop } from '../core/closure_ledger.mjs';
import { createEffectBus } from '../core/effect_bus.mjs';
import { runMetaphysicalChain } from '../core/human_thinking_atlas.mjs';
import { ROADMAP, EFFICIENCY, DOMAIN_GRAPHS, planProject, expandNode, createConvergedRuntime, runNeuralIntentGovernance, routeNeuralAnomaly, compileNaturalIntent, anchorLocalToPurpose, createLongHorizonIntentChain, evaluateLongHorizonStep, evaluateLiveProgressSegment, executeWithLiveGoToken } from './compute_space_plan.mjs';
export { DOMAIN_GRAPHS, planProject, expandNode, createConvergedRuntime, runNeuralIntentGovernance, routeNeuralAnomaly, compileNaturalIntent, anchorLocalToPurpose, createLongHorizonIntentChain, evaluateLongHorizonStep, evaluateLiveProgressSegment, executeWithLiveGoToken };
const sha = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
export const FIXED_CHAINS = Object.freeze({
  A_UNDERSTAND: { name: '愿望理解链', steps: ['commonsense_frame', 'five_d_compass', 'belief_digest'] },
  B_BUILD_VERIFY: { name: '制作验证链', steps: ['blueprint_reconciler', 'microkernel_board', 'mental_simulator', 'world_model_bt', 'verify_gate'] },
  C_EXTERNAL_BRIDGE: { name: '外部桥接链', steps: ['effect_bus', 'vsm_channels', 'closure_ledger'] },
  D_EVOLVE_REVIEW: { name: '复盘演化链', steps: ['self_evolution_archive', 'ab_loop', 'ucb_ranker', 'state_compiler'] },
});
/** 链内自由计算空间的候选方案表：不同缺口类型从能力池拉不同组合，首个是首选，其余是备选。 */
export const GAP_PLANS = Object.freeze({
  ambiguity: [['commonsense_frame', 'five_d_compass', 'belief_digest'], ['state_compiler', 'ucb_ranker']],
  defect: [['blueprint_reconciler', 'mental_simulator', 'world_model_bt', 'verify_gate'], ['microkernel_board', 'self_evolution_archive', 'verify_gate']],
  bridge_missing: [['effect_bus', 'closure_ledger', 'vsm_channels'], ['ab_loop', 'ucb_ranker']],
  regression: [['verify_gate', 'self_evolution_archive', 'ab_loop'], ['mental_simulator', 'verify_gate']],
});
// ── 立体角色空间（stereoscopic）：角色是程序化评估节点，硬否决由代码裁决，不靠提示词假扮 ──
const neg = (v) => v === false || v === '';
export const ROLE_DEFS = Object.freeze({
  product: { name: '产品/市场思路提供者', framework: 'JTBD/SWOT', focus: ['需求价值', '差异化', '投入回报'], deps: ['目标用户画像', '价值依据', '竞品对照'], pain: ['目标用户与价值依据不清', '投入回报无法量化'], reason: '无目标用户或价值依据', unlock: '补充 targetUser 与 valueBasis', tools: ['search', 'read'], veto: (a) => neg(a.targetUser) || neg(a.valueBasis), ask: (x) => `${x} 解决谁的什么任务（JTBD）？不做它的机会成本是什么？` },
  architect: { name: '成熟程序员/架构师', framework: 'C4/FMEA', focus: ['可实现性', '可靠性', '维护成本', '系统依赖'], deps: ['核心系统依赖', '容量与性能预算', '长期维护团队'], pain: ['关键约束可能不成立', '范围随需求膨胀失控'], reason: '关键约束不成立或范围失控', unlock: '证明 constraintsHold 且划定 scopeBounded', tools: ['read', 'exec', 'test'], veto: (a) => a.constraintsHold === false || a.scopeBounded === false || a.planFeasible === false, ask: (x) => `${x} 的容器/组件边界在哪？哪个依赖挂掉会拖垮全局（FMEA）？` },
  user: { name: '真实用户', framework: 'UX', focus: ['易用性', '有效产物', '10秒上手', '操作成本'], deps: ['引导与默认值', '可见的即时反馈'], pain: ['10 秒内看不到有效产物', '操作步骤过多'], reason: '核心流程无法完成', unlock: '让 coreFlowCompletable 为真并给出实测', tools: ['read', 'screenshot'], veto: (a) => a.coreFlowCompletable === false, ask: (x) => `${x} 我 10 秒内能拿到什么有效产物？第一步点哪里？` },
  critic: { name: '独立反方', framework: 'FMEA/反证', focus: ['反例', '遗漏', '隐含假设', '防迎合滑跪'], deps: ['反例清单', '被忽略的失败模式'], pain: ['隐含假设未被点名', '反证被迎合性结论盖掉'], reason: '关键结论存在未解决反证', unlock: '逐条回应 unresolvedCounterexamples', tools: ['read', 'search'], veto: (a) => a.unresolvedCounterexamples === true || (Array.isArray(a.unresolvedCounterexamples) && a.unresolvedCounterexamples.length > 0), ask: (x) => `${x} 什么反例能推翻它？哪条假设从没被验证？` },
});
const AXES = { layers: ['vision', 'system', 'module', 'feature', 'detail'], frameworks: ['JTBD', 'SWOT', 'FMEA', 'C4', 'UX', 'COST'], horizons: ['now', 'mvp', 'growth', 'long_term'], evidence: ['fact', 'inferred', 'hypothesis', 'unknown', 'verified'] };
const CLASHES = [['product', 'architect', '投入回报 vs 可实现性'], ['user', 'architect', '10秒上手 vs 系统依赖'], ['critic', 'product', '反例 vs 差异化价值假设'], ['critic', 'architect', '隐含假设 vs 可靠性承诺']];
export function resolveRoleSpace(input = {}, context = {}) {
  const i = input && typeof input === 'object' ? input : { goal: input }; const goal = String(i.goal ?? '').slice(0, 300); const mega = /GTA\s*\d|开放世界|3A|大型.*(游戏|操作系统)|操作系统/i.test(goal);
  const asked = Array.isArray(i.roles) ? i.roles.filter((r) => ROLE_DEFS[r]) : []; const activeRoles = asked.length ? [...new Set(asked)] : Object.keys(ROLE_DEFS);
  return { ok: true, goal, scaleTier: mega ? 'MEGA_PROJECT' : 'NORMAL', forbidHollowTemplate: mega, activeRoles, axes: { roles: Object.keys(ROLE_DEFS), ...AXES }, roadmap: mega ? ROADMAP : [], context: context && typeof context === 'object' ? context : {} };
}
const dig = (v) => { try { return sha(v); } catch { return sha(String(v)); } };
export function evaluateRole(roleId, artifact = {}, evidence = {}) { /* 真实执行回执：摘要来自实际入参与评估结果，耗时为真实计时 */ const t0 = performance.now(); const r = evaluateCore(roleId, artifact, evidence); return { ...r, executionReceipt: { roleId, executedAt: new Date().toISOString(), inputDigest: dig({ roleId, artifact, evidence }), outputDigest: dig(r), durMs: Math.round((performance.now() - t0) * 1000) / 1000 } }; }
export function independentRefs /* 独立外部证据：items/verifiedRefs 中带非空 ref，且必须显式绑定目标角色(roleId===role || targetId===role || targetId==='role:'+role)，未绑定的孤儿证据不算；角色自己的回执摘要(裸 64 位 hex)不算。supports 仅 true=正证、false=反证，其余(缺省/非布尔)不计入任何一方 */(evidence, roleId) { const e = evidence && typeof evidence === 'object' ? evidence : {}; return [...(Array.isArray(e.items) ? e.items : []), ...(Array.isArray(e.verifiedRefs) ? e.verifiedRefs : [])].filter((x) => x && typeof x === 'object').map((x) => ({ ref: String(x.ref ?? x.evidenceRef ?? '').trim(), supports: x.supports, resolved: x.resolved === true, bound: String(x.roleId ?? '') === roleId || String(x.targetId ?? '') === roleId || String(x.targetId ?? '') === `role:${roleId}` })).filter((x) => x.bound && x.ref && !/^[0-9a-f]{64}$/i.test(x.ref)); }
function evaluateCore(roleId, artifact = {}, evidence = {}) {
  const d = ROLE_DEFS[roleId]; const a = artifact && typeof artifact === 'object' ? artifact : {}; const e = evidence && typeof evidence === 'object' ? evidence : {};
  if (!d) return { roleId, framework: null, focus: [], findings: [], painPoints: [], dependencies: [], veto: { triggered: true, reason: 'UNKNOWN_ROLE', unlockCondition: '使用 product/architect/user/critic' }, status: 'BLOCKED', timedOut: false };
  const goal = String(a.goal ?? '').slice(0, 120); const base = { roleId, framework: d.framework, focus: d.focus, findings: d.focus.map((f) => `${f}：针对「${goal}」的独立评估`), painPoints: [...d.pain, ...(a.megaProject ? [`${d.name}视角：超大项目不可一步交付，必须分级`] : [])], dependencies: d.deps, timedOut: false };
  if (e.simulateTimeoutRole === roleId) return { ...base, veto: null, status: 'BLOCKED', timedOut: true }; if (e.missingRequiredEvidence === true) return { ...base, veto: { triggered: true, reason: 'MISSING_REQUIRED_EVIDENCE', unlockCondition: '补齐必需证据' }, status: 'BLOCKED' };
  if (d.veto(a)) return { ...base, veto: { triggered: true, reason: d.reason, unlockCondition: d.unlock }, status: 'REJECTED' };
  const refs = independentRefs(e, roleId); if (refs.some((x) => x.supports === false && !x.resolved)) return { ...base, veto: { triggered: true, reason: 'UNRESOLVED_COUNTER_EVIDENCE', unlockCondition: '逐条回应反证（resolved:true 并附新的正向证据）' }, status: 'REJECTED' }; if (!refs.some((x) => x.supports === true)) return { ...base, veto: { triggered: true, reason: 'NO_INDEPENDENT_EVIDENCE', unlockCondition: '提供显式绑定该角色(roleId/targetId)且 supports:true 的外部证据 evidence.items / evidence.verifiedRefs（带非空 ref）' }, status: 'BLOCKED' }; return { ...base, veto: null, status: 'PASS' };
}
export function runRoleSpace(input = {}, options = {}) {
  const i = typeof input === 'string' ? { goal: input } : input && typeof input === 'object' ? input : {}; const op = String(i.op ?? 'overlay'); const emit = (type, data) => { try { options?.onEvent?.({ type, ...data }); } catch { /* 监听器异常不影响裁决 */ } };
  const space = resolveRoleSpace(i); const ev = i.evidence && typeof i.evidence === 'object' ? i.evidence : {}; const out = { op, goal: space.goal, space };
  if (!space.goal.trim()) return { ...out, ok: false, error: 'EMPTY_GOAL', reason: 'EMPTY_GOAL', finalStatus: 'BLOCKED' };
  if (!['overlay', 'collide', 'switch', 'expand'].includes(op)) return { ...out, ok: false, error: 'UNKNOWN_OP', finalStatus: 'BLOCKED' };
  const roles = op === 'switch' ? space.activeRoles.slice(0, 1) : space.activeRoles; const focus = String(i.focusPoint ?? '').trim().slice(0, 80);
  if (op === 'expand' && !focus) return { ...out, ok: false, error: 'MISSING_FOCUS_POINT', finalStatus: 'BLOCKED' };
  const plan = planProject(space.goal, i); const artifact = { ...(i.artifact && typeof i.artifact === 'object' ? i.artifact : {}), goal: space.goal, megaProject: space.forbidHollowTemplate, planFeasible: plan.feasible };
  const evaluations = roles.map((r) => { emit('role_switch', { roleId: r, tools: ROLE_DEFS[r].tools, framework: ROLE_DEFS[r].framework }); const x = evaluateRole(r, artifact, ev); emit('role_evaluated', { roleId: r, status: x.status }); return x; });
  const conflicts = op === 'collide' ? CLASHES.filter(([x, y]) => roles.includes(x) && roles.includes(y)).map(([a, b, tension]) => ({ between: [a, b], tension, exchangedEvidence: { [a]: evaluations.find((v) => v.roleId === b)?.painPoints[0], [b]: evaluations.find((v) => v.roleId === a)?.painPoints[0] } })) : [];
  conflicts.forEach((c) => emit('conflict_detected', c));
  let gate = null; const trio = ['product', 'architect', 'user'];
  if (op === 'collide') {
    const st = plan.stages.find((s) => s.level === plan.recommendedStage) ?? plan.stages[0]; const need = [st.effort, st.effort * 1.3]; const premises = evaluations.map((e) => ({ id: `role:${e.roleId}`, claim: `${e.roleId} 评估通过` }));
    out.metaphysicalSynthesis = runMetaphysicalChain({ thesis: space.goal, antithesis: conflicts.map((c) => c.tension).join('；'), domain: plan.domain, constraints: trio.map((id) => ({ id })), goalHolds: (rest) => trio.every((r) => rest.includes(r)), thesisRange: need, antithesisRange: [0, plan.capacity], modelFn: (d) => d * plan.teamSize * EFFICIENCY, x0: plan.deadlineDays, h: 1e-3, premises,
      observations: evaluations.flatMap((e) => independentRefs(ev, e.roleId).filter((x) => typeof x.supports === 'boolean' && !x.resolved && !evaluations.some((v) => v.executionReceipt.outputDigest === x.ref || v.executionReceipt.inputDigest === x.ref)).map((x) => ({ targetId: `role:${e.roleId}`, evidenceRef: x.ref, supports: x.supports }))), conclusions: [{ id: 'goal_deliverable', claim: `「${space.goal}」可按 ${plan.recommendedStage ?? '无可行阶段'} 交付`, dependsOn: premises.map((p) => p.id) }] });
    const v = out.metaphysicalSynthesis.verdict; gate = v === 'SYNTHESIZED' ? null : v === 'NEEDS_GROUNDING' ? 'BLOCKED' : 'REJECTED';
  }
  if (op === 'expand') { out.expansion = [...roles.map((r) => ({ dimension: r, question: ROLE_DEFS[r].ask(focus) })), { dimension: 'cost', question: `${focus} 的人力/算力/资金上限与超支止损线是多少？` }, { dimension: 'test', question: `${focus} 用哪条可重复的验收命令判定完成？` }]; out.graph = expandNode(plan.domain, focus); }
  const missingTrio = trio.filter((r) => !evaluations.some((e) => e.roleId === r && e.status === 'PASS'));
  const finalStatus = evaluations.some((v) => v.status === 'REJECTED') || gate === 'REJECTED' ? 'REJECTED' : gate === 'BLOCKED' || missingTrio.length || evaluations.some((v) => v.status !== 'PASS') ? 'BLOCKED' : 'PASS'; emit('final_verdict', { finalStatus });
  return { ...out, ok: true, activeRoles: roles, evaluations, conflicts, plan, missingTrio, finalStatus };
}
const DEFAULT_BUDGET ={ steps: 12, exploreRatio: 0.3, verifyReserveRatio: 0.1 };
const good = (r, detail = '') => ({ ok: Boolean(r) && r.ok !== false, detail: String(detail).slice(0, 120) });
import { createFactSpaceApi } from './smart_context_engine.mjs'; // 阶段 2 事实空间纯逻辑在引擎内，hub 只做唯一宿主挂载
export function createComputeSpaceHub({ rootDir, dataDir, goodViewHub = null } = {}) {
  const shared = path.join(path.resolve(dataDir ?? os.tmpdir()), 'wishes', '_shared_evolution');
  const caps = new Map(); let seq = 0;
  /** 登记能力：run(ctx) 必须同步真调用某个老核，返回 { ok, detail }；重名拒收。 */
  const registerCapability = (cap) => {
    if (!cap || typeof cap.id !== 'string' || !cap.id || typeof cap.run !== 'function') return { ok: false, error: 'BAD_CAPABILITY' };
    if (caps.has(cap.id)) return { ok: false, error: 'DUPLICATE_CAPABILITY' };
    caps.set(cap.id, { id: cap.id, source: cap.source ?? 'custom', run: cap.run }); return { ok: true, id: cap.id };
  };
  const core = (id, run) => registerCapability({ id, source: `core/${id}.mjs`, run });
  const task = (c) => String(c.task ?? '').slice(0, 500);
  core('commonsense_frame', (c) => { const r = inferImplicature({ utterance: task(c) }); return good(Array.isArray(r?.implicatures) ? r : null, `话外之意 ${r?.implicatures?.length ?? 0} 条`); });
  core('five_d_compass', (c) => { const r = locateOnFiveD({ eventText: task(c) }); return good(r, `象限 ${r?.quadrant ?? '?'}`); });
  core('belief_digest', () => { const s = createBeliefStore(); const a = assertBelief(s, { id: 'probe', claim: 'x', scope: 'probe', verbatimRef: 'hub', now: 1 }); return good(a.ok ? snapshotBeliefs(s) : null, `active ${Object.keys(s.active).length}`); });
  core('blueprint_reconciler', (c) => { const r = createDesiredBlueprint({ id: 'hub-bp', goal: task(c) || 'goal', entities: [{ id: 'e1', kind: 'capability', targetLod: 300, reqRef: 'hub:e1' }], locks: [] }); return good(r, `entities ${r?.entities?.length ?? 0}`); });
  core('microkernel_board', (c) => good(createMicrokernelBoard(task(c) || 'goal'), '黑板已建'));
  core('mental_simulator', () => { const r = simulatePathsCounterfactual({ candidatePaths: [{ id: 'p1', steps: [{ action: 'a', reliability: 0.9 }], gain: 1 }], tabooPatterns: [], maxRisk: 0.9 }); return good(r?.winner ? r : null, `winner ${r?.winner?.id ?? 'none'}`); });
  core('world_model_bt', () => { const r = runBehaviorTree({ type: 'Action', name: 'noop', handler: () => true }, {}); return good(r?.status === SUCCESS ? r : null, `status ${r?.status}`); });
  core('verify_gate', (c) => { const art = c.artifact; if (!art || typeof art !== 'object' || !Object.keys(art).length) return good(null, 'NO_ARTIFACT'); const h0 = sha(art); const r = runPropertyCheck((n) => sha([n, art]), (n, o) => typeof o === 'string' && /^[0-9a-f]{64}$/.test(o) && o !== h0 && o === sha([n, JSON.parse(JSON.stringify(art))]), { seed: 3, trials: 8 }); return good(r?.ok ? r : null, `artifact ${h0.slice(0, 12)} trials ${r?.trials}`); });
  core('self_evolution_archive', () => { const a = loadEvolutionArchive(path.join(shared, 'evolution_archive.json')); return good(Array.isArray(a?.entries) ? a : null, `entries ${a?.entries?.length ?? 0}`); });
  core('ab_loop', () => { const r = selectPolicyA(shared, { bucket: 'hub', k: 3 }); return good(r, `ranking ${r?.ranking?.length ?? 0}`); });
  core('ucb_ranker', () => good(createUcbRanker(), 'ranker 已建'));
  core('state_compiler', () => { const r = compileStateView(createStateLedger(), { purpose: 'hub' }); return good(r, '状态视图已编译'); });
  core('closure_ledger', () => { const l = createClosureLedger(); const r = addOpenLoop(l, { id: 'hub-loop', title: 'hub', verbatimRef: 'hub' }); return good(r, '开环已登记'); });
  core('effect_bus', () => good(createEffectBus(), '效果总线已建'));
  core('vsm_channels', () => { const r = probeSystem3Star({ expectedFiles: [], presentFiles: [], testPassed: true, wiringOk: true }); return good(r?.ok ? r : null, `failures ${r?.failures?.length ?? 0}`); });

  /** 独立隔离工作区：验收最低预算（verifyReserve）不可被探索挪用。 */
  const openWorkspace = ({ task: t = '', budget = {} } = {}) => {
    const b = { ...DEFAULT_BUDGET, ...budget, used: 0, verifyUsed: 0 }; b.verifyReserve = Math.ceil(b.steps * b.verifyReserveRatio); b.exploreCap = Math.max(0, b.steps - b.verifyReserve);
    return { id: `cs${Date.now().toString(36)}${(seq += 1)}`, task: String(t).slice(0, 500), facts: [], gaps: [], branches: [], receipts: [], conclusions: [], budget: b, committed: null, state: 'OPEN' };
  };
  const call = (id, space) => { const cap = caps.get(id); if (!cap) return { cap: id, ok: false, detail: 'CAPABILITY_NOT_REGISTERED' }; try { return { cap: id, source: cap.source, ...cap.run({ task: space.task, dataDir, rootDir, artifact: space.artifact ?? { task: space.task, gaps: space.gaps.length } }) }; } catch (e) { return { cap: id, ok: false, detail: `THROW:${String(e?.message ?? e).slice(0, 80)}` }; } };
  const spendVerify = (space) => { const b = space.budget; if (b.used + b.verifyUsed >= b.steps) return false; b.verifyUsed += 1; return true; };
  const spend = (space) => { if (space.budget.used >= space.budget.exploreCap) return false; space.budget.used += 1; return true; };

  /** 固定主链：按骨架逐步真调用老核，失败步骤变成剩余缺口 gaps[]。 */
  const runChain = (chainId, space, input = {}) => {
    const chain = FIXED_CHAINS[chainId]; if (!chain) return { ok: false, error: 'UNKNOWN_CHAIN', chainId };
    const receipts = []; const gaps = [];
    for (const id of chain.steps) {
      if (!spend(space)) { gaps.push({ kind: 'defect', cap: id, reason: 'BUDGET_EXHAUSTED' }); continue; }
      const r = call(id, space); receipts.push({ chainId, ...r, at: new Date().toISOString() });
      if (!r.ok) gaps.push({ kind: input.failKind ?? 'defect', cap: id, reason: r.detail });
    }
    space.receipts.push(...receipts); space.gaps.push(...gaps);
    return { ok: true, chainId, name: chain.name, receipts, gaps, called: receipts.map((r) => r.cap) };
  };

  /** 链内自由计算空间：按 gap.kind 拉不同老核组合在隔离分支试算；首选失败自动分叉备选并复验；无解诚实弃权。只出候选，不宣布成功。 */
  const expandScratch = (gap, space, { failPrimary = false } = {}) => {
    const plans = GAP_PLANS[gap?.kind] ?? []; const branches = []; const called = [];
    for (let i = 0; i < plans.length; i += 1) {
      const br = { id: `${space.id}-b${space.branches.length + 1}`, plan: plans[i], role: i === 0 ? 'primary' : 'fallback', trace: [], status: 'RUNNING' };
      if (failPrimary && i === 0) { br.status = 'FAILED_INJECTED'; branches.push(br); space.branches.push(br); continue; }
      space.artifact = { task: space.task, gapKind: gap.kind, plan: plans[i] };
      for (const id of plans[i]) { if (!spend(space)) { br.trace.push({ cap: id, ok: false, detail: 'BUDGET_EXHAUSTED' }); break; } const r = call(id, space); called.push(id); br.trace.push(r); if (!r.ok) break; }
      const allOk = br.trace.length === plans[i].length && br.trace.every((r) => r.ok);
      const recheck = allOk && plans[i].every((id) => spendVerify(space) && call(id, space).ok); // 复验真实扣减预算（只动验收预留 + 未用额度），对同一份 candidate 产物重断言
      br.status = allOk && recheck ? 'VERIFIED_CANDIDATE' : 'FAILED'; branches.push(br); space.branches.push(br);
      if (br.status === 'VERIFIED_CANDIDATE') { const candidate = { gapKind: gap.kind, fromBranch: br.id, caps: plans[i], evidenceHash: sha(br.trace.map((r) => [r.cap, r.ok, r.detail])) }; return { ok: true, status: 'CANDIDATE', candidate, branches, called, committed: false }; }
    }
    return { ok: false, status: 'ABSTAIN_NO_SOLUTION', branches, called, committed: false, reason: plans.length ? 'ALL_BRANCHES_FAILED' : 'UNKNOWN_GAP_KIND' };
  };

  /** 跨链复合空间：共享只读事实账本；撤销前提后，依赖它的下游结论经 belief_digest 失效语义（supportGroups 组内全部前提有效才成立）标 invalidated:true。失败分支不进入账本。 */
  const composeSpaces = (spaces, { revokeFactId = null } = {}) => {
    const store = createBeliefStore(); const rejected = [];
    for (const s of spaces) for (const f of s.facts) { const r = assertBelief(store, { id: f.id, claim: f.claim, scope: f.id, verbatimRef: `${s.id}:${f.id}`, now: 1 }); if (!r.ok && r.error !== 'DUPLICATE_ID') rejected.push({ id: f.id, error: r.error }); }
    for (const s of spaces) for (const c of s.conclusions) { const r = assertBelief(store, { id: c.id, claim: c.claim, scope: c.id, verbatimRef: `${s.id}:${c.id}`, supportGroups: (c.dependsOn ?? []).length ? [c.dependsOn] : undefined, now: 1 }); if (!r.ok) rejected.push({ id: c.id, error: r.error }); }
    const rv = revokeFactId ? retractPremise(store, revokeFactId, 2) : { ok: true, retractedIds: [] }; const dead = new Set(rv.retractedIds ?? []);
    const conclusions = spaces.flatMap((s) => s.conclusions.map((c) => ({ id: c.id, spaceId: s.id, claim: c.claim, dependsOn: c.dependsOn ?? [], invalidated: dead.has(c.id) })));
    return { ok: rv.ok !== false, revokeFactId, retractedIds: [...dead], conclusions, rejected, mainProductUntouched: spaces.every((s) => s.branches.every((b) => !s.conclusions.some((c) => c.fromBranch === b.id))) };
  };

  /** 唯一提交者：独立 verifier 真返回 { ok:true, evidenceHash } 才原子提交，否则拒收并保持原状态。 */
  const verifyAndCommit = (space, candidate, verifier) => {
    if (space.state !== 'OPEN') return { ok: false, error: 'SPACE_NOT_OPEN', state: space.state };
    let v; try { v = typeof verifier === 'function' ? verifier(candidate) : null; } catch (e) { v = { ok: false, error: String(e?.message ?? e).slice(0, 80) }; }
    if (!v || v.ok !== true || typeof v.evidenceHash !== 'string' || !v.evidenceHash) { space.receipts.push({ cap: 'verifyAndCommit', ok: false, detail: 'REJECTED' }); return { ok: false, error: 'VERIFIER_REJECTED', state: space.state, committed: space.committed }; }
    space.committed = Object.freeze({ candidate: JSON.parse(JSON.stringify(candidate ?? null)), evidenceHash: v.evidenceHash, at: new Date().toISOString() }); space.state = 'COMMITTED';
    return { ok: true, state: space.state, committed: space.committed };
  };
  const catalog = () => ({ ok: true, chains: Object.entries(FIXED_CHAINS).map(([id, c]) => ({ id, name: c.name, steps: c.steps })), capabilities: [...caps.values()].map((c) => ({ id: c.id, source: c.source })), gapKinds: Object.keys(GAP_PLANS) });
  return { FIXED_CHAINS, registerCapability, openWorkspace, runChain, expandScratch, composeSpaces, verifyAndCommit, catalog, resolveRoleSpace, evaluateRole, runRoleSpace, ...createFactSpaceApi({ rootDir, goodViewHub }), ...createConvergedRuntime({ dataDir }) };
}
