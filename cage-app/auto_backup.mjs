// cage-app/auto_backup.mjs — 真·后台定时复制备份（零外部依赖 · 纯 Node.js ESM）
// 3-2-1-1-0 硬化（对齐 Restic / Borg / 「Validating Backup Integrity for Recovery」）：
// ① 内容级脱敏：明文口令文件一字节不进备份，文本里混进的密钥一律换成 [REDACTED_SECRET] 并记 redactedCount；
// ② 原子暂存发布：先写 .staging-backup-*，逐文件回读重算 sha256 与 manifest 自验 100% 通过才 rename 成 backup-*；
// ③ 绝不删好留坏：清理前先验真，keepMax 只数「验真通过的完整备份」，最后一份完整有效备份永不删；
// ④ 独立验真 + 防篡改恢复 + 可选 AES-256-GCM 静态加密（scrypt 独立 salt/iv/authTag），磁盘零明文可读。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { noteFault } from '../core/safe_io.mjs';

/** 核心资产：dataDir 下的治理数据；PARENT_ASSETS 是上级目录里的用户原话全集 */
export const CORE_ASSETS = ['experiences_data.json', 'scold_lessons.json', 'thought_circuits.json', 'evolved_guards.json', 'custom_rules.json', 'adaptive_cage.json', 'allowed_models.json', 'warden_runs.json', 'latest_report.md'];
export const PARENT_ASSETS = ['user原话全集.txt'];
export const SECRET_ASSETS = ['warden_token.txt']; // ★ 绝不复制：口令泄漏 = 囚犯自己就能解锁整个笼子
const MANIFEST_FILE = 'manifest.json';
const REDACTED = '[REDACTED_SECRET]';
export const PASSPHRASE_ENV = 'CAGE_BACKUP_PASSPHRASE';
/** 密钥特征表：sk- / Bearer / cage_warden= / *_API_KEY= / ?auth= 全在文本级拦死 */
export const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{12,}/g,
  /Bearer\s+[A-Za-z0-9._-]{12,}/g,
  /cage_warden=[0-9a-f]{16,}/g,
  /(?:LMUAI|WUYING|CODEKEY|DEEPSEEK|OPENAI|ANTHROPIC)_API_KEY\s*[:=]\s*\S+/g,
  /\?auth=[0-9a-f]{16,}/g,
];
let seq = 0; // 同一毫秒内多次快照也要有序可排（目录名即创建顺序，清理按名字排就够）
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const stampOf = (d) => d.toISOString().replace(/[-:.TZ]/g, '').slice(0, 17); // YYYYMMDDHHMMSSmmm
const encName = (file) => `${file}.enc`;
const resolvePass = (passphrase) => passphrase ?? process.env[PASSPHRASE_ENV] ?? null;
/** 内容级密钥脱敏：把混进日志/原话的明文密钥换成 [REDACTED_SECRET]，返回 { text, count }（零明文外泄） */
export function redactSecrets(text) {
  let out = String(text ?? ''); let count = 0;
  for (const re of SECRET_PATTERNS) out = out.replace(re, () => { count += 1; return REDACTED; });
  return { text: out, count };
}
/** AES-256-GCM 静态加密：独立 salt(16)|iv(12)|ciphertext|authTag(16)，磁盘上零明文密钥字节 */
function encryptBuf(buf, pass) {
  const salt = crypto.randomBytes(16); const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', crypto.scryptSync(pass, salt, 32), iv);
  const body = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([salt, iv, body, c.getAuthTag()]);
}
function decryptBuf(packed, pass) {
  const d = crypto.createDecipheriv('aes-256-gcm', crypto.scryptSync(pass, packed.subarray(0, 16), 32), packed.subarray(16, 28));
  d.setAuthTag(packed.subarray(packed.length - 16));
  return Buffer.concat([d.update(packed.subarray(28, packed.length - 16)), d.final()]); // 口令错/被篡改在这抛错，绝不返回脏数据
}
function readManifest(dir) { try { return JSON.parse(fs.readFileSync(path.join(dir, MANIFEST_FILE), 'utf8')); } catch (e) { return noteFault('auto_backup#1', e, null); } }
/** 备份清单（最旧在前，名字排序 = 创建顺序）：只读 manifest 摘要，坏备份当空，绝不让一个坏备份拖垮接口 */
export function listBackups(backupRoot) {
  try {
    return fs.readdirSync(backupRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^backup-/.test(d.name)).map((d) => d.name).sort()
      .map((name) => {
        const full = path.join(backupRoot, name); const m = readManifest(full) || {};
        const files = Array.isArray(m.files) ? m.files : [];
        return { name, path: full, at: String(m.backupAt || ''), files: files.length, encrypted: m.encrypted === true, redactedCount: Number(m.redactedCount) || 0, bytes: files.reduce((n, f) => n + (Number(f.bytes) || 0), 0) };
      });
  } catch (e) { return noteFault('auto_backup#2', e, []); }
}
/**
 * 独立验真（防篡改）：逐文件读取（加密先解密）重算 sha256 与 manifest 比对。
 * 返回 { ok, verifiedFiles, tampered, missing, encrypted }；任何篡改/缺失/解密失败一律 ok:false。
 */
export function verifyBackupSnapshot(backupDir, { passphrase } = {}) {
  const dir = path.resolve(String(backupDir || '')); const pass = resolvePass(passphrase); const m = readManifest(dir);
  const res = { ok: false, verifiedFiles: 0, tampered: [], missing: [], encrypted: false, checkedFiles: 0 };
  if (!m || !Array.isArray(m.files)) { res.error = 'MANIFEST_MISSING_OR_INVALID'; return res; }
  res.encrypted = m.encrypted === true || m.files.some((f) => f.encrypted === true); res.checkedFiles = m.files.length;
  for (const f of m.files) {
    const file = String(f?.file || '');
    if (!file || file !== path.basename(file) || file === MANIFEST_FILE) { res.tampered.push(file); continue; } // 防路径穿越
    let buf = null;
    try { buf = fs.readFileSync(path.join(dir, f.encrypted === true ? encName(file) : file)); } catch { res.missing.push(file); continue; }
    if (f.encrypted === true) {
      if (!pass) { res.tampered.push(file); continue; } // 加密备份没给口令：绝不当成验真通过
      try { buf = decryptBuf(buf, pass); } catch { res.tampered.push(file); continue; } // 口令错 / 字节被改
    }
    if (sha256(buf) !== String(f.sha256) || buf.length !== Number(f.bytes)) res.tampered.push(file); else res.verifiedFiles += 1;
  }
  res.ok = res.tampered.length === 0 && res.missing.length === 0 && res.verifiedFiles === m.files.length;
  if (!res.ok) res.error = !pass && res.encrypted ? 'PASSPHRASE_REQUIRED' : (res.missing.length ? 'BACKUP_FILES_MISSING' : 'BACKUP_TAMPERED');
  return res;
}
/** 防篡改恢复：先独立验真，任何 tampered/missing 直接拒绝（BACKUP_INTEGRITY_FAILED）；通过后原子还原到 targetDir */
export function restoreBackupSnapshot(backupDir, targetDir, { passphrase } = {}) {
  const src = path.resolve(String(backupDir || '')); const dst = path.resolve(String(targetDir || '')); const pass = resolvePass(passphrase);
  const v = verifyBackupSnapshot(src, { passphrase: pass });
  if (!v.ok) return { ok: false, error: 'BACKUP_INTEGRITY_FAILED', tampered: v.tampered, missing: v.missing, verifyError: v.error };
  const m = readManifest(src); const stamp = `${stampOf(new Date())}-${String((seq += 1)).padStart(4, '0')}`;
  const staging = path.join(path.dirname(dst), `.staging-restore-${stamp}`); const written = [];
  try {
    fs.mkdirSync(staging, { recursive: true });
    for (const f of m.files) {
      const file = String(f.file);
      if (!file || file !== path.basename(file) || file === MANIFEST_FILE) throw new Error(`UNSAFE_MANIFEST_ENTRY: ${file}`);
      const packed = fs.readFileSync(path.join(src, f.encrypted === true ? encName(file) : file));
      fs.writeFileSync(path.join(staging, file), f.encrypted === true ? decryptBuf(packed, pass) : packed);
      written.push(file);
    }
    fs.copyFileSync(path.join(src, MANIFEST_FILE), path.join(staging, MANIFEST_FILE)); // 清单一起还原，事后可复验出处
    let old = '';
    if (fs.existsSync(dst)) { old = `${dst}.old-${stamp}`; fs.renameSync(dst, old); }
    try { fs.renameSync(staging, dst); } catch (e) { if (old) fs.renameSync(old, dst); throw e; } // 原子换目录：换不动就把旧的放回去
    if (old) fs.rmSync(old, { recursive: true, force: true });
  } catch (e) {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch (e) { noteFault('auto_backup:staging_cleanup', e, null); /* 暂存清不掉也不许盖住真实错误 */ }
    return { ok: false, error: 'RESTORE_FAILED', message: String(e?.message || e), tampered: [], missing: [] };
  }
  return { ok: true, targetDir: dst, restoredFiles: written, restoredCount: written.length, verifiedFiles: v.verifiedFiles, encrypted: v.encrypted };
}
/** 老备份清理：keepMax 只数「验真通过的完整备份」，损坏备份先清，最后一份完整有效备份永不删 */
export function pruneOld(backupRoot, keepMax, { passphrase } = {}) {
  const root = path.resolve(String(backupRoot || '')); const pass = resolvePass(passphrase);
  const keep = Math.max(1, Math.floor(Number(keepMax) || 10)); const all = listBackups(root);
  const valid = all.filter((b) => verifyBackupSnapshot(b.path, { passphrase: pass }).ok);
  if (valid.length === 0) return []; // 一份完整有效的都没有：宁可一份不删，也绝不删好留坏
  const keepNames = new Set(valid.slice(-keep).map((b) => b.name));
  const drop = all.filter((b) => !keepNames.has(b.name));
  for (const b of drop) { try { fs.rmSync(b.path, { recursive: true, force: true }); } catch (e) { noteFault('auto_backup:prune_old', e, null); /* 删不动就留着：清理失败绝不许把已经做成的快照判失败 */ } }
  return drop.filter((b) => !fs.existsSync(b.path)).map((b) => b.name); // 只报真的删掉了的
}
/**
 * 做一次真快照：核心资产拷到 .staging-backup-*（文本先脱敏、口令文件永不进），写 manifest.json，
 * 逐文件回读自验 100% 通过才 rename 成正式 backup-*；中途报错清掉暂存，绝不留半截坏备份污染备份目录。
 */
export function runBackupSnapshot(dataDir, { backupRoot, keepMax = 10, passphrase } = {}) {
  if (!dataDir) throw new Error('runBackupSnapshot: 缺少 dataDir');
  const dir = path.resolve(String(dataDir)); const root = path.resolve(String(backupRoot || path.join(dir, 'backups')));
  const pass = resolvePass(passphrase); const at = new Date(); const keep = Math.max(1, Math.floor(Number(keepMax) || 10));
  const tag = `${stampOf(at)}-${String((seq += 1)).padStart(4, '0')}`; const name = `backup-${tag}`;
  const target = path.join(root, name); const staging = path.join(root, `.staging-backup-${tag}`);
  const files = []; const missing = []; const skippedSecrets = []; let redactedCount = 0;
  try {
    fs.mkdirSync(staging, { recursive: true });
    const copyOne = (src, label) => {
      const file = path.basename(src);
      if (SECRET_ASSETS.includes(file)) { skippedSecrets.push(label); return; } // ★ 明文口令绝不进备份
      let raw = null;
      try { raw = fs.readFileSync(src); } catch { missing.push(label); return; }
      let buf = raw; let redacted = 0; const text = raw.toString('utf8');
      if (Buffer.from(text, 'utf8').equals(raw)) { // 纯 UTF-8 文本才做内容级脱敏，二进制原样复制
        const r = redactSecrets(text);
        if (r.count > 0) { buf = Buffer.from(r.text, 'utf8'); redacted = r.count; redactedCount += r.count; }
      }
      fs.writeFileSync(path.join(staging, pass ? encName(file) : file), pass ? encryptBuf(buf, pass) : buf); // 传口令 → 磁盘只有密文
      files.push({ file, label, source: redactSecrets(src).text, bytes: buf.length, sha256: sha256(buf), redacted, encrypted: Boolean(pass), stored: pass ? encName(file) : file });
    };
    for (const f of CORE_ASSETS) copyOne(path.join(dir, f), f);
    for (const f of PARENT_ASSETS) copyOne(path.join(path.dirname(dir), f), f);
    copyOne(path.join(dir, SECRET_ASSETS[0]), SECRET_ASSETS[0]); // 显式过一遍口令闸：命中即被挡下并留痕
    const manifest = { schemaVersion: 2, backupAt: at.toISOString(), backupName: name, dataDir: redactSecrets(dir).text, keepMax: keep, excludedSecrets: SECRET_ASSETS, encrypted: Boolean(pass), redactedCount, files, missing, skippedSecrets };
    fs.writeFileSync(path.join(staging, MANIFEST_FILE), JSON.stringify(manifest, null, 2), 'utf8');
    const selfCheck = verifyBackupSnapshot(staging, { passphrase: pass }); // 自验：逐文件回读重算 sha256 比对 manifest
    if (!selfCheck.ok) throw new Error(`STAGING_VERIFY_FAILED: ${selfCheck.error} tampered=${selfCheck.tampered.join(',')} missing=${selfCheck.missing.join(',')}`);
    if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(staging, target); // ★ 100% 验真通过才发布：绝不提前占坑，也不留半截目录
    const pruned = pruneOld(root, keep, { passphrase: pass });
    return { ok: true, name, backupAt: manifest.backupAt, backupDir: target, backupRoot: root, files, missing, skippedSecrets, redactedCount, encrypted: Boolean(pass), selfVerified: selfCheck.verifiedFiles, pruned, backupsCount: listBackups(root).length };
  } catch (e) {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch (e) { noteFault('auto_backup:staging_cleanup', e, null); /* 暂存清不掉也不许盖住真实错误 */ }
    throw e;
  }
}
/** 后台定时备份：启动立即快照一次，之后每 intervalMs 自动快照；stop() 后 runNow() 只回 scheduler_stopped，绝不再落盘 */
export function startBackupScheduler(dataDir, { backupRoot, intervalMs = 300000, keepMax = 10, onError, passphrase } = {}) {
  if (!dataDir) throw new Error('startBackupScheduler: 缺少 dataDir');
  const root = path.resolve(String(backupRoot || path.join(path.resolve(String(dataDir)), 'backups')));
  const every = Math.max(20, Number(intervalMs) || 300000); // 兜底下限 20ms：intervalMs 传 0 不许退化成死循环式刷盘
  const keep = Math.max(1, Math.floor(Number(keepMax) || 10)); const st = { runs: 0, lastBackupAt: '', lastBackupDir: '', lastError: '' };
  let stopped = false;
  const runNow = () => {
    if (stopped) return { ok: false, error: 'scheduler_stopped' }; // stop() 之后绝不再落盘
    try {
      const r = runBackupSnapshot(dataDir, { backupRoot: root, keepMax: keep, passphrase });
      st.runs += 1; st.lastBackupAt = r.backupAt; st.lastBackupDir = r.backupDir; st.lastError = '';
      return r;
    } catch (e) {
      st.lastError = String(e?.message || e); // 备份失败绝不静默：lastError 直接吐给 /api/backups
      if (typeof onError === 'function') { try { onError(e); } catch (e2) { noteFault('auto_backup:onError_cb', e2, null); /* 回调自己炸不许影响定时器 */ } }
      return { ok: false, error: st.lastError };
    }
  };
  runNow(); // 启动立即做一次快照（绝不等第一个周期到了才第一次备份）
  const timer = setInterval(() => { if (!stopped) runNow(); }, every); timer.unref?.();
  const stop = () => { stopped = true; clearInterval(timer); };
  return { stop, runNow, backupRoot: root, intervalMs: every, isStopped: () => stopped, listBackups: () => listBackups(root), stats: () => ({ backupsCount: listBackups(root).length, lastBackupAt: st.lastBackupAt, lastBackupDir: st.lastBackupDir, lastError: st.lastError, runs: st.runs, stopped, backupRoot: root, intervalMs: every, keepMax: keep }) };
}
