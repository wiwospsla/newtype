// adapters/mcp/registry.mjs - the 27 MCP tools; each dispatches to its own physical dimension (dims/*) or the facade.
import {
  createConfirmationStore, assertClaim, readCMetrics, computeDungGrounded, computeFcaClosure, extractHorizon,
} from '../../dims/C.mjs';
import { readGMetrics, REVERSIBILITY_LEVELS } from '../../dims/G.mjs';
import { paretoFrontier5D, computePotentialGradient } from '../../dims/P.mjs';
import {
  checkSheafGlue, analyzeReachability, applyConduitPlasticity, createConduitGraph, addConduitEdge, readLMetrics,
} from '../../dims/L.mjs';
import { createAttentionBank, allocateAttention, createDelayedUcb, chooseAction, readIMetrics } from '../../dims/I.mjs';
import { computeReynolds, tickBehaviorTree } from '../../dims/O.mjs';
import {
  readSMetrics, computeEulerCharacteristic, createCellComplex, addCellPoint, addCellLine,
  createSceneTree, growNode, compressNode, expandNode,
} from '../../dims/S.mjs';
import { createAbstractionFlywheel, mountL1Case, runSleepCompression, projectLagrangeFromEvents } from '../../dims/T.mjs';

/** Strip a leading UTF-8 byte order mark from a string. */
export const stripUtf8Bom = (s) => (typeof s === 'string' && s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);

const pid = (args) => (typeof args?.projectId === 'string' && args.projectId ? args.projectId : 'default');
const list = (v) => (Array.isArray(v) ? v : []);
// One authoritative project snapshot reduced to plain inputs that the dimension functions consume.
function inputs(facade, args) {
  const s = facade.getProjectSnapshot(pid(args));
  const coords = s.euler.ok ? Object.keys(s.euler.cells) : [];
  const subjects = s.lagrange.ok ? Object.keys(s.lagrange.trajectories) : [];
  const events = s.euler.ok ? s.euler.totalEvents : 0;
  return { s, coords, subjects, events };
}
const stepsOf = (tr) => list(Array.isArray(tr) ? tr : tr?.steps).map((x) => x?.coord).filter((c) => typeof c === 'string');
const cellComplex = (coords) => {
  const cx = createCellComplex();
  coords.forEach((c) => addCellPoint(cx, c));
  for (let i = 1; i < coords.length; i += 1) addCellLine(cx, `l${i}`, coords[i - 1], coords[i]);
  return cx;
};
// Caller-supplied topology: args.edges (array of {id,from,to,weight}) and/or args.adjacency ({node: [next...]}).
const edgesOf = (args) => {
  if (Array.isArray(args?.edges)) return args.edges;
  const adj = args?.adjacency && typeof args.adjacency === 'object' ? args.adjacency : {};
  return Object.entries(adj).flatMap(([from, tos]) => list(tos).map((to) => ({ from, to })));
};
const adjacencyOf = (args) => {
  if (args?.adjacency && typeof args.adjacency === 'object' && !Array.isArray(args.adjacency)) return args.adjacency;
  const adj = {};
  for (const e of edgesOf(args)) (adj[e?.from] ??= []).push(e?.to);
  return adj;
};
const conduit = (args) => {
  const g = createConduitGraph();
  edgesOf(args).forEach((e, i) => {
    addConduitEdge(g, { id: e?.id ?? `e${i + 1}`, from: e?.from, to: e?.to, weight: e?.weight ?? 0.5, trace: 1 });
  });
  return g;
};
const candidatesOf = (args, n) => (Array.isArray(args?.candidates) ? args.candidates : [
  { id: 'keep', P: 0.5, C: 0.6, O: 0.5, L: 0.5, I: 0.5 },
  { id: 'advance', P: 0.8, C: Math.min(1, 0.5 + 0.05 * n), O: 0.3, L: 0.6, I: 0.4 },
]);
const claimStore = (coords) => {
  const store = createConfirmationStore();
  coords.forEach((c, i) => {
    assertClaim(store, { id: `c${i}`, scope: c, claim: `seen:${c}`, verbatimRef: 'snapshot', derivedFrom: [], now: 0 });
  });
  return store;
};
// Single production gate: the facade owns the policy and the used-token set; MCP never builds its own.
const gateVerdict = (facade, args) => {
  const action = args?.action && typeof args.action === 'object' ? args.action : { capability: 'read', target: 'x', reversibility: 'R0' };
  return facade.evaluateGate(action);
};
// L1 cases: caller-supplied args.cases, else the real snapshot events (coord, subject, event id) without invented outcomes.
const casesOf = (s, args) => {
  if (Array.isArray(args?.cases)) return args.cases;
  const tr = s.lagrange.ok ? s.lagrange.trajectories : {};
  return Object.entries(tr).flatMap(([subject, steps]) => list(steps).map((st) => ({
    id: st.eventId, cue: st.coord, action: subject, outcome: 'recorded', contextKey: s.projectId, evidenceRef: String(st.eventId),
  })));
};
const flywheelReport = (s, args) => {
  const fw = createAbstractionFlywheel();
  const mounted = casesOf(s, args).map((c) => mountL1Case(fw, c));
  return { caseCount: fw.l1.length, rejected: mounted.filter((m) => !m.ok).length, compression: runSleepCompression(fw) };
};
const def = (name, description, dimension, domainKind, fn) => ({
  name, description,
  run: (facade, args) => ({ dimension, domainKind, tool: name, ...fn(inputs(facade, args), args, facade) }),
});

const C_TOOLS = [
  def('belief_digest_status', 'Belief digest status', 'C', 'belief_digest', ({ coords }) => ({
    metrics: readCMetrics(claimStore(coords), coords.length ? coords.map(() => 1) : [0.5, 0.5]), claimCount: coords.length,
  })),
  def('epistemic_entrenchment_status', 'Epistemic entrenchment status', 'C', 'entrenchment', ({ coords }, args) => ({
    grounded: computeDungGrounded({ args: list(args?.args).length ? args.args : coords, attacks: list(args?.attacks) }),
  })),
  def('epistemic_refinery_status', 'Epistemic refinery status', 'C', 'refinery_closure', ({ s, coords, subjects }) => {
    const incidence = Object.fromEntries(subjects.map((u) => [u, stepsOf(s.lagrange.trajectories[u])]));
    const context = { objects: subjects, attributes: coords, incidence };
    return { closure: computeFcaClosure(context, coords.slice(0, 1)), objectCount: subjects.length, attributeCount: coords.length };
  }),
  def('epistemic_translate', 'Epistemic translate', 'C', 'horizon_translate', ({ coords }, args) => {
    const visible = list(args?.visible).length ? args.visible : coords.slice(0, Math.ceil(coords.length / 2));
    return { horizon: extractHorizon(coords, visible) };
  }),
];

const G_TOOLS = [
  def('guard', 'Guard status', 'G', 'hard_gate', (_i, args, facade) => {
    const verdict = gateVerdict(facade, args);
    return { verdict, metrics: readGMetrics([verdict]) };
  }),
  def('cage_morph_eval', 'Cage morph evaluation', 'G', 'cage_reversibility', (_i, args, facade) => {
    const table = REVERSIBILITY_LEVELS.map((lvl) => {
      const capability = String(args?.capability ?? 'local_write');
      const v = gateVerdict(facade, { action: { capability, target: String(args?.target ?? 'x'), reversibility: lvl } });
      return { level: lvl, allow: v.allow, code: v.code };
    });
    return { table, maxAllowed: table.filter((r) => r.allow).map((r) => r.level).pop() ?? null };
  }),
];

const P_TOOLS = [
  def('five_d_locate', 'Locate in five dimensions', 'P', 'pareto_locate', ({ coords }, args) => {
    const r = paretoFrontier5D(candidatesOf(args, coords.length));
    return { frontier: r.frontier.map((c) => c.id), needConfirm: r.needConfirm.map((c) => c.id), directions: r.directions };
  }),
  def('governor_mediate', 'Governor mediation', 'P', 'governor_gradient', ({ coords, events }, args) => ({
    gradient: computePotentialGradient({
      target: args?.target ?? { P: 1, C: 1 },
      current: args?.current ?? { P: 0.5, C: Math.min(1, events / 10 + coords.length / 10) },
    }),
  })),
  def('graymodel', 'Gray model', 'P', 'gray_potential', ({ events }) => ({
    gradient: computePotentialGradient({ target: { events: events + 1 }, current: { events } }), horizonSteps: 1,
  })),
];

const L_TOOLS = [
  def('conduit_net_status', 'Conduit net status', 'L', 'conduit_net', (_i, args) => ({ metrics: readLMetrics(conduit(args)) })),
  def('creative_bridge', 'Creative bridge', 'L', 'reachability_bridge', (_i, args) => ({
    reach: analyzeReachability(adjacencyOf(args), args?.start, args?.goal), nodes: Object.keys(adjacencyOf(args)).length,
  })),
  def('cognitive_manifold_check', 'Cognitive manifold check', 'L', 'sheaf_manifold', ({ s, subjects }) => ({
    glue: checkSheafGlue(subjects.map((u) => ({ id: u, values: { projectId: s.projectId } }))),
  })),
  def('umwelt_plan', 'Umwelt plan', 'L', 'umwelt_plasticity', (_i, args) => {
    const g = conduit(args);
    const edgeId = args?.edgeId ?? Object.keys(g.edges)[0];
    const reach = analyzeReachability(adjacencyOf(args), args?.start, args?.goal);
    return {
      plasticity: applyConduitPlasticity(g, { edgeId, dt: 1, reward: 0.5 }), edgeCount: Object.keys(g.edges).length,
      reachable: reach.reachable, pathCount: reach.pathCount,
    };
  }),
];

const I_TOOLS = [
  def('closure_ledger_status', 'Closure ledger status', 'I', 'closure_attention', ({ s, coords }) => {
    const bank = createAttentionBank({ capacity: 3 });
    coords.forEach((c) => allocateAttention(bank, c, s.euler.cells[c]?.count ?? 1));
    return { metrics: readIMetrics(bank, createDelayedUcb()), focus: [...bank.focus] };
  }),
  def('compose_modes', 'Compose modes', 'I', 'compose_ucb', (_i, args) => ({
    decision: chooseAction(createDelayedUcb(), {
      contextBucket: String(args?.bucket ?? 'default'), actions: list(args?.actions).length ? args.actions : ['explore', 'exploit'],
    }),
  })),
];

const O_TOOLS = [
  def('shift_board_status', 'Shift board status', 'O', 'shift_reynolds', ({ coords, events }) => ({
    reynolds: computeReynolds({ driveI: events, inertia: 1, damping: Math.max(1, coords.length) }),
  })),
  def('route_compute_op', 'Evaluate a route for a viewpoint', 'O', 'route_behavior', (_i, args, facade) => {
    const route = facade.evaluateRoute({ viewpoint: args?.viewpoint, blocked: list(args?.blocked) });
    const tree = { type: 'sequence', id: 'root', children: [{ type: 'condition', id: 'has_route', check: () => route.chosen !== null }] };
    return { route, behavior: tickBehaviorTree(tree, { route }) };
  }),
];

const S_TOOLS = [
  def('compile_state_view', 'Compile state view', 'S', 'state_view', ({ s, coords }) => ({
    metrics: readSMetrics(s.state, cellComplex(coords)),
  })),
  def('world_atlas_status', 'World atlas status', 'S', 'atlas_euler', ({ coords }) => ({
    euler: computeEulerCharacteristic(cellComplex(coords)), pointCount: coords.length,
  })),
  def('world_zoom', 'World zoom', 'S', 'scene_zoom', ({ coords }) => {
    const tree = createSceneTree();
    coords.forEach((c) => growNode(tree, { id: c, rawRef: `raw:${c}` }));
    if (coords.length) compressNode(tree, coords[0], 'zoomed out');
    return { nodeCount: Object.keys(tree.nodes).length, compressed: Object.values(tree.nodes).filter((n) => n.compressed).length };
  }),
  def('lossless_localize', 'Lossless localization', 'S', 'lossless_localize', ({ coords }) => {
    const tree = createSceneTree();
    const first = coords[0] ?? 'none';
    growNode(tree, { id: first, rawRef: `raw:${first}` });
    compressNode(tree, first, 'summary');
    const back = expandNode(tree, first);
    return { rawRefKept: back.ok && back.node.rawRef === `raw:${first}`, localized: first };
  }),
];

const T_TOOLS = [
  def('del_coherence_check', 'Coherence check', 'T', 'sleep_coherence', ({ s }, args) => ({
    ...flywheelReport(s, args), conservationOk: s.etConservation.ok,
  })),
  def('redescribe_logic', 'Redescribe logic', 'T', 'lagrange_redescribe', ({ s }, args) => ({
    ...flywheelReport(s, args),
    trajectories: s.lagrange.ok ? Object.keys(s.lagrange.trajectories).length : 0, totalSteps: s.lagrange.ok ? s.lagrange.totalSteps : 0,
    emptyProjectionOk: projectLagrangeFromEvents([]).ok,
  })),
  def('handoff', 'Handoff state', 'T', 'handoff_state', ({ s, subjects }) => ({
    projectId: s.projectId, revision: s.revision, subjects, conservationOk: s.etConservation.ok,
  })),
];

const E_TOOLS = [
  def('world_health', 'World health', 'E', 'world_health', ({ s, coords, events }, _a, facade) => ({
    revision: s.revision, events, coordCount: coords.length, conservationOk: s.etConservation.ok, healthy: s.etConservation.ok,
    selfCapabilities: facade.getSelfCapabilities(),
  })),
  def('detect_host_tools', 'Detect host tools', 'E', 'host_tools', (_i, _a, facade) => ({ learning: facade.learningStatus() })),
];

const INGEST = {
  name: 'ingest_to_logic', description: 'Ingest a local repository',
  run: (facade, args) => {
    const maxFiles = args?.maxFiles !== undefined ? Number(args.maxFiles) : 200;
    const r = facade.ingestRepo(String(args?.rootDir ?? '.'), { maxFiles });
    if (r.ok === false) return { ok: false, tool: 'ingest_to_logic', code: r.code, result: r };
    return {
      ok: true, dimension: 'S', domainKind: 'repo_ingest', tool: 'ingest_to_logic',
      filesCount: r.files.length, fileCount: r.files.length, completeness: r.completeness, unresolvedImports: r.unresolvedImports,
      missingImports: r.missingImports, adjacency: r.adjacency,
    };
  },
};

const TOOLS = [...C_TOOLS, ...G_TOOLS, ...P_TOOLS, ...L_TOOLS, ...I_TOOLS, ...O_TOOLS, ...S_TOOLS, ...T_TOOLS, ...E_TOOLS, INGEST];

// Tools that mutate persistent state; none today (all 27 are analysis-only), listed so ESB can refuse them.
const WRITE_TOOLS = new Set();

export function createMcpRegistry({ facade }) {
  const byName = new Map(TOOLS.map((t) => [t.name, t]));
  return {
    isReadOnly: (name) => !WRITE_TOOLS.has(name),
    list: () => ({ ok: true, tools: TOOLS.map(({ name, description }) => ({ name, description })) }),
    call(name, args) {
      const tool = byName.get(name);
      if (!tool) return { ok: false, code: 'UNKNOWN_TOOL', tool: name };
      const out = tool.run(facade, args ?? {});
      if (out && out.ok === false) return out;
      return { ok: true, tool: name, result: out };
    },
  };
}
