// gates/l0_precommit.mjs — L0 提交前门禁：幽灵文档 / 占位符 / 打包白名单（零依赖，纯 Node 内置）
// 独立运行：node gates/l0_precommit.mjs（全过 exit 0，任一不过打印复现信息 exit 1）；也导出 runL0Checks 供测试调用。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { noteFault } from '../core/safe_io.mjs';

const WORKFLOW = 'NEWTYPE_4ROLE_WORKFLOW.md';
const REQUIRED_PACKED = ['AUDITOR_CHARTER_V1.md', 'PROGRAMMER_IRON_LAWS.md', 'ANTI_GOODHART_LAWS.md', 'BUGLOG.yaml'];
const PLACEHOLDER = /\?\?\s*\[\s*['"`]?\s*domain\b/;
const SCAN_DIRS = ['core', 'cage-app', 'gates', 'tools'];
const REQUIRED_DIRS = ['core', 'cage-app'];
const SCAN_EXT = new Set(['.mjs', '.js', '.cjs']);

const DOC_EXT = '(?:md|ya?ml|json)';
const isSkippedRef = (r) => /^[a-z][a-z0-9+.-]*:\/\//i.test(r) || /[*<>]/.test(r);

function ghostDocs(rootDir) {
  const wf = path.join(rootDir, WORKFLOW);
  if (!fs.existsSync(wf)) return [`${WORKFLOW} 不存在`];
  const text = fs.readFileSync(wf, 'utf8');
  const refs = new Set();
  const add = (raw) => {
    if (isSkippedRef(raw)) return;
    const clean = raw.replace(/[#?].*$/s, '');   // D7：剥离 #anchor 与 ?query 再解析
    if (clean) refs.add(clean);
  };
  for (const m of text.matchAll(new RegExp('`([^`\\s]+?\\.' + DOC_EXT + '(?:[#?][^`\\s]*)?)`', 'gi'))) add(m[1]);
  for (const m of text.matchAll(new RegExp('\\]\\(\\s*([^)\\s]+?\\.' + DOC_EXT + '(?:[#?][^)\\s]*)?)\\s*\\)', 'gi'))) add(m[1]);
  if (refs.size === 0) return [`${WORKFLOW} 未提取到任何 .md/.yaml/.yml/.json 引用（解析失效也算红）`];
  const problems = [];
  for (const ref of refs) {
    const p = path.resolve(rootDir, ref);
    const rel = path.relative(rootDir, p);
    if (rel.startsWith('..') || path.isAbsolute(rel)) { problems.push(`幽灵文档：${ref} 逃出仓库根目录`); continue; }
    let st = null; try { st = fs.statSync(p); } catch (e) { noteFault('l0_precommit.1', e, null); /* 缺失 */ }
    if (!st || !st.isFile()) problems.push(`幽灵文档：${ref} 不存在`);
    else if (st.size === 0 || !fs.readFileSync(p, 'utf8').trim()) problems.push(`幽灵文档：${ref} 为空`);
  }
  return problems;
}

function* walk(dir) {
  let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (e.name === 'node_modules' || e.name.startsWith('.staging-')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p); else if (e.isFile() && SCAN_EXT.has(path.extname(e.name))) yield p;
  }
}

function placeholders(rootDir) {
  const problems = [];
  for (const d of REQUIRED_DIRS) {
    let st = null; try { st = fs.statSync(path.join(rootDir, d)); } catch (e) { noteFault('l0_precommit.2', e, null); /* 缺失 */ }
    if (!st || !st.isDirectory()) problems.push(`目录缺失：${d}/ 不存在，无法扫描占位符`);
  }
  for (const d of SCAN_DIRS) {
    for (const f of walk(path.join(rootDir, d))) {
      const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
      lines.forEach((ln, i) => { if (PLACEHOLDER.test(ln)) problems.push(`占位符落盘：${path.relative(rootDir, f).split(path.sep).join('/')}:${i + 1} 含 domain 占位符`); });
    }
  }
  return problems;
}

/** 状态机去注释：剥离 // 与 /* *\/，保留字符串（'" `）内的全部内容；换行保留 */
export function stripJsComments(src) {
  let out = ''; let i = 0; const n = src.length;
  while (i < n) {
    const c = src[i], c2 = src[i + 1];
    if (c === '"' || c === "'" || c === '`') {
      const q = c; out += c; i++;
      while (i < n) {
        if (src[i] === '\\') { out += src[i] + (src[i + 1] ?? ''); i += 2; continue; }
        out += src[i];
        if (src[i] === q) { i++; break; }
        i++;
      }
      continue;
    }
    if (c === '/' && c2 !== '/' && c2 !== '*') {
      // 正则字面量：前一个非空白字符是 (=,:[!&|?{}; 或位于开头（\n 已被 trim 掉，换行后看更前一个字符，行首视为开头由 prev==='' 与 \n 覆盖）
      let k = out.length - 1; while (k >= 0 && (out[k] === ' ' || out[k] === '\t' || out[k] === '\r')) k--;
      const prev = k >= 0 ? out[k] : '';
      if (prev === '' || '(=,:[!&|?{};\n'.includes(prev)) {
        out += c; i++; let inClass = false;
        while (i < n && src[i] !== '\n') {
          const ch = src[i];
          if (ch === '\\') { out += ch + (src[i + 1] ?? ''); i += 2; continue; }
          out += ch; i++;
          if (ch === '[') inClass = true;
          else if (ch === ']') inClass = false;
          else if (ch === '/' && !inClass) break;
        }
        continue;
      }
    }
    if (c === '/' && c2 === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && c2 === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') out += '\n'; i++; } i += 2; out += ' '; continue; }
    out += c; i++;
  }
  return out;
}

/** 从 start（指向 '['）起用括号计数（跳过字符串）找匹配的 ']'；找不到返回 -1 */
function matchBracket(src, start) {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++;
      while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; }
      continue;
    }
    if (c === '[') depth++;
    else if (c === ']' && --depth === 0) return i;
  }
  return -1;
}

/** 从 pack_release.mjs 源码取 FILES 白名单（该文件有副作用，只读源码不 import）；先去注释防伪造 */
function packFiles(rootDir) {
  let src = ''; try { src = fs.readFileSync(path.join(rootDir, 'tools', 'pack_release.mjs'), 'utf8'); } catch { return null; }
  src = stripJsComments(src);
  const m = src.match(/\bFILES\s*=\s*(?:Object\.freeze\s*\(\s*)?\[/);
  if (!m) return [];
  const open = m.index + m[0].length - 1;
  const close = matchBracket(src, open);
  if (close < 0) return [];
  return [...src.slice(open + 1, close).matchAll(/'([^']+)'|"([^"]+)"|`([^`]+)`/g)].map((x) => x[1] ?? x[2] ?? x[3]);
}

function whitelist(rootDir) {
  const files = packFiles(rootDir);
  if (files === null) return ['tools/pack_release.mjs 不存在'];
  if (files.length === 0) return ['tools/pack_release.mjs 未解析到 FILES 白名单'];
  return REQUIRED_PACKED.filter((f) => !files.includes(f)).map((f) => `打包白名单缺 ${f}（本地有、发布包没有）`);
}

/** 返回 { ok, problems: string[], checks: { ghostDocs, placeholders, whitelist } }；不抛错 */
export function runL0Checks(rootDir) {
  const checks = { ghostDocs: ghostDocs(rootDir), placeholders: placeholders(rootDir), whitelist: whitelist(rootDir) };
  const problems = Object.values(checks).flat();
  return { ok: problems.length === 0, problems, checks };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const r = runL0Checks(root);
  if (r.ok) { console.log('✅ L0 通过：无幽灵文档 / 无占位符 / 打包白名单齐全'); process.exit(0); }
  console.error('❌ L0 失败：');
  for (const p of r.problems) console.error('  - ' + p);
  console.error('复现：node gates/l0_precommit.mjs');
  process.exit(1);
}
