// runtime/agent_tools.mjs - Bounded local filesystem/check/patch tools for runtime/agent_loop.mjs.
// Zero external dependencies; strict <= 150L, <= 140 cols, no raw newline split, no empty catch.

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const ALLOWED_CHECKS = new Set([
  'inventory_gate', 'arch_fitness', 'institution_gate', 'ironpile_check', 'node_test',
]);

export function safeResolveRepoPath(rootDir, relPath) {
  const root = path.resolve(rootDir);
  const full = path.resolve(root, String(relPath || '.'));
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  if (/\.env|credential|\.key|secret/i.test(path.basename(full))) return null;
  return full;
}

export function walkList(rootDir, relDir, limit = 60) {
  const base = safeResolveRepoPath(rootDir, relDir || '.');
  if (!base || !fs.existsSync(base)) return { ok: false, code: 'BAD_OR_MISSING_DIR' };
  const out = [];
  const skip = new Set(['node_modules', '.git', 'data']);
  const walk = (d) => {
    if (out.length >= limit) return;
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (out.length >= limit || skip.has(ent.name)) continue;
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else out.push(path.relative(rootDir, full).replace(/\\/g, '/'));
    }
  };
  walk(base);
  return { ok: true, dir: relDir || '.', count: out.length, files: out };
}

export function searchCode(rootDir, query, relDir = '.') {
  const q = String(query || '').trim();
  if (!q) return { ok: false, code: 'EMPTY_QUERY' };
  const listing = walkList(rootDir, relDir, 180);
  if (!listing.ok) return listing;
  const lower = q.toLowerCase();
  const hits = [];
  for (const rel of listing.files) {
    if (!/\.(mjs|js|json|md|html|css)$/i.test(rel)) continue;
    const full = safeResolveRepoPath(rootDir, rel);
    if (!full) continue;
    let src = '';
    try { src = fs.readFileSync(full, 'utf8'); } catch { continue; }
    const lines = src.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].toLowerCase().includes(lower)) {
        hits.push({ path: rel, line: i + 1, text: lines[i].trim().slice(0, 120) });
        if (hits.length >= 25) return { ok: true, query: q, truncated: true, hits };
      }
    }
  }
  return { ok: true, query: q, truncated: false, hits };
}

export function readSlice(rootDir, relPath, startLine = 1, maxLines = 80) {
  const full = safeResolveRepoPath(rootDir, relPath);
  if (!full || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    return { ok: false, code: 'BAD_OR_MISSING_FILE', path: relPath };
  }
  const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
  const s = Math.max(1, Math.min(lines.length || 1, Number(startLine) || 1));
  const n = Math.max(1, Math.min(120, Number(maxLines) || 80));
  const slice = lines.slice(s - 1, s - 1 + n).map((l, idx) => `${s + idx}: ${l}`).join('\n');
  return { ok: true, path: relPath, totalLines: lines.length, startLine: s, returnedLines: n, content: slice.slice(0, 6000) };
}

export async function runSafeCheck(rootDir, checkName, testPath = '') {
  const name = String(checkName || '').trim();
  if (!ALLOWED_CHECKS.has(name)) return { ok: false, code: 'CHECK_NOT_ALLOWED', check: name };
  let args = [];
  if (name === 'inventory_gate') args = ['gates/inventory_gate.mjs'];
  else if (name === 'arch_fitness') args = ['gates/arch_fitness.mjs'];
  else if (name === 'institution_gate') args = ['gates/institution_gate.mjs'];
  else if (name === 'ironpile_check') args = ['scripts/ironpile_check.mjs'];
  else if (name === 'node_test') {
    const clean = String(testPath || '').replace(/\\/g, '/').trim();
    if (!clean.startsWith('tests/') || !clean.endsWith('.test.mjs')) {
      return { ok: false, code: 'INVALID_TEST_PATH', testPath: clean };
    }
    const full = safeResolveRepoPath(rootDir, clean);
    if (!full || !fs.existsSync(full)) return { ok: false, code: 'MISSING_TEST_FILE', testPath: clean };
    args = ['--test', clean];
  }
  try {
    const childEnv = { ...process.env };
    delete childEnv.NODE_TEST_CONTEXT;
    const { stdout, stderr } = await execFileAsync(process.execPath, args, {
      cwd: rootDir, env: childEnv, encoding: 'utf8', timeout: 30_000, maxBuffer: 4 * 1024 * 1024,
    });
    return {
      ok: true, check: name, exitCode: 0,
      stdout: String(stdout || '').slice(-1500),
      stderr: String(stderr || '').slice(-600),
    };
  } catch (err) {
    return {
      ok: false, check: name, exitCode: typeof err?.code === 'number' ? err.code : 1,
      stdout: String(err?.stdout || '').slice(-1200),
      stderr: String(err?.stderr || err?.message || err).slice(-900),
    };
  }
}

export function proposePatch(rootDir, { relPath, oldText, newText, applyPatch = false }) {
  const full = safeResolveRepoPath(rootDir, relPath);
  if (!full || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    return { ok: false, code: 'BAD_OR_MISSING_FILE', path: relPath };
  }
  const src = fs.readFileSync(full, 'utf8');
  const oldStr = String(oldText ?? '');
  if (!oldStr || !src.includes(oldStr)) return { ok: false, code: 'OLD_TEXT_NOT_FOUND', path: relPath };
  const count = src.split(oldStr).length - 1;
  if (count !== 1) return { ok: false, code: 'OLD_TEXT_NOT_UNIQUE', path: relPath, matches: count };
  const next = src.replace(oldStr, String(newText ?? ''));
  if (applyPatch) {
    fs.writeFileSync(full, next, 'utf8');
    return {
      ok: true, applied: true, path: relPath, beforeLen: src.length, afterLen: next.length,
      preview: `-${oldStr.slice(0, 120)} -> +${String(newText ?? '').slice(0, 120)}`,
    };
  }
  return {
    ok: true, applied: false, staged: true, path: relPath, beforeLen: src.length, afterLen: next.length,
    oldText: oldStr, newText: String(newText ?? ''),
    oldPreview: oldStr.slice(0, 200), newPreview: String(newText ?? '').slice(0, 200),
  };
}

// Human-confirmed apply of a staged patch with automatic rollback if post-apply check fails.
export async function applyStagedPatchWithRollback(rootDir, patch, { checkName = 'arch_fitness', testPath = '' } = {}) {
  const relPath = String(patch?.path || '').trim();
  const oldText = String(patch?.oldText ?? '');
  const newText = String(patch?.newText ?? '');
  if (!relPath || !oldText) return { ok: false, code: 'INVALID_STAGED_PATCH' };
  const full = safeResolveRepoPath(rootDir, relPath);
  if (!full || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    return { ok: false, code: 'BAD_OR_MISSING_FILE', path: relPath };
  }
  const orig = fs.readFileSync(full, 'utf8');
  if (!orig.includes(oldText)) return { ok: false, code: 'STAGED_ANCHOR_DRIFTED', path: relPath };
  const matches = orig.split(oldText).length - 1;
  if (matches !== 1) return { ok: false, code: 'OLD_TEXT_NOT_UNIQUE', path: relPath, matches };
  fs.writeFileSync(full, orig.replace(oldText, newText), 'utf8');
  const check = await runSafeCheck(rootDir, checkName, testPath);
  if (!check.ok) {
    fs.writeFileSync(full, orig, 'utf8');
    return {
      ok: false, code: 'PATCH_ROLLED_BACK', applied: false, rolledBack: true,
      path: relPath, check,
    };
  }
  return {
    ok: true, applied: true, rolledBack: false, path: relPath, check,
  };
}
