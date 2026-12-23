// runtime/facade_institution.mjs - institution tour and goal arbitration commands split out of facade.mjs.
import { loadProjectState, listProjectEvents, recordDualEntryPosting, resolveSuspensePosting, queryDualEntrySummary,
  compactProjectSnapshot, verifyFullEventChain } from '../kernel/journal.mjs';
import { createWorld, addLayer } from '../kernel/world.mjs';
import { createFractalTree, revokeBranch, listActiveBranches, postResistance, readResistances } from '../kernel/fractal_tree.mjs';
import { assayFreedomState } from '../kernel/contract.mjs';
import { reorganizeSelfHoldingState, createCommitmentSlip, createSelfState, recordFirstPersonStep, evaluateFourChannels,
  evaluateDualProposition, enforceMinimalSufficientDomain } from './behavior.mjs';
import { evaluateCouplingGate, recordCalibrationAttribution } from './institution_pulse.mjs';
import { distillCandidateRule, consolidateAndPrune, recallTransferableRules, syncPrecedentRefs, recallSharedRefs } from './learning.mjs';
import { createGrowthLedgerView, buildProcessStack, diagnoseIntentShishan, createFacetStoreV2, runRcaGate,
  evaluateMaturitySnapshot, getModeStatus, evaluateModeStep, getLifecycleCheck, createStateSpaceStore,
  createSteerStore, createMemoryVaultStore, verifyAdapterContract, createThinkingCollapseStore, loadCompanyMapProjection,
  buildSpatialThinkingMap, buildSupervisorBrief, recordScopedFeedback, retractEvidenceAndCascade,
  dispatchExtendedRoute, buildEgoSelfDirective, recordLiveFlowEvent,
  createAttentionStackStore, detectBaselineDrift } from './self_cognition.mjs';

const NO_LEARNING = 'NO_LEARNING';
const COUPLING_GATE = 'coupling_gate';
const COUPLING_GATE_RED = 'COUPLING_GATE_RED';
const RED = 'RED';
const FAILED = 'FAILED';
const isText = (v) => typeof v === 'string' && v.trim() !== '';

// Deduplicated exploration freedom measurement: behavior-cell coverage, evidence gain, premature commits.
export function measureExploreFreedom({ candidates = [], reachableCells = null, prematureCommitCount = 0 } = {}) {
  const keys = new Set();
  const evidenceIds = [];
  const seenEvidence = new Set();
  for (const c of Array.isArray(candidates) ? candidates : []) {
    if (!c || typeof c !== 'object') continue;
    const { mechanism, tool, risk, evidenceId } = c;
    if ([mechanism, tool, risk].every(isText)) keys.add(`${c.mechanism}|${c.tool}|${c.risk}`);
    if (isText(evidenceId) && !seenEvidence.has(evidenceId)) {
      seenEvidence.add(evidenceId);
      evidenceIds.push(evidenceId);
    }
  }
  const occupied = keys.size;
  const ratio = (Number.isInteger(reachableCells) && reachableCells > 0) ? occupied / reachableCells : null;
  return {
    coverage: { occupied, reachable: reachableCells, ratio },
    evidenceGain: { count: evidenceIds.length, evidenceIds },
    prematureCommitCount: Number(prematureCommitCount) || 0,
  };
}

export function createInstitutionOps({ inst, journal, projects, projectOf, gate, learning = null }) {
  const selfStates = new Map();
  const selfStateOf = (projectId, subjectId) => {
    const key = `${projectId}:${subjectId}`;
    if (!selfStates.has(key)) selfStates.set(key, createSelfState(subjectId));
    return selfStates.get(key);
  };
  const growthHistories = new Map();
  const processStacks = new Map();
  journal.db.exec('CREATE TABLE IF NOT EXISTS inst_kv (bucket TEXT, project_id TEXT, payload TEXT NOT NULL, ' +
    'PRIMARY KEY(bucket, project_id))');
  const selKv = journal.db.prepare('SELECT payload FROM inst_kv WHERE bucket = ? AND project_id = ?');
  const putKv = journal.db.prepare('INSERT INTO inst_kv(bucket,project_id,payload) VALUES(?,?,?) ' +
    'ON CONFLICT(bucket,project_id) DO UPDATE SET payload=excluded.payload');
  const loadArr = (map, bucket, pid) => {
    const k = String(pid ?? 'default');
    if (!map.has(k)) {
      const row = selKv.get(bucket, k);
      map.set(k, row ? JSON.parse(row.payload) : []);
    }
    return map.get(k);
  };
  const saveArr = (bucket, pid, arr) => putKv.run(bucket, String(pid ?? 'default'), JSON.stringify(arr));
  const runTx = (fn) => {
    journal.db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); journal.db.exec('COMMIT'); return r; }
    catch (e) { journal.db.exec('ROLLBACK'); throw e; }
  };
  const stackOf = (pid) => loadArr(processStacks, 'stack', pid);
  const pushStackNode = (pid, node) => {
    const arr = stackOf(pid);
    const entry = {
      runId: node.runId ?? 'run_default', stepId: node.stepId ?? ('step_' + (arr.length + 1)),
      parentIds: Array.isArray(node.parentIds) ? node.parentIds : [], intentId: node.intentId ?? '',
      track: node.track ?? 'exec', inputRefs: Array.isArray(node.inputRefs) ? node.inputRefs : [],
      outputRefs: Array.isArray(node.outputRefs) ? node.outputRefs : [],
      evidenceRefs: Array.isArray(node.evidenceRefs) ? node.evidenceRefs : [],
      status: node.status ?? 'ok', shishanType: node.shishanType ?? null, summary: node.summary ?? '', archived: false,
    };
    arr.push(entry);
    if (arr.length > 500) arr.shift();
    saveArr('stack', pid, arr);
    return entry;
  };
  const getProcessStack = (pid, opts = {}) => buildProcessStack(stackOf(pid), { scope: opts.scope ?? 'active' });
  const archiveProcessStep = (pid, stepId) => {
    const hit = stackOf(pid).find((n) => n.stepId === stepId);
    if (!hit) return { ok: false, code: 'STEP_NOT_FOUND' };
    hit.archived = true;
    saveArr('stack', pid, stackOf(pid));
    return { ok: true, stepId, archived: true };
  };
  const recordIntentDiagnosis = (pid, input = {}) => {
    const diagnosis = diagnoseIntentShishan(input);
    const node = pushStackNode(pid, {
      runId: input.runId ?? 'diag_' + Date.now(), intentId: diagnosis.obligation, track: 'evidence',
      inputRefs: [diagnosis.sourceQuote || diagnosis.obligation],
      outputRefs: diagnosis.shishanType ? ['shishan:' + diagnosis.shishanType] : [],
      evidenceRefs: diagnosis.counterexample ? [diagnosis.counterexample] : [],
      status: diagnosis.verdict, shishanType: diagnosis.shishanType, summary: diagnosis.obligation,
    });
    return { ok: true, projectId: String(pid ?? 'default'), diagnosis, stepId: node.stepId };
  };
  // Rebuild the in-memory world layer of a project from a granary backup (lensPatch applied over the saved entity snapshot).
  function applyBackupToWorld(projectId, payload) {
    if (!payload || typeof payload !== 'object') return false;
    let p = projects.get(projectId);
    let subjectId = p?.world.subjectId;
    if (!subjectId) {
      const evs = listProjectEvents(journal, projectId);
      subjectId = evs.length ? evs[evs.length - 1].subject_id : null;
      if (!subjectId) return false;
      p = projectOf(projectId, subjectId, payload.goal);
    }
    const worldEntities = payload.worldEntities && typeof payload.worldEntities === 'object' ? payload.worldEntities : {};
    const entities = { ...worldEntities, ...(payload.lensPatch && typeof payload.lensPatch === 'object' ? payload.lensPatch : {}) };
    p.world = addLayer(createWorld({ projectId, subjectId }), { layerId: 'main', kind: 'fact', entities });
    return true;
  }

  function runInstitutionTour(opts) {
    return inst.runTourAndRecover({ ...(opts ?? {}), applyToWorld: applyBackupToWorld });
  }

  // fromPostSha comes from the journal's latest committed state; the expected seal comes from the caller or the live tree.
  function arbitrateGoalChange(opts) {
    const o = opts ?? {};
    const { projectId } = o;
    if (typeof projectId !== 'string' || !projectId.trim()) return { ok: false, code: 'EMPTY_PROJECT_ID' };
    const { revision, state } = loadProjectState(journal, projectId);
    const live = projects.get(projectId);
    const authoritative = live?.tree.rootGoal ?? (revision > 0 ? state.rootGoal : undefined);
    if (!authoritative) return { ok: false, code: 'UNKNOWN_PROJECT' };
    if (o.oldGoal !== undefined && o.oldGoal !== authoritative) return { ok: false, code: 'SEAL_MISMATCH' };
    const fromPostSha = inst.stateSealOf(projectId, authoritative, revision, state);
    const expectedFromSha = typeof o.expectedFromSha === 'string' ? o.expectedFromSha : fromPostSha;
    return inst.arbitrateGoalChange({
      projectId, oldGoal: authoritative, newGoal: o.newGoal, deltaRationale: o.deltaRationale, humanApproved: o.humanApproved,
      fromPostSha, expectedFromSha,
      onApproved: (newGoal) => {
        const p = live ?? projectOf(projectId, 'arbiter', authoritative);
        p.tree = createFractalTree({ rootGoal: newGoal, gate: gate });
      },
    });
  }

  function postBranchResistance(projectId, entry) {
    const p = projects.get(projectId);
    if (!p) return { ok: false, code: 'UNKNOWN_PROJECT' };
    const r = postResistance(p.tree, entry);
    if (r.ok) p.tree = r.tree;
    return r;
  }

  function readBranchResistances(projectId, opts) {
    const p = projects.get(projectId);
    return p ? readResistances(p.tree, opts) : [];
  }

  function revokeProjectBranch(projectId, branchId, opts) {
    const p = projects.get(projectId);
    if (!p) return { ok: false, code: 'UNKNOWN_PROJECT' };
    const r = revokeBranch(p.tree, branchId, opts);
    if (r.ok) p.tree = r.tree;
    return r;
  }

  function listProjectBranches(projectId) {
    const p = projects.get(projectId);
    return p ? listActiveBranches(p.tree) : [];
  }

  function assayProjectFreedom(projectId, conditions, opts) {
    return assayFreedomState({ stateId: projectId, conditions }, opts);
  }

  function reorganizeProjectFreedom(projectId, conditions, opts) {
    return reorganizeSelfHoldingState({ stateId: projectId, conditions }, opts);
  }

  function beforeRunCommit({ projectId, subjectId, goal, action, commitmentSlip, observedLoss = 0, repeatErrors = 0,
    consecutiveClean = 0 }) {
    let gateSignal = null;
    if (commitmentSlip) {
      gateSignal = evaluateCouplingGate({ slip: commitmentSlip, loss: observedLoss, repeatErrors, consecutiveClean });
      if (!gateSignal.ok || gateSignal.color === RED) {
        recordFirstPersonStep(selfStateOf(projectId, subjectId), {
          stepName: COUPLING_GATE, action, ok: false, statement: '我在承诺单闸门前触发红灯超损', myChoice: '转入校准区复盘而不强行提交',
        });
        return { ok: false, failedStage: COUPLING_GATE, code: gateSignal.ok ? COUPLING_GATE_RED : gateSignal.code, gateSignal };
      }
    }
    const transferableRules = learning ? recallTransferableRules(learning, { boundary: action?.capability ?? null }) : [];
    const hasPrecedentBook = Boolean(learning && inst?.precedentBook);
    if (hasPrecedentBook) syncPrecedentRefs(learning, inst.precedentBook);
    const sharedPrecedentRefs = hasPrecedentBook ? recallSharedRefs(learning) : null;
    const alternativesBefore = listProjectBranches(projectId).map((b) => (typeof b === 'string' ? b : b.id));
    return { ok: true, gateSignal, transferableRules, alternativesBefore, ...(sharedPrecedentRefs ? { sharedPrecedentRefs } : {}) };
  }

  function afterRunCommit({ projectId, subjectId, receiptId, goal, action, res, dualEntry, openResiduals = [],
    alternativesBefore = [], capabilityVerifications = [], revokedCapabilities = [], unlockedPaths = [] }) {
    const selfState = selfStateOf(projectId, subjectId);
    const ok = res?.ok === true;
    const commitReceipt = ok ? {
      kind: 'commit-receipt',
      revision: res?.revision ?? null,
      receiptId: receiptId ?? null,
      status: 'accepted',
    } : null;
    recordFirstPersonStep(selfState, {
      stepName: 'run_commit', action, ok, statement: ok ? '我完成了本次提交' : '我本次提交失败',
      myChoice: ok ? '保持根锚并回读' : '记录失败原因并等待新证据',
    });
    const alternativesAfter = listProjectBranches(projectId).map((b) => (typeof b === 'string' ? b : b.id));
    const isBad = !ok; const rootGoal = projects.get(projectId)?.tree?.rootGoal ?? goal;
    const fourChannels = evaluateFourChannels({
      rootGoal, currentGoal: goal,
      goodFacts: ok ? [receiptId] : [], badFacts: ok ? openResiduals : [res?.code ?? FAILED],
      freedomProof: { selfHolding: ok, availableOptions: alternativesAfter.length, canRefuse: true },
    });
    const dp = evaluateDualProposition({
      boundary: isBad ? {
        blockedPaths: [String(action?.capability ?? 'action')],
        codes: [String(res?.code ?? res?.failedStage ?? FAILED)],
      } : {},
      growth: ok ? {
        capabilityVerifications,
        revokedCapabilities,
        unlockedPaths: Array.isArray(unlockedPaths) ? unlockedPaths : [],
        compensated: 0,
      } : {},
    });
    const domain = enforceMinimalSufficientDomain({
      rootGoal,
      failedPath: isBad ? String(action?.capability ?? 'action') : null,
      alternativesBefore,
      alternativesAfter,
      rootGoalAfter: rootGoal,
      subjectLowered: false,
    });
    const dualProposition = { ...dp, domain, commitReceipt };
    const dualEntryResult = ok && dualEntry ? recordDualEntryPosting(journal, { projectId, receiptId, ...dualEntry }) : null;
    if (ok && Number.isSafeInteger(res.revision) && res.revision > 0 && res.revision % 50 === 0) {
      compactProjectSnapshot(journal, projectId);
    }
    const pid = String(projectId ?? '');
    runTx(() => {
      const hist = loadArr(growthHistories, 'growth', pid);
      hist.push({ dualProposition });
      if (hist.length > 500) hist.splice(0, hist.length - 500);
      saveArr('growth', pid, hist);
      if (receiptId && stackOf(pid).some((n) => n.stepId === 'commit_' + receiptId)) return;
      pushStackNode(pid, {
        runId: receiptId ?? 'run', stepId: 'commit_' + (receiptId ?? Date.now()), intentId: goal ?? '',
        track: ok ? 'exec' : 'evidence', inputRefs: [String(action?.target ?? goal ?? '')],
        outputRefs: ok ? ['rev:' + (res?.revision ?? receiptId)] : [],
        evidenceRefs: receiptId ? [receiptId] : [], status: ok ? 'ok' : 'violated',
        summary: ok ? '提交成功' : String(res?.code ?? FAILED),
      });
    });
    return { ok: true, selfState, fourChannels, dualEntryResult, dualProposition };
  }

  const api = { ...createFacetStoreV2(journal.db), ...createStateSpaceStore(journal.db), ...createSteerStore(journal.db) };
  const ext = { vault: createMemoryVaultStore, thinking: createThinkingCollapseStore, verifyAdapterContract,
    companyMap: loadCompanyMapProjection, spatialMap: buildSpatialThinkingMap, supervisorBrief: buildSupervisorBrief,
    scopedFeedback: recordScopedFeedback, dispatchExtendedRoute, buildEgoSelfDirective, recordLiveFlowEvent, attentionStack:
      createAttentionStackStore, detectBaselineDrift, retractEvidenceAndCascade: (pid, tid, rsn) =>
        retractEvidenceAndCascade({ projects, learning }, pid, tid, rsn) };
  const getGrowthLedger = (projectId) => createGrowthLedgerView(loadArr(growthHistories, 'growth', String(projectId ?? '')));

  return {
    runInstitutionTour, arbitrateGoalChange, postBranchResistance, readBranchResistances,
    revokeProjectBranch, listProjectBranches, assayProjectFreedom, reorganizeProjectFreedom,
    evaluateDualProposition, enforceMinimalSufficientDomain, issueCommitmentSlip: createCommitmentSlip,
    evaluateCouplingGate, recordCalibrationAttribution,
    recordDualEntry: (opts) => recordDualEntryPosting(journal, opts),
    resolveSuspense: (opts) => resolveSuspensePosting(journal, opts),
    getDualEntrySummary: (projectId) => queryDualEntrySummary(journal, projectId),
    compactWorldSnapshot: (projectId) => compactProjectSnapshot(journal, projectId),
    verifyWorldChain: (projectId) => verifyFullEventChain(journal, projectId),
    beforeRunCommit, afterRunCommit,
    distillRule: (opts) => (learning ? distillCandidateRule(learning, opts) : { ok: false, code: NO_LEARNING }),
    runSelfCheckConsolidate: (opts) => (learning ? consolidateAndPrune(learning, opts) : { ok: false, code: NO_LEARNING }),
    recallTransferableRules: (opts) => (learning ? recallTransferableRules(learning, opts) : []),
    syncPrecedentRefs: (opts) => (learning && inst?.precedentBook
      ? syncPrecedentRefs(learning, inst.precedentBook, opts) : { ok: false, code: NO_LEARNING }),
    recallSharedRefs: (opts) => (learning ? recallSharedRefs(learning, opts)
      : { category: '*', precedentIds: [], evidenceRefs: [], counterexampleRefs: [], overturnedCases: [] }),
    getGrowthLedger, getProcessStack, archiveProcessStep, recordIntentDiagnosis,
    evaluateMaturitySnapshot, getModeStatus, evaluateModeStep, getLifecycleCheck, ...api, thinkingExt: ext }; }
