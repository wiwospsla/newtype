// runtime/metabolic_intake.mjs - Unified Metabolic Friction Intake & Multi-Scale Mirror Projector.
// Turns raw heterogeneous friction (test failures, HTTP 4xx/5xx, gate violations, proxy errors,
// visual audit findings, user corrections) into canonical observations with boundary, polarity,
// role, and mandatory evidenceRef — feeding engineer_brain without letting vague venting pollute rules.
// Also provides a single-source micro/meso/macro Mirror projection (preserving residual r).
// Zero external dependencies; strict <= 190L, <= 140 cols, no raw newline split, no empty catch.

import { createEngineerBrainStore } from './engineer_brain.mjs';
import { createScopedLearningStore, inferDomainBoundary } from './scoped_learning_loop.mjs';
import { createRuminationStore } from './rumination_and_grounding.mjs';
import { probeLiveGates } from './live_gate_probe.mjs';
import { locateImpactAndRootCause } from './impact_locator.mjs';
import { inspectRepresentationConsciousness } from './representation_bridge.mjs';
import { reframeContradictionSet } from './contradiction_reframer.mjs';
import { buildWorkspaceActionTopology } from './workspace_action_bridge.mjs';

const VALID_SOURCES = new Set([
  'test_fail', 'http_error', 'gate_violation', 'proxy_error', 'visual_audit', 'user_correction', 'runtime_friction',
]);

function inferRoleFromBoundary(boundary) {
  if (['arch_gates', 'spatial_ego', 'persistence_db'].includes(boundary)) return 'human_engineer';
  if (['ui_layout', 'communication'].includes(boundary)) return 'operator';
  return 'agent';
}

function inferPolarity(source, text) {
  if (source === 'test_fail' || source === 'http_error' || source === 'gate_violation' || source === 'proxy_error') {
    return 'lesson';
  }
  if (/修复|打通|已验证|通过|复用|经验/.test(text) && !/失败|错误|违规|崩/.test(text)) {
    return 'experience';
  }
  return 'lesson';
}

// Compile & ingest heterogeneous friction events into engineer_brain (strictly requires evidenceRef).
export function ingestMetabolicEvents({ dataDir, events = [], repoRoot = null, triggerRuminate = false } = {}) {
  const list = Array.isArray(events) ? events : (events ? [events] : []);
  if (list.length === 0) return { ok: false, code: 'EMPTY_EVENTS' };

  const brain = createEngineerBrainStore(dataDir);
  const accepted = [];
  const rejected = [];

  for (const raw of list.slice(0, 20)) {
    const src = VALID_SOURCES.has(raw?.source) ? raw.source : 'runtime_friction';
    const symptom = String(raw?.symptom ?? raw?.message ?? raw?.error ?? '').trim().slice(0, 200);
    const evidenceRef = String(raw?.evidenceRef ?? raw?.ref ?? '').trim().slice(0, 80);
    if (!symptom) {
      rejected.push({ source: src, code: 'MISSING_SYMPTOM' });
      continue;
    }
    if (!evidenceRef) {
      rejected.push({ source: src, symptom: symptom.slice(0, 60), code: 'MISSING_EVIDENCE_REF' });
      continue;
    }
    const boundary = String(raw?.boundary || '').trim() || inferDomainBoundary(symptom, 'global');
    const role = inferRoleFromBoundary(boundary);
    const polarity = raw?.polarity === 'experience' || raw?.polarity === 'lesson'
      ? raw.polarity
      : inferPolarity(src, symptom);
    const fixRule = String(raw?.fixRule ?? '').trim().slice(0, 220);
    const verified = raw?.verified !== false;
    const out = brain.observe({
      kind: src,
      symptom: `[${polarity}/${role}] ${symptom}`,
      boundary,
      verified,
      fixRule,
      evidenceRef,
    });
    if (out.ok) {
      accepted.push({
        source: src, boundary, polarity, role, evidenceRef,
        distilled: Boolean(out.distilled?.ok),
        rejectedReason: out.rejectedReason || null,
      });
    } else {
      rejected.push({ source: src, code: out.code || 'OBSERVE_FAILED' });
    }
  }

  let rum = null;
  if (triggerRuminate && repoRoot && accepted.length > 0) {
    rum = createRuminationStore(dataDir).ruminate({ repoRoot, maxCards: 3 });
  }

  return {
    ok: true,
    schema: 'newtype.metabolic_intake.v1',
    acceptedCount: accepted.length,
    rejectedCount: rejected.length,
    accepted,
    rejected,
    totalObservations: brain.getState().observations.length,
    ruminated: Boolean(rum?.ok),
  };
}

// Multi-scale Mirror Projection: same underlying state projected at micro / meso / macro scales.
// Always names what this scale CANNOT see (explicit residual r) to avoid Mirror-style over-collapse.
export function projectMirrorScale({
  scale = 'meso',
  target = 'learning_spine.mjs',
  dataDir,
  repoRoot,
  pid = 'demo',
  openDebts = [],
  contradictions = [],
  baselineDrift = null,
  rootGoal = '',
  maturity = null,
} = {}) {
  const s = ['micro', 'meso', 'macro'].includes(scale) ? scale : 'meso';
  const liveGates = repoRoot
    ? probeLiveGates(repoRoot)
    : { ok: false, violationCount: 1, fileCount: 0, violations: ['NO_REPO_ROOT'] };
  const brain = createEngineerBrainStore(dataDir).getState();
  const learning = createScopedLearningStore(dataDir).getState();
  const rep = inspectRepresentationConsciousness({
    dataDir, repoRoot, pid, openDebts, contradictions, baselineDrift, rootGoal,
  });

  if (s === 'micro') {
    const impact = locateImpactAndRootCause(repoRoot, { target, maxHops: 1 });
    return {
      ok: true,
      schema: 'newtype.mirror_scale.v1',
      scale: 'micro',
      scaleLabel: '微观切片（局部代码 / 报错 / 残差 r）',
      target,
      liveGates,
      directMatches: (impact.directMatches || []).slice(0, 6),
      recentObservations: (brain.observations || []).slice(-5).reverse(),
      residualKeys: rep.views.ai.residualKeys,
      blindSpot: '微观切片看不到全局依赖波及与战略优先级，禁止只改局部不看上游。',
      summaryZh: `微观镜面「${target}」：命中 ${(impact.directMatches || []).length} 处 / `
        + `近 5 条阻力观察 ${Math.min(5, (brain.observations || []).length)} 条 / 未照到残差 ${rep.views.ai.residualKeys.length} 项。`,
    };
  }

  if (s === 'macro') {
    const topo = buildWorkspaceActionTopology({
      dataDir, repoRoot, pid, openDebts, contradictions, baselineDrift, liveGatesOverride: liveGates,
    });
    return {
      ok: true,
      schema: 'newtype.mirror_scale.v1',
      scale: 'macro',
      scaleLabel: '宏观切片（成熟度 / 基线 / 反Ada拓扑）',
      maturity: maturity ? { label: maturity.label, derivedLevel: maturity.derivedLevel, gaps: maturity.gaps } : null,
      baselineDrift: baselineDrift ? { drifted: Boolean(baselineDrift.drifted), score: baselineDrift.driftScore } : null,
      antiAda: topo.antiAda,
      topActions: topo.topActions,
      willActiveCount: rep.willActiveCount,
      blindSpot: '宏观切片看不到单文件行号与具体报错栈，禁止凭宏观指标直接宣称代码细节无误。',
      summaryZh: `宏观镜面：成熟度 ${maturity?.label || '?'} ｜ 反Ada ${topo.antiAda.passedCount}/${topo.antiAda.totalCount} ｜ `
        + `意志环 ${rep.willActiveCount}/6 ｜ 立即能做 ${topo.topActions.length} 项。`,
    };
  }

  const impact = locateImpactAndRootCause(repoRoot, { target, maxHops: 2 });
  const reframes = reframeContradictionSet(contradictions);
  return {
    ok: true,
    schema: 'newtype.mirror_scale.v1',
    scale: 'meso',
    scaleLabel: '中观切片（依赖网 / 双通道经验 / 矛盾重框）',
    target,
    riskLevel: impact.riskLevel,
    upstreamCallers: (impact.upstreamCallers || []).slice(0, 8),
    downstreamDeps: (impact.downstreamDeps || []).slice(0, 8),
    linkedTests: (impact.linkedTests || []).slice(0, 8),
    memoryCounts: {
      totalRules: (learning.rules || []).length,
      recallCount: learning.recallCount || 0,
      blockedCrossContextCount: learning.blockedCrossContextCount || 0,
    },
    reframes: (reframes.items || []).slice(0, 4),
    blindSpot: '中观切片折中了局部细节与全局航向；动手前仍需核对微观行号，收口需核对宏观门禁。',
    summaryZh: `中观镜面「${target}」：风险 ${impact.riskLevel} / 上游 ${(impact.upstreamCallers || []).length} / `
      + `挂接测试 ${(impact.linkedTests || []).length} / 矛盾重框 ${(reframes.items || []).length} 条。`,
  };
}

export function dispatchMetabolicMirrorRoute({
  method, p, input, pid, dataDir, repoRoot, facade, tExt, resolveEffectiveDrift, vault, sendJson, res,
}) {
  if (method === 'POST' && p === '/api/ego/metabolic-intake') {
    const out = ingestMetabolicEvents({
      dataDir,
      events: input?.events ?? (input?.symptom ? [input] : []),
      repoRoot,
      triggerRuminate: Boolean(input?.triggerRuminate),
    });
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if ((method === 'GET' || method === 'POST') && p === '/api/ego/mirror') {
    const stack = tExt.attentionStack(dataDir).getStack(pid);
    const snap = facade.getProjectSnapshot(pid);
    const contradictions = [...new Set((stack.openDebts || []).map((d) => d.contradiction).filter(Boolean))];
    const effectiveDrift = resolveEffectiveDrift({ stack, vault, pid, tExt });
    const maturity = facade.evaluateMaturitySnapshot();
    const out = projectMirrorScale({
      scale: String(input?.scale || 'meso'),
      target: String(input?.target || input?.q || 'learning_spine.mjs'),
      dataDir, repoRoot, pid,
      openDebts: stack.openDebts || [],
      contradictions,
      baselineDrift: effectiveDrift,
      rootGoal: snap?.state?.rootGoal || '',
      maturity,
    });
    sendJson(res, 200, out);
    return true;
  }
  return false;
}
