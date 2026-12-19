// runtime/ingest.mjs - local repo ingest: symlink-loop safe walk, sha256, relative import adjacency, honest completeness.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git']);
const CODE_EXT = /\.(?:mjs|js|ts)$/;
const IMPORT_RE = new RegExp(
  "(?:import|export)\\s+[^;'\"]*?from\\s*['\"](\\.[^'\"]*)['\"]|import\\s*['\"](\\.[^'\"]*)['\"]"
  + "|import\\s*\\(\\s*['\"](\\.[^'\"]+)['\"]\\s*\\)", "g",
);
const DYN_NONLITERAL_RE = /\bimport\s*\(\s*(?!['"][^'"]*['"]\s*\))/;
const toRel = (root, full) => path.relative(root, full).replace(/\\/g, '/');

function collectPaths(root, failedFiles) {
  const visitedDirs = new Set();
  const found = [];
  const walk = (dir) => {
    let real;
    try {
      real = fs.realpathSync(dir);
    } catch (err) {
      failedFiles.push({ rel: toRel(root, dir), error: String(err?.message ?? err) });
      return;
    }
    if (visitedDirs.has(real)) return;
    visitedDirs.add(real);
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      failedFiles.push({ rel: toRel(root, dir), error: String(err?.message ?? err) });
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (SKIP_DIRS.has(ent.name)) continue;
      let isDir = ent.isDirectory();
      let isFile = ent.isFile();
      if (ent.isSymbolicLink()) {
        try {
          const st = fs.statSync(full);
          isDir = st.isDirectory();
          isFile = st.isFile();
        } catch (err) {
          failedFiles.push({ rel: toRel(root, full), error: String(err?.message ?? err) });
          continue;
        }
      }
      if (isDir) walk(full);
      else if (isFile) found.push(full);
    }
  };
  walk(root);
  return found;
}

function resolveImport(fromRel, spec, known) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  const candidates = [base, `${base}.mjs`, `${base}.js`, `${base}.ts`, `${base}/index.mjs`, `${base}/index.js`];
  return candidates.find((c) => known.has(c)) ?? null;
}

export function ingestLocalRepo(rootDir, opts = {}) {
  if (typeof rootDir !== 'string' || rootDir.trim().length === 0) {
    return { ok: false, code: 'INVALID_ROOT_DIR', message: 'rootDir is required and must be a non-empty string' };
  }
  const cap =Number.isInteger(opts?.maxFiles) && opts.maxFiles >= 0 ? opts.maxFiles : 500;
  const root = path.resolve(String(rootDir ?? ''));
  let st = null;
  try {
    st = fs.statSync(root);
  } catch (_e) {
    st = null;
  }
  if (!st || !st.isDirectory()) {
    return {
      ok: false, code: 'REPO_NOT_FOUND', files: [], adjacency: {}, unreadFiles: [], failedFiles: [rootDir],
      missingImports: [], unresolvedImports: [], completeness: 'FAILED',
    };
  }
  const failedFiles = [];
  const all = collectPaths(root, failedFiles);
  const files = [];
  const unreadFiles = [];
  const contents = new Map();
  for (const full of all) {
    const rel = toRel(root, full);
    if (files.length >= cap) { unreadFiles.push(rel); continue; }
    try {
      const buf = fs.readFileSync(full);
      files.push({ rel, size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') });
      if (CODE_EXT.test(rel)) contents.set(rel, buf.toString('utf8'));
    } catch (err) {
      failedFiles.push({ rel, error: String(err?.message ?? err) });
    }
  }
  const known = new Set(files.map((f) => f.rel));
  const adjacency = {};
  for (const f of files) adjacency[f.rel] = [];
  const unresolvedImports = [];
  const missingImports = [];
  const onDisk = (rel, spec) => {
    const base = path.resolve(root, path.posix.dirname(rel), spec);
    return [base, `${base}.mjs`, `${base}.js`, `${base}.ts`, path.join(base, 'index.mjs'), path.join(base, 'index.js')]
      .some((c) => {
        try {
          return fs.existsSync(c) && fs.statSync(c).isFile();
        } catch (err) {
          failedFiles.push({ rel: toRel(root, c), error: String(err?.message ?? err) });
          return false;
        }
      });
  };
  for (const [rel, src] of contents) {
    if (DYN_NONLITERAL_RE.test(src)) unresolvedImports.push(rel);
    for (const m of src.matchAll(IMPORT_RE)) {
      const spec = m[1] ?? m[2] ?? m[3];
      const target = resolveImport(rel, spec, known);
      if (target && !adjacency[rel].includes(target)) adjacency[rel].push(target);
      const miss = `${rel} -> ${spec}`;
      if (!target && !onDisk(rel, spec) && !missingImports.includes(miss)) missingImports.push(miss);
    }
  }
  const dirty = [failedFiles, unreadFiles, missingImports, unresolvedImports].some((a) => a.length > 0);
  const completeness = dirty ? 'PARTIAL' : 'COMPLETE';
  return { ok: true, root, unresolvedImports, missingImports, files, adjacency, unreadFiles, failedFiles, completeness };
}

export function computeReverseImpact(adjacency, targetRel) {
  const reverse = new Map();
  for (const [from, tos] of Object.entries(adjacency ?? {})) {
    for (const to of tos) {
      if (!reverse.has(to)) reverse.set(to, []);
      reverse.get(to).push(from);
    }
  }
  const seen = new Set([targetRel]);
  const queue = [targetRel];
  const out = [];
  while (queue.length > 0) {
    for (const dep of reverse.get(queue.shift()) ?? []) {
      if (seen.has(dep)) continue;
      seen.add(dep);
      out.push(dep);
      queue.push(dep);
    }
  }
  return out.sort();
}
