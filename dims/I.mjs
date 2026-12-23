// dims/I.mjs - I dimension (intelligence): ECAN-style attention bank and two-phase delayed-reward UCB.
// Zero dependencies. Rewards settle once per decision and once per receipt; the context bucket is frozen at choice time.
export const I_META = Object.freeze({
  dimension: 'I',
  invariant: 'bounded_focus_and_single_settlement_per_decision_and_receipt',
  counterexample: 'focus_over_capacity_or_replayed_receipt_or_double_settlement',
  propertySeed: 20261215,
});

export const createAttentionBank = ({ capacity } = {}) => ({
  capacity: Number.isInteger(capacity) && capacity > 0 ? capacity : 1, sti: {}, focus: [],
});

const refocus = (bank) => {
  const ranked = Object.entries(bank.sti).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  bank.focus = ranked.slice(0, bank.capacity).map(([id]) => id);
};

export function allocateAttention(bank, id, sti) {
  if (!id || !Number.isFinite(sti)) return { ok: false, code: 'INVALID_ALLOCATION' };
  bank.sti[id] = sti;
  refocus(bank);
  return { ok: true, focus: [...bank.focus] };
}

export function decayAttention(bank, rate = 0.1) {
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) return { ok: false, code: 'INVALID_RATE' };
  for (const id of Object.keys(bank.sti)) bank.sti[id] *= 1 - rate;
  refocus(bank);
  return { ok: true, focus: [...bank.focus] };
}

export const createDelayedUcb = () => ({ stats: {}, decisions: {}, receipts: new Set(), seq: 0, total: 0 });
const statKey = (bucket, action) => JSON.stringify([bucket, action]);
const statOf = (u, bucket, action) => u.stats[statKey(bucket, action)] ?? { n: 0, sum: 0, sumSq: 0 };

function ucbScore(u, bucket, action) {
  const s = statOf(u, bucket, action);
  if (s.n === 0) return Infinity;
  return s.sum / s.n + Math.sqrt((2 * Math.log(Math.max(u.total, 1))) / s.n);
}

export function chooseAction(ucb, { contextBucket, actions } = {}) {
  if (!contextBucket || !Array.isArray(actions) || actions.length === 0) return { ok: false, code: 'INVALID_CHOICE_INPUT' };
  let best = actions[0];
  for (const a of actions) if (ucbScore(ucb, contextBucket, a) > ucbScore(ucb, contextBucket, best)) best = a;
  ucb.seq += 1;
  const decisionId = `dec-${ucb.seq}`;
  ucb.decisions[decisionId] = Object.freeze({ decisionId, contextBucket, action: best, settled: false });
  return { ok: true, decisionId, action: best, contextBucket };
}

export function settleDelayedReward(ucb, { decisionId, receiptId, reward } = {}) {
  if (ucb.receipts.has(receiptId)) return { ok: false, code: 'REPLAYED_REWARD_RECEIPT' };
  const d = ucb.decisions[decisionId];
  if (!d) return { ok: false, code: 'UNKNOWN_DECISION_ID' };
  if (d.settled) return { ok: false, code: 'DECISION_ALREADY_SETTLED' };
  if (!receiptId || !Number.isFinite(reward)) return { ok: false, code: 'INVALID_SETTLEMENT' };
  const k = statKey(d.contextBucket, d.action);
  const s = statOf(ucb, d.contextBucket, d.action);
  ucb.stats[k] = { n: s.n + 1, sum: s.sum + reward, sumSq: s.sumSq + reward * reward };
  ucb.decisions[decisionId] = Object.freeze({ ...d, settled: true });
  ucb.receipts.add(receiptId);
  ucb.total += 1;
  return { ok: true, decisionId, stat: ucb.stats[k] };
}

export function readIMetrics(bank, ucb) {
  if (!bank || !ucb) return { measurable: false, reason: 'MISSING_STATE' };
  return { measurable: true, focusSize: bank.focus.length, capacity: bank.capacity, settled: ucb.total };
}

// Pressure in [0,1) derived from upstream operation_flux: Reynolds number first, else prediction-error metric.
export function fluxPressure(flux) {
  const re = flux?.reynolds?.re;
  const err = (flux?.metrics ?? []).find((x) => x?.metric === 'predictionErrorRate')?.value;
  const raw = Number.isFinite(re) ? re : Number.isFinite(err) ? err : 0;
  const p = Math.max(0, raw);
  return p / (1 + p);
}

export function asIOperator() {
  return {
    id: 'dim-I', dimension: 'I', reads: ['operation_flux', 'topology_connectivity'], writes: ['attention_allocation'],
    run: (ctx = {}) => {
      const bank = createAttentionBank({ capacity: 2 });
      const edges = Object.values(ctx.topology_connectivity?.graph?.edges ?? {});
      for (const e of edges) allocateAttention(bank, e.id ?? `${e.from}>${e.to}`, e.weight);
      const pressure = fluxPressure(ctx.operation_flux);
      allocateAttention(bank, 'action:hold', pressure);
      allocateAttention(bank, 'action:advance', 1 - pressure);
      const priorUcb = ctx.attention_allocation?.ucb;
      const ucb = priorUcb && typeof priorUcb === 'object' && priorUcb.stats && Number.isFinite(priorUcb.total)
        ? priorUcb : createDelayedUcb();
      chooseAction(ucb, { contextBucket: 'default', actions: ['hold', 'advance'] });
      const r = readIMetrics(bank, ucb);
      const metrics = [
        { dimension: 'I', metric: 'focusSize', value: r.focusSize, unit: 'item' },
        { dimension: 'I', metric: 'capacity', value: r.capacity, unit: 'item' },
        { dimension: 'I', metric: 'settled', value: r.settled, unit: 'decision' },
      ];
      return { attention_allocation: { bank, ucb, metrics } };
    },
  };
}
