// tools/coder_microkernel_sources.mjs —— caged_coder 的微内核知识源注册表（从主循环抽离）。零 npm 依赖、不写盘。
// 铁律：每个源 run 的产出都经 emitEffects(bus, sourceId, …) 登记 TELEMETRY（需要注入的另外登记 INJECT_STEP），不再“算完没人接”。
import { diagnoseThorns } from '../core/vigil_self_heal.mjs';
import { evaluateAlgedonic } from '../core/vsm_channels.mjs';
import { FLOW_MODE } from '../core/adaptive_morph_cage.mjs';
import { redescribeChainsToLogic } from '../core/logic_redescription.mjs';
import { breakFixationCK } from '../core/creative_bridge.mjs';
import { chunkSlowTraceToFast } from '../core/three_flows.mjs';
import { assignCounterfactualCredit } from '../core/niche_restructurer.mjs';
import { synthesizeUpstreamReport, sourceFromViewSense } from '../core/mediator_governor.mjs';
import { propagateLockRipple, formatFlowDashboard } from '../core/blueprint_reconciler.mjs';
import { retractPremise } from '../core/belief_digest.mjs';
import { applyOverlayLayer } from '../core/scene_world_kernel.mjs';
import { getSharedPhysicsWorld, upsertWorldEntity, linkWorldEdge, observeMembranePut, compressWorldSeed } from '../core/unified_physics_world.mjs';
import { computeMomentumRide, spawnRewardRespectingSubtasks, stepTriadCayley, createOakSubject, evaluateOakFeatures, evaluateOptionPromotion } from '../core/oak_triad_subject.mjs';
import { createFieldBridge } from '../core/field_to_chain_bridge.mjs';
import { spectralCycleDetect } from '../core/goodview_ops_geometry.mjs';
import { defineViewBoundary, locateInBoundary } from '../core/view_boundary.mjs';
import { createExoskeletonRegistry, translateUtteranceToContract, translateSelfState } from '../core/cognitive_exoskeleton.mjs';
import { createCellComplex, addPoint, addLine, computeTopologicalInvariants } from '../core/topological_cell_complex.mjs';

const plain = (out) => { try { return JSON.parse(JSON.stringify(out ?? null)); } catch { return String(out).slice(0, 200); } }; // 遥测值必须可序列化

/**
 * 把全部微内核知识源注册到 board。deps 由主循环注入：
 *  registerKnowledgeSource / emitEffects / effectBus —— 注册器与统一效应总线
 *  st() —— 主循环实时可变态 { stallStreak, greenAfterEdit, sawFail, vsmRedline, lastProbe }（let 变量不能按值传）
 *  其余为各源只读闭包：events trace task list miss nicheBubble jitFeed jitFed lastErr vsmUnclog morphNow closureNow entrenchNow bpNow（白模 { rec, sup, desired }）
 */
export function registerCoderMicrokernelSources(board, deps) {
  const { registerKnowledgeSource, emitEffects, effectBus, st, events, trace, task, list, miss, nicheBubble, jitFeed, jitFed, lastErr, vsmUnclog, morphNow, closureNow, entrenchNow, bpNow } = deps;
  const emit = (id, effects) => emitEffects(effectBus, id, effects.length ? { effects } : { noOp: true });
  /** 统一包装：run 产出原样回给黑板，同时登记 TELEMETRY 效应（key 非空才合法，不会被总线拒收成死输出） */
  const reg = (spec) => registerKnowledgeSource(board, { ...spec, run: (b) => { const out = spec.run(b); emit(spec.id, [{ kind: 'TELEMETRY', key: `microkernel:${spec.id}`, value: plain(out), priority: 1 }]); return out; } });
  // 统一物理世界：白模距离 D 作为“空间膜”实测喂给观测器（独立证据=已收敛实体数，已验证锁=白模锁链数），见微知著联动其余膜；纯内存
  // 共享唯一活世界：与 proxy 网关 / admin_api 同一个实例；重复注册微内核只并入、绝不覆盖已有实体与 version
  const physWorld = getSharedPhysicsWorld('default', { selfLocation: 'caged_coder', capabilities: ['edit'] });
  if (!physWorld.entities.has('blueprint')) upsertWorldEntity(physWorld, { id: 'blueprint', kind: 'blueprint', affordances: ['edit'], reqRef: 'blueprint_flow_sensor' });
  const observeBlueprintPhysics = (b) => {
    const dVal = Number.isFinite(Number(b.rec?.D)) ? Number(b.rec.D) : 1; // D 缺失/NaN = 最大未收敛 1，绝不当成“完美收敛 0”
    const o = observeMembranePut(physWorld, { entityId: 'blueprint', membrane: 'spatial', observed: dVal, indepEvidenceCount: b.rec.counts?.converged ?? 0, verifiedLockCount: b.desired?.locks?.length ?? 0 });
    const { spatial, mass, lod } = o.linkedPredictions;
    return { mass: o.mass, linked: { spatial, mass, lod }, seed: compressWorldSeed(physWorld, { focusEntityId: 'blueprint' }) };
  };
  // OaK 元主体 × 三元凯莱嵌合：状态 z=[主体A=已收敛占比, 世界W=白模距离D, 工具L=缺口占比] 跨步保留；纯内存
  const oak = createOakSubject({ id: 'microkernel_oak', features: ['f_progress', 'f_progress_dup', 'f_regress', 'f_missing'], options: ['converge_policy'] }); let triadZ = [0, 0, 0];
  const stepOakTriad = (b, task0) => {
    const N = Math.max(1, Number(b.rec.N) || 1); const c = b.rec.counts ?? {};
    const dVal = Number.isFinite(Number(b.rec?.D)) ? Number(b.rec.D) : 1; // 缺数据按最大未收敛 1，不伪装成 0
    const tri = stepTriadCayley({ z: triadZ, jAW: 0.6, jLA: 0.3, jWL: 0.5, rA: 0.1, rW: 0.1, rL: 0.1, r: 0.05, b: [(c.converged ?? 0) / N, dVal, (c.missing ?? 0) / N], h: 0.2 });
    triadZ = tri.zNext;
    const ride = computeMomentumRide({ envSlope: [-(Number(b.sup.v) || 0), Number(b.sup.accel) || 0], targetDir: [1, 0], uMax: 1 }); // 目标=收敛方向；v<0（D 在降）即顺势
    const sp = spawnRewardRespectingSubtasks(oak, { blindHoles: (b.rec.missingIds ?? []).map((id) => ({ id, kind: 'sorry' })), highResidualEntities: (b.rec.driftIds ?? []).map((id) => ({ id, residual: 0.6 })), humanGoal: String(task0 ?? '').slice(0, 80) });
    return { energy: tri.energyAfter, mode: tri.mode, a: ride.a, uNorm: ride.uNorm, subtasks: oak.subtasks.length, spawned: sp.spawned };
  };
  // 热路径真闭环：监控员配额/跨刻度跃迁 + OaK F(剪枝)+O(Option 晋升) + Lean 元 β1 盲区洞/排斥尖刺 + 同步写共享活世界。产出全部进 INJECT_STEP 文本与 TELEMETRY，无死输出
  const fieldBridge = createFieldBridge({ runId: 'microkernel' }); const win = []; let hotStep = 0; // win = Option 晋升滚动窗口（最近 40 步 {ok, err}）
  const asArr = (x) => (Array.isArray(x) ? x : []); const bid = (x) => `bp:${x}`;
  const structOf = (b) => { // 白模实体 id + 合法锁链（from→to，去自环）
    const es = b.desired?.entities; const base = es instanceof Map ? [...es.keys()] : Array.isArray(es) ? es.map((e) => e?.id) : Object.keys(es ?? {});
    const locks = asArr(b.desired?.locks).filter((l) => l?.from && l?.to && l.from !== l.to);
    return { ids: [...new Set([...base, ...locks.flatMap((l) => [l.from, l.to])].filter((x) => typeof x === 'string' && x))].slice(0, 60), locks };
  };
  const hotLoop = (b, ripple) => {
    hotStep++; const sup = b.sup; const v = Number(sup.v) || 0; const eps = Number.isFinite(Number(sup.eps)) ? Number(sup.eps) : 0.01; const qMin = Math.max(1, Math.floor(Number(sup.qMin) || 1));
    const D = Number.isFinite(Number(b.rec.D)) ? Number(b.rec.D) : 1; const N = Math.max(1, Number(b.rec.N) || 1);
    // ① 真配额与跨刻度跃迁：quota=监控员 nextQuota；escalateScale 时发 [跨刻度跃迁] 并把建议动作配额减半（不低于 qMin）
    const quota = Number.isFinite(Number(sup.nextQuota)) ? Math.max(qMin, Math.floor(Number(sup.nextQuota))) : qMin; const escalate = sup.escalateScale === true;
    const advised = escalate ? Math.max(qMin, Math.floor(quota / 2)) : quota;
    // ② OaK F+S+O：每步成败与残差记在 oak 上；特征单删剪枝；窗口内精确二项 + 乘积误差门做 Option 晋升
    const ok = v > eps; const err = Math.min(1, Math.max(0, D)); (oak.history ??= []).push({ step: hotStep, ok, residual: err }); if (oak.history.length > 200) oak.history.shift();
    win.push({ ok, err }); if (win.length > 40) win.shift();
    const fe = evaluateOakFeatures(oak, { marginals: { f_progress: Math.max(0, v), f_progress_dup: Math.max(0, v), f_regress: Math.max(0, -v), f_missing: (b.rec.counts?.missing ?? 0) / N }, n: 1e5 });
    const promo = evaluateOptionPromotion({ trials: win.length, wins: win.filter((x) => x.ok).length, errors: win.map((x) => x.err), targetSuccess: 0.8 }); oak.options[0].status = promo.status;
    // ③ Lean 元：REGRESSING/STALL 时对锁链边（无锁链则对工作槽）打排斥尖刺刻世界曲率；白模实体+锁链建胞腔复形算 β1 盲区洞数
    const { ids, locks } = structOf(b); const slotId = b.rec.nextWorkSlot?.id; const edgeIds = locks.map((l) => `${l.from}->${l.to}`); const blame = edgeIds.length ? edgeIds : (slotId ? [`slot:${slotId}`] : []);
    const eBefore = fieldBridge.scoreRouteEnergy(blame, 0).energy; const bad = sup.status === 'REGRESSING' || sup.status === 'STALL_LOW_PROGRESS';
    const failure = bad && blame.length ? fieldBridge.applyFailure({ id: `mk:${hotStep}`, evidenceRef: `blueprint#t${sup.t ?? hotStep}`, severity: Math.min(1, 0.5 + Math.abs(v)), attribution: blame.map((edgeId) => ({ edgeId, share: 1 / blame.length })) }) : { status: 'skip' };
    const eAfter = fieldBridge.scoreRouteEnergy(blame, 0).energy; const spikes = fieldBridge.snapshot().spikes;
    const cx = createCellComplex(); ids.forEach((id) => addPoint(cx, { id })); locks.forEach((l) => addLine(cx, { id: `${l.from}->${l.to}`, from: l.from, to: l.to })); const topo = computeTopologicalInvariants(cx);
    // ④ 写共享活世界：白模实体、锁链边、波及边（D 与质量 M 已由 observeBlueprintPhysics 写入同一世界）
    for (const id of ids) if (!physWorld.entities.has(bid(id))) upsertWorldEntity(physWorld, { id: bid(id), kind: 'blueprint_entity', affordances: ['edit'], reqRef: 'blueprint:desired' });
    const inSet = new Set(ids); for (const l of locks) if (inSet.has(l.from) && inSet.has(l.to)) linkWorldEdge(physWorld, { from: bid(l.from), to: bid(l.to), w: 0.5 });
    for (const id of asArr(ripple?.impactedIds)) if (slotId && inSet.has(id) && inSet.has(slotId) && !physWorld.edges.some((e) => e.u === bid(slotId) && e.v === bid(id))) linkWorldEdge(physWorld, { from: bid(slotId), to: bid(id), w: 0.3 });
    const text = `${escalate ? '[跨刻度跃迁] 当前尺度无法收敛，先上升一级：重划模块边界/换更粗切入点再动手；' : ''}建议动作配额=${advised}(监控员=${quota}${escalate ? '，跃迁减半' : ''}) OaK剪枝=${fe.prunedIds.length}/累计${oak.pruned.length} Option=${promo.status} Lean:β1盲区洞=${topo.betti1} 排斥尖刺=${failure.status === 'applied' ? blame.length : 0}边 E=${eAfter.toFixed(2)}`;
    return { text, quota, advisedQuota: advised, escalateScale: escalate, oakLoop: { prunedCount: oak.pruned.length, prunedIds: fe.prunedIds, kept: fe.kept, oakPromotion: promo.status, pBinom: promo.pBinom, trials: promo.n, wins: promo.wins, prod: promo.prod, errThreshold: promo.errThreshold }, lean: { betti1: topo.betti1, V: topo.V, E: topo.E, spikeStatus: failure.status, blame, spikes: Object.fromEntries(blame.map((e) => [e, spikes[e] ?? 0])), energyBefore: eBefore, energyAfter: eAfter }, world: { version: physWorld.version, entityCount: physWorld.entities.size } };
  };
  const algedonic = () => { const s = st(); return evaluateAlgedonic({ redlineHit: s.vsmRedline, auditFailed: s.lastProbe ? !s.lastProbe.ok : false }); };
  reg({ id: 'vigil', circle: 'risk', canTrigger: (b) => b.cognition.risk.failed === true, urgency: () => 0.9, run: () => ({ thornCount: diagnoseThorns(events).thornCount }) });
  reg({ id: 'state_compiler', circle: 'env', canTrigger: (b) => miss(b).length > 0, urgency: (b) => Math.min(1, miss(b).length / 5), run: (b) => ({ gaps: miss(b).slice(0, 6) }) });
  reg({ id: 'niche', circle: 'self', canTrigger: (b) => b.phase === 'pre' && Boolean(nicheBubble), urgency: () => 0.4, run: () => ({ bubble: nicheBubble.slice(0, 120) }) });
  // 事中即时投喂：只在真实报错且账本里有词面命中的避坑项（且没喂过）时举手；一路顺风 0 执行
  reg({ id: 'worked_example_jit', circle: 'risk', canTrigger: (b) => b.cognition.risk.failed === true && jitFeed().count > 0, urgency: () => 0.7, run: () => {
    const f = jitFeed(); f.examples.forEach((e) => jitFed.add(e.id));
    emit('worked_example_jit', f.promptText ? [{ kind: 'INJECT_STEP', section: 'worked_example_jit', priority: 70, text: `[对症3行可抄例] 刚才的报错在避坑账本里有同类，照抄：\n${f.promptText}` }] : []);
    return { fed: f.examples.map((e) => e.id) };
  } });
  // VSM：谁举手谁上——没震荡/没撞红线时这两个能力 0 执行
  reg({ id: 'vsm_unclog', circle: 'risk', canTrigger: () => vsmUnclog().clogged, urgency: () => 0.8, run: () => vsmUnclog() });
  reg({ id: 'vsm_algedonic', circle: 'risk', canTrigger: () => algedonic().escalate, urgency: () => 1, run: () => algedonic() });
  reg({ id: 'adaptive_morph_cage', circle: 'risk', canTrigger: () => { const m = morphNow(); return Boolean(m?.ok) && m.primaryMode !== FLOW_MODE; }, urgency: () => (morphNow()?.escalate ? 1 : 0.55), run: () => { const m = morphNow(); return { activeModes: m.activeModes, blocked: m.blockedCapabilities }; } });
  // 逻辑再描述：真实工具成败事件够 4 条且出现过失败才举手，把事件链归纳成规则（缺出处的事件核自己会拒收）
  reg({ id: 'logic_redescription', circle: 'self', canTrigger: (b) => b.cognition.risk.failed === true && events.length >= 4, urgency: () => 0.5, run: () => {
    const r = redescribeChainsToLogic(events.map((e, i) => ({ id: `ev${i}`, verbatimRef: `event#${i}`, action: String(e.source || 'gate'), pre: [], post: e.ok === false ? [] : ['ok'], failed: e.ok === false })), { minSupport: 2 });
    return { rules: r.rules.length, pending: r.pendingObservation.length };
  } });
  // 创造桥：停滞已连续 2 步没缩小 = 固着僵局，举手做 C-K 破固着（路径越界/物理禁止是硬红线，绝不松弛）
  reg({ id: 'creative_bridge', circle: 'risk', canTrigger: () => st().stallStreak >= 2, urgency: () => 0.6, run: () => {
    const err = lastErr(); const r = breakFixationCK({ assumptions: [err] }, { goal: String(task).slice(0, 60), blockedBy: [err] }, { hardRedlines: ['路径越界', '物理禁止'] });
    const prompts = (r.conceptPrompts ?? []).slice(0, 2);
    const ptxt = prompts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).filter(Boolean).join('；');
    emit('creative_bridge', ptxt ? [{ kind: 'INJECT_STEP', section: 'creative_bridge', priority: 60, text: `[创造桥·破固着建议] 已连续停滞，换个角度（硬红线不松弛）：${ptxt}` }] : []); // 本步末尾真注入 messages
    return { relaxed: r.relaxed ?? [], locked: r.locked ?? [], prompts };
  } });
  // 慢转快 Chunking + 统御官上行防漏核销 + 反事实信用：仅在 post 收尾阶段举手，绝不平时瞎跑
  reg({ id: 'three_flows_chunk', circle: 'learning', canTrigger: (b) => b.phase === 'post' && st().greenAfterEdit && trace.length >= 3, urgency: () => 0.5, run: () => {
    const steps = trace.flatMap((t) => list(t.toolCalls).map((tool) => ({ action: tool, ok: true })));
    return chunkSlowTraceToFast({ id: `tr:${Date.now()}`, steps, passed: true, verbatimRef: `trace#steps:${trace.length}` });
  } });
  reg({ id: 'closure_ledger', circle: 'metacog', canTrigger: () => closureNow()?.canSwitchTopic === false, urgency: () => 0.9, run: () => {
    const g = closureNow(); // 盘上有 MUST_CLOSE 未闭环项：举手预警（只读，不写盘）
    return { canSwitchTopic: g.canSwitchTopic, tension: g.tension, blocking: g.blockingLoops.map((l) => l.id) };
  } });
  reg({ id: 'epistemic_entrenchment', circle: 'metacog', canTrigger: () => (entrenchNow()?.highWeightCount ?? 0) > 0, urgency: () => 0.6, run: () => {
    const e = entrenchNow(); // 盘上有高权重信念：举手提醒被骂/施压时先剥离情绪、只认带出处的反证（只读，不写盘）
    return { entrenchment: { highWeightCount: e.highWeightCount, byTier: e.byTier, top: e.highWeight.slice(0, 3).map((b) => ({ id: b.id, weight: b.weight, tier: b.tier })) } };
  } });
  // 流动传感：监控员判 REGRESSING / STALL_LOW_PROGRESS / OSCILLATION_CYCLE，或仍有空腔且未收敛时举手；一行 4D 仪表盘（D/v/accel/τ/空腔/锁链波及）真注入本步 messages
  const flowBad = new Set(['REGRESSING', 'STALL_LOW_PROGRESS', 'OSCILLATION_CYCLE']);
  reg({ id: 'blueprint_flow_sensor', circle: 'env', canTrigger: () => { const b = bpNow?.(); return Boolean(b?.sup) && Boolean(b.rec) && b.sup.status !== 'CONVERGED' && (flowBad.has(b.sup.status) || b.rec.nextWorkSlot != null); }, urgency: () => (flowBad.has(bpNow?.()?.sup?.status) ? 0.85 : 0.5), run: () => {
    const b = bpNow?.(); if (!b?.sup || !b.rec) return null; const slot = b.rec.nextWorkSlot; const ripple = slot && b.desired ? propagateLockRipple(b.desired, [slot.id]) : null;
    const phys = observeBlueprintPhysics(b); // 白模距离 D 作为物理膜观测喂进观测器：透出结合能质量 M 与跨膜联动预测
    const tri = stepOakTriad(b, task); // 同频跑 1 步三元凯莱 + 接势顺流 + 主体自生子任务
    const hot = hotLoop(b, ripple); // 配额/跃迁 + OaK F+S+O + Lean β1/尖刺 + 写共享世界
    emit('blueprint_flow_sensor', [{ kind: 'INJECT_STEP', section: 'blueprint_flow_sensor', priority: 65, text: `${formatFlowDashboard(b.rec, b.sup, ripple)} 物理膜M=${phys.mass.toFixed(3)} 联动=${Object.entries(phys.linked).map(([k, x]) => `${k}:${x}`).join(',')} OaK三元E=${tri.energy.toFixed(3)} 接势a=${tri.a.toFixed(2)}|u|=${tri.uNorm.toFixed(2)} 自生子任务=${tri.subtasks} ${hot.text}` }]);
    const Dn = Math.min(1, Math.max(0, Number(b.rec.D) || 0)); const Sn = Dn + (b.rec.counts?.missing ?? 0); const Kn = 0.75 * (Sn / (1 + Sn)); // 同一 K 公式（w_p=0.5），供微内核自检
    const governorViewSource = sourceFromViewSense({ K: 0, alerts: [], blueprint: { D: Dn } }, { K: Kn, allClosed: Dn === 0 && (b.rec.counts?.missing ?? 0) === 0, shouldSwitch: b.sup.escalateScale === true, bottlenecks: [] });
    return { governorViewSource, status: b.sup.status, D: b.rec.D, v: b.sup.v, accel: b.sup.accel, tau: b.sup.tau, impactedIds: ripple?.impactedIds ?? [], physics: { mass: phys.mass, linked: phys.linked, seedVersion: phys.seed.version, entityCount: phys.seed.entityCount }, oakTriad: { energy: tri.energy, mode: tri.mode, rideA: tri.a, rideU: tri.uNorm, subtasks: tri.subtasks, spawned: tri.spawned }, quota: hot.quota, advisedQuota: hot.advisedQuota, escalateScale: hot.escalateScale, oakLoop: hot.oakLoop, lean: hot.lean, sharedWorld: hot.world };
  } });
  // 好视图边界 + 周期震荡算子真喂热路径：流动传感检出停滞/震荡，或白模 D 历史攒够 6 帧时举手；actionSignal.injectPrompt 经 INJECT_STEP 真注入本步 messages
  const bpBoundary = defineViewBoundary({ id: 'blueprint_D', validRanges: { D: [0, 1] }, onExit: { OUT_OF_DOMAIN: { whatToDo: '白模距离 D 越出 [0,1]，数据不可信，先重新对账白模', whichTool: 'read_file', expectedBehavior: '重读期望文件清单与磁盘实况后再判断进度' } } });
  reg({ id: 'goodview_boundary_ops', circle: 'env', canTrigger: () => { const b = bpNow?.(); if (!b?.sup || !b.rec) return false; return b.sup.status === 'STALL_LOW_PROGRESS' || b.sup.status === 'OSCILLATION_CYCLE' || asArr(b.history).length >= 6; }, urgency: () => 0.62, run: () => {
    const b = bpNow(); const series = asArr(b.history).map((h) => Number(h?.D)).filter(Number.isFinite);
    const cyc = series.length >= 6 ? spectralCycleDetect(series.slice(-12)) : null; // 周期检测至少 6 帧
    const loc = locateInBoundary(bpBoundary, { D: b.rec.D }, {});
    const primary = cyc?.oscillating ? cyc.actionSignal : loc.zone !== 'CORE_INSIDE' ? loc.actionSignal : (cyc?.actionSignal ?? loc.actionSignal);
    emit('goodview_boundary_ops', [{ kind: 'INJECT_STEP', section: 'goodview_boundary_ops', priority: cyc?.oscillating ? 75 : 55, text: primary.injectPrompt }]);
    return { zone: loc.zone, marginToEdge: loc.marginToEdge, oscillating: cyc?.oscillating ?? null, dominantPeriod: cyc?.dominantPeriod ?? null, frames: series.length, whatToDo: primary.whatToDo };
  } });
  // 只读机会主义知识源：只在真实报错 / 白模高失配时举手；一律在 JSON 深拷贝的沙盘上预演，绝不改 live 信念库/场景世界、不写盘；产出经 reg 统一登记 TELEMETRY
  const cloneOf = (v) => { try { return JSON.parse(JSON.stringify(v)); } catch { return null; } };
  const liveOf = (fn) => { try { return typeof fn === 'function' ? fn() : null; } catch { return null; } };
  reg({ id: 'belief_retract_dryrun', circle: 'metacog', canTrigger: (b) => b.cognition.risk.failed === true && Boolean(liveOf(deps.beliefNow)?.beliefs), urgency: () => 0.5, run: () => {
    const sandbox = cloneOf(liveOf(deps.beliefNow)); const err = String(lastErr() ?? '');
    const hit = sandbox ? Object.values(sandbox.beliefs ?? {}).find((x) => x.validTo === null && err && (err.includes(x.id) || String(x.claim ?? '').includes(err.slice(0, 40)))) : null;
    if (!hit) return { dryRun: true, premiseId: null, retractedIds: [], preservedIds: [] };
    const r = retractPremise(sandbox, hit.id, Date.now()); // 仅作用于沙盘拷贝：预估“撤销该前提会连带失效哪些结论”
    return { dryRun: true, premiseId: hit.id, ok: r.ok, retractedIds: r.retractedIds, preservedIds: r.preservedIds };
  } });
  reg({ id: 'scene_overlay_dryrun', circle: 'env', canTrigger: (b) => { const w = liveOf(deps.sceneNow); const bp = liveOf(bpNow); return b.cognition.risk.failed === true || Number(bp?.rec?.D) >= 0.6 ? Boolean(w?.nodes) : false; }, urgency: () => 0.4, run: () => {
    const sandbox = cloneOf(liveOf(deps.sceneNow)); const ids = Object.keys(sandbox?.nodes ?? {}).slice(0, 1);
    if (!sandbox || !ids.length) return { dryRun: true, ok: false, error: 'NO_SCENE' };
    const r = applyOverlayLayer(sandbox, 'dryrun:overlay', { [ids[0]]: { summary: `失配预演:${String(task ?? '').slice(0, 40)}` } }); // 仅作用于沙盘拷贝
    return { dryRun: true, ok: r.ok, error: r.error ?? null, nodes: r.nodes ?? [] };
  } });
  // 认知外骨骼：4 槽反向翻译镜 + 自由肢体完整度（只提示缺口，绝不删工具）注入热路径；注册表运行时可扩展
  const exoReg = createExoskeletonRegistry();
  reg({ id: 'exoskeleton_mirror', circle: 'self', canTrigger: (b) => b.phase === 'pre' || b.cognition.risk.failed === true, urgency: () => 0.5, run: () => {
    const limbs = typeof deps.limbs === 'function' ? deps.limbs() : []; const ran = trace.length ? [`trace:${trace.length}`] : [];
    const c = translateUtteranceToContract({ utterance: String(task ?? ''), availableLimbs: limbs, registry: exoReg });
    const m = translateSelfState({ proposal: String(task ?? ''), ranCommands: ran, readFiles: [], unreadFiles: [], impactFiles: [] });
    const a = c.actionSpace; const line = `[外骨骼镜] 置信度 ${m.calibratedConfidence}(${m.epistemicVerdict}) 盲区:${m.blindSpots.slice(0, 3).join('；') || '无'} | 肢体 ${a.totalLimbs} 个全开 缺口:${a.missingCapabilities.join(',') || '无'} 红线:${c.mustPreserve.length}`;
    emit('exoskeleton_mirror', [{ kind: 'INJECT_STEP', section: 'exoskeleton_mirror', priority: 55, text: line }]);
    return { allLimbsOpen: a.allLimbsOpen, totalLimbs: a.totalLimbs, missing: a.missingCapabilities, verdict: m.epistemicVerdict, mirror: m.mirrorMarkdown.slice(0, 200) };
  } });
  reg({ id: 'governor_post_audit', circle: 'metacog', canTrigger: (b) => b.phase === 'post', urgency: () => 0.45, run: () => {
    const { greenAfterEdit, sawFail } = st();
    const credit = assignCounterfactualCredit({ withExpSuccess: greenAfterEdit, withoutExpSuccess: !sawFail });
    const rep = synthesizeUpstreamReport([{ subId: 'caged_coder', status: greenAfterEdit ? 'ok' : 'failed', summary: `steps=${trace.length}`, verbatimRef: `trace#steps:${trace.length}` }], { level: 'L1' });
    return { credit: credit.verdict, reportOk: rep.ok };
  } });
}
