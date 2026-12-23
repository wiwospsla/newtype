// runtime/http_ext_routes.mjs - dispatches extended /api/steer, /api/thinking, /api/supervisor, /api/memory, /api/llm routes.
// Keeps adapters/http.mjs well below 500L and enforces zero-duplication routing through facade.thinkingExt.
import fs from 'node:fs';
import path from 'node:path';
import { inferDecisionProfile, createPluginRegistryStore } from './profile_and_plugins.mjs';
import { createPluginRunner } from './plugin_runner.mjs';
import { translateToPlainTruth } from './plain_translator.mjs';
import {
  buildUnifiedEgoDirective, dispatchCognitiveSpineRoute, recordLiveFlowEvent, getLiveFlowSnapshot, resolveEffectiveDrift,
} from './cognitive_spine.mjs';
import { dispatchMetabolicMirrorRoute } from './metabolic_intake.mjs';
import { exploreHypotheses } from './hypothesis_explorer.mjs';
import { runAgentLoop, listAgentRuns } from './agent_loop.mjs';

export { buildUnifiedEgoDirective as buildEgoSelfDirective, recordLiveFlowEvent };

export async function dispatchExtendedRoute({
  method, p, req, input, facade, tExt, vault, thinking, dataDir, repoRoot, upstream, attentionReports,
  buildAdapterPresets, isPlaceholderUpstream, sendJson, res,
}) {
  const pid = String(input.projectId ?? 'default');
  if (method === 'POST' && p === '/api/steer/thought') {
    const out = facade.postThought(pid, input);
    sendJson(res, out.ok ? 200 : 400, out); return true;
  }
  if (method === 'POST' && p === '/api/steer/correct') {
    const out = facade.postCorrection(pid, input);
    sendJson(res, out.ok ? 200 : 400, out); return true;
  }
  if (method === 'POST' && p === '/api/steer/ack') {
    const out = facade.ackCorrection(pid, input);
    sendJson(res, out.ok ? 200 : (out.code === 'ALREADY_APPLIED' ? 409 : 400), out); return true;
  }
  if (method === 'GET' && p === '/api/steer/feed') {
    sendJson(res, 200, facade.getSteerFeed(pid)); return true;
  }
  if (method === 'POST' && p === '/api/steer/align') {
    sendJson(res, 200, facade.alignIntents(pid, input)); return true;
  }
  if (method === 'GET' && p === '/api/steer/align') {
    sendJson(res, 200, facade.getLastAlignment(pid)); return true;
  }
  if (method === 'GET' && p === '/api/company-map') {
    sendJson(res, 200, tExt.companyMap(path.join(repoRoot, 'contracts', 'company_map.json'), String(input.view ?? 'human')));
    return true;
  }
  if (method === 'GET' && p === '/api/adapters/presets') {
    sendJson(res, 200, buildAdapterPresets(String(input.baseUrl ?? 'http://127.0.0.1:18911'))); return true;
  }
  if (method === 'POST' && p === '/api/adapters/verify-contract') {
    sendJson(res, 200, tExt.verifyAdapterContract(input)); return true;
  }
  if (method === 'POST' && p === '/api/thinking/collapse') {
    const snap = facade.inspectState(pid, String(input.stateId ?? ''));
    sendJson(res, 200, thinking.collapse(pid, input, snap)); return true;
  }
  if (method === 'GET' && p === '/api/thinking/history') {
    sendJson(res, 200, thinking.history(pid, String(input.stateId ?? ''))); return true;
  }
  if (method === 'POST' && p === '/api/thinking/spatial-map') {
    sendJson(res, 200, tExt.spatialMap(repoRoot, input)); return true;
  }
  if (method === 'GET' && p === '/api/attention/stack') {
    const raw = tExt.attentionStack(dataDir).getStack(pid);
    const vaultTaboos = vault.getVault(pid)?.persona?.taboos || [];
    const activeTaboos = [...new Set([
      ...vaultTaboos,
      ...raw.scopedMemories.filter((m) => m.kind === 'taboo').map((m) => m.rule),
    ])];
    const delivered = raw.tasks.filter((t) => t.status === 'closed').map((t) => t.taskId);
    const curGoal = raw.strategies.find((s) => s.strategyId === raw.activeStrategyId)?.goal;
    const baselineDrift = tExt.detectBaselineDrift(raw.baseline, { currentGoal: curGoal, activeTaboos, delivered });
    sendJson(res, 200, { ...raw, baselineDrift }); return true;
  }
  if (method === 'GET' && p === '/api/attention/baseline-drift') {
    const stack = tExt.attentionStack(dataDir).getStack(pid);
    const vaultTaboos = vault.getVault(pid)?.persona?.taboos || [];
    const activeTaboos = [...new Set([
      ...vaultTaboos,
      ...stack.scopedMemories.filter((m) => m.kind === 'taboo').map((m) => m.rule),
    ])];
    const delivered = stack.tasks.filter((t) => t.status === 'closed').map((t) => t.taskId);
    const curGoal = stack.strategies.find((s) => s.strategyId === stack.activeStrategyId)?.goal;
    sendJson(res, 200, tExt.detectBaselineDrift(stack.baseline, { currentGoal: curGoal, activeTaboos, delivered }));
    return true;
  }
  if (method === 'POST' && p === '/api/attention/task') {
    const out = tExt.attentionStack(dataDir).mutate(pid, input);
    sendJson(res, out.ok ? 200 : 400, out); return true;
  }
  if (method === 'GET' && p === '/api/supervisor/brief') {
    const align = facade.getLastAlignment(pid)?.alignment || null;
    const feed = facade.getSteerFeed(pid);
    const hist = thinking.history(pid, String(input.stateId ?? ''))?.branches || [];
    const lastClosure = hist.length ? hist[hist.length - 1].closure : null;
    const mat = facade.evaluateMaturitySnapshot();
    const stack = tExt.attentionStack(dataDir).getStack(pid);
    const vaultTaboos = vault.getVault(pid)?.persona?.taboos || [];
    const activeTaboos = [...new Set([
      ...vaultTaboos,
      ...stack.scopedMemories.filter((m) => m.kind === 'taboo').map((m) => m.rule),
    ])];
    const delivered = stack.tasks.filter((t) => t.status === 'closed').map((t) => t.taskId);
    const curGoal = stack.strategies.find((s) => s.strategyId === stack.activeStrategyId)?.goal;
    const baselineDrift = tExt.detectBaselineDrift(stack.baseline, { currentGoal: curGoal, activeTaboos, delivered });
    const activeContradictions = [...new Set(stack.openDebts.map((d) => d.contradiction).filter(Boolean))];
    const brief = tExt.supervisorBrief({
      alignment: align, closure: lastClosure, openDebts: stack.openDebts, activeContradictions,
      baselineDrift, epistemicConfidence: stack.epistemicConfidence,
      pendingCorrections: feed?.pendingCorrections || [], maturity: mat,
    });
    const liveFlow = getLiveFlowSnapshot({ dataDir, repoRoot, pid, tExt, baselineDrift });
    sendJson(res, 200, { ...brief, liveFlow }); return true;
  }
  if (method === 'POST' && p === '/api/supervisor/feedback') {
    const stackStore = tExt.attentionStack(dataDir);
    const out = tExt.scopedFeedback(dataDir, pid, input, {
      postCorrection: (id, c) => facade.postCorrection(id, c),
      switchState: (id, s) => facade.switchState(id, s),
      updateState: (id, u) => facade.updateState(id, u),
      retractEvidence: (id, eid, reason) => tExt.retractEvidenceAndCascade(id, eid, reason),
      addTaboo: (id, rule) => vault.importMemory(id, { taboos: [rule] }),
      addLesson: (id, lesson) => vault.importMemory(id, { lessons: [lesson] }),
      focusContradiction: (id, task) => stackStore.mutate(id, { op: 'focus', ...task }),
    });
    if (out.ok) {
      const fbText = String(input.text ?? input.message ?? input.reason ?? '').trim();
      const isCorrection = input.kind === 'scold' || input.kind === 'reject_plan' || input.kind === 'correct';
      const flow = recordLiveFlowEvent({
        dataDir, repoRoot,
        kind: `feedback_${String(input.kind || 'note')}`,
        symptom: fbText || `supervisor_feedback:${input.kind || 'note'}`,
        verified: Boolean(input.evidenceId && input.fixRule),
        fixRule: String(input.fixRule || ''),
        evidenceRef: String(input.evidenceId || ''),
        triggerRuminate: isCorrection,
      });
      out.liveFlowLinked = {
        observed: Boolean(flow.ok),
        distilled: Boolean(flow.observation?.distilled?.ok),
        ruminated: Boolean(flow.rumination?.ok),
      };
    }
    sendJson(res, out.ok ? 200 : 400, out); return true;
  }
  if (method === 'POST' && p === '/api/self/evidence/retract') {
    const targetId = String(input.evidenceId ?? '').trim();
    if (!targetId) { sendJson(res, 400, { ok: false, code: 'EMPTY_EVIDENCE_ID' }); return true; }
    const out = tExt.retractEvidenceAndCascade(pid, targetId, String(input.reason ?? 'evidence_retracted'));
    sendJson(res, out.ok ? 200 : 400, out); return true;
  }
  if (method === 'GET' && p === '/api/llm/status') {
    const configured = Boolean(upstream) && !isPlaceholderUpstream(upstream);
    let reachable = false;
    let models = [];
    let probeError = null;
    if (configured && input.probe === '1') {
      try {
        const hdrs = {};
        const auth = req?.headers?.authorization;
        if (typeof auth === 'string' && auth.trim()) hdrs.authorization = auth.trim();
        const r = await fetch(new URL('/v1/models', upstream), { headers: hdrs, signal: AbortSignal.timeout(3000) });
        reachable = r.ok;
        if (r.ok) {
          const j = await r.json();
          models = Array.isArray(j?.data) ? j.data.map((m) => m.id).filter(Boolean).slice(0, 20) : [];
        } else { probeError = `HTTP_${r.status}`; }
      } catch (err) { probeError = String(err?.message ?? err); }
    }
    sendJson(res, 200, {
      ok: true, upstreamConfigured: configured,
      upstreamOrigin: configured ? new URL(upstream).origin : 'PLACEHOLDER_UNCONFIGURED',
      reachable, models, probeError, proxyEndpoint: '/v1/chat/completions',
      attentionCorrectionActive: true, lastAttentionReport: attentionReports.get(pid) || null,
    }); return true;
  }
  if (method === 'GET' && p === '/api/memory/vault') {
    sendJson(res, 200, vault.getVault(pid, { q: input.q })); return true;
  }
  if (method === 'POST' && p === '/api/memory/persona') {
    sendJson(res, 200, vault.setPersona(pid, input.persona)); return true;
  }
  if (method === 'POST' && p === '/api/memory/import') {
    sendJson(res, 200, vault.importMemory(pid, input)); return true;
  }
  if (method === 'GET' && p === '/api/memory/export') {
    sendJson(res, 200, vault.exportBundle(pid)); return true;
  }
  if (method === 'POST' && p === '/api/memory/import-bundle') {
    const out = vault.importBundle(pid, input.bundle);
    sendJson(res, out.ok ? 200 : 400, out); return true;
  }
  if (method === 'GET' && p === '/api/profile/infer') {
    const v = vault.getVault(pid);
    const fbFile = path.join(dataDir, 'scoped_feedback.json');
    let fbEvents = [];
    if (fs.existsSync(fbFile)) {
      try { fbEvents = JSON.parse(fs.readFileSync(fbFile, 'utf8')).events || []; } catch (_e) { fbEvents = []; }
    }
    const stack = tExt.attentionStack(dataDir).getStack(pid);
    const activeTaboos = stack.scopedMemories.filter((m) => m.kind === 'taboo').map((m) => m.rule);
    sendJson(res, 200, inferDecisionProfile({
      facet: String(input.facet ?? 'general'), vault: v, feedbackEvents: fbEvents, activeTaboos,
    })); return true;
  }
  if (method === 'GET' && p === '/api/plugins') {
    sendJson(res, 200, createPluginRegistryStore(dataDir).list()); return true;
  }
  if (method === 'POST' && p === '/api/plugins/register') {
    const out = createPluginRegistryStore(dataDir).register(input);
    sendJson(res, out.ok ? 200 : 400, out); return true;
  }
  if (method === 'POST' && p === '/api/plugins/toggle') {
    const out = createPluginRegistryStore(dataDir).toggle(input.id, input.enabled);
    sendJson(res, out.ok ? 200 : 404, out); return true;
  }
  if (method === 'GET' && p === '/api/plugins/seam-check') {
    const runner = createPluginRunner({ registry: createPluginRegistryStore(dataDir) });
    sendJson(res, 200, runner.runSwapSelfTest(String(input.hook || 'onBrief'))); return true;
  }
  if (method === 'GET' && p === '/api/workspaces') {
    const wf = path.join(repoRoot, 'contracts', 'workspaces.json');
    const doc = fs.existsSync(wf) ? JSON.parse(fs.readFileSync(wf, 'utf8')) : { workspaces: [] };
    sendJson(res, 200, { ok: true, ...doc }); return true;
  }
  if (method === 'GET' && p === '/api/storage/health') {
    const files = [];
    if (fs.existsSync(dataDir)) {
      for (const name of fs.readdirSync(dataDir)) {
        const full = path.join(dataDir, name);
        const st = fs.statSync(full);
        if (st.isFile()) files.push({ name, bytes: st.size, updatedAt: st.mtimeMs });
      }
    }
    const totalBytes = files.reduce((n, f) => n + f.bytes, 0);
    const hasSqlite = files.some((f) => f.name.endsWith('.sqlite'));
    const hasVault = files.some((f) => f.name === 'portable_vault.json');
    sendJson(res, 200, {
      ok: true, dataDir, fileCount: files.length, totalBytes,
      hasSqlite, hasVault, files,
    }); return true;
  }
  if (method === 'POST' && p === '/api/plain/translate') {
    const stack = tExt.attentionStack(dataDir).getStack(pid);
    const activeContradictions = [...new Set(stack.openDebts.map((d) => d.contradiction).filter(Boolean))];
    const mat = facade.evaluateMaturitySnapshot();
    const brief = tExt.supervisorBrief({
      alignment: facade.getLastAlignment(pid)?.alignment || null,
      closure: null, openDebts: stack.openDebts, activeContradictions,
      baselineDrift: stack.baselineDrift, epistemicConfidence: stack.epistemicConfidence,
      pendingCorrections: facade.getSteerFeed(pid)?.pendingCorrections || [], maturity: mat,
    });
    const out = translateToPlainTruth(input.text ?? input.payload ?? '', { context: { brief, stack } });
    sendJson(res, 200, out); return true;
  }
  if (method === 'GET' && p === '/api/agent/runs') {
    const runs = listAgentRuns(dataDir);
    sendJson(res, 200, { ok: true, count: runs.length, runs });
    return true;
  }
  if (method === 'POST' && p === '/api/agent/run') {
    const out = await runAgentLoop({
      goal: input?.goal ?? input?.task ?? '',
      repoRoot,
      dataDir,
      maxSteps: input?.maxSteps,
      applyPatch: Boolean(input?.applyPatch),
      llm: {
        baseUrl: input?.baseUrl || '',
        model: input?.model || '',
        apiKey: req?.headers?.['x-agent-key'] || input?.apiKey || '',
      },
    });
    sendJson(res, out.code === 'EMPTY_GOAL' || out.code === 'MISSING_LLM_CONFIG' ? 400 : 200, out);
    return true;
  }
  if ((method === 'GET' || method === 'POST') && p === '/api/ego/explore') {
    const stack = tExt.attentionStack(dataDir).getStack(pid);
    const contradictions = [...new Set((stack.openDebts || []).map((d) => d.contradiction).filter(Boolean))];
    const out = exploreHypotheses({
      problem: String(input?.problem ?? input?.q ?? input?.text ?? ''),
      target: String(input?.target || ''),
      contradictions,
      repoRoot,
      preferredPosture: String(input?.posture || ''),
    });
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (dispatchMetabolicMirrorRoute({
    method, p, input, pid, dataDir, repoRoot, facade, tExt, resolveEffectiveDrift, vault, sendJson, res,
  })) return true;
  if (dispatchCognitiveSpineRoute({
    method, p, input, pid, dataDir, repoRoot, facade, tExt, vault, sendJson, res,
  })) return true;
  return false;
}
