// cage-app/idempotency.mjs — 幂等键存储 + 死信队列（DLQ）。零外部依赖，纯 node 内置；落盘走 JSONL 追加，重启重建索引。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { noteFault } from '../core/safe_io.mjs';

const MAX_APPEND_BYTES = 8 * 1024 * 1024; // 追加上限：超过则轮转到 .1，避免日志无界增长
function rotateIfBig(f) { try { if (fs.statSync(f).size > MAX_APPEND_BYTES) fs.renameSync(f, `${f}.1`); } catch (e) { if (e?.code !== 'ENOENT') throw e; } }

export const REDACTED = '***REDACTED***';
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const toBuf = (b) => (Buffer.isBuffer(b) ? b : Buffer.from(b == null ? '' : String(b), 'utf8'));

/** 追加一行 JSON（O_APPEND 单次 write，一行一条；目录不存在先建） */
function appendLine(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  rotateIfBig(file); fs.appendFileSync(file, `${JSON.stringify(obj)}\n`);
}
/** 读 JSONL：缺文件给空；坏行跳过并登记故障（不静默） */
function readJsonl(file, site) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return noteFault(`${site}:read`, e, []); }
  const out = [];
  for (const ln of text.split(/\r?\n/)) {
    if (!ln.trim()) continue;
    try { out.push(JSON.parse(ln)); } catch (e) { noteFault(`${site}:parse`, e, null); }
  }
  return out;
}

/** 请求指纹：方法 + 路径 + 请求体字节的 SHA-256 */
export function fingerprintOf({ method = '', path: p = '', body = '' } = {}) {
  return sha256(`${String(method).toUpperCase()}\n${p}\n${sha256(toBuf(body))}`);
}

/**
 * 幂等存储。acquire() 返回：
 *   { state:'replay', record } 已完成且未过期且指纹一致
 *   { state:'inflight' }       同键同指纹正在处理
 *   { state:'mismatch' }       同键不同指纹
 *   { state:'acquired', complete({status,headers,body}), fail(err) }
 * 只有「完成」落盘；inflight 只在内存（进程崩了本来就没有可回放的结果）。fail() 释放占位，允许客户端重试。
 */
export function createIdempotencyStore({ dataDir, ttlMs = 24 * 3600 * 1000, now = () => Date.now() } = {}) {
  if (!dataDir) throw new Error('createIdempotencyStore: 缺少 dataDir');
  const file = path.join(dataDir, 'idempotency.jsonl');
  const done = new Map(); // key -> { fp, expiresAt, record }
  const inflight = new Map(); // key -> fp
  for (const e of readJsonl(file, 'idempotency')) {
    if (e?.op === 'complete' && e.key && e.record && Number(e.expiresAt) > now()) done.set(e.key, { fp: e.fp, expiresAt: Number(e.expiresAt), record: e.record });
  }
  const live = (key) => {
    const d = done.get(key);
    if (d && d.expiresAt <= now()) { done.delete(key); return null; }
    return d || null;
  };
  function acquire({ key, method = 'POST', path: p = '', body = '', scope = '' } = {}) {
    if (!key) throw new Error('idempotency.acquire: 缺少 key');
    const k = scope ? `${scope}:${key}` : String(key);
    const fp = fingerprintOf({ method, path: p, body });
    const d = live(k);
    if (d) return d.fp === fp ? { state: 'replay', record: d.record } : { state: 'mismatch' };
    if (inflight.has(k)) return inflight.get(k) === fp ? { state: 'inflight' } : { state: 'mismatch' };
    inflight.set(k, fp);
    let settled = false;
    return {
      state: 'acquired',
      complete({ status, headers = {}, body: resBody = '' } = {}) {
        if (settled) return null; settled = true;
        const at = now();
        const record = { status: Number(status) || 200, headers, bodyBase64: toBuf(resBody).toString('base64'), completedAt: new Date(at).toISOString() };
        const expiresAt = at + ttlMs;
        try { appendLine(file, { op: 'complete', key: k, fp, expiresAt, record }); } catch (e) { inflight.delete(k); settled = false; throw e; }
        done.set(k, { fp, expiresAt, record });
        inflight.delete(k);
        return record;
      },
      fail(err) { // 释放占位，不落盘；错误仅供调用方记录
        if (settled) return; settled = true; inflight.delete(k); void err;
      },
    };
  }
  return { acquire, file, stats: () => ({ completed: done.size, inflight: inflight.size }) };
}

const SENSITIVE_SUFFIX = ['authorization', 'apikey', 'password', 'passwd', 'secret', 'cookie', 'token', 'privatekey', 'credentials'];
/** 字段名归一（小写、去 - _ 空格）后以敏感词结尾即视为敏感：x-api-key / api_key / apiKey / access_token / set-cookie 命中，max_tokens / prompt_tokens 不命中 */
export const isSensitiveKey = (k) => { const n = String(k).toLowerCase().replace(/[-_\s]/g, ''); return SENSITIVE_SUFFIX.some((s) => n.endsWith(s)); };
/** 深度脱敏：递归抹掉敏感字段的值（对象/数组都处理），返回新对象，不改入参 */
export function redactSensitive(obj, depth = 0) {
  if (depth > 32 || obj == null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map((v) => redactSensitive(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[k] = isSensitiveKey(k) ? REDACTED : redactSensitive(v, depth + 1);
  return out;
}

/** 死信队列：入队必经 redactSensitive；list 折叠重放记录；追加写，重放结果以 replay 行记录 */
export function createDlqStore({ dataDir } = {}) {
  if (!dataDir) throw new Error('createDlqStore: 缺少 dataDir');
  const file = path.join(dataDir, 'dlq.jsonl');
  const parseBody = (b) => {
    if (b == null) return null;
    if (typeof b === 'object' && !Buffer.isBuffer(b)) return b;
    const s = Buffer.isBuffer(b) ? b.toString('utf8') : String(b);
    try { return JSON.parse(s); } catch (e) { return noteFault('dlq:body_not_json', e, s); }
  };
  function enqueue({ id = crypto.randomUUID(), path: p = '', method = 'POST', headers = {}, body = null, status = 0, error = '', attempts = 1 } = {}) {
    const rec = redactSensitive({ id, ts: new Date().toISOString(), path: p, method, headers, body: parseBody(body), status, error: String(error?.message || error || ''), attempts });
    appendLine(file, { op: 'enqueue', ...rec });
    return rec;
  }
  function list({ onlyPending = true } = {}) {
    const items = new Map();
    for (const e of readJsonl(file, 'dlq')) {
      if (e?.op === 'enqueue' && e.id) { const { op, ...rec } = e; void op; const old = items.get(e.id); items.set(e.id, old ? { ...rec, attempts: Math.max(Number(old.attempts || 1), Number(rec.attempts || 1)), replayed: old.replayed === true, replayStatus: old.replayed === true ? old.replayStatus : null, ...(old.lastReplayAt ? { lastReplayAt: old.lastReplayAt } : {}) } : { ...rec, replayed: false, replayStatus: null }); }
      else if (e?.op === 'replay' && items.has(e.id)) {
        const it = items.get(e.id); it.attempts = Number(it.attempts || 1) + 1; it.replayStatus = e.status; it.lastReplayAt = e.ts;
        if (e.ok) it.replayed = true;
      }
    }
    const all = [...items.values()];
    return onlyPending ? all.filter((i) => !i.replayed) : all;
  }
  function markReplayed(id, { status = 0, ok = false } = {}) {
    appendLine(file, { op: 'replay', id, status, ok: Boolean(ok), ts: new Date().toISOString() });
  }
  return { enqueue, list, markReplayed, redactSensitive, file };
}
