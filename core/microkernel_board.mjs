// core/microkernel_board.mjs — 微内核认知调度黑板（零 import · 纯内存确定性函数 · <=175 行）
// 多面认知各自独立更新、综合时才合算；情景变化流记录 prev->next 势差；势图与工具彼此独立，只在“工具让势下降且带原话出处”时互促沉淀成经验；
// 能力不排固定顺序：各自带 canTrigger/urgency 举手，tick 只调度举手者（BB1 机会主义）；5 流走势 = 能力具象化。
const PHASES = Object.freeze(['pre', 'in', 'post']); // 事先预演 / 事中协同 / 事后复盘
const FACETS = Object.freeze(['env', 'self', 'risk', 'user']);
const FLOWS = Object.freeze(['thinking', 'experience', 'learning', 'metacog', 'proactivity']);
const KEEP = 200; // 每条流水/走势最多留 200 点，老的出窗，黑板不臃肿
const str = (v) => String(v ?? '').trim();
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r3 = (x) => Math.round(x * 1000) / 1000;
const keep = (list) => { list.splice(0, Math.max(0, list.length - KEEP)); return list; };

export const MICROKERNEL_CONTRACT = Object.freeze({
  phases: PHASES, facets: FACETS, flows: FLOWS,
  api: Object.freeze(['createMicrokernelBoard', 'registerKnowledgeSource', 'recordSituationDelta', 'attachToolToPotential', 'tickOpportunisticSchedule', 'trajectorySnapshot']),
  rules: Object.freeze({
    verbatimRef: 'attachToolToPotential 缺 verbatimRef 直接拒收',
    experience: '势差 drop 等于 beforeMag 减 afterMag；drop 为正才沉淀经验，drop 为零或负记无效挂接供避坑',
    scheduling: '只调度 canTrigger 严格返回 true 的能力，按 urgency 降序取前 maxSelect 个，单个抛错互不拖死',
  }),
});

export function createMicrokernelBoard(goal) {
  return {
    goal: str(goal), phase: 'pre', seq: 0,
    cognition: { env: {}, self: {}, risk: {}, user: {} },
    deltas: [], ineffective: [], sources: [],
    trajectories: { thinking: [], experience: [], learning: [], metacog: [], proactivity: [] },
  };
}

/** 黑板结构自检：缺字段/非对象一律视为非法，调用方返回 INVALID_BOARD 而不是抛 TypeError */
const isBoard = (b) => !!b && typeof b === 'object' && [b.sources, b.deltas, b.ineffective].every(Array.isArray) && !!b.cognition && !!b.trajectories && FLOWS.every((f) => Array.isArray(b.trajectories[f])) && FACETS.every((f) => b.cognition[f] && typeof b.cognition[f] === 'object');
const BAD_BOARD = { ok: false, error: 'INVALID_BOARD' };
const point = (board, flow, extra) => {
  board.seq += 1;
  board.trajectories[flow].push({ seq: board.seq, phase: board.phase, ...extra });
  keep(board.trajectories[flow]);
};

/** 各认知分面独立合并：只动 patch 里点名的分面，其余原样；__proto__ 键一律不收 */
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const patchFacets = (board, patch) => {
  for (const f of FACETS) {
    const p = patch?.[f];
    if (p && typeof p === 'object' && !Array.isArray(p)) {
      for (const [k, v] of Object.entries(p)) if (!BAD_KEYS.has(k)) board.cognition[f][k] = v;
    }
  }
};

/** 注册一个独立能力（知识源）：自带触发谓词与紧迫度，绝不写死调用顺序；同 id 重注册 = 替换 */
export function registerKnowledgeSource(board, { id, circle, canTrigger, urgency, run } = {}) {
  if (BAD_KEYS.has(str(id))) return { ok: false, error: 'BAD_SOURCE' };
  if (!str(id) || typeof canTrigger !== 'function' || typeof run !== 'function') return { ok: false, error: 'BAD_SOURCE' };
  board.sources = board.sources.filter((s) => s.id !== str(id));
  board.sources.push({ id: str(id), circle: FACETS.includes(circle) ? circle : 'env', canTrigger, urgency: typeof urgency === 'function' ? urgency : () => 0, run });
  return { ok: true, count: board.sources.length };
}

/** 记一条情景变化：合并分面认知、算势差 potentialDrop = prevMag - nextMag，并推进 thinking/learning/metacog 三条走势 */
export function recordSituationDelta(board, { phase, signal, prevMag, nextMag, cognitionPatch, verbatimRef } = {}) {
  if (!isBoard(board)) return { ...BAD_BOARD };
  board.phase = PHASES.includes(phase) ? phase : board.phase;
  const prev = num(prevMag); const next = num(nextMag); const potentialDrop = r3(prev - next);
  patchFacets(board, cognitionPatch);
  const delta = { phase: board.phase, signal: str(signal), change: `${prev} -> ${next}`, prevMag: prev, nextMag: next, potentialDrop, verbatimRef: str(verbatimRef) };
  board.deltas.push(delta); keep(board.deltas);
  point(board, 'thinking', { v: next, signal: delta.signal });
  point(board, 'learning', { v: r3((board.trajectories.learning.at(-1)?.v ?? 0) + Math.max(0, potentialDrop)) }); // 累计学到的势差
  point(board, 'metacog', { v: FACETS.filter((f) => Object.keys(board.cognition[f]).length).length }); // 已觉察的认知分面数
  return { ok: true, delta, phase: board.phase };
}

/** 势图与工具彼此独立：只有“带原话出处且势真的降了”才互促沉淀成经验；没降记无效挂接 */
export function attachToolToPotential(board, { potentialType, toolId, beforeMag, afterMag, verbatimRef } = {}) {
  if (!str(verbatimRef)) return { ok: false, error: 'MISSING_VERBATIM_REF' };
  if (!str(potentialType) || !str(toolId)) return { ok: false, error: 'MISSING_POTENTIAL_OR_TOOL' };
  const drop = r3(num(beforeMag) - num(afterMag));
  const base = { potentialType: str(potentialType), toolId: str(toolId), drop, verbatimRef: str(verbatimRef) };
  if (drop > 0) {
    const experience = { id: `exp:${base.potentialType}:${base.toolId}:${board.seq + 1}`, ...base };
    point(board, 'experience', { v: drop, ...experience });
    point(board, 'proactivity', { v: drop, toolId: base.toolId, potentialType: base.potentialType });
    return { ok: true, effective: true, drop, experience };
  }
  board.ineffective.push({ ...base, phase: board.phase }); keep(board.ineffective);
  return { ok: true, effective: false, drop, experience: null };
}

/** BB1 机会主义调度：只看谁举手(canTrigger===true)，按 urgency 降序取前 maxSelect 个跑；每个独立 try/catch，结果写回对应分面 */
export function tickOpportunisticSchedule(board, { maxSelect = 3 } = {}) {
  if (!isBoard(board)) return { ...BAD_BOARD, selected: [] };
  const raised = [];
  for (const s of board.sources) {
    try {
      if (s.canTrigger(board) === true) raised.push({ s, u: num(s.urgency(board)) });
    } catch (_err) { void _err; /* 谓词/紧迫度自己抛错 = 不举手，不拖累别人 */ }
  }
  raised.sort((a, b) => b.u - a.u || (a.s.id < b.s.id ? -1 : 1));
  const results = raised.slice(0, Math.max(0, Math.floor(num(maxSelect)))).map(({ s, u }) => {
    try {
      const value = s.run(board) ?? null;
      board.cognition[s.circle][s.id] = value;
      return { id: s.id, ok: true, urgency: u, value };
    } catch (e) { return { id: s.id, ok: false, urgency: u, error: String(e?.message || e) }; }
  });
  const triggeredIds = results.map((r) => r.id);
  const skippedIds = board.sources.map((s) => s.id).filter((id) => !triggeredIds.includes(id));
  point(board, 'proactivity', { v: triggeredIds.length, ids: triggeredIds });
  return { ok: true, triggeredIds, skippedIds, results, phase: board.phase };
}

const trendOf = (pts) => (pts.length < 2 ? 'flat' : (() => { const d = num(pts.at(-1).v) - num(pts.at(-2).v); return d > 0 ? 'up' : d < 0 ? 'down' : 'flat'; })());

/** 5 流能力走势快照（只读）：每流给点数、最近 tail 点、末两点涨跌 */
export function trajectorySnapshot(board, { tail = 5 } = {}) {
  if (!isBoard(board)) return { ...BAD_BOARD };
  const n = Math.max(1, Math.floor(num(tail)));
  const flows = {};
  for (const f of FLOWS) flows[f] = { count: board.trajectories[f].length, trend: trendOf(board.trajectories[f]), last: board.trajectories[f].slice(-n) };
  return {
    goal: board.goal, phase: board.phase, flows, deltaCount: board.deltas.length, ineffectiveCount: board.ineffective.length,
    sourceIds: board.sources.map((s) => s.id), cognitionKeys: Object.fromEntries(FACETS.map((f) => [f, Object.keys(board.cognition[f])])),
  };
}

/** 内存自检/演示（GET /api/world/microkernel 用）：事先-事中-事后三次 tick，谁举手谁上，绝不写盘 */
export function microkernelSelfCheck() {
  const b = createMicrokernelBoard('demo:wire_module');
  const reg = (id, circle, canTrigger, u) => registerKnowledgeSource(b, { id, circle, canTrigger, urgency: () => u, run: () => `${id}:done` });
  reg('vigil', 'risk', (x) => x.cognition.risk.failed === true, 0.9);
  reg('state_compiler', 'env', (x) => x.phase === 'pre' || (x.cognition.env.missing ?? []).length > 0, 0.6);
  reg('niche', 'self', (x) => x.deltas.length > 1, 0.3);
  recordSituationDelta(b, { phase: 'pre', signal: 'task_start', prevMag: 3, nextMag: 3, cognitionPatch: { env: { missing: ['MISSING_FILE:a.mjs'] }, risk: { failed: false } }, verbatimRef: 'demo#pre' });
  const t1 = tickOpportunisticSchedule(b);
  recordSituationDelta(b, { phase: 'in', signal: 'test_red', prevMag: 3, nextMag: 3, cognitionPatch: { risk: { failed: true } }, verbatimRef: 'demo#in' });
  const t2 = tickOpportunisticSchedule(b, { maxSelect: 2 });
  const attach = attachToolToPotential(b, { potentialType: 'deviation', toolId: 'write_file', beforeMag: 3, afterMag: 1, verbatimRef: 'demo#tool' });
  const rejected = attachToolToPotential(b, { potentialType: 'deviation', toolId: 'write_file', beforeMag: 3, afterMag: 1 });
  recordSituationDelta(b, { phase: 'post', signal: 'delivered', prevMag: 3, nextMag: 0, cognitionPatch: { env: { missing: [] }, risk: { failed: false } }, verbatimRef: 'demo#post' });
  const t3 = tickOpportunisticSchedule(b);
  return {
    ok: t1.ok && t2.ok && t3.ok && attach.ok === true && rejected.error === 'MISSING_VERBATIM_REF',
    ticks: [t1, t2, t3].map((t) => ({ phase: t.phase, triggeredIds: t.triggeredIds, skippedIds: t.skippedIds })),
    experience: attach.experience, rejected: rejected.error, snapshot: trajectorySnapshot(b, { tail: 3 }),
  };
}
