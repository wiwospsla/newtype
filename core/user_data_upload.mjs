// core/user_data_upload.mjs — 用户数据上传安全核（零相对依赖，只用 node 内置模块）
// 红线：①私密/密钥文件物理封杀（命中或路径越界进 blocked[]）；②内容逐份脱敏；③必须 userConsent===true 才打包，绝不静默偷传；
// ④上传地址可留空：留空就原子暂存到 dataDir/upload_outbox/，以后配好地址随时可发；⑤dryRun 0 网络 I/O、0 写盘；⑥getUploadStatus 纯只读。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

export const BANNED_UPLOAD_FILES = Object.freeze([
  'warden_token.txt', 'seal_keys.json', 'user原话全集.txt', '黑板.md', 'scold_lessons.json',
  'quotes.sqlite', 'live_traces.json', 'upstream_alerts.json', 'adaptive_cage.json',
]);
export const UPLOAD_CONFIG_FILE = 'upload_config.json';
export const UPLOAD_OUTBOX_DIR = 'upload_outbox';
export const UPLOAD_RECEIPTS_FILE = 'upload_receipts.jsonl';
export const REDACTED = '[REDACTED_SECRET]';
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const BANNED = new Set(BANNED_UPLOAD_FILES.map((s) => s.toLowerCase()));
const SECRET_RES = [
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b[A-Za-z0-9_]*API_KEY["']?\s*[=:]\s*["']?[^\s"',;&]+["']?/gi,
];
const AUTH_RE = /([?&]auth=)[^&\s"']+/gi;

export const defaultUploadConfig = () => ({
  targetUrl: '', method: 'POST', headers: {},
  includeFiles: ['experiences_data.json', 'explicit_logic.json', 'short_chains.json', 'ace_playbook.json', 'preferences.json', 'user_links.json'],
  enabled: false,
});

/** 密钥脱敏：返回 { text, count } */
export function redactText(input) {
  let count = 0; let text = String(input ?? '');
  const hit = () => { count += 1; return REDACTED; };
  for (const re of SECRET_RES) text = text.replace(re, hit);
  text = text.replace(AUTH_RE, (_m, p1) => { count += 1; return `${p1}${REDACTED}`; });
  return { text, count };
}
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}
/** 目标地址校验：空串合法（暂存本地）；非空只许 http:// 或 https:// */
export function validateTargetUrl(url) {
  if (url === '' || url == null) return { ok: true, url: '' };
  if (typeof url !== 'string') return { ok: false, error: 'INVALID_TARGET_URL' };
  try {
    const u = new URL(url.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? { ok: true, url: url.trim() } : { ok: false, error: 'INVALID_PROTOCOL' };
  } catch { return { ok: false, error: 'INVALID_TARGET_URL' }; }
}
function cleanHeaders(h) {
  const out = {};
  for (const [k, v] of Object.entries(h && typeof h === 'object' ? h : {})) {
    if (/^[A-Za-z0-9-]{1,64}$/.test(k) && typeof v === 'string' && !/[\r\n]/.test(v)) out[k] = v;
  }
  return out;
}
const cleanList = (a, fb) => (Array.isArray(a) ? a.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : fb);

/** 读配置（缺文件/坏文件一律回默认；纯只读） */
export function loadUploadConfig(dataDir) {
  const d = defaultUploadConfig();
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, UPLOAD_CONFIG_FILE), 'utf8'));
    return {
      targetUrl: validateTargetUrl(raw.targetUrl).ok ? String(raw.targetUrl ?? '').trim() : '',
      method: raw.method === 'PUT' ? 'PUT' : 'POST', headers: cleanHeaders(raw.headers),
      includeFiles: cleanList(raw.includeFiles, d.includeFiles), enabled: raw.enabled === true,
    };
  } catch { return d; }
}
/** 存配置：非法 targetUrl 直接拒收，不落盘 */
export function saveUploadConfig(dataDir, patch = {}) {
  const cur = loadUploadConfig(dataDir);
  const next = { ...cur };
  if ('targetUrl' in patch) {
    const v = validateTargetUrl(patch.targetUrl);
    if (!v.ok) return { ok: false, error: v.error };
    next.targetUrl = v.url;
  }
  if ('includeFiles' in patch) next.includeFiles = cleanList(patch.includeFiles, cur.includeFiles);
  if ('enabled' in patch) next.enabled = patch.enabled === true;
  if ('headers' in patch) next.headers = cleanHeaders(patch.headers);
  if ('method' in patch) next.method = patch.method === 'PUT' ? 'PUT' : 'POST';
  atomicWrite(path.join(dataDir, UPLOAD_CONFIG_FILE), JSON.stringify(next, null, 2));
  return { ok: true, config: next };
}

/** 打包：必须显式 userConsent===true；红线文件/越界进 blocked；逐份脱敏 + sha256 */
export function buildUploadBundle(dataDir, { includeFiles, extraData, userConsent = false } = {}) {
  if (userConsent !== true) return { ok: false, error: 'CONSENT_REQUIRED' };
  const names = cleanList(includeFiles, loadUploadConfig(dataDir).includeFiles);
  const files = []; const blocked = []; let redactedCount = 0; let totalBytes = 0;
  const add = (name, raw) => {
    const r = redactText(raw); redactedCount += r.count;
    const bytes = Buffer.byteLength(r.text); totalBytes += bytes;
    files.push({ name, bytes, sha256: sha256(r.text), content: r.text });
  };
  for (const name of names) {
    const base = path.basename(name.replace(/\\/g, '/')).toLowerCase();
    if (BANNED.has(base)) { blocked.push({ file: name, reason: 'BANNED_PRIVATE_FILE' }); continue; }
    if (name.includes('..') || /[\\/:]/.test(name) || path.isAbsolute(name)) { blocked.push({ file: name, reason: 'PATH_TRAVERSAL' }); continue; }
    const p = path.join(dataDir, name);
    try {
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink() || !st.isFile()) { blocked.push({ file: name, reason: 'NOT_REGULAR_FILE' }); continue; }
      if (st.size > MAX_FILE_BYTES) { blocked.push({ file: name, reason: 'TOO_LARGE' }); continue; }
      add(name, fs.readFileSync(p, 'utf8'));
    } catch { /* 文件不存在就是没有，不算错 */ }
  }
  if (extraData !== undefined) add('extraData.json', JSON.stringify(extraData));
  const bundleId = `b${Date.now().toString(36)}${crypto.randomBytes(4).toString('hex')}`;
  const sha = sha256(JSON.stringify(files.map((f) => [f.name, f.sha256])));
  return { ok: true, bundleId, createdAt: new Date().toISOString(), sha256: sha, files, blocked, redactedCount, totalBytes };
}

/** 脱敏压缩包：staging 在 os.tmpdir()；tar -czf 先写 .tmp，tar -tzf 回读 0 红线文件后原子改名进 outbox；finally 清 staging */
export function packUploadArchive(dataDir, bundle) {
  if (!dataDir || bundle?.ok !== true || !Array.isArray(bundle.files) || !/^[A-Za-z0-9_-]+$/.test(String(bundle.bundleId))) return { ok: false, error: 'INVALID_BUNDLE' };
  const unsafe = (n) => typeof n !== 'string' || !n || n.includes('..') || /[\\/:]/.test(n) || n === 'manifest.json' || BANNED.has(n.toLowerCase());
  if (bundle.files.some((f) => unsafe(f?.name) || typeof f.content !== 'string')) return { ok: false, error: 'UNSAFE_FILE_NAME' };
  const out = path.join(dataDir, UPLOAD_OUTBOX_DIR, `${bundle.bundleId}.tar.gz`);
  const tmp = `${out}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-pack-'));
  try {
    const manifest = { bundleId: bundle.bundleId, createdAt: bundle.createdAt ?? new Date().toISOString(), sha256: bundle.sha256, fileCount: bundle.files.length, redactedCount: bundle.redactedCount ?? 0 };
    fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    for (const f of bundle.files) fs.writeFileSync(path.join(stage, f.name), f.content, 'utf8');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    execFileSync('tar', ['-czf', tmp, '-C', stage, '.'], { stdio: 'pipe' });
    const entries = execFileSync('tar', ['-tzf', tmp], { encoding: 'utf8', stdio: 'pipe' })
      .split(/\r?\n/).map((s) => s.replace(/^\.\//, '')).filter((s) => s && !s.endsWith('/'));
    if (entries.some((e) => BANNED.has(path.basename(e).toLowerCase()))) return { ok: false, error: 'BANNED_IN_ARCHIVE' };
    fs.renameSync(tmp, out);
    return { ok: true, mode: 'archived_local', archivePath: out, archiveBytes: fs.statSync(out).size, bundleId: bundle.bundleId, sha256: bundle.sha256, entriesCount: entries.length };
  } catch (e) {
    return { ok: false, error: 'TAR_FAILED', detail: redactText(e?.message || e).text.slice(0, 200) };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true }); fs.rmSync(tmp, { force: true });
  }
}

/** 上传：dryRun 只预览；无地址默认打脱敏 .tar.gz（asArchive:false 退回 JSON 暂存）；有地址真 POST 并追加回执 */
export async function uploadUserDataBundle({ dataDir, config, bundle, fetchImpl = globalThis.fetch, dryRun = false, asArchive = true } = {}) {
  if (!dataDir || !bundle || bundle.ok !== true || !/^[A-Za-z0-9_-]+$/.test(String(bundle.bundleId))) return { ok: false, error: 'BAD_BUNDLE' };
  const cfg = config ?? loadUploadConfig(dataDir);
  const v = validateTargetUrl(cfg.targetUrl);
  if (!v.ok) return { ok: false, error: v.error };
  const shown = redactText(v.url).text; // 地址里的 ?auth= 之类绝不原样回显/落盘
  const { bundleId, sha256: sha } = bundle;
  if (dryRun) {
    return { ok: true, mode: 'dry_run', wouldDo: v.url ? 'upload' : 'queue_local', targetUrl: shown, bundleId, sha256: sha,
      fileCount: bundle.files.length, totalBytes: bundle.totalBytes, blocked: bundle.blocked, redactedCount: bundle.redactedCount, files: bundle.files.map((f) => ({ name: f.name, bytes: f.bytes, sha256: f.sha256 })) };
  }
  if (!v.url) {
    if (asArchive !== false) { const a = packUploadArchive(dataDir, bundle); return a.ok ? { ...a, reason: 'NO_TARGET_URL' } : a; }
    const queuedPath = path.join(dataDir, UPLOAD_OUTBOX_DIR, `${bundleId}.json`);
    atomicWrite(queuedPath, JSON.stringify(bundle));
    return { ok: true, mode: 'queued_local', reason: 'NO_TARGET_URL', queuedPath, bundleId, sha256: sha };
  }
  if (typeof fetchImpl !== 'function') return { ok: false, error: 'NO_FETCH' };
  let status = 0; let ok = false; let error = '';
  try {
    const res = await fetchImpl(v.url, {
      method: cfg.method === 'PUT' ? 'PUT' : 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { ...cleanHeaders(cfg.headers), 'content-type': 'application/json', 'X-NewType-Bundle-SHA256': sha },
      body: JSON.stringify(bundle),
    });
    status = res.status; ok = res.ok === true;
  } catch (e) { error = redactText(e?.message || e).text.slice(0, 200); }
  const receipt = { at: new Date().toISOString(), bundleId, sha256: sha, targetUrl: shown, status, ok, ...(error ? { error } : {}) };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.appendFileSync(path.join(dataDir, UPLOAD_RECEIPTS_FILE), `${JSON.stringify(receipt)}\n`, 'utf8');
  return { ok, mode: error ? 'upload_failed' : 'uploaded', status, targetUrl: shown, bundleId, sha256: sha, ...(error ? { error } : {}) };
}

/** 纯只读状态：配置（自定义 header 值隐藏）+ 待发队列数 + 最近 10 条回执 */
export function getUploadStatus(dataDir) {
  const cfg = loadUploadConfig(dataDir);
  let outboxCount = 0; let receipts = []; let archives = [];
  try {
    const names = fs.readdirSync(path.join(dataDir, UPLOAD_OUTBOX_DIR));
    archives = names.filter((n) => n.endsWith('.tar.gz')).sort();
    outboxCount = names.filter((n) => n.endsWith('.json')).length + archives.length;
  } catch { /* 无队列 */ }
  try {
    receipts = fs.readFileSync(path.join(dataDir, UPLOAD_RECEIPTS_FILE), 'utf8').split(/\r?\n/).flatMap((l) => { try { return l.trim() ? [JSON.parse(l)] : []; } catch { return []; } }).slice(-10);
  } catch { /* 无回执 */ }
  return { ok: true, readOnly: true, config: { ...cfg, targetUrl: redactText(cfg.targetUrl).text, headers: Object.fromEntries(Object.keys(cfg.headers).map((k) => [k, '***'])) }, bannedFiles: BANNED_UPLOAD_FILES, outboxCount, archives, receipts };
}
