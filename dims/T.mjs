// dims/T.mjs - T dimension (Lagrange trajectory): per-subject projection of journal events.
// Zero dependencies. Validation and conservation helpers are shared with dims/E.mjs so both ledgers use one rule.
import {
  projectEulerFromEvents, projectLagrangeFromEvents, verifyETConservation, distillWorkedExample, validateJournalEvents,
  gateEvents,
} from './E.mjs';

export const T_META = Object.freeze({
  dimension: 'T',
  invariant: 'euler_lagrange_double_entry_conservation',
  counterexample: 'event_without_coord_or_subject_id',
  propertySeed: 20261215,
});

export {
  projectEulerFromEvents, projectLagrangeFromEvents, verifyETConservation, distillWorkedExample, validateJournalEvents,
};

// ---- L1 cases -> L2 primitives -> L3 principles abstraction flywheel ----

export const createAbstractionFlywheel = () => ({ l1: [], l2: [], l3: [] });

export function mountL1Case(fw, item = {}) {
  if (typeof item.evidenceRef !== 'string' || item.evidenceRef.trim() === '') return { ok: false, code: 'MISSING_EVIDENCE_REF' };
  fw.l1.push({ ...item });
  return { ok: true, id: item.id };
}

const groupBy = (items, keyFn) => {
  const m = new Map();
  for (const it of items) {
    const k = JSON.stringify(keyFn(it));
    m.set(k, [...(m.get(k) ?? []), it]);
  }
  return [...m.values()];
};

export function runSleepCompression(fw) {
  const l2 = [];
  const l3 = [];
  for (const g of groupBy(fw.l1, (c) => [c.cue, c.action, c.outcome])) {
    if (g.length >= 2) {
      l2.push({ cue: g[0].cue, action: g[0].action, outcome: g[0].outcome, sourceCaseIds: g.map((c) => c.id) });
    }
  }
  for (const g of groupBy(fw.l1, (c) => [c.cue, c.action])) {
    const outcomes = new Set(g.map((c) => c.outcome));
    const contexts = new Set(g.map((c) => c.contextKey));
    if (outcomes.size > 1 && contexts.size > 1) {
      l3.push({ cue: g[0].cue, action: g[0].action, splitAxis: 'contextKey', sourceCaseIds: g.map((c) => c.id) });
    }
  }
  fw.l2 = l2;
  fw.l3 = l3;
  return { ok: true, l2: l2.length, l3: l3.length };
}

export function readTMetrics(events) {
  const lag = projectLagrangeFromEvents(events);
  if (!lag.ok) return { measurable: false, reason: lag.code };
  return { measurable: true, subjectCount: Object.keys(lag.trajectories).length, totalSteps: lag.totalSteps };
}

export function asTOperator() {
  return {
    id: 'dim-T', dimension: 'T', reads: ['gate_verdict'], writes: ['lagrange_trajectory'],
    run: (ctx = {}) => {
      const events = gateEvents(ctx);
      const r = readTMetrics(events);
      const metrics = r.measurable
        ? [{ dimension: 'T', metric: 'subjectCount', value: r.subjectCount, unit: 'subject' },
          { dimension: 'T', metric: 'totalSteps', value: r.totalSteps, unit: 'step' }]
        : [{ dimension: 'T', metric: 'totalSteps', value: null, unit: 'step', unmeasurable: true, reason: r.reason }];
      const gate = ctx.gate_verdict ?? null;
      return { lagrange_trajectory: { projection: projectLagrangeFromEvents(events), gate, metrics } };
    },
  };
}
