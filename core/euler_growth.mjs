// core/euler_growth.mjs — 欧拉场账 + 过程级成长铁证（零依赖 · 独立可拆卸 · 只写 dataDir 下自己的两个文件）
// euler_field.json  ：按槽位记录 { slotId, errorGrad, congestion, fluxIn, fluxOut, bedHeight, updatedAt }
// growth_steps.jsonl：每次 run 一行；verifyGrowthEvidence 据此核验 ①先冲突后诞生 ②旧策略占比降 + 新策略占比升 形成交叉。
import fs from 'node:fs';
import path from 'node:path';

const MAX_APPEND_BYTES = 8 * 1024 * 1024; // 追加上限：超过则轮转到 .1，避免日志无界增长
function rotateIfBig(f) { try { if (fs.statSync(f).size > MAX_APPEND_BYTES) fs.renameSync(f, `${f}.1`); } catch (e) { if (e?.code !== 'ENOENT') throw e; } }

const FIELD_FILE = 'euler_field.json';
const STEP_FILE = 'growth_steps.jsonl';
const WINDOWS = 4;
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v) => String(v ?? '').trim();
const r3 = (x) => Math.round(x * 1000) / 1000;

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}
function readJsonl(file) {
  let txt = '';
  try { txt = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const l of txt.split(/\r?\n/)) {
    if (!l.trim()) continue;
    try { out.push(JSON.parse(l)); } catch (_err) { void _err; /* 坏行跳过，不拖垮整本账 */ }
  }
  return out;
}

/** 读欧拉场账：文件缺失或损坏 => 空账。 */
export function readEulerField(dataDir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(String(dataDir), FIELD_FILE), 'utf8'));
    if (j && typeof j.slots === 'object' && j.slots && !Array.isArray(j.slots)) return { slots: j.slots };
  } catch (_err) { void _err; /* 空账 */ }
  return { slots: {} };
}

/** 写（覆盖同槽位）一条场账。非数字字段落 0，不静默吞 slotId。 */
export function recordEulerField(dataDir, entry = {}) {
  const slotId = str(entry.slotId);
  if (!slotId || slotId === '__proto__') return { ok: false, reason: 'BAD_SLOT_ID' };
  const row = {
    slotId, errorGrad: num(entry.errorGrad), congestion: num(entry.congestion),
    fluxIn: num(entry.fluxIn), fluxOut: num(entry.fluxOut), bedHeight: num(entry.bedHeight),
    updatedAt: str(entry.updatedAt) || new Date().toISOString(),
  };
  const field = readEulerField(dataDir);
  field.slots[slotId] = row;
  writeAtomic(path.join(String(dataDir), FIELD_FILE), JSON.stringify(field, null, 2));
  return { ok: true, entry: row, slotCount: Object.keys(field.slots).length };
}

const _seqCache = new Map(); // file -> { size, next }
/** O(1) 取下一个 seq：文件大小未变则用缓存，否则只读尾行 */
function nextSeq(file) {
  let size = 0; try { size = fs.statSync(file).size; } catch { return 0; }
  const hit = _seqCache.get(file);
  if (hit && hit.size === size) return hit.next;
  if (size === 0) return 0;
  const fd = fs.openSync(file, 'r');
  try {
    const len = Math.min(size, 65536); const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) { try { const r = JSON.parse(lines[i]); if (Number.isInteger(r?.seq)) return r.seq + 1; } catch (_err) { void _err; /* 坏行 */ } }
  } finally { fs.closeSync(fd); }
  return readJsonl(file).length;
}
/** 追加一步成长轨迹。seq 由落盘顺序决定，调用方不能自报时序。 */
export function recordGrowthStep(dataDir, step = {}) {
  const runId = str(step.runId);
  const bucket = str(step.bucket);
  const conflictCount = Number(step.conflictCount ?? 0);
  if (!runId || !bucket) return { ok: false, reason: 'BAD_RUN_OR_BUCKET' };
  if (!Number.isFinite(conflictCount) || conflictCount < 0) return { ok: false, reason: 'BAD_CONFLICT_COUNT' };
  const file = path.join(String(dataDir), STEP_FILE);
  const row = {
    seq: nextSeq(file), ts: new Date().toISOString(), runId, bucket, conflictCount,
    birthStrategy: str(step.birthStrategy), usedStrategy: str(step.usedStrategy), passed: step.passed === true,
  };
  fs.mkdirSync(String(dataDir), { recursive: true });
  rotateIfBig(file); fs.appendFileSync(file, `${JSON.stringify(row)}\n`, 'utf8');
  try { _seqCache.set(file, { size: fs.statSync(file).size, next: row.seq + 1 }); } catch { _seqCache.delete(file); }
  return { ok: true, row };
}

/**
 * 核验成长铁证。返回 { ok, legal, crossed, oldStrategy, newStrategy, oldShare[], newShare[], reason }。
 * legal  : 首次 conflict 的 seq 严格小于首次 birth 的 seq；新策略不得在诞生前被使用；新旧策略不同。
 * crossed: 按时间切 4 窗，首窗旧>新、末窗新>旧，且旧占比下降、新占比上升。非法时序一律不算交叉。
 */
export function verifyGrowthEvidence(dataDir, bucket) {
  const b = str(bucket);
  const steps = readJsonl(path.join(String(dataDir), STEP_FILE)).filter((r) => r.bucket === b).sort((x, y) => x.seq - y.seq);
  const out = { ok: false, bucket: b, steps: steps.length, legal: false, crossed: false, oldStrategy: '', newStrategy: '', oldShare: [], newShare: [], reason: '' };
  const birth = steps.find((s) => s.birthStrategy);
  if (!birth) return { ...out, reason: 'NO_BIRTH' };
  out.newStrategy = birth.birthStrategy;
  const conflict = steps.find((s) => s.conflictCount > 0);
  if (!conflict || conflict.seq >= birth.seq) return { ...out, reason: 'CONFLICT_NOT_BEFORE_BIRTH' };
  const before = steps.filter((s) => s.seq < birth.seq && s.usedStrategy);
  const tally = new Map();
  for (const s of before) tally.set(s.usedStrategy, (tally.get(s.usedStrategy) ?? 0) + 1);
  const oldStrategy = [...tally].sort((x, y) => y[1] - x[1])[0]?.[0] ?? '';
  if (!oldStrategy) return { ...out, reason: 'NO_OLD_STRATEGY' };
  if (oldStrategy === birth.birthStrategy) return { ...out, oldStrategy, reason: 'SAME_STRATEGY' };
  if (before.some((s) => s.usedStrategy === birth.birthStrategy)) return { ...out, oldStrategy, reason: 'USED_BEFORE_BIRTH' };
  out.legal = true;
  out.oldStrategy = oldStrategy;
  if (steps.length < WINDOWS) return { ...out, reason: 'TOO_FEW_STEPS' };
  for (let i = 0; i < WINDOWS; i++) {
    const w = steps.slice(Math.floor((i * steps.length) / WINDOWS), Math.floor(((i + 1) * steps.length) / WINDOWS));
    out.oldShare.push(r3(w.filter((s) => s.usedStrategy === oldStrategy).length / w.length));
    out.newShare.push(r3(w.filter((s) => s.usedStrategy === birth.birthStrategy).length / w.length));
  }
  const [o0, oN, n0, nN] = [out.oldShare[0], out.oldShare.at(-1), out.newShare[0], out.newShare.at(-1)];
  out.crossed = o0 > n0 && nN > oN && oN < o0 && nN > n0;
  out.ok = out.legal && out.crossed;
  out.reason = out.crossed ? 'CROSSED' : 'NO_CROSSING';
  return out;
}
