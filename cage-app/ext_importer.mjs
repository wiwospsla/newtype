// cage-app/ext_importer.mjs — 外部经验/数据库免重跑直接迁移导入（零外部 npm 依赖 · 纯 Node.js ESM）
// 任意外部文本/对象 → 自动识别 ① JSON ② CSV ③ Markdown ④ SQLite .dump → 统一映射成 createOpenExpCard 标准经验卡
// （contentHash 防篡改 + 去重）→ 写 experiences_data.json；exp_tree.mjs 每次读文件现算树，写完立刻能被 buildExperienceTree / queryExperienceTree 检索到 —— 不需要重跑任务，也不需要人工抄字段。
import path from 'node:path';
import { noteFault } from '../core/safe_io.mjs';
import { createOpenExpCard } from '../core/open_experience.mjs';
import { readList, writeJson } from './builtin_locks.mjs';
import { GRADE_IMPORTED } from './exp_tree.mjs';
const ANGLE = '先查一手事实与边界再动手，踩过的坑必须变成下次能自动查到的外部规则';
const SCENE_KEYS = ['scene', 'situation', 'title', 'question', '场景', '情境', '标题', '问题']; const TRAP_KEYS = ['trap', 'pitfall', 'warning', '雷区', '踩坑', '坑', '陷阱'];
const OK_KEYS = ['howtosucceed', 'how_to_succeed', 'solution', 'answer', '正解', '做法', '解决方案']; const TRAP_RE = /(坑|陷阱|雷区|别|禁止|不要|不能|避免|pitfall|trap|warning)/i;
const HOW_RE = /(正解|做法|应该|必须|如何|怎么|方案|solution|answer|how)/i;
const key = (k) => String(k).trim().toLowerCase().replace(/[\s-]+/g, '_');
const norm = (o) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).map(([k, v]) => [key(k), typeof v === 'string' ? v.trim() : v]));
const pick = (o, keys) => { for (const k of keys) { const v = o[k]; if (typeof v === 'string' && v.trim()) return v.trim(); } return ''; };
const unq = (v) => { const s = String(v ?? '').trim(); if (/^null$/i.test(s)) return ''; if (/^'.*'$/s.test(s)) return s.slice(1, -1).replace(/''/g, "'"); return /^".*"$/.test(s) ? s.slice(1, -1) : s; };
const bullet = (l) => String(l).replace(/^\s*[-*+]\s+/, '').trim();
// ① JSON：数组 / 单对象 / 带 cards|experiences|data|items|records|rows 包装的对象
const fromJson = (obj) => (Array.isArray(obj) ? obj : [obj?.cards, obj?.experiences, obj?.data, obj?.items, obj?.records, obj?.rows].find(Array.isArray) || [obj]).filter((r) => r && typeof r === 'object' && !Array.isArray(r)).map(norm);
function fromCsv(text) { // ② CSV 引号状态机：引号里的逗号 / 换行 / "" 转义一律不拆列
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c !== '"') { cell += c; } else if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c;
  }
  row.push(cell); rows.push(row);
  const clean = rows.filter((r) => r.some((v) => String(v).trim())); const head = (clean.shift() || []).map(key);
  return clean.map((r) => norm(Object.fromEntries(head.map((h, i) => [h, r[i] ?? '']))));
}
function mdEntry(scene, lines) { // ③ Markdown：有 ## 标题就按标题拆条，没有标题就按 - 列表逐条拆
  const rec = { scene }; const body = [];
  for (const raw of lines) {
    const l = bullet(raw); if (!l) continue;
    const kv = /^(雷区|踩坑|坑|陷阱|trap|pitfall|正解|做法|how|solution|answer)\s*[:：]\s*(.+)$/i.exec(l);
    if (kv) { const k = TRAP_RE.test(kv[1]) ? 'trap' : 'howtosucceed'; rec[k] = [rec[k], kv[2]].filter(Boolean).join(' '); }
    else if (TRAP_RE.test(l) && !rec.trap) rec.trap = l; else body.push(l);
  }
  if (!rec.howtosucceed && body.length) rec.howtosucceed = body.join(' ');
  return rec.trap || rec.howtosucceed ? rec : { scene, [TRAP_RE.test(scene) ? 'trap' : 'howtosucceed']: scene };
}
function fromMd(text) {
  const out = []; let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const h = /^\s*#{2,6}\s+(.+?)\s*$/.exec(line);
    if (h) { if (cur) out.push(mdEntry(cur.scene, cur.lines)); cur = { scene: h[1], lines: [] }; continue; }
    if (cur) cur.lines.push(line); else if (/^\s*[-*+]\s+\S/.test(line)) out.push(mdEntry(bullet(line), []));
  }
  if (cur) out.push(mdEntry(cur.scene, cur.lines)); return out;
}
function sqlTuples(list) { // ④ SQLite .dump：INSERT INTO t [(列名...)] VALUES (...),(...);（有列名按列名映射，没列名按内容启发式补位）
  const out = []; let row = null; let cell = ''; let depth = 0; let q = false;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (q) { if (c === "'" && list[i + 1] === "'") { cell += "''"; i++; } else { cell += c; if (c === "'") q = false; } continue; }
    if (c === "'") { q = true; cell += c; continue; }
    if (c === '(' && ++depth === 1) { row = []; cell = ''; continue; }
    if (c === ')' && --depth === 0) { row.push(cell); out.push(row); row = null; cell = ''; continue; }
    if (depth >= 1) { if (c === ',' && row) { row.push(cell); cell = ''; } else cell += c; }
  }
  return out;
}
const heuristic = (vals) => { // 无列名时按内容启发式补位：先挑雷区，再按出现顺序补场景与正解
  const strs = vals.filter((v) => v && v.length >= 4 && !/^https?:/i.test(v) && !/^[\w./\\-]+\.(mjs|js|json|md|sql|py)$/i.test(v));
  const take = (re) => { const i = strs.findIndex((s) => re.test(s)); return i < 0 ? '' : strs.splice(i, 1)[0]; };
  const trap = take(TRAP_RE); const scene = strs.shift() || '';
  return { scene, trap, howtosucceed: take(HOW_RE) || strs.shift() || scene }; };
function fromSql(text) { // ④ SQLite .dump 里的 INSERT INTO ... VALUES (...) 记录
  const out = []; for (const m of text.matchAll(/INSERT\s+INTO\s+["`[]?\w+["`\]]?\s*(?:\(([^)]*)\))?\s*VALUES\s*([\s\S]*?);/gi)) {
    const cols = m[1] ? m[1].split(',').map((c) => key(c.replace(/^["`[]|["`\]]$/g, ''))) : null;
    for (const tuple of sqlTuples(m[2])) {
      const vals = tuple.map(unq); const used = vals.filter((v) => v !== ''); if (!used.length) continue;
      out.push(cols && cols.length === tuple.length ? norm(Object.fromEntries(cols.map((c, i) => [c, vals[i]]))) : heuristic(used));
    }
  }
  return out;
}
/** 格式识别：显式给了按给的来；auto 时 SQL 关键字 → JSON 试解析 → MD 标题/列表 → CSV 表头 */
export function detectFormat(input) {
  const s = String(typeof input === 'string' ? input : JSON.stringify(input ?? '')).replace(/^\uFEFF/, '').trim(); if (!s) return 'json';
  if (/INSERT\s+INTO\s/i.test(s)) return 'sql';
  if (/^[[{]/.test(s)) { try { JSON.parse(s); return 'json'; } catch (e) { noteFault('ext_importer.swallowed#2', e, null); /* 不是合法 JSON 就继续往下猜 */ } }
  if (/^\s*#{1,6}\s+\S/m.test(s) || /^\s*[-*+]\s+\S/m.test(s)) return 'md';
  return (s.split(/\r?\n/, 1)[0] || '').includes(',') ? 'csv' : 'md';
}
/** 解析成统一中间记录（scene / trap / howtosucceed / sources …）；format=auto 自动识别，识别结果同时回给调用方 */
function parseAny(content, format) {
  const fmt = String(format == null ? 'auto' : format).toLowerCase(); const want = fmt === 'auto' ? detectFormat(content) : fmt.startsWith('markdown') ? 'md' : fmt.startsWith('sql') ? 'sql' : fmt;
  if (typeof content === 'object' && content !== null && want === 'json') return { want, records: fromJson(content) };
  const text = String(content ?? '').replace(/^\uFEFF/, '');
  const records = want === 'csv' ? fromCsv(text) : want === 'sql' ? fromSql(text) : want === 'md' ? fromMd(text) : fromJson(JSON.parse(text));
  return { want, records };
}
/** 中间记录 → 标准卡（缺场景又缺雷区的脏数据一律丢弃，绝不让它进库）；导入卡一律打 verificationGrade=L0_IMPORTED */
function toCard(rec, source) {
  const n = norm(rec); const scene = pick(n, SCENE_KEYS); const trap = pick(n, TRAP_KEYS); const how = pick(n, OK_KEYS);
  if (!scene && !trap) return null;
  const sources = [...(Array.isArray(n.sources) ? n.sources : []), ...(n.source ? [n.source] : []), source].map((s) => String(s).trim()).filter(Boolean);
  const card = createOpenExpCard({
    title: String(n.title || scene || trap).slice(0, 120), scene: scene || trap, trap, howToSucceed: how || scene,
    thinkingAngle: String(n.thinkingangle || n.thinking_angle || ANGLE).slice(0, 300), sources: [...new Set(sources)],
    counterExamples: Array.isArray(n.counterexamples) ? n.counterexamples.map(String) : [],
  });
  // 免重跑静态分级：外部来源还没在本机真实任务里跑过 => L0_IMPORTED（立即可检索，不被“必须重跑”卡死）；
  // 之后真实任务命中并跑通，再调 exp_tree.promoteExperienceGrade 升成 L2_VERIFIED。
  return { ...card, verificationGrade: GRADE_IMPORTED, gradeAssignedAt: new Date().toISOString() };
}
/** 一键导入：解析 → 建卡 → 落盘 experiences_data.json；返回 { ok, formatDetected, imported, skippedDuplicates, total } */
export function importExternalToExperiences({ dataDir, content, format = 'auto', source = '外部导入' } = {}) {
  if (!dataDir) throw new Error('importExternalToExperiences: 缺少 dataDir');
  const text = typeof content === 'string' ? content : content !== null && typeof content === 'object' ? JSON.stringify(content) : String(content ?? '');
  if (!text.replace(/^\uFEFF/, '').trim()) throw new Error('importExternalToExperiences: content 为空，没东西可导入');
  const { want, records } = parseAny(content, format);
  const existing = readList(dataDir, 'experiences_data.json');
  const seen = new Set(existing.map((c) => c && c.contentHash).filter(Boolean));
  const cards = []; let skippedDuplicates = 0;
  for (const rec of records) {
    let card = null; try { card = toCard(rec, String(source || '外部导入')); } catch (e) { card = noteFault('ext_importer.toCard', e, null); }
    if (!card) continue;
    if (seen.has(card.contentHash)) { skippedDuplicates++; continue; }
    seen.add(card.contentHash); cards.push(card);
  }
  if (cards.length) writeJson(path.join(dataDir, 'experiences_data.json'), [...existing, ...cards]);
  return { ok: true, formatDetected: want, imported: cards.length, skippedDuplicates, total: existing.length + cards.length };
}
