// runtime/learning_spine.mjs - Consolidates scoped learning, experience seeding/mining,
// L2 autonomous engineer brain, sleep-time rumination, attention budget & AI context-pack.
// Keeps runtime/cognitive_spine.mjs compact and well below the fan-out (<=8) and line (<=300L) gates.
// Zero external dependencies; strict <= 160L, <= 140 cols, no raw newline split, no empty catch.

import { createScopedLearningStore } from './scoped_learning_loop.mjs';
import { createEngineerBrainStore, computeSubsumptionLadder } from './engineer_brain.mjs';
import {
  ingestExperiencesIntoStore, loadSeedExperiences, seedDefaultExperiencesIfEmpty,
  exportExperiencePack, importExperiencePack,
} from './experience_ingest.mjs';
import { mineUncoveredExperiences } from './experience_miner.mjs';
import { createRuminationStore, buildAiContextPack, buildAttentionBudget } from './rumination_and_grounding.mjs';
import { probeLiveGates } from './live_gate_probe.mjs';
import { inspectRepresentationConsciousness } from './representation_bridge.mjs';
import { reframeContradiction, reframeContradictionSet } from './contradiction_reframer.mjs';

export function recallForProxyDirective({ dataDir, repoRoot, probeText }) {
  seedDefaultExperiencesIfEmpty({ dataDir, repoRoot });
  if (!probeText) return [];
  const scoped = createScopedLearningStore(dataDir).recall({ text: probeText, maxItems: 3 });
  if (!scoped.ok) return [];
  const out = [scoped.summaryLine];
  if (scoped.lessons?.length > 0) {
    out.push(`教训(防扭)=${scoped.lessons.map((r) => `[${r.role}]${r.rule}`).join('；')}`);
  }
  if (scoped.experiences?.length > 0) {
    out.push(`经验(做好)=${scoped.experiences.map((r) => `[${r.role}]${r.rule}`).join('；')}`);
  }
  return out;
}

// Live event bridge: turns ordinary runtime actions (proxy errors, user scolds/corrections)
// into connected brain observations + rumination ticks automatically — no manual clicks required.
export function recordLiveFlowEvent({
  dataDir,
  repoRoot,
  kind = 'runtime_event',
  symptom = '',
  boundary = '',
  verified = false,
  fixRule = '',
  evidenceRef = '',
  triggerRuminate = false,
}) {
  const cleanSym = String(symptom || '').trim();
  if (!cleanSym) return { ok: false, code: 'EMPTY_SYMPTOM' };
  const obs = createEngineerBrainStore(dataDir).observe({
    kind, symptom: cleanSym, boundary, verified, fixRule, evidenceRef,
  });
  let rum = null;
  if (triggerRuminate && repoRoot) {
    rum = createRuminationStore(dataDir).ruminate({ repoRoot, maxCards: 3 });
  }
  return { ok: obs.ok, observation: obs, rumination: rum };
}

export function resolveEffectiveDrift({ stack, vault, pid, tExt }) {
  if (!vault || !stack) return stack?.baselineDrift || null;
  const vaultTaboos = vault.getVault(pid)?.persona?.taboos || [];
  const activeTaboos = [...new Set([
    ...vaultTaboos,
    ...(stack.scopedMemories || []).filter((m) => m.kind === 'taboo').map((m) => m.rule),
  ])];
  const delivered = (stack.tasks || []).filter((t) => t.status === 'closed').map((t) => t.taskId);
  const curGoal = (stack.strategies || []).find((s) => s.strategyId === stack.activeStrategyId)?.goal;
  return tExt.detectBaselineDrift(stack.baseline, { currentGoal: curGoal, activeTaboos, delivered });
}

export function getLiveFlowSnapshot({ dataDir, repoRoot, pid, tExt, baselineDrift = null }) {
  const brainSt = createEngineerBrainStore(dataDir).getState();
  const learningSt = createScopedLearningStore(dataDir).getState();
  const rumSt = createRuminationStore(dataDir).getState();
  const stack = tExt.attentionStack(dataDir).getStack(pid);
  const effectiveDrift = baselineDrift || stack.baselineDrift || null;
  const contradictions = [...new Set((stack.openDebts || []).map((d) => d.contradiction).filter(Boolean))];
  const liveGates = repoRoot ? probeLiveGates(repoRoot) : { ok: false, violationCount: 1, violations: ['NO_REPO_ROOT'] };
  const ladder = computeSubsumptionLadder({
    gatesPassed: liveGates.ok,
    ruleCount: (learningSt.rules || []).length,
    recallCount: learningSt.recallCount || 0,
    blockedCount: learningSt.blockedCrossContextCount || 0,
    heartbeatCount: brainSt.heartbeatCount || 0,
    openDebts: stack.openDebts || [],
    contradictions,
    baselineDrift: effectiveDrift,
  });
  const attentionBudget = buildAttentionBudget({
    openDebts: stack.openDebts || [],
    contradictions,
    baselineDrift: effectiveDrift,
    pendingCards: rumSt.pendingCards || [],
  });
  return {
    ladder,
    liveGates,
    attentionBudget,
    pendingDraftCount: (rumSt.pendingCards || []).length,
    activeRuleCount: (learningSt.rules || []).length,
    recallCount: learningSt.recallCount || 0,
    blockedCrossContextCount: learningSt.blockedCrossContextCount || 0,
    observationCount: (brainSt.observations || []).length,
  };
}

export function dispatchLearningSpineRoute({
  method, p, input, pid, dataDir, repoRoot, facade, tExt, vault, sendJson, res,
}) {
  if (method === 'GET' && p === '/api/ego/learning-loop') {
    seedDefaultExperiencesIfEmpty({ dataDir, repoRoot });
    const st = createScopedLearningStore(dataDir).getState();
    const pol = String(input?.polarity || '').trim();
    const rl = String(input?.role || '').trim();
    const bd = String(input?.boundary || '').trim();
    const rules = (pol || rl || bd)
      ? exportExperiencePack({ dataDir, polarity: pol, role: rl, boundary: bd }).entries
      : st.rules;
    sendJson(res, 200, { ok: true, schema: 'newtype.scoped_learning_loop.v1', ...st, rules });
    return true;
  }
  if (method === 'GET' && p === '/api/ego/learning-export') {
    seedDefaultExperiencesIfEmpty({ dataDir, repoRoot });
    const out = exportExperiencePack({
      dataDir, polarity: String(input?.polarity || ''), role: String(input?.role || ''), boundary: String(input?.boundary || ''),
    });
    sendJson(res, 200, out);
    return true;
  }
  if (method === 'POST' && p === '/api/ego/learning-import') {
    const out = importExperiencePack({ dataDir, pack: input?.pack ?? input, source: String(input?.source || 'api_pack_import') });
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === 'POST' && p === '/api/ego/learning-seed') {
    const entries = Array.isArray(input?.entries) && input.entries.length > 0
      ? input.entries : loadSeedExperiences(repoRoot);
    const out = ingestExperiencesIntoStore({ dataDir, entries, source: String(input?.source || 'api_experience_seed_v1') });
    sendJson(res, 200, out);
    return true;
  }
  if (method === 'GET' && p === '/api/ego/learning-mine') {
    const out = mineUncoveredExperiences({ dataDir, repoRoot, maxDrafts: Number(input?.maxDrafts || 12) });
    sendJson(res, out.ok ? 200 : 404, out);
    return true;
  }
  if (method === 'POST' && p === '/api/ego/learning-distill') {
    const out = createScopedLearningStore(dataDir).distill(input || {});
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === 'POST' && p === '/api/ego/learning-misuse') {
    const out = createScopedLearningStore(dataDir).recordMisapplication(input || {});
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === 'GET' && p === '/api/ego/brain/status') {
    const st = createEngineerBrainStore(dataDir).getState();
    const learning = createScopedLearningStore(dataDir).getState();
    sendJson(res, 200, {
      ok: true,
      schema: 'newtype.engineer_brain_status.v1',
      ...st,
      learningSummary: {
        ruleCount: (learning.rules || []).length,
        recallCount: learning.recallCount || 0,
        blockedCrossContextCount: learning.blockedCrossContextCount || 0,
        misuseCount: (learning.misapplications || []).length,
      },
    });
    return true;
  }
  if (method === 'POST' && p === '/api/ego/brain/observe') {
    const out = createEngineerBrainStore(dataDir).observe(input || {});
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === 'POST' && p === '/api/ego/brain/tick') {
    const stack = tExt.attentionStack(dataDir).getStack(pid);
    const contradictions = [...new Set(stack.openDebts.map((d) => d.contradiction).filter(Boolean))];
    const maturity = facade.evaluateMaturitySnapshot();
    const out = createEngineerBrainStore(dataDir).tick({
      repoRoot, openDebts: stack.openDebts || [], contradictions, maturity, baselineDrift: stack.baselineDrift || null,
    });
    sendJson(res, 200, out);
    return true;
  }
  if (method === 'POST' && p === '/api/ego/ruminate') {
    const out = createRuminationStore(dataDir).ruminate({ repoRoot, maxCards: Number(input?.maxCards || 3) });
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === 'GET' && p === '/api/ego/ruminate') {
    sendJson(res, 200, { ok: true, schema: 'newtype.rumination.v1', ...createRuminationStore(dataDir).getState() });
    return true;
  }
  if (method === 'POST' && p === '/api/ego/draft/decide') {
    const out = createRuminationStore(dataDir).decide(input || {});
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === 'GET' && p === '/api/ego/attention-budget') {
    const stack = tExt.attentionStack(dataDir).getStack(pid);
    const contradictions = [...new Set(stack.openDebts.map((d) => d.contradiction).filter(Boolean))];
    const effectiveDrift = resolveEffectiveDrift({ stack, vault, pid, tExt });
    const rum = createRuminationStore(dataDir).getState();
    sendJson(res, 200, buildAttentionBudget({
      openDebts: stack.openDebts || [], contradictions, baselineDrift: effectiveDrift,
      pendingCards: rum.pendingCards || [], activeQuery: String(input?.q || ''),
    }));
    return true;
  }
  if (method === 'GET' && p === '/api/ego/ladder') {
    const st = createEngineerBrainStore(dataDir).getState();
    const learning = createScopedLearningStore(dataDir).getState();
    const stack = tExt.attentionStack(dataDir).getStack(pid);
    const contradictions = [...new Set(stack.openDebts.map((d) => d.contradiction).filter(Boolean))];
    const effectiveDrift = resolveEffectiveDrift({ stack, vault, pid, tExt });
    const liveGates = probeLiveGates(repoRoot);
    const ladder = computeSubsumptionLadder({
      gatesPassed: liveGates.ok, ruleCount: (learning.rules || []).length, recallCount: learning.recallCount || 0,
      blockedCount: learning.blockedCrossContextCount || 0, heartbeatCount: st.heartbeatCount || 0,
      openDebts: stack.openDebts || [], contradictions, baselineDrift: effectiveDrift,
      proposedLayer: input?.proposedLayer !== undefined ? Number(input.proposedLayer) : null,
    });
    sendJson(res, 200, { ...ladder, liveGates });
    return true;
  }
  if (method === 'GET' && p === '/api/ego/representation') {
    const stack = tExt.attentionStack(dataDir).getStack(pid);
    const snap = facade.getProjectSnapshot(pid);
    const contradictions = [...new Set(stack.openDebts.map((d) => d.contradiction).filter(Boolean))];
    const effectiveDrift = resolveEffectiveDrift({ stack, vault, pid, tExt });
    sendJson(res, 200, inspectRepresentationConsciousness({
      dataDir, repoRoot, pid,
      openDebts: stack.openDebts || [], contradictions, baselineDrift: effectiveDrift,
      rootGoal: snap?.state?.rootGoal || '',
    }));
    return true;
  }
  if (method === 'GET' && p === '/api/ego/reframe') {
    const stack = tExt.attentionStack(dataDir).getStack(pid);
    const liveCodes = [...new Set(stack.openDebts.map((d) => d.contradiction).filter(Boolean))];
    const qCode = String(input?.code || '').trim();
    if (qCode) {
      sendJson(res, 200, reframeContradiction(qCode));
      return true;
    }
    const extra = String(input?.codes || '').split(',').map((s) => s.trim()).filter(Boolean);
    const codes = [...new Set([...liveCodes, ...extra])];
    sendJson(res, 200, reframeContradictionSet(codes));
    return true;
  }
  if (method === 'POST' && p === '/api/ego/reframe') {
    const code = String(input?.code || '').trim();
    if (code) {
      sendJson(res, 200, reframeContradiction({ code, tensionPair: input?.tensionPair }));
      return true;
    }
    const list = Array.isArray(input?.codes) ? input.codes : [];
    sendJson(res, 200, reframeContradictionSet(list, { onlyActionable: Boolean(input?.onlyActionable) }));
    return true;
  }
  if (method === 'GET' && p === '/api/ego/context-pack') {
    const stack = tExt.attentionStack(dataDir).getStack(pid);
    const snap = facade.getProjectSnapshot(pid);
    const vTaboos = vault.getVault(pid)?.persona?.taboos || [];
    const contradictions = [...new Set(stack.openDebts.map((d) => d.contradiction).filter(Boolean))];
    const effectiveDrift = resolveEffectiveDrift({ stack, vault, pid, tExt });
    const maturity = facade.evaluateMaturitySnapshot();
    const pack = buildAiContextPack({
      query: String(input?.q || ''), pid, dataDir, repoRoot, rootGoal: snap?.state?.rootGoal || '',
      taboos: vTaboos, openDebts: stack.openDebts || [], contradictions, maturity,
    });
    const rep = inspectRepresentationConsciousness({
      dataDir, repoRoot, pid, openDebts: stack.openDebts || [], contradictions,
      baselineDrift: effectiveDrift, rootGoal: snap?.state?.rootGoal || '',
      repoHotspots: pack.repoHotspotsToAvoid || [],
    });
    const reframes = reframeContradictionSet(contradictions);
    sendJson(res, 200, {
      ...pack,
      liveGates: rep.liveGates,
      reframes: reframes.items,
      representation: {
        collapseRisk: rep.collapse.collapseRisk,
        alerts: rep.collapse.alerts,
        willActiveCount: rep.willActiveCount,
        residualKeys: rep.views.ai.residualKeys,
        residualSummary: rep.views.ai.residualSummary,
      },
    });
    return true;
  }
  return false;
}
