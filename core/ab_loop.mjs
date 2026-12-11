// core/ab_loop.mjs — 大包《A/B 双环境物理隔离》（零依赖 · 独立可拆卸）
//
// 核心铁律：
//   1. A 层（在线）只追加写 decisions.jsonl，只读 policy_snapshot.json；代码级绝不读 decisions.jsonl（热路径零重算）。
//   2. B 层（复盘）只在信号触发时跑：失败率突增 / 出现新候选 / 快照过期。无信号直接返回 ran:false。
//   3. B 层读 decisions.jsonl 重算各场景桶 UCB 统计；临时组合(combo)连续成功 >= 3 次才晋升进 short_chains.json。
//   4. policy_snapshot.json 一律 tmp + rename 原子覆写，A 层任何时刻读到的都是完整文件。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const DECISIONS_FILE = 'decisions.jsonl';
export const SNAPSHOT_FILE = 'policy_snapshot.json';
export const SHORT_CHAINS_FILE = 'short_chains.json';
export const PROMOTE_STREAK = 3;
export const AB_DEFAULTS = Object.freeze({ ttlMs: 10 * 60 * 1000, window: 10, spikeAbs: 0.5, spikeDelta: 0.3, alpha: 1.0 });

const readJson = (file, fb) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fb; } };
function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** A 层写：追加一行决策。combo 非空 = 临时组合（chainId 列表）。 */
export function recordDecisionA(dataDir, { bucket = 'default', chainId = '', success = false, reward, combo, expIds, pre, post, ts } = {}) {
  const row = { ts: ts ?? new Date().toISOString(), bucket: String(bucket), chainId: String(chainId), success: !!success, reward: Number.isFinite(Number(reward)) ? Number(reward) : (success ? 1 : 0) };
  if (Array.isArray(combo) && combo.length) row.combo = combo.map(String);
  if (Array.isArray(expIds) && expIds.length) row.expIds = expIds.map(String); // 本次决策实际引用的经验 id（可溯源）
  if (Array.isArray(pre) && pre.length) row.pre = pre.map(String); // 晋升短链时带上真实前/后态，不用占位
  if (Array.isArray(post) && post.length) row.post = post.map(String);
  fs.mkdirSync(String(dataDir), { recursive: true });
  fs.appendFileSync(path.join(String(dataDir), DECISIONS_FILE), JSON.stringify(row) + '\n', 'utf8');
  return { ok: true, row };
}

/** A 层读：只读快照，给出该场景桶的预排序。快照缺失 => NO_SNAPSHOT（调用方走默认排序）。 */
export function selectPolicyA(dataDir, { bucket = 'default', k = 3 } = {}) {
  const snap = readJson(path.join(String(dataDir), SNAPSHOT_FILE), null);
  if (!snap || typeof snap !== 'object') return { ok: false, reason: 'NO_SNAPSHOT', ranking: [] };
  const ranking = (snap.buckets?.[bucket] ?? []).slice(0, k);
  return { ok: true, generatedAt: snap.generatedAt, ranking, shortChains: snap.shortChains ?? [] };
}

const MAX_DECISIONS_BYTES = 1048576; // 1MB 尾部有界窗：防止空闲 O(n) 全量读盘拖垮进程
const readDecisions = (dataDir, { maxBytes = MAX_DECISIONS_BYTES } = {}) => {
  const file = path.join(String(dataDir), DECISIONS_FILE);
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    if (size <= 0) return { rows: [], fileSize: 0 };
    const len = Math.min(size, Math.max(4096, Number(maxBytes) || MAX_DECISIONS_BYTES));
    const start = size - len;
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    let raw = buf.toString('utf8');
    const crCount = (raw.match(/\r\n/g) || []).length; // CRLF 每行多 1 字节：折算成 LF 口径，使快照与换行风格无关
    if (start > 0) { const nl = raw.indexOf('\n'); raw = nl >= 0 ? raw.slice(nl + 1) : ''; } // 丢弃窗口左端残行
    return { rows: raw.split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean), fileSize: size - crCount };
  } catch { return { rows: [], fileSize: 0 }; } finally { if (fd !== null) { try { fs.closeSync(fd); } catch (_err) { void _err; /* closed */ } } }
};

/** 判断是否该复盘：返回触发信号数组（空 = 不用跑） */
function reviewSignals(rows, snap, now, cfg, fileSize = 0) {
  const signals = [];
  if (!snap) return rows.length ? ['STALE_SNAPSHOT'] : [];
  const hasNew = fileSize > (snap.decisionsBytes ?? 0) || rows.length > (snap.rowCount ?? 0);
  if (now - Date.parse(snap.generatedAt || 0) > cfg.ttlMs && hasNew) signals.push('STALE_SNAPSHOT');
  const known = new Set(Object.values(snap.buckets ?? {}).flat().map((r) => r.id));
  if (rows.some((r) => r.chainId && !known.has(r.chainId))) signals.push('NEW_CANDIDATE');
  const recent = rows.slice(-cfg.window);
  const rate = recent.length ? recent.filter((r) => !r.success).length / recent.length : 0;
  if (rate >= cfg.spikeAbs && rate - (snap.failRate ?? 0) >= cfg.spikeDelta) signals.push('FAIL_SPIKE');
  return signals;
}

/** B 层：按信号复盘。force=true 跳过信号判断。 */
export function runReviewB(dataDir, { now = Date.now(), force = false, ...over } = {}) {
  const cfg = { ...AB_DEFAULTS, ...over };
  const dir = String(dataDir);
  const { rows, fileSize } = readDecisions(dir);
  const snapOld = readJson(path.join(dir, SNAPSHOT_FILE), null);
  const signals = force ? ['FORCED'] : reviewSignals(rows, snapOld, now, cfg, fileSize);
  if (!signals.length) return { ran: false, signals };

  const stats = {}; // bucket -> id -> { n, sum }
  const streaks = new Map(); // combo key -> { combo, streak }
  for (const r of rows) {
    if (r.chainId) { const x = ((stats[r.bucket] ??= {})[r.chainId] ??= { n: 0, sum: 0 }); x.n += 1; x.sum += Number(r.reward) || 0; }
    if (Array.isArray(r.combo) && r.combo.length) {
      const key = r.combo.join('>');
      const s = streaks.get(key) ?? { combo: r.combo, streak: 0 };
      s.streak = r.success ? s.streak + 1 : 0;
      if (r.success && r.pre) s.pre = r.pre;
      if (r.success && r.post) s.post = r.post;
      streaks.set(key, s);
    }
  }
  const buckets = {};
  for (const [b, ids] of Object.entries(stats)) {
    const Ns = Object.values(ids).reduce((s, x) => s + x.n, 0);
    buckets[b] = Object.entries(ids).map(([id, x]) => {
      const mean = x.sum / x.n;
      return { id, n: x.n, mean, score: mean + cfg.alpha * Math.sqrt(Math.log(Ns + 1) / (x.n + 1)) };
    }).sort((a, c) => c.score - a.score || a.id.localeCompare(c.id));
  }

  const shortFile = path.join(dir, SHORT_CHAINS_FILE);
  const shortChains = readJson(shortFile, []);
  const promoted = [];
  for (const [key, s] of streaks) {
    // 与 tools/hydrate_structures.compileShortChain 同形：id/name/pre/steps/post/fallback/contentHash，再叠加 ab_loop 自有的 key/chain/streak
    const contentHash = crypto.createHash('sha256').update(JSON.stringify({ combo: s.combo })).digest('hex').slice(0, 12);
    if (s.streak >= PROMOTE_STREAK && !shortChains.some((c) => c.key === key || c.contentHash === contentHash)) {
      const entry = {
        id: `sc-ab-${contentHash.slice(0, 10)}`, name: key.slice(0, 60), pre: s.pre ?? [`entry:${s.combo[0]}`], steps: s.combo,
        post: s.post ?? [`exit:${s.combo.at(-1)}`], fallback: '晋升自连续成功组合；失败回退人工复核', purposeHints: ['ab_loop'],
        source: 'ab_loop:promote', contentHash, key, chain: s.combo, streak: s.streak, promotedAt: new Date(now).toISOString(),
      };
      shortChains.push(entry); promoted.push(entry);
    }
  }
  if (promoted.length) writeJsonAtomic(shortFile, shortChains);

  const failRate = rows.length ? rows.filter((r) => !r.success).length / rows.length : 0;
  const snapshot = { generatedAt: new Date(now).toISOString(), rowCount: rows.length, decisionsBytes: fileSize, failRate, buckets, shortChains: shortChains.map((c) => c.chain ?? c.steps).filter(Array.isArray) };
  writeJsonAtomic(path.join(dir, SNAPSHOT_FILE), snapshot);
  return { ran: true, signals, promoted, snapshot };
}
export const unReviewB = runReviewB; // 任务书里首字母被转义吞掉，两个名字都保留
