// tools/coder_microkernel_sources.mjs —— caged_coder 的微内核知识源注册表（从主循环抽离）。零 npm 依赖、不写盘。
// 铁律：每个源 run 的产出都经 emitEffects(bus, sourceId, …) 登记 TELEMETRY（需要注入的另外登记 INJECT_STEP），不再“算完没人接”。
import { diagnoseThorns } from '../core/vigil_self_heal.mjs';
import { evaluateAlgedonic } from '../core/vsm_channels.mjs';
import { FLOW_MODE } from '../core/adaptive_morph_cage.mjs';
import { redescribeChainsToLogic } from '../core/logic_redescription.mjs';
import { breakFixationCK } from '../core/creative_bridge.mjs';
import { chunkSlowTraceToFast } from '../core/three_flows.mjs';
import { assignCounterfactualCredit } from '../core/niche_restructurer.mjs';
import { synthesizeUpstreamReport } from '../core/mediator_governor.mjs';
import { propagateLockRipple, formatFlowDashboard } from '../core/blueprint_reconciler.mjs';
import { createPhysicsWorld, upsertWorldEntity, observeMembranePut, compressWorldSeed } from '../core/unified_physics_world.mjs';
import { computeMomentumRide, spawnRewardRespectingSubtasks, stepTriadCayley, createOakSubject } from '../core/oak_triad_subject.mjs';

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
  const physWorld = createPhysicsWorld({ id: 'microkernel', selfLocation: 'caged_coder', capabilities: ['edit'] });
  upsertWorldEntity(physWorld, { id: 'blueprint', kind: 'blueprint', affordances: ['edit'], reqRef: 'blueprint_flow_sensor' });
  const observeBlueprintPhysics = (b) => {
    const o = observeMembranePut(physWorld, { entityId: 'blueprint', membrane: 'spatial', observed: b.rec.D, indepEvidenceCount: b.rec.counts?.converged ?? 0, verifiedLockCount: b.desired?.locks?.length ?? 0 });
    const { spatial, mass, lod } = o.linkedPredictions;
    return { mass: o.mass, linked: { spatial, mass, lod }, seed: compressWorldSeed(physWorld, { focusEntityId: 'blueprint' }) };
  };
  // OaK 元主体 × 三元凯莱嵌合：状态 z=[主体A=已收敛占比, 世界W=白模距离D, 工具L=缺口占比] 跨步保留；纯内存
  const oak = createOakSubject({ id: 'microkernel_oak' }); let triadZ = [0, 0, 0];
  const stepOakTriad = (b, task0) => {
    const N = Math.max(1, Number(b.rec.N) || 1); const c = b.rec.counts ?? {};
    const tri = stepTriadCayley({ z: triadZ, jAW: 0.6, jLA: 0.3, jWL: 0.5, rA: 0.1, rW: 0.1, rL: 0.1, r: 0.05, b: [(c.converged ?? 0) / N, Number(b.rec.D) || 0, (c.missing ?? 0) / N], h: 0.2 });
    triadZ = tri.zNext;
    const ride = computeMomentumRide({ envSlope: [-(Number(b.sup.v) || 0), Number(b.sup.accel) || 0], targetDir: [1, 0], uMax: 1 }); // 目标=收敛方向；v<0（D 在降）即顺势
    const sp = spawnRewardRespectingSubtasks(oak, { blindHoles: (b.rec.missingIds ?? []).map((id) => ({ id, kind: 'sorry' })), highResidualEntities: (b.rec.driftIds ?? []).map((id) => ({ id, residual: 0.6 })), humanGoal: String(task0 ?? '').slice(0, 80) });
    return { energy: tri.energyAfter, mode: tri.mode, a: ride.a, uNorm: ride.uNorm, subtasks: oak.subtasks.length, spawned: sp.spawned };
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
  reg({ id: 'blueprint_flow_sensor', circle: 'env', canTrigger: () => { const b = bpNow?.(); return Boolean(b) && b.sup.status !== 'CONVERGED' && (flowBad.has(b.sup.status) || b.rec.nextWorkSlot != null); }, urgency: () => (flowBad.has(bpNow().sup.status) ? 0.85 : 0.5), run: () => {
    const b = bpNow(); const slot = b.rec.nextWorkSlot; const ripple = slot && b.desired ? propagateLockRipple(b.desired, [slot.id]) : null;
    const phys = observeBlueprintPhysics(b); // 白模距离 D 作为物理膜观测喂进观测器：透出结合能质量 M 与跨膜联动预测
    const tri = stepOakTriad(b, task); // 同频跑 1 步三元凯莱 + 接势顺流 + 主体自生子任务
    emit('blueprint_flow_sensor', [{ kind: 'INJECT_STEP', section: 'blueprint_flow_sensor', priority: 65, text: `${formatFlowDashboard(b.rec, b.sup, ripple)} 物理膜M=${phys.mass.toFixed(3)} 联动=${Object.entries(phys.linked).map(([k, x]) => `${k}:${x}`).join(',')} OaK三元E=${tri.energy.toFixed(3)} 接势a=${tri.a.toFixed(2)}|u|=${tri.uNorm.toFixed(2)} 自生子任务=${tri.subtasks}` }]);
    return { status: b.sup.status, D: b.rec.D, v: b.sup.v, accel: b.sup.accel, tau: b.sup.tau, impactedIds: ripple?.impactedIds ?? [], physics: { mass: phys.mass, linked: phys.linked, seedVersion: phys.seed.version, entityCount: phys.seed.entityCount }, oakTriad: { energy: tri.energy, mode: tri.mode, rideA: tri.a, rideU: tri.uNorm, subtasks: tri.subtasks, spawned: tri.spawned } };
  } });
  reg({ id: 'governor_post_audit', circle: 'metacog', canTrigger: (b) => b.phase === 'post', urgency: () => 0.45, run: () => {
    const { greenAfterEdit, sawFail } = st();
    const credit = assignCounterfactualCredit({ withExpSuccess: greenAfterEdit, withoutExpSuccess: !sawFail });
    const rep = synthesizeUpstreamReport([{ subId: 'caged_coder', status: greenAfterEdit ? 'ok' : 'failed', summary: `steps=${trace.length}`, verbatimRef: `trace#steps:${trace.length}` }], { level: 'L1' });
    return { credit: credit.verdict, reportOk: rep.ok };
  } });
}
