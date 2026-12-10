// cage-app/task_flow_composer.mjs — 任务流「拆分 / 重组 / 检查点局部重跑」（零外部依赖，复用 core/safe_io.mjs 与 core/project_security_policy.mjs）
// 流 = 原子 DAG 步骤节点：{ id, name, action, spec, dependsOn, checkpointKey, idempotent, rollbackHint }
// checkpointKey = sha256(action + spec + 上游 checkpointKey)：上游任何一环变了，下游检查点自动失效（SagaLLM 式可拆分可重组检查点）。
// 所有函数纯函数：入参不被修改，返回深冻结的新对象；不执行任何命令。
import crypto from 'node:crypto';
import { noteFault } from '../core/safe_io.mjs';
import { parseSafeCommand } from '../core/project_security_policy.mjs';
import { BUILTIN_ACTIONS } from './task_runner.mjs';

const MAX_STEPS = 50;
const MAX_SPEC_CHARS = 20000;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const RESERVED = new Set(['id', 'name', 'action', 'spec', 'dependsOn', 'after', 'afterId', 'run']);
const IDEMPOTENT = new Set(['detect_stack', 'verify_files', 'delay_step']);
const ROLLBACK = {
  detect_stack: '只读，无需回滚',
  verify_files: '只读，无需回滚',
  delay_step: '无副作用，无需回滚',
  run_project_cmd: '命令在项目目录内运行：用版本控制或备份还原被修改的文件',
};
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const hash = (o) => crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 16);

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
  return o;
}
const cloneJson = (v, site) => { try { return JSON.parse(JSON.stringify(v ?? {})); } catch (e) { return noteFault(site, e, null); } };

/** 把一条用户步骤规整成节点草稿（还没有 checkpointKey）；失败返回 { error } */
function draftOf(raw, i, language) {
  const s = typeof raw === 'string' ? { action: raw } : raw;
  if (!s || typeof s !== 'object' || Array.isArray(s) || typeof s.run === 'function') return { error: 'INVALID_STEP', index: i };
  const action = String(s.action || '');
  if (!BUILTIN_ACTIONS.includes(action)) return { error: 'UNKNOWN_ACTION', index: i, action: action.slice(0, 60) };
  const id = s.id === undefined || s.id === null || s.id === '' ? `s${i + 1}` : String(s.id);
  if (!ID_RE.test(id)) return { error: 'INVALID_ID', index: i };
  const own = {}; for (const [k, v] of Object.entries(s)) if (!RESERVED.has(k)) own[k] = v;
  const spec = cloneJson({ ...(s.spec && typeof s.spec === 'object' && !Array.isArray(s.spec) ? s.spec : {}), ...own }, 'task_flow.spec');
  if (!spec || JSON.stringify(spec).length > MAX_SPEC_CHARS) return { error: 'INVALID_SPEC', index: i, id };
  if (action === 'run_project_cmd' && typeof spec.command === 'string') {
    const r = parseSafeCommand(spec.command, { language });
    if (!r.ok) return { error: r.error, index: i, id };
  }
  let deps = null;
  if (s.dependsOn !== undefined) deps = Array.isArray(s.dependsOn) ? s.dependsOn.map(String) : null;
  else if (s.after !== undefined || s.afterId !== undefined) deps = [String(s.afterId ?? s.after)];
  if (s.dependsOn !== undefined && deps === null) return { error: 'INVALID_DEPENDS_ON', index: i, id };
  return { id, name: String(s.name || action).slice(0, 80), action, spec, deps };
}

/** Kahn 拓扑排序；prio 为同层优先序。有环时 cycleNodes 只留环上节点（反复剥掉无下游的节点） */
function topoSort(nodes, prio) {
  const rank = new Map(prio.map((id, i) => [id, i]));
  const indeg = new Map(nodes.map((n) => [n.id, n.dependsOn.length]));
  const down = new Map(nodes.map((n) => [n.id, []]));
  for (const n of nodes) for (const d of n.dependsOn) down.get(d).push(n.id);
  const byRank = (a, b) => (rank.get(a) ?? 1e9) - (rank.get(b) ?? 1e9);
  const ready = nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id).sort(byRank);
  const out = [];
  while (ready.length) {
    const id = ready.shift(); out.push(id);
    for (const c of down.get(id)) { indeg.set(c, indeg.get(c) - 1); if (indeg.get(c) === 0) { ready.push(c); ready.sort(byRank); } }
  }
  if (out.length === nodes.length) return { ok: true, order: out };
  const left = new Set(nodes.map((n) => n.id).filter((id) => !out.includes(id)));
  for (let changed = true; changed;) {
    changed = false;
    for (const id of [...left]) if (!down.get(id).some((c) => left.has(c))) { left.delete(id); changed = true; }
  }
  return fail('CYCLE_DETECTED', { cycleNodes: [...left] });
}

/** 草稿 → 校验 → 拓扑排序 → 计算检查点键 → 深冻结的 flow */
function finalize(drafts, { title, goal, language, prio = [], dropDangling = false }) {
  if (!drafts.length) return fail('EMPTY_FLOW');
  if (drafts.length > MAX_STEPS) return fail('TOO_MANY_STEPS', { max: MAX_STEPS });
  const ids = new Set();
  for (const d of drafts) { if (ids.has(d.id)) return fail('DUPLICATE_ID', { id: d.id }); ids.add(d.id); }
  const nodes = [];
  for (const d of drafts) {
    let deps = [...new Set(d.dependsOn)];
    if (dropDangling) deps = deps.filter((x) => ids.has(x));
    const unknown = deps.find((x) => !ids.has(x));
    if (unknown !== undefined) return fail('UNKNOWN_DEPENDENCY', { id: d.id, dependsOn: unknown });
    nodes.push({ ...d, dependsOn: deps });
  }
  const topo = topoSort(nodes, prio.length ? prio : nodes.map((n) => n.id));
  if (!topo.ok) return topo;
  const byId = new Map(nodes.map((n) => [n.id, n])); const keys = new Map(); const steps = [];
  for (const id of topo.order) {
    const n = byId.get(id);
    const checkpointKey = hash({ action: n.action, spec: n.spec, up: n.dependsOn.map((d) => keys.get(d)) });
    keys.set(id, checkpointKey);
    steps.push({ id, name: n.name, action: n.action, spec: n.spec, dependsOn: n.dependsOn, checkpointKey, idempotent: n.action === 'run_project_cmd' ? n.spec.kind === 'test' : IDEMPOTENT.has(n.action), rollbackHint: ROLLBACK[n.action] || '' });
  }
  return { ok: true, flow: deepFreeze({ title, goal, language, order: topo.order, steps }) };
}

/** 拆分：flat steps 或 goal → 原子 DAG。没给任何 dependsOn 时按书写顺序串成链 */
export function splitTaskFlow({ title = '', steps = [], goal = '', stack = null } = {}) {
  const language = String(stack?.language || 'generic');
  let raw = Array.isArray(steps) ? steps : [];
  if (!raw.length && String(goal || '').trim()) {
    const markers = Array.isArray(stack?.markers) ? stack.markers.map(String).slice(0, 20) : [];
    raw = [{ id: 's1', action: 'detect_stack' }, { id: 's2', action: 'verify_files', files: markers }, { id: 's3', action: 'run_project_cmd', kind: 'test' }];
  }
  if (!raw.length) return fail('EMPTY_FLOW');
  if (raw.length > MAX_STEPS) return fail('TOO_MANY_STEPS', { max: MAX_STEPS });
  const drafts = [];
  for (let i = 0; i < raw.length; i++) { const d = draftOf(raw[i], i, language); if (d.error) return fail(d.error, { index: d.index, ...(d.id ? { id: d.id } : {}), ...(d.action ? { action: d.action } : {}) }); drafts.push(d); }
  const explicit = drafts.some((d) => d.deps !== null);
  drafts.forEach((d, i) => { d.dependsOn = d.deps ?? (explicit || i === 0 ? [] : [drafts[i - 1].id]); });
  return finalize(drafts, { title: String(title || '').slice(0, 120), goal: String(goal || '').slice(0, 500), language });
}

const unwrap = (f) => (f && typeof f === 'object' && f.flow && Array.isArray(f.flow.steps) ? f.flow : f);

/** 重组：order 重排、dropIds 删除、replaceMap 替换、insertSteps 插入；悬空依赖自动清理，重新环检测 + 拓扑排序 */
export function recomposeTaskFlow(flow, { order = null, dropIds = [], insertSteps = [], replaceMap = {} } = {}) {
  const src = unwrap(flow);
  if (!src || !Array.isArray(src.steps) || !src.steps.length) return fail('INVALID_FLOW');
  const language = String(src.language || 'generic');
  const drop = new Set((Array.isArray(dropIds) ? dropIds : []).map(String));
  const repl = replaceMap && typeof replaceMap === 'object' && !Array.isArray(replaceMap) ? replaceMap : {};
  const known = new Set(src.steps.map((s) => s.id));
  for (const id of drop) if (!known.has(id)) return fail('UNKNOWN_STEP', { id });
  for (const id of Object.keys(repl)) if (!known.has(id) || drop.has(id)) return fail('UNKNOWN_STEP', { id });
  const drafts = []; const danglingRemoved = [];
  for (const s of src.steps) {
    if (drop.has(s.id)) continue;
    const def = Object.hasOwn(repl, s.id) ? repl[s.id] : null;
    if (def === null) { drafts.push({ id: s.id, name: s.name, action: s.action, spec: cloneJson(s.spec, 'task_flow.clone'), dependsOn: [...s.dependsOn] }); continue; }
    const d = draftOf(typeof def === 'string' ? { action: def } : { ...def, id: s.id }, drafts.length, language);
    if (d.error) return fail(d.error, { id: s.id });
    drafts.push({ ...d, dependsOn: d.deps ?? [...s.dependsOn] });
  }
  const tail = drafts.length ? drafts[drafts.length - 1].id : null;
  const adds = Array.isArray(insertSteps) ? insertSteps : [];
  for (let i = 0; i < adds.length; i++) {
    const base = typeof adds[i] === 'string' ? { action: adds[i] } : adds[i];
    let nid = drafts.length + 1; while (drafts.some((x) => x.id === `n${nid}`)) nid += 1;
    const d = draftOf(base && typeof base === 'object' && base.id ? base : { ...base, id: `n${nid}` }, drafts.length, language);
    if (d.error) return fail(d.error, { insertIndex: i });
    drafts.push({ ...d, dependsOn: d.deps ?? (tail ? [tail] : []) });
  }
  const live = new Set(drafts.map((d) => d.id));
  for (const d of drafts) { const gone = d.dependsOn.filter((x) => !live.has(x)); if (gone.length) danglingRemoved.push({ id: d.id, removed: gone }); }
  let prio = src.order || src.steps.map((s) => s.id);
  if (order !== null && order !== undefined) {
    if (!Array.isArray(order)) return fail('INVALID_ORDER');
    const want = order.map(String);
    if (want.some((id) => !live.has(id)) || new Set(want).size !== want.length) return fail('INVALID_ORDER');
    prio = [...want, ...drafts.map((d) => d.id).filter((id) => !want.includes(id))];
  } else prio = [...prio.filter((id) => live.has(id)), ...drafts.map((d) => d.id).filter((id) => !prio.includes(id))];
  const r = finalize(drafts, { title: src.title || '', goal: src.goal || '', language, prio, dropDangling: true });
  if (!r.ok) return r;
  return { ok: true, flow: r.flow, changes: deepFreeze({ dropped: [...drop], inserted: r.flow.steps.map((s) => s.id).filter((id) => !known.has(id)), replaced: Object.keys(repl), danglingRemoved }) };
}

/** 局部重跑：已完成且所有上游也干净的步骤跳过；未完成步骤及其全部下游（即使被标完成，检查点已失效）重跑 */
export function buildPartialRerun(flow, completedStepIds = []) {
  const src = unwrap(flow);
  if (!src || !Array.isArray(src.steps)) return fail('INVALID_FLOW');
  const ids = new Set(src.steps.map((s) => s.id));
  const given = (Array.isArray(completedStepIds) ? completedStepIds : []).map(String);
  const done = new Set(given.filter((id) => ids.has(id)));
  const dirty = new Set(); const skippedIds = [];
  for (const s of src.steps) { // steps 已是拓扑序
    if (!done.has(s.id) || s.dependsOn.some((d) => dirty.has(d))) dirty.add(s.id); else skippedIds.push(s.id);
  }
  const rerunSteps = src.steps.filter((s) => dirty.has(s.id)).map((s) => ({ ...s, dependsOn: s.dependsOn.filter((d) => dirty.has(d)) }));
  return { ok: true, rerunSteps: deepFreeze(rerunSteps), rerunIds: rerunSteps.map((s) => s.id), skippedIds, totalSteps: src.steps.length, unknownIds: given.filter((id) => !ids.has(id)) };
}

/** flow → task_runner.startTask 的 steps（已是拓扑序；runner 顺序执行） */
export function flowToTaskSteps(flow) {
  const src = unwrap(flow);
  return (src?.steps || []).map((s) => ({ ...JSON.parse(JSON.stringify(s.spec)), action: s.action, name: s.name }));
}
