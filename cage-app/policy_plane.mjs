// cage-app/policy_plane.mjs — 策略平面（零依赖）：五维非补偿性判定 + dry-run/enforce + 决策日志 + 离线仿真
// 非补偿：compass 每一维独立校验 score[d] >= min[d]，任一维不达标即否决，绝不加权平均；未提供的维度跳过（不当 0 分）。
import fs from 'node:fs';
import path from 'node:path';
import { noteFault } from '../core/safe_io.mjs';
import { appendJsonl, writeJsonAtomic } from './plane_bus.mjs';

export const DIMS = ['P', 'C', 'O', 'L', 'I'];
export const MODES = ['dry-run', 'enforce'];
const DEFAULT_POLICY = () => ({
  version: 1, mode: 'dry-run',
  dims: Object.fromEntries(DIMS.map((d) => [d, { min: 0.3 }])),
  models: { allow: [], block: [] },
  quota: { dailyRequests: 0, dailyTokens: 0 },
  routes: [],
});
const norm = (v) => String(v ?? '').trim().toLowerCase();
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** 模型匹配：精确或尾部 * 通配（claude-*） */
const matches = (pat, model) => { const p = norm(pat); const m = norm(model); return p.endsWith('*') ? m.startsWith(p.slice(0, -1)) : p === m; };

/** 合并默认值，容忍任何残缺/脏配置（mode 非法一律回落 dry-run） */
export function normalizePolicy(raw) {
  const base = DEFAULT_POLICY(); const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const dims = {};
  for (const d of DIMS) { const m = num(r.dims?.[d]?.min); dims[d] = { min: m === null ? base.dims[d].min : Math.min(1, Math.max(0, m)) }; }
  const list = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);
  return {
    version: 1, mode: r.mode === 'enforce' ? 'enforce' : 'dry-run', dims,
    models: { allow: list(r.models?.allow), block: list(r.models?.block) },
    quota: { dailyRequests: Math.max(0, Number(r.quota?.dailyRequests) || 0), dailyTokens: Math.max(0, Number(r.quota?.dailyTokens) || 0) },
    routes: Array.isArray(r.routes) ? r.routes : [],
  };
}

/** 纯函数：按给定 policy 判定。返回 { verdict, rule, dims }，无副作用 */
export function evaluatePolicy(policy, { model = '', quota = {}, compass = null } = {}) {
  const dims = {}; let deny = null;
  for (const d of DIMS) {
    const s = num(compass?.[d]);
    if (s === null) { dims[d] = { score: null, min: policy.dims[d].min, ok: true, skipped: true }; continue; }
    const ok = s >= policy.dims[d].min;
    dims[d] = { score: s, min: policy.dims[d].min, ok };
    if (!ok && !deny) deny = `dim.${d}`; // 非补偿：不看其它维，任一维未达标就否决
  }
  if (!deny && policy.models.block.some((p) => matches(p, model))) deny = 'models.block';
  if (!deny && policy.models.allow.length && !policy.models.allow.some((p) => matches(p, model))) deny = 'models.allow';
  if (!deny && policy.quota.dailyRequests > 0) {
    const reqN = Number(quota.requests ?? 0);
    if (!Number.isFinite(reqN) || reqN < 0 || reqN >= policy.quota.dailyRequests) deny = 'quota.dailyRequests';
  }
  if (!deny && policy.quota.dailyTokens > 0) {
    const tokN = Number(quota.tokens ?? 0);
    if (!Number.isFinite(tokN) || tokN < 0 || tokN >= policy.quota.dailyTokens) deny = 'quota.dailyTokens';
  }
  return { verdict: deny ? 'deny' : 'allow', rule: deny || 'ok', dims };
}

export function createPolicyPlane({ dataDir, bus = null, writeQueue = null } = {}) {
  const policyFile = path.join(String(dataDir || ''), 'policy.json');
  const logFile = path.join(String(dataDir || ''), 'decision_log.jsonl');
  function loadPolicy() {
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(policyFile, 'utf8')); } catch (e) { noteFault(`policy_plane.load:${policyFile}`, e, null); } // 缺文件(ENOENT)不算故障，按默认 dry-run
    return normalizePolicy(raw);
  }
  function setMode(mode) {
    if (!MODES.includes(mode)) return { ok: false, error: 'invalid_mode', allowed: MODES };
    const next = { ...loadPolicy(), mode };
    const ok = writeJsonAtomic(policyFile, next);
    bus?.emit({ plane: 'policy', kind: 'mode_changed', data: { mode } });
    return ok ? { ok: true, mode } : { ok: false, error: 'write_failed' };
  }
  function decide({ traceId = '', model = '', upstream = '', quota = {}, compass = null, evalScore = null, legacyVerdict = null } = {}) {
    const policy = loadPolicy();
    const r = evaluatePolicy(policy, { model, quota, compass });
    const diverged = legacyVerdict != null && legacyVerdict !== r.verdict;
    const out = { verdict: r.verdict, rule: r.rule, mode: policy.mode, dims: r.dims, diverged };
    appendJsonl(logFile, { ts: new Date().toISOString(), traceId, model, upstream, mode: out.mode, verdict: out.verdict, rule: out.rule, dims: out.dims, evalScore, legacyVerdict, diverged }, writeQueue);
    bus?.emit({ plane: 'policy', kind: 'decision', traceId, subject: { model, upstream }, data: { verdict: out.verdict, rule: out.rule, mode: out.mode, diverged } });
    return out;
  }
  /** 纯离线仿真：不写盘不发事件。sampleLogs 每条 { model, quota?, compass?, verdict? }，verdict 缺省视为 allow（旧结果） */
  function simulate(candidatePolicy, sampleLogs = []) {
    const policy = normalizePolicy(candidatePolicy);
    const changes = []; let allow = 0; let deny = 0;
    for (const [i, s] of (Array.isArray(sampleLogs) ? sampleLogs : []).entries()) {
      const r = evaluatePolicy(policy, { model: s?.model, quota: s?.quota || {}, compass: s?.compass || null });
      if (r.verdict === 'allow') allow += 1; else deny += 1;
      const before = s?.verdict === 'deny' ? 'deny' : 'allow';
      if (before !== r.verdict) changes.push({ index: i, model: s?.model || '', before, after: r.verdict, rule: r.rule });
    }
    return { total: allow + deny, allow, deny, diffCount: changes.length, changes: changes.slice(0, 100) };
  }
  return { loadPolicy, setMode, decide, simulate, policyFile, logFile };
}
