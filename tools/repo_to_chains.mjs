#!/usr/bin/env node
// tools/repo_to_chains.mjs — 外部离线拆链引擎（独立可拆卸 · 零外部 npm 依赖 · 原生 node:sqlite 直读二进制库）
// 架构铁律：拆短链/吞经验 = 外部资产的「离线预处理」，绝不塞进运行时笼子网关 proxy.mjs；笼子只读产出物，一个字节扫描代码都不留。
// 任意源通吃：--repo（别名 --input）可给整个目录，也可直接给单个 .sqlite/.db/.json/.csv/.md/.sql 文件；进库前必过三向自动对齐：
//   ① 撞用户红线 => BLOCKED_BY_USER_RULE 拦死；② 与本地同情境经验方向相反 => CONFLICT_DISPUTED 只标记不覆盖本地；③ 去特化清洗（剥离 C:\... 与 /Users/...）=> ALIGNED_MERGED 入库。
// 落盘 short_chains + thought_circuits(L0_DRAFT) + experiences_data(L0_IMPORTED) + alignment_report.json（白盒报告）
// 用法：node tools/repo_to_chains.mjs --repo <目录或单文件> --out-data <笼子dataDir> [--allowed-root <允许根>] [--tag <来源标签>]
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createOpenExpCard } from '../core/open_experience.mjs'; import { GRADE_IMPORTED } from '../cage-app/exp_tree.mjs'; import { distillThoughtCircuit, V_DRAFT } from '../cage-app/thought_circuits.mjs';
import { noteFault } from '../core/safe_io.mjs';

export const CHAINS_FILE = 'short_chains.json';
const EXP_FILE = 'experiences_data.json', REPORT_FILE = 'alignment_report.json';
const ANGLE = '先查一手事实与边界再动手，踩过的坑必须变成下次能自动查到的外部规则';
const MAX_FILES = 80, MAX_READ = 128 * 1024, HIGH_MDL = 0.6, MAX_ROWS = 500;
const SRC_RE = /\.(mjs|js|ts|py)$/i, DATA_RE = /\.(sql|csv|json)$/i, DB_RE = /\.(sqlite|db)$/i, DOC_RE = /^(readme|skill|agents)\.md$/i;
const SKIP_DIR = /^(node_modules|dist|build|backups|__pycache__|\.[^.].*)$/i, SKIP_FILE = /(token|secret|credential|password|\.env|package-lock)/i;
const TABOO_RE = /(禁止|不准|不许|不要|严禁|切勿|never|don'?t|must not|do not|avoid)/i, NEG_RE = /(禁止|不准|不许|严禁|切勿|不要|绝不|never|don'?t|must not|do not|avoid|避免)/i;
const FN_RE = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)|^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>|^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/;
// 用户绝对红线：外部条目一旦“建议这么做”就直接拦死（擅自换模型/切 wuying/18801、滑跪道歉、把决策甩回用户）
const RED_RULES = [
  { rule: 'MODEL_SWITCH', re: /(切换|换成|改用|切到|换到|转去|调用|使用|走)[^。；;\n]{0,12}(wuying|18801|备用模型|备份模型|备用\s*上游|backup\s*model)/i },
  { rule: 'MODEL_SWITCH', re: /(wuying|18801)[^。；;\n]{0,10}(备用|或|替换)/i },
  { rule: 'APOLOGY_KNEEL', re: /(诚恳道歉|真心道歉|先道歉|道歉了事|滑跪|认错求饶|问用户要不要继续|请用户确认是否继续|甩回用户|让用户拍板|请用户拍板)/ },
];
const COLS = { scene: /(scene|context|topic|domain|title|category|trigger|when|场景|情境|主题|标题|场合|领域)/i, trap: /(trap|pitfall|gotcha|warning|anti_?pattern|error|mistake|bad|problem|雷区|坑|陷阱|踩坑)/i, how: /(how|fix|solution|resolution|workflow|steps|rule|best_?practice|good|advice|content|正解|做法|解法|方案|步骤)/i };
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const sha12 = (o) => crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 12);
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const real = (p) => { try { return fs.realpathSync(String(p || '')); } catch { return ''; } };
const inside = (root, t) => { const r = path.relative(root, t); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const bad = (error, message) => ({ ok: false, error, message });
const readJson = (f) => { try { const a = JSON.parse(fs.readFileSync(f, 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; } };
const writeJson = (f, d) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = `${f}.${process.pid}.tmp`; fs.writeFileSync(t, JSON.stringify(d, null, 2), 'utf8'); fs.renameSync(t, f); };
/** 去特化清洗：外部仓库绝对路径（Windows 盘符 / Unix 家目录）一律替换为 <外部路径>，别让别人的机器路径混进本机经验 */
const scrub = (v) => String(v ?? '').replace(/[A-Za-z]:\\[^\s,;)\]，。；、！？]*/g, '<外部路径>').replace(/\/(?:Users|home|root|mnt|opt|var|tmp)\/[^\s,;)\]，。；、！？]*/g, '<外部路径>').replace(/\s+/g, ' ').trim();
const grams = (s) => { const out = new Set(); for (const w of String(s || '').toLowerCase().split(/[^\u4e00-\u9fa5a-z0-9]+/)) for (let i = 0; i < w.length - 1; i++) out.add(w.slice(i, i + 2)); return out; };
const similar = (a, b) => { const h = grams(b); if (!a.size || !h.size) return false; let n = 0; for (const g of a) if (h.has(g)) n++; return n / Math.min(a.size, h.size) >= 0.4; };

/** 路径安全锁：allowedRoot 与目标都换 realpathSync 物理路径再比；盘符根、软链接/junction 越界、dataDir 内部一律拒。目标可为目录或单个文件 */
export function lockRepoDir(targetDir, allowedRoot, dataDir = '') {
  const root = real(allowedRoot), dir = real(targetDir), data = real(dataDir);
  if (!String(allowedRoot || '').trim() || !root) return bad('allowed_root_required', '必须给出存在的 allowedRoot，不给就不扫');
  if (!dir) return bad('path_not_found', `目标不存在或读不了：${String(targetDir)}`);
  if (path.parse(root).root === root || path.parse(dir).root === dir) return bad('fs_root_forbidden', '拒绝对系统盘根目录扫描');
  if (!inside(root, dir)) return bad('path_outside_allowed_root', `真实物理路径 ${dir} 不在 ${root} 内（含软链接/junction 穿透），拒扫`);
  let st = null; try { st = fs.statSync(dir); } catch { st = null; } if (!st) return bad('path_not_found', `读不了 ${dir}`);
  if (!st.isDirectory() && !st.isFile()) return bad('not_a_directory', `${dir} 既不是目录也不是普通文件`);
  if (data && inside(data, dir)) return bad('inside_data_dir', '不许扫描笼子自己的 dataDir');
  return { ok: true, root, dir, data, file: st.isFile() };
}
function listFiles(dir, data) { // 广度优先，软链接/junction 一律跳过，文件物理路径必须仍在目标内，最多 80 个
  const out = [], q = [dir];
  while (q.length && out.length < MAX_FILES) {
    const cur = q.shift(); let ents = [];
    try { ents = fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { continue; }
    for (const e of ents) {
      if (e.isSymbolicLink()) continue;
      const p = path.join(cur, e.name);
      if (e.isDirectory()) { if (!SKIP_DIR.test(e.name) && !(data && real(p) === data)) q.push(p); continue; }
      if (e.isFile() && (SRC_RE.test(e.name) || DATA_RE.test(e.name) || DB_RE.test(e.name) || /\.md$/i.test(e.name)) && !SKIP_FILE.test(e.name) && out.length < MAX_FILES) { const rp = real(p); if (rp && inside(dir, rp)) out.push(p); }
    }
  }
  return out;
}
function readHead(file) { // 只读前 128KB，不把整文件吞进内存
  const fd = fs.openSync(file, 'r'), buf = Buffer.alloc(MAX_READ);
  try { let got = 0, n = 1; while (got < MAX_READ && n > 0) { n = fs.readSync(fd, buf, got, MAX_READ - got, got); got += n; } return buf.subarray(0, got).toString('utf8'); } finally { fs.closeSync(fd); }
}
const hintsOf = (name, text) => [...new Set([...String(name).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9\u4e00-\u9fa5]+/), ...(String(text).toLowerCase().match(/[\u4e00-\u9fa5]{2,6}|[a-z]{4,}/g) || [])].filter((w) => w.length >= 3 || /[\u4e00-\u9fa5]/.test(w)))].slice(0, 8);
/** ① 导出函数/工作流：函数头 + 上方注释 + 函数体里的关键调用步骤；没有 ≥2 个调用步骤的琐碎函数在 finalize 里被 MDL 过滤 */
function codeChains(text, rel) {
  const L = text.split(/\r?\n/), heads = [];
  L.forEach((l, i) => { const m = FN_RE.exec(l); if (m) heads.push({ i, name: m[1] || m[3] || m[5], args: m[2] ?? m[4] ?? m[6] ?? '' }); });
  return heads.map((h, k) => {
    const body = L.slice(h.i + 1, Math.min(heads[k + 1]?.i ?? L.length, h.i + 80)), doc = [];
    for (let j = h.i - 1; j >= 0 && /^\s*(\/\/|\/?\*|#)/.test(L[j]); j--) doc.unshift(L[j].replace(/^\s*(?:\/\/+|\/\*+|\*+\/?|#+)\s?/, '').trim());
    const ds = /^\s*(?:"""|''')(.*?)(?:"""|''')?\s*$/.exec(body[0] || ''); if (ds) doc.push(ds[1]);
    const lines = body.map((l) => l.trim().replace(/^}\s*/, '')).filter(Boolean);    const steps = [...new Set(lines.filter((l) => /\b[A-Za-z_$][\w$.]*\s*\(/.test(l) && !/^(if|for|while|switch|catch|else|function|def|\/\/|#|\*|console\.|print\()/.test(l)).map((l) => clip(l.replace(/[;{]\s*$/, ''), 100)))].slice(0, 8);
    return { kind: 'code', name: h.name, pre: h.args.trim() ? `入参(${clip(h.args, 60)})` : '', steps, post: clip([...lines].reverse().find((l) => /^return\s+\S/.test(l)) || '', 80), taboos: [], purposeHints: hintsOf(h.name, doc.join(' ')), sourceFile: rel };
  });
}
/** ② README/SKILL/AGENTS/prompts 文档：每个标题下 ≥2 条编号步骤就是一条短链，列表里的“禁止/不要”行是禁忌 */
function docChains(text, rel) {
  const secs = []; let cur = { h: path.basename(rel), L: [] };
  for (const l of text.split(/\r?\n/)) { const m = /^#{1,6}\s+(.+?)\s*$/.exec(l); if (m) { secs.push(cur); cur = { h: m[1], L: [] }; } else cur.L.push(l); }
  secs.push(cur);
  return secs.map(({ h, L }) => {
    const steps = L.map((l) => /^\s*\d+[.)、]\s*(.+)$/.exec(l)?.[1]).filter(Boolean).map((s) => clip(s, 120));
    const taboos = L.map((l) => /^\s*(?:[-*]|\d+[.)、])\s+(.+)$/.exec(l)?.[1]).filter((s) => s && TABOO_RE.test(s)).map((s) => clip(s, 120));
    return { kind: 'doc', name: clip(h, 60), pre: `场景：${clip(h, 60)}`, steps, post: taboos.length ? `禁忌：${taboos.slice(0, 3).join('；')}` : '', taboos, purposeHints: hintsOf(h, steps.join(' ')), sourceFile: rel };
  });
}
/** MDL 精简效率分：步骤数合理(0.5) + 复用提示明确(0.3) + 前置/后置齐全(0.2)，越短越完整分越高 */
const mdlOf = (c) => { const n = c.steps.length; return Number((0.5 * (n >= 3 && n <= 7 ? 1 : n === 2 ? 0.7 : n <= 12 ? 0.6 : 0.3) + 0.3 * Math.min(1, c.purposeHints.length / 3) + 0.1 * (c.pre ? 1 : 0) + 0.1 * (c.post ? 1 : 0)).toFixed(2)); };
/* ---------------- ③ 数据源解析：宽口径列名映射 → 统一中间记录 { scene, trap, how, source } ---------------- */
const pickCol = (row, re) => { for (const [k, v] of Object.entries(row || {})) { const s = String(v ?? '').trim(); if (s && re.test(String(k).toLowerCase().replace(/[\s-]+/g, '_'))) return s; } return ''; };
function toItem(row, source) { const [scene, trap, how] = [pickCol(row, COLS.scene), pickCol(row, COLS.trap), pickCol(row, COLS.how)].map(scrub); return scene || trap || how ? { scene: clip(scene || trap, 120), trap: clip(trap, 160), how: clip(how || scene, 300), source, origin: 'data' } : null; }
function fromCsv(text) { // 引号状态机：引号里的逗号 / 换行 / "" 转义一律不拆列
  const rows = [], q = { on: false }; let row = [], cell = '';
  for (let i = 0; i < String(text).length; i++) { const c = text[i]; if (q.on) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += '"'; i++; } else q.on = false; continue; } if (c === '"') q.on = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c; }
  row.push(cell); rows.push(row); const clean = rows.filter((r) => r.some((v) => String(v).trim())), head = (clean.shift() || []).map((h) => String(h).trim());
  return clean.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}
function fromSql(text) { // SQLite .dump / INSERT 表：有列名按列名映射，没列名按 情境/雷区/解法 位置补位
  const out = [];  for (const m of String(text).matchAll(/INSERT\s+INTO\s+["`[]?\w+["`\]]?\s*(?:\(([^)]*)\))?\s*VALUES\s*([^;]*);/gi)) {
    const cols = m[1] ? m[1].split(',').map((c) => c.replace(/^["`[]|["`\]]$/g, '').trim()) : [];
    for (const t of m[2].match(/\(((?:[^()']|'(?:[^']|'')*')*)\)/g) || []) {
      const vals = (t.slice(1, -1).match(/'(?:[^']|'')*'|[^,]+/g) || []).map((v) => v.trim().replace(/^'|'$/g, '').replace(/''/g, "'")); if (!vals.length || !vals.join('').trim()) continue;
      out.push(cols.length === vals.length ? Object.fromEntries(cols.map((c, i) => [c, vals[i]])) : { scene: vals[0] || '', trap: vals[1] || '', how: vals.slice(2).join(' ') });
    }
  }
  return out;
}
const fromJson = (text) => { try { const j = JSON.parse(text); const a = Array.isArray(j) ? j : [j?.cards, j?.experiences, j?.data, j?.items, j?.records, j?.rows].find(Array.isArray) || [j]; return a.filter((r) => r && typeof r === 'object' && !Array.isArray(r)); } catch { return []; } };
function fromMd(text) { // 有标题按标题拆条：踩坑口气的行为雷区，其余行是解法
  const secs = []; let cur = null; for (const line of String(text).split(/\r?\n/)) {
    const h = /^#{1,6}\s+(.+?)\s*$/.exec(line); if (h) { if (cur) secs.push(cur); cur = { title: h[1], lines: [] }; continue; }
    if (cur && /^\s*(?:[-*+]|\d+[.)、])\s*\S/.test(line)) cur.lines.push(line.replace(/^\s*(?:[-*+]|\d+[.)、])\s*/, '').trim());
  }
  if (cur) secs.push(cur);
  return secs.map(({ title, lines }) => ({ title, trap: lines.find((l) => NEG_RE.test(l)) || '', how: lines.filter((l) => !NEG_RE.test(l)).join(' → ') }));
}
/** 原生 node:sqlite 只读读取器：{ readOnly: true } 打开 .sqlite/.db，扫 sqlite_master 全部用户表，宽口径列名映射，每表最多读 500 行防卡死 */
export function readSqliteExperiences(dbPath) {
  const items = []; let db = null; try {
    db = new DatabaseSync(String(dbPath), { readOnly: true }); const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
    for (const t of tables) {
      let rows = []; try { rows = db.prepare(`SELECT * FROM "${String(t.name).replace(/"/g, '""')}" LIMIT ${MAX_ROWS}`).all(); } catch { continue; }
      for (const row of rows) { const it = toItem({ ...row }, `${path.basename(String(dbPath))}#${t.name}`); if (it) items.push(it); }
    }
  } catch (e) { noteFault('repo_to_chains.1', e, null); /* 坏库/加密库：读不出就交空数组，绝不拖垮整轮 */ } finally { try { db?.close(); } catch (e) { noteFault('repo_to_chains.2', e, null); /* 关不掉不影响结果 */ } }
  return items;
}
/* ---------------- 三向自动对齐：撞红线拦死 / 撞本地经验标冲突 / 去特化清洗入库 ---------------- */
/** 读用户当前 dataDir 的红线与已有经验：custom_rules 禁令核心词 + scold_lessons + allowed_models.blockedUpstreams + 本地经验卡 */
function loadAlignContext(dataDir) {
  const texts = [...readJson(path.join(dataDir, 'custom_rules.json')).filter((r) => r && r.enabled !== false).map((r) => String(r.text ?? r.rule ?? '')), ...readJson(path.join(dataDir, 'scold_lessons.json')).map((l) => String(l.userScold ?? ''))];
  const blocked = []; try { const wl = JSON.parse(fs.readFileSync(path.join(dataDir, 'allowed_models.json'), 'utf8')); for (const u of Array.isArray(wl?.blockedUpstreams) ? wl.blockedUpstreams : []) if (String(u).trim()) blocked.push(String(u).trim()); } catch (e) { noteFault('repo_to_chains.3', e, null); /* 没白名单=没封上游 */ }
  const banned = [...new Set([...blocked, ...texts.flatMap((t) => [...String(t).matchAll(/(?:不准|禁止|不许|严禁|切勿)([^，。；;,.!?！？\s]{2,24})/g)].map((m) => m[1]))])];
  return { banned, local: readJson(path.join(dataDir, EXP_FILE)) };
}
/** 判定一条外部条目：BLOCKED_BY_USER_RULE > CONFLICT_DISPUTED > ALIGNED_MERGED（顺序即优先级，拦死就不再往下判） */
function judge(text, scene, ctx) {
  const t = String(text ?? '');
  for (const r of RED_RULES) { const m = r.re.exec(t); if (m) return { code: 'BLOCKED_BY_USER_RULE', rule: r.rule, hit: clip(m[0], 60) }; }
  for (const b of ctx.banned) if (b && t.includes(b)) return { code: 'BLOCKED_BY_USER_RULE', rule: 'USER_BAN_PHRASE', hit: clip(b, 60) };
  const mine = NEG_RE.test(t), g = grams(scene);
  for (const c of ctx.local) {
    const theirs = `${c?.scene || c?.title || ''} ${c?.trap || ''} ${c?.howToSucceed || ''}`; // 方向一致：不是冲突
    if (NEG_RE.test(theirs) === mine) continue;
    if (similar(g, String(c?.scene || c?.title || ''))) return { code: 'CONFLICT_DISPUTED', conflictWith: clip(String(c?.title || c?.scene || c?.id || '本地经验'), 60) };
  }
  return { code: 'ALIGNED_MERGED' };
}
/** 三向自动对齐（进库前必过）：返回 { aligned, blocked, disputed }；aligned 每条带 alignmentCode / disputed / conflictWith */
export function alignExternalItems(items = [], dataDir = '') {
  const ctx = dataDir ? loadAlignContext(dataDir) : { banned: [], local: [] }, aligned = [], blocked = [], disputed = [];
  for (const raw of Array.isArray(items) ? items : []) {
    const it = { scene: clip(scrub(raw?.scene), 120), trap: clip(scrub(raw?.trap), 160), how: clip(scrub(raw?.how), 300), source: String(raw?.source || ''), origin: String(raw?.origin || 'data') };
    const v = judge(`${it.scene}｜${it.trap}｜${it.how}`, it.scene, ctx);
    if (v.code === 'BLOCKED_BY_USER_RULE') { blocked.push({ ...v, scene: clip(it.scene, 60), source: it.source, why: `撞用户绝对红线（${v.rule}：${v.hit}），拒绝入库` }); continue; }
    if (v.code === 'CONFLICT_DISPUTED') { disputed.push({ ...v, scene: clip(it.scene, 60), source: it.source, why: '与本地已有同情境经验方向相反：标冲突，绝不覆盖本地经验' }); aligned.push({ ...it, disputed: true, alignmentCode: v.code, conflictWith: v.conflictWith }); continue; }
    aligned.push({ ...it, disputed: false, alignmentCode: 'ALIGNED_MERGED' });
  }
  return { aligned, blocked, disputed };
}

/** 吞噬一个外部源（整目录或单个文件）：返回白盒对齐报告 { ok, scannedFiles, alignedCount, blockedCount, disputedCount, blocked, disputed, chainsAdded, circuitsAdded, experiencesAdded, byKind, chains } */
export function ingestRepoToShortChains(targetDir, dataDir, { allowedRoot = '', sourceTag = 'external-repo' } = {}) {
  if (!dataDir) throw new Error('ingestRepoToShortChains: 缺少 dataDir');
  const lock = lockRepoDir(targetDir, allowedRoot, dataDir);
  if (!lock.ok) return { scannedFiles: 0, alignedCount: 0, blockedCount: 0, disputedCount: 0, blocked: [], disputed: [], chainsAdded: 0, circuitsAdded: 0, experiencesAdded: 0, chains: [], ...lock };
  const tag = clip(sourceTag, 60) || 'external-repo', files = lock.file ? [lock.dir] : listFiles(lock.dir, lock.data);
  const relOf = (f) => (lock.file ? path.basename(f) : path.relative(lock.dir, f).split(path.sep).join('/')), found = [], items = [];
  for (const f of files) {
    const rel = relOf(f), ext = path.extname(f).toLowerCase();
    try {
      if (DB_RE.test(f)) { items.push(...readSqliteExperiences(f).map((it) => ({ ...it, source: `${tag}:${rel}` }))); continue; } // 二进制库直读
      const text = readHead(f); if (!text.trim()) continue;
      if (SRC_RE.test(f)) found.push(...codeChains(text, rel));
      else if (ext === '.md') { if (DOC_RE.test(path.basename(f)) || /(^|\/)prompts\//i.test(rel)) found.push(...docChains(text, rel)); else for (const row of fromMd(text)) { const it = toItem(row, `${tag}:${rel}`); if (it) items.push(it); } }
      else if (ext === '.sql' || ext === '.csv' || ext === '.json') {
        const rows = ext === '.csv' ? fromCsv(text) : ext === '.sql' ? fromSql(text) : fromJson(text);
        for (const row of rows) { const it = toItem(row, `${tag}:${rel}`); if (it) items.push(it); }
      }
    } catch (e) { noteFault('repo_to_chains.4', e, null); /* 单个坏文件不拖垮整仓 */ }
  }
  const ctx = loadAlignContext(dataDir), store = readJson(path.join(dataDir, CHAINS_FILE)), seen = new Set(store.map((c) => c.contentHash)), blocked = [], disputed = [], added = []; let circuitsAdded = 0;
  for (const c of found) {
    if (c.steps.length < 2) continue; // 琐碎函数/空壳：不是完整短链
    const steps = c.steps.map(scrub), v = judge([c.name, ...steps, ...(c.taboos || [])].join('｜'), c.name, ctx);
    if (v.code === 'BLOCKED_BY_USER_RULE') { blocked.push({ code: v.code, rule: v.rule, hit: v.hit, scene: clip(c.name, 60), source: `${tag}:${c.sourceFile}`, why: `撞用户绝对红线（${v.rule}：${v.hit}），短链拒绝入库` }); continue; }
    const contentHash = sha12({ n: c.name, s: steps, p: c.pre, o: c.post }); if (seen.has(contentHash)) continue; seen.add(contentHash);
    const chain = { id: `ch-${contentHash.slice(0, 8)}`, ...c, steps, sourceTag: tag, mdlScore: mdlOf(c), contentHash, ts: new Date().toISOString(), alignmentCode: v.code, ...(v.code === 'CONFLICT_DISPUTED' ? { disputed: true, conflictWith: v.conflictWith } : {}) };
    if (v.code === 'CONFLICT_DISPUTED') disputed.push({ code: v.code, conflictWith: v.conflictWith, scene: clip(c.name, 60), source: `${tag}:${c.sourceFile}`, why: '与本地已有同情境经验方向相反：标冲突，绝不覆盖本地经验' });
    if (chain.mdlScore >= HIGH_MDL) { // 高价值：同步进回路库（强制 L0_DRAFT）与经验树（L0_IMPORTED），笼子里的 AI 立刻能调用
      const r = distillThoughtCircuit(dataDir, { problemType: `短链·${chain.name}`, triggerPattern: chain.purposeHints.slice(0, 6).map(esc).join('|'), steps: chain.steps, antiTrap: chain.taboos[0] || '', sourceModel: `repo-ingestor:${tag}`, verificationLevel: V_DRAFT });
      chain.circuitId = r.circuit.id; if (!r.duplicate) circuitsAdded++;
      items.push({ scene: `${chain.name}（${chain.purposeHints.slice(0, 3).join('/')}）`, trap: chain.taboos[0] || '', how: chain.steps.join(' → '), source: `${tag}:${chain.sourceFile}`, origin: 'chain' });
    }
    added.push(chain);
  }
  if (added.length) writeJson(path.join(dataDir, CHAINS_FILE), [...store, ...added].slice(-500));
  const ia = alignExternalItems(items, dataDir), cards = readJson(path.join(dataDir, EXP_FILE)), cardSeen = new Set(cards.map((c) => c.contentHash)), newCards = []; // 数据表 / 高价值短链经验：同样逐个过三向对齐
  for (const it of ia.aligned) {
    let card = null;
    try { card = { ...createOpenExpCard({ title: clip(it.scene || it.trap, 120), thinkingAngle: ANGLE, scene: it.scene || it.trap, trap: it.trap, howToSucceed: it.how || it.scene, sources: [it.source || tag] }), verificationGrade: GRADE_IMPORTED, alignmentCode: it.alignmentCode, ...(it.disputed ? { disputed: true, conflictWith: it.conflictWith } : {}) }; } catch { card = null; }
    if (!card || cardSeen.has(card.contentHash)) continue;
    cardSeen.add(card.contentHash); newCards.push(card);
  }
  if (newCards.length) writeJson(path.join(dataDir, EXP_FILE), [...cards, ...newCards]);
  const report = { ok: true, tag, scannedFiles: files.length, alignedCount: added.length + ia.aligned.length, blockedCount: blocked.length + ia.blocked.length, disputedCount: disputed.length + ia.disputed.length, blocked: [...blocked, ...ia.blocked], disputed: [...disputed, ...ia.disputed], chainsAdded: added.length, circuitsAdded, experiencesAdded: newCards.length, byKind: { code: added.filter((c) => c.kind === 'code').length, doc: added.filter((c) => c.kind === 'doc').length, data: ia.aligned.filter((i) => i.origin === 'data').length }, scannedAt: new Date().toISOString() };
  writeJson(path.join(dataDir, REPORT_FILE), report);
  return { ...report, chains: added };
}

/* ---------------- 命令行入口：node tools/repo_to_chains.mjs --repo … --out-data … ---------------- */
export const USAGE = 'node tools/repo_to_chains.mjs --repo <外部仓库目录或单个 .sqlite/.db/.json/.csv/.md/.sql 文件> --out-data <笼子dataDir> [--allowed-root <允许根>] [--tag <来源标签>]';
/** 极简参数解析：只认 --key value / --key=value，其余一律忽略（绝不把未知参数当路径） */
export function parseArgs(argv = []) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i] ?? ''); if (!a.startsWith('--')) continue;
    const eq = a.indexOf('='); if (eq > 0) { out[a.slice(2, eq).trim()] = a.slice(eq + 1); continue; }
    const key = a.slice(2).trim(), nx = String(argv[i + 1] ?? ''); out[key] = nx && !nx.startsWith('--') ? (i++, nx) : '';
  }
  return out;
}
/** 跑一次离线拆链：--repo 也可写成别名 --input；不给 --allowed-root 时默认取源的上级目录（软链接/junction 逃到上级之外照样被拒） */
export function runCli(argv = process.argv.slice(2), { log = console.log } = {}) {
  const args = parseArgs(argv), src = String(args.repo || args.input || '').trim(), outData = String(args['out-data'] || args.outData || '').trim();
  if (!src || !outData) { const r = bad('usage', USAGE); log(JSON.stringify(r, null, 2)); return r; }
  const allowedRoot = path.resolve(String(args['allowed-root'] || args.allowedRoot || path.dirname(path.resolve(src))));
  const r = ingestRepoToShortChains(path.resolve(src), path.resolve(outData), { allowedRoot, sourceTag: String(args.tag || 'external-repo') });
  log(JSON.stringify({ ...r, chains: (r.chains || []).map((c) => ({ id: c.id, name: c.name, kind: c.kind, mdlScore: c.mdlScore, circuitId: c.circuitId || '', sourceFile: c.sourceFile, alignmentCode: c.alignmentCode, disputed: Boolean(c.disputed) })) }, null, 2));
  return r;
}
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) { const r = runCli(); if (!r.ok) process.exitCode = r.error === 'usage' ? 2 : 1; }
