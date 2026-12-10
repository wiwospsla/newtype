// cage-app/state_plane.mjs — 状态平面：三本账只读镜像（只用 fs.readFileSync 读，不持写锁、不写账本原文件）。
// 快照只追加到 <dataDir>/state/snapshots.jsonl；半行/残缺 JSON 跳过并标 partial:true。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { noteFault } from '../core/safe_io.mjs';
import { appendJsonl } from './plane_bus.mjs';
import { tailJsonl } from './dynamic_storage.mjs';

const sha12 = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);
const sizeOf = (v) => (Array.isArray(v) ? v.length : (v && typeof v === 'object' ? Object.keys(v).length : 0));

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) { return noteFault(`state_plane.read:${file}`, e, null); }
}

/** 读 JSONL：返回 { rows, partial, exists, raw } ；坏行跳过 */
function readJsonlSafe(file) {
  const raw = readText(file);
  if (raw == null) return { rows: [], partial: false, exists: false, raw: '' };
  const rows = []; let partial = false;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch (e) { partial = true; noteFault('state_plane.jsonl_line', e, null); }
  }
  return { rows, partial, exists: true, raw };
}

function readJsonSafe(file) {
  const raw = readText(file);
  if (raw == null) return { value: null, partial: false, exists: false, raw: '' };
  try { return { value: JSON.parse(raw), partial: false, exists: true, raw }; } catch (e) { noteFault(`state_plane.json:${file}`, e, null); return { value: null, partial: true, exists: true, raw }; }
}

const maxTs = (rows) => rows.reduce((m, r) => { const t = String(r?.ts || r?.at || r?.createdAt || ''); return t > m ? t : m; }, '');

export function createStatePlane({ dataDir, bus = null } = {}) {
  if (!dataDir) throw new Error('createStatePlane: 缺少 dataDir');
  const dir = path.resolve(String(dataDir));
  const snapFile = path.join(dir, 'state', 'snapshots.jsonl');
  const files = {
    receipts: path.join(dir, 'execution_receipts.jsonl'),
    closure: path.join(dir, 'closure_ledger.json'),
    beliefs: path.join(dir, 'beliefs.json'),
    planeEvents: path.join(dir, 'plane_events.jsonl'),
  };
  let seq = 0;

  function scan() {
    const rc = readJsonlSafe(files.receipts);
    const cl = readJsonSafe(files.closure);
    const bl = readJsonSafe(files.beliefs);
    const ev = readJsonlSafe(files.planeEvents);
    const closureCount = cl.value ? sizeOf(cl.value.loops) + sizeOf(cl.value.closed) : 0;
    const beliefCount = bl.value ? sizeOf(bl.value.beliefs ?? bl.value) : 0;
    const latest = [maxTs(rc.rows), maxTs(ev.rows)].sort().pop() || '';
    return {
      partial: rc.partial || cl.partial || bl.partial || ev.partial,
      counts: { receipts: rc.rows.length, closure: closureCount, beliefs: beliefCount, planeEvents: ev.rows.length },
      hashes: { receipts: sha12(rc.raw), closure: sha12(cl.raw), beliefs: sha12(bl.raw), planeEvents: sha12(ev.raw) },
      latestTs: latest,
      windows: { receipts: [rc.rows[0]?.ts || '', maxTs(rc.rows)], planeEvents: [ev.rows[0]?.ts || '', maxTs(ev.rows)] },
      exists: { receipts: rc.exists, closure: cl.exists, beliefs: bl.exists, planeEvents: ev.exists },
    };
  }

  function snapshot() {
    const s = scan();
    const snap = { id: `snap-${Date.now().toString(36)}-${++seq}`, ts: new Date().toISOString(), partial: s.partial, counts: s.counts, hashes: s.hashes, latestTs: s.latestTs };
    appendJsonl(snapFile, snap);
    bus?.emit({ plane: 'state', kind: 'snapshot', subject: {}, data: { id: snap.id, partial: snap.partial, counts: snap.counts } });
    return snap;
  }

  function diff(a, b) {
    const out = { counts: {}, hashChanged: {}, changed: false };
    for (const k of ['receipts', 'closure', 'beliefs', 'planeEvents']) {
      out.counts[k] = Number(b?.counts?.[k] || 0) - Number(a?.counts?.[k] || 0);
      out.hashChanged[k] = (a?.hashes?.[k] || '') !== (b?.hashes?.[k] || '');
      if (out.counts[k] !== 0 || out.hashChanged[k]) out.changed = true;
    }
    return out;
  }

  /** 只报告不修复：收据条数应不超过事件窗，缺本账/残缺都列入 issues */
  function alignCheck() {
    const s = scan();
    const issues = [];
    for (const k of Object.keys(s.exists)) if (!s.exists[k]) issues.push({ ledger: k, issue: 'missing' });
    if (s.partial) issues.push({ ledger: '*', issue: 'partial_lines' });
    const [rFirst] = s.windows.receipts; const [, eLast] = s.windows.planeEvents;
    if (s.counts.receipts > 0 && s.counts.planeEvents > 0 && rFirst && eLast && eLast < rFirst) issues.push({ ledger: 'planeEvents', issue: 'event_window_before_receipts' });
    return { aligned: issues.length === 0, partial: s.partial, counts: s.counts, issues };
  }

  /** 有界尾部读取（只读末尾字节窗，不整文件进内存）：name ∈ receipts|planeEvents|snapshots */
  function tail(name, opts = {}) {
    const file = name === 'snapshots' ? snapFile : files[name];
    return file ? tailJsonl(file, opts) : { exists: false, rows: [], badLines: 0, size: 0, bytesRead: 0, truncatedHead: false };
  }

  return { snapshot, diff, alignCheck, tail, snapFile };
}
