// gates/l0_precommit.mjs — L0 提交前门禁：幽灵文档 / 占位符 / 打包白名单（零依赖，纯 Node 内置）
// 独立运行：node gates/l0_precommit.mjs（全过 exit 0，任一不过打印复现信息 exit 1）；也导出 runL0Checks 供测试调用。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const WORKFLOW = 'NEWTYPE_4ROLE_WORKFLOW.md';
const REQUIRED_PACKED = ['AUDITOR_CHARTER_V1.md', 'PROGRAMMER_IRON_LAWS.md', 'ANTI_GOODHART_LAWS.md', 'BUGLOG.yaml'];
const PLACEHOLDER = /\?\?\s*\[\s*['"`]?\s*domain\b/;
const SCAN_DIRS = ['core', 'cage-app', 'gates', 'tools'];
const REQUIRED_DIRS = ['core', 'cage-app'];
const SCAN_EXT = new Set(['.mjs', '.js', '.cjs']);

function ghostDocs(rootDir) {
  const wf = path.join(rootDir, WORKFLOW);
  if (!fs.existsSync(wf)) return [`${WORKFLOW} 不存在`];
  const refs = new Set();
  for (const m of fs.readFileSync(wf, 'utf8').matchAll(/`([^`\s]+\.md)`/g)) refs.add(m[1]);
  for (const m of fs.readFileSync(wf, 'utf8').matchAll(/\]\(([^)\s]+\.md)\)/g)) if (!/^https?:\/\//i.test(m[1])) refs.add(m[1]);
  if (refs.size === 0) return [`${WORKFLOW} 未提取到任何顶层 .md 引用（解析失效也算红）`];
  const problems = [];
  for (const ref of refs) {
    const p = path.resolve(rootDir, ref);
    const rel = path.relative(rootDir, p);
    if (rel.startsWith('..') || path.isAbsolute(rel)) { problems.push(`幽灵文档：${ref} 逃出仓库根目录`); continue; }
    let st = null; try { st = fs.statSync(p); } catch { /* 缺失 */ }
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
    let st = null; try { st = fs.statSync(path.join(rootDir, d)); } catch { /* 缺失 */ }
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

/** 从 pack_release.mjs 源码取 FILES 白名单（该文件有副作用，只读源码不 import） */
function packFiles(rootDir) {
  let src = ''; try { src = fs.readFileSync(path.join(rootDir, 'tools', 'pack_release.mjs'), 'utf8'); } catch { return null; }
  const m = src.match(/FILES\s*=\s*(?:Object\.freeze\s*\()?\s*\[([\s\S]*?)\]/);
  return m ? [...m[1].matchAll(/'([^']+)'|"([^"]+)"|`([^`]+)`/g)].map((x) => x[1] ?? x[2] ?? x[3]) : [];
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
