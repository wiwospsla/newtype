// gates/buglog.mjs — BUGLOG.yaml 轻量解析器（零依赖；只支持 "bugs:" 下 "- id:" 列表 + "key: value" 标量，值可带引号）
import fs from 'node:fs';
import path from 'node:path';

const unquote = (s) => {
  const t = s.trim();
  if (t.length >= 2 && ((t[0] === '"' && t.endsWith('"')) || (t[0] === "'" && t.endsWith("'")))) return t.slice(1, -1);
  return t.replace(/\s+#.*$/, '');
};

/** 解析 BUGLOG 文本，返回条目数组 [{ id, status, file, severity, ... }]；缺 id 的块丢弃 */
export function parseBuglog(text) {
  const entries = []; let cur = null;
  for (const raw of String(text).split(/\r?\n/)) {
    if (/^\s*(#.*)?$/.test(raw)) continue;
    const start = raw.match(/^\s*-\s+([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (start) { cur = { [start[1]]: unquote(start[2]) }; entries.push(cur); continue; }
    const kv = raw.match(/^\s+([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (kv && cur) cur[kv[1]] = unquote(kv[2]);
  }
  return entries.filter((e) => typeof e.id === 'string' && e.id !== '');
}

/** 读 rootDir/BUGLOG.yaml；文件缺失返回 null（调用方必须当红处理，不许当空台账） */
export function readBuglog(rootDir) {
  try { return parseBuglog(fs.readFileSync(path.join(rootDir, 'BUGLOG.yaml'), 'utf8')); } catch { return null; }
}
