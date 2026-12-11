// core/data_contract.mjs — 生产数据契约 v1（零依赖 · 独立可拆卸 · 不 import 任何其他模块）
// 内容：6 类生产文件的契约版本与初始形态 / 哈希链只追加账 / 3 条硬布尔守恒断言 / 缺文件补齐（绝不覆盖）。
// 已知边界：① 单写者假设（同一文件同一时刻只有一个进程在追加）。
//          ② 哈希链能抓改字节、换序、删中间行；抓不到“整段尾部截断”，调用方应另存 verify 返回的 count/lastHash 当锚点。
//          ③ append 只校验尾行（O(1) 级成本），全链体检请调 verifyHashChain。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const MAX_APPEND_BYTES = 8 * 1024 * 1024; // 追加上限：超过则轮转到 .1，避免日志无界增长
function rotateIfBig(f) { try { if (fs.statSync(f).size > MAX_APPEND_BYTES) fs.renameSync(f, `${f}.1`); } catch (e) { if (e?.code !== 'ENOENT') throw e; } }

export const CONTRACT_VER = 1;
export const GENESIS_HASH = '0'.repeat(64);

const json = (o) => `${JSON.stringify({ ver: CONTRACT_VER, ...o }, null, 2)}\n`;
/** 6 类生产文件 -> 初始内容。jsonl 初始为空文件；json 初始形态必须能被现有读取方（ab_loop / euler_growth）照常读。 */
export const CONTRACT_FILES = Object.freeze({
  'decisions.jsonl': '',
  'policy_snapshot.json': json({ generatedAt: new Date(0).toISOString(), rowCount: 0, failRate: 0, buckets: {}, shortChains: [] }),
  'euler_field.json': json({ slots: {} }),
  'growth_steps.jsonl': '',
  'dead_letters.jsonl': '',
  'world_graph.json': json({ nodes: [], edges: [] }),
});

/** 稳定序列化：键排序，保证同内容同字节。 */
const canon = (v) => {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
};
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const hashOf = (r) => sha(canon({ seq: r.seq, prevHash: r.prevHash, ver: r.ver, ts: r.ts, payload: r.payload }));

/**
 * 原子追加一条哈希链记录：seq 与 prevHash 一律由文件尾行推出，调用方无法自报（payload 里写 prevHash 只是普通数据）。
 * 一行一次 appendFileSync 落盘。尾行损坏/被改 => 拒绝续写并报 CHAIN_BROKEN，绝不在坏链后面接新账。
 */
export function appendHashChained(filePath, payload, { clock = Date.now } = {}) {
  let body; let ts;
  try { body = JSON.parse(JSON.stringify(payload ?? null)); } catch (e) { return { ok: false, reason: 'BAD_PAYLOAD', detail: String(e.message) }; }
  try { ts = new Date(Number(clock())).toISOString(); } catch { return { ok: false, reason: 'BAD_CLOCK' }; }
  let txt = '';
  try { txt = fs.readFileSync(filePath, 'utf8'); } catch (e) { if (e?.code !== 'ENOENT') return { ok: false, reason: 'READ_ERROR', detail: String(e.message) }; }
  let seq = 0; let prevHash = GENESIS_HASH;
  const last = txt.split(/\r?\n/).filter((l) => l.trim()).at(-1);
  if (last !== undefined) {
    let t = null;
    try { t = JSON.parse(last); } catch (_err) { void _err; /* 尾行坏 */ }
    if (!t || t.ver !== CONTRACT_VER || !Number.isInteger(t.seq) || t.hash !== hashOf(t)) return { ok: false, reason: 'CHAIN_BROKEN', detail: 'TAIL_INVALID' };
    seq = t.seq + 1; prevHash = t.hash;
  }
  const row = { seq, prevHash, ver: CONTRACT_VER, ts, payload: body };
  row.hash = hashOf(row);
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  rotateIfBig(filePath); fs.appendFileSync(filePath, `${txt && !txt.endsWith('\n') ? '\n' : ''}${JSON.stringify(row)}\n`, 'utf8');
  return { ok: true, row };
}

/** 逐行验链：版本 / seq 连续 / prevHash 衔接 / hash 重算。出错立即返回 { ok:false, reason:'CHAIN_BROKEN', line(1 起), detail }。文件不存在 = 空链。 */
export function verifyHashChain(filePath) {
  let txt;
  try { txt = fs.readFileSync(filePath, 'utf8'); } catch (e) {
    return e?.code === 'ENOENT' ? { ok: true, count: 0, lastHash: GENESIS_HASH } : { ok: false, reason: 'READ_ERROR', line: 0, detail: String(e.message) };
  }
  const bad = (line, detail) => ({ ok: false, reason: 'CHAIN_BROKEN', line, detail });
  const lines = txt.split(/\r?\n/);
  let prev = GENESIS_HASH; let count = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) { if (i === lines.length - 1) continue; return bad(i + 1, 'BLANK_LINE_INSIDE'); }
    let r = null;
    try { r = JSON.parse(lines[i]); } catch { return bad(i + 1, 'BAD_JSON'); }
    if (!r || typeof r !== 'object' || r.ver !== CONTRACT_VER) return bad(i + 1, 'BAD_VER');
    if (r.seq !== count) return bad(i + 1, `SEQ_MISMATCH expected ${count} got ${r.seq}`);
    if (r.prevHash !== prev) return bad(i + 1, 'PREV_HASH_MISMATCH');
    if (r.hash !== hashOf(r)) return bad(i + 1, 'HASH_MISMATCH');
    prev = r.hash; count += 1;
  }
  return { ok: true, count, lastHash: prev };
}

/**
 * 3 条硬布尔守恒断言，任一不过即拒收：
 * ① 无 evidenceHash（非空字符串）② R3 自动执行 ③ 反例拦截数下降（哪怕 1 条；非数字按下降处理，宁可错杀）。
 */
export function assertConservationInvariants({ record, isR3Auto = false, counterexampleBefore = 0, counterexampleAfter = 0 } = {}) {
  const violations = [];
  const h = record?.evidenceHash;
  if (typeof h !== 'string' || !h.trim()) violations.push('NO_EVIDENCE_HASH');
  if (isR3Auto) violations.push('R3_AUTO_EXECUTE');
  const b = Number(counterexampleBefore); const a = Number(counterexampleAfter);
  if (!Number.isFinite(b) || !Number.isFinite(a) || a < b) violations.push('COUNTEREXAMPLE_DROPPED');
  return { ok: violations.length === 0, violations };
}

/** 补齐生产目录缺失的契约文件。flag:'wx' = 文件已存在就跳过，物理上不可能覆盖已有数据。 */
export function bootstrapContractFiles(dataDir) {
  const dir = String(dataDir);
  const created = []; const existing = [];
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(CONTRACT_FILES)) {
      try { fs.writeFileSync(path.join(dir, name), text, { encoding: 'utf8', flag: 'wx' }); created.push(name); } catch (e) {
        if (e?.code === 'EEXIST') existing.push(name); else throw e;
      }
    }
  } catch (e) { return { ok: false, reason: 'BOOTSTRAP_FAILED', detail: String(e?.message ?? e), created, existing }; }
  return { ok: true, ver: CONTRACT_VER, created, existing };
}
