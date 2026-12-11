// core/closure_ledger.mjs — 防转移注意力 · 未闭环权重账本（Zeigarnik Open-Loop Weighted Closure Ledger）
// 零相对 import，只用 node:fs / node:path；<=160 行。
// 规矩：被提到的活按权重挂账；MUST_CLOSE/HIGH 没收口之前，物理禁止切题。
//   ① 登记必须带 verbatimRef（用户原话出处），否则拒收；
//   ② 同 id 重复登记只升权不降权（防悄悄降权逃避收口）；
//   ③ 勾销必须带真实 evidenceRef（测试输出/文件行号），嘴上说收口了不算；
//   ④ 闸门 checkClosureGate 给出 canSwitchTopic / tension / blockingLoops / directive；
//   ⑤ 落盘原子（先写 .tmp 再 rename），读盘缺文件/坏文件返回空账本。
import fs from 'node:fs';
import path from 'node:path';

export const WEIGHT_ORDER = Object.freeze({ MUST_CLOSE: 3, HIGH: 2, NORMAL: 1 });
export const CLOSURE_CONTRACT = Object.freeze({
  file: 'closure_ledger.json',
  weights: Object.keys(WEIGHT_ORDER),
  rules: ['登记必带 verbatimRef', '同 id 只升权不降权', '勾销必带 evidenceRef', '存在 >= 阈值权重的未闭环项 = 禁止切题'],
});

const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';
const isLedger = (l) => l !== null && typeof l === 'object' && Array.isArray(l.loops) && Array.isArray(l.closed);

export function createClosureLedger() {
  return { version: 1, loops: [], closed: [] };
}

export function addOpenLoop(ledger, { id, title, weight = 'HIGH', reason = '', verbatimRef = '', now = Date.now() } = {}) {
  if (!isLedger(ledger)) return { ok: false, error: 'INVALID_LEDGER' };
  if (!nonEmpty(id) || !nonEmpty(title) || !nonEmpty(verbatimRef)) return { ok: false, error: 'INVALID_OPEN_LOOP' };
  if (typeof weight !== 'string' || !Object.hasOwn(WEIGHT_ORDER, weight)) return { ok: false, error: 'INVALID_WEIGHT' };
  const existing = ledger.loops.find((l) => l.id === id);
  if (existing) {
    // 幂等升级：只升不降
    if (WEIGHT_ORDER[weight] > WEIGHT_ORDER[existing.weight]) { existing.weight = weight; existing.upgradedAt = now; }
    return { ok: true, loop: existing };
  }
  const loop = { id, title, weight, reason: String(reason), verbatimRef, openedAt: now };
  ledger.loops.push(loop);
  return { ok: true, loop };
}

export function closeLoop(ledger, id, { evidenceRef = '', note = '', now = Date.now() } = {}) {
  if (!isLedger(ledger)) return { ok: false, error: 'INVALID_LEDGER' };
  if (!nonEmpty(evidenceRef)) return { ok: false, error: 'MISSING_EVIDENCE_REF' };
  const i = ledger.loops.findIndex((l) => l.id === id);
  if (i < 0) return { ok: false, error: 'LOOP_NOT_FOUND' };
  const [loop] = ledger.loops.splice(i, 1);
  ledger.closed.push({ ...loop, evidenceRef, note: String(note), closedAt: now });
  return { ok: true, id, remainingOpen: ledger.loops.length };
}

export function checkClosureGate(ledger, { minBlockingWeight = 'MUST_CLOSE' } = {}) {
  if (ledger?.corrupt === true) {
    return { ok: true, canSwitchTopic: false, corrupt: true, reason: 'LEDGER_CORRUPT', tension: 0, blockingLoops: [], directive: '账本文件损坏，fail-closed：禁止切题，先人工修复账本！' };
  }
  const min = WEIGHT_ORDER[minBlockingWeight] ?? WEIGHT_ORDER.MUST_CLOSE;
  const loops = isLedger(ledger) ? ledger.loops : [];
  const blockingLoops = loops.filter((l) => (WEIGHT_ORDER[l.weight] ?? 0) >= min);
  if (blockingLoops.length > 0) {
    return {
      ok: true,
      canSwitchTopic: false,
      tension: blockingLoops.reduce((s, l) => s + WEIGHT_ORDER[l.weight], 0),
      blockingLoops,
      directive: '存在高权重未闭环收口项，禁止转移注意力，必须先收口再切题！',
    };
  }
  return { ok: true, canSwitchTopic: true, tension: 0, blockingLoops: [], directive: 'ALL_REQUIRED_CLOSED' };
}

export function saveClosureLedger(filePath, ledger) {
  if (ledger?.corrupt === true) return { ok: false, error: 'REFUSE_OVERWRITE_CORRUPT' }; // 损坏账本绝不静默覆写成空结构
  if (!isLedger(ledger)) return { ok: false, error: 'INVALID_LEDGER' };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
  return { ok: true, file: filePath, open: ledger.loops.length, closed: ledger.closed.length };
}

// corrupt 标记设为不可枚举：对旧调用方仍 deepEqual 于空账本，但 checkClosureGate 读得到 ledger.corrupt === true
function corruptLedger() {
  return Object.defineProperty(createClosureLedger(), 'corrupt', { value: true, enumerable: false });
}

export function loadClosureLedger(filePath) {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!isLedger(raw)) return corruptLedger();
    return { version: 1, loops: raw.loops, closed: raw.closed };
  } catch (e) {
    if (e?.code === 'ENOENT') return createClosureLedger();
    return corruptLedger();
  }
}

/** 三个入口（caged_coder / admin_api / mcp_server）共用的只读状态：读盘、不写盘。 */
export function closureLedgerStatus(dataDir, opts = {}) {
  const file = path.join(String(dataDir), CLOSURE_CONTRACT.file);
  const ledger = loadClosureLedger(file);
  return {
    ok: true,
    readOnly: true,
    persisted: fs.existsSync(file),
    corrupt: ledger?.corrupt === true,
    contract: CLOSURE_CONTRACT,
    open: ledger.loops,
    closedCount: ledger.closed.length,
    closureGate: checkClosureGate(ledger, opts),
  };
}
