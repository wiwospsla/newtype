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
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* 句柄可能已失效 */ } }
    try { fs.unlinkSync(tmp); } catch { /* tmp 可能根本没建出来 */ }
    throw err;
  }
}
export function atomicWriteJson(file, data) {
  const text = JSON.stringify(data, null, 2);
  if (typeof text !== 'string') throw new TypeError('atomicWriteJson: data 无法序列化为 JSON（undefined / function / symbol）');
  return atomicWriteFile(file, `${text}\n`);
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
    try { fs.writeFileSync(lockPath, body, { flag: 'wx' }); return true; } catch (e) { if (e?.code === 'EEXIST') return false; throw e; }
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

/** 结构化 JSONL 日志：{ ts, level, service, reqId, event, ...fields }；保留字段不许被 fields 覆盖；写盘失败只计数，绝不拖垮调用方 */
export function createStructuredLogger({ file = null, service = 'newtype-cage' } = {}) {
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
      try { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.appendFileSync(target, `${line}\n`); } catch { writeErrors += 1; }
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
