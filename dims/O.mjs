// dims/O.mjs - O dimension (operation): channel flux, Reynolds regime and transition-model reconciliation.
// Zero dependencies. Invalid damping is rejected explicitly instead of producing Infinity or NaN.
export const O_META = Object.freeze({
  dimension: 'O',
  invariant: 'reynolds_regime_and_prediction_error_reconciliation',
  counterexample: 'nonpositive_damping_or_unreconciled_prediction',
  propertySeed: 20261215,
});

export const createChannelState = ({ bed = 0, flux = 0 } = {}) => ({ bed, flux });

/** Exner-style step: the bed changes by the negative flux divergence over dt. */
export function stepChannelFlux(state, { fluxIn, fluxOut, dt, porosity = 0 } = {}) {
  if (![fluxIn, fluxOut, dt, porosity].every(Number.isFinite) || dt < 0 || porosity < 0 || porosity >= 1) {
    return { ok: false, code: 'INVALID_FLUX_INPUT' };
  }
  const bed = state.bed - (dt / (1 - porosity)) * (fluxOut - fluxIn);
  Object.assign(state, { bed, flux: fluxOut });
  return { ok: true, bed, flux: fluxOut };
}

export function computeReynolds({ driveI, inertia, damping, criticalRe = 2 } = {}) {
  if (!Number.isFinite(damping) || damping <= 0) return { ok: false, code: 'INVALID_DAMPING' };
  if (!Number.isFinite(driveI) || !Number.isFinite(inertia) || !Number.isFinite(criticalRe)) {
    return { ok: false, code: 'INVALID_INPUT' };
  }
  const re = (driveI * inertia) / damping;
  return { ok: true, re, regime: re >= criticalRe ? 'TURBULENT' : 'LAMINAR' };
}

export const createTransitionModel = () => ({ table: new Map(), errors: 0, total: 0 });
const keyOf = (s, a) => JSON.stringify([s, a]);

export function predictTransition(tm, s, a, predPost) {
  tm.table.set(keyOf(s, a), { predictedPost: predPost });
  return { ok: true, predictedPost: predPost };
}

export function reconcileTransition(tm, s, a, actualPost) {
  const entry = tm.table.get(keyOf(s, a));
  if (!entry) return { ok: false, code: 'NO_PREDICTION' };
  const matched = Object.is(entry.predictedPost, actualPost);
  tm.total += 1;
  if (!matched) tm.errors += 1;
  entry.predictedPost = actualPost;
  return { ok: true, matched, updatedPredictedPost: actualPost };
}

export function readOMetrics(tm) {
  if (!tm || !tm.total) return { measurable: false, reason: 'NO_RECONCILED_TRANSITIONS' };
  return { measurable: true, predictionErrorRate: tm.errors / tm.total, total: tm.total };
}

// ---- Reactive behavior tree tick: ancestors set is backtracked so shared DAG subtrees are legal, true cycles are not ----

const btFail = (code, visitedPath) => ({ status: 'FAILURE', code, visitedPath });
const STATUSES = new Set(['SUCCESS', 'FAILURE', 'RUNNING']);
const asStatus = (v) => (v === true ? 'SUCCESS' : v === false ? 'FAILURE' : STATUSES.has(v) ? v : 'FAILURE');

export function tickBehaviorTree(node, blackboard = {}, { maxDepth = 32 } = {}) {
  const visitedPath = [];
  const ancestors = new Set();
  const walk = (n, depth) => {
    if (n === null || typeof n !== 'object') return btFail('UNKNOWN_BT_NODE', visitedPath);
    if (ancestors.has(n) || depth > maxDepth) return btFail('BT_CYCLE_OR_DEPTH_EXCEEDED', visitedPath);
    visitedPath.push(n.id ?? n.type);
    if (n.type === 'action' || n.type === 'condition') {
      const fn = n.type === 'action' ? n.run : (n.check ?? n.run);
      return { status: typeof fn === 'function' ? asStatus(fn(blackboard)) : 'FAILURE', visitedPath };
    }
    if (n.type !== 'sequence' && n.type !== 'selector') return btFail('UNKNOWN_BT_NODE', visitedPath);
    const stopOn = n.type === 'sequence' ? 'SUCCESS' : 'FAILURE';
    ancestors.add(n);
    try {
      for (const child of Array.isArray(n.children) ? n.children : []) {
        const r = walk(child, depth + 1);
        if (r.code || r.status !== stopOn) return r;
      }
    } finally {
      ancestors.delete(n);
    }
    return { status: stopOn, visitedPath };
  };
  return walk(node, 0);
}

export function asOOperator() {
  return {
    id: 'dim-O', dimension: 'O', reads: ['purpose_proposals'], writes: ['operation_flux'],
    run: (ctx = {}) => {
      const tm = createTransitionModel();
      const n = ctx.purpose_proposals?.frontier?.length ?? 0;
      for (let i = 0; i < n; i += 1) {
        const post = `s${i}`;
        predictTransition(tm, 's', `a${i}`, post);
        reconcileTransition(tm, 's', `a${i}`, post);
      }
      const r = readOMetrics(tm);
      const unit = 'ratio';
      const metrics = r.measurable
        ? [{ dimension: 'O', metric: 'predictionErrorRate', value: r.predictionErrorRate, unit },
          { dimension: 'O', metric: 'reconciled', value: r.total, unit: 'transition' }]
        : [{ dimension: 'O', metric: 'predictionErrorRate', value: null, unit, unmeasurable: true, reason: r.reason }];
      return { operation_flux: { model: tm, metrics } };
    },
  };
}
