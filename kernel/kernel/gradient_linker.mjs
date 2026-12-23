// Axiom two: free-space multi-gradient linking with bounded caps, parking of unanchored items, Pareto selection.

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// L4 boundary: a provider value is either a plain-data candidate array or (legacy only) a callback.
// With strictDataOnly the callback is rejected without ever being invoked, so L4 cannot run code that bypasses L3.
function consumeProvider(val, strictDataOnly) {
  if (Array.isArray(val)) return val;
  if (typeof val === 'function') {
    if (strictDataOnly === true) throw new Error('L4_CALLBACK_FORBIDDEN: executable provider rejected in strictDataOnly mode');
    return val() ?? [];
  }
  return [];
}

export function linkByGradients(providers, budget = {}) {
  const { maxCandidatesPerProvider = 5, maxTotalCandidates = 20, strictDataOnly = false } = budget;
  const selected = [];
  const parked = [];
  for (const name of Object.keys(providers)) {
    const items = consumeProvider(providers[name], strictDataOnly);
    for (const item of items.slice(0, maxCandidatesPerProvider)) {
      if (item.servesRootGoal === true) selected.push({ ...item, provider: name });
      else parked.push({ ...item, provider: name, status: 'PARKED_UNANCHORED' });
    }
  }
  return { selected: selected.slice(0, maxTotalCandidates), parked };
}

// A dominates B iff on every dimension A is not worse than B, at least one is strictly better, and no dimension is incomparable.
function dominates(a, b, dimensions) {
  let strict = false;
  for (const d of dimensions) {
    const x = a.metrics?.[d];
    const y = b.metrics?.[d];
    if (!isNum(y)) return false; // unknown dimension on B: never eliminate B
    if (!isNum(x)) return false;
    if (x < y) return false;
    if (x > y) strict = true;
  }
  return strict;
}

export function selectNonDominated(candidates, dimensions) {
  return candidates.filter((b) => !candidates.some((a) => a !== b && dominates(a, b, dimensions)));
}
