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
export const REDACTED_PII = '[REDACTED_PII]';
export const REDACTED_PATH = '[REDACTED_PATH]';
// 顺序有意义：邮箱先于手机号，避免 13812345678@qq.com 先被抹成 [..]@qq.com 而漏掉域名
const PII_RES = [/(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, /(?<!\d)\d{17}[\dXx](?!\d)/g, /(?<!\d)1[3-9]\d{9}(?!\d)/g];
const PATH_RE = /(?:[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s'"]+|\/(?:Users|home)\/[^/\s'"]+)/g;
/** 三层分层上传：层越高越靠近工作区结构，调用方显式选层 */
export const UPLOAD_TIERS = Object.freeze({
  tier1_metrics: Object.freeze(['tool_telemetry.json']),
  tier2_experiences: Object.freeze(['experiences_data.json', 'explicit_logic.json', 'short_chains.json', 'ace_playbook.json', 'abstraction_flywheel.json']),
  tier3_workspace_meta: Object.freeze(['preferences.json', 'user_links.json', 'world_atlas.json', 'self_evolution_archive.json']),
});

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
  text = text.replace(PATH_RE, () => { count += 1; return REDACTED_PATH; });
  for (const re of PII_RES) text = text.replace(re, () => { count += 1; return REDACTED_PII; });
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
    } catch (_err) { void _err; /* 文件不存在就是没有，不算错 */ }
  }
  if (extraData !== undefined) add('extraData.json', JSON.stringify(extraData));
  const bundleId = `b${Date.now().toString(36)}${crypto.randomBytes(4).toString('hex')}`;
  const sha = sha256(JSON.stringify(files.map((f) => [f.name, f.sha256])));
  return { ok: true, bundleId, createdAt: new Date().toISOString(), sha256: sha, files, blocked, redactedCount, totalBytes };
}

const unsafeName = (n) => typeof n !== 'string' || !n || n.includes('..') || /[\\/:]/.test(n) || n === 'manifest.json' || BANNED.has(n.toLowerCase());

/** 分层打包：至少 1 个合法层才放行；层内文件合并去重后走 buildUploadBundle（同样的红线/脱敏/consent），结果附 tiers */
export function buildTieredUploadBundle(dataDir, { tiers = ['tier1_metrics', 'tier2_experiences'], extraData, userConsent = false } = {}) {
  const valid = [...new Set(Array.isArray(tiers) ? tiers.filter((t) => typeof t === 'string' && Object.hasOwn(UPLOAD_TIERS, t)) : [])];
  if (!valid.length) return { ok: false, error: 'INVALID_TIERS' };
  const r = buildUploadBundle(dataDir, { includeFiles: [...new Set(valid.flatMap((t) => UPLOAD_TIERS[t]))], extraData, userConsent });
  if (!r.ok) return r;
  if (!valid.includes('tier1_metrics')) return { ...r, tiers: valid };
  const red = redactText(JSON.stringify(buildMaintenanceDigest(dataDir), null, 2)); // 含 tier1 自动附维护摘要，整份再脱敏
  const file = { name: MAINTENANCE_DIGEST_FILE, bytes: Buffer.byteLength(red.text), sha256: sha256(red.text), content: red.text }; const files = [...r.files, file];
  return { ...r, files, tiers: valid, redactedCount: r.redactedCount + red.count, totalBytes: r.totalBytes + file.bytes, sha256: sha256(JSON.stringify(files.map((f) => [f.name, f.sha256]))) };
}
export const MAINTENANCE_DIGEST_FILE = 'maintenance_digest.json';
const META_KEYS = ['FormalProof', 'ProbabilisticHeuristic', 'NonlinearDynamic', 'TacitEmbodied', 'ValueNormative'];
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v); const arr = (v) => (Array.isArray(v) ? v : []);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
/** 只读读 JSON：缺文件 => missing；坏 JSON => corrupt（都记进 digest.sources，不吞）；其他 I/O 错误原样抛 */
function readState(dir, name) {
  let raw;
  try { raw = fs.readFileSync(path.join(dir, name), 'utf8'); } catch (e) { if (e?.code === 'ENOENT') return { state: 'missing', data: null }; throw e; }
  try { return { state: 'ok', data: JSON.parse(raw.replace(/^\uFEFF/, '')) }; } catch { return { state: 'corrupt', data: null }; }
}
/** 维护者一眼看懂的诊断摘要：纯只读不写盘；所有文本过 redactText；缺/坏文件写进 sources 而不是装没事 */
export function buildMaintenanceDigest(dataDir) {
  const R = (s) => redactText(s).text;
  const S = { tel: readState(dataDir, 'tool_telemetry.json'), bank: readState(dataDir, 'attention_bank.json'), fw: readState(dataDir, 'abstraction_flywheel.json'), ev: readState(dataDir, 'self_evolution_archive.json') };
  const highFailTools = Object.entries(isRec(S.tel.data) ? S.tel.data : {}).map(([name, s]) => ({ name: R(name), calls: num(s?.calls), fails: num(s?.fails) }))
    .filter((t) => t.calls >= 2 && t.fails / t.calls >= 0.25).map((t) => ({ ...t, failRate: Math.round((t.fails / t.calls) * 1000) / 1000 }))
    .sort((a, b) => b.failRate - a.failRate || b.calls - a.calls || a.name.localeCompare(b.name));
  const bd = isRec(S.bank.data) ? S.bank.data : {};
  const items = [...Object.entries(isRec(bd.items) ? bd.items : {}), ...Object.entries(isRec(bd.archived) ? bd.archived : {})].filter(([, v]) => isRec(v));
  const provenLiftCount = items.filter(([, v]) => v.causalGrade === 'PROVEN_LIFT').length;
  const pollutantIds = items.filter(([, v]) => v.causalGrade === 'POLLUTANT').map(([k]) => R(k));
  const ed = isRec(S.ev.data) ? S.ev.data : {};
  const entries = arr(ed.entries).filter(isRec); const hist = arr(ed.strategyHistory).filter(isRec);
  const rank = (e) => (e.passed ? 1e9 : 0) + num(e.score); const best = entries.reduce((m, e) => (m === null || rank(e) > rank(m) ? e : m), null);
  const evolutionHealth = { committed: hist.filter((h) => h.verdict === 'COMMITTED').length, rejected: hist.filter((h) => h.verdict !== 'COMMITTED').length, bestScore: best ? num(best.score) : null, nichesCount: new Set(entries.map((e) => String(e.niche ?? 'default'))).size };
  const cases = arr(isRec(S.fw.data) ? S.fw.data.l1Cases : []).filter(isRec);
  const metaTypeCoverage = Object.fromEntries(META_KEYS.map((k) => [k, cases.filter((c) => (c.metaType ?? 'ProbabilisticHeuristic') === k).length])); const metaTypeGaps = META_KEYS.filter((k) => metaTypeCoverage[k] === 0);
  const sources = Object.fromEntries(Object.entries({ 'tool_telemetry.json': S.tel, 'attention_bank.json': S.bank, 'abstraction_flywheel.json': S.fw, 'self_evolution_archive.json': S.ev }).map(([k, v]) => [k, v.state]));
  const bad = Object.entries(sources).filter(([, s]) => s === 'corrupt').map(([k]) => k);
  const acts = [
    ...(pollutantIds.length ? [`隔离/删除 ${pollutantIds.length} 条污染经验（净增益为负，会拖低通过率）：${pollutantIds.slice(0, 3).join('、')}`] : []),
    ...highFailTools.slice(0, 2).map((t) => `先查工具 ${t.name}：失败率 ${Math.round(t.failRate * 100)}%（${t.fails}/${t.calls} 次失败）`),
    ...(bad.length ? [`修复已损坏的数据文件：${bad.join('、')}`] : []),
    ...(S.bank.state === 'ok' && provenLiftCount === 0 ? ['注意力账本里还没有任何被证明有净增益的经验：先跑带 lift 记录的真任务'] : []),
    ...(evolutionHealth.rejected > evolutionHealth.committed ? [`自迭代拒收(${evolutionHealth.rejected})多于采纳(${evolutionHealth.committed})：检查改造补丁是否缺证据或退化`] : []),
    ...(S.fw.state === 'ok' && metaTypeGaps.length ? [`经验飞轮元类型空白：${metaTypeGaps.join('、')}，补对应类型的案例`] : []),
    ...Object.entries(sources).filter(([, s]) => s === 'missing').slice(0, 1).map(([k]) => `还没有 ${k}：先跑一轮真任务让它产生数据`),
  ].map(R).slice(0, 5);
  return { ok: true, readOnly: true, generatedAt: new Date().toISOString(), sources, highFailTools, provenLiftCount, pollutantCount: pollutantIds.length, evolutionHealth, metaTypeCoverage, metaTypeGaps, topMaintenanceActions: acts };
}

const CRC_T = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xFFFFFFFF; for (const x of b) c = CRC_T[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
/** 纯 Node Buffer 的 Store 模式 ZIP 写入器（CRC32 + Local Header + Central Directory + EOCD）：零依赖、不调系统 tar，Linux/macOS/Windows 产物字节一致 */
export function buildZipBuffer(entries) {
  const parts = []; const cen = []; let off = 0;
  for (const { name, data } of entries) {
    const n = Buffer.from(name, 'utf8'); const d = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'); const crc = crc32(d);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(0x0800, 6); l.writeUInt16LE(0x21, 12); // flag 0x0800=UTF-8 名；固定 1980-01-01 保证可复现
    l.writeUInt32LE(crc, 14); l.writeUInt32LE(d.length, 18); l.writeUInt32LE(d.length, 22); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(0x21, 14);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    parts.push(l, n, d); cen.push(c, n); off += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(cen); const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0);
  e.writeUInt16LE(entries.length, 8); e.writeUInt16LE(entries.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, e]);
}

/** 标准 .zip：安全校验同 packUploadArchive；纯 JS buildZipBuffer 在内存组包（不落 staging、不调 tar）；写盘前清单 0 红线，写盘后回验 PK 魔数 + 大小 > 0 再原子改名 */
export function packUploadZip(dataDir, bundle, { outZipPath } = {}) {
  if (!dataDir || bundle?.ok !== true || !Array.isArray(bundle.files) || !/^[A-Za-z0-9_-]+$/.test(String(bundle.bundleId))) return { ok: false, error: 'INVALID_BUNDLE' };
  if (bundle.files.some((f) => unsafeName(f?.name) || typeof f.content !== 'string')) return { ok: false, error: 'UNSAFE_FILE_NAME' };
  if (outZipPath !== undefined && (typeof outZipPath !== 'string' || !/\.zip$/i.test(outZipPath) || BANNED.has(path.basename(outZipPath).toLowerCase()))) return { ok: false, error: 'INVALID_OUT_PATH' };
  const out = outZipPath ? path.resolve(outZipPath) : path.join(dataDir, UPLOAD_OUTBOX_DIR, `${bundle.bundleId}.zip`);
  const tmp = `${out}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp.zip`;
  try {
    const manifest = { bundleId: bundle.bundleId, createdAt: bundle.createdAt ?? new Date().toISOString(), sha256: bundle.sha256, fileCount: bundle.files.length, redactedCount: bundle.redactedCount ?? 0, tiers: bundle.tiers ?? [] };
    const entries = [{ name: 'manifest.json', data: JSON.stringify(manifest, null, 2) }, ...bundle.files.map((f) => ({ name: f.name, data: f.content }))];
    if (entries.some((e) => BANNED.has(path.basename(e.name).toLowerCase()))) return { ok: false, error: 'BANNED_IN_ARCHIVE' };
    const dir = path.dirname(out); if (dir && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, buildZipBuffer(entries));
    const head = Buffer.alloc(2); const fd = fs.openSync(tmp, 'r'); try { fs.readSync(fd, head, 0, 2, 0); } finally { fs.closeSync(fd); }
    if (head.toString('latin1') !== 'PK' || fs.statSync(tmp).size <= 0) return { ok: false, error: 'ZIP_INVALID' };
    fs.renameSync(tmp, out);
    return { ok: true, mode: 'zipped_local', archivePath: out, archiveBytes: fs.statSync(out).size, bundleId: bundle.bundleId, sha256: bundle.sha256, entriesCount: entries.length };
  } catch (e) {
    return { ok: false, error: 'ZIP_FAILED', detail: redactText(e?.message || e).text.slice(0, 200) };
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** 脱敏压缩包：staging 在 os.tmpdir()；tar -czf 先写 .tmp，tar -tzf 回读 0 红线文件后原子改名进 outbox；finally 清 staging */
export function packUploadArchive(dataDir, bundle) {
  if (!dataDir || bundle?.ok !== true || !Array.isArray(bundle.files) || !/^[A-Za-z0-9_-]+$/.test(String(bundle.bundleId))) return { ok: false, error: 'INVALID_BUNDLE' };
  if (bundle.files.some((f) => unsafeName(f?.name) || typeof f.content !== 'string')) return { ok: false, error: 'UNSAFE_FILE_NAME' };
  const out = path.join(dataDir, UPLOAD_OUTBOX_DIR, `${bundle.bundleId}.tar.gz`);
  const tmp = `${out}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-pack-'));
  try {
    const manifest = { bundleId: bundle.bundleId, createdAt: bundle.createdAt ?? new Date().toISOString(), sha256: bundle.sha256, fileCount: bundle.files.length, redactedCount: bundle.redactedCount ?? 0 };
    fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    for (const f of bundle.files) fs.writeFileSync(path.join(stage, f.name), f.content, 'utf8');
    const dir = path.dirname(out); if (dir && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    // cwd + 相对文件名：GNU tar（Git-bash）会把 C:\... 当成 host:path 远程路径而失败
    const tarOpt = { cwd: dir, stdio: 'pipe' }; const tmpName = path.basename(tmp);
    execFileSync('tar', ['-czf', tmpName, '-C', stage, '.'], tarOpt);
    const entries = execFileSync('tar', ['-tzf', tmpName], { ...tarOpt, encoding: 'utf8' })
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
export async function uploadUserDataBundle({ dataDir, config, bundle, fetchImpl = globalThis.fetch, dryRun = false, asArchive = true, format = 'tar.gz' } = {}) {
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
    if (asArchive !== false) { const a = format === 'zip' ? packUploadZip(dataDir, bundle) : packUploadArchive(dataDir, bundle); return a.ok ? { ...a, reason: 'NO_TARGET_URL' } : a; }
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
    archives = names.filter((n) => n.endsWith('.tar.gz') || (n.endsWith('.zip') && !n.endsWith('.tmp.zip'))).sort();
    outboxCount = names.filter((n) => n.endsWith('.json')).length + archives.length;
  } catch (_err) { void _err; /* 无队列 */ }
  try {
    receipts = fs.readFileSync(path.join(dataDir, UPLOAD_RECEIPTS_FILE), 'utf8').split(/\r?\n/).flatMap((l) => { try { return l.trim() ? [JSON.parse(l)] : []; } catch { return []; } }).slice(-10);
  } catch (_err) { void _err; /* 无回执 */ }
  return { ok: true, readOnly: true, config: { ...cfg, targetUrl: redactText(cfg.targetUrl).text, headers: Object.fromEntries(Object.keys(cfg.headers).map((k) => [k, '***'])) }, bannedFiles: BANNED_UPLOAD_FILES, outboxCount, archives, receipts };
}
