// core/state_compiler.mjs — 事件本体 × 多视角索引 × 互模拟合并/分裂 × 读时四元组五维 Pareto 编译器（零依赖 · 独立完整 · <=170 行）
// 底层只存不可变事件原石 + 视角索引指针 + 态节点；本体里绝不存“具体目的”。目的只在读时（compileStateView）传入，向量用完即散。
// 五维 (P,C,O,L,I)：P 成功概率 / C 前置就绪度 / O 开销（越低越优）/ L 杠杆（复用收益）/ I 当前投入预算。
// 非补偿性：不压成一维总分。C<0.5 先进 needConfirm；其余只做 Pareto 支配剪枝；排序只是在互不支配的前沿上给建议。
import fs from 'node:fs'; // 只用 node: 内置，零相对 import
import path from 'node:path';
export const PERSPECTIVES = Object.freeze(['experience', 'causal', 'structure', 'user']);
export const SCALES = Object.freeze(['L1', 'L2', 'L3']);
const clamp01 = (x, d) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : d);
const txt = (x) => (typeof x === 'string' ? x.trim() : '');
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** 英文/数字按词、汉字按单字切，供读时算“目的相关度”。 */
const toks = (s) => new Set(String(s).toLowerCase().match(/\p{Script=Han}|(?:(?![\p{Script=Han}])[\p{L}\p{N}])+/gu) ?? []);

export const createStateLedger = () => ({ events: [], indexes: { experience: {}, causal: {}, structure: {}, user: {} }, states: {} });

const newNode = (cue, action, outcome, ck, ref, key, parent) =>
  ({ key, cue, action, outcome, samples: 1, contexts: [ck], rawRefs: [ref], splitAxes: [], ...(parent ? { parent } : {}) });

/** 把一条事件落进态节点：同因同果合并加厚 / 同因异果且上下文可区分则分裂 / 区分不开则并存挂起。永不覆盖、永不平均。 */
function settle(ledger, node, ev) {
  const { states } = ledger;
  const { contextKey: ck, outcome, verbatimRef: ref } = ev;
  if (node.splitAxes.length) { // 已分裂：按 contextKey 落进对应子态，父态原样保留
    const kid = Object.values(states).find((n) => n.parent === node.key && n.contexts.includes(ck));
    if (kid) return settle(ledger, kid, ev);
    const k = `${node.key}@${ck}`;
    states[k] = newNode(node.cue, node.action, outcome, ck, ref, k, node.key);
    return { node: states[k], actionTaken: 'created' };
  }
  if (node.outcome === outcome) { // 同因同果：互模拟合并加厚
    node.samples += 1; node.rawRefs.push(ref);
    if (!node.contexts.includes(ck)) node.contexts.push(ck);
    return { node, actionTaken: 'merged' };
  }
  if (node.contexts.includes(ck)) { // 同因异果但上下文相同：区分不开，并存挂起，既不覆盖也不平均
    (node.conflicts ??= []).push({ outcome, verbatimRef: ref });
    return { node, actionTaken: 'conflict_held' };
  }
  node.splitAxes.push('contextKey'); // 同因异果且上下文不同：contextKey 就是新区分轴 -> 分裂出两个子态
  const oldKey = `${node.key}@${node.contexts[0]}`; const newKey = `${node.key}@${ck}`;
  states[oldKey] = { ...newNode(node.cue, node.action, node.outcome, node.contexts[0], node.rawRefs[0], oldKey, node.key), samples: node.samples, contexts: [...node.contexts], rawRefs: [...node.rawRefs] };
  states[newKey] = newNode(node.cue, node.action, outcome, ck, ref, newKey, node.key);
  for (const p of PERSPECTIVES) if (ledger.indexes[p][node.key]) ledger.indexes[p][oldKey] = [...ledger.indexes[p][node.key]];
  return { node: states[newKey], actionTaken: 'split', children: [oldKey, newKey] };
}

/** 无预设 Schema 增量入流：缺 verbatimRef 拒收；事件冻结后只追加；视角索引只挂事件下标指针。 */
export function ingestEventAndEvolve(ledger, { id, cue, action, outcome, contextKey = 'default', perspective = 'experience', verbatimRef, profile } = {}) {
  if (!txt(verbatimRef)) return { ok: false, error: 'MISSING_VERBATIM_REF' };
  if (![cue, action, outcome, contextKey].every((s) => txt(s))) return { ok: false, error: 'BAD_ARGS' };
  if (!PERSPECTIVES.includes(perspective)) return { ok: false, error: 'BAD_PERSPECTIVE' };
  const at = ledger.events.length;
  ledger.events.push(Object.freeze({ id: id ?? `ev${at}`, cue, action, outcome, contextKey, perspective, verbatimRef, profile: Object.freeze(isRec(profile) ? { ...profile } : {}) }));
  const root = `${cue}::${action}`;
  const r = ledger.states[root]
    ? settle(ledger, ledger.states[root], ledger.events[at])
    : { node: (ledger.states[root] = newNode(cue, action, outcome, contextKey, verbatimRef, root)), actionTaken: 'created' };
  (ledger.indexes[perspective][r.node.key] ??= []).push(at);
  return { ok: true, actionTaken: r.actionTaken, key: r.node.key, samples: r.node.samples, eventIndex: at, ...(r.children ? { children: r.children } : {}) };
}

const UP = ['P', 'C', 'L', 'I']; // 越高越优；O 越低越优
/** a 支配 b：五维全不劣于 b，且至少一维严格更优。 */
const dominates = (a, b) => UP.every((k) => a[k] >= b[k]) && a.O <= b.O && (UP.some((k) => a[k] > b[k]) || a.O < b.O);

/** 读时四元组透镜：(目的, 视角, 注意力预算, 刻度) 现场算五维，非补偿性裁决，输出切片；不写 ledger。 */
export function compileStateView(ledger, { purpose = '', perspective = 'experience', attentionBudget = 5, scale = 'L2', budgetI = 0.6 } = {}) {
  if (!ledger || typeof ledger !== 'object' || !ledger.indexes || !ledger.states || !Array.isArray(ledger.events)) return { ok: false, error: 'BAD_LEDGER' };
  if (!PERSPECTIVES.includes(perspective)) return { ok: false, error: 'BAD_PERSPECTIVE' };
  if (!SCALES.includes(scale)) return { ok: false, error: 'BAD_SCALE' };
  const I = clamp01(Number(budgetI), 0.6);
  const n0 = Math.floor(Number(attentionBudget));
  const cap = n0 >= 1 ? n0 : 5;
  const idx = ledger.indexes[perspective]; const ptoks = toks(purpose ?? '');
  const leaves = (n) => (n.splitAxes.length ? Object.values(ledger.states).filter((m) => m.parent === n.key).flatMap(leaves) : [n]);
  const pool = new Map(); // 已分裂的父态不直接当候选，换成它的叶子子态
  for (const k of Object.keys(idx)) { const n = ledger.states[k]; if (n) for (const c of leaves(n)) pool.set(c.key, c); }
  const lastEv = (n) => idx[n.key]?.at(-1) ?? -1;
  const all = [...pool.values()].sort((a, b) => lastEv(b) - lastEv(a) || (a.key < b.key ? -1 : 1)); // 最近的事件优先
  const items = all.slice(0, cap).map((n) => {
    const ps = (idx[n.key] ?? []).map((i) => ledger.events[i].profile);
    const avg = (k, d) => (ps.length ? ps.reduce((s, p) => s + clamp01(p[k], d), 0) / ps.length : d);
    const nt = toks(`${n.cue} ${n.action} ${n.outcome}`);
    const rel = ptoks.size ? [...ptoks].filter((t) => nt.has(t)).length / ptoks.size : 1;
    return { n, v: { P: avg('P', 0.5) * (0.5 + 0.5 * rel), C: avg('C', 1), O: avg('O', 0.5), L: avg('L', 0.5) * rel, I } };
  });
  const needConfirm = items.filter((x) => x.v.C < 0.5); // 前置未就绪：先补确认，不参与支配
  const ready = items.filter((x) => x.v.C >= 0.5);
  const front = ready.filter((x) => !ready.some((y) => dominates(y.v, x.v)));
  const cmp = I >= 0.5 ? (a, b) => b.v.P * b.v.L - a.v.P * a.v.L : (a, b) => a.v.O - b.v.O;
  front.sort((a, b) => cmp(a, b) || (a.n.key < b.n.key ? -1 : 1));
  const show = ({ n, v }) => ({
    key: n.key, summary: `${n.cue} -> ${n.action} => ${n.outcome}`,
    ...(scale === 'L1' ? {} : { vector: v, contexts: [...n.contexts], samples: n.samples, conflicts: n.conflicts?.length ?? 0 }),
    ...(scale === 'L3' ? { rawRefs: [...n.rawRefs] } : {}),
  });
  return {
    ok: true, purpose: String(purpose ?? ''), perspective, scale, budgetI: I, attentionBudget: cap,
    considered: items.length, truncated: all.length - items.length,
    order: I >= 0.5 ? 'P*L desc' : 'O asc',
    needConfirm: needConfirm.map(show), paretoFront: front.map(show),
    dominated: ready.filter((x) => !front.includes(x)).map((x) => x.n.key),
  };
}

/** 内存演示账本（只供只读端点 / MCP 工具演示读时编译；含合并、分裂、需确认、被支配、互不支配各一例）。 */
export function demoLedger() {
  const l = createStateLedger();
  const rows = [
    ['hard_restart', 'db_ok', 'prod', { P: 0.5, C: 1, O: 0.75, L: 0.25 }],
    ['hard_restart', 'lock_leak', 'staging', { P: 0.5, C: 1, O: 0.75, L: 0.25 }],
    ['patch', 'db_ok', 'prod', { P: 0.75, C: 0.25, O: 0.5, L: 1 }],
    ['grep_code', 'found', 'prod', { P: 0.5, C: 1, O: 0.125, L: 0.75 }],
    ['read_log', 'seen', 'prod', { P: 0.875, C: 1, O: 0.25, L: 0.5 }],
    ['read_log', 'seen', 'prod', { P: 0.875, C: 1, O: 0.25, L: 0.5 }],
  ];
  rows.forEach(([action, outcome, contextKey, profile], i) => ingestEventAndEvolve(l, { id: `demo${i}`, cue: 'fix db down', action, outcome, contextKey, profile, verbatimRef: `demo#${i}` }));
  return l;
}

const shaped = (l) => isRec(l) && Array.isArray(l.events) && isRec(l.states) && isRec(l.indexes) && PERSPECTIVES.every((p) => isRec(l.indexes[p]));
/** 原子落盘：先写同目录临时文件再 rename；形状不对直接抛错不落盘。 */
export function saveStateLedger(filePath, ledger) {
  if (!shaped(ledger)) throw new Error('STATE_LEDGER_BAD_SHAPE');
  const file = path.resolve(String(filePath));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2), 'utf8'); fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  return { ok: true, file, events: ledger.events.length, states: Object.keys(ledger.states).length };
}
/** 读盘：缺文件 => 空账本；坏 JSON / 形状不对 => 抛错（不吞成空账，否则下次保存会覆盖丢历史）。 */
export function loadStateLedger(filePath) {
  let text;
  try { text = fs.readFileSync(path.resolve(String(filePath)), 'utf8'); } catch (e) { if (e?.code === 'ENOENT') return createStateLedger(); throw e; }
  let l;
  try { l = JSON.parse(text); } catch (e) { throw new Error(`STATE_LEDGER_CORRUPT: ${e.message}`); }
  if (!shaped(l)) throw new Error('STATE_LEDGER_BAD_SHAPE');
  return l;
}
