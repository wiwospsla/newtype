// runtime/representation_bridge.mjs - Representation-Consciousness Bridge (Ch.0-15 of the Master Theory).
// Turns the core thesis of NewType_世界层_表征_潜意识_主体缺失总论.txt into live executable substrate checks:
//   1. Lens = (Purpose, Viewpoint, Attention) projects full state `s` into visible horizon `h`
//      AND explicitly preserves residual `r = s \ h` (subconscious tension, NEVER silently dropped!).
//   2. Three Representation Collapse checks (Rank / Variance / Semantic Z0: I(Z; Y | A, T) == 0).
//   3. Six-step Will Continuum (起念 -> 持存 -> 辨识 -> 决断 -> 行持 -> 回返) mapped to live runtime counters.
// Zero external dependencies; strict <= 180L, <= 140 cols, no raw newline split, no empty catch.

import { probeLiveGates } from './live_gate_probe.mjs';
import { createScopedLearningStore } from './scoped_learning_loop.mjs';
import { createRuminationStore } from './rumination_and_grounding.mjs';
import { createEngineerBrainStore } from './engineer_brain.mjs';

const LENSES = Object.freeze({
  human: {
    id: 'human', label: '人类直观透镜', purpose: '一眼看清红黄绿、待拍板卡、能做的事',
    focusKeys: ['attentionLevel', 'cards', 'pendingDrafts', 'ladder'],
  },
  ai: {
    id: 'ai', label: 'AI 执行透镜', purpose: '单次拿齐边界、禁忌、作用域经验、避雷热点',
    focusKeys: ['rootGoal', 'commonsense', 'applicableLessons', 'contradictions', 'repoHotspots', 'liveGates'],
  },
  audit: {
    id: 'audit', label: '二阶审视透镜', purpose: '检查表征是否坍缩、残差 r 是否被吞掉、门禁是否真绿',
    focusKeys: ['residualKeys', 'collapseAlerts', 'liveGates', 'willLoop', 'overlaps'],
  },
});

// Project full state `s` through a Lens -> { horizon (h), residual (r = s \ h), neverDropped: true }.
export function projectWithResidual({ lens = 'human', stateMap = {} } = {}) {
  const activeLens = LENSES[lens] || LENSES.human;
  const allKeys = Object.keys(stateMap);
  const focusSet = new Set(activeLens.focusKeys);
  const horizon = {};
  const residual = {};
  for (const k of allKeys) {
    if (focusSet.has(k)) horizon[k] = stateMap[k];
    else residual[k] = stateMap[k];
  }
  return {
    lens: activeLens,
    horizonKeys: Object.keys(horizon),
    horizon,
    residualKeys: Object.keys(residual),
    residualSummary: Object.keys(residual).length
      ? `本次「${activeLens.label}」未照到的潜意识剩余 r（已显式保留，严禁静音丢弃）：${Object.keys(residual).join('、')}`
      : '无未照到剩余键。',
    dataProcessingNote: '表征 ≠ 世界本身；换透镜不产生外部新信息，真实增量必须来自外部观测/门禁/用户拍板。',
  };
}

// Detect representation collapse (Semantic Z0, Unclosed Residual, False-Green Proxy).
export function detectRepresentationCollapse({
  liveGates = null,
  activeRuleCount = 0,
  recallCount = 0,
  blockedCount = 0,
  observationCount = 0,
  contradictions = [],
  openDebts = [],
  baselineDrift = null,
  pendingDraftCount = 0,
} = {}) {
  const alerts = [];
  if (liveGates && liveGates.ok === false) {
    alerts.push({
      code: 'GATE_PROXY_COLLAPSE',
      severity: 'RED',
      msg: `底层静态门禁存在 ${liveGates.violationCount} 项违规，严禁在上层继续渲染“一切正常”。`,
    });
  }
  if (activeRuleCount > 0 && recallCount === 0 && blockedCount === 0) {
    alerts.push({
      code: 'SEMANTIC_Z0_DORMANT_RULES',
      severity: 'YELLOW',
      msg: `库里有 ${activeRuleCount} 条规则但召回/拦截均为 0——规则尚未对外部动作产生辨识增量。`,
    });
  }
  if ((contradictions.length > 0 || openDebts.length > 0) && baselineDrift?.drifted === false) {
    alerts.push({
      code: 'RESIDUAL_SILENCE_RISK',
      severity: 'YELLOW',
      msg: `存在 ${contradictions.length} 条矛盾与 ${openDebts.length} 项欠账，但基线漂移未报警，需核查是否被视界掩盖。`,
    });
  }
  if (observationCount === 0 && pendingDraftCount > 0) {
    alerts.push({
      code: 'WORLD_FEEDBACK_SPARSE',
      severity: 'INFO',
      msg: '有待审草稿卡但运行时观察记录为 0：当前知识主要来自静态黑板历史，缺乏实时阻力碰撞反馈。',
    });
  }
  return {
    ok: !alerts.some((a) => a.severity === 'RED'),
    collapseRisk: alerts.some((a) => a.severity === 'RED') ? 'HIGH' : (alerts.length > 0 ? 'GUARDED' : 'LOW'),
    alerts,
  };
}

// Compute the live 6-step Will Continuum (起念 -> 持存 -> 辨识 -> 决断 -> 行持 -> 回返) from real runtime state.
export function inspectRepresentationConsciousness({
  dataDir,
  repoRoot,
  pid = 'demo',
  openDebts = [],
  contradictions = [],
  baselineDrift = null,
  rootGoal = '',
  attentionLevel = 'UNKNOWN',
  cardCount = 0,
  repoHotspots = [],
} = {}) {
  const liveGates = repoRoot ? probeLiveGates(repoRoot) : { ok: false, violationCount: 1, violations: ['NO_REPO_ROOT'] };
  const learning = createScopedLearningStore(dataDir).getState();
  const rum = createRuminationStore(dataDir).getState();
  const brain = createEngineerBrainStore(dataDir).getState();
  const activeRuleCount = (learning.rules || []).length;
  const recallCount = learning.recallCount || 0;
  const blockedCount = learning.blockedCrossContextCount || 0;
  const observationCount = (brain.observations || []).length;
  const pendingDraftCount = (rum.pendingCards || []).length;
  const overlaps = (rum.hygiene?.crossBoundaryTriggerOverlaps || []).length;

  const collapse = detectRepresentationCollapse({
    liveGates, activeRuleCount, recallCount, blockedCount, observationCount,
    contradictions, openDebts, baselineDrift, pendingDraftCount,
  });

  const willLoop = [
    { step: 1, name: '起念（潜意识种子/残差）', active: pendingDraftCount > 0 || contradictions.length > 0,
      detail: `待审草稿 ${pendingDraftCount} 张 / 悬置矛盾 ${contradictions.length} 条` },
    { step: 2, name: '持存（t0 基线与禁忌锚）', active: Boolean(rootGoal) || activeRuleCount > 0,
      detail: `规则 ${activeRuleCount} 条 / 漂移 ${baselineDrift?.drifted ? baselineDrift.driftScore : 0}` },
    { step: 3, name: '辨识（域边界/防越域）', active: overlaps === 0,
      detail: `跨域触发重叠 ${overlaps} 处 / 已拦截跨域 ${blockedCount} 次` },
    { step: 4, name: '决断（Mixed-Initiative 拍板）', active: (rum.approvedCount || 0) + (rum.dismissedCount || 0) > 0,
      detail: `已采纳 ${rum.approvedCount || 0} / 已跳过 ${rum.dismissedCount || 0}（待人拍板 ${pendingDraftCount} 张）` },
    { step: 5, name: '行持（/v1 代理与门禁执行）', active: liveGates.ok && recallCount > 0,
      detail: `实时门禁 ${liveGates.ok ? 'PASS' : 'FAIL'} / 召回 ${recallCount} 次` },
    { step: 6, name: '回返（阻力碰撞与熏习沉淀）', active: observationCount > 0 || (brain.heartbeatCount || 0) > 0,
      detail: `观察 ${observationCount} 条 / 心跳 ${brain.heartbeatCount || 0} 次` },
  ];

  const stateMap = {
    attentionLevel,
    cards: cardCount,
    pendingDrafts: pendingDraftCount,
    rootGoal: rootGoal || '未设定',
    contradictions,
    openDebts: openDebts.length,
    baselineDrift: baselineDrift?.drifted ? baselineDrift.driftScore : 0,
    activeRuleCount,
    recallCount,
    blockedCount,
    observationCount,
    overlaps,
    liveGates: liveGates.ok ? `PASS (${liveGates.fileCount} files)` : `FAIL (${liveGates.violationCount})`,
    repoHotspots: repoHotspots.slice(0, 3),
    collapseAlerts: collapse.alerts.length,
    willLoop: `${willLoop.filter((w) => w.active).length}/6`,
    residualKeys: null,
  };

  const humanView = projectWithResidual({ lens: 'human', stateMap });
  const aiView = projectWithResidual({ lens: 'ai', stateMap });
  const auditView = projectWithResidual({ lens: 'audit', stateMap });
  stateMap.residualKeys = humanView.residualKeys;

  return {
    ok: true,
    schema: 'newtype.representation_consciousness.v1',
    projectId: pid,
    liveGates,
    collapse,
    willLoop,
    willActiveCount: willLoop.filter((w) => w.active).length,
    views: {
      human: {
        label: humanView.lens.label, horizonKeys: humanView.horizonKeys,
        residualKeys: humanView.residualKeys, residualSummary: humanView.residualSummary,
      },
      ai: {
        label: aiView.lens.label, horizonKeys: aiView.horizonKeys,
        residualKeys: aiView.residualKeys, residualSummary: aiView.residualSummary,
      },
      audit: {
        label: auditView.lens.label, horizonKeys: auditView.horizonKeys,
        residualKeys: auditView.residualKeys, residualSummary: auditView.residualSummary,
      },
    },
    dataProcessingTheorem: humanView.dataProcessingNote,
  };
}
