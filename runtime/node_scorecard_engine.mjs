// runtime/node_scorecard_engine.mjs - 11-organ scorecard: limit/emit/recheck ledgers, joint liability, quota demotion.
import fs from 'node:fs';
import path from 'node:path';

export const ORGAN_NODES = Object.freeze([
  'forwarder', 'metronome', 'guard_rails', 'commit', 'outbox', 'facade', 'bridge', 'cua_bridge', 'mcp', 'wish', 'learning',
]);

const DEGRADE_AT = 3;
const RETIRE_AT = 6;

export function createNodeScorecard({ dataDir, now = () => Date.now() }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'scorecard.jsonl');
  const rows = [];
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line));
      } catch (err) {
        if (err instanceof SyntaxError) throw new Error('SCORECARD_STORE_CORRUPT: ' + err.message);
        throw err;
      }
    }
  }

  function append(row) {
    const full = { ...row, ts: now() };
    fs.appendFileSync(file, `${JSON.stringify(full)}\n`);
    rows.push(full);
    return full;
  }

  const issueLimit = ({ nodeId, metric, limit, deadlineMs }) => append({ ledger: 'limit', nodeId, metric, limit, deadlineMs });

  function emit({ nodeId, metric, value = 1, upstreamNodeId = null, upstreamBlocked = true }) {
    append({ ledger: 'emit', nodeId, metric, value });
    // Joint liability: a failure that the upstream node should have blocked is charged to the upstream node.
    if (metric === 'failure' && upstreamNodeId && upstreamBlocked === false) {
      append({ ledger: 'emit', nodeId: upstreamNodeId, metric: 'missed_block', value, causedBy: nodeId });
    }
  }

  const recheck = ({ nodeId, metric, pass }) => append({ ledger: 'recheck', nodeId, metric, pass: Boolean(pass) });

  function checkOverdue() {
    const out = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.ledger !== 'limit' || now() <= r.deadlineMs) continue;
      // Only a recheck issued AFTER this specific limit entry can satisfy it (prevents historical recheck masking new limits).
      let satisfied = false;
      for (let j = i + 1; j < rows.length; j++) {
        if (rows[j].ledger === 'recheck' && rows[j].nodeId === r.nodeId && rows[j].metric === r.metric) {
          satisfied = true;
          break;
        }
      }
      if (!satisfied) out.push({ nodeId: r.nodeId, metric: r.metric, overdue: true, deadlineMs: r.deadlineMs });
    }
    return out;
  }

  function board(nodeId) {
    const sum = (metric) => rows
      .filter((r) => r.ledger === 'emit' && r.nodeId === nodeId && r.metric === metric)
      .reduce((a, r) => a + r.value, 0);
    const successes = sum('success');
    const failures = sum('failure');
    const missedBlocks = sum('missed_block');
    let status = 'ACTIVE';
    let quotaMultiplier = 1.0;
    if (failures >= RETIRE_AT) {
      status = 'RETIRED';
      quotaMultiplier = 0;
    } else if (failures >= DEGRADE_AT) {
      status = 'DEGRADED';
      quotaMultiplier = 0.5;
    }
    return { nodeId, successes, failures, missedBlocks, score: successes - failures - missedBlocks, status, quotaMultiplier };
  }

  const boardAll = () => Object.fromEntries(ORGAN_NODES.map((id) => [id, board(id)]));

  const STATUS_RANK = { ACTIVE: 2, DEGRADED: 1, RETIRED: 0 };
  const rank = (status) => STATUS_RANK[status] ?? 0;

  function compareNodes(aId, bId) {
    const a = board(aId);
    const b = board(bId);
    const winner = a.score !== b.score ? (a.score > b.score ? aId : bId)
      : (rank(a.status) !== rank(b.status) ? (rank(a.status) > rank(b.status) ? aId : bId) : null);
    return {
      winner,
      authority: 'node_scorecard_engine',
      scores: { [aId]: a.score, [bId]: b.score },
      statuses: { [aId]: a.status, [bId]: b.status },
    };
  }

  return { issueLimit, emit, recheck, checkOverdue, board, boardAll, compareNodes };
}

// B3 co-liability propagation: source 1.0, direct parent 0.3, direct neighbors 0.1, cycle-safe.
export function propagateCoLiability({ graph = {}, sourceNode, basePenalty = 1 } = {}) {
  const penalties = { [sourceNode]: basePenalty };
  const visited = new Set([sourceNode]);
  const node = graph[sourceNode] ?? {};
  const assign = (id, factor) => {
    if (typeof id !== 'string' || visited.has(id)) return;
    visited.add(id);
    penalties[id] = factor * basePenalty;
  };
  assign(node.parent, 0.3);
  for (const n of Array.isArray(node.neighbors) ? node.neighbors : []) assign(n, 0.1);
  return penalties;
}

// C5 cumulative overreach detection: repeated edge-of-budget actions freeze the body.
export function createOverreachAccumulator({ threshold = 3, edgeRatio = 0.9, yellowBoard = null } = {}) {
  const counts = new Map();
  function record(bodyId, { ratio = 0 } = {}) {
    let count = counts.get(bodyId) ?? 0;
    if (ratio >= edgeRatio) {
      count += 1;
      counts.set(bodyId, count);
    }
    if (count < threshold) return { count, frozen: false };
    if (ratio >= edgeRatio && count === threshold) {
      yellowBoard?.publish({ kind: 'OVERREACH_FREEZE', bodyId, reason: 'cumulative_overreach' });
    }
    return { count, frozen: true };
  }
  return { record };
}

// 4th ledger: read-only cross-ledger recompute of pulse, appeal and nine-step books.
export function createInstitutionScorecard({ dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'scorecard_ledger.jsonl');
  const readRows = (name, tag) => {
    const f = path.join(dataDir, name);
    if (!fs.existsSync(f)) return [];
    const rows = [];
    for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line));
      } catch (err) {
        throw new Error(`${tag}_CORRUPT: ${err.message}`);
      }
    }
    return rows;
  };
  const records = readRows('scorecard_ledger.jsonl', 'SCORECARD_LEDGER');

  function recompute({ recomputedBy }) {
    if (!recomputedBy) return { ok: false, code: 'RECOMPUTER_REQUIRED' };
    const summary = {
      missedPulses: readRows('pulse_ledger.jsonl', 'PULSE_LEDGER').filter((r) => r.type === 'missed').length,
      overturnedVetoes: readRows('appeal_ledger.jsonl', 'APPEAL_LEDGER').filter((r) => r.verdict === 'OVERTURN').length,
      completedSteps: readRows('nine_step_ledger.jsonl', 'NINE_STEP_LEDGER').length,
    };
    const record = { recomputedBy, summary, at: Date.now() };
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
    records.push(record);
    return { ok: true, summary };
  }

  return { recompute, list: () => records.map((r) => ({ ...r })) };
}
