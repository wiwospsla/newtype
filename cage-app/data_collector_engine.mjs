// cage-app/data_collector_engine.mjs — 全节点无遗漏数据收集器（零外部依赖）
// 每个节点事件先追加写有界 collector_events.jsonl（超 maxFileBytes 轮转到 .1，不静默丢），再进内存环形缓冲；
// getHealth 实证核对 10 类必采节点哪些还没采到，缺节点绝不隐瞒。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const REQUIRED_NODE_KINDS = Object.freeze(['ingress', 'route', 'l2_bridge', 'exoskeleton', 'go_player', 'governor', 'bug_engine', 'tool_limb', 'persistence', 'fault_watch']);
export const COLLECTOR_FILE = 'collector_events.jsonl';
const FIELD_MAX = 20000; const STATUSES = new Set(['ok', 'warn', 'bad']);
const sha256 = (v) => crypto.createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v ?? null) ?? 'null').digest('hex');
/** 落盘字段长度上限：超长截断并标注，哈希仍对原值计算 */
function clip(v) {
  if (v === undefined) return null;
  let s; try { s = typeof v === 'string' ? v : JSON.stringify(v); } catch { s = String(v); }
  if (s === undefined) return null;
  return s.length <= FIELD_MAX ? v : { truncated: true, originalChars: s.length, head: s.slice(0, FIELD_MAX) };
}
const errText = (e) => String(e?.stack ?? e?.message ?? e).slice(0, 4000);

export function createDataCollector({ dataDir, maxFileBytes = 8 * 1024 * 1024, ringSize = 400 } = {}) {
  const file = dataDir ? path.join(dataDir, COLLECTOR_FILE) : null;
  const ring = []; const byTrace = new Map(); const byNode = new Map(); const kindCount = {};
  let seq = 0; let total = 0; let dropped = 0; let writeErrors = 0; let lastWriteError = null;
  const MAX_TRACES = Math.max(ringSize, 1) * 2;

  function persist(line) {
    if (!file) return false;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      let size = 0; try { size = fs.statSync(file).size; } catch { size = 0; }
      if (size + line.length > maxFileBytes) fs.renameSync(file, `${file}.1`); // 轮转：旧段整体保留为 .1，只覆盖更老的 .1
      fs.appendFileSync(file, line, 'utf8');
      return true;
    } catch (e) { writeErrors += 1; lastWriteError = errText(e); return false; }
  }
  function evict() {
    while (ring.length > Math.max(1, ringSize)) {
      const old = ring.shift(); dropped += 1; byNode.delete(old.nodeId);
      const arr = byTrace.get(old.traceId); if (arr) { const i = arr.indexOf(old); if (i >= 0) arr.splice(i, 1); if (!arr.length) byTrace.delete(old.traceId); }
    }
    while (byTrace.size > MAX_TRACES) byTrace.delete(byTrace.keys().next().value);
  }

  function record(evt = {}) {
    const e = evt && typeof evt === 'object' ? evt : {};
    seq += 1; total += 1;
    const traceId = String(e.traceId || `t-${Date.now().toString(36)}`);
    const rec = {
      seq, ts: new Date().toISOString(), traceId, nodeId: String(e.nodeId || `n-${seq}`), parentId: e.parentId ? String(e.parentId) : null,
      kind: String(e.kind || 'unknown'), name: String(e.name || e.kind || 'node').slice(0, 200), status: STATUSES.has(e.status) ? e.status : 'ok',
      durMs: Number.isFinite(Number(e.durMs)) ? Number(e.durMs) : 0, source: String(e.source || '').slice(0, 200),
      input: clip(e.input), params: clip(e.params), output: clip(e.output), sense: clip(e.sense), conflicts: clip(e.conflicts), error: e.error == null ? null : errText(e.error),
      inputSha256: sha256(e.input), outputSha256: sha256(e.output),
    };
    persist(JSON.stringify(rec) + '\n'); // 先落盘再入环：进程崩溃也留得下
    ring.push(rec); byNode.set(rec.nodeId, rec); kindCount[rec.kind] = (kindCount[rec.kind] || 0) + 1;
    if (!byTrace.has(traceId)) byTrace.set(traceId, []); byTrace.get(traceId).push(rec);
    evict();
    return { seq: rec.seq, traceId: rec.traceId, nodeId: rec.nodeId, inputSha256: rec.inputSha256, outputSha256: rec.outputSha256 };
  }

  /** 通用包装：同步/异步都行；出错必落一条 bad 再原样抛出 */
  function wrapNode(meta, fn) {
    const m = meta || {}; const t0 = Date.now();
    const done = (status, output, error) => record({ ...m, status, durMs: Date.now() - t0, output, error });
    let out;
    try { out = fn(); } catch (err) { done('bad', null, err); throw err; }
    if (out && typeof out.then === 'function') return out.then((v) => { done('ok', v); return v; }, (err) => { done('bad', null, err); throw err; });
    done('ok', out); return out;
  }

  function getHealth() {
    const covered = REQUIRED_NODE_KINDS.filter((k) => (kindCount[k] || 0) > 0);
    const missing = REQUIRED_NODE_KINDS.filter((k) => !(kindCount[k] > 0));
    return { ok: writeErrors === 0, totalRecorded: total, ringCount: ring.length, droppedCount: dropped, writeErrors, lastWriteError, requiredKinds: [...REQUIRED_NODE_KINDS], coveredKinds: covered, missingKinds: missing, kindCounts: { ...kindCount }, coverageRatio: covered.length / REQUIRED_NODE_KINDS.length, completenessOk: missing.length === 0 };
  }

  function listRuns({ limit = 30 } = {}) {
    const n = Math.min(Math.max(Number(limit) || 30, 1), 200);
    const runs = [...byTrace.entries()].map(([traceId, arr]) => {
      const c = { ok: 0, warn: 0, bad: 0 }; let durMs = 0; for (const r of arr) { c[r.status] += 1; durMs += r.durMs; }
      return { traceId, nodeCount: arr.length, ...c, totalDurMs: durMs, firstTs: arr[0].ts, lastTs: arr[arr.length - 1].ts, lastSeq: arr[arr.length - 1].seq };
    });
    return runs.sort((a, b) => b.lastSeq - a.lastSeq).slice(0, n);
  }

  function getRunTree(traceId) {
    const nodes = byTrace.get(String(traceId)) ?? []; if (!nodes.length) return { ok: false, error: 'trace_not_found', traceId: String(traceId ?? ''), roots: [], nodes: [] };
    const brief = (r) => ({ seq: r.seq, nodeId: r.nodeId, parentId: r.parentId, kind: r.kind, name: r.name, status: r.status, durMs: r.durMs, ts: r.ts, children: [] });
    const map = new Map(nodes.map((r) => [r.nodeId, brief(r)])); const roots = [];
    for (const r of nodes) { const node = map.get(r.nodeId); const p = r.parentId && r.parentId !== r.nodeId ? map.get(r.parentId) : null; if (p) p.children.push(node); else roots.push(node); }
    return { ok: true, traceId: String(traceId), roots, nodes: nodes.map(({ seq: s, nodeId, parentId, kind, name, status, durMs, ts }) => ({ seq: s, nodeId, parentId, kind, name, status, durMs, ts })) };
  }

  function getNodeDetail(nodeId) {
    const r = byNode.get(String(nodeId)); if (!r) return { ok: false, error: 'node_not_found', nodeId: String(nodeId ?? '') };
    return { ok: true, node: { ...r } };
  }

  return { record, wrapNode, getHealth, listRuns, getRunTree, getNodeDetail, recent: (limit = 200) => ring.slice(-Math.min(Math.max(Number(limit) || 200, 1), ringSize)), file };
}
