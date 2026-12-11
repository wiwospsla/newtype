// core/storage_runtime.mjs — 工程底座（零相对 import · 纯 node 内置）：原子写盘 / 单写者互斥锁 / 模块契约校验 / 结构化 JSONL 日志
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** 原子写：同目录 tmp → fsync → rename；任何一步失败都删 tmp 并原样抛出，目标文件要么是旧的完整版，要么是新的完整版 */
export function atomicWriteFile(file, content) {
  const target = path.resolve(String(file));
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ''), 'utf8');
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  let fd = null;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fd = fs.openSync(tmp, 'w');
    let off = 0;
    while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = null;
    fs.renameSync(tmp, target);
    return { ok: true, file: target, bytes: buf.length };
  } catch (err) {
    if (fd !== null) { try { fs.closeSync(fd); } catch (_err) { void _err; /* 句柄可能已失效 */ } }
    try { fs.unlinkSync(tmp); } catch (_err) { void _err; /* tmp 可能根本没建出来 */ }
    throw err;
  }
}
export function atomicWriteJson(file, data) {
  const text = JSON.stringify(data, null, 2);
  if (typeof text !== 'string') throw new TypeError('atomicWriteJson: data 无法序列化为 JSON（undefined / function / symbol）');
  return atomicWriteFile(file, `${text}\n`);
}

/** 读 JSON 并严格区分三态：文件不存在 MISSING / 解析成功 OK / 半写截断或损坏 CORRUPTED（绝不把坏文件当成全新空库）；不抛错 */
export function readJsonSafeWithCorruptionCheck(file) {
  let text;
  try { text = fs.readFileSync(path.resolve(String(file)), 'utf8'); } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return { status: 'MISSING', data: null };
    return { status: 'CORRUPTED', code: 'READ_ERROR', error: String(err?.message ?? err) };
  }
  try { return { status: 'OK', data: JSON.parse(text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text) }; } catch (err) {
    return { status: 'CORRUPTED', code: 'JSON_TRUNCATED_OR_CORRUPT', error: String(err?.message ?? err), bytes: Buffer.byteLength(text, 'utf8') };
  }
}

const readHolder = (lockPath) => { try { const h = JSON.parse(fs.readFileSync(lockPath, 'utf8')); return h && typeof h === 'object' ? h : null; } catch { return null; } };
/** kill(pid, 0) 只探测不发信号：ESRCH = 进程已死；EPERM = 进程活着只是无权发信号，同样算存活 */
const pidAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; }
};
/** 单写者互斥锁：O_EXCL 原子建锁文件；锁里的 pid 还活着就拒绝，死了按陈旧锁清理后重抢一次（best-effort，不防两个进程同时清同一把陈旧锁的微秒窗口） */
export function acquireSingleWriterLock(dataDir, { lockName = '.cage.lock' } = {}) {
  const lockPath = path.join(path.resolve(String(dataDir)), lockName);
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const token = crypto.randomBytes(8).toString('hex');
  const body = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), token });
  const tryCreate = () => {
    const tmp = `${lockPath}.${process.pid}.${token}.tmp`;
    try { fs.writeFileSync(tmp, body, { flag: 'wx' }); fs.linkSync(tmp, lockPath); return true; } catch (e) { if (e?.code === 'EEXIST') return false; throw e; } finally { try { fs.unlinkSync(tmp); } catch (_err) { void _err; /* cleaned */ } }
  };
  let released = false;
  /** 只删自己持有的锁：锁文件里的 token 不是自己的（被别人接管）就绝不动它 */
  const release = () => {
    if (released) return false;
    released = true;
    if (readHolder(lockPath)?.token !== token) return false;
    try { fs.unlinkSync(lockPath); return true; } catch { return false; }
  };
  if (tryCreate()) return { ok: true, lockPath, release };
  const holder = readHolder(lockPath);
  if (holder && pidAlive(holder.pid)) return { ok: false, code: 'DATA_DIR_LOCKED', holderPid: holder.pid, lockPath };
  try { fs.unlinkSync(lockPath); } catch (e) { if (e?.code !== 'ENOENT') throw e; } // 陈旧锁（持有者已死 / 内容损坏）：清掉重抢
  if (tryCreate()) return { ok: true, lockPath, release };
  return { ok: false, code: 'DATA_DIR_LOCKED', holderPid: readHolder(lockPath)?.pid ?? null, lockPath }; // 清理间隙被别的进程抢走
}

/** 模块契约：id 必须是非空字符串，其余 required 字段必须是函数；缺项一次性全列出 */
export function validateModuleContract(mod, { required = ['id', 'run', 'snapshot', 'restore'] } = {}) {
  const missing = [];
  for (const key of required) {
    const v = mod?.[key];
    const good = key === 'id' ? typeof v === 'string' && v.length > 0 : typeof v === 'function';
    if (!good) missing.push(key);
  }
  return missing.length ? { ok: false, code: 'CONTRACT_VIOLATION', missing } : { ok: true, missing };
}

const ZERO_HASH = '0'.repeat(64);
const sha256Hex = (s) => crypto.createHash('sha256').update(s).digest('hex');
/** 只读文件尾部 64KB 取最后一条非空行（收据每条约 300 字节，不必整文件读） */
const lastReceiptLine = (file) => {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size; const len = Math.min(size, 65536);
    const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8').split(/\r?\n/).filter(Boolean).at(-1) ?? '';
  } catch (e) { if (e?.code === 'ENOENT') return ''; throw e; } finally { if (fd !== null) fs.closeSync(fd); }
};
/** 按 UTF-8 字节截断，不切坏多字节字符 */
export const clipUtf8 = (s, maxBytes) => { let o = ''; let n = 0; for (const ch of String(s)) { const b = Buffer.byteLength(ch); if (n + b > maxBytes) break; o += ch; n += b; } return o; };
/** 网关执行收据（防篡改哈希链）：hash = sha256(prevHash|payload)，由网关自己签发写 dataDir/execution_receipts.jsonl；模型拿不到写权限、也算不出下一条 hash */
export function appendExecutionReceipt(dataDir, { traceId, upstream, model, status, bytes, bodySha12 = '', kind = 'gateway_forward' } = {}) {
  const file = path.join(path.resolve(String(dataDir)), 'execution_receipts.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const last = lastReceiptLine(file);
  let prevHash = ZERO_HASH; let seq = 0;
  if (last) {
    let r = null; try { r = JSON.parse(last); } catch { r = null; } // 尾行已损坏：链头换成它的原文哈希，verifyReceiptChain 会在那一行报断点
    prevHash = typeof r?.hash === 'string' ? r.hash : sha256Hex(last);
    seq = Number.isInteger(r?.seq) ? r.seq + 1 : 0;
  }
  const payload = { seq, ts: new Date().toISOString(), traceId: clipUtf8(traceId ?? '', 128), kind: String(kind).slice(0, 64), upstream: String(upstream ?? '').slice(0, 256), model: String(model ?? '').slice(0, 128),
    status: Number(status) || 0, bytes: Number(bytes) || 0, bodySha12: String(bodySha12 ?? '').slice(0, 32) };
  const receipt = { ...payload, prevHash, hash: sha256Hex(`${prevHash}|${JSON.stringify(payload)}`) };
  let prefix = '';
  try { const st = fs.statSync(file); if (st.size > 0) { const fd = fs.openSync(file, 'r'); try { const b = Buffer.alloc(1); fs.readSync(fd, b, 0, 1, st.size - 1); if (b[0] !== 10) prefix = '\n'; } finally { fs.closeSync(fd); } } } catch (e) { if (e?.code !== 'ENOENT') throw e; }
  fs.appendFileSync(file, `${prefix}${JSON.stringify(receipt)}\n`);
  return receipt;
}
/** 逐行校验：JSON 可解析 / seq 连续 / prevHash 接得上 / hash 重算一致；改任意 1 字节必在那一行（或其下一行）断开 */
export function verifyReceiptChain(file) {
  let text;
  try { text = fs.readFileSync(path.resolve(String(file)), 'utf8'); } catch (e) { return e?.code === 'ENOENT' ? { ok: true, count: 0 } : { ok: false, brokenAt: 0, reason: 'READ_ERROR' }; }
  const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
  let prev = ZERO_HASH;
  for (let i = 0; i < lines.length; i += 1) {
    let r = null; try { r = JSON.parse(lines[i]); } catch { r = null; }
    if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, brokenAt: i, reason: 'BAD_JSON' };
    const { prevHash, hash, ...payload } = r;
    if (r.seq !== i) return { ok: false, brokenAt: i, reason: 'SEQ_MISMATCH' };
    if (prevHash !== prev) return { ok: false, brokenAt: i, reason: 'PREV_HASH_MISMATCH' };
    if (sha256Hex(`${prevHash}|${JSON.stringify(payload)}`) !== hash) return { ok: false, brokenAt: i, reason: 'HASH_MISMATCH' };
    prev = hash;
  }
  return { ok: true, count: lines.length };
}

/**
 * 非阻塞异步串行写队列：按文件路径分组的 Promise 链，同一文件的写严格先进先出，不同文件互不等待；
 * 全程 fs.promises，请求路径只入队不等盘，SSE 事件循环不被同步写盘卡住。写失败只计 failed + 回调 onError，绝不抛给调用方。
 * flush() 等全部挂起写盘落地（app.stop() 优雅退出用）；stats() 供观测端点。
 */
export function createAsyncWriteQueue({ onError = null } = {}) {
  const chains = new Map(); let closed = false; let pending = 0; let completed = 0; let failed = 0; let tmpSeq = 0;
  const fail = (err, file) => { failed += 1; try { if (typeof onError === 'function') onError(err, file); } catch (_err) { void _err; /* 回调出错不能连累队列 */ } };
  const run = (file, job) => {
    const key = path.resolve(String(file));
    pending += 1;
    const next = (chains.get(key) || Promise.resolve()).then(() => job(key)).then(() => { completed += 1; return true; }, (err) => { fail(err, key); return false; })
      .finally(() => { pending -= 1; if (chains.get(key) === next) chains.delete(key); });
    chains.set(key, next);
    return next;
  };
  return {
    /** 入队时即刻序列化（快照语义：入队后再改 data 不影响落盘内容）；原子写 = 同目录 tmp → rename */
    enqueueJson(file, data) {
      if (closed) { return Promise.resolve(false); }
      let text;
      try { text = JSON.stringify(data, null, 2); if (typeof text !== 'string') throw new TypeError('enqueueJson: data 无法序列化为 JSON'); } catch (err) { fail(err, String(file)); return Promise.resolve(false); }
      return run(file, async (target) => {
        const tmp = `${target}.${process.pid}.${tmpSeq++}.tmp`;
        try {
          await fs.promises.mkdir(path.dirname(target), { recursive: true });
          await fs.promises.writeFile(tmp, `${text}\n`, 'utf8');
          await fs.promises.rename(tmp, target);
        } catch (err) { await fs.promises.unlink(tmp).catch(() => {}); throw err; }
      });
    },
    /** 追加一行（自动补 \n；非字符串按 JSON 序列化）；同一文件串行保序 */
    enqueueAppend(file, line) {
      if (closed) { return Promise.resolve(false); } // QUEUE_CLOSED：close() 之后绝不再写盘
      let text;
      try { text = typeof line === 'string' ? line : JSON.stringify(line); if (typeof text !== 'string') throw new TypeError('enqueueAppend: line 无法序列化'); } catch (err) { fail(err, String(file)); return Promise.resolve(false); }
      if (!text.endsWith('\n')) text += '\n';
      return run(file, async (target) => { await fs.promises.mkdir(path.dirname(target), { recursive: true }); await fs.promises.appendFile(target, text, 'utf8'); });
    },
    async flush() { while (chains.size) await Promise.allSettled([...chains.values()]); return { ok: true, ...this.stats() }; },
    /** 关闭入口：之后所有入队直接拒绝（resolve false），已入队的仍可 flush 落完 */
    close() { closed = true; return { ok: true }; },
    isClosed: () => closed,
    stats: () => ({ pending, completed, failed }),
  };
}

/** 结构化 JSONL 日志：{ ts, level, service, reqId, event, ...fields }；保留字段不许被 fields 覆盖；写盘失败只计数，绝不拖垮调用方。传入 queue 则走异步串行队列（不阻塞事件循环） */
export function createStructuredLogger({ file = null, service = 'newtype-cage', queue = null } = {}) {
  const byEvent = {}; const byLevel = {}; let total = 0; let writeErrors = 0;
  const target = file ? path.resolve(String(file)) : null;
  const write = (level, event, fields) => {
    const { reqId = null, ...rest } = fields && typeof fields === 'object' ? fields : {};
    const rec = { ts: new Date().toISOString(), level, service, reqId, event: String(event) };
    for (const [k, v] of Object.entries(rest)) if (!(k in rec)) rec[k] = v;
    total += 1; byLevel[level] = (byLevel[level] || 0) + 1; byEvent[rec.event] = (byEvent[rec.event] || 0) + 1;
    if (target) {
      let line;
      try { line = JSON.stringify(rec); } catch { line = JSON.stringify({ ts: rec.ts, level, service, reqId: rec.reqId, event: rec.event, logError: 'unserializable_fields' }); }
      if (queue) queue.enqueueAppend(target, line); // 异步串行：不阻塞事件循环；失败由队列 stats().failed 计数
      else { try { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.appendFileSync(target, `${line}\n`); } catch { writeErrors += 1; } }
    }
    return rec;
  };
  return {
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    error: (event, fields) => write('error', event, fields),
    metrics: () => ({ total, byEvent: { ...byEvent }, byLevel: { ...byLevel }, writeErrors }),
  };
}
