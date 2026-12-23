// Axiom three: recursive fractal tree guarding root-goal drift and gate escalation, plus an evidence support DAG.

const fail = (code, message) => ({ ok: false, code, message });
const isSubset = (child, parent) => Array.isArray(child) && child.every((g) => parent.includes(g));
const isText = (v) => typeof v === 'string' && v.trim().length > 0;

export function createFractalTree({ rootGoal, gate }) {
  const rootId = 'root';
  const root = Object.freeze({ id: rootId, parentId: null, kind: 'root', rootGoal, gate: [...gate], childIds: [] });
  return Object.freeze({
    rootGoal, rootId, nodes: Object.freeze({ [rootId]: root }), resistances: Object.freeze([]),
  });
}

function checkBranch(tree, branch) {
  const parent = tree.nodes[branch.parentId];
  if (!parent) return fail('UNKNOWN_PARENT', `no parent ${branch.parentId}`);
  if (parent.revoked === true) return fail('BRANCH_REVOKED', `parent ${branch.parentId} is revoked`);
  if (tree.nodes[branch.id]) return fail('DUPLICATE_NODE', `node exists ${branch.id}`);
  if (branch.rootGoal !== tree.rootGoal) return fail('ROOT_GOAL_DRIFT', 'branch rootGoal differs from tree rootGoal');
  if (!isSubset(branch.gate, parent.gate)) return fail('GATE_ESCALATION_FORBIDDEN', 'branch gate exceeds parent gate');
  return null;
}

export function extendBranch(tree, branch) {
  const bad = checkBranch(tree, branch);
  if (bad) return bad;
  const parent = tree.nodes[branch.parentId];
  const node = Object.freeze({
    ...branch,
    gate: [...branch.gate],
    residual: [...(branch.residual ?? [])],
    childIds: [],
    rootIntentRef: tree.rootGoal,
    revoked: false,
  });
  const nextParent = Object.freeze({ ...parent, childIds: [...parent.childIds, branch.id] });
  const next = Object.freeze({
    ...tree,
    nodes: Object.freeze({ ...tree.nodes, [parent.id]: nextParent, [node.id]: node }),
  });
  const patch = { treeNode: node, parentId: parent.id };
  return { ok: true, tree: next, proposal: { eventType: 'TREE_EXTEND', patch } };
}

function descendantIds(tree, id) {
  const out = [];
  const stack = [id];
  while (stack.length > 0) {
    const cur = tree.nodes[stack.pop()];
    if (!cur) continue;
    out.push(cur.id);
    for (const cid of cur.childIds ?? []) stack.push(cid);
  }
  return out;
}

// Reclaim scope: revoke a branch and every descendant regardless of local KPI.
export function revokeBranch(tree, branchId, { reason = 'revoked', localKpi = null } = {}) {
  const target = tree.nodes[branchId];
  if (!target || branchId === tree.rootId) return fail('CANNOT_REVOKE', `cannot revoke ${branchId}`);
  const revokedAt = Date.now();
  const nextNodes = { ...tree.nodes };
  for (const id of descendantIds(tree, branchId)) {
    nextNodes[id] = Object.freeze({ ...tree.nodes[id], revoked: true, revokedReason: reason, revokedAt, revokedLocalKpi: localKpi });
  }
  const next = Object.freeze({ ...tree, nodes: Object.freeze(nextNodes) });
  return { ok: true, tree: next };
}

export function listActiveBranches(tree) {
  return Object.values(tree.nodes).filter((n) => n.id !== tree.rootId && n.revoked !== true).map((n) => n.id);
}

// Lateral reality-resistance blackboard: sibling branches read/write shared resistances directly.
export function postResistance(tree, { fromBranch, kind, detail, evidenceRef } = {}) {
  const node = tree.nodes[fromBranch];
  if (!node || node.revoked === true) return fail('UNKNOWN_BRANCH', `branch ${fromBranch} missing or revoked`);
  if (![kind, detail, evidenceRef].every(isText)) return fail('INVALID_RESISTANCE', 'kind, detail, evidenceRef required');
  const entry = Object.freeze({ fromBranch, kind, detail, evidenceRef, at: Date.now() });
  const next = Object.freeze({ ...tree, resistances: Object.freeze([...(tree.resistances ?? []), entry]) });
  return { ok: true, tree: next };
}

export function readResistances(tree, { excludeBranch = null } = {}) {
  const list = tree.resistances ?? [];
  return excludeBranch === null ? [...list] : list.filter((r) => r.fromBranch !== excludeBranch);
}

export const createEvidenceDag = () => ({ nodes: new Map() });

export function addEvidenceNode(dag, { id, version, supportGroups = [] }) {
  const groups = supportGroups.map((g) => g.map((r) => ({ premiseId: r.premiseId, version: r.version })));
  dag.nodes.set(id, { id, version, supportGroups: groups, active: true });
  return { ok: true, id };
}

const premiseHolds = (dag, grounded, req) => {
  const p = dag.nodes.get(req.premiseId);
  return Boolean(p) && p.active && p.version === req.version && grounded.has(req.premiseId);
};

// Least fixpoint of rooted support: base nodes are roots; a derived node is grounded when one whole group is grounded.
function groundedSet(dag) {
  const grounded = new Set();
  for (const n of dag.nodes.values()) {
    if (n.active && n.supportGroups.length === 0) grounded.add(n.id);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of dag.nodes.values()) {
      if (!n.active || grounded.has(n.id) || n.supportGroups.length === 0) continue;
      if (n.supportGroups.some((g) => g.every((r) => premiseHolds(dag, grounded, r)))) {
        grounded.add(n.id);
        changed = true;
      }
    }
  }
  return grounded;
}

function propagate(dag, retractedIds) {
  const grounded = groundedSet(dag);
  for (const n of dag.nodes.values()) {
    if (n.active && !grounded.has(n.id)) {
      n.active = false;
      retractedIds.push(n.id);
    }
  }
}

export function retractEvidence(dag, targetId) {
  const target = dag.nodes.get(targetId);
  if (!target) return fail('UNKNOWN_EVIDENCE', `no evidence ${targetId}`);
  const retractedIds = [];
  if (target.active) {
    target.active = false;
    retractedIds.push(targetId);
    propagate(dag, retractedIds);
  }
  return { ok: true, retractedIds, proposal: { eventType: 'EVIDENCE_RETRACT', patch: { retractedIds } } };
}

// Volumetric closure gate: blocks premature edge closure unless evidence fixed point holds,
// earlier competing candidates are refuted, and residual tension r has been explicitly resolved.
export function assertClosurePoint(dag, {
  candidateId = '',
  requiredEvidenceIds = [],
  earlierCandidates = [],
  openResidualKeys = [],
} = {}) {
  const grounded = groundedSet(dag);
  const ungrounded = [...new Set(requiredEvidenceIds.map(String).filter(Boolean))]
    .filter((id) => !grounded.has(id));
  if (ungrounded.length > 0) {
    return { ok: false, code: 'PREMATURE_CLOSURE_UNGROUNDED', candidateId, ungrounded };
  }
  const unrefutedEarlier = (Array.isArray(earlierCandidates) ? earlierCandidates : [])
    .filter((c) => c && c.refuted !== true)
    .map((c) => String(c.id));
  if (unrefutedEarlier.length > 0) {
    return { ok: false, code: 'PREMATURE_CLOSURE_UNREFUTED_EARLIER', candidateId, unrefutedEarlier };
  }
  const openRes = [...new Set((Array.isArray(openResidualKeys) ? openResidualKeys : []).map(String).filter(Boolean))];
  if (openRes.length > 0) {
    return { ok: false, code: 'PREMATURE_CLOSURE_OPEN_RESIDUAL', candidateId, openResidualKeys: openRes };
  }
  return { ok: true, status: 'VOLUMETRIC_CLOSED', candidateId, groundedCount: grounded.size };
}
