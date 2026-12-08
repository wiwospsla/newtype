// core/repo_map.mjs — 外部 5 维立体认知核（结构拓扑+爆炸半径+PageRank / 路由→持久化 / Git 共改 / 小白功能子图；零外部依赖 · 只读不写盘 · <=220 行；allFiles=全量检索索引，files 仍按 maxFiles 截断）
// 用法：buildRepoMap(rootDir) → promptText 一行一个文件（按枢纽分降序）：`file (N行) -> imports:[...] | exports:[fn(a, { b })] | importedBy:N`
// 另导出 analyzeGitSignals(rootDir) 与 locateFeatureSubgraph(map, 口语问题)；支持 .mjs/.js/.jsx/.cjs/.ts/.tsx/.py/.go/.html。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const SKIP = new Set(['node_modules', '.git', 'backups', '_newtype_data', 'tests']);
const EXT = /\.(mjs|cjs|js|jsx|ts|tsx|py|go|html)$/;
const CAP = 400; // 最多遍历多少个源码文件，防超大仓库拖死
const MAX_BYTES = 400000; // 单文件只读前 400K 字符
const ENTRY = /^(index|main|app|server|cli|__main__)\.\w+$/; const NOISE = /\.config\.\w+$|\.min\.\w+$|(?:^|\/)seed[\w.-]*\.\w+$/; // NOISE=配置/压缩第三方库/种子脚本：天然没人 import，不算死零件
const TEST_FILE = /(?:^|\/)[^/]+\.(?:test|spec)\.\w+$/i; // 测试文件天然没人 import，不算前任写的死零件
const SERVER_RE = /\bhttp\.createServer\b|\bcreateServer\s*\(|\.listen\s*\(|^#!|\b__name__\s*==\s*['"]__main__['"]|\bfunc\s+main\s*\(/m; // 真服务器监听/CLI 启动入口：没人 import 也不是死零件
const TRY_EXT = ['.mjs', '.js', '.jsx', '.cjs', '.ts', '.tsx', '.html'];
const LINES = (s) => s.split(/\r?\n/);
const byC = (a, b) => b.centrality - a.centrality || (a.file < b.file ? -1 : 1);
/** 从 s[i]（必须是 '('）找配对的 ')' 下标；找不到返回 -1（括号嵌套如 `{ a = f(1) } = {}` 也能配对） */
function closeIdx(s, i) {
  let d = 0;
  for (let j = i; j < s.length && j < i + 600; j++) {
    if (s[j] === '(') d++;
    else if (s[j] === ')' && --d === 0) return j;
  }
  return -1;
}
/** 取 s[i] 处 '(' 到配对 ')' 之间的参数文本，压成单行并截断 */
function sigAt(s, i) {
  const j = closeIdx(s, i);
  return j < 0 ? '…' : s.slice(i + 1, j).replace(/\s+/g, ' ').trim().slice(0, 90);
}
/** 花括号清单 `a, b as c, d: 1` → ['a','c','d']（as 取别名，冒号取键名） */
function names(list) {
  return list.split(',').map((x) => x.trim().split(/\s+as\s+/).pop().split(':')[0].trim()).filter((x) => /^[\w$]+$/.test(x));
}
const uniq = (a) => [...new Set(a)]; const stripJs = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const clean = (s, ext) => (ext === 'py' ? s.replace(/^\s*#.*$/gm, '') : ext === 'html' ? s.replace(/<!--[\s\S]*?-->/g, '') : stripJs(s));
const specOf = (n) => { const k = /^\.*/.exec(n)[0].length; return (k > 1 ? '../'.repeat(k - 1) : './') + n.slice(k).replace(/\./g, '/'); };
const langOf = (f) => { const e = path.extname(f).slice(1); return e === 'py' || e === 'go' || e === 'html' ? e : 'js'; };
const areaOf = (f) => (f.includes('/') ? f.split('/')[0] : '(根目录)');
const fnSigs = (code, re, exps) => { for (const m of code.matchAll(re)) exps.add(`${m[1]}(${sigAt(code, m.index + m[0].length - 1)})`); };

function jsInfo(code) {
  const imports = new Set();
  const exps = new Set();
  for (const re of [/\bfrom\s*['"](\.[^'"]*)['"]/g, /\bimport\s*\(?\s*['"](\.[^'"]*)['"]/g, /\brequire\(\s*['"](\.[^'"]*)['"]\s*\)/g]) {
    for (const m of code.matchAll(re)) imports.add(m[1]);
  }
  fnSigs(code, /\bexport\s+(?:default\s+)?(?:async\s+)?function\s*\*?\s*([\w$]+)\s*(?:<[^>(]*>)?\s*\(/g, exps);
  for (const m of code.matchAll(/\bexport\s+(?:default\s+)?(?:abstract\s+)?(class|interface|enum)\s+([\w$]+)/g)) exps.add(`${m[1]} ${m[2]}`);
  for (const m of code.matchAll(/\bexport\s+(?:const|let|var)\s+([\w$]+)/g)) {
    const end = m.index + m[0].length;
    const arrow = /^\s*=\s*(?:async\s*)?\(/.exec(code.slice(end, end + 40)); // `export const f = (a, b) =>` 当函数给签名
    const open = arrow ? end + arrow[0].length - 1 : -1;
    const close = open < 0 ? -1 : closeIdx(code, open);
    exps.add(close >= 0 && /^\s*=>/.test(code.slice(close + 1, close + 8)) ? `${m[1]}(${sigAt(code, open)})` : `const ${m[1]}`);
  }
  for (const m of code.matchAll(/\bexport\s*\{([^}]*)\}/g)) for (const n of names(m[1])) exps.add(n);
  for (const m of code.matchAll(/\bmodule\.exports\s*=\s*\{([^}]*)\}/g)) for (const n of names(m[1])) exps.add(n);
  for (const m of code.matchAll(/\bexports\.([\w$]+)\s*=/g)) exps.add(m[1]);
  if (/\bexport\s+default\b/.test(code)) exps.add('default');
  return { imports: [...imports], exports: [...exps] };
}
function pyInfo(code) {
  const imports = new Set();
  const exps = new Set();
  for (const m of code.matchAll(/^[ \t]*from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+([\w*,( \t]+)/gm)) {
    imports.add(specOf(m[1]));
    for (const n of m[2].replace(/[()]/g, '').split(',').map((x) => x.trim().split(/\s+/)[0])) if (/^\w+$/.test(n)) imports.add(`${specOf(m[1])}/${n}`);
  }
  for (const m of code.matchAll(/^[ \t]*import[ \t]+([\w., \t]+)/gm)) for (const n of m[1].split(',')) if (n.trim()) imports.add(specOf(n.trim().split(/\s+/)[0]));
  fnSigs(code, /^(?:async[ \t]+)?def[ \t]+(\w+)[ \t]*\(/gm, exps);
  for (const m of code.matchAll(/^class[ \t]+(\w+)/gm)) exps.add(`class ${m[1]}`);
  return { imports: [...imports], exports: [...exps] };
}
function goInfo(code) {
  const imports = new Set();
  const exps = new Set();
  for (const m of code.matchAll(/^[ \t]*import[ \t]+(?:\w+[ \t]+)?"([^"]+)"/gm)) imports.add(m[1]);
  for (const b of code.matchAll(/\bimport\s*\(([\s\S]*?)\)/g)) for (const m of b[1].matchAll(/"([^"]+)"/g)) imports.add(m[1]);
  fnSigs(code, /^func[ \t]+(?:\([^)]*\)[ \t]*)?(\w+)[ \t]*\(/gm, exps);
  return { imports: [...imports], exports: [...exps] };
}
const htmlInfo = (code) => ({ imports: uniq([...code.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)/gi)].map((m) => m[1]).filter((s) => !/^(?:[a-z]+:)?\/\//i.test(s))), exports: [] });

/** 从单个源码文本抽出 { imports, exports }（正则实现，注释里的 import/export 不算）；ext 取 js(默认，含 ts/tsx/cjs)/py/go/html */
export function extractModuleInfo(src, ext = 'js') {
  const code = clean(String(src ?? ''), ext);
  return ext === 'py' ? pyInfo(code) : ext === 'go' ? goInfo(code) : ext === 'html' ? htmlInfo(code) : jsInfo(code);
}
function walk(root, dir, out, bad, depth = 0) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { bad.push({ file: path.relative(root, dir) || '.', why: String(e?.code ?? e?.message ?? e) }); return; }
  ents.sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const e of ents) {
    if (out.length >= CAP) return;
    if (e.name.startsWith('.') || SKIP.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth < 6) walk(root, full, out, bad, depth + 1); }
    else if (e.isFile() && EXT.test(e.name)) out.push(path.relative(root, full).split(path.sep).join('/'));
  }
}

const ROUTE_RES = [/\bcase\s*['"`](\/[^'"`\s]*)['"`]/g, /\.(?:get|post|put|delete|patch)\(\s*['"`](\/[^'"`\s]*)['"`]/g, /@\w+\.route\(\s*['"]([^'"]+)['"]/g, /\bfetch\(\s*['"`](\/[^'"`\s]*)['"`]/g, /={2,3}\s*['"`](\/[A-Za-z][^'"`\s]*)['"`]/g, /\b(?:startsWith|includes)\(\s*['"`](\/api\/[^'"`\s]*)['"`]/g]; // 后两条：原生 Node `pathname === '/x'` / `url.startsWith('/api/x')`
const FILE_RE = /['"`]([\w./\\-]+\.(?:json|sqlite3?|db))['"`]/g;
const TABLE_RE = /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"]?(\w+)/gi;
/** 维2：入口路由（case/app.get/@app.route/fetch）与持久化目标（.json/.sqlite/.db/CREATE TABLE） */
function flowOf(code, file) {
  const routes = []; const persistence = [];
  for (const re of ROUTE_RES) for (const m of code.matchAll(re)) routes.push({ route: m[1], file });
  for (const m of code.matchAll(FILE_RE)) persistence.push({ target: m[1], file });
  for (const m of code.matchAll(TABLE_RE)) persistence.push({ target: `table:${m[1]}`, file });
  return { routes, persistence };
}
const dedupe = (arr, key) => { const s = new Set(); return arr.filter((x) => { const k = key(x); if (s.has(k)) return false; s.add(k); return true; }); };

/** 把原始 import 说明符映射到仓内真实文件（相对路径 / 根相对 / Python 包 / Go 包目录） */
function resolveDeps(file, imports, fileSet, lang) {
  const dir = path.posix.dirname(file); const out = new Set();
  for (const spec of imports) {
    if (lang === 'go') {
      for (const f of fileSet) { const d = path.posix.dirname(f); if (f.endsWith('.go') && f !== file && d !== '.' && d !== dir && (spec === d || spec.endsWith(`/${d}`))) out.add(f); }
      continue;
    }
    const bases = spec.startsWith('/') ? [path.posix.normalize(spec.slice(1))] : [path.posix.normalize(path.posix.join(dir, spec))];
    if (lang === 'py' && spec.startsWith('./')) bases.push(path.posix.normalize(spec));
    const hs = path.posix.normalize(spec.replace(/^\//, '')); let got = false; // html 的 <script src=script.js> 是静态托管目录相对引用
    if (lang === 'html') bases.push(`public/${hs}`, `static/${hs}`);
    for (const b of bases) {
      const hit = [b, ...TRY_EXT.map((e) => b + e), `${b}.py`, `${b}/__init__.py`, ...TRY_EXT.map((e) => `${b}/index${e}`)].find((c) => fileSet.has(c) && c !== file);
      if (hit) { out.add(hit); got = true; break; }
    }
    if (!got && lang === 'html') { const u = [...fileSet].filter((f) => f.endsWith(`/${hs}`)); if (u.length === 1) out.add(u[0]); } // 仍拼不到：全仓唯一同名文件
  }
  return [...out].sort();
}
/** 维1：入度迭代 PageRank（阻尼 0.85，悬挂节点均分），返回 file → 中心性（均值=1） */
function rankFiles(files, deps) {
  const n = files.length; let r = new Map(files.map((f) => [f, 1 / n]));
  for (let it = 0; it < 25 && n; it++) {
    const nx = new Map(files.map((f) => [f, 0.15 / n])); let dang = 0;
    for (const f of files) { const o = deps.get(f); if (!o.length) dang += r.get(f); else for (const g of o) nx.set(g, nx.get(g) + (0.85 * r.get(f)) / o.length); }
    for (const f of files) nx.set(f, nx.get(f) + (0.85 * dang) / n);
    r = nx;
  }
  return new Map(files.map((f) => [f, Math.round(r.get(f) * n * 1000) / 1000]));
}

/** 维3：只读 git log 统计高频返工热点 hotspots 与同提交共改 >=2 次的隐性耦合 coChangePairs；非 git / 执行失败降级（失败原因写进 error，不吞） */
export function analyzeGitSignals(rootDir, { maxCommits = 50 } = {}) {
  const none = { available: false, hotspots: [], coChangePairs: [] };
  const root = path.resolve(String(rootDir ?? '.'));
  if (!fs.existsSync(path.join(root, '.git'))) return none;
  let out = '';
  try { out = execFileSync('git', ['log', '-n', String(maxCommits), '--name-only', '--pretty=format:---COMMIT---'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000, maxBuffer: 8e6 }); }
  catch (e) { return { ...none, error: String(e?.code ?? e?.message ?? e).slice(0, 120) }; }
  const commits = []; let cur = null;
  for (const ln of LINES(out)) { if (ln === '---COMMIT---') { cur = new Set(); commits.push(cur); } else if (ln.trim() && cur) cur.add(ln.trim().replace(/\\/g, '/')); }
  const freq = new Map(); const pairs = new Map();
  for (const c of commits) {
    const fl = [...c].sort();
    for (const f of fl) freq.set(f, (freq.get(f) ?? 0) + 1);
    if (fl.length <= 30) for (let i = 0; i < fl.length; i++) for (let j = i + 1; j < fl.length; j++) { const k = `${fl[i]} <-> ${fl[j]}`; pairs.set(k, (pairs.get(k) ?? 0) + 1); }
  }
  const hotspots = [...freq].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 12).map(([file, changes]) => ({ file, changes }));
  const coChangePairs = [...pairs].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 20).map(([pair, count]) => ({ pair, count, files: pair.split(' <-> ') }));
  return { available: true, commits: commits.length, hotspots, coChangePairs };
}
/** 扫描 rootDir（跳过 node_modules/.git/backups/_newtype_data/tests），产出 5 维图谱 + 按枢纽分降序的高密度提示词。只读不写盘。 */
export function buildRepoMap(rootDir, { maxFiles = 60, maxChars = 2400 } = {}) {
  const root = path.resolve(String(rootDir ?? '.'));
  const paths = []; const unreadable = []; const all = []; let routes = []; let persistence = []; const servers = new Set();
  walk(root, root, paths, unreadable);
  for (const rel of paths) {
    let src = '';
    try { src = fs.readFileSync(path.join(root, rel), 'utf8').slice(0, MAX_BYTES); } catch (e) { unreadable.push({ file: rel, why: String(e?.code ?? e?.message ?? e) }); continue; }
    const lang = langOf(rel); const cl = clean(src, lang); const fl = flowOf(cl, rel); if (SERVER_RE.test(cl)) servers.add(rel);
    routes = routes.concat(fl.routes); persistence = persistence.concat(fl.persistence);
    all.push({ file: rel, lines: LINES(src).length, ...extractModuleInfo(src, lang), lang, hint: uniq(src.match(/[\u4e00-\u9fff]{2,}/g) ?? []).slice(0, 40).join(' ') });
  }
  const set = new Set(all.map((f) => f.file));
  const deps = new Map(all.map((f) => [f.file, resolveDeps(f.file, f.imports, set, f.lang)]));
  const by = new Map(all.map((f) => [f.file, []]));
  for (const [f, ds] of deps) for (const d of ds) by.get(d).push(f);
  const rank = rankFiles(all.map((f) => f.file), deps);
  const ranked = all.map(({ lang, ...f }) => ({ ...f, deps: deps.get(f.file), importedBy: by.get(f.file).sort(), centrality: rank.get(f.file) })).sort(byC);
  const files = ranked.slice(0, maxFiles);
  let promptText = files.map((f) => `${f.file} (${f.lines}行) -> imports:[${f.imports.join(',')}] | exports:[${f.exports.join(', ')}]${f.importedBy.length ? ` | importedBy:${f.importedBy.length}` : ''}`).join('\n');
  if (promptText.length > maxChars) { // 只整行截断；首行就超长才硬切
    promptText = promptText.slice(0, maxChars);
    const k = promptText.lastIndexOf('\n');
    if (k > 0) promptText = promptText.slice(0, k);
  }
  routes = dedupe(routes, (r) => `${r.route}|${r.file}`); persistence = dedupe(persistence, (p) => `${p.target}|${p.file}`);
  const areas = new Map();
  for (const f of ranked) { const a = areaOf(f.file); const o = areas.get(a) ?? { area: a, fileCount: 0, keyFiles: [], routes: [] }; o.fileCount++; if (o.keyFiles.length < 3) o.keyFiles.push(f.file); areas.set(a, o); }
  for (const r of routes) areas.get(areaOf(r.file))?.routes.push(r.route);
  const hubs = ranked.filter((f) => f.importedBy.length).slice(0, 8).map((f) => ({ file: f.file, importedBy: f.importedBy.length, centrality: f.centrality }));
  const orphans = ranked.filter((f) => !f.importedBy.length && !ENTRY.test(path.posix.basename(f.file)) && !f.file.endsWith('.html') && !TEST_FILE.test(f.file) && !NOISE.test(f.file) && !servers.has(f.file)).map((f) => f.file);
  const edgeCount = all.reduce((n, f) => n + f.imports.length, 0);
  return { ok: true, readOnly: true, fileCount: files.length, edgeCount, totalFound: paths.length, files, allFiles: ranked, promptText, hubs, orphans, routes, persistence, gitSignals: analyzeGitSignals(root), featureMap: [...areas.values()].sort((a, b) => b.fileCount - a.fileCount), unreadable };
}

const toks = (q) => uniq([...(String(q ?? '').toLowerCase().match(/[a-z][a-z0-9_]{2,}/g) ?? []), ...(String(q ?? '').match(/[\u4e00-\u9fff]{2,}/g) ?? []).flatMap((s) => [...s].slice(0, -1).map((c, i) => c + s[i + 1]))]);
/** 维5：小白口语（英文词 + 中文 2-gram）→ 种子文件 → 沿 deps+importedBy 扩 maxHops 跳子图；附爆炸半径、命中路由、共改预警 */
export function locateFeatureSubgraph(map, userQuery, { maxHops = 2, maxFiles = 8 } = {}) {
  const files = map?.allFiles ?? map?.files ?? []; const tokens = toks(userQuery); const by = new Map(files.map((f) => [f.file, f]));
  const hay = (f) => `${f.file} ${f.exports.join(' ')} ${f.hint ?? ''} ${(map.routes ?? []).filter((r) => r.file === f.file).map((r) => r.route).join(' ')}`.toLowerCase();
  const scored = files.map((f) => ({ f, s: tokens.filter((t) => hay(f).includes(t)).length })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || byC(a.f, b.f));
  const seeds = scored.slice(0, 3).map((x) => x.f.file); const hop = new Map(seeds.map((s) => [s, 0])); let edge = [...seeds];
  for (let h = 1; h <= maxHops; h++) { const nx = []; for (const f of edge) for (const g of [...(by.get(f)?.deps ?? []), ...(by.get(f)?.importedBy ?? [])]) if (by.has(g) && !hop.has(g)) { hop.set(g, h); nx.push(g); } edge = nx; }
  const down = new Set(); const q = [...seeds];
  while (q.length && down.size < 60) for (const g of by.get(q.shift())?.importedBy ?? []) if (!down.has(g) && !seeds.includes(g)) { down.add(g); q.push(g); }
  const matchedFiles = [...hop.keys()].slice(0, maxFiles); const hit = new Set([...matchedFiles, ...down]);
  const coChangeWarnings = (map?.gitSignals?.coChangePairs ?? []).filter((p) => p.files.some((g) => [...hit].some((m) => g === m || g.endsWith(`/${m}`))));
  return { ok: true, tokens, seeds, matchedFiles, blastRadius: [...down].slice(0, 30), routes: (map?.routes ?? []).filter((r) => hit.has(r.file)), coChangeWarnings, areas: uniq(seeds.map(areaOf)) };
}

