// runtime/facade_helpers.mjs - pure route/impact/UI/retract helpers split out of facade.mjs (API unchanged).
import { paretoFrontier5D, computePotentialGradient } from '../dims/P.mjs';
import { createConfirmationStore, assertClaim, retractClaim, computeObligationGap } from '../dims/C.mjs';
import { ingestLocalRepo, computeReverseImpact } from './ingest.mjs';
import { projectA11yIr, parseUiCommand, buildChineseReportTxt, modulateLivingMold, evaluateMoldReopen } from './governor_a11y.mjs';

export const ROUTES = [{ id: 'A1_FRAME', gain: 4, cost: 3 }, { id: 'A2_COMPILE', gain: 2, cost: 1 }];
export const DEFAULT_CANDIDATES = ROUTES.map((r) => ({ id: r.id, P: r.gain / 4, C: 1, O: r.cost / 3, L: 1, I: r.cost / 3 }));
export const VIEWPOINTS = { understand: { gain: 1, cost: 0.2 }, frugal: { gain: 0.2, cost: 1 } };
const IDEAL = { gain: 4, cost: 1 };

function scoreRoute(route, weights) {
  const w = (v) => ({ gain: v.gain * weights.gain, cost: v.cost * weights.cost });
  const g = computePotentialGradient({ target: w(IDEAL), current: w(route) });
  return g.ok ? -g.distance : -Infinity;
}

export function evaluateRoute({ viewpoint = 'understand', candidates = null, blocked = [], historyOutcomes = [],
  now = Date.now(), halfLifeMs = 24 * 3600 * 1000, activeBranches = null, resistances = [], impactByRoute = null } = {}) {
  const weights = VIEWPOINTS[viewpoint] ?? VIEWPOINTS.understand;
  const resList = Array.isArray(resistances) ? resistances : [];
  const resCount = (id) => resList.reduce((n, r) => n + (r && r.fromBranch === id ? 1 : 0), 0);
  const impCount = (id) => {
    const v = impactByRoute && typeof impactByRoute === 'object' ? impactByRoute[id] : undefined;
    return Array.isArray(v) ? v.length : Number.isFinite(v) ? v : 0;
  };
  let list; let candidateSource;
  if (Array.isArray(candidates)) { list = candidates; candidateSource = 'EXPLICIT_CANDIDATES'; }
  else if (Array.isArray(activeBranches) && activeBranches.length > 0) {
    candidateSource = 'LIVE_BRANCHES';
    list = activeBranches.map((b) => {
      const id = typeof b === 'string' ? b : b?.id;
      const rc = resCount(id); const ic = impCount(id);
      return { id, P: 1 / (1 + rc * 0.5), C: 1 / (1 + rc), O: 0.25 + rc * 0.4 + Math.min(1, ic * 0.2),
        L: 1, I: 0.25 + Math.min(1, ic * 0.2) };
    });
  } else { list = DEFAULT_CANDIDATES; candidateSource = 'DEFAULT_DEMO'; }
  const resistanceApplied = resList.some((r) => r && list.some((c) => c.id === r.fromBranch));
  const impactApplied = Boolean(impactByRoute && typeof impactByRoute === 'object'
    && list.some((c) => impactByRoute[c.id] !== undefined));
  const pareto = paretoFrontier5D(list);
  const blockedSet = new Set(blocked);
  const eligible = pareto.frontier.filter((c) => !blockedSet.has(c.id));
  const base = { paretoFrontier: pareto.frontier, decisionBasis: 'PARETO_5D', candidateSource, resistanceApplied, impactApplied };
  if (eligible.length === 0) return { viewpoint, chosen: null, alternatives: [], ...base };
  const outcomes = Array.isArray(historyOutcomes) ? historyOutcomes : [];
  const feedbackOf = (id) => outcomes.reduce((adj, h) => {
    if (!h || (h.routeId ?? h.id) !== id) return adj;
    const w = halfLifeMs > 0 && Number.isFinite(h.at) ? Math.pow(0.5, Math.max(0, now - h.at) / halfLifeMs) : 1;
    if (h.ok === true) return adj + 0.8 * w;
    if (h.ok === false) return adj - 1.2 * w;
    return adj;
  }, 0);
  const scoreOf = (c) => {
    const r = ROUTES.find((x) => x.id === c.id);
    const baseScore = r ? scoreRoute(r, weights) : c.P * weights.gain - c.O * weights.cost;
    return baseScore + feedbackOf(c.id) - resCount(c.id) * 1.0 - impCount(c.id) * 0.4 * weights.cost;
  };
  const scored = eligible.map((c) => ({ id: c.id, score: scoreOf(c) })).sort((x, y) => y.score - x.score);
  return { viewpoint, chosen: scored[0].id, alternatives: scored.slice(1), ...base };
}

// Per-facade route outcome history: facade.recordRouteOutcome feeds it, facade.evaluateRoute merges it with caller history.
export function createRouteFeedback(db = null) {
  const outcomes = [];
  if (db) {
    db.exec('CREATE TABLE IF NOT EXISTS route_outcomes (id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
      'route_id TEXT NOT NULL, ok INTEGER, at INTEGER NOT NULL)');
    for (const r of db.prepare('SELECT route_id, ok, at FROM route_outcomes ORDER BY id').all()) {
      outcomes.push({ routeId: r.route_id, ok: r.ok === 1 ? true : r.ok === 0 ? false : null, at: r.at });
    }
  }
  const record = (outcome) => {
    if (!outcome || typeof outcome.routeId !== 'string' || !outcome.routeId.trim()) {
      return { ok: false, code: 'INVALID_ROUTE_OUTCOME' };
    }
    const ok = outcome.ok === true ? true : outcome.ok === false ? false : null;
    const at = Number.isFinite(outcome.at) ? outcome.at : Date.now();
    const entry = { routeId: outcome.routeId, ok, at };
    outcomes.push(entry);
    if (db) {
      db.prepare('INSERT INTO route_outcomes (route_id, ok, at) VALUES (?, ?, ?)')
        .run(entry.routeId, ok === null ? null : ok ? 1 : 0, at);
    }
    return { ok: true, recorded: { ...entry }, total: outcomes.length };
  };
  const merge = (opts = {}) => {
    const extra = Array.isArray(opts?.historyOutcomes) ? opts.historyOutcomes : [];
    return { ...opts, historyOutcomes: [...outcomes, ...extra] };
  };
  return { record, merge, history: () => outcomes.map((o) => ({ ...o })) };
}

export function evaluateLocalImpact(rootDir, changedRel, { globalPassed = false, requiredObligations, provenEvidence = [] } = {}) {
  const r = ingestLocalRepo(rootDir, { maxFiles: 5000 });
  if (!r.ok) return { ok: false, code: r.code, done: false, affectedFiles: [], residual: [changedRel] };
  const affectedFiles = computeReverseImpact(r.adjacency, changedRel);
  if (Array.isArray(requiredObligations)) {
    const gap = computeObligationGap(requiredObligations, provenEvidence);
    if (gap.missingH.length > 0) {
      return { ok: true, done: false, affectedFiles, residual: gap.missingH, missingObligations: gap.missingH };
    }
  }
  if (globalPassed === true) return { ok: true, done: true, affectedFiles, residual: [] };
  return { ok: true, done: false, affectedFiles, residual: affectedFiles.length ? affectedFiles : [changedRel] };
}

// ctx supplies the facade's own runTask and getProjectSnapshot so this module stays free of facade state.
export function projectUi(input = {}, ctx) {
  const parsed = typeof input.raw === 'string' ? parseUiCommand(input.raw) : { ok: true, ...input };
  if (!parsed.ok) return { ok: false, code: parsed.code };
  if (parsed.command === 'modulate') {
    const now = parsed.now ?? Date.now();
    const mold = modulateLivingMold({ intent: parsed.intent ?? 'general', viewpoint: parsed.viewpoint ?? 'understand',
      availableTools: parsed.availableTools ?? [], expiresAt: parsed.expiresAt ?? null,
      maxMismatches: parsed.maxMismatches ?? 2, now });
    const reopenCheck = evaluateMoldReopen(mold, { currentIntent: parsed.currentIntent ?? mold.mappingCondition.intent,
      availableTools: parsed.availableTools ?? [], mismatchCount: parsed.mismatchCount ?? 0, now });
    return { ok: true, command: 'modulate', projectId: parsed.projectId ?? 'demo', mold, reopenCheck };
  }
  const { command, projectId = 'demo', goal = '', rootDir = '' } = parsed;
  let executed = null;
  let snapshot = null;
  let repoResult = null;
  if (command === 'run_task' && goal && input.execute === true) {
    executed = ctx.runTask({
      projectId, subjectId: 'ui', receiptId: `ui-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      branchId: `ui-${Date.now().toString(36)}`, goal, lensPatch: { ui: 1 },
    });
  }
  if (command === 'snapshot') snapshot = ctx.getProjectSnapshot(projectId);
  if (command === 'ingest_repo' && input.execute === true) repoResult = ingestLocalRepo(rootDir, { maxFiles: 5000 });
  const ir = projectA11yIr({ command, projectId, goal, rootDir, snapshot, repoResult, governanceState: input.governanceState });
  if (command === 'report') {
    if (!snapshot) snapshot = ctx.getProjectSnapshot(projectId);
    const residual = typeof ctx.getResidualVector === 'function' ? ctx.getResidualVector(projectId) : null;
    const reportTxt = buildChineseReportTxt({
      projectId, snapshot, governance: input.governanceState ?? {}, vitality: input.vitality ?? {}, residual,
      maturity: input.maturity ?? null, brief: input.brief ?? null, attention: input.attention ?? null,
    });
    return { ok: true, ir, reportTxt, executed: null };
  }
  return { ok: true, ir, executed: executed ? { ok: executed.ok, code: executed.code ?? null } : null };
}

export function runRetractExperiment(opts = {}) {
  const store = createConfirmationStore();
  const base = { verbatimRef: 'exp', now: 0 };
  const hasClaims = Array.isArray(opts?.claims) && opts.claims.length > 0;
  if (hasClaims && typeof opts.retractId === 'string' && opts.retractId.trim()) {
    for (const c of opts.claims) assertClaim(store, { ...base, ...c });
    const id = opts.retractId;
    retractClaim(store, id, Number.isFinite(opts.retractAt) ? opts.retractAt : 1);
    const deps = opts.claims.filter((c) => c.id !== id && Array.isArray(c.derivedFrom) && c.derivedFrom.includes(id));
    const indeps = opts.claims.filter((c) => c.id !== id && (!Array.isArray(c.derivedFrom) || !c.derivedFrom.includes(id)));
    return { retractedId: id, dependentRetracted: deps.length > 0 && deps.every((c) => !store.active[c.scope]),
      independentIntact: indeps.every((c) => Boolean(store.active[c.scope])) };
  }
  assertClaim(store, { ...base, id: 'P1', claim: 'premise', scope: 'sc_P1' });
  assertClaim(store, { ...base, id: 'Dep', claim: 'depends', scope: 'sc_Dep', derivedFrom: ['P1'] });
  assertClaim(store, { ...base, id: 'Indep', claim: 'independent', scope: 'sc_Indep' });
  retractClaim(store, 'P1', 1);
  return { retractedId: 'P1', dependentRetracted: !store.active.sc_Dep, independentIntact: Boolean(store.active.sc_Indep) };
}

export const codec = { id: 'json', decode: (s) => JSON.parse(s), encode: (o) => JSON.stringify(o) };

// Live signals from project state: more open residuals lower potential, more committed revisions raise confidence.
export const senseSignals = (revision, openCount) => ({
  rawValue: Math.log2(2 + revision + openCount),
  P: 1 / (1 + openCount),
  C: (1 + revision) / (2 + revision),
});
