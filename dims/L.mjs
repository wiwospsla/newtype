// dims/L.mjs - L dimension (linkage): sheaf gluing, plastic conduit graph and reachability.
// Zero dependencies. Overlap-free sections stay UNCERTAIN; conflicts are reported, never merged silently.
export const L_META = Object.freeze({
  dimension: 'L',
  invariant: 'sheaf_glue_consistency_and_bounded_conduit_weights',
  counterexample: 'conflicting_overlap_or_negative_dt_or_unbounded_weight',
  propertySeed: 20261215,
});

export function checkSheafGlue(sections) {
  const list = Array.isArray(sections) ? sections : [];
  const seen = new Map();
  const conflicts = [];
  let shared = 0;
  for (const sec of list) {
    for (const [k, v] of Object.entries(sec?.values ?? {})) {
      if (!seen.has(k)) { seen.set(k, { value: v, from: sec.id }); continue; }
      shared += 1;
      const prev = seen.get(k);
      if (!Object.is(prev.value, v)) conflicts.push({ key: k, between: [prev.from, sec.id], values: [prev.value, v] });
    }
  }
  if (conflicts.length) return { verdict: 'CONFLICT', conflicts };
  if (shared === 0) return { verdict: 'UNCERTAIN' };
  return { verdict: 'CONSISTENT', globalSection: Object.fromEntries([...seen].map(([k, e]) => [k, e.value])) };
}

export const createConduitGraph = ({ minW = 0.1, maxW = 1.0 } = {}) => ({ minW, maxW, edges: {} });

export function addConduitEdge(g, { id, from, to, weight = 0.5, trace = 0 } = {}) {
  if (!id || !from || !to) return { ok: false, code: 'MISSING_FIELDS' };
  if (Object.hasOwn(g.edges, id)) return { ok: false, code: 'DUPLICATE_ID' };
  const w = Math.min(g.maxW, Math.max(g.minW, weight));
  g.edges[id] = { id, from, to, weight: w, trace };
  return { ok: true, edge: g.edges[id] };
}

export function applyConduitPlasticity(g, { edgeId, dt, tau = 10, reward = 0 } = {}) {
  if (!Number.isFinite(dt) || dt < 0) return { ok: false, code: 'INVALID_DT' };
  if (!Number.isFinite(tau) || tau <= 0 || !Number.isFinite(reward)) return { ok: false, code: 'INVALID_INPUT' };
  const e = g.edges[edgeId];
  if (!e) return { ok: false, code: 'UNKNOWN_EDGE' };
  e.trace *= Math.exp(-dt / tau);
  e.weight = Math.min(g.maxW, Math.max(g.minW, e.weight + e.trace * reward));
  return { ok: true, weight: e.weight, trace: e.trace };
}

export function analyzeReachability(adj, start, goal) {
  const graph = adj ?? {};
  let pathCount = 0;
  const walk = (node, onPath) => {
    if (node === goal) { pathCount += 1; return; }
    for (const nxt of graph[node] ?? []) {
      if (!onPath.has(nxt)) walk(nxt, new Set(onPath).add(nxt));
    }
  };
  walk(start, new Set([start]));
  return { reachable: pathCount > 0, pathCount };
}

export function readLMetrics(g) {
  const edges = Object.values(g?.edges ?? {});
  if (!edges.length) return { measurable: false, reason: 'NO_EDGES' };
  return { measurable: true, edgeCount: edges.length, meanWeight: edges.reduce((a, e) => a + e.weight, 0) / edges.length };
}

export function asLOperator() {
  return {
    id: 'dim-L', dimension: 'L', reads: ['existence_state'], writes: ['topology_connectivity'],
    run: (ctx = {}) => {
      const prior = ctx.topology_connectivity?.graph;
      const g = prior && typeof prior === 'object' && prior.edges && typeof prior.edges === 'object' ? prior : createConduitGraph();
      const pts = Object.keys(ctx.existence_state?.complex?.points ?? {});
      for (let i = 1; i < pts.length; i += 1) {
        const id = `e:${pts[i - 1]}->${pts[i]}`;
        if (!g.edges[id]) addConduitEdge(g, { id, from: pts[i - 1], to: pts[i], weight: 0.5 });
      }
      const r = readLMetrics(g);
      const metrics = r.measurable
        ? [{ dimension: 'L', metric: 'edgeCount', value: r.edgeCount, unit: 'edge' },
          { dimension: 'L', metric: 'meanWeight', value: r.meanWeight, unit: 'weight' }]
        : [{ dimension: 'L', metric: 'edgeCount', value: 0, unit: 'edge', unmeasurable: true, reason: r.reason }];
      return { topology_connectivity: { graph: g, metrics } };
    },
  };
}
