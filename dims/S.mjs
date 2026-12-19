// dims/S.mjs - S dimension (state and existence): event sourcing, cell complex, lossless scene tree.
// Zero dependencies. Pure functions over plain JSON-serializable state. Events are frozen and append-only.
export const S_META = Object.freeze({
  dimension: 'S',
  invariant: 'append_only_events_and_lossless_tree',
  counterexample: 'self_cycle_node_rejected',
  propertySeed: 20261215,
});

const txt = (x) => (typeof x === 'string' ? x.trim() : '');
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// ---- Event sourcing: same cause + same effect merges, same cause + different effect splits by contextKey ----

export const createExistenceState = () => ({ events: [], states: {} });

const newNode = (ev, key, parent) => ({
  key, cue: ev.cue, action: ev.action, outcome: ev.outcome, samples: 1,
  contexts: [ev.contextKey], rawRefs: [ev.verbatimRef], splitAxes: [], ...(parent ? { parent } : {}),
});

function splitNode(state, node, ev) {
  const { states } = state;
  node.splitAxes.push('contextKey');
  const oldKey = `${node.key}@${node.contexts[0]}`;
  const newKey = `${node.key}@${ev.contextKey}`;
  states[oldKey] = {
    ...newNode({ ...node, contextKey: node.contexts[0], verbatimRef: node.rawRefs[0] }, oldKey, node.key),
    samples: node.samples, contexts: [...node.contexts], rawRefs: [...node.rawRefs],
  };
  states[newKey] = newNode(ev, newKey, node.key);
  return { node: states[newKey], actionTaken: 'split', children: [oldKey, newKey] };
}

function settle(state, node, ev) {
  const { states } = state;
  if (node.splitAxes.length) {
    const kid = Object.values(states).find((n) => n.parent === node.key && n.contexts.includes(ev.contextKey));
    if (kid) return settle(state, kid, ev);
    const key = `${node.key}@${ev.contextKey}`;
    states[key] = newNode(ev, key, node.key);
    return { node: states[key], actionTaken: 'created' };
  }
  if (node.outcome === ev.outcome) {
    node.samples += 1;
    node.rawRefs.push(ev.verbatimRef);
    if (!node.contexts.includes(ev.contextKey)) node.contexts.push(ev.contextKey);
    return { node, actionTaken: 'merged' };
  }
  if (node.contexts.includes(ev.contextKey)) {
    (node.conflicts ??= []).push({ outcome: ev.outcome, verbatimRef: ev.verbatimRef });
    return { node, actionTaken: 'conflict_held' };
  }
  return splitNode(state, node, ev);
}

export function appendExistenceEvent(state, input = {}) {
  const { id, cue, action, outcome, contextKey = 'default', verbatimRef } = input;
  if (!isRec(state) || !Array.isArray(state.events)) return { ok: false, code: 'BAD_STATE' };
  if (!txt(verbatimRef)) return { ok: false, code: 'MISSING_VERBATIM_REF' };
  if (![cue, action, outcome, contextKey].every(txt)) return { ok: false, code: 'BAD_ARGS' };
  const at = state.events.length;
  const ev = Object.freeze({ id: id ?? `ev${at}`, cue, action, outcome, contextKey, verbatimRef });
  state.events.push(ev);
  const root = `${cue}::${action}`;
  let r;
  if (Object.hasOwn(state.states, root)) {
    r = settle(state, state.states[root], ev);
  } else {
    state.states[root] = newNode(ev, root);
    r = { node: state.states[root], actionTaken: 'created' };
  }
  return {
    ok: true, actionTaken: r.actionTaken, key: r.node.key, samples: r.node.samples, eventIndex: at,
    ...(r.children ? { children: r.children } : {}),
  };
}

// ---- Cell complex: 0-cells (points), 1-cells (lines), 2-cells (faces) ----

export const createCellComplex = () => ({ points: {}, lines: {}, faces: {} });

export function addCellPoint(cx, id) {
  if (!txt(id)) return { ok: false, code: 'BAD_ID' };
  if (Object.hasOwn(cx.points, id)) return { ok: false, code: 'DUPLICATE_ID' };
  cx.points[id] = { id };
  return { ok: true };
}

export function addCellLine(cx, id, from, to) {
  if (!txt(id)) return { ok: false, code: 'BAD_ID' };
  if (Object.hasOwn(cx.lines, id)) return { ok: false, code: 'DUPLICATE_ID' };
  if (!Object.hasOwn(cx.points, from) || !Object.hasOwn(cx.points, to)) return { ok: false, code: 'MISSING_POINT' };
  cx.lines[id] = { id, from, to };
  return { ok: true };
}

export function addCellFace(cx, id, lineIds) {
  if (!txt(id)) return { ok: false, code: 'BAD_ID' };
  if (Object.hasOwn(cx.faces, id)) return { ok: false, code: 'DUPLICATE_ID' };
  if (!Array.isArray(lineIds) || lineIds.length < 3) return { ok: false, code: 'FACE_NEEDS_3_LINES' };
  if (!lineIds.every((l) => Object.hasOwn(cx.lines, l))) return { ok: false, code: 'MISSING_LINE' };
  cx.faces[id] = { id, lines: [...lineIds] };
  return { ok: true };
}

/** Euler characteristic V - E + F. */
export const computeEulerCharacteristic = (cx) =>
  Object.keys(cx.points).length - Object.keys(cx.lines).length + Object.keys(cx.faces).length;

// ---- Lossless scene tree: compression never drops the raw-stone reference ----

export const createSceneTree = () => ({ nodes: {} });

export function growNode(tree, { id, parentId = null, rawRef } = {}) {
  if (!txt(id) || !txt(rawRef)) return { ok: false, code: 'BAD_ARGS' };
  if (parentId === id) return { ok: false, code: 'SELF_CYCLE' };
  if (Object.hasOwn(tree.nodes, id)) return { ok: false, code: 'DUPLICATE_ID' };
  if (parentId !== null && !Object.hasOwn(tree.nodes, parentId)) return { ok: false, code: 'MISSING_PARENT' };
  tree.nodes[id] = { id, parentId, rawRef, compressed: false, summary: null };
  return { ok: true, node: tree.nodes[id] };
}

export function compressNode(tree, id, summary) {
  if (!Object.hasOwn(tree.nodes, id)) return { ok: false, code: 'MISSING_NODE' };
  if (!txt(summary)) return { ok: false, code: 'BAD_SUMMARY' };
  Object.assign(tree.nodes[id], { compressed: true, summary });
  return { ok: true };
}

export function expandNode(tree, id) {
  if (!Object.hasOwn(tree.nodes, id)) return { ok: false, code: 'MISSING_NODE' };
  const n = tree.nodes[id];
  n.compressed = false;
  return { ok: true, node: { ...n } };
}

// ---- Metrics and scheduler operator ----

export function readSMetrics(state, complex) {
  const ev = Array.isArray(state?.events) ? state.events.length : 0;
  const m = (metric, value, unit) => ({ dimension: 'S', metric, value, unit });
  const out = [m('eventCount', ev, 'event'), m('stateCount', Object.keys(state?.states ?? {}).length, 'state')];
  if (complex) {
    out.push(m('cellV', Object.keys(complex.points).length, 'cell'), m('cellE', Object.keys(complex.lines).length, 'cell'));
    out.push(m('cellF', Object.keys(complex.faces).length, 'cell'), m('euler', computeEulerCharacteristic(complex), 'count'));
  }
  return out;
}

export function asSOperator() {
  return {
    id: 'dim-S', dimension: 'S', reads: [], writes: ['existence_state'],
    run: (ctx = {}) => {
      const raw = ctx.raw_input ?? {};
      const state = createExistenceState();
      const complex = createCellComplex();
      const { id, cue, action, outcome, verbatimRef } = raw;
      const r = appendExistenceEvent(state, { id, cue, action, outcome, verbatimRef });
      if (r.ok) {
        addCellPoint(complex, raw.cue);
        addCellPoint(complex, typeof raw.action === 'string' ? raw.action : 'action');
      }
      return { existence_state: { state, complex, appended: r.ok, metrics: readSMetrics(state, complex) } };
    },
  };
}
