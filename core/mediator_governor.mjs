// core/mediator_governor.mjs — 双向统御翻译官核（零外部依赖 · 零相对 import · 独立可拆卸 · <=175 行）
// 下行 dispatchDownstreamCommand：自然语言指令 -> 带稳定 commitId 的原子子任务 + 用户红线 + 冻结的承诺对账单；含糊先问 1 句反例。
// 上行 synthesizeUpstreamReport：各子系统回报 -> 防漏分条汇报。三条铁律：
//   ① 声明锚定溯源：没有 verbatimRef 的声明只进 unverifiedClaims，绝不冒充已证实；有的按 L0..L3 保真降解，sourceRef 永久保留。
//   ② 防漏核对：expectedCommitIds 逐条核销，没有实证闭环的进 omittedIds；risk/conflict/failed 一律进 unresolvedAlerts，不许吞，也不受 maxItems 截断。
//   ③ 偏好对齐：prefs.conclusionsFirst / hideJargon / maxItems 只改排序与说法，不改事实。
// 纯函数：不读盘不写盘；输入深拷贝，不改原对象。
import { createHash } from 'node:crypto'; // 只用 node: 内置，零相对 import

export const LEVELS = Object.freeze(['L0', 'L1', 'L2', 'L3']);
export const ALERT_STATUS = Object.freeze(['risk', 'conflict', 'failed']);
const CLOSED = ['ok', 'done', 'passed', 'verified', 'closed'];
const VAGUE = /随便|看着办|大概|差不多|你定|随意|弄一下|搞一下/;
const MIN_CMD_CHARS = 6; // 指令少于 6 个字符视为过短
const DEFAULT_MAX_ITEMS = 20;
// 分句：句末标点 / 换行 / “1.”“2、”“一、”序号 / “然后”“接着”。序号只认 1-2 位且后面不跟数字，避免把 v1.5、端口号拆碎。
const SPLIT = /[。；;！!？?\n\r]+|(?:^|[\s，,])(?:\d{1,2}|[一二三四五六七八九十]+)[.、)）](?!\d)|[，,]?(?:然后|接着)/u;

const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => String(v ?? '').trim();
const uniq = (a) => Object.freeze([...new Set((Array.isArray(a) ? a : []).map(str).filter(Boolean))]);
const clone = (v) => { try { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); } catch (e) { if (e instanceof TypeError) return undefined; throw e; } }; // 循环引用 / BigInt 只会抛 TypeError
const sha = (s, n) => createHash('sha256').update(s).digest('hex').slice(0, n);
/** 去掉代码块 / 行内代码 / 文件路径，只留人话 */
const plain = (s) => str(s).replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '').replace(/[\w./\\-]+\.[cm]?[jt]sx?(?::\d+)?/g, '').replace(/\s+/g, ' ').trim();

/** 一条回报标准化：risk 非空且状态没闭合 / 状态属 risk|conflict|failed => alert。缺 id 用 subsystem#序号兜底。 */
function norm(s, i) {
  const o = isRec(s) ? s : {};
  const subsystem = str(o.subsystem) || 'unknown'; const status = str(o.status).toLowerCase(); const risk = str(o.risk);
  return {
    subsystem, status, risk, id: str(o.id) || str(o.commitId) || `${subsystem}#${i}`, commitId: str(o.commitId),
    title: str(o.title), summary: str(o.summary), detail: str(o.detail), verbatimRef: str(o.verbatimRef), rawData: clone(o.rawData),
    alert: ALERT_STATUS.includes(status) || (risk !== '' && !CLOSED.includes(status)),
  };
}

/** 按水位保真降解：L0 人话后果 / L1 因果 / L2 加细节 / L3 加原始数据与逐字引用。sourceRef 每级都在。 */
function render(n, level, hide) {
  const f = (v) => (level === 'L0' || (hide && level !== 'L3') ? plain(v) : v);
  const head = { id: n.id, subsystem: n.subsystem, status: n.status || 'unknown', alert: n.alert, sourceRef: { subsystem: n.subsystem, verbatimRef: n.verbatimRef }, title: f(n.title) };
  if (level === 'L0') { const c = f(n.summary) || f(n.risk) || '后果暂时没有记录'; return { ...head, consequence: c, summary: c }; } // summary 与 consequence 同值（同为 plain 后的人话），调用方统一读 item.summary
  const l1 = { ...head, summary: f(n.summary), risk: f(n.risk) };
  if (level === 'L1') return l1;
  const l2 = { ...l1, detail: f(n.detail) };
  return level === 'L2' ? l2 : { ...l2, rawData: n.rawData, verbatimRef: n.verbatimRef };
}

/**
 * 上行统御汇报。level 非法 => { ok:false, error:'INVALID_LEVEL' }。
 * 返回 { ok, level, completeness:{ totalExpected, covered, omittedIds, reasons }, items, truncated, unresolvedAlerts, unverifiedClaims }
 * 闭环 = 有 verbatimRef 且不在 alert 状态的回报，其 id 或 commitId 命中 expectedCommitIds。
 */
export function synthesizeUpstreamReport(sources, { level = 'L1', prefs = {}, expectedCommitIds = [] } = {}) {
  if (!LEVELS.includes(level)) return { ok: false, error: 'INVALID_LEVEL' };
  const p = { conclusionsFirst: false, hideJargon: false, maxItems: DEFAULT_MAX_ITEMS, ...(isRec(prefs) ? prefs : {}) };
  const cap = Number.isFinite(Number(p.maxItems)) && Number(p.maxItems) >= 1 ? Math.floor(Number(p.maxItems)) : DEFAULT_MAX_ITEMS;
  const all = (Array.isArray(sources) ? sources : []).map(norm);
  const verified = all.filter((n) => n.verbatimRef);
  const unverifiedClaims = all.filter((n) => !n.verbatimRef).map((n) => ({ id: n.id, subsystem: n.subsystem, claim: n.title || n.summary, status: 'UNVERIFIED', alert: n.alert }));
  const unresolvedAlerts = all.filter((n) => n.alert).map((n) => ({ id: n.id, subsystem: n.subsystem, status: n.status || 'risk', risk: n.risk || n.summary || n.title, verbatimRef: n.verbatimRef || null }));
  const expected = uniq(expectedCommitIds);
  const closed = new Set(verified.filter((n) => !n.alert).flatMap((n) => [n.id, n.commitId]));
  const omittedIds = expected.filter((id) => !closed.has(id));
  const reasons = Object.fromEntries(omittedIds.map((id) => [id, all.some((n) => n.id === id || n.commitId === id) ? 'NOT_CLOSED' : 'MISSING']));
  const rank = (n) => (n.alert ? 0 : n.summary ? 1 : 2); // 结论优先：告警 > 有结论 > 只有细节；稳定排序，同级保持原顺序
  const ordered = p.conclusionsFirst === true ? [...verified].sort((a, b) => rank(a) - rank(b)) : verified;
  return {
    ok: true, level,
    completeness: { totalExpected: expected.length, covered: expected.length - omittedIds.length, omittedIds, reasons },
    items: ordered.slice(0, cap).map((n) => render(n, level, p.hideJargon === true)),
    truncated: Math.max(0, ordered.length - cap), unresolvedAlerts, unverifiedClaims,
  };
}

/** 把体检结果投成一条带 verbatimRef 的子系统回报（admin_api 与 MCP 共用，两边口径不会各写一份）。 */
export function sourceFromHealth(h) {
  const x = isRec(h) ? h : {}; const cnt = (k) => (Array.isArray(x[k]) ? x[k].length : 0);
  const ok = x.ok === true;
  const tally = `reverseDeps=${cnt('reverseDeps')},orphans=${cnt('orphans')},fakeWired=${cnt('fakeWired')}`;
  return { subsystem: 'health', id: 'health', title: '架构体检', summary: `反向依赖 ${cnt('reverseDeps')} · 孤儿 ${cnt('orphans')} · 假接入 ${cnt('fakeWired')}`, status: ok ? 'ok' : 'failed', risk: ok ? '' : '体检未通过', verbatimRef: `checkArchitectureHealth#ok=${ok},${tally}`, rawData: x };
}

/** 好视图感官 + 4 感(K/progressVec/bottlenecks/shouldSwitch) 投成带 verbatimRef 的回报，直接喂 synthesizeUpstreamReport；有冲突 / 该换工具 / 未全闭 => risk */
export function sourceFromViewSense(vs, fourSenses = null) {
  const x = isRec(vs) ? vs : {}; const f = isRec(fourSenses) ? fourSenses : {}; const al = Array.isArray(x.alerts) ? x.alerts.length : 0; const bn = Array.isArray(f.bottlenecks) && f.allClosed !== true ? f.bottlenecks : []; const risk = al > 0 || f.shouldSwitch === true || f.allClosed === false;
  return { subsystem: 'view_sense', id: 'view_sense', title: '好视图四感', summary: `冲突 ${al} · K=${f.K ?? '未测'} · 瓶颈 ${bn.join('/') || '无'}`, status: risk ? 'risk' : 'ok', risk: risk ? '好视图未全闭或需换工具' : '', verbatimRef: `evaluateViewSense#K=${x.K ?? 0},alerts=${al};fourSenses#K=${f.K ?? 'na'},allClosed=${f.allClosed ?? 'na'},switch=${f.shouldSwitch ?? 'na'}`, rawData: { alerts: al, progress: f.progress ?? null, bottlenecks: bn } };
}

/**
 * 下行统御发令。空指令 => { ok:false, error:'EMPTY_COMMAND' }；level 非法 => INVALID_LEVEL。
 * 拆成原子子任务（commitId = C序号-内容哈希，同一指令永远同一批 id），每条附带 userTaboos；
 * 指令过短 / 含糊词 / 子任务撞红线 => needConfirm:true 并给 1 句反例确认问句。
 * 返回的对账单整体深冻结：ledgerId 是子任务内容哈希，改一个字就对不上。
 */
export function dispatchDownstreamCommand(rawCommand, { userTaboos = [], availableSubs = [], level = 'L1' } = {}) {
  const raw = typeof rawCommand === 'string' ? rawCommand.trim() : '';
  if (!raw) return { ok: false, error: 'EMPTY_COMMAND' };
  if (!LEVELS.includes(level)) return { ok: false, error: 'INVALID_LEVEL' };
  const taboos = uniq(userTaboos); const subs = uniq(availableSubs);
  const parts = raw.split(SPLIT).map(str).filter(Boolean);
  const subTasks = (parts.length ? parts : [raw]).map((text, i) => Object.freeze({
    commitId: `C${i + 1}-${sha(`${i}:${text}`, 6)}`, seq: i + 1, text,
    assignee: subs.find((s) => text.includes(s)) ?? null, taboos, tabooHit: Object.freeze(taboos.filter((t) => text.includes(t))),
  }));
  const vague = [...raw].length < MIN_CMD_CHARS || VAGUE.test(raw);
  const hit = subTasks.find((t) => t.tabooHit.length > 0);
  const confirmQuestion = hit
    ? `「${hit.text}」碰到了你的红线「${hit.tabooHit[0]}」，反例：如果这一步其实不该做，我就跳过它，对吗？`
    : vague ? `我理解你要的是「${raw}」，反例：如果我只做了一部分、或没有实证就说做完了，都算没做到，对吗？` : null;
  return Object.freeze({
    ok: true, level, ledgerId: `LG-${sha(JSON.stringify(subTasks.map((t) => [t.commitId, t.text])), 12)}`,
    subTasks: Object.freeze(subTasks), commitmentIds: Object.freeze(subTasks.map((t) => t.commitId)),
    attachedTaboos: taboos, needConfirm: confirmQuestion !== null, confirmQuestion,
  });
}

/** 词元：英文/数字词(>=2 位) + 中文连续段 2-gram（与 niche_restructurer.lexTokens 同口径，内联以保持零相对 import） */
const toks = (s) => { const t = str(s).toLowerCase(); const out = new Set(t.match(/[a-z0-9]{2,}/g) ?? []); for (const run of t.match(/[\u4e00-\u9fff]+/g) ?? []) for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2)); return out; };
const flat = (v) => (Array.isArray(v) ? v.map(str).join(' ') : str(v));
const r3 = (x) => Math.round(x * 1000) / 1000;

/**
 * 双向神经回路共振（ART 警戒机制）：自下而上词元激活 bottomUp × 自上而下核对 topDown => resonanceScore。
 * topDown：POLLUTANT=0(POLLUTANT_BLOCKED) / 撞 userTaboos=0(TABOO_CONFLICT) / userProfile.domain 与经验 scope 不同=0.25(SCOPE_MISMATCH) / 否则 1。
 * score>=vigilance => resonantCircuits（降序取前 maxResonant）；bottomUp>=0.2 但 score<vigilance => mismatchResets（字面沾边实质失配，物理抑制）。
 * 无共振且（有失配或指令过短）=> allocateNewCircuit + 1 句反例问句。空指令 => { ok:false, error:'EMPTY_COMMAND' }。纯函数，不读盘。
 */
export function resonateUserWithExperiences(rawCommand, { experiences = [], userProfile = {}, userTaboos = [], vigilance = 0.45, maxResonant = 4 } = {}) {
  const raw = typeof rawCommand === 'string' ? rawCommand.trim() : '';
  if (!raw) return { ok: false, error: 'EMPTY_COMMAND' };
  const vig = Number.isFinite(vigilance) && vigilance >= 0 && vigilance <= 1 ? vigilance : 0.45;
  const cap = Number.isFinite(maxResonant) && maxResonant >= 1 ? Math.floor(maxResonant) : 4;
  const taboos = uniq(userTaboos); const domain = str(isRec(userProfile) ? userProfile.domain : '');
  const q = toks(raw); const hits = []; const mismatchResets = [];
  (Array.isArray(experiences) ? experiences : []).forEach((e, i) => {
    if (!isRec(e)) return;
    const id = str(e.id) || `exp#${i}`; const body = [e.cue, e.text, e.pre, e.counterBounds, e.action].map(flat).join(' ');
    const t = toks(body); const shared = [...q].filter((w) => t.has(w));
    const bottomUp = q.size > 0 && t.size > 0 ? r3(shared.length / Math.min(q.size, t.size)) : 0;
    const scope = str(e.scope);
    const [topDown, why] = e.causalGrade === 'POLLUTANT' ? [0, 'POLLUTANT_BLOCKED'] : taboos.some((k) => body.includes(k)) ? [0, 'TABOO_CONFLICT']
      : domain && scope && scope !== domain ? [0.25, 'SCOPE_MISMATCH'] : [1, ''];
    const resonanceScore = r3(bottomUp * topDown);
    if (bottomUp > 0 && resonanceScore >= vig) hits.push({ sti: Number(e.sti) || 0, c: { id, resonanceScore, text: str(e.text) || str(e.cue), whyMatched: `共享词元 ${shared.slice(0, 3).join('/')}（bottomUp=${bottomUp} × topDown=${topDown}）` } });
    else if (bottomUp >= 0.2) mismatchResets.push({ id, bottomUp, resonanceScore, resetReason: why || 'LOW_RESONANCE' });
  });
  const resonantCircuits = hits.sort((a, b) => b.c.resonanceScore - a.c.resonanceScore || b.sti - a.sti || (a.c.id < b.c.id ? -1 : 1)).slice(0, cap).map((x) => x.c);
  const allocateNewCircuit = resonantCircuits.length === 0 && (mismatchResets.length > 0 || [...raw].length < MIN_CMD_CHARS);
  const m = mismatchResets[0];
  const followUpQuestion = !allocateNewCircuit ? null : m
    ? `指令「${raw}」只和经验「${m.id}」字面沾边（${m.resetReason}），反例：如果这次其实不该套用它，我就新建一条回路，对吗？`
    : `指令「${raw}」太短且没有锁频的经验，反例：如果我按最常见的理解去做而你要的是另一件事，就算没做到，对吗？`;
  const circuitDirective = resonantCircuits.length ? `锁频 ${resonantCircuits.length} 条回路：${resonantCircuits.map((c) => c.id).join('、')}` : allocateNewCircuit ? '新建回路：现有经验失配，先问清再做' : '无共振回路：按原指令执行';
  return { ok: true, vigilance: vig, resonantCircuits, mismatchResets, allocateNewCircuit, circuitDirective, followUpQuestion };
}

// ---------- 模糊一句话 -> 唯一微窗口卡片（纯函数，0ms，不读盘；先匹配者胜出，所以“撤销/不对”优先于“进度/经验”） ----------
const INTENTS = [
  ['confirm_undo', /撤销|撤回|反悔|退回|回滚|undo/i, '听到“撤回/反悔”，指向可撤销的确认项'],
  ['diff_check', /不对|错了|有问题|不行|乱了|假|垃圾|骗/, '听到抱怨，没有主语就绑定最近一次操作'],
  ['experience', /经验|踩坑|谁做过|教训|案例|dossier/i, '听到“经验/踩坑”，指向经验卡'],
  ['progress', /进度|到哪|完没完|卡在哪|状态|how far/i, '听到“进度/状态”，指向进度卡'],
  ['compass', /罗盘|我在哪|方向|下一步|干啥|目的/, '听到“我在哪/下一步”，指向罗盘卡'],
];
const FALLBACK_ACTIONS = Object.freeze([{ label: '看进度', say: '给我看进度' }, { label: '看经验', say: '我要看经验' }, { label: '纠错撤回', say: '这个不对' }]);
/** 普通人一句话 -> { card, confidence, ctx, reason, suggestedActions }。听不懂也不报错，退回 fallback 三选一。 */
export function routeFuzzyIntent(text, { lastAction = null } = {}) {
  const t = str(text); const hit = INTENTS.find(([, re]) => re.test(t));
  if (!hit) return { card: 'fallback', confidence: 0, ctx: null, reason: t ? '没听懂这句话，给你 3 个常用入口' : '什么都没说，给你 3 个常用入口', suggestedActions: FALLBACK_ACTIONS };
  const [card, re, reason] = hit; const strong = (t.match(re)?.[0] ?? '').length >= 2;
  const ctx = card === 'diff_check' ? (isRec(lastAction) ? lastAction : { label: str(lastAction) || '最近一次操作' }) : null;
  return { card, confidence: strong ? 0.9 : 0.6, ctx, reason, suggestedActions: card === 'diff_check' ? [{ label: '一键撤回', say: '我要撤回' }, { label: '查底层详情', say: '给我看进度' }] : [] };
}
