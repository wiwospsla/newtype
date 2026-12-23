// runtime/institution_hub.mjs - thin aggregate of granary, yellow board, tour inspector and legitimacy chain.
import crypto from 'node:crypto';
import { createGranary } from './granary.mjs';
import { createYellowBoard } from './yellow_board.mjs';
import { createLegitimacyChain } from './legitimacy.mjs';
import { inspectTopology } from './topology_tour_inspector.mjs';
import { createNodeScorecard, propagateCoLiability } from './node_scorecard_engine.mjs';
import { createTreasury } from './treasury.mjs';
import { createInvariantSentinel } from './invariant_sentinel.mjs';

const shaOf = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

export function createInstitutionHub({ dataDir, db = null }) {
  const granary = createGranary({ dataDir });
  const yellowBoard = createYellowBoard({ dataDir, db });
  const scorecard = createNodeScorecard({ dataDir });
  const legitimacy = createLegitimacyChain({ dataDir, yellowBoard, scorecard });

  const treasury = createTreasury({ dataDir });
  const sentinel = createInvariantSentinel({ yellowBoard });
  sentinel.registerProbe({ nodeId: 'commit', name: 'commit_latency', maxMs: 5000, expectOk: true });
  sentinel.heartbeat('commit');

  function recordGoodPatch(bodyId, payload, { durationMs = 1, bytesWritten = 0 } = {}) {
    const stored = granary.store({ bodyId, kind: 'patch', payload });
    scorecard.emit({ nodeId: 'commit', metric: 'success' });
    sentinel.observe({ nodeId: 'commit', bodyId, ok: true, durationMs });
    sentinel.heartbeat('commit');
    treasury.record({
      projectId: bodyId, nodeId: 'commit', calls: 1, durationMs, bytesWritten: bytesWritten || JSON.stringify(payload).length,
    });
    return stored;
  }

  // B3 main-chain link: a failed task charges the source node in full, its parent 0.3 and neighbors 0.1 on the scorecard.
  const CO_GRAPH = { commit: { parent: 'facade', neighbors: ['outbox'] } };
  function recordFailure(sourceNode = 'commit', eventId = 'task_failed') {
    const penalties = propagateCoLiability({ graph: CO_GRAPH, sourceNode, basePenalty: 1, eventId });
    for (const [nodeId, value] of Object.entries(penalties)) scorecard.emit({ nodeId, metric: 'failure', value });
    return penalties;
  }

  // A body is blocked while its latest verdict on the yellow board is PASS_FAIL or abdicated (RECOVERED lifts it).
  function isBlockedByYellowBoard(bodyId) {
    const verdicts = yellowBoard.query({ bodyId }).filter((r) => ['PASS_FAIL', 'abdicated', 'RECOVERED'].includes(r.kind));
    const last = verdicts[verdicts.length - 1];
    return Boolean(last) && last.kind !== 'RECOVERED';
  }

  const clearYellowBoardForRecovery = (bodyId) => yellowBoard.publish({ kind: 'RECOVERED', bodyId, reason: 'granary_recovery_applied' });

  // applyToWorld(bodyId, payload) must really rebuild the runtime world; quarantine lifts only if it returns true.
  function runTourAndRecover({ bodyId, spaces, operators, sections, candidatesByNode, applyToWorld }) {
    const tour = inspectTopology({ spaces, operators, sections, candidatesByNode });
    if (!tour.red) return { ok: true, tour, yellowListed: yellowBoard.isListed(bodyId), recovery: null };
    yellowBoard.publish({ kind: 'PASS_FAIL', bodyId, reason: `tour_red dead=${tour.dead.join(',')}` });
    const drawn = granary.draw(bodyId);
    let recovery = { ok: false, code: drawn.code ?? 'GRANARY_EMPTY', appliedToWorld: false };
    if (drawn.ok && typeof applyToWorld === 'function') {
      const applied = applyToWorld(bodyId, drawn.entry.payload) === true;
      recovery = applied
        ? { ok: true, restoredPayload: drawn.entry.payload, appliedToWorld: true }
        : { ok: false, code: 'WORLD_RESTORE_FAILED', appliedToWorld: false };
      if (applied) clearYellowBoardForRecovery(bodyId);
    }
    return { ok: true, tour, yellowListed: yellowBoard.isListed(bodyId), recovery };
  }

  // Server-side seal of the committed state: project, goal, latest committed revision and its reduced state.
  const stateSealOf = (projectId, goal, revision, state) => shaOf(JSON.stringify([projectId, goal, revision, state]));

  // fromPostSha is computed by the caller's server side (stateSealOf); toPreSha is the independently supplied expectedFromSha.
  function arbitrateGoalChange({
    projectId, oldGoal, newGoal, deltaRationale, humanApproved = false, fromPostSha, expectedFromSha, onApproved,
  }) {
    const reg = legitimacy.checkRegencyAction('CHANGE_ROOT_GOAL');
    if (!reg.ok) return reg;
    if (humanApproved !== true) return { ok: false, code: 'HUMAN_APPROVAL_REQUIRED' };
    if (typeof deltaRationale !== 'string' || !deltaRationale.trim()) return { ok: false, code: 'MISSING_RATIONALE' };
    if (typeof newGoal !== 'string' || !newGoal.trim()) return { ok: false, code: 'EMPTY_GOAL_FORBIDDEN' };
    const r = legitimacy.abdicate({
      fromBodyId: `${projectId}:${oldGoal}`, toBodyId: `${projectId}:${newGoal}`,
      fromPostSha, toPreSha: expectedFromSha, reason: deltaRationale,
    });
    if (!r.ok) return r;
    onApproved?.(newGoal);
    return { ok: true, fromGoal: oldGoal, toGoal: newGoal, seq: r.seq };
  }

  // B3 scorecard demotion link: RETIRED nodes are refused; DEGRADED nodes may only perform R0 actions.
  function checkNodeCapability(nodeId, action) {
    const status = scorecard.board(nodeId).status;
    if (status === 'RETIRED') return { ok: false, code: 'NODE_RETIRED' };
    if (status === 'DEGRADED' && action?.reversibility && action.reversibility !== 'R0') {
      return { ok: false, code: 'SCORECARD_DEMOTED_CAPABILITY' };
    }
    return { ok: true };
  }

  return {
    checkNodeCapability, recordGoodPatch, recordFailure, runTourAndRecover, arbitrateGoalChange, isBlockedByYellowBoard,
    clearYellowBoardForRecovery, stateSealOf,
    isNodeRetired: (nodeId) => scorecard.board(nodeId).status === 'RETIRED',
    getSentinelStatus: () => sentinel.checkHeartbeats(),
    getScorecardBoard: () => scorecard.boardAll(),
    getTreasurySummary: (pid) => treasury.summary(pid),
    sentinel, granary, yellowBoard, legitimacy,
  };
}
