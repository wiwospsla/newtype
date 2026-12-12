// cage-app/model_health_engine.mjs — 模型测速 · 按网自由切模型 · 模型参数与缓存体检（零依赖，纯 Node 内置；测速 fetch 可注入，单测不发真网请求）
import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic, noteFault } from '../core/safe_io.mjs';

const STORE = 'active_model_choice.json';
const MAX_CANDIDATES = 20;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const httpUrl = (u) => { try { const p = new URL(String(u)).protocol; return p === 'http:' || p === 'https:'; } catch (e) { return noteFault('model_health.url', e, false); } };
const pub = (c) => ({ id: String(c.id ?? c.model ?? ''), model: String(c.model ?? c.id ?? ''), upstream: String(c.upstream ?? ''), protocol: c.protocol === 'anthropic' ? 'anthropic' : 'openai' }); // 绝不带出 apiKey

async function probeOne(c, timeoutMs, fetchImpl) {
  const base = pub(c); const t0 = Date.now(); const out = { ...base, connectHeaderMs: null, ttftMs: null, latencyKind: 'probe_header', totalMs: null, httpStatus: null, ok: false, error: null };
  if (!httpUrl(base.upstream)) return { ...out, error: '上游地址不是合法的 http/https 地址' };
  const headers = base.protocol === 'anthropic' ? { 'x-api-key': c.apiKey || '', 'anthropic-version': '2023-06-01' } : (c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : {});
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(base.upstream.replace(/\/+$/, '') + '/models', { method: 'GET', headers, signal: ctl.signal });
    out.connectHeaderMs = Date.now() - t0; out.ttftMs = out.connectHeaderMs; out.httpStatus = res.status; let bodyErr = null;
    try { await res.text(); } catch (e) { bodyErr = e; noteFault('model_health.body', e, null); }
    out.totalMs = Date.now() - t0; out.ok = res.status >= 200 && res.status < 300 && !bodyErr;
    if (res.status < 200 || res.status >= 300) out.error = `上游返回 HTTP ${res.status}`; else if (bodyErr) out.error = `读取响应体失败：${String(bodyErr?.message ?? bodyErr)}`;
  } catch (e) { out.totalMs = Date.now() - t0; out.error = ctl.signal.aborted ? `超过 ${timeoutMs}ms 没有响应` : String(e?.message ?? e); } finally { clearTimeout(timer); }
  return out;
}

/** 并发测速：健康优先，再按首字节延迟升序。 */
export async function speedTestModels({ candidates = [], timeoutMs = 5000, fetchImpl = globalThis.fetch } = {}) {
  const list = (Array.isArray(candidates) ? candidates : []).filter(isObj).slice(0, MAX_CANDIDATES);
  const results = await Promise.all(list.map((c) => probeOne(c, timeoutMs, fetchImpl)));
  results.sort((a, b) => (Number(b.ok) - Number(a.ok)) || ((a.connectHeaderMs ?? Infinity) - (b.connectHeaderMs ?? Infinity)));
  return { ok: true, testedAt: new Date().toISOString(), fastestHealthy: results.find((r) => r.ok) ?? null, results };
}

const storeFile = (dataDir) => path.join(dataDir, STORE);
function readStore(dataDir) { // 文件不存在 → null；存在但损坏 → 'CORRUPT'
  const f = storeFile(dataDir); if (!fs.existsSync(f)) return null;
  try { const v = JSON.parse(fs.readFileSync(f, 'utf8')); return isObj(v) ? v : 'CORRUPT'; } catch (e) { return noteFault('model_health.store', e, 'CORRUPT'); }
}
/** 只读查询当前激活模型。 */
export function getActiveModelChoice(dataDir) {
  if (!dataDir) return { ok: true, active: null };
  const v = readStore(dataDir); if (v === 'CORRUPT') return { ok: false, error: 'CORRUPT_MODEL_CHOICE_STORE' };
  return { ok: true, active: v };
}

/** 按网速自动选或手动自由切；传 dataDir 时原子落盘，已有文件损坏则 fail-closed 不覆盖。 */
export async function selectModelByNetwork({ candidates = [], strategy = 'fastest', preferredModel = '', dataDir = null, timeoutMs = 5000, fetchImpl = globalThis.fetch } = {}) {
  if (dataDir && readStore(dataDir) === 'CORRUPT') return { ok: false, error: 'CORRUPT_MODEL_CHOICE_STORE' };
  const list = (Array.isArray(candidates) ? candidates : []).filter(isObj).slice(0, MAX_CANDIDATES); const want = String(preferredModel ?? '').trim();
  const find = () => list.find((c) => c.id === want || c.model === want); let chosen = null; let degraded = false; let speed = null; let reason = '';
  if (strategy === 'manual') {
    if (!want) return { ok: false, error: 'NO_MODEL_SELECTED' };
    chosen = find() ?? { id: want, model: want }; reason = '你手动指定了该模型';
  } else {
    if (!list.length) return { ok: false, error: 'NO_CANDIDATES' };
    speed = await speedTestModels({ candidates: list, timeoutMs, fetchImpl });
    if (speed.fastestHealthy) { chosen = list.find((c) => c.id === speed.fastestHealthy.id && c.model === speed.fastestHealthy.model) ?? list[0]; reason = `当前网络下 ${speed.fastestHealthy.model} 探测响应头最快（${speed.fastestHealthy.connectHeaderMs}ms）`; }
    else { return { ok: false, degraded: true, error: 'ALL_CANDIDATES_UNHEALTHY', persisted: false, speed, reason: '所有候选上游都没通，已保留原激活模型，不覆盖磁盘选择' }; }
  }
  const active = { ...pub(chosen), strategy: strategy === 'manual' ? 'manual' : 'fastest', degraded, reason, switchedAt: new Date().toISOString() };
  let persisted = false;
  if (dataDir) { try { fs.mkdirSync(dataDir, { recursive: true }); writeJsonAtomic(storeFile(dataDir), active); persisted = true; } catch (e) { return { ok: false, error: 'MODEL_CHOICE_WRITE_FAILED', detail: String(e?.message ?? e) }; } }
  return { ok: true, active, degraded, persisted, ...(speed ? { speed } : {}) };
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const textLen = (sys) => (typeof sys === 'string' ? sys.length : Array.isArray(sys) ? sys.reduce((n, b) => n + (typeof b?.text === 'string' ? b.text.length : 0), 0) : 0);
function cacheRefs(p, withTools = true) { // 按出现顺序收集带 cache_control 的块；withTools=false 用于修复，tools 永不被改
  const refs = []; const add = (b) => { if (isObj(b) && 'cache_control' in b) refs.push(b); };
  if (Array.isArray(p.system)) p.system.forEach(add); if (withTools && Array.isArray(p.tools)) p.tools.forEach(add);
  if (Array.isArray(p.messages)) for (const m of p.messages) if (Array.isArray(m?.content)) m.content.forEach(add);
  return refs;
}

/** 体检模型请求参数与缓存配置；全部人话中文，autoFixedPayload 是深拷贝后的安全修正版。 */
export function diagnoseModelParams(payload = {}, { protocol = 'auto', model = '' } = {}) {
  const src = isObj(payload) ? payload : {}; const fix = structuredClone(src); const issues = [];
  const mdl = typeof src.model === 'string' && src.model.trim() ? src.model.trim() : String(model ?? '').trim();
  const proto = protocol === 'anthropic' || protocol === 'openai' ? protocol : (/claude/i.test(mdl) || 'anthropic_version' in src || 'system' in src ? 'anthropic' : 'openai');
  const add = (level, code, title, detail, fixText) => issues.push({ level, code, title, detail, fix: fixText });
  let cacheStatus = 'not_applicable';
  // ④ 基础合法性
  if (!mdl) add('error', 'MODEL_REQUIRED', '没填模型名', 'model 为空或不是字符串，上游会直接拒绝。', '填写要调用的模型名，例如 gpt-4o 或 claude-sonnet-5-5。');
  if (!Array.isArray(src.messages) || !src.messages.length) add('error', 'MESSAGES_REQUIRED', '没有对话内容', 'messages 为空或不是数组，上游会返回 400。', '至少放一条 {"role":"user","content":"…"}。');
  if (src.stop !== undefined) {
    const stops = Array.isArray(src.stop) ? src.stop : [src.stop]; const uniq = [...new Set(stops)];
    if (uniq.length !== stops.length || stops.length > 4) { add('warning', 'STOP_INVALID', '停止词有重复或超过 4 个', 'stop 最多 4 个且不应重复。', '已去重并只保留前 4 个。'); fix.stop = uniq.slice(0, 4); }
  }
  // ② 采样与模型兼容
  const t = num(src.temperature); const hi = proto === 'anthropic' ? 1 : 2;
  if (t !== null && (t < 0 || t > hi)) { add('error', 'TEMPERATURE_OUT_OF_RANGE', '温度超出范围', `${proto === 'anthropic' ? 'Anthropic' : 'OpenAI'} 的 temperature 必须在 0 到 ${hi} 之间，现在是 ${t}。`, `已压到 ${t < 0 ? 0 : hi}。`); fix.temperature = t < 0 ? 0 : hi; }
  if (t !== null && t !== 1 && num(src.top_p) !== null && src.top_p !== 1) { add('warning', 'DUAL_SAMPLING_CONFLICT', '温度和 top_p 同时调了', '官方不建议同时改 temperature 和 top_p，两者叠加效果难预测。', '已保留温度，去掉 top_p。'); delete fix.top_p; }
  if (mdl === 'claude-sonnet-5-5' && t !== null && t !== 1) { add('error', 'MODEL_DISALLOWS_TEMPERATURE', '这个模型不接受自定义温度', 'claude-sonnet-5-5 带非默认 temperature 已知会返回 400。', '已去掉 temperature，用模型默认值。'); delete fix.temperature; }
  // ③ Token 与流式
  const mt = num(src.max_tokens);
  if (proto === 'anthropic' && (mt === null || mt <= 0)) { add('error', 'ANTHROPIC_MAX_TOKENS_REQUIRED', '缺少 max_tokens', 'Anthropic 接口必须带大于 0 的 max_tokens。', '已补上 1024，可按需调大。'); fix.max_tokens = 1024; }
  else if (mt !== null && mt > 0 && mt < 64) { add('warning', 'MAX_TOKENS_TOO_SMALL', 'max_tokens 太小', `只有 ${mt}，回答很容易被截断。`, '已调到 64。'); fix.max_tokens = 64; }
  else if (mt !== null && mt > 128000) { add('warning', 'MAX_TOKENS_TOO_LARGE', 'max_tokens 太大', `${mt} 超过常见模型上限 128000，会被拒绝或白占额度。`, '已降到 128000。'); fix.max_tokens = 128000; }
  if (src.stream_options !== undefined && src.stream !== true) { add('error', 'STREAM_OPTIONS_WITHOUT_STREAM', '带了流式选项却没开流式', 'stream_options 只能和 "stream": true 一起用，否则返回 400。', '已去掉 stream_options（要流式请把 stream 设为 true）。'); delete fix.stream_options; }
  // ① 缓存配置
  if (proto === 'anthropic') {
    const refs = cacheRefs(src); cacheStatus = refs.length ? 'configured' : 'missing'; const fixRefs = cacheRefs(fix, false); const toolRefs = Array.isArray(src.tools) ? src.tools.filter((b) => isObj(b) && 'cache_control' in b).length : 0;
    if (refs.length > 4) { add('error', 'ANTHROPIC_CACHE_BREAKPOINTS_EXCEEDED', '缓存断点超过 4 个', `请求里有 ${refs.length} 个 cache_control，API 硬上限是 4 个。`, `已只在 system/messages 里保留最靠后的断点，多余的去掉；tools 里的 ${toolRefs} 个断点原样保留不动，如仍超限请自行精简 tools 的 cache_control。`); fixRefs.slice(0, Math.max(0, refs.length - 4)).slice(0, fixRefs.length).forEach((b) => { delete b.cache_control; }); cacheStatus = 'invalid'; }
    if (refs.some((b) => !isObj(b.cache_control) || b.cache_control.type !== 'ephemeral')) { add('error', 'INVALID_CACHE_CONTROL_TYPE', '缓存类型不对', 'cache_control.type 目前只支持 "ephemeral"。', '已把 system/messages 里的改成 {"type":"ephemeral"}；tools 里的不改，请自行修正。'); fixRefs.forEach((b) => { if (isObj(b) && 'cache_control' in b) b.cache_control = { type: 'ephemeral' }; }); cacheStatus = 'invalid'; }
    if (!refs.length && textLen(src.system) > 2000) {
      add('warning', 'CACHE_OPPORTUNITY_MISSED', '长系统提示没开缓存', `系统提示约 ${textLen(src.system)} 字，每次都重新计费。开启 ephemeral 缓存能明显省钱提速。`, '已在系统提示末尾加上 cache_control（ephemeral）。');
      if (typeof fix.system === 'string') fix.system = [{ type: 'text', text: fix.system, cache_control: { type: 'ephemeral' } }]; else if (Array.isArray(fix.system) && fix.system.length) fix.system[fix.system.length - 1].cache_control = { type: 'ephemeral' };
    }
  } else if ('prompt_cache_key' in src) {
    const k = src.prompt_cache_key; cacheStatus = 'configured';
    if (typeof k !== 'string' || k.length > 128) { add('error', 'PROMPT_CACHE_KEY_INVALID', 'prompt_cache_key 不合规', 'prompt_cache_key 必须是不超过 128 个字符的字符串。', typeof k === 'string' ? '已截断到 128 个字符。' : '已去掉该字段。'); if (typeof k === 'string') fix.prompt_cache_key = k.slice(0, 128); else delete fix.prompt_cache_key; cacheStatus = 'invalid'; }
    const odd = ['cache_control', 'cache', 'cache_key'].filter((f) => f in src);
    if (odd.length) { add('warning', 'NONSTANDARD_CACHE_FIELD', '混用了非标准缓存字段', `OpenAI 协议用 prompt_cache_key 控制缓存，${odd.join('、')} 不是标准字段，可能被拒绝。`, '已去掉这些字段。'); odd.forEach((f) => { delete fix[f]; }); }
  }
  const count = (l) => issues.filter((i) => i.level === l).length; const errors = count('error');
  return { ok: true, healthy: errors === 0, protocol: proto, model: mdl, summary: { errors, warnings: count('warning'), infos: count('info'), cacheStatus }, issues, autoFixedPayload: fix };
}
