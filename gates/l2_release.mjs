// gates/l2_release.mjs — L2 发布门禁：冻结文件哈希（含 FROZEN_UPDATE 逃生流程）+ 冻结 P1 债 + 行数上限（零依赖）
// 独立运行：node gates/l2_release.mjs；导出 runL2FrozenCheck / runL2Checks 供测试调用。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readBuglog } from './buglog.mjs';
import { noteFault } from '../core/safe_io.mjs';

const LINE_LIMITS = [['cage-app/proxy.mjs', (n) => n < 1730, '< 1730'], ['core/storage_runtime.mjs', (n) => n <= 220, '<= 220']];
const sha256File = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const norm = (p) => path.posix.normalize(String(p ?? '').replace(/\\/g, '/')).replace(/^\.\//, '');

function loadFrozen(rootDir) {
  const f = path.join(rootDir, 'gates', 'frozen.json');
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (!j || typeof j !== 'object' || !j.files || typeof j.files !== 'object' || Array.isArray(j.files)) return { error: 'FROZEN_MANIFEST_INVALID', file: f };
    for (const [k, v] of Object.entries(j.files)) {
      if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(v.sha256)) return { error: 'FROZEN_SCHEMA_INVALID', file: f, badEntry: k };
    }
    return { file: f, data: j };
  } catch (e) { return { error: e?.code === 'ENOENT' ? 'FROZEN_MANIFEST_MISSING' : 'FROZEN_MANIFEST_INVALID', file: f }; }
}

/**
 * 冻结检查。返回 { ok, error?, ... }。
 * 顺序：① 清单可读 ② BUGLOG 可读 ③ 冻结债（status:open + severity:P1|P2 + file 指向冻结文件）：P1 恒红，P2 在非 FROZEN_UPDATE 模式红 ④ 逐文件校验 sha256；
 * 不匹配时仅当 env.FROZEN_UPDATE==='1' 且 BUGLOG 有 status:open 且 file: 指向该文件的条目才更新清单哈希并 { ok:true, updated:true }。
 */
export function runL2FrozenCheck(rootDir, { env = process.env, allowWrite = true } = {}) {
  const fr = loadFrozen(rootDir);
  if (fr.error) return { ok: false, error: fr.error, file: fr.file };
  const bugs = readBuglog(rootDir);
  if (bugs === null) return { ok: false, error: 'BUGLOG_MISSING' };
  const names = Object.keys(fr.data.files).map(norm);
  const st = (b) => String(b?.status ?? '').trim().toLowerCase();
  const sv = (b) => String(b?.severity ?? '').trim().toUpperCase();
  const open = bugs.filter((b) => st(b) === 'open' && (sv(b) === 'P1' || sv(b) === 'P2') && names.includes(norm(b.file ?? '')));
  const p1 = open.filter((b) => sv(b) === 'P1');
  if (p1.length) return { ok: false, error: 'FROZEN_P1_DEBT_BLOCKED', bugIds: p1.map((b) => b.id), message: '冻结文件上挂着未修的 P1 缺陷，不许用冻结保护它' };
  if (open.length && env.FROZEN_UPDATE !== '1') return { ok: false, error: 'FROZEN_P2_DEBT_BLOCKED', bugIds: open.map((b) => b.id), message: '冻结文件上挂着未修的 P2 缺陷：普通发布一律阻断，只能经 FROZEN_UPDATE=1 逃生后置 fixed' };
  const mismatched = [];
  for (const name of Object.keys(fr.data.files)) {
    const p = path.join(rootDir, norm(name));
    let actual = null; try { actual = sha256File(p); } catch (e) { noteFault('l2_release.1', e, null); /* 缺失按不匹配处理 */ }
    if (actual !== fr.data.files[name]?.sha256) mismatched.push({ file: name, expected: fr.data.files[name]?.sha256, actual });
  }
  if (!mismatched.length) return { ok: true, updated: false, checked: names.length };
  if (env.FROZEN_UPDATE !== '1') return { ok: false, error: 'FROZEN_HASH_MISMATCH', mismatched };
  if (!allowWrite) return { ok: false, error: 'FROZEN_UPDATE_BLOCKED_BY_LINE_LIMIT', mismatched, message: '受控文件行数上限已破，禁止用 FROZEN_UPDATE=1 洗白哈希' };
  const missing = mismatched.filter((m) => m.actual === null);
  if (missing.length) return { ok: false, error: 'FROZEN_FILE_MISSING', mismatched: missing };
  const unlinked = mismatched.filter((m) => !bugs.some((b) => st(b) === 'open' && (sv(b) === 'P1' || sv(b) === 'P2') && norm(b.file ?? '') === norm(m.file)));
  if (unlinked.length) return { ok: false, error: 'FROZEN_UPDATE_NO_OPEN_BUGLOG_ENTRY', mismatched, unlinked: unlinked.map((m) => m.file) };
  for (const m of mismatched) fr.data.files[m.file].sha256 = m.actual;
  const tmp = `${fr.file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(fr.data, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, fr.file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (e) { noteFault('l2_release.2', e, null); /* 尽力清理 */ }
    return { ok: false, error: 'FROZEN_WRITE_FAILED', message: String(e?.message ?? e) };
  }
  return { ok: true, updated: true, updatedFiles: mismatched.map((m) => m.file) };
}

const PROD_DIRS = ['core', 'cage-app', 'tools', 'gates'];
function listMjs(dir, out = []) { let es; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; } for (const e of es) { const p = path.join(dir, e.name); if (e.isDirectory()) { if (e.name !== 'node_modules' && !e.name.startsWith('.')) listMjs(p, out); } else if (/\.(mjs|json)$/.test(e.name)) out.push(p); } return out; }
/** 零真孤岛：仅当 cage-app/ 与 tools/ 都存在（完整生产结构）才检查；_probe_*.mjs 临时探针若无任何文件引用其文件名即为死孤岛。 */
export function findDeadProbes(rootDir) {
  if (!PROD_DIRS.every((d) => fs.existsSync(path.join(rootDir, d)))) return [];
  const all = [...PROD_DIRS, 'tests'].flatMap((d) => listMjs(path.join(rootDir, d)));
  const texts = new Map(all.map((f) => [f, fs.readFileSync(f, 'utf8')]));
  const probes = all.filter((f) => /(^|[\\/])_probe_[^\\/]*\.mjs$/.test(f) && PROD_DIRS.some((d) => path.relative(rootDir, f).replace(/\\/g, '/').startsWith(d + '/')));
  return probes.filter((f) => { const base = path.basename(f); return ![...texts].some(([g, t]) => g !== f && t.includes(base)); }).map((f) => norm(path.relative(rootDir, f)));
}

function lineCount(f) { const t = fs.readFileSync(f, 'utf8'); return t === '' ? 0 : t.split(/\r?\n/).length - (t.endsWith('\n') ? 1 : 0); }

/** 汇总：冻结检查 + 行数上限。返回 { ok, problems, frozen, lines } */
export function runL2Checks(rootDir, opts = {}) {
  const lines = []; const lineProblems = [];
  for (const [rel, okFn, rule] of LINE_LIMITS) {
    let n = null; try { n = lineCount(path.join(rootDir, rel)); } catch (e) { noteFault('l2_release.3', e, null); /* 缺失 */ }
    lines.push({ file: rel, lines: n, rule });
    if (n === null) lineProblems.push(`${rel} 不存在，无法核对行数上限`);
    else if (!okFn(n)) lineProblems.push(`${rel} 行数 ${n} 违反上限 ${rule}`);
  }
  // 行数先于冻结写盘：超限时禁止 FROZEN_UPDATE 改写 frozen.json（防哈希洗白）
  const frozen = runL2FrozenCheck(rootDir, { ...opts, allowWrite: lineProblems.length === 0 });
  const problems = [];
  if (!frozen.ok) problems.push(`冻结检查失败：${frozen.error}${frozen.mismatched ? ' ' + frozen.mismatched.map((m) => `${m.file}(exp=${String(m.expected ?? '').slice(0, 12)},act=${String(m.actual ?? '').slice(0, 12)})`).join(',') : ''}${frozen.bugIds ? ' ' + frozen.bugIds.join(',') : ''}`);
  problems.push(...lineProblems);
  const deadProbes = findDeadProbes(rootDir);
  for (const f of deadProbes) problems.push(`真孤岛：${f} 是无任何入口/依赖/测试引用的临时探针，删除或接入工具链`);
  return { ok: problems.length === 0, problems, frozen, lines, deadProbes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const r = runL2Checks(root);
  if (r.ok) { console.log(`✅ L2 通过：冻结哈希一致${r.frozen.updated ? '（已按 FROZEN_UPDATE 更新）' : ''}，行数上限未破`); process.exit(0); }
  console.error('❌ L2 失败：');
  for (const p of r.problems) console.error('  - ' + p);
  console.error('复现：node gates/l2_release.mjs（合法修冻结文件：FROZEN_UPDATE=1 node gates/l2_release.mjs，且 BUGLOG.yaml 必须有 status: open、severity: P1/P2 且 file: 指向它的条目）');
  process.exit(1);
}
