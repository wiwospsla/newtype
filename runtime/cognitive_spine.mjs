// runtime/cognitive_spine.mjs - Unified Cognitive Spine for NewType v3 architecture upgrade.
// Consolidates the 4 previously separate cognitive lenses into ONE coherent pipeline:
//   1. Pragmatic Speech-Act & Intent Decoder (RSA / Grice) -> avoids confusing venting with literal commands
//   2. Spatial Conceptual Field (Gärdenfors / Tolman) -> prevents concept swapping & preserves OPEN_SUPERPOSITION
//   3. Ego Bubble & Topological Voids (Sloterdijk / TDA) -> exposes hidden premises & missing feedback loops
//   4. Defect Atlas & Plain-Language Bridge (Gibson / Conformal) -> tells non-programmers what IS/ISN'T wired
// Exposes both a single proxy self-directive compiler and a unified /api/ego/intent-probe & /api/ego/defect-atlas handler.
// Zero external dependencies; strict <= 240L, <= 140 cols, no raw newline split, no empty catch.

import { buildSpatialEgoField, createSpatialEgoStore, collectLocalUtterances } from './spatial_ego_field.mjs';
import { probeEgoBubble, scanRepoTopologySpread } from './ego_bubble_and_generalize.mjs';
import { diagnosePragmaticIntent, getDefectAtlasSummary } from './llm_defect_atlas.mjs';
import { expandIcebergWavefront } from './iceberg_navigator.mjs';
import { locateImpactAndRootCause } from './impact_locator.mjs';
import { buildEngineerBrief } from './engineer_brief.mjs';
import { buildWorkspaceActionTopology } from './workspace_action_bridge.mjs';
import {
  recallForProxyDirective, dispatchLearningSpineRoute, recordLiveFlowEvent, getLiveFlowSnapshot, resolveEffectiveDrift,
} from './learning_spine.mjs';

export { recordLiveFlowEvent, getLiveFlowSnapshot, resolveEffectiveDrift };

export function buildUnifiedEgoDirective({
  dataDir,
  repoRoot,
  pid,
  rootGoal = '',
  taboos = [],
  openDebts = [],
  contradictions = [],
  latestUtterance = '',
}) {
  const egoStore = createSpatialEgoStore(dataDir);
  const egoCfg = egoStore.getConfig();
  if (!egoCfg.selfUseEnabled || pid === 'default') return '';

  const utterances = collectLocalUtterances(repoRoot, egoCfg.customNotes || []);
  const field = buildSpatialEgoField({
    utterances,
    rootGoal,
    taboos,
    openDebts,
    contradictions,
    perspective: egoCfg.perspective || 'self',
  });

  // Pull the newest utterance (explicit or from blackboard) through RSA pragmatic decoder + Ego bubble probe.
  const probeText = String(latestUtterance || utterances.at(-1) || '').trim();
  const parts = [field.selfDirective];
  if (probeText) {
    const intent = diagnosePragmaticIntent(probeText);
    const bubble = probeEgoBubble(probeText, { activeField: field });
    if (intent.ok) {
      parts.push(`语用判定=${intent.primaryAct.id}(${intent.actionRule})`);
    }
    if (bubble.ok && bubble.voids.length > 0) {
      parts.push(`警惕拓扑洞=${bubble.voids.map((v) => v.label).join('/')}`);
    }
    const iceberg = expandIcebergWavefront(probeText, { activeField: field });
    if (iceberg.ok && iceberg.signpostLine) {
      parts.push(iceberg.signpostLine);
    }
    parts.push(...recallForProxyDirective({ dataDir, repoRoot, probeText }));
  }
  const combined = parts.filter(Boolean).join(' || ');
  if (combined) egoStore.markInjected();
  return combined;
}

export function runUnifiedIntentProbe({
  text = '',
  kind = 'auto',
  perspective = '',
  dataDir,
  repoRoot,
  pid = 'default',
  rootGoal = '',
  taboos = [],
  openDebts = [],
  contradictions = [],
}) {
  const clean = String(text ?? '').trim();
  if (!clean) return { ok: false, code: 'EMPTY_TEXT' };
  const egoStore = createSpatialEgoStore(dataDir);
  const cfg = egoStore.getConfig();
  const activeField = buildSpatialEgoField({
    utterances: collectLocalUtterances(repoRoot, cfg.customNotes || []),
    rootGoal,
    taboos,
    openDebts,
    contradictions,
    perspective: perspective || cfg.perspective || 'self',
  });
  const intent = diagnosePragmaticIntent(clean);
  const bubble = probeEgoBubble(clean, { kind, activeField });
  const repoTopology = scanRepoTopologySpread(repoRoot);
  const iceberg = expandIcebergWavefront(clean, { activeField, repoTopology });
  return {
    ok: true,
    schema: 'newtype.cognitive_spine_probe.v1',
    intent,
    bubble,
    iceberg,
    spatialBaseState: activeField.baseState,
    openSuperpositionCount: activeField.openSuperpositionCount,
    driftWarnings: activeField.driftWarnings,
  };
}

export function dispatchCognitiveSpineRoute({
  method,
  p,
  input,
  pid,
  dataDir,
  repoRoot,
  facade,
  tExt,
  vault,
  sendJson,
  res,
}) {
  if (method === 'GET' && p === '/api/ego/defect-atlas') {
    sendJson(res, 200, getDefectAtlasSummary());
    return true;
  }
  if (method === 'GET' && p === '/api/ego/repo-topology') {
    sendJson(res, 200, scanRepoTopologySpread(repoRoot));
    return true;
  }
  if ((method === 'GET' || method === 'POST') && p === '/api/ego/impact') {
    const target = String(input?.target ?? input?.q ?? input?.symbol ?? '').trim();
    const out = locateImpactAndRootCause(repoRoot, { target, maxHops: input?.maxHops });
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if ((method === 'GET' || method === 'POST') && p === '/api/ego/engineer-brief') {
    const target = String(input?.target ?? input?.q ?? input?.symbol ?? '').trim();
    const stack = tExt.attentionStack(dataDir).getStack(pid);
    const contradictions = [...new Set((stack.openDebts || []).map((d) => d.contradiction).filter(Boolean))];
    const out = buildEngineerBrief({
      repoRoot, dataDir, target, role: input?.role || '',
      openDebts: stack.openDebts || [], contradictions, maxHops: input?.maxHops,
    });
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === 'POST' && p === '/api/ego/config') {
    const next = createSpatialEgoStore(dataDir).updateConfig(input || {});
    sendJson(res, 200, { ok: true, config: next });
    return true;
  }
  if (method === 'POST' && p === '/api/ego/note') {
    const out = createSpatialEgoStore(dataDir).addNote(input?.note ?? input?.text ?? '');
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === 'GET' && p === '/api/ego/field') {
    const store = createSpatialEgoStore(dataDir);
    const cfg = store.getConfig();
    const stack = tExt.attentionStack(dataDir).getStack(pid);
    const snap = facade.getProjectSnapshot(pid);
    const vTaboos = vault.getVault(pid)?.persona?.taboos || [];
    const contradictions = [...new Set(stack.openDebts.map((d) => d.contradiction).filter(Boolean))];
    const field = buildSpatialEgoField({
      utterances: collectLocalUtterances(repoRoot, cfg.customNotes || []),
      rootGoal: snap?.state?.rootGoal || '',
      taboos: vTaboos,
      openDebts: stack.openDebts || [],
      contradictions,
      perspective: String(input.perspective || cfg.perspective || 'self'),
    });
    const atlas = getDefectAtlasSummary();
    sendJson(res, 200, {
      ...field,
      config: cfg,
      defectAtlasCounts: { total: atlas.total, wired: atlas.wiredCount, partial: atlas.partialOrHeuristicCount },
    });
    return true;
  }
  if (method === 'POST' && (p === '/api/ego/bubble' || p === '/api/ego/intent-probe' || p === '/api/ego/iceberg')) {
    const stack = tExt.attentionStack(dataDir).getStack(pid);
    const snap = facade.getProjectSnapshot(pid);
    const vTaboos = vault.getVault(pid)?.persona?.taboos || [];
    const contradictions = [...new Set(stack.openDebts.map((d) => d.contradiction).filter(Boolean))];
    const probe = runUnifiedIntentProbe({
      text: input?.text ?? input?.utterance ?? '',
      kind: input?.kind || 'auto',
      perspective: input?.perspective || '',
      dataDir,
      repoRoot,
      pid,
      rootGoal: snap?.state?.rootGoal || '',
      taboos: vTaboos,
      openDebts: stack.openDebts || [],
      contradictions,
    });
    if (!probe.ok) {
      sendJson(res, 400, probe);
      return true;
    }
    const payload = p === '/api/ego/iceberg'
      ? { ...probe.iceberg, intent: probe.intent }
      : (p === '/api/ego/bubble' ? { ...probe.bubble, intent: probe.intent, iceberg: probe.iceberg } : probe);
    sendJson(res, 200, payload);
    return true;
  }
  if ((method === 'GET' || method === 'POST') && p === '/api/ego/action-topology') {
    const stack = tExt.attentionStack(dataDir).getStack(pid);
    const contradictions = [...new Set((stack.openDebts || []).map((d) => d.contradiction).filter(Boolean))];
    const effectiveDrift = resolveEffectiveDrift({ stack, vault, pid, tExt });
    const topo = buildWorkspaceActionTopology({
      dataDir,
      repoRoot,
      pid,
      openDebts: stack.openDebts || [],
      contradictions,
      baselineDrift: effectiveDrift,
    });
    sendJson(res, 200, topo);
    return true;
  }
  if (dispatchLearningSpineRoute({
    method, p, input, pid, dataDir, repoRoot, facade, tExt, vault, sendJson, res,
  })) return true;
  return false;
}
