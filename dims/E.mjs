// dims/E.mjs - E dimension (Euler field): per-coordinate projection of journal events plus shared E/T helpers.
// Zero dependencies. Malformed events fail loudly; E and T project the same events so their totals must agree.
export const E_META = Object.freeze({
  dimension: 'E',
  invariant: 'euler_lagrange_double_entry_conservation',
  counterexample: 'event_without_coord_or_subject_id',
  propertySeed: 20261215,
});

const nonEmpty = (v) => typeof v === 'string' ? v.trim() !== '' : v !== null && v !== undefined && String(v) !== '';

/** Normalize a journal event: accepts camelCase fields or real SQLite rows (subject_id, receipt_id, revision). */
export function normalizeEvent(ev) {
  if (!ev || typeof ev !== 'object') return null;
  const eventId = ev.eventId ?? ev.receipt_id ?? String(ev.revision ?? '');
  return { subjectId: ev.subjectId ?? ev.subject_id, eventId: eventId === '' ? null : eventId, coord: ev.coord, value: ev.value };
}

/** Shared strict validation; returns null when every event carries a non-empty coord and subjectId. */
export function validateJournalEvents(events) {
  if (!Array.isArray(events)) return { ok: false, code: 'MALFORMED_JOURNAL_EVENT', index: -1 };
  const bad = events.findIndex((e) => {
    const n = normalizeEvent(e);
    return !n || !nonEmpty(n.coord) || !nonEmpty(n.subjectId);
  });
  return bad >= 0 ? { ok: false, code: 'MALFORMED_JOURNAL_EVENT', index: bad } : null;
}

export function projectEulerFromEvents(events) {
  const err = validateJournalEvents(events);
  if (err) return err;
  const cells = {};
  const eventIds = [];
  for (const raw of events) {
    const e = normalizeEvent(raw);
    eventIds.push(e.eventId);
    const key = String(e.coord);
    const cell = cells[key] ?? { coord: key, count: 0, eventIds: [] };
    cell.count += 1;
    cell.eventIds.push(e.eventId ?? null);
    cells[key] = cell;
  }
  return { ok: true, cells, totalEvents: events.length, eventIds };
}

export function projectLagrangeFromEvents(events) {
  const err = validateJournalEvents(events);
  if (err) return err;
  const trajectories = {};
  const eventIds = [];
  for (const raw of events) {
    const e = normalizeEvent(raw);
    eventIds.push(e.eventId);
    const key = String(e.subjectId);
    (trajectories[key] ??= []).push({ eventId: e.eventId ?? null, coord: String(e.coord), value: e.value });
  }
  return { ok: true, trajectories, totalSteps: events.length, eventIds };
}

export function verifyETConservation(euler, lag, events) {
  if (!euler?.ok || !lag?.ok || !Array.isArray(events)) return { ok: false, code: 'INVALID_PROJECTION' };
  const counts = euler.totalEvents === lag.totalSteps && lag.totalSteps === events.length;
  const a = [...(euler.eventIds ?? [])].map(String).sort();
  const b = [...(lag.eventIds ?? [])].map(String).sort();
  const src = events.map((e) => String(normalizeEvent(e)?.eventId)).sort();
  const srcOk = a.length === src.length && a.every((x, i) => x === src[i]);
  const ok = counts && srcOk && a.length === b.length && a.every((x, i) => x === b[i]);
  return ok ? { ok: true, total: events.length }
    : {
      ok: false, code: 'ET_CONSERVATION_VIOLATED', euler: euler.totalEvents, lagrange: lag.totalSteps,
      events: events.length, idsMatch: counts && srcOk,
    };
}

export function distillWorkedExample(trajectory) {
  if (!Array.isArray(trajectory) || trajectory.length === 0) return { ok: false, code: 'EMPTY_TRAJECTORY' };
  const steps = trajectory.map((s, i) => ({ step: i + 1, coord: s.coord, eventId: s.eventId ?? null, value: s.value }));
  return { ok: true, steps, start: steps[0].coord, end: steps[steps.length - 1].coord, length: steps.length };
}

export function readEMetrics(events) {
  const euler = projectEulerFromEvents(events);
  if (!euler.ok) return { measurable: false, reason: euler.code };
  return { measurable: true, coordCount: Object.keys(euler.cells).length, totalEvents: euler.totalEvents };
}

const m = (metric, value, unit) => ({ dimension: 'E', metric, value, unit });

/** Events for E/T operators: explicit ctx.events, else one event derived from raw_input (coord + subjectId). */
export function gateEvents(ctx) {
  if (Array.isArray(ctx?.events)) return ctx.events;
  const raw = ctx?.raw_input;
  if (!raw || typeof raw !== 'object' || ctx.gate_verdict?.allow === false || !nonEmpty(raw.coord) || !nonEmpty(raw.subjectId)) return [];
  return [{ eventId: raw.receiptId ?? raw.id ?? 'raw0', coord: raw.coord, subjectId: raw.subjectId }];
}

export function asEOperator() {
  return {
    id: 'dim-E', dimension: 'E', reads: ['gate_verdict'], writes: ['euler_field'],
    run: (ctx = {}) => {
      const events = gateEvents(ctx);
      const r = readEMetrics(events);
      const metrics = r.measurable
        ? [m('coordCount', r.coordCount, 'coord'), m('totalEvents', r.totalEvents, 'event')]
        : [{ dimension: 'E', metric: 'totalEvents', value: null, unit: 'event', unmeasurable: true, reason: r.reason }];
      const gate = ctx.gate_verdict ?? null;
      return { euler_field: { projection: projectEulerFromEvents(events), gate, metrics } };
    },
  };
}
