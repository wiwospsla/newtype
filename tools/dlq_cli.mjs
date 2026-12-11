// tools/dlq_cli.mjs — newtype dlq 子命令：list / replay。零外部依赖。
import path from 'node:path';
import { createDlqStore, REDACTED } from '../cage-app/idempotency.mjs';

/** newtype dlq list | replay <id>：看/重放死信队列。replay 把记录（已脱敏）原样 POST 回网关，鉴权头由网关补上本机上游 Key；成功才标记完成 */
export async function runDlq({ action = 'list', id = '', dataDir = process.env.CAGE_DATA_DIR || path.join(process.cwd(), 'data'), url = 'http://127.0.0.1:18900', all = false, fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const store = createDlqStore({ dataDir: path.resolve(String(dataDir)) });
  if (action === 'list') { const items = store.list({ onlyPending: !all }); return { ok: true, count: items.length, items: items.map((i) => ({ id: i.id, ts: i.ts, method: i.method, path: i.path, status: i.status, error: i.error, attempts: i.attempts, replayed: i.replayed })) }; }
  if (action !== 'replay') return { ok: false, error: 'UNKNOWN_DLQ_ACTION', nextStep: '用法: newtype dlq list [--data-dir dir] | newtype dlq replay <id> [--url http://127.0.0.1:18900] [--data-dir dir]' };
  const item = store.list({ onlyPending: false }).find((i) => i.id === id);
  if (!item) return { ok: false, error: 'DLQ_ID_NOT_FOUND', id };
  const DROP = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive', 'accept-encoding', 'traceparent']);
  const headers = {};
  for (const [k, v] of Object.entries(item.headers || {})) if (!DROP.has(k.toLowerCase()) && v !== REDACTED) headers[k] = String(v);
  const body = item.body == null ? undefined : typeof item.body === 'string' ? item.body : JSON.stringify(item.body);
  if (body !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json';
  let status = 0; let error = '';
  try { const r = await fetchImpl(new URL(item.path || '/', url), { method: item.method || 'POST', headers, body, signal: AbortSignal.timeout(timeoutMs) }); status = r.status; await r.arrayBuffer(); }
  catch (e) { error = String(e?.message || e); }
  const ok = status >= 200 && status < 300;
  store.markReplayed(id, { status, ok });
  return { ok, id, status, ...(error ? { error } : {}) };
}

export async function mainDlq(argv) {
  const flags = {}; const pos = [];
  for (let i = 0; i < argv.length; i++) { if (argv[i] === '--all') flags.all = true; else if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[++i]; else pos.push(argv[i]); }
  const r = await runDlq({ action: pos[0] || 'list', id: pos[1] || '', ...(flags['data-dir'] ? { dataDir: flags['data-dir'] } : {}), ...(flags.url ? { url: flags.url } : {}), all: Boolean(flags.all) });
  process.stdout.write(`${JSON.stringify(r, null, 2)}\n`); return r.ok ? 0 : 1;
}
