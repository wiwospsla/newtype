// runtime/engineer_brief.mjs - Unified Frontline Engineer Pre-Flight Brief.
// Wires 4 previously separate NewType v3 substrates into ONE single-call engineering work order:
//   1. impact_locator -> where it lives, upstream callers, downstream deps, linked tests, hub warnings
//   2. scoped_learning_loop -> dual-channel lessons (防扭) & experiences (做好) with role lens
//   3. contradiction_reframer -> open A⊥B contradictions + TRIZ 4-separation moves
//   4. live_gate_probe -> real on-disk static invariant health (zero hardcoded greens)
// Zero external dependencies; strict <= 130L, <= 140 cols, no raw newline split, no empty catch.

import { locateImpactAndRootCause } from './impact_locator.mjs';
import { createScopedLearningStore, inferDomainBoundary } from './scoped_learning_loop.mjs';
import { reframeContradictionSet } from './contradiction_reframer.mjs';
import { probeLiveGates } from './live_gate_probe.mjs';
import { createEngineerBrainStore } from './engineer_brain.mjs';

const DEFAULT_ARCH_CONTRADICTIONS = [
  'HISTORIC_FILE_CAP_VS_LIVE_MODULES',
  'L4_SEAM_SELFTEST_VS_REAL_HOST_SEAM',
];

function inferTargetBoundary(target, directMatches = []) {
  const joined = [target, ...directMatches.map((m) => m.rel || '')].join(' ').toLowerCase();
  if (/proxy|forwarder|llm|v1\/chat/.test(joined)) return 'proxy_llm';
  if (/index\.html|thinking\.html|ui|css|layout/.test(joined)) return 'ui_layout';
  if (/journal|sqlite|vault|persist/.test(joined)) return 'persistence_db';
  if (/gate|facade|spine|plugin|impact|reframe|arch/.test(joined)) return 'arch_gates';
  if (/ego|spatial|bubble|iceberg/.test(joined)) return 'spatial_ego';
  if (/plain|translat|report/.test(joined)) return 'communication';
  return inferDomainBoundary(target, 'global');
}

export function buildEngineerBrief({
  repoRoot,
  dataDir,
  target = '',
  role = '',
  openDebts = [],
  contradictions = [],
  maxHops = 2,
} = {}) {
  const cleanTarget = String(target || '').trim();
  if (!cleanTarget) return { ok: false, code: 'EMPTY_TARGET' };

  const impact = locateImpactAndRootCause(repoRoot, { target: cleanTarget, maxHops });
  if (!impact.ok) return impact;

  const targetBoundary = inferTargetBoundary(cleanTarget, impact.directMatches || []);
  const store = createScopedLearningStore(dataDir);
  const queryText = `${cleanTarget} ${(impact.directMatches || []).map((m) => m.rel).join(' ')}`;
  const recallRes = store.recall({
    text: queryText,
    boundary: targetBoundary,
    role: String(role || '').trim(),
    maxItems: 6,
  });

  const debtCodes = [...new Set([
    ...contradictions,
    ...(openDebts || []).map((d) => d?.contradiction).filter(Boolean),
  ])];
  const codesToReframe = debtCodes.length > 0 ? debtCodes : DEFAULT_ARCH_CONTRADICTIONS;
  const reframes = reframeContradictionSet(codesToReframe);
  const liveGates = repoRoot
    ? probeLiveGates(repoRoot)
    : { ok: false, violationCount: 1, fileCount: 0, violations: ['NO_REPO_ROOT'] };

  let lessons = recallRes.lessons || [];
  let experiences = recallRes.experiences || [];
  // When a bare filename/symbol carries no Chinese trigger word, surface same-boundary rules directly
  // so frontline engineers always see relevant domain guardrails (防扭) & reusable patterns (做好).
  if (lessons.length === 0 && experiences.length === 0) {
    const roleFilter = String(role || '').trim();
    const allRules = (store.getState().rules || []).filter((r) => !r.revoked);
    const sameDomain = allRules.filter((r) => {
      const domainOk = r.boundary === targetBoundary || r.boundary === 'global';
      const rRole = r.role || (['arch_gates', 'spatial_ego', 'persistence_db'].includes(r.boundary)
        ? 'human_engineer' : (['ui_layout', 'communication'].includes(r.boundary) ? 'operator' : 'agent'));
      return domainOk && (!roleFilter || rRole === roleFilter);
    });
    const pickPol = (r) => r.polarity
      || (/^exp_anti_|不准|严禁|禁止|不许|拒绝/.test(`${r.ruleId || ''}${r.rule || ''}`) ? 'lesson' : 'experience');
    const normRule = (r) => ({
      ...r,
      polarity: pickPol(r),
      role: r.role || (['arch_gates', 'spatial_ego', 'persistence_db'].includes(r.boundary)
        ? 'human_engineer' : (['ui_layout', 'communication'].includes(r.boundary) ? 'operator' : 'agent')),
    });
    lessons = sameDomain.filter((r) => pickPol(r) === 'lesson').slice(0, 3).map(normRule);
    experiences = sameDomain.filter((r) => pickPol(r) === 'experience').slice(0, 3).map(normRule);
  }
  const brainObs = createEngineerBrainStore(dataDir).getState().observations || [];
  const baseTarget = cleanTarget.replace(/\\/g, '/').split('/').pop().toLowerCase();
  const recentFriction = [...brainObs].reverse().filter((o) => {
    const sym = String(o?.symptom || '').toLowerCase();
    const ref = String(o?.evidenceRef || '').toLowerCase();
    return o?.boundary === targetBoundary || sym.includes(baseTarget) || ref.includes(baseTarget);
  }).slice(0, 4);

  const summaryZh = [
    impact.summaryZh,
    `作用域「${targetBoundary}」命中 教训(防扭) ${lessons.length} 条 / 经验(做好) ${experiences.length} 条。`,
    recentFriction.length > 0 ? `近期真实摩擦 ${recentFriction.length} 条。` : '',
    `实时静态门禁：${liveGates.ok ? 'PASS' : 'FAIL'}（${liveGates.fileCount} 模块 / ${liveGates.violationCount} 违规）。`,
    `关联矛盾重框：${reframes.total} 条。`,
  ].filter(Boolean).join(' ');

  return {
    ok: true,
    schema: 'newtype.engineer_brief.v1',
    target: cleanTarget,
    riskLevel: impact.riskLevel,
    targetBoundary,
    impact: {
      directMatches: impact.directMatches,
      upstreamCallers: impact.upstreamCallers,
      downstreamDeps: impact.downstreamDeps,
      linkedTests: impact.linkedTests,
      hubWarnings: impact.hubWarnings,
    },
    dualMemory: {
      targetBoundary,
      roleFilter: String(role || '').trim() || 'all',
      lessons,
      experiences,
      blockedCrossContextCount: (recallRes.blockedCrossContext || []).length,
      summaryLine: recallRes.summaryLine,
    },
    recentFriction,
    reframes: {
      total: reframes.total,
      items: (reframes.items || []).slice(0, 4),
    },
    liveGates,
    checklist: impact.checklist,
    summaryZh,
  };
}
