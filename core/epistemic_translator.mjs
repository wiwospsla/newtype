// core/epistemic_translator.mjs — 通用翻译统御官核（零外部依赖 · 零相对 import · 独立可拆卸 · <=145 行）
// 同一份事实按认知水位 L0..L3 保真降解：只换"说法"，不删底层 rawRefs（深拷贝输入，永不改原对象）。
//   L0 纯小白类比（1 句类比 + 1 句后果，隐藏代码/路径）  L1 大白话因果（goal/why/result/risk）
//   L2 工程权衡（五维 + 关键约束）                        L3 专家全白盒（完整 rawRefs / 源码位置 / 原始数据）
// buildCounterfactualConfirm：把含糊大白话变成 1 句反例确认问句，让用户用"对/不对"一击确认，不必自己写规格。
export const LEVELS = Object.freeze(['L0', 'L1', 'L2', 'L3']);
const DIMS = ['P', 'C', 'O', 'L', 'I'];
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v, fallback = '') => String(v ?? '').trim() || fallback;
const clone = (v) => { try { return JSON.parse(JSON.stringify(v)); } catch (e) { if (e instanceof TypeError) return undefined; throw e; } }; // 循环引用 / BigInt 只会抛 TypeError
/** L0 专用：抹掉代码块 / 行内代码 / 文件路径，只留人话 */
const plain = (s) => str(s).replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '').replace(/[\w./\\-]+\.[cm]?[jt]sx?(?::\d+)?/g, '').replace(/\s+/g, ' ').trim();

const RENDER = {
  L0: (p, n) => ({
    ok: true, level: 'L0', rawRefsCount: n, canExpandTo: 'L1',
    analogy: `这就像${plain(p.analogy) || `出门前先看一眼地图：${plain(p.goal) || '先弄清要去哪'}`}`,
    consequence: plain(p.result) || plain(p.risk) || '后果暂时没有记录',
  }),
  L1: (p, n) => ({
    ok: true, level: 'L1', rawRefsCount: n, canExpandTo: 'L2',
    goal: str(p.goal, '目标未说明'), why: str(p.why, '原因未说明'), result: str(p.result, '结果未说明'), risk: str(p.risk, '风险未说明'),
  }),
  L2: (p, n) => {
    const dims = isRec(p.tradeoffs) ? p.tradeoffs : isRec(p.dims) ? p.dims : {};
    const tradeoffs = Object.fromEntries(DIMS.map((k) => [k, dims[k] ?? null]));
    const constraints = (Array.isArray(p.constraints) ? p.constraints : []).map((c) => str(c)).filter(Boolean);
    const summary = `${str(p.goal, '目标未说明')}｜${DIMS.map((k) => `${k}=${tradeoffs[k] ?? '?'}`).join(' ')}`;
    return { ok: true, level: 'L2', rawRefsCount: n, canExpandTo: 'L3', tradeoffs, summary, constraints };
  },
  L3: (p, n) => ({
    ok: true, level: 'L3', rawRefsCount: n, canExpandTo: null,
    rawRefs: Array.isArray(p.rawRefs) ? p.rawRefs : [], source: p.source ?? p.location ?? null, data: p.data ?? p,
  }),
};

/**
 * 按认知水位翻译。level 非法 => INVALID_LEVEL；payload 不是对象或不可序列化 => BAD_PAYLOAD。
 * payload 约定字段（全可缺省）：goal / why / result / risk / analogy / tradeoffs|dims{P,C,O,L,I} / constraints[] / rawRefs[] / source|location / data
 */
export function translateForLevel(payload, level = 'L1') {
  if (!LEVELS.includes(level)) return { ok: false, error: 'INVALID_LEVEL' };
  const p = clone(payload ?? {}); // 深拷贝：翻译过程碰不到调用方的 rawRefs
  if (!isRec(p)) return { ok: false, error: 'BAD_PAYLOAD' };
  return RENDER[level](p, Array.isArray(p.rawRefs) ? p.rawRefs.length : 0);
}

const pick = (text, re) => text.match(re)?.[1]?.trim();
/**
 * 含糊大白话 -> 1 句反例确认问句：「遇到 X 时不要 Y，而是 Z，对吗？」
 * inferred（可选）{ goal, guard|guardCondition, avoid, instead } 优先；缺的从原话里抠；再缺用保守默认。
 */
export function buildCounterfactualConfirm(fuzzyText, inferred = {}) {
  const text = str(fuzzyText);
  if (!text) return { ok: false, error: 'EMPTY_INPUT' };
  const inf = isRec(inferred) ? inferred : {};
  const guardCondition = str(inf.guard ?? inf.guardCondition) || pick(text, /(?:遇到|如果|一旦|当)([^，,。]+?)(?:的时候|就|[，,。]|$)/)?.replace(/(?<=.{2,})时$/, '') || '这种情况'; // 不能把裸"时"当分隔符：会把"超时"截成"超"
  const avoid = str(inf.avoid) || pick(text, /(?:不要|别|不许|禁止|不能)([^，,。]+?)(?:[，,。]|而是|$)/) || '直接照字面去做';
  const inferredGoal = str(inf.goal) || text;
  const instead = str(inf.instead) || pick(text, /(?:而是|改成|改为|应该)([^，,。]+)/) || (str(inf.goal) ? inferredGoal : '先停下来问你');
  return { ok: true, confirmQuestion: `你的意思是：遇到「${guardCondition}」时不要「${avoid}」，而是「${instead}」，对吗？`, inferredGoal, guardCondition };
}

const list = (v) => (Array.isArray(v) ? v : []);
const W = (w) => (Number.isFinite(Number(w)) ? Number(w).toFixed(1) : '0.3');
const VERDICT_ZH = { DRIFTED_FROM_INTENT: '代码已经偏离你的要求', ALIGNED_WITH_DEFECTS: '方向没偏，但有部件问题', ALIGNED: '代码和你的要求对得上' };
const defectZh = (k) => (k === 'ORPHAN_DEAD_CODE' ? '死零件' : /test/i.test(String(k)) ? '缺测试' : '雷区');
/**
 * 把 auditChatAgainstCodebase 的产出翻成小白四段话：whatYouWant / priorAiLies / brokenParts / nextStepsAndDecision。
 * 数字与证据锚点原样保留；L0 额外隐藏文件路径/代码。level 非法 => INVALID_LEVEL；auditReport 非对象 => BAD_AUDIT_REPORT。
 */
export function narrateAuditForHuman(auditReport, { level = 'L1' } = {}) {
  if (!LEVELS.includes(level)) return { ok: false, error: 'INVALID_LEVEL' };
  if (!isRec(auditReport)) return { ok: false, error: 'BAD_AUDIT_REPORT' };
  const a = auditReport; const L0 = level === 'L0';
  const t = (s) => (L0 ? plain(s).replace(/\/[\w-]+(?:\/[\w.-]+)+/g, '某接口') : str(s)); // L0 连接口路径一并隐藏
  const h = isRec(a.userIntentHierarchy) ? a.userIntentHierarchy : {};
  const axioms = list(h.coreAxioms).map((x) => t(x?.text ?? x)).filter(Boolean);
  const deps = list(h.dependentParams).length; const drifts = list(a.specDrifts).length;
  const whatYouWant = (axioms.length
    ? `我理解你真正要的底线有 ${axioms.length} 条：${axioms.slice(0, 3).map((s, i) => `${i + 1}）${s}`).join('；')}${axioms.length > 3 ? `……（另有 ${axioms.length - 3} 条）` : ''}。`
    : '聊天记录里没抓到明确的底线要求。') + (deps ? `另有 ${deps} 条关键条件要一起满足。` : '') + (drifts ? `其中 ${drifts} 条目前在代码里没做到。` : '');
  const lies = list(a.priorAiLies);
  const priorAiLies = lies.length
    ? `前任 AI 嘴上说做完、实际代码里没有的有 ${lies.length} 处：${lies.slice(0, 5).map((l, i) => `${i + 1}）说「${t(l?.claim)}」，${L0 ? `但实际代码里压根没有（缺 ${list(l?.missing).length} 处）` : `但磁盘上找不到 ${list(l?.missing).join('、') || '对应实现'}`}`).join('；')}。`
    : '没发现前任 AI 谎报完成的地方。';
  const defs = list(a.componentDefects);
  const brokenParts = defs.length
    ? `部件问题共 ${defs.length} 处：${defs.slice(0, 6).map((d, i) => `${i + 1}）${defectZh(d?.kind)}${L0 ? '' : `（${str(d?.file, '.')}:${d?.line ?? 0}）`}：${t(d?.text) || '见证据'}`).join('；')}${defs.length > 6 ? `；另有 ${defs.length - 6} 处略` : ''}。`
    : '没发现死零件、雷区或缺测试的部件。';
  const fix = [...list(a.fixOrder)].sort((x, y) => Number(y?.weight) - Number(x?.weight));
  const steps = fix.slice(0, 6).map((f, i) => `${i + 1}）[权重 ${W(f?.weight)}] ${t(f?.action)}${L0 || !f?.evidence ? '' : `（证据：${str(f.evidence)}）`}`);
  const decision = fix.length
    ? `只需你拍板 1 件事：第 1 步「${t(fix[0]?.action)}」是不是你最在乎的？不是就告诉我先修哪条，其余我按权重顺序继续。`
    : '只需你确认 1 件事：现在可以按现状继续开发吗？';
  const nextStepsAndDecision = fix.length ? `修复顺序（先 1.0，再 0.7，最后 0.3）：${steps.join('；')}。${decision}` : `暂时没有要修的。${decision}`;
  const sections = { whatYouWant, priorAiLies, brokenParts, nextStepsAndDecision };
  const plainText = [`【结论】${VERDICT_ZH[a.verdict] ?? '暂无结论'}`, `【1 你要的】${whatYouWant}`, `【2 前任 AI 的谎】${priorAiLies}`, `【3 坏掉的部件】${brokenParts}`, `【4 接下来】${nextStepsAndDecision}`].join('\n');
  return { ok: true, level, sections, plainText };
}

/** 把架构体检结果（reverseDeps/orphans/fakeWired）转成翻译 payload：端点与 MCP 工具未显式给 payload 时共用 */
export function payloadFromHealth(health = {}) {
  const lists = { 反向依赖: health.reverseDeps ?? [], 孤儿模块: health.orphans ?? [], 假接入: health.fakeWired ?? [] };
  const bad = Object.values(lists).reduce((s, a) => s + a.length, 0);
  return {
    goal: '确认架构真通电', why: '模块写了却没接进运行入口，等于没做', constraints: ['core 不得反向依赖 cage-app / tools'],
    result: bad === 0 ? '所有模块都能从真实入口走到' : `有 ${bad} 处问题需要处理`,
    risk: bad === 0 ? '暂无' : Object.entries(lists).map(([k, a]) => `${k} ${a.length}`).join('、'),
    rawRefs: Object.values(lists).flat().map((x) => ({ file: str(x?.file ?? x) })), data: health,
  };
}
