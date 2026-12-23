// runtime/workspace_action_bridge.mjs - Global Workspace Broadcast -> Grounded Action Topology.
// Elevates NewType v3 institutional mechanisms (gates, drafts, baseline drift, contradictions,
// feedback sparsity, high-fanOut hubs) into a dependency-ordered, executable action topology.
// Anti-Ada guard: rejects isolated "single-benchmark done" claims unless integration invariants hold.
// Zero external dependencies; strict <= 190L, <= 140 cols, no raw newline split, no empty catch.

import { probeLiveGates } from './live_gate_probe.mjs';
import { createScopedLearningStore } from './scoped_learning_loop.mjs';
import { createRuminationStore } from './rumination_and_grounding.mjs';
import { createEngineerBrainStore } from './engineer_brain.mjs';
import { reframeContradictionSet } from './contradiction_reframer.mjs';
import { scanRepoTopologySpread } from './ego_bubble_and_generalize.mjs';

const PRIORITY_RANK = Object.freeze({ P0: 0, P1: 1, P2: 2, P3: 3 });

// Build dependency-ordered conscious broadcast nodes grounded in real operational actions.
export function buildWorkspaceActionTopology({
  dataDir,
  repoRoot,
  pid = 'demo',
  openDebts = [],
  contradictions = [],
  baselineDrift = null,
  liveGatesOverride = null,
  observationCountOverride = null,
  recallCountOverride = null,
} = {}) {
  const liveGates = liveGatesOverride || (
    repoRoot
      ? probeLiveGates(repoRoot)
      : { ok: false, violationCount: 1, fileCount: 0, violations: ['NO_REPO_ROOT'] }
  );
  const learning = createScopedLearningStore(dataDir).getState();
  const rum = createRuminationStore(dataDir).getState();
  const brain = createEngineerBrainStore(dataDir).getState();

  const activeRuleCount = (learning.rules || []).length;
  const recallCount = recallCountOverride ?? (learning.recallCount || 0);
  const blockedCount = learning.blockedCrossContextCount || 0;
  const observationCount = observationCountOverride ?? (brain.observations || []).length;
  const pendingCards = rum.pendingCards || [];
  const drifted = Boolean(baselineDrift?.drifted);
  const missingDeliverables = baselineDrift?.missingDeliverables || [];
  const missingTaboos = baselineDrift?.missingTaboos || [];
  const hotspots = repoRoot ? (scanRepoTopologySpread(repoRoot).bottlenecks || []).slice(0, 3) : [];
  const reframed = reframeContradictionSet(contradictions);

  const nodes = [];

  if (!liveGates.ok) {
    nodes.push({
      id: 'gate_integrity',
      priority: 'P0',
      category: '制度红线·门禁',
      title: `静态门禁红灯（${liveGates.violationCount} 处违规）`,
      state: 'BLOCKED',
      blockedBy: [],
      unlocks: ['pending_drafts', 'baseline_drift', 'world_feedback'],
      actionType: 'local_fix',
      endpoint: 'GET /api/ego/engineer-brief?target=runtime',
      verifyCheck: '运行 inventory_gate + arch_fitness + institution_gate，且 liveGates.ok === true',
      evidenceNeeded: '修复违规模块并附门禁退出码 0 输出',
    });
  }

  if (drifted || missingTaboos.length > 0 || missingDeliverables.length > 0) {
    const missText = [
      ...missingTaboos.map((t) => `禁忌:${t}`),
      ...missingDeliverables.map((d) => `必交:${d}`),
    ].slice(0, 4).join('、') || `漂移分 ${baselineDrift?.driftScore ?? 0}`;
    nodes.push({
      id: 'baseline_drift',
      priority: missingTaboos.length > 0 ? 'P0' : 'P1',
      category: '制度锚点·基线',
      title: `基线漂移未归零（${missText}）`,
      state: missingTaboos.length > 0 ? 'BLOCKED' : 'OPEN',
      blockedBy: !liveGates.ok ? ['gate_integrity'] : [],
      unlocks: ['anti_ada_ready'],
      actionType: 'verify_or_resolve',
      endpoint: `GET /api/attention/stack?projectId=${encodeURIComponent(pid)}`,
      verifyCheck: '补齐缺失项或诚实标 BLOCKED_ON_EXTERNAL，禁止改名抹平假绿',
      evidenceNeeded: '对应交付物实测退出码/截图或外部依赖唤醒条件',
    });
  }

  if (contradictions.length > 0) {
    const topMove = reframed.items?.[0]?.concreteMove || '按时间/空间/条件/升维四分离拆解';
    nodes.push({
      id: 'open_contradictions',
      priority: 'P1',
      category: '意识张力·矛盾破局',
      title: `悬置矛盾 ${contradictions.length} 条（需跳出旧框）`,
      state: 'OPEN_SUPERPOSITION',
      blockedBy: !liveGates.ok ? ['gate_integrity'] : [],
      unlocks: ['pending_drafts'],
      actionType: 'reframe_and_execute',
      endpoint: `GET /api/ego/reframe?projectId=${encodeURIComponent(pid)}`,
      verifyCheck: `落地首个分离动作：${topMove.slice(0, 72)}`,
      evidenceNeeded: '新视角改动后的对应测试 PASS',
    });
  }

  if (pendingCards.length > 0) {
    const topCard = pendingCards[0];
    nodes.push({
      id: 'pending_drafts',
      priority: 'P1',
      category: '人机决断·反刍队列',
      title: `待拍板经验草稿 ${pendingCards.length} 张（首张：${topCard.ruleId || topCard.id || 'draft'}）`,
      state: 'AWAITING_HUMAN',
      blockedBy: !liveGates.ok ? ['gate_integrity'] : [],
      unlocks: ['world_feedback'],
      actionType: 'human_decision',
      endpoint: 'POST /api/ego/draft/decide',
      verifyCheck: '人工采纳(approve)经 Schema 校验转正，或跳过(dismiss)留痕',
      evidenceNeeded: 'decision=approve|dismiss + cardId',
    });
  }

  if (observationCount === 0 || (activeRuleCount > 0 && recallCount === 0 && blockedCount === 0)) {
    nodes.push({
      id: 'world_feedback',
      priority: 'P2',
      category: '现实接地·反馈闭环',
      title: observationCount === 0
        ? '运行时阻力观察为 0（缺真实世界碰撞）'
        : `经验库 ${activeRuleCount} 条但召回/拦截均为 0`,
      state: 'SPARSE_EVIDENCE',
      blockedBy: !liveGates.ok ? ['gate_integrity'] : [],
      unlocks: ['anti_ada_ready'],
      actionType: 'observe_runtime',
      endpoint: 'POST /api/ego/brain/observe',
      verifyCheck: '提交 1 条带 evidenceRef 的真实故障/纠偏观察，或触发 x-nt-ego:1 召回',
      evidenceNeeded: 'verified=true + 真实日志/命令 evidenceRef',
    });
  }

  if (hotspots.length > 0) {
    const topHot = hotspots[0];
    nodes.push({
      id: 'hub_guard',
      priority: 'P2',
      category: '工程拓扑·防炸护栏',
      title: `高扇出热点 ${topHot.rel} (fanOut=${topHot.fanOut})`,
      state: 'WATCH',
      blockedBy: [],
      unlocks: [],
      actionType: 'impact_first',
      endpoint: `GET /api/ego/impact?target=${encodeURIComponent(topHot.rel)}`,
      verifyCheck: '改动任何高扇出模块前先跑定点波及分析并确认上下游测试',
      evidenceNeeded: 'upstreamCallers + linkedTests 核验结果',
    });
  }

  nodes.sort((a, b) => (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9));
  const edges = [];
  for (const n of nodes) {
    for (const u of (n.unlocks || [])) {
      edges.push({ from: n.id, to: u, kind: 'unlocks' });
    }
  }

  const antiAdaChecks = [
    {
      id: 'reachable_from_entry',
      ok: Boolean(liveGates.ok),
      label: '全模块可达且静态门禁通过',
      detail: liveGates.ok ? `${liveGates.fileCount} 模块 / 0 违规` : `${liveGates.violationCount} 处违规`,
    },
    {
      id: 'dual_loop_active',
      ok: activeRuleCount > 0 && (recallCount > 0 || blockedCount > 0),
      label: '经验/教训双通道已在真实路径生效',
      detail: `规则 ${activeRuleCount} / 召回 ${recallCount} / 拦截 ${blockedCount}`,
    },
    {
      id: 'world_evidence_present',
      ok: observationCount > 0,
      label: '存在真实世界阻力观察回流',
      detail: `观察 ${observationCount} 条`,
    },
    {
      id: 'actionable_queue_bounded',
      ok: nodes.length > 0 && nodes.every((n) => Boolean(n.endpoint && n.verifyCheck)),
      label: '每条浮现意识都直连可执行动作与验证命令',
      detail: `${nodes.length} 个动作节点`,
    },
  ];
  const antiAdaPassed = antiAdaChecks.every((c) => c.ok);
  const topActions = nodes.filter((n) => n.blockedBy.length === 0).slice(0, 3);

  return {
    ok: true,
    schema: 'newtype.workspace_action_topology.v1',
    projectId: pid,
    principle: '意识浮现 ≠ 停在抽象推理；每条制度信号必须连到「前置依赖 → 现实动作接口 → 验证证据」。',
    nodeCount: nodes.length,
    nodes,
    edges,
    topActions,
    antiAda: {
      passed: antiAdaPassed,
      passedCount: antiAdaChecks.filter((c) => c.ok).length,
      totalCount: antiAdaChecks.length,
      verdict: antiAdaPassed ? 'INTEGRATED_READY' : 'PARTIAL_NOT_ADA_FAKE_DONE',
      checks: antiAdaChecks,
    },
    summaryZh: `意识→操作拓扑：${nodes.length} 个可执行节点 / 立即能做 ${topActions.length} 项`
      + ` ｜ 反Ada自检 ${antiAdaChecks.filter((c) => c.ok).length}/${antiAdaChecks.length}`
      + `（${antiAdaPassed ? '闭环就绪' : '诚实未满，禁止报假完工'}）。`,
  };
}
