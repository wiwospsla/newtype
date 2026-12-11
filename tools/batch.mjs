// tools/batch.mjs — newtype batch：JSONL 批处理 + 断点续跑 + HMAC-SHA256 签名 Webhook 事件出口。零外部依赖。
// 退出码固定：0 全成功 / 2 部分失败 / 1 系统或入参错误。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { noteFault, readJsonOr } from '../core/safe_io.mjs';
import { createDlqStore } from '../cage-app/idempotency.mjs';

const MAX_APPEND_BYTES = 8 * 1024 * 1024; // 追加上限：超过则轮转到 .1，避免日志无界增长
function rotateIfBig(f) { try { if (fs.statSync(f).size > MAX_APPEND_BYTES) fs.renameSync(f, `${f}.1`); } catch (e) { if (e?.code !== 'ENOENT') throw e; } }

const SCHEMA = 'newtype.batch/1';
const EVENT = 'newtype.batch.completed';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lines = (s) => String(s).split(/\r?\n/);

function writeAtomic(file, text) { // tmp + rename：崩在半路不留半截文件
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, text); fs.renameSync(tmp, file);
}

/** 签名 Webhook：x-newtype-signature: sha256=<hmac hex>；网络错误或 5xx 指数退避重试，最终失败写入 dlqStore */
export async function sendSignedWebhook({ url, secret = '', event, maxRetries = 3, baseDelayMs = 50, dlqStore = null, fetchImpl = globalThis.fetch } = {}) {
  const body = JSON.stringify(event ?? {});
  const sig = crypto.createHmac('sha256', secret).update(body).digest('hex');
  const headers = { 'content-type': 'application/json', 'x-newtype-signature': `sha256=${sig}`, 'x-newtype-event': EVENT };
  let attempts = 0; let status = 0; let error = '';
  for (let i = 0; i <= Math.max(0, maxRetries); i++) {
    attempts += 1; status = 0; error = '';
    try { const r = await fetchImpl(url, { method: 'POST', headers, body }); status = r.status; await r.arrayBuffer(); }
    catch (e) { error = String(e?.message || e); }
    if (status >= 200 && status < 300) return { ok: true, status, attempts, dlq: false };
    if (status >= 400 && status < 500) break; // 客户端错误重试无意义
    if (i < maxRetries) await sleep(baseDelayMs * 2 ** i);
  }
  let dlq = false;
  if (dlqStore) {
    try { dlqStore.enqueue({ path: url, method: 'POST', headers, body, status, error: error || `HTTP ${status}`, attempts }); dlq = true; }
    catch (e) { noteFault('batch#dlq', e, null); }
  }
  return { ok: false, status, attempts, error, dlq };
}

const okIds = (outFile) => { // 扫输出文件里 status==='ok' 的 id
  const ids = new Set();
  if (!fs.existsSync(outFile)) return ids;
  for (const l of lines(fs.readFileSync(outFile, 'utf8'))) {
    if (!l.trim()) continue;
    try { const r = JSON.parse(l); if (r?.status === 'ok' && r.id != null) ids.add(String(r.id)); } catch (e) { noteFault('batch#out_line', e, null); }
  }
  return ids;
};

/** 逐行跑 JSONL：已 ok 的 id 自动跳过；concurrency 并发池；每行完成即追加输出并原子更新 checkpoint */
export async function runBatch({ inFile, outFile, url = '', concurrency = 4, handler = null, headers = {}, webhookUrl = process.env.CAGE_WEBHOOK_URL || '', webhookSecret = process.env.CAGE_WEBHOOK_SECRET || '', dataDir = '', fetchImpl = globalThis.fetch } = {}) {
  const fail = (error) => ({ ok: false, exitCode: 1, schema: SCHEMA, error, total: 0, skipped: 0, succeeded: 0, failed: 0, outFile: outFile ?? null, webhook: null });
  if (!inFile || !outFile) return fail('MISSING_IN_OR_OUT');
  if (!handler && !url) return fail('MISSING_URL_OR_HANDLER');
  if (!fs.existsSync(inFile)) return fail('IN_FILE_NOT_FOUND');
  let items;
  try {
    items = lines(fs.readFileSync(inFile, 'utf8')).map((l, i) => ({ l, n: i + 1 })).filter((x) => x.l.trim()).map(({ l, n }) => {
      try { const o = JSON.parse(l); if (o && typeof o === 'object' && o.id != null) return { id: String(o.id), item: o }; return { id: `line-${n}`, bad: 'MISSING_ID' }; }
      catch (e) { return { id: `line-${n}`, bad: `BAD_JSON: ${e.message}` }; }
    });
  } catch (e) { return fail(String(e?.message || e)); }
  const done = okIds(outFile);
  const todo = items.filter((x) => !done.has(x.id));
  const skipped = items.length - todo.length;
  let succeeded = 0; let failed = 0; const ckFile = `${outFile}.checkpoint.json`;
  const prev = readJsonOr(ckFile, null, 'batch#ck');
  const run = handler || (async (item) => {
    const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': `batch:${item.id}`, ...headers }, body: JSON.stringify(item) });
    const text = await r.text();
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    try { return JSON.parse(text); } catch (e) { return noteFault('batch#resp_not_json', e, text); }
  });
  fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  const record = (rec) => {
    rotateIfBig(outFile); fs.appendFileSync(outFile, `${JSON.stringify(rec)}\n`);
    if (rec.status === 'ok') { succeeded += 1; done.add(rec.id); } else failed += 1;
    writeAtomic(ckFile, `${JSON.stringify({ schema: SCHEMA, inFile, outFile, total: items.length, completedIds: [...done], failedThisRun: failed, updatedAt: rec.ts, previousRun: prev?.updatedAt ?? null })}\n`);
  };
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const x = todo[next++]; const base = { schema: SCHEMA, id: x.id };
      if (x.bad) { record({ ...base, status: 'error', error: x.bad, ts: new Date().toISOString() }); continue; }
      try { const result = await run(x.item); record({ ...base, status: 'ok', result: result ?? null, ts: new Date().toISOString() }); }
      catch (e) { record({ ...base, status: 'error', error: String(e?.message || e), ts: new Date().toISOString() }); }
    }
  };
  const n = Math.max(1, Math.min(Math.floor(Number(concurrency)) || 1, Math.max(1, todo.length)));
  try { await Promise.all(Array.from({ length: n }, worker)); } catch (e) { return fail(String(e?.message || e)); }
  const exitCode = failed === 0 ? 0 : 2;
  let webhook = null;
  if (webhookUrl) {
    const dlqStore = dataDir ? createDlqStore({ dataDir: path.resolve(String(dataDir)) }) : null;
    const event = { schema: SCHEMA, event: EVENT, total: items.length, skipped, succeeded, failed, exitCode, outFile, ts: new Date().toISOString() };
    webhook = await sendSignedWebhook({ url: webhookUrl, secret: webhookSecret, event, dlqStore, fetchImpl });
  }
  return { ok: failed === 0, exitCode, schema: SCHEMA, total: items.length, skipped, succeeded, failed, outFile, webhook };
}

export async function mainBatch(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[++i];
  const r = await runBatch({ inFile: flags.in, outFile: flags.out, url: flags.url || '', concurrency: Number(flags.concurrency ?? 4), ...(flags['data-dir'] ? { dataDir: flags['data-dir'] } : {}), ...(process.env.CAGE_WARDEN_TOKEN ? { headers: { 'x-warden-token': process.env.CAGE_WARDEN_TOKEN } } : {}) });
  process.stdout.write(`${JSON.stringify(r, null, 2)}\n`); return r.exitCode;
}
