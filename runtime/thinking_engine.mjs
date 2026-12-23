// runtime/thinking_engine.mjs - unified runtime owner for portable memory vault, company map projection,
// thinking collapse (reusing legitimacy.mjs planOptimalSteps & projectStateAxis + fractal_tree.mjs assertClosurePoint),
// and spatial grounding maps (zero duplicated Dijkstra/projection algorithms!).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { planOptimalSteps, projectStateAxis } from './legitimacy.mjs';
import { createEvidenceDag, addEvidenceNode, assertClosurePoint, retractEvidence } from '../kernel/fractal_tree.mjs';
import { revokeSkillsByEvidence } from './learning.mjs';
export { buildSupervisorBrief, recordScopedFeedback, createAttentionStackStore,
  decomposeConflictAndContradiction, detectBaselineDrift, computeEpistemicConfidence } from './supervisor_brief.mjs';
export { dispatchExtendedRoute, buildEgoSelfDirective, recordLiveFlowEvent } from './http_ext_routes.mjs';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
const inside = (root, cand) => {
  const r = fold(root);
  return fold(cand) === r || fold(cand).startsWith(r.endsWith(path.sep) ? r : r + path.sep);
};
const atomicWrite = (target, data) => {
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data); fs.renameSync(tmp, target);
};
const canon = (v) => (Array.isArray(v) ? v.map(canon)
  : (v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v));
const digest = (v) => sha256(JSON.stringify(canon(v)));

export function retractEvidenceAndCascade({ projects, learning }, pid, targetId, reason = 'evidence_retracted') {
  const key = String(pid ?? 'default');
  const id = String(targetId ?? '').trim();
  const p = projects?.get(key);
  const r = p?.dag ? retractEvidence(p.dag, id) : { ok: true, retractedIds: [id], persistedDag: false };
  const cascade = learning && r.ok ? revokeSkillsByEvidence(learning, r.retractedIds, { reason }) : { ok: true, revokedSkillIds: [] };
  if (p && !p.dag) p.dag = createEvidenceDag();
  return { ...r, ...cascade };
}

export function verifyAdapterContract({ name = 'unnamed', protocol = 'mcp', cases = [] } = {}) {
  const drifts = [];
  if (!Array.isArray(cases) || cases.length === 0) {
    return { ok: true, name, protocol, status: 'RED', drifts: [{ index: -1, reason: 'EMPTY_CONTRACT_CASES' }] };
  }
  cases.forEach((c, index) => {
    if (JSON.stringify(canon(c?.actual)) !== JSON.stringify(canon(c?.expect))) {
      drifts.push({ index, reason: 'OUTPUT_DRIFT', expected: c?.expect, actual: c?.actual });
    }
  });
  return { ok: true, name, protocol, status: drifts.length === 0 ? 'GREEN' : 'DRIFTED', drifts };
}

export function loadCompanyMapProjection(contractPath, view = 'human') {
  const raw = JSON.parse(fs.readFileSync(contractPath, 'utf8'));
  const normView = ['human', 'ai', 'all'].includes(view) ? view : 'human';
  const depts = (Array.isArray(raw.departments) ? raw.departments : []).map((d) => {
    const routes = (Array.isArray(d.routes) ? d.routes : []).filter((r) => {
      if (normView === 'all') return true;
      if (normView === 'human') return r.audience === 'human' || r.audience === 'both';
      return (r.audience === 'ai' || r.audience === 'both') && r.danger !== 'destructive';
    });
    return {
      id: d.id, nameZh: d.nameZh, nameEn: d.nameEn, missionZh: d.missionZh, missionEn: d.missionEn,
      tracks: d.tracks || [], pages: d.pages || [], routes,
    };
  });
  const totalMappedRoutes = (raw.departments || []).reduce((n, d) => n + (d.routes || []).length, 0);
  const totalTracks = (raw.departments || []).reduce((n, d) => n + (d.tracks || []).length, 0);
  return {
    ok: true, schema: raw.schema, version: raw.version, view: normView,
    principle: raw.principle, departments: depts,
    coverage: { totalDepartments: depts.length, totalTracks, totalMappedRoutes },
  };
}

export function buildSpatialThinkingMap(repoRoot, input = {}) {
  const stateId = String(input.stateId ?? '').trim() || 'default';
  const directive = String(input.directive ?? '').trim();
  const sources = [...new Set((Array.isArray(input.sources) ? input.sources : []).map(String).filter(Boolean))];
  const tools = [...new Set((Array.isArray(input.tools) ? input.tools : []).map(String).filter(Boolean))];
  const residualKeys = [...new Set((Array.isArray(input.residualKeys) ? input.residualKeys : []).map(String).filter(Boolean))];
  const nodes = [{ id: 'dir_0', kind: 'directive', label: directive || stateId, x: 110, y: 180, verified: Boolean(directive) }];
  const edges = [];
  const dag = createEvidenceDag();
  const requiredEvidenceIds = [];

  sources.forEach((src, i) => {
    const abs = path.resolve(repoRoot, src);
    const verified = inside(path.resolve(repoRoot), abs) && fs.existsSync(abs);
    const id = `src_${i}`;
    nodes.push({ id, kind: 'source', label: src, x: 320, y: 70 + i * 75, verified });
    edges.push({ from: 'dir_0', to: id, kind: 'requires_read' });
    requiredEvidenceIds.push(id);
    if (verified) addEvidenceNode(dag, { id, version: 1, supportGroups: [] });
  });
  tools.forEach((tl, i) => {
    const id = `tool_${i}`;
    nodes.push({ id, kind: 'tool', label: tl, x: 320, y: 240 + i * 70, verified: true });
    edges.push({ from: 'dir_0', to: id, kind: 'equips' });
  });
  const stepSpecs = [
    { id: 'step_ground', label: '读源码与核对契约' },
    { id: 'step_collapse', label: '空间铺点后受控坍缩' },
    { id: 'step_verify', label: '真测与实机验收' },
  ];
  stepSpecs.forEach((s, i) => {
    nodes.push({ id: s.id, kind: 'step', label: s.label, x: 560, y: 90 + i * 100, verified: true });
    if (i > 0) edges.push({ from: stepSpecs[i - 1].id, to: s.id, kind: 'sequence' });
  });
  sources.forEach((_s, i) => edges.push({ from: `src_${i}`, to: 'step_ground', kind: 'grounds' }));
  tools.forEach((_t, i) => edges.push({ from: `tool_${i}`, to: 'step_verify', kind: 'verifies' }));
  residualKeys.forEach((rk, i) => {
    const id = `res_${i}`;
    nodes.push({ id, kind: 'residual', label: `剩余r: ${rk}`, x: 780, y: 110 + i * 80, verified: false });
    edges.push({ from: id, to: 'step_collapse', kind: 'tensions' });
  });
  const closure = assertClosurePoint(dag, { candidateId: stateId, requiredEvidenceIds, openResidualKeys: residualKeys });
  const antiEasyWarnings = [];
  if (residualKeys.length > 0) {
    antiEasyWarnings.push(`存在 ${residualKeys.length} 个未投影剩余维度 (${residualKeys.join(', ')})，严禁直接走最省事的线性捷径！`);
  }
  const missingSources = nodes.filter((n) => n.kind === 'source' && !n.verified).map((n) => n.label);
  if (missingSources.length > 0) {
    antiEasyWarnings.push(`源码路径未在磁盘查实: ${missingSources.join(', ')}（严禁凭猜测规划！）`);
  }
  const collapseTrace = ['DIRECTIVE_PARSE', 'SOURCE_GROUND', 'TOOL_EQUIP', 'RESIDUAL_TENSION_CHECK', 'COLLAPSE_READY'];
  return { ok: true, graph: { stateId, directive, nodes, edges, antiEasyWarnings, collapseTrace, closure } };
}

export function createThinkingCollapseStore(dataDir) {
  const file = path.join(dataDir, 'thinking_collapses.json');
  const readAll = () => {
    if (!fs.existsSync(file)) return { seq: 0, byKey: {} };
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (err) { throw new Error('THINKING_STORE_CORRUPT: ' + err.message); }
  };
  const keyOf = (pid, sid) => `${String(pid || 'default')}::${String(sid || 'default')}`;

  function collapse(pid, input = {}, stateSnapshot = null) {
    const stateId = String(input.stateId ?? '').trim() || 'default';
    const targetNode = String(input.targetNode ?? 'done').trim();
    const axes = [...new Set((Array.isArray(input.axes) ? input.axes : []).map(String).filter(Boolean))];
    const taboos = [...new Set((Array.isArray(input.taboos) ? input.taboos : []).map(String).filter(Boolean))];
    const tabooSet = new Set(taboos);
    const budget = Number.isFinite(Number(input.budget)) ? Number(input.budget) : Infinity;

    // Reuse runtime/legitimacy.mjs::projectStateAxis (single authoritative projection!)
    const facts = stateSnapshot?.ok && stateSnapshot.facts ? stateSnapshot.facts : {};
    const tempSpace = { activeId: stateId, epoch: 1, packages: new Map([[stateId, { id: stateId, rev: 0, facts }]]) };
    const proj = projectStateAxis(tempSpace, stateId, axes);
    const pruned = [];
    const actions = [];
    const byId = new Map();
    for (const c of Array.isArray(input.candidates) ? input.candidates : []) {
      const tags = Array.isArray(c.tags) ? c.tags.map(String) : [];
      const hitTaboo = c.taboo === true || tags.some((t) => tabooSet.has(t));
      const cost = Number(c.cost);
      if (hitTaboo) { pruned.push({ id: c.id, title: c.title ?? c.id, reason: 'TABOO_MATCH' }); continue; }
      if (!Number.isFinite(cost) || cost < 0) { pruned.push({ id: c.id, title: c.title ?? c.id, reason: 'INVALID_COST' }); continue; }
      const item = { ...c, from: String(c.from ?? stateId), to: String(c.to ?? targetNode), cost };
      byId.set(item.id, item);
      actions.push(item);
    }

    // Reuse runtime/legitimacy.mjs::planOptimalSteps (single authoritative Dijkstra!)
    const plan = planOptimalSteps({ start: stateId, goal: targetNode, actions, budget });
    const steps = (plan.steps || []).map((id) => {
      const e = byId.get(id) ?? { id, title: id, from: stateId, to: targetNode, cost: 0 };
      return { id: e.id, title: e.title ?? e.id, from: e.from, to: e.to, cost: e.cost };
    });

    // Check volumetric closure via kernel/fractal_tree.mjs::assertClosurePoint
    const dag = createEvidenceDag();
    addEvidenceNode(dag, { id: 'plan_optimal', version: 1, supportGroups: [] });
    const closure = assertClosurePoint(dag, {
      candidateId: targetNode,
      requiredEvidenceIds: plan.status === 'OPTIMAL' ? ['plan_optimal'] : ['plan_unreachable'],
      earlierCandidates: pruned.map((p) => ({ id: p.id, refuted: true, reason: p.reason })),
      openResidualKeys: proj.residualKeys,
    });

    const doc = readAll();
    const k = keyOf(pid, stateId);
    if (!Array.isArray(doc.byKey[k])) doc.byKey[k] = [];
    const record = {
      branchId: 'br_' + (++doc.seq),
      parentBranchId: input.parentBranchId ? String(input.parentBranchId) : null,
      stateId, targetNode, axes, taboos,
      overrideDirective: String(input.overrideDirective ?? '').trim() || null,
      status: plan.status, totalCost: plan.totalCost,
      steps, pruned, horizon: proj.horizon, residualKeys: proj.residualKeys,
      collapsedWarning: proj.collapsedWarning, closure, at: Date.now(),
    };
    doc.byKey[k].push(record);
    doc.byKey[k] = doc.byKey[k].slice(-50);
    fs.mkdirSync(dataDir, { recursive: true });
    atomicWrite(file, Buffer.from(JSON.stringify(doc), 'utf8'));
    return { ok: true, projectId: String(pid || 'default'), collapse: record };
  }

  function history(pid, stateId) {
    const doc = readAll();
    const branches = stateId ? (doc.byKey[keyOf(pid, stateId)] ?? [])
      : Object.entries(doc.byKey).filter(([k]) => k.startsWith(`${String(pid || 'default')}::`)).flatMap(([, arr]) => arr);
    return { ok: true, projectId: String(pid || 'default'), stateId: stateId || null, branches };
  }
  return { collapse, history };
}

export function createMemoryVaultStore(dataDir) {
  const schema = 'newtype.portable_memory.v1';
  const vaultFile = path.join(dataDir, 'portable_vault.json');
  const emptyDoc = () => ({
    persona: { name: '', language: 'zh', style: 'direct_no_fluff', priorities: [], taboos: [], preferences: [] },
    experiences: [], lessons: [], updatedAt: 0,
  });
  const loadAll = () => {
    if (!fs.existsSync(vaultFile)) return {};
    try { return JSON.parse(fs.readFileSync(vaultFile, 'utf8')); }
    catch (err) { throw new Error('PORTABLE_VAULT_CORRUPT: ' + err.message); }
  };
  const load = (pid) => {
    if (pid == null || !String(pid).trim()) throw new Error('MISSING_PROJECT_ID');
    const all = loadAll();
    return Object.hasOwn(all, String(pid)) ? all[String(pid)] : emptyDoc();
  };
  const save = (pid, doc) => {
    fs.mkdirSync(dataDir, { recursive: true });
    const all = loadAll();
    doc.updatedAt = Date.now();
    Object.defineProperty(all, String(pid), { value: doc, enumerable: true, writable: true, configurable: true });
    atomicWrite(vaultFile, Buffer.from(JSON.stringify(all), 'utf8'));
  };
  const append = (target, items, key = digest) => {
    const seen = new Set(target.map(key));
    const before = target.length;
    for (const item of Array.isArray(items) ? items : []) {
      if (item == null) continue;
      const id = key(item);
      if (seen.has(id)) continue;
      seen.add(id);
      target.push(item);
    }
    return target.length - before;
  };
  const mergePersona = (persona, input, combine = false) => {
    for (const field of Object.keys(persona)) {
      const val = input?.[field];
      if (val == null) continue;
      if (!Array.isArray(persona[field])) persona[field] = val;
      else if (Array.isArray(val)) {
        if (!combine) persona[field] = [];
        append(persona[field], val);
      }
    }
  };
  const merge = (pid, doc, input) => {
    const addedExperiences = append(doc.experiences, input?.experiences, (e) => e.id ?? `${e.scene}|${e.trap}`);
    const addedLessons = append(doc.lessons, input?.lessons, (l) => l.id ?? l.text ?? l);
    append(doc.persona.taboos, input?.taboos);
    append(doc.persona.preferences, input?.preferences);
    save(pid, doc);
    const totals = {
      experiences: doc.experiences.length, lessons: doc.lessons.length,
      taboos: doc.persona.taboos.length, preferences: doc.persona.preferences.length,
    };
    return { ok: true, projectId: pid, addedExperiences, addedLessons, totals };
  };
  return {
    setPersona(pid, input = {}) {
      const doc = load(pid);
      mergePersona(doc.persona, input);
      save(pid, doc);
      return { ok: true, projectId: pid, persona: doc.persona };
    },
    importMemory: (pid, input = {}) => merge(pid, load(pid), input),
    exportBundle(pid) {
      const payload = load(pid);
      return { ok: true, projectId: pid, bundle: { schema, exportedAt: Date.now(), sha256: digest(payload), payload } };
    },
    importBundle(pid, bundle) {
      if (bundle?.schema !== schema || !bundle?.payload || typeof bundle?.sha256 !== 'string') {
        return { ok: false, code: 'INVALID_BUNDLE' };
      }
      if (digest(bundle.payload) !== bundle.sha256) return { ok: false, code: 'BUNDLE_HASH_MISMATCH' };
      const doc = load(pid);
      mergePersona(doc.persona, bundle.payload.persona, true);
      return { ok: true, projectId: pid, totals: merge(pid, doc, bundle.payload).totals };
    },
    getVault(pid, opts = {}) {
      const { persona, experiences, lessons } = load(pid);
      const q = String(opts.q ?? '').trim().toLowerCase();
      const match = (item) => !q || JSON.stringify(item).toLowerCase().includes(q);
      const totals = {
        allExperiences: experiences.length, allLessons: lessons.length,
        taboos: persona.taboos.length, preferences: persona.preferences.length,
      };
      return { ok: true, projectId: pid, persona, experiences: experiences.filter(match), lessons: lessons.filter(match), totals };
    },
  };
}
