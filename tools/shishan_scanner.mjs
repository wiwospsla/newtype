// tools/shishan_scanner.mjs — 全仓实战屎山排查器（零外部依赖 · 纯 Node 内置）
// 读真实 core/cage-app/tools/gates/*.mjs 与 PROJECT_INTRO.txt，提取带精确 file:line 的 facts，灌进外骨骼 crossCheckPerspectives 出报告。
// 用法：node tools/shishan_scanner.mjs [--root .] [--json] [--out data/shishan_report.json]（只报告，扫描完成 exit 0；崩溃 exit 1）
// 局限（已写进四段论 hiddenPremises）：纯静态正则，单行/单文件启发式，动态拼接的路径与间接 import 看不到。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { composeGlobalGoodView } from '../core/cognitive_exoskeleton.mjs';
import { writeJsonAtomic } from '../core/safe_io.mjs';

const SELF = 'tools/shishan_scanner.mjs';
const DIRS = ['core', 'cage-app', 'tools', 'gates'];
const BIG = 800;
const TOOL_STRIP = /stripWriteTools|delete\s+[\w.]*\btools\b|\.tools\s*=\s*(?:\[\]|undefined|null)\b/;
const SILENT_CATCH = /catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\*[\s\S]*?\*\/\s*|\/\/[^\n]*\n\s*)*\}/g;
const HARD_PATH = /['"`][A-Za-z]:[\\/]/;
const ROTATE = /rotate|maxBytes|MAX_[A-Z_]*(?:BYTES|LINES|SIZE)|\.size\s*>/;
const SKIP_HELPERS = new Set(['main', 'parseArgs']);

const rel = (p) => p.split(path.sep).join('/');
const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;
const isComment = (l) => /^\s*(?:\/\/|\*|\/\*)/.test(l);
const listMjs = (root, dir) => { try { return fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.mjs')).sort().map((f) => `${dir}/${f}`); } catch { return []; } };
const exportsOf = (text) => {
  const out = []; const lines = text.split(/\r?\n/);
  lines.forEach((l, i) => {
    const m = l.match(/^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([\w$]+)/); if (m) out.push({ name: m[1], line: i + 1 });
    const b = l.match(/^export\s*\{([^}]*)\}/); if (b) for (const part of b[1].split(',')) { const n = part.trim().split(/\s+as\s+/).pop(); if (n) out.push({ name: n, line: i + 1 }); }
  });
  return out;
};

/** 扫真实源码，返回带 file:line 的 facts（形状对齐 core/cognitive_exoskeleton.mjs 的 6 个视角插件） */
export function scanRepoFacts(rootDir) {
  const root = path.resolve(rootDir); const files = DIRS.flatMap((d) => listMjs(root, d));
  const src = new Map(files.map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8').replace(/^﻿/, '')]));
  const facts = { toolStrips: [], silentCatches: [], nonAtomicJsonWrites: [], hardcodedPaths: [], duplicateHelpers: [], largeFiles: [], deadExports: [], unboundedAppends: [], docClaims: null, filesScanned: files.length };
  const helpers = new Map();
  for (const [file, text] of src) {
    const lines = text.split(/\r?\n/);
    if (lines.length > BIG) facts.largeFiles.push({ file, line: 1, lines: lines.length });
    for (const m of text.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+([\w$]{6,})/gm)) if (!SKIP_HELPERS.has(m[1])) { const a = helpers.get(m[1]) ?? []; a.push({ file, line: lineOf(text, m.index) }); helpers.set(m[1], a); }
    if (file === SELF) continue; // 扫描器自己的正则字面量会自我命中
    const hasRename = /renameSync|rename\(/.test(text); const capped = ROTATE.test(text);
    lines.forEach((l, i) => {
      if (isComment(l)) return; const at = { file, line: i + 1 };
      if (TOOL_STRIP.test(l)) facts.toolStrips.push({ ...at, text: l.trim().slice(0, 120) });
      if (HARD_PATH.test(l)) facts.hardcodedPaths.push({ ...at, text: l.trim().slice(0, 120) });
      if (/writeFileSync\(/.test(l) && /\.json\b/.test(l) && !hasRename) facts.nonAtomicJsonWrites.push(at);
      if (/appendFileSync\(/.test(l) && !capped) facts.unboundedAppends.push(at);
    });
    for (const m of text.matchAll(SILENT_CATCH)) { // 排除字符串字面量/行注释里的 `catch {}` 文字
      const pre = text.slice(text.lastIndexOf('\n', m.index) + 1, m.index);
      if ((pre.match(/['"`]/g) ?? []).length % 2 === 1 || /\/\/|^\s*\*/.test(pre)) continue;
      facts.silentCatches.push({ file, line: lineOf(text, m.index) });
    }
  }
  for (const [name, locations] of helpers) if (new Set(locations.map((x) => x.file)).size > 1) facts.duplicateHelpers.push({ name, locations });
  // 零调用导出：core 导出名在 cage-app/ 与 tools/ 的标识符集合里一次都没出现
  const consumers = new Set(); for (const [file, text] of src) if (/^(?:cage-app|tools)\//.test(file)) for (const m of text.matchAll(/[A-Za-z_$][\w$]*/g)) consumers.add(m[0]);
  for (const [file, text] of src) if (file.startsWith('core/')) for (const e of exportsOf(text)) if (!consumers.has(e.name)) facts.deadExports.push({ file, line: e.line, name: e.name });
  try {
    const intro = fs.readFileSync(path.join(root, 'PROJECT_INTRO.txt'), 'utf8').split(/\r?\n/);
    const i = intro.findIndex((l) => /core\/\s*目录[：:]\s*\d+\s*个/.test(l));
    if (i >= 0) facts.docClaims = { file: 'PROJECT_INTRO.txt', line: i + 1, claimed: Number(intro[i].match(/[：:]\s*(\d+)\s*个/)[1]), actual: src.size ? [...src.keys()].filter((f) => f.startsWith('core/')).length : 0 };
  } catch { facts.docClaims = null; } // 没有 PROJECT_INTRO.txt 就不报文档视角（不臆造）
  return facts;
}

const md = (r, facts) => {
  const head = `# 屎山排查报告\n\n扫描 ${facts.filesScanned} 个 .mjs · 问题 ${r.totalIssues} 条 · 跨视角冲突文件 ${r.crossConflicts.length} 个 · 好视图区 ${r.globalGoodViewZone}\n\n## 全局张力（罗生门复合）\n${r.globalTensions.slice(0, 30).map((t) => `- [${t.type}] ${t.file} ← ${t.perspectives.join('+')}`).join('\n') || '- （无）'}\n`;
  const body = Object.entries(r.byPerspective).map(([p, xs]) => `\n## ${p}（${xs.length}）\n${xs.slice(0, 30).map((x) => `- ${x.file}${x.line ? `:${x.line}` : ''} ${x.issue}`).join('\n') || '- （无）'}${xs.length > 30 ? `\n- …另 ${xs.length - 30} 条见 JSON` : ''}`).join('\n');
  const f = r.fourSlotAudit; const sec = (t, l) => `\n### ${t}\n${l.length ? l.map((x) => `- ${x}`).join('\n') : '- （无）'}`;
  return `${head}${body}\n\n## 四段论自查（与上面的正常报告分开）${sec('1.真实缺陷（前 20）', f.realDefects)}${sec('2.隐藏前提', f.hiddenPremises)}${sec('3.二阶后果', f.secondOrderConsequences)}${sec('4.盲区', f.blindSpots)}\n`;
};

/** 扫描 + 多视角对撞。返回 { facts, report, markdown }；report 即 composeGlobalGoodView 的结果（含 globalGoodViewZone / globalTensions） */
export function runShishanScan(rootDir) {
  const facts = scanRepoFacts(rootDir); const report = composeGlobalGoodView(facts);
  return { facts, report, markdown: md(report, facts) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const a = process.argv.slice(2); const opt = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  try {
    const root = path.resolve(opt('--root') ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
    const r = runShishanScan(root); const out = opt('--out');
    if (out) { writeJsonAtomic(path.resolve(root, out), { facts: r.facts, report: r.report }); console.error(`报告已落盘: ${path.resolve(root, out)}`); }
    console.log(a.includes('--json') ? JSON.stringify({ facts: r.facts, report: r.report }, null, 2) : r.markdown);
  } catch (e) { console.error(`❌ ${e.stack ?? e.message}`); process.exit(1); }
}
