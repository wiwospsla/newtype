// 30 秒定位地图生成器：静态扫描 core/*.mjs → 原子写入 CORE_MODULES_MAP.md（零外部依赖）
// 用法：node tools/generate_core_map.mjs [根目录]    或    import { generateCoreModulesMap } from './generate_core_map.mjs'
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = fileURLToPath(import.meta.url);
const DEFAULT_ROOT = path.resolve(path.dirname(HERE), '..');
const lines = (t) => t.split(/\r?\n/);
const listDir = (d, ext) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith(ext)).sort() : []);
const EXPORT_RE = /^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/;
const LIST_RE = /^export\s*\{([^}]*)\}/;
const COMMENT_RE = /^\s*(\/\/+|\/\*+|\*+)\s*/;
const esc = (s) => String(s).replace(/\|/g, '\\|');
const cell = (a, k = 3) => (a.length ? a.slice(0, k).map((x) => '`' + esc(x) + '`').join('<br>') + (a.length > k ? ` +${a.length - k}` : '') : '—');

export function generateCoreModulesMap(rootDir = DEFAULT_ROOT) {
  const read = (...p) => fs.readFileSync(path.join(rootDir, ...p), 'utf8');
  const usedBy = {};
  for (const dir of ['cage-app', 'tools']) {
    for (const f of listDir(path.join(rootDir, dir), '.mjs')) {
      for (const m of read(dir, f).matchAll(/['"][^'"]*\/core\/([\w.-]+\.mjs)['"]/g)) (usedBy[m[1]] ||= new Set()).add(`${dir}/${f}`);
    }
  }
  const tests = listDir(path.join(rootDir, 'tests'), '.test.mjs').map((f) => [f, read('tests', f)]);
  const rows = listDir(path.join(rootDir, 'core'), '.mjs').map((f) => {
    const src = lines(read('core', f));
    const total = src.length - (src[src.length - 1] === '' ? 1 : 0);
    const head = src.slice(0, 6).find((l) => COMMENT_RE.test(l));
    const doc = (head || '').replace(COMMENT_RE, '').replace(/\*\/\s*$/, '').trim() || '(无首行职责注释)';
    const names = [];
    for (const l of src) {
      const m = EXPORT_RE.exec(l);
      if (m) { names.push(m[1]); continue; }
      const b = LIST_RE.exec(l);
      if (b) names.push(...b[1].split(',').map((s) => s.trim().split(/\s+as\s+/).pop()).filter(Boolean));
    }
    return {
      file: `core/${f}`, lines: total, doc, exports: [...new Set(names)].slice(0, 5),
      usedBy: [...(usedBy[f] || [])].sort(), tests: tests.filter(([, s]) => s.includes(`core/${f}`)).map(([n]) => `tests/${n}`),
    };
  });
  const md = [
    '# CORE_MODULES_MAP — 30 秒定位地图', '',
    '> 自动生成，请勿手改；重新生成：`node tools/generate_core_map.mjs`。静态扫描 `core/*.mjs`，不执行任何代码。', '',
    `共 ${rows.length} 个核心模块。「被谁引用」只统计 \`cage-app/\` 与 \`tools/\` 下的静态 import；「—」表示该处暂无引用。`, '',
    '| 模块 | 行数 | 职责（首行注释） | 主要导出（≤5） | 被谁引用 | 对应测试 |', '|---|---|---|---|---|---|',
    ...rows.map((r) => `| \`${r.file}\` | ${r.lines} | ${esc(r.doc)} | ${cell(r.exports, 5)} | ${cell(r.usedBy)} | ${cell(r.tests)} |`), '',
  ].join('\n');
  const out = path.join(rootDir, 'CORE_MODULES_MAP.md');
  const tmp = `${out}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, md, 'utf8');
  fs.renameSync(tmp, out);
  return { ok: true, path: out, count: rows.length, rows };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const r = generateCoreModulesMap(process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_ROOT);
  console.log(`已生成 ${r.path}（${r.count} 个 core 模块）`);
}
