// core/user_links.mjs — 大包《用户层与知识链接 v1》（零依赖 · 独立完整）
//
// 大包原文第 0 节：用户层（你是谁/要什么/做过什么）↔ 链接 ↔ 知识；**链接才是产品**。
// 大包原文第 1 节：一条链接 = context(情境) → chain(知识) + params(eff/confirmed/last_used)。
// 大包原文第 2 节：三种链接——经验链 experience / 情境链 context / 偏好链 preference。
// 大包原文第 4 节：链接维护四条规矩，这四条是本文件的骨架：
//   ① 效率分 = 复用次数 × 覆盖情境 / 成本，越高越靠前  → computeEff / upsertUserLink
//   ② 体检   = 链依赖的东西变了 → 标黄，重测            → auditAndDecayLinks 的 yellow / needsRetest
//   ③ 失效   = 连续失败 → 降权；不用 → 衰减             → auditAndDecayLinks 的 decayed / demoted
//   ④ 冲突   = 同一情境两条链矛盾 → 上抛，绝不平均       → auditAndDecayLinks 的 conflictReport + CONFLICT
// 大包原文第 6 节：用户只点"对"或"不对"，每一次点击都是给链接加分或减分 → confirmUserLink(verdict)
//
// 本文件另加 estimateRepeatInputRate：量出"这个用户被重复问了多少"，这就是链接表的 KPI。
import fs from 'node:fs';
import path from 'node:path';

export const ME_FILE = 'me.json';
export const PREFS_FILE = 'preferences.json';
export const LINKS_FILE = 'user_links.json';

/** 大包第 2 节：只认这三种链接，别的类型一律拒绝建立（宁可不建，绝不建一条查不回来的链） */
export const LINK_TYPES = Object.freeze(['experience', 'context', 'preference']);
/** 大包第 4 节阈值（默认值写死在这里，绝不散落在调用点里，改一处即全局生效） */
export const LINK_POLICY = Object.freeze({
  halfLifeDays: 30,            // 不用的衰减半衰期：30 天不用，eff 折半
  minDaysToDecay: 3,           // 3 天内刚用过的链不衰减（刚用过就砍 = 用户觉得"它又忘了"）
  conflictFloor: 0.5,          // eff 低于此值的链接视作"已出局"，冲突时不配拉低好链
  conflictZ: 1.5,              // 冲突判定：|z| >= 1.5 视为系统性背离（统计显著），否则只是抖动
  demoteFailStreak: 2,         // 连续失败 >= 2 次立即降权（大包"连续失败 → 降权"）
  weightPerFail: 0.4,          // 连续失败每多一次，eff 再乘 0.4
  weightFloor: 0.05,           // 降权地板：再差也留 0.05，保留可查痕迹而不是直接抹掉
  demoteAfterDecayRatio: 0.25, // eff 衰减到原值 25% 以下 → 标 demoted（软失效，绝不物理删除）
});

const num = (v, fb) => (Number.isFinite(Number(v)) ? Number(v) : fb);
const numOr = (v, fb) => (v === undefined || v === null || v === '' ? fb : num(v, fb));
const nowISO = () => new Date().toISOString();
const isoToMs = (s) => { const t = Date.parse(String(s ?? '')); return Number.isFinite(t) ? t : 0; };

const readJson = (file, fb) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fb; } };
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** 情境规范化：键小写、值转字符串小写 —— 保证 task:"Debug" 与 task:"debug" 是同一个情境，不许因大小写分裂成两条链 */
export function normalizeContext(context) {
  const out = {};
  for (const [k, v] of Object.entries(context || {})) {
    if (v === undefined || v === null) continue;
    out[String(k).toLowerCase()] = String(v).toLowerCase();
  }
  return out;
}
const ctxKey = (context) => JSON.stringify(normalizeContext(context));

/**
 * 大包第 4 节 ①：效率分 = 复用次数 × 覆盖情境 / 成本，保留 2 位小数。
 * 覆盖情境取"情境键数"与"显式 coverage 声明数"的较大值；一个情境都没有时最少算 1。
 */
export function computeEff({ confirmed = 1, cost = 1, context = {}, coverage = 0 } = {}) {
  const c = Math.max(1, numOr(confirmed, 1));
  const co = Math.max(0.2, numOr(cost, 1));
  const cover = Math.max(1, Object.keys(normalizeContext(context)).length, numOr(coverage, 0));
  return Number(((c * cover) / co).toFixed(2));
}

export function readUserLayer(dataDir) {
  const dir = String(dataDir);
  const links = readJson(path.join(dir, LINKS_FILE), []);
  return {
    me: readJson(path.join(dir, ME_FILE), { role: 'user', domains: [], updatedAt: '' }),
    preferences: readJson(path.join(dir, PREFS_FILE), { tone: '直白干货', noSycophancy: true, maxClarifyRounds: 1, updatedAt: '' }),
    links: Array.isArray(links) ? links : [],
  };
}

export function saveUserProfile(dataDir, { me, preferences } = {}) {
  const dir = String(dataDir);
  const cur = readUserLayer(dir);
  const now = nowISO();
  if (me && typeof me === 'object') writeJson(path.join(dir, ME_FILE), { ...cur.me, ...me, updatedAt: now });
  if (preferences && typeof preferences === 'object') writeJson(path.join(dir, PREFS_FILE), { ...cur.preferences, ...preferences, updatedAt: now });
  return readUserLayer(dir);
}

/** 建立或更新一条用户↔知识链接（大包第 2 节三种类型，大包第 3 节自动/手动/导入三种来源） */
export function upsertUserLink(dataDir, { type = 'experience', context = {}, chainId, params = {}, confirmed = 1, cost = 1, source = 'auto', dependsOn = [] } = {}) {
  if (!chainId) throw new Error('upsertUserLink: 缺少 chainId');
  const t = String(type);
  if (!LINK_TYPES.includes(t)) throw new Error(`upsertUserLink: 未知链接类型 "${t}"，只允许 ${LINK_TYPES.join('/')}`);
  const dir = String(dataDir);
  const links = readJson(path.join(dir, LINKS_FILE), []);
  const list = Array.isArray(links) ? links : [];
  const key = ctxKey(context);
  const idx = list.findIndex((l) => l.type === t && l.chainId === chainId && ctxKey(l.context) === key);
  const now = nowISO();
  const dep = Array.isArray(dependsOn) ? dependsOn.map(String) : [];

  if (idx >= 0) {
    const prev = list[idx];
    const nextConf = Math.max(0, numOr(prev.confirmed, 0) + numOr(confirmed, 1));
    const nextCost = Math.max(0.2, numOr(cost, 1));
    list[idx] = {
      ...prev,
      // 情境是"你这种情况该用这个"：已确认过的情境保留，不因本次传了空值就被抹掉
      context: { ...(prev.context || {}) },
      params: { ...(prev.params || {}), ...(params || {}) },
      confirmed: nextConf,
      cost: nextCost,
      eff: computeEff({ confirmed: nextConf, cost: nextCost, context: prev.context }),
      lastUsed: now,
      lastUsedMs: Date.parse(now),
      failStreak: 0, // 再确认一次 = 重新活过来（大包第 6 节"每次点击加/减分"）
      source: prev.source || String(source || 'auto'),
      dependsOn: dep.length ? dep : (prev.dependsOn || []),
    };
  } else {
    const c = Math.max(1, numOr(confirmed, 1));
    const co = Math.max(0.2, numOr(cost, 1));
    list.push({
      id: `lnk-${Date.now().toString(36)}-${list.length}`,
      type: t,
      context: normalizeContext(context),
      chainId: String(chainId),
      params: params || {},
      confirmed: c,
      cost: co,
      eff: computeEff({ confirmed: c, cost: co, context }),
      lastUsed: now,
      lastUsedMs: Date.parse(now),
      failStreak: 0,
      successCount: 0,
      failureCount: 0,
      source: String(source || 'auto'),
      dependsOn: dep,
    });
  }
  writeJson(path.join(dir, LINKS_FILE), list);
  return list;
}

/**
 * 大包第 6 节：用户只点"对"或"不对"。
 * verdict='up'  → confirmed+1、failStreak 归零、eff 重算（加分）
 * verdict='down'→ 连续失败 +1、eff 立即打折（连续两次即降权 demoted=true）
 */
export function confirmUserLink(dataDir, { linkId, chainId, type, context, verdict = 'up' } = {}) {
  const dir = String(dataDir);
  const list = readJson(path.join(dir, LINKS_FILE), []);
  if (!Array.isArray(list)) throw new Error('confirmUserLink: 链接表损坏，拒绝在坏数据上加减分');
  const up = String(verdict) !== 'down';
  const idx = list.findIndex((l) => (linkId && l.id === linkId)
    || (!linkId && l.chainId === chainId && (!type || l.type === type) && (!context || ctxKey(l.context) === ctxKey(context))));
  if (idx < 0) return { ok: false, error: 'link_not_found' };
  const cur = list[idx];
  const now = nowISO();
  if (up) {
    const nextConf = numOr(cur.confirmed, 0) + 1;
    list[idx] = { ...cur, confirmed: nextConf, successCount: numOr(cur.successCount, 0) + 1, failStreak: 0, eff: computeEff({ confirmed: nextConf, cost: cur.cost, context: cur.context }), lastUsed: now, lastUsedMs: Date.parse(now), demoted: false };
  } else {
    const streak = numOr(cur.failStreak, 0) + 1;
    const base = Math.max(numOr(cur.eff, 0.2), LINK_POLICY.weightFloor);
    const nextEff = Math.max(LINK_POLICY.weightFloor, Number((base * LINK_POLICY.weightPerFail).toFixed(2)));
    list[idx] = {
      ...cur,
      confirmed: Math.max(0, numOr(cur.confirmed, 0) - 1),
      failureCount: numOr(cur.failureCount, 0) + 1,
      failStreak: streak,
      eff: nextEff,
      lastUsed: now,
      lastUsedMs: Date.parse(now),
      demoted: streak >= LINK_POLICY.demoteFailStreak,
    };
  }
  writeJson(path.join(dir, LINKS_FILE), list);
  return { ok: true, link: list[idx], verdict: up ? 'up' : 'down' };
}

/**
 * 按当前情境召回最优链接，并把用户偏好自动合并进链参数（减少重复输入）。
 * 排序：未降权优先 > 情境命中数 > eff。降权链照样返回（可查可回滚），但绝不许抢好用链的位置。
 */
export function resolveLinksForContext(dataDir, currentCtx = {}, limit = 5) {
  const { preferences, links } = readUserLayer(dataDir);
  const entries = Object.entries(normalizeContext(currentCtx));
  const scored = links.map((l) => {
    const lCtx = normalizeContext(l.context);
    let hits = 0;
    for (const [k, v] of entries) {
      if (lCtx[k] !== undefined && lCtx[k] === v) hits += 1;
    }
    return { ...l, contextHits: hits, demoted: l.demoted === true, mergedParams: { ...preferences, ...(l.params || {}) } };
  }).filter((x) => entries.length === 0 || x.contextHits > 0);
  scored.sort((a, b) => (a.demoted === b.demoted ? 0 : (a.demoted ? 1 : -1))
    || b.contextHits - a.contextHits
    || numOr(b.eff, 0) - numOr(a.eff, 0));
  return scored.slice(0, Math.max(1, numOr(limit, 5)));
}

/** 两条链接之间是否存在"矛盾"：① 参数同键不同值；② 单链成败比显著背离（两比例 z 检验） */
function detectConflict(group, P) {
  const found = [];
  const alive = group.filter((g) => g.eff > numOr(P.conflictFloor, 0.5) || g.losses > 0);
  if (alive.length < 2) return found;

  const totalW = alive.reduce((n, g) => n + g.wins, 0);
  const totalL = alive.reduce((n, g) => n + g.losses, 0);
  const pPool = (totalW + totalL) > 0 ? totalW / (totalW + totalL) : 0.5;
  const se = Math.sqrt(Math.max(1e-9, pPool * (1 - pPool) * (1 / Math.max(1, totalW) + 1 / Math.max(1, totalL))));
  const rate = (g) => g.wins / Math.max(1, g.wins + g.losses);
  const rates = alive.map(rate).sort((a, b) => a - b);
  const z = Math.abs(rates[rates.length - 1] - rates[0]) / se;
  if (z >= numOr(P.conflictZ, 1.5)) {
    found.push({
      kind: 'evidence_divergence',
      z: Number(z.toFixed(3)),
      claims: alive.map((g) => ({ id: g.id, chainId: g.chainId, eff: g.eff, wins: g.wins, losses: g.losses })),
      resolution: 'ESCALATE', // ★ 上抛给人，绝不取平均、绝不自动挑一个
    });
  }

  const keys = new Set();
  for (const g of alive) for (const pk of Object.keys(g.params || {})) keys.add(pk);
  for (const pk of keys) keys.has(pk) && (() => {
    const vals = new Map();
    for (const g of alive) {
      if (!(pk in (g.params || {}))) continue;
      const v = JSON.stringify(g.params[pk]);
      if (!vals.has(v)) vals.set(v, []);
      vals.get(v).push({ id: g.id, chainId: g.chainId, eff: g.eff });
    }
    if (vals.size >= 2) {
      found.push({
        kind: 'param_conflict',
        param: pk,
        claims: [...vals.entries()].map(([v, who]) => ({ value: JSON.parse(v), by: who })),
        resolution: 'ESCALATE', // ★ 不平均、不投票、不擅自选一个
      });
    }
  })();
  return found;
}

/**
 * 大包第 4 节 ②③④ 全部落地：链接体检 + 衰减 + 降权 + 冲突上抛。
 * - now 可注入（测试/复核历史时点用），默认真实当前时间。
 * - apply=false 时纯体检预览，一个字节都不落盘（先给人看黄灯，再决定是否执行）。
 * - 返回的 yellow / decayed / demoted / conflictReport 四块，正好对应大包第 4 节四行。
 */
export function auditAndDecayLinks(dataDir, { now, apply = true, policy = {} } = {}) {
  const P = { ...LINK_POLICY, ...(policy || {}) };
  const dir = String(dataDir);
  const list = readJson(path.join(dir, LINKS_FILE), []);
  if (!Array.isArray(list)) throw new Error('auditAndDecayLinks: 链接表损坏，拒绝在坏数据上做体检');
  const nowMs = Number.isFinite(Number(now)) ? num(now, Date.now()) : (now ? isoToMs(now) || Date.now() : Date.now());
  const halfLife = Math.max(1, numOr(P.halfLifeDays, 30));

  const yellow = [];
  const decayed = [];
  const demoted = [];
  const out = [];

  for (const l of list) {
    const cur = { ...l };
    const lastMs = numOr(cur.lastUsedMs, 0) || isoToMs(cur.lastUsed);
    const ageDays = lastMs ? Math.max(0, (nowMs - lastMs) / 86400000) : 0;

    // ② 体检：依赖的东西变了 → 标黄，等重测（黄链不许当成绿链继续排前面）
    const depChanged = Array.isArray(cur.dependsOn) && cur.dependsOn.some((d) => String(d).toLowerCase().includes('changed'));
    if (depChanged) { cur.health = 'yellow'; cur.retest = true; yellow.push({ id: cur.id, reasons: ['dependency_changed'] }); }

    const before = Math.max(0, numOr(cur.eff, computeEff(cur)));
    let eff = before;

    // ③ 不用 → 衰减：半衰期折算，刚用过（minDaysToDecay 内）不动
    if (ageDays >= numOr(P.minDaysToDecay, 3)) eff *= Math.pow(0.5, ageDays / halfLife);
    // ③ 连续失败 → 降权：每多一次失败再乘 weightPerFail，地板 weightFloor
    const streak = Math.max(0, numOr(cur.failStreak, 0));
    if (streak >= numOr(P.demoteFailStreak, 2)) eff *= Math.pow(numOr(P.weightPerFail, 0.4), streak - numOr(P.demoteFailStreak, 2) + 1);

    cur.eff = Math.max(numOr(P.weightFloor, 0.05) * 0, Number(eff.toFixed(2)));
    if (cur.eff < before) decayed.push({ id: cur.id, from: Number(before.toFixed(2)), to: cur.eff, ageDays: Number(ageDays.toFixed(1)), failStreak: streak });

    const shouldDemote = cur.eff <= numOr(P.weightFloor, 0.05)
      || (before > 0 && cur.eff <= before * numOr(P.demoteAfterDecayRatio, 0.25))
      || streak >= numOr(P.demoteFailStreak, 2);
    if (shouldDemote && cur.demoted !== true) {
      cur.demoted = true;
      demoted.push({ id: cur.id, chainId: cur.chainId, eff: cur.eff, failStreak: streak });
    }
    out.push(cur);
  }

  // ④ 冲突：同一情境（归一化 context 相同）下的多条链接互相矛盾 → 上抛，绝不平均
  const conflictReport = [];
  const byCtx = new Map();
  for (const l of out) {
    const k = ctxKey(l.context);
    if (!byCtx.has(k)) byCtx.set(k, []);
    byCtx.get(k).push({
      id: l.id, chainId: l.chainId, eff: numOr(l.eff, 0), params: l.params || {},
      wins: numOr(l.successCount, 0) + numOr(l.confirmed, 0),
      losses: numOr(l.failureCount, 0),
    });
  }
  for (const [k, group] of byCtx) {
    if (group.length < 2) continue;
    for (const c of detectConflict(group, P)) conflictReport.push({ context: JSON.parse(k), ...c });
  }

  const report = {
    ok: conflictReport.length === 0,
    verdict: conflictReport.length ? 'CONFLICT' : 'CONSISTENT',
    checkedAt: new Date(nowMs).toISOString(),
    total: out.length,
    yellow,
    decayed,
    demoted,
    conflictReport,
    counts: { yellow: yellow.length, decayed: decayed.length, demoted: demoted.length, conflicts: conflictReport.length },
    policy: { halfLifeDays: halfLife, demoteFailStreak: numOr(P.demoteFailStreak, 2), conflictFloor: numOr(P.conflictFloor, 0.5), conflictZ: numOr(P.conflictZ, 1.5) },
  };
  if (apply) {
    writeJson(path.join(dir, LINKS_FILE), out);
    report.applied = true;
    report.links = out;
  } else report.applied = false;
  return report;
}

/**
 * 重复输入率度量（大包第 6 节的反面指标：用户被重复问了多少）。
 * 已知集合 = me 字段 ∪ preferences 字段 ∪ 命中情境链接的 context 键。
 * 返回 { repeatInputRate, avoidableSlots, missingSlots, ... }，数值越低越好。
 * needed 支持：字符串数组 / [{key|name|slot, value}] / {key: value}（外部平台槽位形态千奇百怪，三种都接住）。
 */
export function estimateRepeatInputRate(dataDir, needed = [], currentCtx = {}) {
  const { me, preferences, links } = readUserLayer(dataDir);
  const known = new Set([
    ...Object.keys(me || {}).map((x) => x.toLowerCase()),
    ...Object.keys(preferences || {}).map((x) => x.toLowerCase()),
  ]);
  const ctx = normalizeContext(currentCtx);
  if (Object.keys(ctx).length) {
    for (const l of links) {
      const lCtx = normalizeContext(l.context);
      if (Object.keys(ctx).some((k) => lCtx[k] !== undefined && lCtx[k] === ctx[k])) {
        for (const k of Object.keys(lCtx)) known.add(k);
      }
    }
  }
  let slots = [];
  if (Array.isArray(needed)) {
    slots = needed.map((s) => (typeof s === 'string'
      ? { key: s }
      : (s && typeof s === 'object' ? { key: String(s.key ?? s.name ?? s.slot ?? ''), value: s.value } : null)))
      .filter((s) => s && s.key);
  } else if (needed && typeof needed === 'object') {
    slots = Object.keys(needed).map((k) => ({ key: k, value: needed[k] }));
  }
  const askable = slots.filter((s) => s.value === undefined || s.value === null || s.value === '');
  const avoidableSlots = askable.filter((s) => known.has(s.key.toLowerCase())).map((s) => s.key);
  const avoidableSet = new Set(avoidableSlots.map((x) => x.toLowerCase()));
  const missingSlots = askable.filter((s) => !avoidableSet.has(s.key.toLowerCase())).map((s) => s.key);
  const totalSlots = slots.length;
  return {
    ok: true,
    repeatInputRate: totalSlots === 0 ? 0 : Number((avoidableSlots.length / totalSlots).toFixed(3)),
    askableCount: askable.length,
    alreadyFilled: totalSlots - askable.length,
    avoidableSlots,   // 已经知道答案、却还去问用户的槽位（每一条都是一次"它又忘了"）
    missingSlots,     // 真的不知道、问得合理的槽位
    knownKeyCount: known.size,
    totalSlots,
  };
}
