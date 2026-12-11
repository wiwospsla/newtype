// tools/shishan_index_db.mjs — 屎山图增量索引（零外部依赖 · 原生 node:sqlite · WAL · SHA-256 增量缓存）
// 逐文件解析（parseFileFacts）只在文件内容 sha256 变了才重跑；facts 聚合（aggregateFacts）与依赖边由 SQLite 现读，不再二次读盘。
// 契约：syncRepoIndex 只写 dbPath 指向的库（默认 ':memory:'），对被扫仓库只读。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const FACT_DIRS = ['core', 'cage-app', 'tools', 'gates']; const TEST_DIR = 'tests';
const SELF_FILES = new Set(['tools/shishan_scanner.mjs', 'tools/shishan_index_db.mjs']); // 自带的正则字面量会自我命中
const BIG = 800;
const TOOL_STRIP = /stripWriteTools|delete\s+[\w.]*\btools\b|\.tools\s*=\s*(?:\[\]|undefined|null)\b/;
const SILENT_CATCH = /catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\*[\s\S]*?\*\/\s*|\/\/[^\n]*\n\s*)*\}/g;
const HARD_PATH = /['"`][A-Za-z]:[\\/]/;
const ROTATE = /rotate|maxBytes|MAX_[A-Z_]*(?:BYTES|LINES|SIZE)|\.size\s*>/;
const SKIP_HELPERS = new Set(['main', 'parseArgs']);
const IMPORT_SPEC = /(?:from\s*|import\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g;

const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;
const isComment = (l) => /^\s*(?:\/\/|\*|\/\*)/.test(l);
const isTestPath = (f) => f.startsWith(`${TEST_DIR}/`);
const listDir = (root, dir, recursive) => {
  const out = []; let ents; try { ents = fs.readdirSync(path.join(root, dir), { withFileTypes: true }); } catch { return out; }
  for (const e of ents.sort((a, b) => a.name.localeCompare(b.name))) {
    const r = `${dir}/${e.name}`;
    if (e.isDirectory()) { if (recursive && e.name !== 'node_modules' && !e.name.startsWith('.')) out.push(...listDir(root, r, true)); } else if (e.name.endsWith('.mjs')) out.push(r);
  }
  return out;
};
const listIndexedFiles = (root) => [...FACT_DIRS.flatMap((d) => listDir(root, d, false)), ...listDir(root, TEST_DIR, true)];
const exportsOf = (text) => {
  const out = [];
  text.split(/\r?\n/).forEach((l, i) => {
    const m = l.match(/^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([\w$]+)/); if (m) out.push({ name: m[1], line: i + 1 });
    const b = l.match(/^export\s*\{([^}]*)\}/); if (b) for (const part of b[1].split(',')) { const n = part.trim().split(/\s+as\s+/).pop(); if (n) out.push({ name: n, line: i + 1 }); }
  });
  return out;
};

/** 单文件解析：纯函数。tests/ 下的文件只取 lines + imports（测试里故意造的坏样本不算屎山）。 */
export function parseFileFacts(file, text) {
  const lines = text.split(/\r?\n/);
  const imports = [...new Set([...text.matchAll(IMPORT_SPEC)].map((m) => path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1]))))];
  const f = { lines: lines.length, toolStrips: [], silentCatches: [], nonAtomicJsonWrites: [], hardcodedPaths: [], unboundedAppends: [], helpers: [], ids: [] };
  if (isTestPath(file)) return { facts: f, imports, exports: [] };
  for (const m of text.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+([\w$]{6,})/gm)) if (!SKIP_HELPERS.has(m[1])) f.helpers.push({ name: m[1], line: lineOf(text, m.index) });
  if (/^(?:cage-app|tools)\//.test(file)) f.ids = [...new Set(text.match(/[A-Za-z_$][\w$]*/g) ?? [])];
  if (SELF_FILES.has(file)) return { facts: f, imports, exports: exportsOf(text) };
  const hasRename = /renameSync|rename\(/.test(text); const capped = ROTATE.test(text);
  lines.forEach((l, i) => {
    if (isComment(l)) return; const at = { line: i + 1 };
    if (TOOL_STRIP.test(l)) f.toolStrips.push({ ...at, text: l.trim().slice(0, 120) });
    if (HARD_PATH.test(l)) f.hardcodedPaths.push({ ...at, text: l.trim().slice(0, 120) });
    if (/writeFileSync\(/.test(l) && /\.json\b/.test(l) && !hasRename) f.nonAtomicJsonWrites.push(at);
    if (/appendFileSync\(/.test(l) && !capped) f.unboundedAppends.push(at);
  });
  for (const m of text.matchAll(SILENT_CATCH)) { // 排除字符串字面量/行注释里的 `catch {}` 文字
    const pre = text.slice(text.lastIndexOf('\n', m.index) + 1, m.index);
    if ((pre.match(/['"`]/g) ?? []).length % 2 === 1 || /\/\/|^\s*\*/.test(pre)) continue;
    f.silentCatches.push({ line: lineOf(text, m.index) });
  }
  return { facts: f, imports, exports: exportsOf(text) };
}

/** 把逐文件解析结果聚合成与旧 scanRepoFacts 同形状的 facts。entries: [{ file, facts, exports }]（仅 core/cage-app/tools/gates） */
export function aggregateFacts(entries, introText = null) {
  const out = { toolStrips: [], silentCatches: [], nonAtomicJsonWrites: [], hardcodedPaths: [], duplicateHelpers: [], largeFiles: [], deadExports: [], unboundedAppends: [], docClaims: null, filesScanned: entries.length };
  const helpers = new Map(); const consumers = new Set();
  for (const { file, facts: f } of entries) {
    if (f.lines > BIG) out.largeFiles.push({ file, line: 1, lines: f.lines });
    for (const h of f.helpers) { const a = helpers.get(h.name) ?? []; a.push({ file, line: h.line }); helpers.set(h.name, a); }
    for (const k of ['toolStrips', 'hardcodedPaths', 'nonAtomicJsonWrites', 'unboundedAppends', 'silentCatches']) for (const x of f[k]) out[k].push({ file, ...x });
    for (const id of f.ids) consumers.add(id);
  }
  for (const [name, locations] of helpers) if (new Set(locations.map((x) => x.file)).size > 1) out.duplicateHelpers.push({ name, locations });
  for (const { file, exports } of entries) if (file.startsWith('core/')) for (const e of exports) if (!consumers.has(e.name)) out.deadExports.push({ file, line: e.line, name: e.name });
  if (introText != null) {
    const intro = introText.split(/\r?\n/); const i = intro.findIndex((l) => /core\/\s*目录[：:]\s*\d+\s*个/.test(l));
    if (i >= 0) out.docClaims = { file: 'PROJECT_INTRO.txt', line: i + 1, claimed: Number(intro[i].match(/[：:]\s*(\d+)\s*个/)[1]), actual: entries.filter((e) => e.file.startsWith('core/')).length };
  }
  return out;
}
export const readIntro = (root) => { try { return fs.readFileSync(path.join(root, 'PROJECT_INTRO.txt'), 'utf8'); } catch { return null; } }; // 没有 PROJECT_INTRO.txt 就不报文档视角（不臆造）

/** 打开（或创建）索引库。dbPath 缺省 ':memory:'。 */
export function openShishanIndex(dbPath = ':memory:') {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
  db.exec(`CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, sha256 TEXT, lines INT, facts_json TEXT, imports_json TEXT, exports_json TEXT, updated_at INT);
    CREATE TABLE IF NOT EXISTS edges(src TEXT, dst TEXT, kind TEXT, PRIMARY KEY(src, dst, kind));`);
  let closed = false;
  const api = {
    syncRepoIndex(rootDir) {
      const t0 = Date.now(); const root = path.resolve(rootDir); const files = listIndexedFiles(root); const present = new Set(files);
      const known = new Map(db.prepare('SELECT path, sha256 FROM files').all().map((r) => [r.path, r.sha256]));
      const up = db.prepare('INSERT OR REPLACE INTO files(path, sha256, lines, facts_json, imports_json, exports_json, updated_at) VALUES(?,?,?,?,?,?,?)');
      let updated = 0; let skipped = 0; let removed = 0;
      db.exec('BEGIN');
      try {
        for (const f of files) {
          const buf = fs.readFileSync(path.join(root, f)); const sha = crypto.createHash('sha256').update(buf).digest('hex');
          if (known.get(f) === sha) { skipped++; continue; }
          const r = parseFileFacts(f, buf.toString('utf8').replace(/^﻿/, ''));
          up.run(f, sha, r.facts.lines, JSON.stringify(r.facts), JSON.stringify(r.imports), JSON.stringify(r.exports), Date.now()); updated++;
        }
        for (const p of known.keys()) if (!present.has(p)) { db.prepare('DELETE FROM files WHERE path=?').run(p); removed++; }
        // 边永远按 imports_json 对当前文件集重算（便宜，且新文件出现后原先悬空的 import 能立刻连上），不重解析源码
        db.exec('DELETE FROM edges'); const ins = db.prepare('INSERT OR IGNORE INTO edges(src, dst, kind) VALUES(?,?,?)');
        for (const r of db.prepare('SELECT path, imports_json FROM files').all()) for (const base of JSON.parse(r.imports_json)) {
          const hit = [base, `${base}.mjs`, `${base}/index.mjs`].find((c) => present.has(c)); if (hit && hit !== r.path) ins.run(r.path, hit, isTestPath(r.path) ? 'test_bind' : 'import');
        }
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      return { totalFiles: files.length, updated, skipped, removed, durationMs: Date.now() - t0 };
    },
    queryFileNeighbors(file) {
      const q = (sql) => db.prepare(sql).all(file).map((r) => r.p);
      return { upstream: q("SELECT src AS p FROM edges WHERE dst=? AND kind='import' ORDER BY src"), downstream: q("SELECT dst AS p FROM edges WHERE src=? AND kind='import' ORDER BY dst"), boundTests: q("SELECT src AS p FROM edges WHERE dst=? AND kind='test_bind' ORDER BY src") };
    },
    /** 直接从 SQLite 聚合全部 facts 与 edges（edges 形如 { from, to, kind }，含 tests 绑定边），无需二次读盘 */
    loadCachedFactsAndEdges(introText = null) {
      const rows = db.prepare('SELECT path, facts_json, exports_json FROM files ORDER BY path').all();
      const entries = rows.filter((r) => !isTestPath(r.path)).map((r) => ({ file: r.path, facts: JSON.parse(r.facts_json), exports: JSON.parse(r.exports_json) }));
      const edges = db.prepare('SELECT src, dst, kind FROM edges ORDER BY src, dst, kind').all().map((e) => ({ from: e.src, to: e.dst, kind: e.kind }));
      return { facts: aggregateFacts(entries, introText), edges, files: rows.map((r) => r.path) };
    },
    close() { if (!closed) { closed = true; db.close(); } },
  };
  return api;
}
