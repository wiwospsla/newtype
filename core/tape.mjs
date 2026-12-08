// core/tape.mjs — 离线 0 成本确定性回放舱 + 分叉安全重放（零依赖 · 独立可拆卸 · 不 import 任何其他模块）
// 铁律：时钟与随机数全部由本模块注入（seed + startTime），回放过程不碰 Date.now / Math.random；
//       磁带是只追加的步骤列表，分叉 = 深拷贝出新磁带，永远不改动原磁带。
// 已知边界：reducer 必须是纯函数（只用入参与 ctx.rand/ctx.now）；reducer 自己偷读真实时钟，本模块拦不住，只能靠 stateHash 事后发现不一致。
import crypto from 'node:crypto';

export const MAIN_FORK = 'main';

/** 稳定序列化：键排序，同内容同字节。 */
const canon = (v) => {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
};
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
export const stateHashOf = (state) => crypto.createHash('sha256').update(canon(state)).digest('hex');

/** mulberry32：32 位种子的确定性伪随机，返回 [0,1) 的函数。 */
function mulberry32(seed) {
  let a = Number(seed) >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 创建录制器。clock 每次调用前进 1ms（确定性），rand 由 seed 决定。
 * record({ input, output, passed, parentSeq, forkId, costMs }) 追加一步；seq 由录制器给，调用方不能自报。
 * parentSeq 缺省 = 上一步（首步为 -1）。tape.steps 是真实步骤数组，tape.meta 记录 seed/startTime 供重放复原。
 */
export function createTapeRecorder({ seed = 42, startTime = 1700000000000 } = {}) {
  const rand = mulberry32(seed);
  let tick = Number(startTime);
  const tape = { ver: 1, meta: { seed: Number(seed), startTime: Number(startTime) }, steps: [] };
  return {
    tape,
    now: () => { const t = tick; tick += 1; return t; },
    rand,
    record({ input = null, output = null, passed = true, parentSeq, forkId = MAIN_FORK, costMs = 0 } = {}) {
      const seq = tape.steps.length;
      const step = {
        seq, parentSeq: Number.isInteger(parentSeq) ? parentSeq : seq - 1, forkId: String(forkId),
        input: clone(input), output: clone(output), passed: passed === true, costMs: Number.isFinite(Number(costMs)) ? Number(costMs) : 0,
      };
      tape.steps.push(step);
      return step;
    },
  };
}

/**
 * 在冲突点 seq 分叉：新磁带 = 主干 0..seq 的深拷贝（forkId 保持原样）+ meta.forkOf 记录来源。
 * 后续往分支里 record 的步骤用 newForkId，seq 从 seq+1 续号，parentSeq 指回分叉点。原磁带一个字节都不会变。
 */
export function forkTapeAt(tape, seq, newForkId) {
  const at = Number(seq);
  if (!tape || !Array.isArray(tape.steps) || !Number.isInteger(at) || at < 0 || at >= tape.steps.length) return { ok: false, reason: 'BAD_FORK_POINT' };
  const id = String(newForkId ?? '').trim();
  if (!id || id === MAIN_FORK) return { ok: false, reason: 'BAD_FORK_ID' };
  if (tape.steps.some((s) => s.forkId === id)) return { ok: false, reason: 'FORK_ID_TAKEN' };
  const branch = { ver: tape.ver, meta: { ...clone(tape.meta), forkOf: { forkId: id, seq: at } }, steps: clone(tape.steps.slice(0, at + 1)) };
  const rec = {
    tape: branch,
    record({ input = null, output = null, passed = true, costMs = 0 } = {}) {
      const s = { seq: branch.steps.length, parentSeq: branch.steps.length - 1, forkId: id, input: clone(input), output: clone(output), passed: passed === true, costMs: Number.isFinite(Number(costMs)) ? Number(costMs) : 0 };
      branch.steps.push(s);
      return s;
    },
  };
  return { ok: true, forkId: id, forkPoint: at, tape: branch, record: rec.record };
}

/**
 * 确定性重放：按 seq 顺序把每步喂给 reducer(state, step, ctx) 得到新状态。
 * ctx = { now, rand }，由 meta.seed/startTime 现场重建，所以同一磁带任何时候重放都字节级一致。
 * 返回 { ok, state, stateHash, steps }；reducer 抛错 => { ok:false, reason:'REDUCER_THROW', atSeq }。
 */
export function replayTape(tape, reducer, initialState = null) {
  if (!tape || !Array.isArray(tape.steps) || typeof reducer !== 'function') return { ok: false, reason: 'BAD_ARGS' };
  const rand = mulberry32(tape.meta?.seed ?? 42);
  let tick = Number(tape.meta?.startTime ?? 1700000000000);
  const ctx = { now: () => { const t = tick; tick += 1; return t; }, rand };
  let state = clone(initialState);
  for (let i = 0; i < tape.steps.length; i++) {
    const step = clone(tape.steps[i]);
    if (step.seq !== i) return { ok: false, reason: 'SEQ_GAP', atSeq: i };
    try { state = clone(reducer(clone(state), step, ctx)); } catch (e) { return { ok: false, reason: 'REDUCER_THROW', atSeq: i, detail: String(e?.message ?? e) }; }
  }
  return { ok: true, state, stateHash: stateHashOf(state), steps: tape.steps.length };
}
