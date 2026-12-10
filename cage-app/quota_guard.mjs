// cage-app/quota_guard.mjs — 纯「请求次数 / Token 用量」配额熔断（零外部依赖 · 纯 Node.js ESM）
// 铁律：① 全文件只数「请求次数」与「Token 用量」这两种计数，不含任何与钱有关的字段（本模块只做次数与令牌量的加法）；
// ② 上限 100% 由用户自设：dataDir/quota_config.json = { dailyMaxRequests: 0, dailyMaxTokens: 0 }，0 = 当日不限制；
// ③ 配额文件没长出来 / 半截 JSON / 被手改坏了，一律当「今日 0 用量」并允许放行，绝不让统计文件把网关拖死；
// ④ 只做加法不做覆盖：先写临时文件再 rename 原子替换，绝不因为并发或断电写出半截统计。
import fs from 'node:fs';
import path from 'node:path';
import { noteFault, writeJsonAtomic } from '../core/safe_io.mjs';

export const QUOTA_CONFIG_FILE = 'quota_config.json';
export const QUOTA_USAGE_FILE = 'quota_usage.json';
export const DAILY_QUOTA_EXCEEDED = 'DAILY_QUOTA_EXCEEDED';
const KEEP_DAYS = 60; // 只留最近 60 天按日统计：够对账，又不会让统计文件无限涨
const pad2 = (n) => String(n).padStart(2, '0');
const n0 = (v) => Math.max(0, Math.floor(Number(v) || 0));
/** 当日日期键 YYYY-MM-DD（按本机时区算「今天」，不用 UTC，免得晚上 8 点被算成明天） */
export const todayKey = (nowMs = Date.now()) => { const d = new Date(nowMs); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const emptyCounters = () => ({ requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 });
function readJsonSafe(file) {
  try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); return d && typeof d === 'object' ? d : null; } catch (e) { return noteFault('quota_guard#1', e, null); }
}
/** 读一天的原始统计（按模型）：坏文件一律当空，绝不让它把网关拖死 */
function dayMapOf(dataDir, day) {
  const all = readJsonSafe(path.join(dataDir, QUOTA_USAGE_FILE));
  const days = all && all.days && typeof all.days === 'object' ? all.days : {};
  const today = days[day] && typeof days[day] === 'object' ? days[day] : {};
  return { all, days, today };
}
const countersOf = (c) => {
  const promptTokens = n0(c?.promptTokens);
  const completionTokens = n0(c?.completionTokens);
  const totalTokens = n0(c?.totalTokens) || promptTokens + completionTokens;
  return { requests: n0(c?.requests), promptTokens, completionTokens, totalTokens };
};

/** 只读配额视图：{ config, day, usage(当日合计), byModel(当日按模型), limited, 两个文件名 } —— 纯次数与令牌量，不含任何与钱有关的字段 */
export function readQuota(dataDir) {
  const cfg = readJsonSafe(path.join(dataDir, QUOTA_CONFIG_FILE)) || {};
  const config = { dailyMaxRequests: n0(cfg.dailyMaxRequests), dailyMaxTokens: n0(cfg.dailyMaxTokens) };
  const day = todayKey();
  const { today } = dayMapOf(dataDir, day);
  const usage = emptyCounters();
  const byModel = {};
  for (const [model, raw] of Object.entries(today)) {
    if (!raw || typeof raw !== 'object') continue;
    const one = countersOf(raw);
    byModel[model] = one;
    for (const k of Object.keys(usage)) usage[k] += one[k];
  }
  return { config, day, usage, byModel, limited: config.dailyMaxRequests > 0 || config.dailyMaxTokens > 0, configFile: QUOTA_CONFIG_FILE, usageFile: QUOTA_USAGE_FILE };
}

/** 写配额上限：只认「每日最多多少次请求 / 每日最多多少 Token」，0 = 不限制（负数/乱码一律按 0 收敛，绝不凭空限制用户） */
export function writeQuota(dataDir, cfg = {}) {
  const config = { dailyMaxRequests: n0(cfg?.dailyMaxRequests), dailyMaxTokens: n0(cfg?.dailyMaxTokens) };
  writeJsonAtomic(path.join(dataDir, QUOTA_CONFIG_FILE), config);
  return { config, file: QUOTA_CONFIG_FILE };
}

/** 转发前校验：今日请求数或今日 Token 用量一旦达到用户自设上限（>=，第 N+1 次就不许再打上游），一律返回 DAILY_QUOTA_EXCEEDED */
export function checkQuotaAllowed(dataDir) {
  const q = readQuota(dataDir);
  const maxReq = q.config.dailyMaxRequests;
  const maxTok = q.config.dailyMaxTokens;
  const overReq = maxReq > 0 && q.usage.requests >= maxReq;
  const overTok = maxTok > 0 && q.usage.totalTokens >= maxTok;
  if (!overReq && !overTok) return { allowed: true, day: q.day, usage: q.usage, config: q.config };
  return {
    allowed: false, reason: DAILY_QUOTA_EXCEEDED, day: q.day, usage: q.usage, config: q.config,
    message: overReq
      ? `今日请求数 ${q.usage.requests} 已达到你设的每日上限 ${maxReq} 次：熔断不再转发上游`
      : `今日 Token 用量 ${q.usage.totalTokens} 已达到你设的每日上限 ${maxTok}：熔断不再转发上游`,
  };
}

/** 原子「校验 + 预留」：同步函数内串行完成 读-判-写（Node 单线程下不会被同进程并发打断），放行时立即记一次用量，防并发超发；超限不写 */
export function checkAndReserveQuota(dataDir, opts = {}) {
  const r = checkQuotaAllowed(dataDir);
  if (!r.allowed) return r;
  recordQuotaUsage(dataDir, opts);
  const q = readQuota(dataDir);
  return { ...r, usage: q.usage, reserved: true };
}

/** 记一次真实用量：按「今天 + 模型」累加 requests / promptTokens / completionTokens / totalTokens（只加不改，超 60 天自动丢最老一天） */
export function recordQuotaUsage(dataDir, { model = '', promptTokens = 0, completionTokens = 0, totalTokens = 0 } = {}) {
  const prompt = n0(promptTokens);
  const completion = n0(completionTokens);
  const total = n0(totalTokens) || prompt + completion;
  const key = String(model || 'unknown').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80) || 'unknown';
  const day = todayKey();
  const { days, today } = dayMapOf(dataDir, day);
  const prev = countersOf(today[key]);
  today[key] = { requests: prev.requests + 1, promptTokens: prev.promptTokens + prompt, completionTokens: prev.completionTokens + completion, totalTokens: prev.totalTokens + total };
  days[day] = today;
  const keep = Object.keys(days).sort().slice(-KEEP_DAYS);
  writeJsonAtomic(path.join(dataDir, QUOTA_USAGE_FILE), { version: 1, days: Object.fromEntries(keep.map((d) => [d, days[d]])) });
  return readQuota(dataDir);
}
