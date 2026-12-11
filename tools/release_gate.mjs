// tools/release_gate.mjs — 打包 → 干净目录解压 → 世界状态强检 → 全量门禁 → 双仓同步（零外部依赖）
// 用法：node tools/release_gate.mjs [--verify-only] [--push --commit-msg "..."] [--pub-dir D:\newtype_github_pub] [--clean-dir D:\newtype_clean_release]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TAR = path.join(path.dirname(ROOT), 'newtype_release.tar.gz');
export const GATE_FILES = ['BUGLOG.yaml', 'gates/l0_precommit.mjs', 'gates/l2_release.mjs'];
export const RULE_DOCS = ['AUDITOR_CHARTER_V1.md', 'PROGRAMMER_IRON_LAWS.md', 'ANTI_GOODHART_LAWS.md'];
const GATES = [['node', ['gates/l0_precommit.mjs']], ['node', ['gates/l2_release.mjs']], ['npm', ['run', 'audit:arch']], ['npm', ['run', 'bench:load']], ['npm', ['test']], ['npm', ['run', 'bench:ab']]];
const KEEP = new Set(['.git', '.gitignore']);

/** 世界状态强检：3 个规则 .md 必须真实存在且非空。返回 { ok, missing:[{file,reason}] }，不抛错 */
export function verifyExtractedRelease(repoDir) {
  const missing = [];
  for (const f of RULE_DOCS) {
    try {
      const st = fs.statSync(path.join(repoDir, f));
      if (!st.isFile()) missing.push({ file: f, reason: 'NOT_A_FILE' });
      else if (st.size === 0 || !fs.readFileSync(path.join(repoDir, f), 'utf8').trim()) missing.push({ file: f, reason: 'EMPTY' });
    } catch { missing.push({ file: f, reason: 'MISSING' }); }
  }
  for (const f of GATE_FILES) {
    try {
      const st = fs.statSync(path.join(repoDir, f));
      if (!st.isFile()) missing.push({ file: f, reason: 'NOT_A_FILE' });
      else if (st.size === 0) missing.push({ file: f, reason: 'EMPTY' });
    } catch { missing.push({ file: f, reason: 'MISSING' }); }
  }
  try {
    const pj = path.join(repoDir, 'package.json'); const st = fs.statSync(pj);
    if (!st.isFile()) missing.push({ file: 'package.json', reason: 'NOT_A_FILE' });
    else if (st.size === 0 || !fs.readFileSync(pj, 'utf8').trim()) missing.push({ file: 'package.json', reason: 'EMPTY' });
  } catch { missing.push({ file: 'package.json', reason: 'MISSING' }); }
  return { ok: missing.length === 0, missing };
}

/** npm 不经 shell：Windows 优先用 node 直接跑 npm-cli.js，找不到再退到 npm.cmd */
function resolveNpm() {
  if (process.platform !== 'win32') return { cmd: 'npm', pre: [] };
  const cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (fs.existsSync(cli)) return { cmd: process.execPath, pre: [cli] };
  return { cmd: 'npm.cmd', pre: [] };
}

function run(cmd, args, cwd, label, input) {
  if (cmd === 'npm') { const n = resolveNpm(); cmd = n.cmd; args = [...n.pre, ...args]; }
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', shell: false, input, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) {
    const tail = `${r.stdout || ''}\n${r.stderr || ''}`.trim().split(/\r?\n/).slice(-15).join('\n');
    throw new Error(`${label} 失败（exit ${r.status}${r.error ? `, ${r.error.message}` : ''}）\n${tail}`);
  }
  return r.stdout || '';
}

function syncDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(dst)) if (!KEEP.has(e)) fs.rmSync(path.join(dst, e), { recursive: true, force: true });
  for (const e of fs.readdirSync(src)) if (e !== '.git') fs.cpSync(path.join(src, e), path.join(dst, e), { recursive: true });
}

/** 无骂句纯净版：词级替换脏话词（不删整行），跳过 RULE_DOCS（只处理 .md/.txt，且只在 clean-dir 内） */
const SWEAR_SRC = 'cnm|nmsl|他妈|妈的|煞笔|傻逼|垃圾ai|去死';
const SWEAR = new RegExp(SWEAR_SRC, 'i');
const SWEAR_G = new RegExp(SWEAR_SRC, 'gi');
function scrub(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '.git' && e.name !== 'node_modules') scrub(p); continue; }
    if (!/\.(md|txt)$/i.test(e.name)) continue;
    if (RULE_DOCS.includes(e.name)) continue;
    const t = fs.readFileSync(p, 'utf8');
    if (SWEAR.test(t)) fs.writeFileSync(p, t.replace(SWEAR_G, '***'), 'utf8');
  }
}

export function runReleaseGate(o = {}) {
  const log = o.log ?? ((s) => console.log(s));
  const pubDir = o.pubDir ?? process.env.DSH_PUB_DIR ?? path.resolve(ROOT, '..', 'newtype_github_pub'); const cleanDir = o.cleanDir ?? process.env.DSH_CLEAN_DIR ?? path.resolve(ROOT, '..', 'newtype_clean_release');
  log('① 打包 tools/pack_release.mjs'); run('node', ['tools/pack_release.mjs'], ROOT, 'pack_release');
  if (!fs.existsSync(TAR) || fs.statSync(TAR).size === 0) throw new Error(`打包后找不到 ${TAR}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'newtype-gate-'));
  log(`② 解压到 ${tmp}`); run('tar', ['-xzf', TAR, '-C', tmp], ROOT, 'tar 解压');
  const repoDir = fs.existsSync(path.join(tmp, 'newtype', 'package.json')) ? path.join(tmp, 'newtype') : tmp;
  const v = verifyExtractedRelease(repoDir);
  if (!v.ok) throw new Error(`世界状态强检失败：${v.missing.map((m) => `${m.file}(${m.reason})`).join(', ')}`);
  log('③ 规则文档齐全且非空');
  for (const [cmd, args] of GATES) { const label = `${cmd} ${args.join(' ')}`; log(`④ ${label}`); run(cmd, args, repoDir, label); }
  if (!o.push) { log('✅ 全部门禁通过（未 --push，不同步）'); return { ok: true, extractedDir: tmp, pushed: false }; }
  if (!o.commitMsg) throw new Error('--push 必须同时给 --commit-msg');
  log(`⑤ 同步到 ${pubDir}`); syncDir(repoDir, pubDir);
  run('git', ['add', '-A'], pubDir, 'git add');
  const tracked = run('git', ['ls-files'], pubDir, 'git ls-files').split(/\r?\n/).map((s) => s.trim());
  const lost = RULE_DOCS.filter((f) => !tracked.includes(f));
  if (lost.length) throw new Error(`git ls-files 里缺规则文档：${lost.join(', ')}（被 .gitignore 吞了？）`);
  run('git', ['commit', '--file=-'], pubDir, 'git commit', String(o.commitMsg));
  run('git', ['tag', '-f', 'v1.0.0'], pubDir, 'git tag');
  run('git', ['push', '-f', 'origin', 'main'], pubDir, 'git push main');
  run('git', ['push', '-f', 'origin', 'v1.0.0'], pubDir, 'git push tag');
  log(`⑥ 刷新纯净版 ${cleanDir}`); syncDir(repoDir, cleanDir); scrub(cleanDir);
  return { ok: true, extractedDir: tmp, pushed: true };
}

export function parseArgs(argv) {
  const o = { push: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--push') o.push = true;
    else if (a === '--verify-only') o.push = false;
    else if (a === '--commit-msg') o.commitMsg = argv[++i];
    else if (a === '--pub-dir') o.pubDir = argv[++i];
    else if (a === '--clean-dir') o.cleanDir = argv[++i];
  }
  return o;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { runReleaseGate(parseArgs(process.argv.slice(2))); } catch (e) { console.error(`❌ ${e.message}`); process.exit(1); }
}
