// cage-app/plane_bus.mjs — 平面总线（零依赖）：同步进程内 emit/on + 追加落盘 data/plane_events.jsonl
// PlaneEvent = { v:1, ts, traceId, plane:'policy'|'eval'|'state'|'agent', kind, subject:{model,upstream}, data }
import fs from 'node:fs';
import path from 'node:path';
import { noteFault, writeJsonAtomic as writeJsonAtomicCore } from '../core/safe_io.mjs';

const MAX_APPEND_BYTES = 8 * 1024 * 1024; // 追加上限：超过则轮转到 .1，避免日志无界增长
function rotateIfBig(f) { try { if (fs.statSync(f).size > MAX_APPEND_BYTES) { fs.copyFileSync(f, `${f}.1`); fs.truncateSync(f, 0); } } catch (e) { if (e?.code !== 'ENOENT') throw e; } }

/** 追加一行 JSON：有 writeQueue 走异步串行队列，否则同步追加；失败统一登记 noteFault，绝不抛 */
export function appendJsonl(file, obj, writeQueue = null) {
  try {
    if (writeQueue && typeof writeQueue.enqueueAppend === 'function') { void writeQueue.enqueueAppend(file, obj); return true; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    rotateIfBig(file); fs.appendFileSync(file, `${JSON.stringify(obj)}\n`, 'utf8');
    return true;
  } catch (e) { return noteFault(`plane_bus.append:${file}`, e, false); }
}

/** 原子写 JSON：底层复用 core/safe_io.writeJsonAtomic，这里只把「抛错」转成 noteFault + 返回 false（plane 调用方依赖布尔契约，绝不抛） */
export const writeJsonAtomic = (file, data) => {
  try { writeJsonAtomicCore(file, data); return true; } catch (e) { return noteFault(`plane_bus.writeJson:${file}`, e, false); }
};

export function createPlaneBus({ dataDir, writeQueue = null, ringSize = 200 } = {}) {
  const file = path.join(String(dataDir || ''), 'plane_events.jsonl');
  const subs = new Map(); // plane -> Set<fn>（'*' 订阅全部）
  const ring = [];
  return {
    file,
    emit(ev = {}) {
      const e = { v: 1, ts: new Date().toISOString(), ...ev };
      ring.push(e); if (ring.length > ringSize) ring.shift();
      for (const fn of [...(subs.get(e.plane) || []), ...(subs.get('*') || [])]) {
        try { fn(e); } catch (err) { noteFault(`plane_bus.subscriber:${e.plane}`, err, null); } // 订阅者出错不连累发布者
      }
      appendJsonl(file, e, writeQueue);
      return e;
    },
    on(plane, fn) {
      if (typeof fn !== 'function') return () => {};
      if (!subs.has(plane)) subs.set(plane, new Set());
      subs.get(plane).add(fn);
      return () => subs.get(plane)?.delete(fn);
    },
    recent: (limit = 50) => ring.slice(-Math.max(0, Number(limit) || 0)),
  };
}
