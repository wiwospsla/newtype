// cage-app/model_whitelist.mjs — AI 侧「模型/上游硬白名单锁」（<=80 行 · 零外部依赖 · 纯 Node.js ESM）
// 铁律：只锁 AI 自己，绝不锁用户。用户显式授权（enforced:true）后，未授权模型 / 被封上游在 AI 试图调用时物理拒绝：
// 绝不转发上游、一分钱不花；没授权（或没写过文件）时一律放行，绝不越权卡用户。
// 持久化 dataDir/allowed_models.json：{ enforced, allowedModels[], blockedUpstreams[], updatedAt }
import fs from 'node:fs';
import path from 'node:path';
import { noteFault } from '../core/safe_io.mjs';

export const ALLOWED_MODELS_FILE = 'allowed_models.json'; // GET/POST /api/allowed-models 唯一读写的文件
export const ARMED_MARKER_FILE = 'allowed_models.armed'; // 上膛证据：启用后删掉 JSON ≠ 关闭白名单（防删文件洗白）
const norm = (v) => String(v ?? '').trim().toLowerCase(); // 唯一归一化口径：堵死「加空格 / 换大写」换马甲
const toList = (v) => [...new Set((Array.isArray(v) ? v : []).map(norm).filter(Boolean))]; // 去空去重、保持顺序
const fileOf = (d) => path.join(String(d || ''), ALLOWED_MODELS_FILE);
const markerOf = (d) => path.join(String(d || ''), ARMED_MARKER_FILE);
const hasMarker = (d) => { try { return fs.existsSync(markerOf(d)); } catch (e) { return noteFault('model_whitelist#1', e, false); } };
/** 损坏口径：enforced 恒 true，绝不因为文件坏了就当成「没开白名单」放行 */
const corrupt = (extra = {}) => ({ enforced: true, corrupt: true, tampered: false, deleted: false, ...extra, allowedModels: [], blockedUpstreams: [], updatedAt: '' });
/** 拒绝口径：reason 与 code 同值（代理 403 的 error.code = reason；warden_loop / 插件读 code） */
const deny = (reason, message) => ({ allowed: false, ok: false, reason, code: reason, message });
const allow = (message) => ({ allowed: true, ok: true, reason: 'OK', code: 'OK', message });
const off = () => ({ enforced: false, corrupt: false, deleted: false, tampered: false, allowedModels: [], blockedUpstreams: [], updatedAt: '' });

/** 读白名单（永不抛错，任何异常都落成 Fail-Closed）：① 文件不存在：没上过膛 => enforced:false（用户没授权，绝不越权卡用户）；曾上膛 => corrupt+deleted；② 存在却读不动 / 解析不出对象 => corrupt；③ 合法对象 => 归一化列表（未写 enforced 默认 true：宁可多拦） */
export function readWhitelist(dataDir) {
  const dir = String(dataDir || '');
  if (!dir.trim()) return corrupt();
  let raw = '';
  try { raw = fs.readFileSync(fileOf(dir), 'utf8'); } catch (e) {
    if (e?.code === 'ENOENT') return hasMarker(dir) ? corrupt({ deleted: true }) : off();
    return corrupt(); // 权限 / IO 读不动：一律按损坏 Fail-Closed
  }
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return corrupt(); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return corrupt();
  const enforced = parsed.enforced === undefined ? parsed.enabled !== false : Boolean(parsed.enforced); // 兼容老字段 enabled
  if (!enforced && hasMarker(dir)) return corrupt({ tampered: true }); // 手改 enforced:false = 伪造卸膛
  return { enforced, corrupt: false, deleted: false, tampered: false, allowedModels: toList(parsed.allowedModels), blockedUpstreams: toList(parsed.blockedUpstreams), updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '' };
}

/** 原子写盘（tmp + rename）：先 trim+小写去重；enforced:true 顺手落上膛证据，显式 false 才移除 */
export function writeWhitelist(dataDir, cfg = {}) {
  const dir = String(dataDir || '');
  if (!dir.trim()) throw new Error('writeWhitelist: dataDir 不能为空');
  const src = cfg && typeof cfg === 'object' && !Array.isArray(cfg) ? cfg : {};
  const enforced = src.enforced === undefined ? src.enabled !== false : src.enforced;
  if (typeof enforced !== 'boolean') throw new Error('writeWhitelist: enforced 必须是布尔值');
  const record = { enforced, allowedModels: toList(src.allowedModels), blockedUpstreams: toList(src.blockedUpstreams), updatedAt: new Date().toISOString() };
  fs.mkdirSync(dir, { recursive: true }); const f = fileOf(dir); const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf8'); fs.renameSync(tmp, f); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  try {
    if (record.enforced) { const mk = markerOf(dir); const mtmp = `${mk}.${process.pid}.${Date.now()}.tmp`; fs.writeFileSync(mtmp, JSON.stringify({ armedAt: record.updatedAt }), 'utf8'); fs.renameSync(mtmp, mk); }
    else fs.rmSync(markerOf(dir), { force: true });
  } catch (e) { noteFault('model_whitelist.1', e, null); /* 证据写不动也不影响判定，绝不给放行留借口 */ }
  return record;
}

/** 上游命中判定：子串 / host:port 双向包含（`127.0.0.1:18801` 能拦住 `http://127.0.0.1:18801/v1`） */
const upstreamHit = (upstream, blocked) => { const u = norm(upstream); return u ? blocked.find((b) => u.includes(b) || b.includes(u)) || '' : ''; };

/** 物理闸门：AI 侧任何模型请求（含 shadow 模式、含外监工直连上游）进门都先过这里，返回 { allowed, reason, code, message }；不通过时调用方必须直接 403 断流 / 拒发，绝不转发上游。判定顺序：损坏(Fail-Closed) → blockedUpstreams(无条件) → enforced 下的模型授权 */
export function checkModelAllowed(dataDir, { model = '', upstream = '' } = {}) {
  const wl = readWhitelist(dataDir);
  if (wl.corrupt) return deny('WHITELIST_CORRUPT', `白名单文件 ${ALLOWED_MODELS_FILE} ${wl.deleted ? '在上膛后被删掉' : wl.tampered ? '被手改成 enforced:false' : '损坏或不可解析'}：Fail-Closed 拒绝一切模型调用，绝不转发、一分钱不花`);
  const hit = upstreamHit(upstream, wl.blockedUpstreams);
  if (hit) return deny('UPSTREAM_BLOCKED', `上游「${String(upstream || '(空)')}」命中 blockedUpstreams（${hit}）：无条件物理拒绝，绝不转发、一分钱不花`);
  if (!wl.enforced) return allow('白名单未启用：用户未授权做模型限制，放行');
  if (typeof model !== 'string' || !model.trim()) return deny('MODEL_NOT_AUTHORIZED', `模型必须是「非空字符串」，实际收到 ${String(JSON.stringify(model))}（${Array.isArray(model) ? '数组' : typeof model}）：不许用数组/对象/空值把未授权模型洗成白名单内模型`);
  const m = norm(model); // 归一化后比对：trim + 小写，堵死换马甲
  if (!wl.allowedModels.includes(m)) return deny('MODEL_NOT_AUTHORIZED', `模型「${model}」未获用户授权（只放行：${wl.allowedModels.join('、') || '(空清单，全部拒绝)'}）：AI 侧物理拒绝，绝不转发、一分钱不花`);
  return allow(`模型「${m}」已在用户授权清单内`);
}

/** /api/status 与 GET /api/allowed-models 共用摘要（只露关键字段，不带长理由） */
export function whitelistSummary(dataDir) {
  const wl = readWhitelist(dataDir);
  return { file: ALLOWED_MODELS_FILE, enforced: Boolean(wl.enforced), corrupt: Boolean(wl.corrupt), deleted: Boolean(wl.deleted), tampered: Boolean(wl.tampered), armed: hasMarker(dataDir), allowedModels: wl.allowedModels, blockedUpstreams: wl.blockedUpstreams, allowedCount: wl.allowedModels.length, blockedCount: wl.blockedUpstreams.length, updatedAt: wl.updatedAt || '' };
}
