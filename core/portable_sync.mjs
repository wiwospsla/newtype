// core/portable_sync.mjs — 空降探针 + Merkle 增量同步（只用 node 内置模块 · 零相对 import · 独立可拆卸）
// probeUnknownRepo 只读扫描；computeMerkleRoot/mergeCrdtItems 为纯函数，合并与顺序无关（交换律）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'coverage']);
const TEST_DIRS = ['tests', 'test', '__tests__', 'spec'];
const TEST_RE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const ENTRY_RE = /^(index|main|server|app|cli)\.[cm]?[jt]s$/;
const DIR_TEST_RE = /\.[cm]?js$/; // 传统布局：test/*.js、tests/*.js、test/*.mjs 目录里的 js 文件本身就是测试（express 就是这样）
const NON_TEST_DIRS = new Set(['fixtures', 'fixture', 'support', 'helpers', 'mocks', '__mocks__', 'node_modules']);
const CAP = 300;

function readDir(d) {
  try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; }
}
function walkTests(dir, depth, out) {
  for (const e of readDir(dir)) {
    if (out.length >= CAP || SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth < 3 && !NON_TEST_DIRS.has(e.name)) walkTests(p, depth + 1, out); } else if (TEST_RE.test(e.name) || DIR_TEST_RE.test(e.name)) out.push(p);
  }
}

/** 零提示词空降：顶层结构、入口脚本、测试文件、依赖清单。找不到的一律给空数组，不抛错。 */
export function probeUnknownRepo(rootDir) {
  const root = path.resolve(String(rootDir));
  const top = readDir(root);
  const rel = (f) => path.relative(root, f).replaceAll('\\', '/');
  let pkg = null;
  try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch { /* 无 package.json 或损坏 */ }
  const entries = new Set(top.filter((e) => e.isFile() && ENTRY_RE.test(e.name)).map((e) => e.name));
  if (pkg?.main) entries.add(String(pkg.main).replace(/^\.\//, ''));
  const bin = typeof pkg?.bin === 'string' ? [pkg.bin] : Object.values(pkg?.bin ?? {});
  for (const b of bin) entries.add(String(b).replace(/^\.\//, ''));
  for (const cmd of Object.values(pkg?.scripts ?? {})) {
    for (const m of String(cmd).matchAll(/\bnode\s+(?:--\S+\s+)*([\w./\\-]+\.[cm]?js)\b/g)) entries.add(m[1].replace(/^\.\//, ''));
  }
  const testFiles = [];
  for (const e of top) {
    if (e.isDirectory() && TEST_DIRS.includes(e.name)) walkTests(path.join(root, e.name), 0, testFiles);
    else if (e.isFile() && TEST_RE.test(e.name)) testFiles.push(path.join(root, e.name));
  }
  const runtimeDependencies = Object.keys(pkg?.dependencies ?? {}).sort();
  const devDependencies = Object.keys(pkg?.devDependencies ?? {}).sort();
  const deps = Object.keys({ ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) }).sort();
  const hasNodeModules = fs.existsSync(path.join(root, 'node_modules'));
  return {
    rootDir: root,
    hasPackageJson: pkg !== null,
    hasNodeModules,
    runtimeDependencies, devDependencies, missingNodeModules: runtimeDependencies.length > 0 && !hasNodeModules, missingDevNodeModules: devDependencies.length > 0 && !hasNodeModules,
    entryCandidates: [...entries].sort(),
    testFiles: testFiles.map(rel).sort(),
    topDirs: top.filter((e) => e.isDirectory() && !SKIP.has(e.name)).map((e) => e.name).sort(),
    dependencies: deps,
  };
}

const hashOf = (it) => String(it?.contentHash ?? sha(JSON.stringify({ id: it?.id, content: it?.content ?? null })));
const byKey = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.contentHash < b.contentHash ? -1 : a.contentHash > b.contentHash ? 1 : 0);

/** Merkle 根：叶 = sha256(id\0contentHash)，叶排序后两两归并（奇数个末叶上提）。与输入顺序无关。 */
export function computeMerkleRoot(items) {
  let level = (Array.isArray(items) ? items : []).map((it) => sha(`${it?.id}\0${hashOf(it)}`)).sort();
  if (!level.length) return sha('');
  while (level.length > 1) {
    const up = [];
    for (let i = 0; i < level.length; i += 2) up.push(i + 1 < level.length ? sha(level[i] + level[i + 1]) : level[i]);
    level = up;
  }
  return level[0];
}

/**
 * 无损增量合并：相同 (id, contentHash) 去重；同 id 内容不同 -> 双分支都保留并标 status:'disputed'，绝不静默覆盖。
 * 返回 { items, disputed: [id], added, merkleRoot }，items 按 (id, contentHash) 排序，merge(a,b) 与 merge(b,a) 结果相同。
 */
export function mergeCrdtItems(localItems, remoteItems, { schemaOps = [] } = {}) {
  const local = Array.isArray(localItems) ? localItems : [];
  const ops = Array.isArray(schemaOps) ? schemaOps : [];
  /** 传了 schemaOps 就先过 Schema Lens 对齐跨版本条目；被迁移改动过的条目丢掉旧 contentHash，按新结构重算（没改动的原样保留） */
  const align = (it) => {
    if (!ops.length || !it || typeof it !== 'object') return it;
    const a = applySchemaLens(it, ops);
    if (JSON.stringify(a) !== JSON.stringify(it)) delete a.contentHash;
    return a;
  };
  const seen = new Map();
  const put = (raw) => {
    const it = align(raw);
    const row = { ...it, contentHash: hashOf(it) };
    const k = `${row.id}\0${row.contentHash}`;
    if (!seen.has(k)) seen.set(k, row);
  };
  local.forEach(put);
  const before = seen.size;
  (Array.isArray(remoteItems) ? remoteItems : []).forEach(put);
  const groups = new Map();
  for (const row of seen.values()) groups.set(row.id, [...(groups.get(row.id) ?? []), row]);
  const disputed = [];
  const items = [];
  for (const [id, rows] of groups) {
    if (rows.length > 1) { disputed.push(id); items.push(...rows.map((r) => ({ ...r, status: 'disputed' }))); } else items.push(rows[0]);
  }
  items.sort(byKey);
  return { items, disputed: disputed.sort(), added: seen.size - before, merkleRoot: computeMerkleRoot(items) };
}

/**
 * Cambria 式跨版本双向 Schema Lens：把文档按 ops 迁到另一个版本，不改原对象（结构化深拷贝）。
 * ops: { op:'rename', from, to } | { op:'addDefault', field, value }；direction:'forward' 顺序执行，'backward' 逆序并把 rename 反过来、addDefault 反向 = 删掉该字段。
 * 无损：forward 再 backward 能还原回原文档（rename 目标已存在时不覆盖，原样跳过）。
 */
export function applySchemaLens(doc, ops = [], direction = 'forward') {
  const out = JSON.parse(JSON.stringify(doc ?? {}));
  const list = (Array.isArray(ops) ? ops : []).filter((o) => o && typeof o === 'object');
  const back = direction === 'backward';
  for (const o of back ? [...list].reverse() : list) {
    if (o.op === 'rename') {
      const [from, to] = back ? [o.to, o.from] : [o.from, o.to];
      if (from !== to && Object.hasOwn(out, from) && !Object.hasOwn(out, to)) { out[to] = out[from]; delete out[from]; }
    } else if (o.op === 'addDefault' && o.field !== '__proto__') {
      if (back) { if (JSON.stringify(out[o.field]) === JSON.stringify(o.value)) delete out[o.field]; } else if (!Object.hasOwn(out, o.field)) out[o.field] = o.value;
    }
  }
  return out;
}
