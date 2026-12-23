// dims/P.mjs - P dimension (purpose): potential gradient and 5D Pareto frontier with explicit polarity.
// Zero dependencies. Unknown or unmeasured dimensions are never eliminated and never summed into a scalar.
export const P_META = Object.freeze({
  dimension: 'P',
  invariant: 'explicit_polarity_pareto_without_scalarization',
  counterexample: 'missing_confirmation_or_unknown_dimension_eliminated',
  propertySeed: 20261215,
});

export const PARETO_DIRECTIONS = Object.freeze({ P: 'max', C: 'max', O: 'min', L: 'max', I: 'min' });
const CONFIRM_FLOOR = 0.5;
const DIMS = Object.keys(PARETO_DIRECTIONS);

export function computePotentialGradient({ target, current } = {}) {
  if (!target || !current || typeof target !== 'object' || typeof current !== 'object') {
    return { ok: false, code: 'INVALID_VECTOR' };
  }
  const keys = [...new Set([...Object.keys(target), ...Object.keys(current)])];
  const diff = {};
  let sq = 0;
  for (const k of keys) {
    const a = target[k];
    const b = current[k];
    if (!Number.isFinite(a) || !Number.isFinite(b)) return { ok: false, code: 'NON_FINITE_COMPONENT', key: k };
    diff[k] = a - b;
    sq += diff[k] ** 2;
  }
  return { ok: true, vector: diff, distance: Math.sqrt(sq) };
}

const needsConfirm = (c) => !Number.isFinite(c.C) || c.C < CONFIRM_FLOOR;
const known = (c) => DIMS.every((d) => Number.isFinite(c[d]));

/** True when a is at least as good as b on every dimension and strictly better on one. */
function dominates(a, b) {
  if (!known(a) || !known(b)) return false;
  let strict = false;
  for (const d of DIMS) {
    const sign = PARETO_DIRECTIONS[d] === 'max' ? 1 : -1;
    const delta = sign * (a[d] - b[d]);
    if (delta < 0) return false;
    if (delta > 0) strict = true;
  }
  return strict;
}

export function paretoFrontier5D(candidates) {
  const list = Array.isArray(candidates) ? candidates : [];
  const needConfirm = list.filter(needsConfirm);
  const pool = list.filter((c) => !needsConfirm(c));
  const frontier = pool.filter((c) => !pool.some((o) => o !== c && dominates(o, c)));
  return { frontier, needConfirm, directions: PARETO_DIRECTIONS };
}

export function readPMetrics(candidates) {
  if (!Array.isArray(candidates) || candidates.length === 0) return { measurable: false, reason: 'NO_CANDIDATES' };
  const r = paretoFrontier5D(candidates);
  return { measurable: true, frontierSize: r.frontier.length, needConfirmCount: r.needConfirm.length };
}

export function asPOperator() {
  return {
    id: 'dim-P', dimension: 'P', reads: ['confirmation_state'], writes: ['purpose_proposals'],
    run: (ctx = {}) => {
      const act = ctx.confirmation_state?.metrics?.find((x) => x.metric === 'activeClaims')?.value ?? 0;
      const c = Math.min(1, 0.5 + 0.1 * act);
      const candidates = [
        { id: 'keep', P: 0.5, C: c, O: 0.5, L: 0.5, I: 0.5 },
        { id: 'advance', P: 0.8, C: c, O: 0.3, L: 0.6, I: 0.4 },
      ];
      const r = paretoFrontier5D(candidates);
      const m = (metric, value, unit) => ({ dimension: 'P', metric, value, unit });
      return {
        purpose_proposals: {
          frontier: r.frontier, needConfirm: r.needConfirm,
          metrics: [m('frontierSize', r.frontier.length, 'candidate'), m('needConfirmCount', r.needConfirm.length, 'candidate')],
        },
      };
    },
  };
}
