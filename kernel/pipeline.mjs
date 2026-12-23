// Closure pipeline: pure-compute stages first (zero commits on failure), then one atomic commit, then outbound.

import { decodeInbound, encodeOutbound, foldSpace, expandSpace } from './boundary_codec.mjs';
import { linkByGradients, selectNonDominated } from './gradient_linker.mjs';
import { scheduleOperators } from './scheduler.mjs';
import { lensPut } from './lens.mjs';
import { extendBranch } from './fractal_tree.mjs';
import { createEnvelope, verifyProofBundle } from './contract.mjs';
import { commitProposal, actionDigestOf } from './commit.mjs';
import { currentRevision, listProjectEvents } from './journal.mjs';

// Pipeline never sees a secret: it only receives issue/verify handles. Both must be injected, otherwise fail-closed (no fallback issuer).
function resolvePermitHandles(deps) {
  const issue = deps.issuePermit;
  const verify = deps.verifyPermit;
  if (typeof issue !== 'function' || typeof verify !== 'function') return null;
  return { issue, verify };
}

const stageFail = (failedStage, code, message) => ({ ok: false, failedStage, code, message });
const isObj = (v) => v !== null && typeof v === 'object';

// A space legitimately carries its own scope `gate`; rename it so the inbound forgery scan only sees real forgeries.
function renameKey(value, from, to) {
  if (Array.isArray(value)) return value.map((x) => renameKey(x, from, to));
  if (!isObj(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k === from ? to : k, renameKey(v, from, to)]));
}

function decodeStage(rawInput, codec) {
  const wrapped = {
    ...codec,
    decode: (raw) => {
      const p = codec.decode(raw);
      return isObj(p) && p.space !== undefined ? { ...p, space: renameKey(p.space, 'gate', 'spaceGate') } : p;
    },
  };
  const dec = decodeInbound(rawInput, wrapped);
  if (!dec.ok) return stageFail('boundary', dec.code, dec.message);
  const input = dec.payload;
  return { ok: true, input: input.space === undefined ? input : { ...input, space: renameKey(input.space, 'spaceGate', 'gate') } };
}

function collectRawRefs(space, acc = []) {
  if (space.rawRef) acc.push({ rawId: space.rawRef.rawId, sha256: space.rawRef.sha256 });
  for (const c of space.children ?? []) collectRawRefs(c, acc);
  return acc;
}

function boundaryStage(input, deps) {
  if (input.space === undefined) return { ok: true, space: null, rawRefs: [] };
  const folded = foldSpace(input.space, deps.rawStore);
  const expanded = expandSpace(folded, deps.rawStore);
  if (!expanded.ok) return stageFail('boundary', expanded.code, expanded.message);
  return { ok: true, space: expanded.space, rawRefs: collectRawRefs(input.space) };
}

// Recursively require every space.gate to be a subset of its parent's allowed gate (G_child ⊆ G_parent).
// A missing gate inherits the parent's; a present but malformed gate is rejected.
export function checkSpaceGates(space, parentAllowedGate) {
  if (!isObj(space)) return { ok: true };
  let allowed = parentAllowedGate;
  if (space.gate !== undefined) {
    if (!Array.isArray(parentAllowedGate) || !Array.isArray(space.gate) || !space.gate.every((g) => parentAllowedGate.includes(g))) {
      return stageFail('gate', 'GATE_ESCALATION_FORBIDDEN', 'space gate exceeds parent allowed gate');
    }
    allowed = space.gate;
  }
  const children = space.children;
  if (children !== undefined && !Array.isArray(children)) {
    return stageFail('gate', 'GATE_ESCALATION_FORBIDDEN', 'space children malformed');
  }
  for (const c of children ?? []) {
    const r = checkSpaceGates(c, allowed);
    if (!r.ok) return r;
  }
  return { ok: true };
}

function guardStage(input, deps) {
  if (input.requiredEvidenceId !== undefined && deps.dag.nodes.get(input.requiredEvidenceId)?.active !== true) {
    return stageFail('evidence', 'EVIDENCE_PREMISE_INACTIVE', `evidence inactive: ${input.requiredEvidenceId}`);
  }
  const gate = input.requestedGate ?? deps.serverAllowedGate;
  if (!Array.isArray(gate) || !gate.every((g) => deps.serverAllowedGate.includes(g))) {
    return stageFail('gate', 'GATE_ESCALATION_FORBIDDEN', 'requested gate exceeds server allowed gate');
  }
  return { ok: true, gate };
}

function planStage(deps, decoded) {
  const { selected, parked } = linkByGradients(deps.providers, deps.zoomBudget);
  const chosen = selectNonDominated(selected, ['P', 'C']);
  const ids = new Set(chosen.map((c) => c.capabilityId));
  const events = deps.journal && deps.world?.projectId ? listProjectEvents(deps.journal, deps.world.projectId) : [];
  const sched = scheduleOperators((deps.operators ?? []).filter((o) => ids.has(o.id)), {
    strictReads: true, initialKeys: ['raw_input', 'events'],
  });
  if (!sched.ok) return stageFail('schedule', sched.code, sched.message);
  const opCtx = { raw_input: decoded, events };
  const results = [];
  for (const op of sched.order) {
    const output = op.run(opCtx);
    if (output && typeof output.then === 'function') {
      return stageFail('operator', 'OPERATOR_ASYNC_UNSUPPORTED', `operator ${op.id} returned promise`);
    }
    if (!isObj(output) || Array.isArray(output)) return stageFail('operator', 'OPERATOR_BAD_OUTPUT', `operator ${op.id} bad output`);
    Object.assign(opCtx, output);
    results.push({ id: op.id, output });
  }
  return { ok: true, trace: { selectedCount: chosen.length, parkedCount: parked.length, eventsProjected: events.length,
    order: sched.order.map((o) => o.id) }, results };
}

// Fail-closed: a missing or non-array authorizedWriteKeys is an empty write domain, never a self-grant from the patch.
const writeDomain = (deps) => (Array.isArray(deps.authorizedWriteKeys) ? deps.authorizedWriteKeys : []);

function lensStage(input, deps) {
  const world = deps.world;
  const layerId = input.layerId ?? world.layers[0]?.layerId;
  const lensPatch = input.lensPatch ?? {};
  if (input.lensPatch === undefined) return { ok: true, nextWorld: world, layerId, lensPatch };
  // An independently supplied write domain is authoritative; self-granting from the patch itself is legacy fallback only.
  const coord = {
    projectId: world.projectId, subjectId: world.subjectId, layerId,
    allowedKeys: writeDomain(deps), expectedRevision: world.revision,
  };
  const put = lensPut(world, coord, lensPatch);
  if (!put.ok) return stageFail('lens', put.code, put.message);
  return { ok: true, nextWorld: put.nextWorld, layerId, lensPatch };
}

// Same inheritance rule as the journal reducer: open + added - resolved (resolution needs evidenceRef).
export function nextResiduals(open, add, resolve) {
  const addIds = Array.isArray(add) ? add.filter((x) => typeof x === 'string' && x.length > 0) : [];
  const done = new Set((Array.isArray(resolve) ? resolve : [])
    .filter((r) => r && typeof r.id === 'string' && typeof r.evidenceRef === 'string' && r.evidenceRef.trim().length > 0)
    .map((r) => r.id));
  return [...new Set([...(Array.isArray(open) ? open : []), ...addIds])].filter((id) => !done.has(id));
}

function treeStage(input, deps, gate) {
  const branch = {
    id: input.branchId, parentId: input.parentId ?? deps.tree.rootId, kind: 'branch',
    rootGoal: input.goal ?? deps.tree.rootGoal, gate,
    residual: nextResiduals(deps.openResiduals || [], input.residualAdd, input.residualResolve),
  };
  const ext = extendBranch(deps.tree, branch);
  return ext.ok ? ext : stageFail('tree', ext.code, ext.message);
}

function buildEnvelope(input, ctx) {
  const { deps, gate, lens, plan, bound, ext, rev } = ctx;
  const world = deps.world;
  return createEnvelope({
    kind: 'TREE_EXTEND',
    id: input.receiptId,
    scope: {
      projectId: world.projectId, subjectId: world.subjectId, layerId: lens.layerId,
      spaceId: input.space?.spaceId, allowedKeys: writeDomain(deps),
    },
    before: { revision: rev },
    after: { revision: rev + 1 },
    payload: { branchId: input.branchId, nodeId: ext.proposal.patch.treeNode.id, lensPatch: lens.lensPatch, order: plan.trace.order },
    proof: { gate, rawRefs: bound.rawRefs, evidenceId: input.requiredEvidenceId },
  });
}

export function runPipeline(rawInput, deps) {
  const dec = decodeStage(rawInput, deps.codec);
  if (!dec.ok) return dec;
  const input = dec.input;
  if (input.space !== undefined) {
    const sg = checkSpaceGates(input.space, deps.serverAllowedGate);
    if (!sg.ok) return sg;
  }
  const bound = boundaryStage(input, deps);
  if (!bound.ok) return bound;
  const guard = guardStage(input, deps);
  if (!guard.ok) return guard;
  if (input.action !== undefined && typeof deps.hardGateEvaluator !== 'function') {
    return stageFail('gate', 'HARD_GATE_EVALUATOR_MISSING', 'action requested without hard gate evaluator');
  }
  if (input.action !== undefined) {
    const v = deps.hardGateEvaluator(input.action);
    if (!v || v.allow !== true) return stageFail('gate', v?.code || 'GATE_DENIED', 'hard gate denied action');
  }
  const plan = planStage(deps, input);
  if (!plan.ok) return plan;
  const lens = lensStage(input, deps);
  if (!lens.ok) return lens;
  const ext = treeStage(input, deps, guard.gate);
  if (!ext.ok) return ext;
  const projectId = deps.world.projectId;
  const rev = currentRevision(deps.journal, projectId);
  const envelope = buildEnvelope(input, { deps, gate: guard.gate, lens, plan, bound, ext, rev });
  const proof = verifyProofBundle(envelope, { rawStore: deps.rawStore, allowedGate: deps.serverAllowedGate });
  if (!proof.ok) return stageFail('proof', proof.code, proof.message);
  const out = encodeOutbound({ envelope, space: bound.space }, deps.codec, deps.outboundPolicy);
  if (!out.ok) return stageFail('outbound', out.code, out.message);
  const layerNow = lens.nextWorld.layers.find((l) => l.layerId === lens.layerId);
  const worldEntities = layerNow ? structuredClone(layerNow.entities) : undefined;
  // An irreversible (R2+) action's confirm token is consumed inside the commit transaction, never by the pure gate.
  const rawTok = typeof input.action?.confirmToken === 'string' ? input.action.confirmToken.trim() : '';
  const confirmToken = rawTok && ['R2', 'R3'].includes(input.action?.reversibility) ? { confirmToken: rawTok } : {};
  const proposal = {
    projectId, subjectId: deps.world.subjectId, coord: lens.layerId ?? 'root', expectedRevision: rev,
    receiptId: input.receiptId, eventType: 'TREE_EXTEND', ...confirmToken,
    patch: {
      ...ext.proposal.patch, digest: envelope.proof.digest, worldPatch: input.lensPatch || {}, worldEntities,
      residualAdd: input.residualAdd, residualResolve: input.residualResolve,
    },
  };
  // Gate stage passed above: request a permit from the injected mandate handle; commit verifies via the separate handle.
  const handles = resolvePermitHandles(deps);
  if (!handles) return stageFail('gate', 'PERMIT_AUTHORITY_MISSING', 'issuePermit and verifyPermit must both be injected');
  const gatePermit = handles.issue({ projectId, receiptId: input.receiptId, actionDigest: actionDigestOf(proposal) });
  const committed = commitProposal(deps.journal, { ...proposal, gatePermit }, { verifyPermit: handles.verify });
  if (!committed.ok) return stageFail('commit', committed.code, committed.message);
  deps.sealChannel?.appendSeal({
    table: 'gate_verdict', projectId, receiptId: input.receiptId, selfAuditNodeId: 'pipeline_gate', permitId: gatePermit.permitId,
  });
  return { ok: true, envelope, nextWorld: lens.nextWorld, nextTree: ext.tree, outbound: out.encoded, trace: plan.trace };
}
