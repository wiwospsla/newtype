// core/three_flows.mjs — 思维流 / 经验流 / 学习流 三流联动闭环核（零外部依赖 · 零相对 import · <=165 行）
// 经验流 = ECAN 经济注意力：任务种子把 STI 沿 edges 扩散 2 跳，避坑经验/死路自己冒进焦点窗（不等思维流去求）；超容量/欠租的冷条目扣租金归档，天然防臃肿。
// 思维流 = 拿着焦点窗在 OpenUSD 临时覆盖层里推演/实跑（ports.runThought），跑完临时层一定摘除，底层世界一个字节不变。
// 学习流 = SOAR chunking：只有 passed===true 且够长的慢轨迹才剪掉死路、压成带 verbatimRef 的 pre/action/post 快通道；失败轨迹拒收，降 STI、记负空间。
// 联动全靠 ports 注入：{ runThought, scene:{world,applyOverlayLayer,removeOverlayLayer,resolveSceneNode}, saveSkill, recordDeadEnd, minSteps, energy }；全拔掉也能独立跑。
const str = (v) => String(v ?? '').trim();
const BAD = new Set(['', '__proto__', 'constructor', 'prototype']);
const HOPS = 2; const DECAY = 0.5; const ARCHIVE_MAX = 200;
const round = (x) => Math.round(x * 1000) / 1000;
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
export const FLOWS_CONTRACT = Object.freeze({
  flows: ['experience:ECAN', 'thought:OpenUSD-temp-layer', 'learning:SOAR-chunk'],
  ecan: { hops: HOPS, decay: DECAY, defaultFocusLimit: 5, api: ['createAttentionBank', 'stimulateAndSpread', 'decayAndEvict'] },
  chunk: { minSteps: 3, requires: ['passed===true', 'verbatimRef', 'pre/action/post'] },
  ports: ['runThought', 'scene', 'saveSkill', 'recordDeadEnd', 'minSteps', 'energy'],
});

/** 注意力银行：items = id -> STI；archive = 被扣租金淘汰的条目（有界） */
export function createAttentionBank({ focusLimit = 5 } = {}) {
  const n = Math.trunc(Number(focusLimit));
  return { focusLimit: n >= 1 ? n : 5, items: new Map(), archive: [] };
}
const ranked = (bank) => [...bank.items].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
const focusOf = (bank) => ranked(bank).slice(0, bank.focusLimit).map(([id, sti]) => ({ id, sti: round(sti) }));
const statsOf = (bank) => ({ size: bank.items.size, focusLimit: bank.focusLimit, focusIds: focusOf(bank).map((f) => f.id), archived: bank.archive.length });

function adjacency(edges) {
  const adj = new Map();
  for (const e of Array.isArray(edges) ? edges : []) {
    const [from, to, w] = Array.isArray(e) ? e : [e?.from, e?.to, e?.w];
    const f = str(from); const t = str(to); const wt = Number(w) > 0 ? Number(w) : 1;
    if (BAD.has(f) || BAD.has(t) || f === t) continue;
    if (!adj.has(f)) adj.set(f, []);
    adj.get(f).push([t, wt]);
  }
  return adj;
}

/** 刺激并扩散：种子得 energy，沿有向 edges 每跳 *DECAY*权重，共 2 跳；返回 Top-focusLimit 焦点窗 + 非种子的冒泡条目 */
export function stimulateAndSpread(bank, seedIds, edges, energy = 10) {
  const e0 = Number(energy);
  if (!(e0 > 0)) return fail('BAD_ENERGY');
  let front = new Map();
  for (const s of Array.isArray(seedIds) ? seedIds : []) { const id = str(s); if (!BAD.has(id)) front.set(id, e0); }
  if (!front.size) return fail('NO_SEEDS');
  const seeds = new Set(front.keys()); const adj = adjacency(edges);
  const add = (id, v) => bank.items.set(id, (bank.items.get(id) ?? 0) + v);
  for (const [id, v] of front) add(id, v);
  for (let hop = 0; hop < HOPS; hop += 1) {
    const next = new Map();
    for (const [id, v] of front) {
      for (const [to, w] of adj.get(id) ?? []) { const g = v * DECAY * w; add(to, g); next.set(to, (next.get(to) ?? 0) + g); }
    }
    front = next;
  }
  const attentionalFocus = focusOf(bank);
  return { ok: true, attentionalFocus, bubbled: attentionalFocus.filter((f) => !seeds.has(f.id)).map((f) => f.id), overflow: Math.max(0, bank.items.size - bank.focusLimit) };
}

/** 扣租金：每条都付 rent；欠到 <=0 的破产、排在焦点窗外的跌出，一律归档（archive 有界） */
export function decayAndEvict(bank, rent = 1) {
  const r = Number(rent);
  if (!(r >= 0)) return fail('BAD_RENT');
  const keep = new Set(focusOf(bank).map((f) => f.id)); const evicted = [];
  for (const [id, sti] of [...bank.items]) {
    const left = sti - r;
    if (left <= 0 || !keep.has(id)) { bank.items.delete(id); evicted.push({ id, sti: round(left), reason: left <= 0 ? 'bankrupt' : 'out_of_focus' }); } else bank.items.set(id, left);
  }
  bank.archive.push(...evicted);
  if (bank.archive.length > ARCHIVE_MAX) bank.archive.splice(0, bank.archive.length - ARCHIVE_MAX);
  return { ok: true, rent: r, evicted, attentionalFocus: focusOf(bank) };
}
function demote(bank, ids, amount) {
  for (const raw of ids) {
    const id = str(raw); const v = (bank.items.get(id) ?? Infinity) - amount;
    if (!Number.isFinite(v)) continue;
    if (v <= 0) bank.items.delete(id); else bank.items.set(id, v);
  }
}

const isDead = (s) => s?.ok === false || s?.passed === false || s?.dead === true;
const list = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : str(v) ? [str(v)] : []);
/** SOAR chunking：成功的慢轨迹 -> 剪死路 -> 1 条 pre/action/post 快通道；失败/太短/没剪净/没原文指针一律拒收 */
export function chunkSlowTraceToFast(traceSteps, { minSteps = 3, passed = true, verbatimRef = '' } = {}) {
  if (passed !== true) return fail('NOT_PASSED');
  const n = Array.isArray(traceSteps) ? traceSteps.length : 0;
  if (n < minSteps) return fail('TOO_SHORT', { steps: n, minSteps });
  if (isDead(traceSteps[n - 1])) return fail('TAIL_DEAD');
  const good = traceSteps.filter((s) => !isDead(s));
  if (!good.length || good.some((s) => !str(s?.action))) return fail('DIRTY_TRACE');
  const refs = [...good.map((s) => str(s.verbatimRef)), str(verbatimRef)].filter(Boolean);
  if (!refs.length) return fail('NO_VERBATIM_REF');
  const action = good.map((s) => str(s.action));
  return { ok: true, chunk: { id: `chunk:${action.join('>')}`, pre: list(good[0].pre), action, post: list(good[good.length - 1].post), verbatimRef: refs[0], verbatimRefs: refs }, from: n, to: good.length, prunedDead: n - good.length };
}

let seq = 0;
const fallbackThought = ({ focus }) => {
  const trace = focus.map((f) => ({ action: `avoid:${f.id}`, pre: [], post: [`avoided:${f.id}`], verbatimRef: `focus:${f.id}` }));
  return { passed: trace.length > 0, trace };
};

/** 三流单步闭环：① 经验流先冒泡 -> ② 思维流在 OpenUSD 临时层里跑（层必摘）-> ③ 学习流：成功压快通道，失败记负空间并降 STI */
export async function runThreeFlowsCycle({ task = '', seedIds = [], edges = [], bank = createAttentionBank(), ports = {} } = {}) {
  const energy = ports.energy ?? 10;
  const spread = stimulateAndSpread(bank, seedIds, edges, energy);
  if (!spread.ok) return { ok: false, error: spread.error, focus: [], thoughtResult: null, chunkedSkill: null, attentionStats: statsOf(bank) };
  const focus = spread.attentionalFocus; const sc = ports.scene; const layerId = `tmp_thought_${++seq}`; let layered = false; let applied = false;
  const layer = {
    id: layerId,
    apply: (ov) => { if (!sc) return fail('NO_SCENE'); applied = true; const r = sc.applyOverlayLayer(sc.world, layerId, ov); layered ||= r?.ok === true; return r; },
    resolve: (nid) => (sc ? sc.resolveSceneNode(sc.world, nid) : fail('NO_SCENE')),
  };
  let thoughtResult;
  try { thoughtResult = await (ports.runThought ?? fallbackThought)({ task: str(task), focus, bubbled: spread.bubbled, layer }); }
  catch (e) { thoughtResult = { passed: false, error: String(e?.message ?? e), trace: [] }; }
  finally { if (applied) { try { sc.removeOverlayLayer(sc.world, layerId); } catch (_err) { void _err; /* 无层可摘也不抛 */ } } }
  if (!thoughtResult || typeof thoughtResult !== 'object') thoughtResult = { passed: false, error: 'BAD_THOUGHT_RESULT', trace: [] };
  const passed = thoughtResult.passed === true;
  let chunkedSkill = null; let learn = null;
  if (passed) {
    learn = chunkSlowTraceToFast(thoughtResult.trace, { passed, minSteps: ports.minSteps ?? 3 });
    if (learn.ok) { chunkedSkill = learn.chunk; await ports.saveSkill?.(chunkedSkill); }
  } else {
    demote(bank, focus.map((f) => f.id), Number(energy) / 2);
    await ports.recordDeadEnd?.({ task: str(task), reason: str(thoughtResult.error) || 'thought_failed', trace: thoughtResult.trace ?? [], focusIds: focus.map((f) => f.id) });
  }
  return { ok: passed, focus, thoughtResult, chunkedSkill, learn, layerRemoved: applied, attentionStats: statsOf(bank) };
}
