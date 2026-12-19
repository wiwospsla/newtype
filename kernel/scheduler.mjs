// Contract-driven scheduler: Kahn topological sort over reads and writes, with cycle detection.

const buildEdges = (ops) => {
  const writers = new Map();
  for (const op of ops) {
    for (const w of op.writes) {
      if (!writers.has(w)) writers.set(w, []);
      writers.get(w).push(op.id);
    }
  }
  const out = new Map(ops.map((o) => [o.id, new Set()]));
  const indeg = new Map(ops.map((o) => [o.id, 0]));
  for (const op of ops) {
    for (const r of op.reads) {
      for (const from of writers.get(r) || []) {
        if (from === op.id || out.get(from).has(op.id)) continue;
        out.get(from).add(op.id);
        indeg.set(op.id, indeg.get(op.id) + 1);
      }
    }
  }
  return { out, indeg };
};

function findMissingReads(ops, initialKeys) {
  const known = new Set(initialKeys);
  for (const op of ops) for (const w of op.writes) known.add(w);
  const missing = [];
  for (const op of ops) for (const r of op.reads) if (!known.has(r)) missing.push({ operator: op.id, key: r });
  return missing;
}

export function scheduleOperators(ops, { strictReads = false, initialKeys = [] } = {}) {
  if (strictReads === true) {
    const missing = findMissingReads(ops, initialKeys);
    if (missing.length > 0) return { ok: false, code: 'MISSING_UPSTREAM_WRITER', message: 'reads without writer', missing };
  }
  const ids = new Set(ops.map((o) => o.id));
  if (ids.size !== ops.length) return { ok: false, code: 'DUPLICATE_OPERATOR', message: 'operator ids must be unique' };
  const writersByKey = new Map();
  for (const op of ops) {
    for (const w of op.writes) {
      if (!writersByKey.has(w)) writersByKey.set(w, []);
      const list = writersByKey.get(w);
      if (!list.includes(op.id)) list.push(op.id);
    }
  }
  for (const [k, writers] of writersByKey) {
    if (writers.length > 1) return { ok: false, code: 'WRITE_KEY_CONFLICT', message: `multiple writers for ${k}`, key: k, writers };
  }
  const { out, indeg } = buildEdges(ops);
  const byId = new Map(ops.map((o) => [o.id, o]));
  const queue = ops.filter((o) => indeg.get(o.id) === 0).map((o) => o.id);
  const order = [];
  while (queue.length > 0) {
    const id = queue.shift();
    order.push(byId.get(id));
    for (const next of out.get(id)) {
      indeg.set(next, indeg.get(next) - 1);
      if (indeg.get(next) === 0) queue.push(next);
    }
  }
  if (order.length !== ops.length) {
    const stuck = ops.filter((o) => !order.includes(o)).map((o) => o.id);
    return { ok: false, code: 'CYCLE_DETECTED', message: `cycle among: ${stuck.join(',')}`, stuck };
  }
  return { ok: true, order };
}
