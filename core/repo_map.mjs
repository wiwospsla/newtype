// core/repo_map.mjs — 跨文件结构依赖图核（Repo Structural Graph + 精确跨文件签名；零外部依赖 · 只读不写盘 · <=130 行）
// 用法：buildRepoMap(rootDir) → promptText 一行一个文件：`file (N行) -> imports:[...] | exports:[fn(a, { b }), const X, class Y]`
// 目的：笼内 AI 第 1 步就看清模块拓扑与精确参数签名，不再跨文件猜参数报 500、不再盲读 10 步。
import fs from 'node:fs';
import path from 'node:path';

const SKIP = new Set(['node_modules', '.git', 'backups', '_newtype_data', 'tests']);
const EXT = /\.(mjs|js)$/;
const CAP = 400; // 最多遍历多少个源码文件，防超大仓库拖死
const MAX_BYTES = 400000; // 单文件只读前 400K 字符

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

/** 从单个源码文本抽出 { imports, exports }（正则实现，注释里的 import/export 不算） */
export function extractModuleInfo(src) {
  const code = String(src ?? '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const imports = new Set();
  const exps = new Set();
  for (const re of [/\bfrom\s*['"](\.[^'"]*)['"]/g, /\bimport\s*\(?\s*['"](\.[^'"]*)['"]/g, /\brequire\(\s*['"](\.[^'"]*)['"]\s*\)/g]) {
    for (const m of code.matchAll(re)) imports.add(m[1]);
  }
  for (const m of code.matchAll(/\bexport\s+(?:default\s+)?(?:async\s+)?function\s*\*?\s*([\w$]+)\s*\(/g)) {
    exps.add(`${m[1]}(${sigAt(code, m.index + m[0].length - 1)})`);
  }
  for (const m of code.matchAll(/\bexport\s+(?:default\s+)?class\s+([\w$]+)/g)) exps.add(`class ${m[1]}`);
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

function walk(root, dir, out, depth = 0) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  ents.sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const e of ents) {
    if (out.length >= CAP) return;
    if (e.name.startsWith('.') || SKIP.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth < 6) walk(root, full, out, depth + 1); }
    else if (e.isFile() && EXT.test(e.name)) out.push(path.relative(root, full).split(path.sep).join('/'));
  }
}

/** 扫描 rootDir 下所有 .mjs/.js（跳过 node_modules/.git/backups/_newtype_data/tests），产出结构依赖图 + 高密度提示词。只读不写盘。 */
export function buildRepoMap(rootDir, { maxFiles = 60, maxChars = 2400 } = {}) {
  const root = path.resolve(String(rootDir ?? '.'));
  const paths = [];
  walk(root, root, paths);
  const files = [];
  for (const rel of paths.slice(0, maxFiles)) {
    let src = '';
    try { src = fs.readFileSync(path.join(root, rel), 'utf8').slice(0, MAX_BYTES); } catch { continue; }
    files.push({ file: rel, lines: src.split('\n').length, ...extractModuleInfo(src) });
  }
  const edgeCount = files.reduce((n, f) => n + f.imports.length, 0);
  let promptText = files.map((f) => `${f.file} (${f.lines}行) -> imports:[${f.imports.join(',')}] | exports:[${f.exports.join(', ')}]`).join('\n');
  if (promptText.length > maxChars) { // 只整行截断；首行就超长才硬切
    promptText = promptText.slice(0, maxChars);
    const k = promptText.lastIndexOf('\n');
    if (k > 0) promptText = promptText.slice(0, k);
  }
  return { ok: true, readOnly: true, fileCount: files.length, edgeCount, totalFound: paths.length, files, promptText };
}
