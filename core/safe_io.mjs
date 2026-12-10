// core/safe_io.mjs — 故障可见的兜底读取（零依赖 · 零相对 import · 纯 node 内置）
// 把「catch { return 默认值; }」里被静默吞掉的真故障（权限不足 / JSON 损坏 / 规则抛错）变成：有界计数 + 最近一次详情 + 每个出处只在 stderr 提示一次。
// 「文件不存在」(ENOENT/ENOTDIR) 是正常的新仓状态，不算故障；兜底返回值与原来完全一致，调用方行为不变。
import fs from 'node:fs';
import path from 'node:path';

const MAX_SITES = 200; // 出处数封顶，故障再多内存也有界
const sites = new Map(); // site -> { count, lastCode, lastMessage, lastAt }
let total = 0;
let droppedSites = 0;

/** 登记一次被兜底的故障并原样返回 fallback：用法 `catch (e) { return noteFault('出处', e, []); }` */
export function noteFault(site, err, fallback) {
  const code = String(err?.code || err?.name || 'ERROR');
  if (code === 'ENOENT' || code === 'ENOTDIR') return fallback;
  const key = String(site || 'unknown');
  let s = sites.get(key);
  if (!s) {
    if (sites.size >= MAX_SITES) { total += 1; droppedSites += 1; return fallback; }
    s = { count: 0, lastCode: '', lastMessage: '', lastAt: '' }; sites.set(key, s);
    process.stderr.write(`[safe_io] 首次兜底 ${key}: ${code} ${String(err?.message || err).slice(0, 160)}\n`); // 同一出处只提示一次，不刷屏
  }
  s.count += 1; total += 1; s.lastCode = code; s.lastMessage = String(err?.message || err).slice(0, 160); s.lastAt = new Date().toISOString();
  return fallback;
}

/** 读 JSON：缺文件静默给 fallback；权限错误 / 损坏 JSON 给 fallback 的同时登记故障 */
export function readJsonOr(file, fallback, site = 'readJsonOr') {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return noteFault(`${site}:${file}`, e, fallback); }
}

/** 只读快照：给 /api/status 与 /api/metrics 看 */
export function faultSnapshot() {
  const bySite = {};
  for (const [k, v] of sites) bySite[k] = { ...v };
  return { total, sites: sites.size, droppedSites, bySite };
}

/** 仅测试用：清空计数 */
export function resetFaults() { sites.clear(); total = 0; droppedSites = 0; }

/** 原子写 JSON：先写同目录临时文件再 rename，失败时清理临时文件并把异常抛给调用方（不吞） */
export function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8'); fs.renameSync(tmp, file); } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (e2) { noteFault('writeJsonAtomic.cleanup', e2, null); }
    throw e;
  }
}
