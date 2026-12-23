// runtime/invariant_sentinel.mjs - every "ought" has a probe: silent when healthy, loud on violation, self-checks via heartbeat.
import crypto from 'node:crypto';

export function createInvariantSentinel({ yellowBoard = null, now = () => Date.now(), heartbeatTimeoutMs = 30000 } = {}) {
  const probes = new Map();
  const registerProbe = ({ nodeId, name, maxMs = 5000, expectOk = true }) =>
    probes.set(nodeId, { nodeId, name, maxMs, expectOk, lastBeat: now() });
  function observe({ nodeId, bodyId, ok, durationMs = 0 }) {
    const p = probes.get(nodeId);
    if (!p) return { anomaly: false };
    const failed = p.expectOk && !ok, slow = durationMs > p.maxMs;
    if (!failed && !slow) return { anomaly: false };
    const code = failed ? 'INVARIANT_FAILED' : 'LATENCY_EXCEEDED';
    yellowBoard?.publish({ kind: 'SENTINEL_ANOMALY', bodyId, reason: `${code} node=${nodeId} probe=${p.name} durationMs=${durationMs}` });
    return { anomaly: true, code, nodeId, bodyId };
  }
  function heartbeat(nodeId) {
    const p = probes.get(nodeId);
    if (!p) return { ok: false, code: 'PROBE_NOT_REGISTERED' };
    p.lastBeat = now();
    return { ok: true };
  }
  function checkHeartbeats() {
    const lostNodes = [...probes.values()].filter((p) => now() - p.lastBeat > heartbeatTimeoutMs).map((p) => p.nodeId);
    return lostNodes.length ? { ok: false, code: 'SENTINEL_HEARTBEAT_LOST', lostNodes } : { ok: true, lostNodes };
  }
  return { registerProbe, observe, heartbeat, checkHeartbeats };
}

export function createFacetLedgerV2() {
  return { seq: 0, tokenSeq: 0, facets: {}, events: [], resourceLocks: {}, seenDecisions: {} };
}

const hash = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = (ledger, code) => ({ ok: false, code, ledger });
const lookup = (map, key) => Object.hasOwn(map, key) ? map[key] : undefined;
const put = (map, key, value) => Object.defineProperty(map, key, {
  value, enumerable: true, configurable: true, writable: true
});

function cloneLedger(ledger) {
  return {
    ...ledger, facets: { ...ledger.facets }, events: [...ledger.events],
    resourceLocks: { ...ledger.resourceLocks }, seenDecisions: { ...ledger.seenDecisions }
  };
}

function hasCycle(allMap) {
  const visiting = new Set(), done = new Set();
  function visit(id) {
    if (visiting.has(id)) return true;
    if (done.has(id)) return false;
    visiting.add(id);
    if ((lookup(allMap, id)?.dependsOn || []).some(visit)) return true;
    visiting.delete(id);
    done.add(id);
    return false;
  }
  return Object.keys(allMap).some(visit);
}

function depsVerified(facets, list) {
  return (list || []).every((d) => facets[d]?.state === 'verified');
}

function allowedTransitions(facet, facets) {
  if (facet.state === 'verified' || facet.state === 'cancelled') return [];
  const actions = [];
  if (facet.state === 'ready' && depsVerified(facets, facet.dependsOn)) actions.push('claim');
  if (facet.state === 'running') actions.push('handoff');
  if (facet.state === 'offered') actions.push('accept');
  if (facet.state === 'accepted') actions.push('verify');
  return [...actions, 'cancel'];
}

export function splitFacetsV2(ledger, { intentId = '', facets = [] } = {}) {
  const known = new Set([...Object.keys(ledger.facets), ...facets.map((f) => f.facetId)]);
  const depMap = { ...ledger.facets };
  for (const f of facets) {
    for (const dep of f.dependsOn || []) {
      if (!known.has(dep)) return { ok: false, code: 'DEP_UNKNOWN', dep, ledger };
    }
    put(depMap, f.facetId, { dependsOn: f.dependsOn || [] });
  }
  if (hasCycle(depMap)) return fail(ledger, 'DEP_CYCLE');
  const next = cloneLedger(ledger);
  for (const f of facets) {
    const dependsOn = [...new Set(f.dependsOn || [])];
    put(next.facets, f.facetId, {
      facetId: f.facetId, intentId, writeSet: [...new Set(f.writeSet || [])].sort(), dependsOn,
      acceptance: f.acceptance || '', state: depsVerified(depMap, dependsOn) ? 'ready' : 'blocked',
      owner: null, pastOwners: [], receiver: null, leaseUntil: 0, fencingToken: 0, evidenceRef: '', summary: ''
    });
  }
  next.events.push({ seq: ++next.seq, type: 'FACETS_SPLIT', intentId, count: facets.length });
  return { ok: true, ledger: next };
}

function finish(next, task, event) {
  put(next.facets, task.facetId, task);
  next.events.push({ seq: ++next.seq, ...event });
  return { ok: true, ledger: next, task };
}

function release(next, task) {
  for (const key of task.writeSet) {
    if (lookup(next.resourceLocks, key)?.facetId === task.facetId) delete next.resourceLocks[key];
  }
}

export function claimFacetV2(ledger, { facetId, owner, now = 0, leaseMs = 60000 } = {}) {
  const t = lookup(ledger.facets, facetId);
  if (!t) return fail(ledger, 'UNKNOWN_FACET');
  if (!depsVerified(ledger.facets, t.dependsOn)) return fail(ledger, 'DEP_UNMET');
  for (const key of t.writeSet) {
    const lock = lookup(ledger.resourceLocks, key);
    if (lock?.leaseUntil > now && lock.facetId !== facetId) return fail(ledger, 'WRITESET_CONFLICT');
  }
  const next = cloneLedger(ledger);
  const fencingToken = ++next.tokenSeq, leaseUntil = now + leaseMs;
  const pastOwners = [...new Set([...(t.pastOwners || []), owner])];
  for (const key of t.writeSet) put(next.resourceLocks, key, { facetId, owner, leaseUntil, fencingToken });
  const task = { ...t, state: 'running', owner, pastOwners, leaseUntil, fencingToken };
  return finish(next, task, { type: 'TASK_CLAIMED', facetId, owner, fencingToken });
}

export function handoffFacetV2(ledger, {
  facetId, fromOwner, toOwner, fencingToken, evidenceRef = '', summary = ''
} = {}) {
  const t = lookup(ledger.facets, facetId);
  if (!t) return fail(ledger, 'UNKNOWN_FACET');
  const lockStale = t.writeSet.some((k) => lookup(ledger.resourceLocks, k)?.fencingToken !== fencingToken);
  if (fencingToken !== t.fencingToken || lockStale) return fail(ledger, 'STALE_FENCING_TOKEN');
  if (!evidenceRef) return fail(ledger, 'NO_EVIDENCE');
  const next = cloneLedger(ledger);
  release(next, t);
  const task = { ...t, state: 'offered', receiver: toOwner, evidenceRef, summary };
  return finish(next, task, { type: 'TASK_HANDOFF', facetId, fromOwner, toOwner, fencingToken, evidenceRef, summary });
}

export function acceptFacetV2(ledger, { facetId, actor } = {}) {
  const t = lookup(ledger.facets, facetId);
  if (!t) return fail(ledger, 'UNKNOWN_FACET');
  if (t.state !== 'offered') return fail(ledger, 'NOT_OFFERED');
  if (actor !== t.receiver) return fail(ledger, 'NOT_RECEIVER');
  const task = { ...t, state: 'accepted', owner: actor };
  return finish(cloneLedger(ledger), task, { type: 'TASK_ACCEPTED', facetId, actor });
}

export function verifyFacetV2(ledger, { facetId, verifier, evidenceRef = '' } = {}) {
  const t = lookup(ledger.facets, facetId);
  if (!t) return fail(ledger, 'UNKNOWN_FACET');
  if (t.state !== 'accepted') return fail(ledger, 'NOT_ACCEPTED');
  if (!verifier || (t.pastOwners || []).includes(verifier)) return fail(ledger, 'SELF_VERIFY');
  if (!evidenceRef) return fail(ledger, 'NO_EVIDENCE');
  const next = cloneLedger(ledger);
  const task = { ...t, state: 'verified', verifier, evidenceRef };
  put(next.facets, facetId, task);
  for (const f of Object.values(next.facets)) {
    if (f.state === 'blocked' && depsVerified(next.facets, f.dependsOn)) {
      put(next.facets, f.facetId, { ...f, state: 'ready' });
    }
  }
  return finish(next, task, { type: 'TASK_VERIFIED', facetId, verifier, evidenceRef });
}

export function recordUserDecisionV2(ledger, {
  decisionId, facetId, choice = 'cancel', reason = '', actor = 'human'
} = {}) {
  if (!decisionId) return fail(ledger, 'MISSING_DECISION_ID');
  if (lookup(ledger.seenDecisions, decisionId)) return fail(ledger, 'DECISION_REPLAY');
  const t = lookup(ledger.facets, facetId);
  if (!t) return fail(ledger, 'UNKNOWN_FACET');
  const next = cloneLedger(ledger), task = { ...t };
  put(next.seenDecisions, decisionId, { facetId, choice, actor });
  if (choice === 'cancel') {
    task.state = 'cancelled';
    release(next, t);
  } else if (choice === 'reopen') {
    task.state = depsVerified(next.facets, t.dependsOn) ? 'ready' : 'blocked';
  }
  return finish(next, task, { type: 'USER_DECISION', decisionId, facetId, choice, reason, actor });
}

export function projectDualViewV2(ledger, role = 'user') {
  const stackSHA256 = hash(ledger.events), facts = structuredClone(ledger.facets);
  const all = Object.values(facts);
  const items = (state) => all.filter((f) => f.state === state).map((f) => f.facetId);
  const view = role === 'ai' ? {
    openFacets: all.filter((f) => f.state === 'ready' || f.state === 'blocked').map((f) => f.facetId),
    facets: all.map((f) => ({
      facetId: f.facetId, state: f.state, dependsOn: f.dependsOn, writeSet: f.writeSet,
      owner: f.owner, receiver: f.receiver, fencingToken: f.fencingToken,
      allowedTransitions: allowedTransitions(f, ledger.facets)
    })),
    coverageGap: all.filter((f) => f.state !== 'verified' && f.state !== 'cancelled').length
  } : {
    progressSummary: `共 ${all.length} 项任务，已验证 ${items('verified').length} 项，已取消 ${items('cancelled').length} 项。`,
    blockedItems: items('blocked'), awaitingAccept: items('offered'), awaitingDecision: items('awaiting_decision')
  };
  return { role, asOfSeq: ledger.seq, stackSHA256, facts, view };
}

export function verifyDualViewAlignmentV2(ai, user) {
  const sameSha = ai?.asOfSeq === user?.asOfSeq && ai?.stackSHA256 === user?.stackSHA256;
  const factsMatched = Boolean(ai && user) && JSON.stringify(ai.facts) === JSON.stringify(user.facts);
  return sameSha && factsMatched ? { ok: true, stackSHA256: ai.stackSHA256, factsMatched: true }
    : { ok: false, code: 'DUAL_VIEW_DIVERGENCE', factsMatched };
}

export function createFacetStoreV2(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS inst_kv (
    bucket TEXT NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL, PRIMARY KEY (bucket, k)
  )`);
  const columns = db.prepare('PRAGMA table_info(inst_kv)').all().map((c) => c.name);
  const key = ['k', 'key', 'pid', 'project_id'].find((name) => columns.includes(name));
  const value = ['v', 'value', 'payload', 'value_json', 'json', 'v_json'].find((name) => columns.includes(name));
  if (!key || !value) throw new Error('Unsupported inst_kv schema');
  const read = db.prepare(`SELECT "${value}" AS data FROM inst_kv WHERE bucket = 'facets_v2' AND "${key}" = ?`);
  const write = db.prepare(`INSERT INTO inst_kv (bucket, "${key}", "${value}") VALUES ('facets_v2', ?, ?)
    ON CONFLICT(bucket, "${key}") DO UPDATE SET "${value}" = excluded."${value}"`);
  const load = (pid) => {
    const row = read.get(pid);
    return row ? JSON.parse(row.data) : createFacetLedgerV2();
  };
  const bind = (fn) => {
    const apply = (pid, input) => {
      const result = fn(load(pid), input);
      if (result.ok) write.run(pid, JSON.stringify(result.ledger));
      return result;
    };
    return typeof db.transaction === 'function' ? db.transaction(apply) : apply;
  };
  return {
    splitFacets: bind(splitFacetsV2), claimFacet: bind(claimFacetV2), handoffFacet: bind(handoffFacetV2),
    acceptFacet: bind(acceptFacetV2), verifyFacet: bind(verifyFacetV2), decideFacet: bind(recordUserDecisionV2),
    getDualView(pid) {
      const ledger = load(pid);
      const ai = projectDualViewV2(ledger, 'ai'), user = projectDualViewV2(ledger, 'user');
      return { ok: true, projectId: String(pid ?? 'default'), ai, user, alignment: verifyDualViewAlignmentV2(ai, user) };
    },
    runRcaGate
  };
}

export function runRcaGate({ incident, repro, cause, patch, verdict } = {}) {
  const reject = (failedStep, code) => ({ ok: false, failedStep, code });
  if (!incident?.intent || !incident.expected || !incident.actual) return reject('S1_INCIDENT', 'MISSING_INCIDENT');
  if (!repro?.command || !Number.isInteger(repro.exitCode)) return reject('S2_REPRO', 'MISSING_REPRO');
  if (!cause?.firstViolation || !cause.counterTest) return reject('S3_CAUSE', 'MISSING_CAUSE');
  if (!patch?.diff || !patch.ruleId || !patch.guardId || patch.regression !== 'pass') {
    return reject('S4_PATCH', 'MISSING_GUARD_OR_REGRESSION');
  }
  if (!verdict?.runner || verdict.passed !== true) return reject('S5_VERDICT', 'VERDICT_FAILED');
  if (incident.owner && verdict.runner === incident.owner) return reject('S5_VERDICT', 'SELF_VERIFY');
  return { ok: true, passedSteps: ['S1', 'S2', 'S3', 'S4', 'S5'] };
}

export function checkLessonGuards({ rule = null, html = '' } = {}) {
  const violations = [];
  if (rule && !(typeof rule.check === 'string' && rule.check.trim())) {
    violations.push({ code: 'RULE_WITHOUT_CHECK', message: '候选规则缺少可执行 check 检测器' });
  }
  if (html && /\bhidden\b/.test(html) && !/\[hidden\]\s*\{[^}]*display\s*:\s*none/i.test(html)) {
    violations.push({
      code: 'MISSING_HIDDEN_CSS_GUARD',
      message: '页面包含 hidden 且存在 display:grid/flex 却缺少 [hidden]{display:none !important}'
    });
  }
  return { ok: violations.length === 0, violations };
}

export function buildDualManualsFromRegistry(registry) {
  const sourceHash = hash(registry), actionCount = registry.actions.length;
  const aiManual = {
    schema: 'newtype.ai_manual.v1', revision: registry.revision, sourceHash,
    actions: registry.actions.map(({ human: _h, ...rest }) => rest)
  };
  const forbidden = /\/api\/[^\s，。；]*|inputSchema|\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;
  const sections = registry.actions.map(({ human = {} }) => {
    const { mapId, title, goal, entry, owner, risk, undo } = human;
    return [
      `## ${mapId ?? ''} ${title ?? ''}`, `- 目标：${goal ?? ''}`, `- 入口：${entry ?? ''}`,
      `- 负责人：${owner ?? ''}`, `- 风险：${risk ?? ''}`, `- 撤销方式：${undo ?? ''}`
    ].join('\n').replace(forbidden, '（内部信息）');
  });
  const userGuideMd = ['# 使用指南', ...sections].join('\n\n');
  const leaks = userGuideMd.match(forbidden) || [];
  if (aiManual.actions.length !== actionCount) leaks.push('ACTION_COUNT_MISMATCH');
  return { aiManual, userGuideMd, audit: { ok: leaks.length === 0, leaks, actionCount, sourceHash } };
}
