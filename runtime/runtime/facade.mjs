// runtime/facade.mjs - sole command surface for adapters. SQLite, journal and world handles stay closure-private.
import crypto from 'node:crypto';
import path from 'node:path';
import { openJournal, loadProjectState, listProjectEvents, isConfirmTokenUsed } from '../kernel/journal.mjs';
import { createWorld, addLayer } from '../kernel/world.mjs';
import { createRawStore } from '../kernel/boundary_codec.mjs';
import { createFractalTree, createEvidenceDag } from '../kernel/fractal_tree.mjs';
import { runPipeline } from '../kernel/pipeline.mjs';
import { createMandateAuthority } from '../kernel/capability.mjs';
import { openSealChannel } from '../kernel/audit_seal_chain.mjs';
import { asGOperator, createGatePolicy, evaluateHardGate } from '../dims/G.mjs';
import { asSOperator } from '../dims/S.mjs';
import { asPOperator } from '../dims/P.mjs';
import { asCOperator } from '../dims/C.mjs';
import { asLOperator } from '../dims/L.mjs';
import { asOOperator } from '../dims/O.mjs';
import { asIOperator } from '../dims/I.mjs';
import { asEOperator } from '../dims/E.mjs';
import { asTOperator, projectEulerFromEvents, projectLagrangeFromEvents, verifyETConservation } from '../dims/T.mjs';
import { createLearningSpace, proposeSkillChunk, recallApplicableSkills, recallCounterexamples, revokeLearnedSkill } from './learning.mjs';
import { ingestLocalRepo, scanRepoShishan } from './ingest.mjs';
import { evaluateRoute as evaluateRoutePure, evaluateLocalImpact, projectUi, runRetractExperiment, codec, senseSignals,
  createRouteFeedback } from './facade_helpers.mjs';
import { stageAndApplyFileEffect, recoverPendingEffects } from './outbox_recovery.mjs';
import { recordFailedAction, isActionBlockedByPriorFailure, clearFailedAction } from './outbox_recovery.mjs';
import { createMetronome } from './metronome.mjs';
import { introspectBeforeAction, computeThreeChannelResidual, enforceReplan, governanceTraceToTrajectory } from './behavior.mjs';
import { createInstitutionHub } from './institution_hub.mjs';
import { createInstitutionOps, measureExploreFreedom } from './facade_institution.mjs';
import { assertNotEsbLocked } from './legitimacy.mjs';
import { createQuarantine } from './quarantine.mjs';
import { inspectSelfCapabilities, evaluateCapabilityRequest, overlayIndexQuery } from './self_cognition.mjs';
const ALLOWED_GATE = ['read', 'local_write'];
const makeOperators = () => [
  asSOperator(), asCOperator(), asGOperator(), asPOperator(), asOOperator(), asLOperator(), asIOperator(), asEOperator(), asTOperator(),
];
export function createRuntimeFacade({ dataDir, keyConfig, repoRoot = path.resolve(import.meta.dirname, '..') } = {}) {
  const journal = openJournal(path.join(dataDir, 'newtype_v3.sqlite'));
  const rawStore = createRawStore();
  const policy = createGatePolicy({ allowedCapabilities: ALLOWED_GATE, taboos: ['rm_rf'], maxReversibility: 'R2' });
  const metronome = createMetronome({ exec: (sql) => journal.db.exec(sql), run: (sql, p = []) => journal.db.prepare(sql).run(...p),
    all: (sql, p = []) => journal.db.prepare(sql).all(...p) });
  const learning = createLearningSpace({ keyConfig, db: journal.db }); const projects = new Map();
  const mandate = createMandateAuthority({ secret: crypto.randomBytes(32) });
  const sealChannel = openSealChannel(path.join(dataDir, 'audit.seals.jsonl'));
  const inst = createInstitutionHub({ dataDir, db: journal.db });
  const quarantine = createQuarantine({ dataDir });
  const esbGuard = (fn) => (...args) => {
    const esb = assertNotEsbLocked(dataDir);
    return esb.ok ? fn(...args) : esb;
  };
  const guardedProjectUi = esbGuard(projectUi);
  let closed = false; const projectOf = (projectId, subjectId, goal) => {
    let p = projects.get(projectId);
    if (!p) {
      const loaded = loadProjectState(journal, projectId);
      const persisted = loaded.revision > 0;
      const rootGoal = persisted && loaded.state.rootGoal ? loaded.state.rootGoal : goal;
      const entities = persisted ? { ...(loaded.state.worldState || {}) } : {};
      const world = addLayer(createWorld({ projectId, subjectId }), { layerId: 'main', kind: 'fact', entities });
      p = { world, tree: createFractalTree({ rootGoal, gate: ALLOWED_GATE }), dag: createEvidenceDag() };
      projects.set(projectId, p);
    }
    return p;
  };
  const operators = makeOperators();
  const routeFeedback = createRouteFeedback(journal.db); const evaluateRoute = (opts) => evaluateRoutePure(routeFeedback.merge(opts));
  const evaluateGate = (action) => {
    const tok = typeof action?.confirmToken === 'string' ? action.confirmToken.trim() : '';
    const usedTokens = new Set(tok && isConfirmTokenUsed(journal, tok) ? [tok] : []);
    return evaluateHardGate(policy, action, { usedTokens });
  };
  const buildDeps = (p, sensed, authorizedWriteKeys) => ({
    authorizedWriteKeys,
    journal, rawStore, world: p.world, tree: p.tree, dag: p.dag, codec, serverAllowedGate: ALLOWED_GATE,
    outboundPolicy: { forbiddenKeys: ['secretToken'] },
    providers: Object.fromEntries(operators.map((o) => [o.dimension, [{
      capabilityId: o.id, metricKind: 'IG', rawValue: sensed.signals.rawValue, unit: 'bit', evidenceRef: 'raw_input',
      servesRootGoal: true, metrics: { P: sensed.signals.P, C: sensed.signals.C },
    }]])),
    zoomBudget: { strictDataOnly: true },
    operators,
    openResiduals: sensed.openResiduals,
    issuePermit: mandate.signPermit,
    verifyPermit: mandate.verifyPermit,
    sealChannel,
    hardGateEvaluator: evaluateGate,
  });
  const trajectoryOf = (projectId) => governanceTraceToTrajectory(metronome.getGovernanceTrace(projectId));
  const introspect = (projectId, goal) => introspectBeforeAction({ proposedAction: goal, trajectory: trajectoryOf(projectId) });
  const { runInstitutionTour, arbitrateGoalChange: arbitrate, beforeRunCommit, afterRunCommit, ...livingOps } =
    createInstitutionOps({ inst, journal, projects, projectOf, gate: ALLOWED_GATE, learning });
  function runTask(input) {
    const esb = assertNotEsbLocked(dataDir);
    if (!esb.ok) return esb;
    if (typeof input?.projectId !== 'string' || !input.projectId.trim()) return { ok: false, code: 'EMPTY_PROJECT_ID' };
    if (typeof input?.goal !== 'string' || !input.goal.trim()) return { ok: false, code: 'EMPTY_GOAL_FORBIDDEN' };
    const { projectId, subjectId, receiptId, branchId, goal, action, lensPatch, residualAdd, residualResolve } = input;
    if (closed) return { ok: false, code: 'FACADE_CLOSED' };
    if (quarantine.isExiled(projectId) || quarantine.isExiled('commit')) return { ok: false, code: 'EXILED_IN_QUARANTINE' };
    if (inst.isNodeRetired('commit')) return { ok: false, code: 'NODE_RETIRED' };
    const capable = inst.checkNodeCapability('commit', action);
    if (!capable.ok) return capable;
    if (inst.isBlockedByYellowBoard(input.projectId)) return { ok: false, code: 'BLOCKED_BY_YELLOW_BOARD' };
    if (!projectId || !subjectId || !goal) return { ok: false, code: 'INVALID_TASK', message: 'projectId, subjectId, goal required' };
    if (input.mode === 'explore') {
      // Explore is a pure L3 verdict: no project state, no journal write, no token consumption, no scorecard or co-liability charge.
      // Authoritative state is sampled before and after, so zero side effects is proven from the journal rather than self-reported.
      const countTokens = () => journal.db.prepare('SELECT COUNT(*) AS c FROM used_confirm_tokens').get().c;
      const revisionBefore = loadProjectState(journal, projectId).revision; const tokensBefore = countTokens();
      const gateResult = action ? evaluateGate(action) : { allow: true, code: 'OK', violations: [], reversibility: null };
      const introspection = introspect(projectId, goal);
      const revisionAfter = loadProjectState(journal, projectId).revision; const tokensAfter = countTokens();
      const provedZeroSideEffects = revisionBefore === revisionAfter && tokensBefore === tokensAfter;
      const exploreProof = { revisionBefore, revisionAfter, tokensBefore, tokensAfter, provedZeroSideEffects };
      const exploreFreedomMetrics = measureExploreFreedom({ candidates: input.exploreCandidates,
        reachableCells: input.reachableCells ?? null, prematureCommitCount: 0 });
      const resistances = livingOps.readBranchResistances(projectId); const activeBranches = livingOps.listProjectBranches(projectId);
      return { ok: gateResult.allow, mode: 'explore', gateVerdict: gateResult, introspection, committed: false, exploreProof,
        recalledSkills: recallApplicableSkills(learning, goal, { boundary: action?.capability ?? null }),
        overlayRecall: Array.isArray(input.overlayConditions)
          ? overlayIndexQuery(learning, input.overlayConditions, { mode: input.overlayMode ?? 'lookup' }) : null,
        counterexamples: recallCounterexamples(learning, goal, { boundary: action?.capability ?? null }),
        routePlan: evaluateRoute({ viewpoint: input.viewpoint ?? 'understand', activeBranches, resistances,
          impactByRoute: input.impactByRoute ?? null }), resistances, exploreFreedomMetrics };
    }
    const pre = beforeRunCommit({ projectId, subjectId, goal, action, commitmentSlip: input.commitmentSlip,
      observedLoss: input.observedLoss, repeatErrors: input.repeatErrors, consecutiveClean: input.consecutiveClean });
    if (!pre.ok) return pre;
    const actionKey = `${action?.capability ?? 'read'}:${action?.target ?? goal ?? ''}`;
    if (isActionBlockedByPriorFailure(journal, { projectId, actionKey, evidenceRef: input.evidenceRef }))
      return { ok: false, failedStage: 'behavior', code: 'STALE_FAILED_ACTION_RETRY' };
    const p = projectOf(projectId, subjectId, goal); const { revision, state } = loadProjectState(journal, projectId);
    const openResiduals = Array.isArray(state.openResiduals) ? state.openResiduals : [];
    const introspection = introspect(projectId, goal);
    if (introspection.intervened === true && input.prevAction) {
      const replan = enforceReplan({
        advisedAction: introspection.nextAction, prevAction: input.prevAction, nextAction: input.action?.target ?? input.goal,
      });
      if (!replan.ok) return replan;
    }
    const extra = introspection.intervened ? ['introspect:gather_evidence'] : [];
    const adds = [...(Array.isArray(residualAdd) ? residualAdd : []), ...extra];
    const sensed = { openResiduals, signals: senseSignals(revision, openResiduals.length) };
    const task = { receiptId, branchId, goal, action, lensPatch, residualAdd: adds.length ? adds : residualAdd, residualResolve,
      ...(input.requiredEvidenceId ? { requiredEvidenceId: input.requiredEvidenceId } : {}) };
    const raw = JSON.stringify(task);
    // Write domain is decided server-side (explicit caller grant, else this task's declared patch keys); kernel never self-grants.
    const writeKeys = Array.isArray(input.authorizedWriteKeys) ? input.authorizedWriteKeys
      : Object.keys(lensPatch && typeof lensPatch === 'object' && !Array.isArray(lensPatch) ? lensPatch : {});
    // External effect first: a failed file effect must never let the ledger and world advance.
    if (input.requiredEvidenceId && !p.dag.nodes.get(input.requiredEvidenceId)?.active)
      return { ok: false, failedStage: 'evidence', code: 'EVIDENCE_PREMISE_INACTIVE' };
    if (input.fileEffect && !evaluateGate(action).allow) return { ok: false, failedStage: 'gate', code: 'GATE_DENIED' };
    const eff = input.fileEffect ? stageAndApplyFileEffect(journal, { ...input.fileEffect, projectId }) : { ok: true };
    if (!eff.ok) {
      recordFailedAction(journal, { projectId, actionKey, code: eff.code, evidenceRef: input.evidenceRef });
      return { ok: false, failedStage: 'external_effect', code: eff.code };
    }
    const res = runPipeline(raw, buildDeps(p, sensed, writeKeys));
    if (res.ok) {
      p.world = res.nextWorld; p.tree = res.nextTree; clearFailedAction(journal, { projectId, actionKey });
      const worldEntities = structuredClone(p.world.layers.find((l) => l.layerId === 'main')?.entities ?? {});
      inst.recordGoodPatch(projectId, { revision: loadProjectState(journal, projectId).revision, lensPatch, goal, worldEntities });
    } else if (res.failedStage !== 'gate' && res.failedStage !== 'boundary') {
      inst.recordFailure('commit', `${projectId}:${res.code ?? 'TASK_FAILED'}`);
    }
    const post = afterRunCommit({ projectId, subjectId, receiptId, goal, action, res, dualEntry: input.dualEntry, openResiduals,
      alternativesBefore: pre.alternativesBefore,
      capabilityVerifications: input.capabilityVerifications, revokedCapabilities: input.revokedCapabilities });
    return { ...res, introspection, fourChannels: post.fourChannels, selfState: post.selfState,
      transferableRules: pre.transferableRules, dualProposition: post.dualProposition };
  }
  function getProjectSnapshot(projectId) {
    const { revision, state, fromSnapshot, replayedEvents } = loadProjectState(journal, projectId);
    const events = listProjectEvents(journal, projectId);
    const euler = projectEulerFromEvents(events);
    const lagrange = projectLagrangeFromEvents(events);
    return {projectId,revision,state,fromSnapshot,replayedEvents,euler,lagrange,etConservation:verifyETConservation(euler,lagrange,events)};
  }
  // L2 three-channel residual vector from the project's real open residuals and self-cognition report. Never averaged.
  function getResidualVector(projectId) {
    const { state } = loadProjectState(journal, projectId); const caps = inspectSelfCapabilities(repoRoot);
    return computeThreeChannelResidual({ referenceRootGoal: state.rootGoal,
      obligationsB: Array.isArray(state.openResiduals) ? state.openResiduals : [], provenP: [],
      claimedCapabilities: caps.capabilities.map((c) => c.id), verifiedCapabilities: caps.verifiedCapabilityIds });
  }
  return {
    ...livingOps,
    runTask,
    evaluateGate, getResidualVector,
    verifyAuditSeals: () => sealChannel.verifySealedLog(),
    getProjectSnapshot,
    ingestRepo: (rootDir, opts) => ingestLocalRepo(rootDir, opts),
    scanRepoShishan: (rootDir, opts) => scanRepoShishan(rootDir, opts),
    evaluateRoute, recordRouteOutcome: (outcome) => routeFeedback.record(outcome),
    projectUi: (input) => (input?.execute === true ? guardedProjectUi : projectUi)(input, {runTask,getProjectSnapshot,getResidualVector}),
    observeProxyExchange: (opts) => metronome.recordProxyObservation(opts ?? {}),
    getGovernanceTrace: (projectId) => metronome.getGovernanceTrace(projectId),
    evaluateLocalImpact,
    stageFileEffect: esbGuard((opts) => stageAndApplyFileEffect(journal, opts)),
    recoverEffects: () => recoverPendingEffects(journal),
    proposeSkill: esbGuard((cand, opts) => proposeSkillChunk(learning, cand, opts)),
    recallSkills: (trigger) => recallApplicableSkills(learning, trigger),
    revokeSkill: esbGuard((skillId, opts) => revokeLearnedSkill(learning, skillId, opts)),
    runRetractExperiment,
    runInstitutionTour: esbGuard(runInstitutionTour),
    arbitrateGoalChange: esbGuard(arbitrate),
    getScorecardBoard: () => inst.getScorecardBoard(),
    getTreasurySummary: (pid) => inst.getTreasurySummary(pid),
    getSentinelStatus: () => inst.getSentinelStatus(),
    isYellowListed: (projectId) => inst.isBlockedByYellowBoard(projectId),
    getSelfCapabilities: () => inspectSelfCapabilities(repoRoot),
    checkCapabilityRequest: (req) => evaluateCapabilityRequest(inspectSelfCapabilities(repoRoot), req ?? {}),
    learningStatus: () => ({ skills: learning.skills.size, triggers: learning.byTrigger.size, keyActive: Boolean(keyConfig?.activeKeyId) }),
    close() { if (closed) return; closed = true; journal.close(); },
  };
}
