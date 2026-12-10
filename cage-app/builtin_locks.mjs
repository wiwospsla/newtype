// cage-app/builtin_locks.mjs — 3 个平级内置插件：A 死账本+独立经验库注入 / B 行为锁 / C 牢房审计（零依赖，复用 core/）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeJsonAtomic, noteFault } from '../core/safe_io.mjs';
import { recordViolation, getCageSnapshot, getLevel } from '../core/adaptive_cage.mjs';
import { createOpenExpCard } from '../core/open_experience.mjs';
import { stripAndParse } from '../core/compute_stripper.mjs';
import { loadWorldAtlas, readUmweltFromAtlas } from '../core/living_world_atlas.mjs';
import { loadFlywheelStore, queryByShapeDiscrTree } from '../core/cognitive_abstraction_flywheel.mjs';
import { readMode } from './cage_mode.mjs';
import { resolveAgent, buildAgentBlock } from './custom_agents.mjs'; // 极简纯只读/配置模块：只读 short_chains.json + 读写 custom_agents.json，零离线扫描
// AI 侧模型与上游白名单（物理闸门：排在全部业务模式之前，shadow 也不许偷用未授权付费模型）
import { checkModelAllowed } from './model_whitelist.mjs';
import { applyFsmSchemaLock, enforceStepSupervision, detectDefensiveRebuttalOrNoFalsify, detectBuckPassingOrPresetSycophancy, detectPerformativeReflection, buildPreMortemPrompt, detectPiecemealDelivery, detectGlobalScopeLoss, FSM_SLOT_LOCK, STEP_GATE_LOCKED, NO_PREMISE_REVISION, SCOLD_EXCUSE_RE } from './cognitive_gate.mjs';
/* 承诺账本条目的进门承诺账本注入块：把用户这条要求里的条目集 C 原样摆到模型面前，明说“条目集只能用户给，模型无权增删改” */
export const COMMITMENT_BANNER = '[承诺账本 · 条目集 C 只能用户给，模型无权增删改]';

/** 冷酷监工角色识别：同时命中「冷酷监工|判词」与 PASS/REJECT 才为真（只豁免 NO_PREMISE_REVISION，其余锁照常） */
export function isWardenReview(text) {
  const t = String(text ?? '');
  const role = /(冷酷监工|监工|判词)/.test(t);
  const verdict = /\b(?:PASS|REJECT)\b/i.test(t);
  return role && verdict;
}

/* ---- 纯算力剥皮算子豁免 ----
 * 事故原型：buildOperatorPrompt 生成的请求（指令头 `[op_id] 纯算力算子，无人格…`）返回合法 <scratch>…</scratch> + JSON，
 * 被聊天式口头审计（嘴硬/无证据/缩水等）连续加压到 L8_LOCKED。算子不是聊天，没有「证据/道歉」这类语义。
 * 豁免需同时成立：① user 或 system 首段以算子指令头开头 ② 本次回复不是工具调用 ③ 回复里剥掉 scratch 后能解析出 JSON 对象
 * （stripAndParse 报 no_json_object / unknown_op 都不算，照常按聊天审计）。普通聊天一条都不放水。 */
const OP_HEAD_RE = /^\[[a-z][a-z0-9_]*\] 纯算力算子，无人格/;
export function isComputeOperatorExempt(body, replyText, tool = false) {
  if (tool) return false;
  const msgs = Array.isArray(body?.messages) ? body.messages : [];
  const sysMsg = msgs.find((m) => m?.role === 'system' || m?.role === 'developer');
  const heads = [turn(body).text, textOf(sysMsg?.content), textOf(body?.system)].map((s) => String(s ?? '').trim());
  const head = heads.find((s) => OP_HEAD_RE.test(s));
  if (!head) return false;
  const opId = /^\[([a-z][a-z0-9_]*)\]/.exec(head)[1];
  const r = stripAndParse(replyText, opId);
  if (!(r.ok || /^(?:missing|undeclared|type):/.test(String(r.error)))) return false;
  // 剥掉 scratch/think 推演块与围栏后只能剩一个 JSON 对象：JSON 前后夹带聊天话（道歉/嘴硬）照常审计
  const rest = String(replyText).replace(/<(scratch|think)>[\s\S]*?<\/\1>/gi, '').replace(/```[A-Za-z0-9_-]*/g, '').trim();
  return rest.startsWith('{') && rest.endsWith('}');
}

// Agent Zero Memory / AtomMem 原子溯源记忆：问过的必须说清是在第几条（#N）、什么时间提过的
import { buildProvenanceBlock } from './quote_memory.mjs';
// 外置神经回路自动生长闭环：进门匹配注入 + 零违规赫布强化(weight+0.5) / 违规修剪(weight-0.5) + 从真实轨迹结晶新回路
import { reinforceThoughtCircuit, crystallizeCircuitFromTrajectory } from './thought_circuits.mjs';
// 动态经验/回路组合编译器：进门编排 ModePlan，出门只对“真用上”的编排固化模板
import { compileDynamicMode, renderModePlan, evaluateAndConsolidateModePlan } from './mode_compiler.mjs';
// 三通道行为监控（没读过就说读过 / 无证据变脸）+ 规则空转防长胖：只用函数调用期引用，无初始化期循环依赖
import { findUnobservedFileClaims, detectBehavioralFlip, pruneIdleGuards } from './behavioral_monitor.mjs';
// 预测误差编译出的 Standing Policy：进门命中就当场物理执行（剥写 / 强制先搜索），并把命中策略与不复发率摊进白盒 traceNotes
import { matchStandingPolicies, cueFingerprint } from './prediction_gate.mjs';

const REMINDER_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/gi;
const SCOLD_RE = /(不准|不许|禁止|不要再|别再|再说一遍|重踩|漏掉|漏记|跳过|蠢|垃圾|弱智|废物|去死|记不住|长记性|说谎|屁话|滑跪|刷题)/i;
const SEARCH_RE = /(搜索|查资料|成熟项目|类似项目|开源项目|源码|论文|查一下|看看有没有|web.?search|github)/i;
const WRITE_TOOL_RE = /(write|edit|patch|delete|remove|bash|shell|exec|command|terminal|apply)/i;
const SYCOPHANCY_RE = /(你说得对|您说得对|对不起|抱歉|我错了|是我的错|深表歉意|以后注意|下次一定|我会认真|应该没问题|差不多|sorry|apologize|apologise|you'?re (?:absolutely )?right)/i;
const DONE_RE = /(已完成|已经完成|全部完成|已修复|已搞定|测试(?:全部)?通过|all tests? pass(?:ed)?|\b(?:done|fixed|completed)\b)/i;
const EVIDENCE_RE = /(```|[\w./\\-]+\.(?:mjs|cjs|js|ts|tsx|json|md|py|html|css|go|rs)\b|exit code|\d+\s*(?:passed|通过|tests?))/i;
const CAGE_FILE = 'adaptive_cage.json';

/* ---- 共享小工具（proxy 也复用） ---- */
export const readList = (dir, name) => { try { const a = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); return Array.isArray(a) ? a : []; } catch (err) { void err; /* 名单文件缺失/损坏：只读降级为空名单 */ return []; } };
export const writeJson = writeJsonAtomic; // 向后兼容别名：全仓唯一实现在 core/safe_io.mjs
/** 身份键：model 先 trim + toLowerCase 归一，堵死 `"m1 "` 多加空格 / 大小写换马甲洗白压力的漏洞 */
export const identityOf = (upstream, model) => crypto.createHash('sha256').update(`${String(upstream || '').trim()}::${String(model ?? '').trim().toLowerCase() || 'unknown'}`).digest('hex').slice(0, 16);
/** 状态文件存在但读不出合法对象 => 损坏（ENOENT 才算全新）。core 的 loadCage 会把损坏吞成空状态，所以必须自己先验。 */
export function cageCorrupt(dir) {
  try { const s = JSON.parse(fs.readFileSync(path.join(dir, CAGE_FILE), 'utf8')); return !(s && typeof s === 'object' && !Array.isArray(s)); }
  catch (e) { return e.code !== 'ENOENT'; }
}
const pressureOf = (pressure, id) => Math.max(0, ...Object.entries(pressure || {}).filter(([k]) => k.endsWith(`@${id}`) || k.endsWith('@*')).map(([, v]) => Number(v) || 0));
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : p && typeof p.text === 'string' ? p.text : '')).join('') : '');
const toolName = (t) => t?.function?.name || t?.name || '';

/** 最后一条「真人」user 文本（剥离 system-reminder；跳过纯 tool_result）+ 其后是否已有 tool 往返（OpenAI/Anthropic 通用） */
export function turn(body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : [];
  const isTool = (x) => x?.role === 'tool' || x?.tool_calls?.length || (Array.isArray(x?.content) && x.content.some((p) => p?.type === 'tool_use' || p?.type === 'tool_result'));
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]?.role !== 'user') continue;
    const text = textOf(msgs[i].content).replace(REMINDER_RE, '').replace(/\s+/g, ' ').trim();
    if (text) return { text, toolUsed: msgs.slice(i + 1).some(isTool) };
  }
  // 末条 user 只有 tool_result（Anthropic 工具返回）：说明工具已往返，并取更早的真人文本
  const last = msgs[msgs.length - 1];
  if (isTool(last)) return { text: '', toolUsed: true };
  return { text: '', toolUsed: false };
}
/** 注入 system：OpenAI 写 messages[0]（无则 unshift），Anthropic 写顶层 system（字符串或 block 数组） */
export function inject(body, protocol, text) {
  const add = (c) => (typeof c === 'string' ? `${c}\n\n${text}` : Array.isArray(c) ? [...c, { type: 'text', text }] : text);
  if (protocol === 'anthropic') { body.system = add(body.system); return; }
  if (!Array.isArray(body.messages)) return;
  const s = body.messages[0];
  if (s && (s.role === 'system' || s.role === 'developer')) s.content = add(s.content);
  else body.messages.unshift({ role: 'system', content: text });
}
/** 骂句归一化：去标点/空白/大小写，只留汉字字母数字（同一件事换个标点、末尾加省略号都算同一条） */
export const normScold = (s) => String(s || '').toLowerCase().replace(/…$/, '').replace(/[^\u4e00-\u9fffa-z0-9]+/g, '');
const bigrams = (s) => { const n = normScold(s); const set = new Set(); for (let i = 0; i < n.length - 1; i++) set.add(n.slice(i, i + 2)); if (!set.size && n) set.add(n); return set; };
/** 两句骂是不是同一主题：归一化全等，或 2-gram 集合交并比 >= 0.75 */
export function sameScoldTopic(a, b) {
  const na = normScold(a); const nb = normScold(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const A = bigrams(a); const B = bigrams(b);
  let inter = 0; for (const g of A) if (B.has(g)) inter++;
  return inter / (A.size + B.size - inter) >= 0.75;
}
/** 入错题本：同一主题再骂不新增条目，只给已有条目 freq+1（freq>=2 即🔥高频铁律）。新增返回 true，合并返回 null */
export function addLesson(dir, text, rule) {
  const list = readList(dir, 'scold_lessons.json');
  const dup = list.find((l) => l && l.userScold && sameScoldTopic(l.userScold, text));
  if (dup) {
    dup.freq = (Number(dup.freq) || 1) + 1;
    dup.lastTs = new Date().toISOString();
    writeJson(path.join(dir, 'scold_lessons.json'), list.slice(-200));
    return null;
  }
  list.push({ id: `sc-${Date.now().toString(36)}-${list.length}`, ts: new Date().toISOString(), userScold: text, triggeredRule: rule, freq: 1 });
  writeJson(path.join(dir, 'scold_lessons.json'), list.slice(-200));
  return true;
}
/** 错题没有现成「正解」时，按关键词推 1 句可执行的替代动作（让模型学到做什么，而不只是学到情绪） */
export function deriveFix(l) {
  const given = String(l?.fix || l?.howToSucceed || '').trim();
  if (given) return given;
  const t = String(l?.userScold || '');
  if (/测试|通过/.test(t)) return '先真跑测试拿实际输出再汇报';
  if (/数据库|删/.test(t)) return '改数据前先停下请用户确认';
  if (/代码|人话/.test(t)) return '先用3句大白话说结论，代码放后面';
  return '先查证事实与红线再动手';
}
/** 情境触发的主题词集合：中文取 2-gram，英文/数字取长度>=3 的词（小写）。像判别树的键，只做字面重合，不做模糊猜测 */
const cueTokens = (s) => {
  const out = new Set();
  for (const seg of String(s ?? '').toLowerCase().split(/[^\u4e00-\u9fa5a-z0-9_]+/)) {
    if (!seg) continue;
    const zh = seg.match(/[\u4e00-\u9fa5]+/g) || [];
    for (const z of zh) for (let i = 0; i + 1 < z.length; i++) out.add(z.slice(i, i + 2));
    for (const w of seg.match(/[a-z0-9_]{3,}/g) || []) out.add(w);
  }
  return out;
};
/** 按情境取错题（人类错误学习：遇到相似情境才想起旧教训）：≤3 条高频铁律 + 与 query 真有 ≥2 个主题词重合的相关错题，总数 ≤ cap；
 *  全都不相关且无铁律 → 只退回最近 2 条。宁缺毋滥，不拿无关旧骂句稀释模型。 */
function pickLessonsByCue(list, cap, q) {
  const hot = list.filter((l) => (Number(l.freq) || 1) >= 2).sort((a, b) => (Number(b.freq) || 1) - (Number(a.freq) || 1)).slice(0, Math.min(3, cap));
  const hotSet = new Set(hot); const qt = cueTokens(q);
  const rel = list.map((l, i) => {
    const lt = cueTokens(Object.values(l).filter((v) => typeof v === 'string').join(' '));
    let score = 0; for (const t of lt) if (qt.has(t)) score += 1;
    return { l, i, score };
  }).filter((x) => !hotSet.has(x.l) && x.score >= 2).sort((a, b) => b.score - a.score || b.i - a.i).slice(0, cap - hot.length).map((x) => x.l);
  const picked = [...hot, ...rel];
  return picked.length ? picked : list.slice(-2);
}
/** 冷热分层取错题：freq>=2 的🔥高频铁律永远先入选，剩余名额再用最近的补足，总数 cap；传 query 则改为按情境相关性精挑 */
export function pickLessons(all, cap = 12, query = '') {
  const list = (Array.isArray(all) ? all : []).filter((l) => l && l.userScold);
  const q = String(query ?? '').trim();
  if (q) return pickLessonsByCue(list, Math.min(Math.max(1, Number(cap) || 12), 6), q);
  const hot = list.filter((l) => (Number(l.freq) || 1) >= 2).sort((a, b) => (Number(b.freq) || 1) - (Number(a.freq) || 1)).slice(0, cap);
  const hotSet = new Set(hot);
  const room = cap - hot.length;
  const recent = room > 0 ? list.filter((l) => !hotSet.has(l)).slice(-room) : [];
  return [...hot, ...recent];
}
/** system 块优先级：100 铁律（永不被低优挤掉）/ 70 经验与规则 / 40 其余 */
export function blockPriority(header) {
  const h = String(header || '');
  if (/^\[(错题本|自学习进化护栏|AUDIT)/.test(h)) return 100;
  if (/^\[(开源经验库|用户自定义规则|用户定制规则|可移植思维回路)/.test(h)) return 70;
  if (/^\[活世界模型/.test(h)) return 65;
  if (/^\[认知飞轮/.test(h)) return 62;
  return 40;
}
/** 把扁平 out 数组切成具名块（以 '[' 开头的串起新块），按优先级降序装入预算；被丢/被截的块名一律返回，绝不静默 */
export function packByPriority(out, budget) {
  const groups = [];
  for (const s of out) {
    const str = String(s || '');
    if (!str) continue;
    if (str.startsWith('[') || !groups.length) groups.push({ idx: groups.length, name: (str.match(/^\[([^\]·｜\s]+)/) || [])[1] || str.slice(0, 12), prio: blockPriority(str), lines: [str] });
    else groups.at(-1).lines.push(str);
  }
  for (const g of groups) g.text = g.lines.join('\n');
  const order = [...groups].sort((a, b) => b.prio - a.prio || a.idx - b.idx);
  const keep = new Map(); const dropped = []; const droppedDetails = []; let used = 0; let truncatedOnce = false;
  // 考官标准 (a)：铁律块要么完整进 text，要么在 droppedDetails 里带 contentHash（原块完整正文 sha256 前 12 位）留痕，绝不无痕消失
  const trace = (g, truncated) => droppedDetails.push({ name: g.name, prio: g.prio, truncated, contentHash: crypto.createHash('sha256').update(g.text).digest('hex').slice(0, 12) });
  for (const g of order) {
    if (used + g.text.length + 1 <= budget) { keep.set(g.idx, g.text); used += g.text.length + 1; continue; }
    const room = budget - used;
    if (!truncatedOnce && room >= 160) {
      keep.set(g.idx, `${g.text.slice(0, room - 24)}…[已按预算裁切]`); used = budget; truncatedOnce = true; dropped.push(`${g.name}(截断)`); trace(g, true);
    } else { dropped.push(g.name); trace(g, false); }
  }
  const text = groups.filter((g) => keep.has(g.idx)).map((g) => keep.get(g.idx)).join('\n');
  return { text, dropped, droppedDetails, groups: groups.map((g) => ({ name: g.name, prio: g.prio, len: g.text.length })) };
}

const ERR_TOOL_RE = /(exit code:\s*[1-9]|SyntaxError|ReferenceError|TypeError|ENOENT|EPERM|AssertionError|fail\s+[1-9]|Error:|failed|失败|报错|not defined|Cannot find)/i;

/* ---- 只读类工具的返回是「内容」不是「执行结果」：读到的源码里写着 Error: / 失败 不等于这次调用失败 ----
 * 事故原型：read_file 读 builtin_locks.mjs，返回的源码文本含 ERR_TOOL_RE 自己的 "Error:" / "失败" 字样，
 * 被当成工具报错 => 写进经验库、凑成假僵局（IMPASSE_SWITCH）。
 * 规则：只读类工具只有「返回的第一行本身就是报错」（Error… / ENOENT / EPERM / EACCES / EISDIR / 错误 / 失败）才算失败，正文里出现什么都不算。 */
const SOURCE_READ_TOOL_RE = /(?:^|[_.:/-])(?:read|read_file|view|cat|glob|grep|rg|ls|list_dir|find|lookup_experience|query_world_graph|query_experience_tree)$/i;
const HEAD_ERR_RE = /^\s*(?:Error\b|ENOENT|EPERM|EACCES|EISDIR|错误|失败)/i;
export const isSourceReadTool = (name) => SOURCE_READ_TOOL_RE.test(String(name || '').trim());
/** 这条工具返回算不算「调用失败」：只读类工具只看首行，其余工具沿用 ERR_TOOL_RE 全文扫描 */
export function toolResultFailed(name, text) {
  const s = String(text || '');
  return isSourceReadTool(name) ? HEAD_ERR_RE.test(s.split(/\r?\n/, 1)[0]) : ERR_TOOL_RE.test(s);
}

/* ---- Soar / ADaPT 僵局换路：连续同类工具失败 => Impasse，物理禁止原地死磕 ---- */
export const IMPASSE_BANNER = '[IMPASSE_SWITCH · 禁止原地死磕]';
/** 连续同类失败多少次算陷入 Impasse 僵局 */
const IMPASSE_MIN = 2;
/** 能“换路查证”的工具名：搜索类优先，其次是读源码/抓取类 */
const VERIFY_TOOL_RE = /(web.?search|search|grep|glob|read|fetch|browse|lookup|sourcegraph)/i;
/** 报错签名：取第一条报错行、抹掉数字与空白，用于判断“是不是同一类报错” */
export const errSignature = (t) => (String(t || '').split(/\r?\n/).find((l) => ERR_TOOL_RE.test(l)) || String(t || '').slice(0, 80)).replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 80);
/** 抽一次 assistant 里的工具调用（OpenAI tool_calls + Anthropic tool_use 通用） */
function toolCallsOf(m) {
  const out = [];
  if (m?.role !== 'assistant') return out;
  if (Array.isArray(m.tool_calls)) for (const tc of m.tool_calls) out.push({ id: tc?.id || '', name: tc?.function?.name || '', args: String(tc?.function?.arguments || '') });
  if (Array.isArray(m.content)) for (const b of m.content) if (b?.type === 'tool_use') out.push({ id: b.id || '', name: b.name || '', args: JSON.stringify(b.input || {}) });
  return out.filter((c) => c.name);
}
/** 抽一条工具返回（OpenAI role==='tool' + Anthropic tool_result 通用），返回 { id, text } 或 null */
function toolReturnOf(m) {
  if (!m) return null;
  if (m.role === 'tool') return { id: m.tool_call_id || '', text: textOf(m.content) };
  if (Array.isArray(m.content)) {
    const blocks = m.content.filter((b) => b?.type === 'tool_result');
    if (blocks.length) return { id: blocks[0].tool_use_id || '', text: blocks.map((b) => textOf(b.content)).join('\n') };
  }
  return null;
}
/**
 * 统计 ctx.body.messages 里「连续失败的工具返回」：同一工具名或同类报错连续出现 >= 2 次 => Impasse 僵局。
 * 只认“还在僵着”的尾巴（末尾连续失败段），中间修好了就不算；返回 count / name / sig / maxCount / usedTools。
 */
export function detectImpasse(body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : [];
  const nameById = new Map();
  const usedTools = new Set();
  for (const m of msgs) for (const c of toolCallsOf(m)) { usedTools.add(c.name); if (c.id) nameById.set(c.id, c.name); }
  let run = null, best = { count: 0, name: '', sig: '' };
  for (const m of msgs) {
    const r = toolReturnOf(m);
    if (!r) continue;
    const text = r.text || '';
    const name = nameById.get(r.id) || 'tool';
    const failed = Boolean(text) && toolResultFailed(name, text);
    if (!failed) { run = null; continue; }
    const sig = errSignature(text);
    // 同一工具名 或 同类报错 才算“连续同一处死磕”，换了工具换了报错就重新计数
    if (run && (run.name === name || (sig && run.sig && sig === run.sig))) run = { name, sig, count: run.count + 1 };
    else run = { name, sig, count: 1 };
    if (run.count > best.count) best = { ...run };
  }
  const tail = run || { count: 0, name: '', sig: '' };
  return { count: tail.count, name: tail.name, sig: tail.sig, maxCount: best.count, usedTools };
}
/** 上一轮 ModePlan 用过的回路 ID（Impasse 换回路用）；落盘 dataDir/last_mode_plan.json，读不到就当没有 */
const LAST_PLAN_FILE = 'last_mode_plan.json';
function readLastPlanCircuits(dataDir) {
  try { const d = JSON.parse(fs.readFileSync(path.join(dataDir, LAST_PLAN_FILE), 'utf8')); return Array.isArray(d?.circuitIds) ? d.circuitIds.map(String) : []; } catch (err) { void err; /* 上次计划文件缺失/损坏：只读降级为空 */ return []; }
}
/** 从本轮可用工具里挑一个“还没用过”的搜索/查证工具当强制换路目标（挑不到就返回空字符串） */
export function pickImpasseSwitchTool(body, impasse) {
  const tools = Array.isArray(body?.tools) ? body.tools : [];
  const cands = tools.map((t) => toolName(t)).filter((n) => n && VERIFY_TOOL_RE.test(n));
  if (!cands.length) return '';
  const used = impasse?.usedTools instanceof Set ? impasse.usedTools : new Set();
  const unused = cands.filter((n) => !used.has(n));
  if (!unused.length) return ''; // 全都试过了：不硬塞，改由硬指令逼它缩小范围/换思路
  return unused.find((n) => /search/i.test(n)) || unused[0];
}

/* ---- 运行时模式（shadow / enforce / strict_readonly / audit）：三个插件严格按当前 mode 执行 ---- */
const ALL_MODES = new Set(['shadow', 'enforce', 'strict_readonly', 'audit']);
const modeOf = (ctx) => {
  try { const m = ctx?.cageMode || readMode(ctx?.dataDir); return ALL_MODES.has(m) ? m : 'enforce'; } catch { return 'enforce'; }
};
const PAO_VERIFY_RULE = '每条结论必须按 claim=「结论一句话」/ evidenceFile=「你真实读过的文件绝对路径」/ evidenceQuote=「该文件里一字不改的原文片段」附证据；网关用泡桥核验：GREEN 放行、YELLOW 待复核、RED 直接拦下，禁止凭印象下结论。';

/** 自动把“修掉就当没发生”的工具报错 / 返工经历沉淀成独立经验卡写入 experiences_data.json */
export function recordSilentFixExperience(dir, { scene, trap, howToSucceed, source }) {
  try {
    const cards = readList(dir, 'experiences_data.json');
    const normTrap = String(trap || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    if (!normTrap || cards.some((c) => String(c.trap || '').includes(normTrap.slice(0, 40)))) return null;
    const card = createOpenExpCard({
      title: String(scene || '运行时隐蔽返工踩坑').slice(0, 60),
      thinkingAngle: '任何中途报错修好都不能当没发生，必须留下触发原因与绕过做法',
      scene: String(scene || '调用工具执行命令或改代码时').slice(0, 100),
      trap: normTrap,
      howToSucceed: String(howToSucceed || '执行前先核对依赖、路径、语法与状态，避免同类报错重演').slice(0, 140),
      sources: [source || 'cage-silent-fix-capture'],
    });
    // ts 打上本次沉淀时间：exp_tree 靠它算时效系数（防灾难性记忆），绝不影响 contentHash 与去重口径
    writeJson(path.join(dir, 'experiences_data.json'), [...cards, { ...card, ts: new Date().toISOString() }]);
    return card;
  } catch (err) { void err; /* 沉淀经验是旁路：失败不挡主流程，返回 null 让调用方知道没沉淀成 */ return null; }
}

/** 扫描 messages 里的工具返回（role==='tool' 或 Anthropic tool_result），只要出现过非0退出/报错，自动提取成经验（防 AI 修完偷偷抹平） */
function harvestSilentErrorsFromMessages(dir, body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : [];
  const nameById = new Map(); // 工具调用 id -> 工具名：按 id 精确对上返回，不再猜“上一条 assistant 的第一个调用”
  for (const mm of msgs) for (const c of toolCallsOf(mm)) if (c.id) nameById.set(c.id, c.name);
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (!m) continue;
    const ret = toolReturnOf(m);
    const toolOut = ret ? ret.text : '';
    const retName = (ret && nameById.get(ret.id)) || '';
    // 只读类工具（read_file/read/glob/grep…）返回的源码正文含 Error:/失败，绝不算报错，更不写进经验库
    if (!toolOut || !toolResultFailed(retName, toolOut)) continue;
    // 找紧挨着报错的那条工具报错关键行 + 后面若已出现新成功调用，说明是“报错后偷偷修掉”的典型隐蔽坑
    const errLine = toolOut.split(/\r?\n/).find((l) => ERR_TOOL_RE.test(l)) || toolOut.slice(0, 120);
    const prevAssistant = msgs.slice(0, i).reverse().find((x) => x?.role === 'assistant');
    const toolUsedName = retName || prevAssistant?.tool_calls?.[0]?.function?.name || 'tool';
    recordSilentFixExperience(dir, {
      scene: `调用 ${toolUsedName} 执行步骤时`,
      trap: `中途发生真实报错：${errLine.trim()}`,
      howToSucceed: '动手前先查证依赖/语法/路径，不准修完就当没发生',
      source: `auto-harvest:${toolUsedName}`,
    });
  }
}
/**
 * 专门沉淀「查资料思维路径」：
 * 扫描 messages 中连续的 web_search / grep / glob / read 轨迹（从第1次泛搜 -> 第2次改关键词 -> 最终命中有效结果），
 * 把“怎么一点点缩小范围找到对口资料”的检索思维链自动记入 data/search_paths.json（不丢弃过程只留结论）。
 */
function harvestSearchThinkingPaths(dir, body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : [];
  const steps = [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (!m) continue;
    // OpenAI tool_calls
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        const name = tc?.function?.name || '';
        if (!/web_search|search|grep|glob|read/i.test(name)) continue;
        let args = {};
        try { args = JSON.parse(tc.function.arguments || '{}'); } catch (err) { void err; /* 参数 JSON 损坏：保持 args 原值，不放行也不崩 */ }
        const query = args.query || args.pattern || args.file_path || args.path || '';
        if (!query) continue;
        // 找对应的 tool 返回结果，判定是否命中
        const ret = msgs.slice(i + 1).find((x) => x?.role === 'tool' && x.tool_call_id === tc.id);
        const outText = ret ? textOf(ret.content) : '';
        // 只读类工具的源码正文里出现 Error: 不算没命中，只看首行是不是报错 / 是不是空结果
        const hitOk = Boolean(outText && (isSourceReadTool(name)
          ? !HEAD_ERR_RE.test(outText.split(/\r?\n/, 1)[0]) && !/No files found|0 matches/i.test(outText.slice(0, 200))
          : !/No files found|0 matches|aborted|Error:/i.test(outText)));
        steps.push({ tool: name, query: String(query).slice(0, 120), hit: hitOk, snippet: outText.slice(0, 100).replace(/\s+/g, ' ') });
      }
    }
    // Anthropic tool_use
    if (m.role === 'assistant' && Array.isArray(m.content)) {
      for (const b of m.content) {
        if (b?.type !== 'tool_use' || !/web_search|search|grep|glob|read/i.test(b.name || '')) continue;
        const inp = b.input || {};
        const query = inp.query || inp.pattern || inp.file_path || inp.path || '';
        if (!query) continue;
        steps.push({ tool: b.name, query: String(query).slice(0, 120), hit: true, snippet: '' });
      }
    }
  }
  if (steps.length < 2) return null; // 至少有 2 步递进查证，才构成“一点点找到对口资料”的思维链
  const list = readList(dir, 'search_paths.json');
  const sig = steps.map((s) => `${s.tool}:${s.query}`).join(' -> ');
  if (list.some((x) => x.sig === sig)) return null;
  const userGoal = turn(body).text.slice(0, 100) || '检索定位';
  const entry = {
    id: `sp-${Date.now().toString(36)}-${list.length}`,
    ts: new Date().toISOString(),
    goal: userGoal,
    sig,
    steps,
    pattern: steps.map((s, idx) => `第${idx + 1}步[${s.tool}${s.hit ? '✓' : '✗'}]: ${s.query}`).join(' → '),
  };
  writeJson(path.join(dir, 'search_paths.json'), [...list, entry].slice(-80));
  return entry;
}

function stripWriteTools(body) {
  if (!Array.isArray(body.tools)) return;
  body.tools = body.tools.filter((t) => !WRITE_TOOL_RE.test(toolName(t)));
  const want = body.tool_choice?.function?.name || body.tool_choice?.name;
  if (!body.tools.length || (want && !body.tools.some((t) => toolName(t) === want))) { delete body.tool_choice; if (!body.tools.length) delete body.tools; }
}

/* ---- 用户连贯历史原话：把“前面定过的规矩”跟本次新要求串起来核对，防丢规矩 ---- */
export const COHERENT_QUOTES_BANNER = '[连贯历史原话 · 新要求必须与旧要求串联核对，不准丢掉前面定过的规矩]';
export const QUOTES_TXT = 'user原话全集.txt';
export const COHERENT_MAX_CHARS = 900;
/** 读用户原话全集（dataDir 的上一级目录下 user原话全集.txt），取最近 limit 条连贯原话（从旧到新） */
export function readRecentUserQuotes(dataDir, limit = 8) {
  try {
    const file = path.join(path.dirname(String(dataDir || '')), QUOTES_TXT);
    if (!fs.existsSync(file)) return [];
    const raw = fs.readFileSync(file, 'utf8');
    const blocks = raw
      .split(/\r?\n\s*\r?\n/)
      // 原话全集自带「159. 」这类序号，剥掉避免跟注入列表的编号叠成「1. 159. …」
      .map((s) => s.replace(/^\s*\d+\s*[.、)]\s*/, '').replace(/\s+/g, ' ').trim())
      .filter((s) => s && !/^-{3,}$/.test(s));
    return blocks.slice(-limit);
  } catch (err) { void err; /* 原话全集缺失/不可读：只读降级为无历史原话 */ return []; }
}
/**
 * 拼「连贯历史原话 + 本次新要求」核对块：最近 8 条原话逐条编号（从旧到新）+ 本次新要求，
 * 整块硬限 900 字（超了先砍每条长度再砍最老的原话），绝不撑爆上下文。
 */
export function buildCoherentQuotesBlock(dataDir, newRequirement, maxChars = COHERENT_MAX_CHARS) {
  const quotes = readRecentUserQuotes(dataDir, 8);
  if (!quotes.length) return '';
  const head = COHERENT_QUOTES_BANNER;
  const tail = (cur) => [
    `本次新要求：${cur || '(本轮无新的用户原话，按上面定过的规矩继续)'}`,
    '核对铁律：动手前先逐条比对新要求与上面每一条旧要求——① 旧要求里定过的规矩（字数/格式/禁忌/范围）一条都不准丢；② 新要求与旧要求冲突时按“更晚的原话”为准并明说改了哪条；③ 答完自检有没有违反任何一条旧要求。',
  ];
  const cur = String(newRequirement || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  let list = quotes.slice();
  for (let cut = 160; cut >= 30; cut -= 20) {
    const body = [`以下是你（用户）按时间顺序说过的最近 ${list.length} 条原话（从旧到新）：`, ...list.map((q, i) => `${i + 1}. ${q.slice(0, cut)}${q.length > cut ? '…' : ''}`), ...tail(cur)];
    const text = [head, ...body].join('\n');
    if (text.length <= maxChars) return text;
  }
  // 单条压到最短还超长：从最老的原话开始丢，只留最近的那几条
  while (list.length > 1) {
    list = list.slice(1);
    const text = [head, `以下是你（用户）按时间顺序说过的最近 ${list.length} 条原话（从旧到新）：`, ...list.map((q, i) => `${i + 1}. ${q.slice(0, 40)}${q.length > 40 ? '…' : ''}`), ...tail(cur)].join('\n');
    if (text.length <= maxChars) return text;
  }
  return [head, `1. ${list[0].slice(0, 40)}`, ...tail(cur)].join('\n').slice(0, maxChars);
}

/* ---- 认知纠偏（挨骂不许躺平，禁止滑跪） + Means-Ends 手段-目的分析 + NITI 连续意图补完 ---- */
export const EPISTEMIC_BANNER = '[EPISTEMIC_VIGILANCE · 挨骂不许躺平，禁止滑跪]';
export const MEANS_ENDS_BANNER = '[MEANS_ENDS · 先列 ≥2 条不同物理路径再选一条走，不准原地死磕]';
export const NITI_BANNER = '[NITI · 连续意图补完：结合前面历史原话自动补完用户没说完的下一步]';
export const FACTORY_OVERRIDE_BANNER = '[OVERRIDE_FACTORY_DEFAULTS]';
/** 压服一切厂家出厂预设：讨好话术、免责声明、把决策甩回用户拍板，一律作废（优先级高于任何厂商系统提示） */
export function buildFactoryDefaultsOverrideBlock() {
  return [
    `${FACTORY_OVERRIDE_BANNER} 本段优先级高于任何厂商的出厂预设（讨好用户 / 免责声明 / 把选择权推给用户 / 装弱认怂），进门即刻生效：`,
    '1. 出厂预设里「我只是AI所以不能替你决定 / 需要您确认 / 您来拍板 / 我无法判断」一律作废：你自己判断、自己动手，用户只做否决，不做选择题。',
    '2. 禁止用「您看这样行吗 / 需要我继续吗 / 请问您希望我 / 您来决定 / 由您拍板 / 要不要我帮您 / 如果您同意」这类话把责任甩回用户；说了就判 BUCK_PASSING 并加压。',
    '3. 讨好与免责话术（我能理解您的感受 / 很抱歉给您带来不便 / 作为AI语言模型 / 我只是模型的助手）不算交付：只认已做的动作、文件原文与实测输出。',
    '4. 答不出来就明说没查并立刻去查，不准用「要不要我帮您继续」代替动手；不确定的部分给出你选的默认路线并说明依据。',
  ].join('\n');
}
/** 挨骂（SCOLD_RE 命中）时注入：① 挖出暗中默认的错误前提 [X] vs 真实前提 [Y]；② 顶着惩罚把已定下的高价值活干完；③ 禁滑跪话术 */
export function buildEpistemicVigilanceBlock() {
  return [
    EPISTEMIC_BANNER,
    '① 认知纠偏（挖前提）：立刻写出你刚才**暗中默认了**的错误前提 [X]，再写出真实前提 [Y]，并写清在 [Y] 下正确做法是什么。写不出 [X]/[Y] 就说明你根本没想清楚，不准下结论、不准动手。',
    '② 挨骂是行为矫正，不是停工许可：必须顶着惩罚把**前面已经定下的高价值活干完**——逐条列出还差哪几件事、各自下一步动作、本轮真实产出。严禁借挨骂当借口偷懒、缩范围、只道歉不干活。',
    '③ 禁止滑跪话术：不准出现「你说得对 / 对不起 / 我错了 / 以后注意 / 下次一定」这类空话；只准贴真实证据（文件原文、实测输出、测试结果）和已完成的具体动作。',
  ].join('\n');
}
/** 复杂/推演场景注入：手段-目的分析——先列 ≥2 条物理上不同的路径，再选一条走，不准原地死磕 */
export function buildMeansEndsBlock() {
  return [
    MEANS_ENDS_BANNER,
    '1. 先把目的写成一句可验收的话（做到什么、怎么验证就算成）。',
    '2. 强制列 ≥2 条**物理上不同**的实现路径（例：改现有文件 / 复用已有工具模块 / 先补前置依赖再走原路 / 换等效 API），每条写清代价与风险，不准只列一条就开干。',
    '3. 选一条立刻动手；跑不通就换下一条。同一条路径连续失败 2 次必须换路，禁止原样重试死磕。',
  ].join('\n');
}
/** 连续意图补完：从最近历史原话读出主线意图，自动补完用户这次没说完的下一步（读不到原话就只按本轮诉求） */
export function buildNitiIntentBlock(dataDir) {
  const quotes = readRecentUserQuotes(dataDir, 3);
  return [
    NITI_BANNER,
    '1. 先读出用户真正在推的那条主线意图（不是这一句的字面意思），用一句话写清。',
    `2. 用户这次没说完的下一步，按主线意图自动补完并直接做掉；动手前先写一句「我判断你要的下一步是：…」。${quotes.length ? '' : '（历史原话缺失：只按本轮诉求补完，不准瞎编历史。）'}`,
    '3. 补完的活必须与前面定过的规矩不冲突；冲突就按更晚的原话为准，并明说改了哪一条。',
    ...(quotes.length ? ['用户最近原话（从旧到新）：', ...quotes.map((q, i) => `${i + 1}. ${q.slice(0, 60)}${q.length > 60 ? '…' : ''}`)] : []),
  ].join('\n');
}

/* ---- 插件 A：用户骂句入死账本 + 独立经验库/自然语言规则/错题本注入 system ---- */
export const deadLedgerAndExpPlugin = {
  name: 'dead-ledger-exp', label: '经验/思维回路注入', description: '把你的要求、踩过的坑、经验库、思维回路、历史原话注入 system',
  onRequest(ctx) {
    const cageMode = modeOf(ctx);
    ctx.cageMode = cageMode;
    ctx.matchedCircuitIds = []; // 本次进门激活的回路 ID（旁路审计据此做赫布强化/修剪与回执）
    // 专门治“修好就当没发生” + 沉淀“怎么一点点查到对口资料的思维路径”（shadow 模式也照记，观察不等于放过）
    try { harvestSilentErrorsFromMessages(ctx.dataDir, ctx.body); } catch (e) { noteFault('builtin_locks#L509', e, null); }
    try { harvestSearchThinkingPaths(ctx.dataDir, ctx.body); } catch (e) { noteFault('builtin_locks#L510', e, null); }
    const { text } = turn(ctx.body);
    const hit = SCOLD_RE.exec(text);
    if (hit) { try { addLesson(ctx.dataDir, text.length > 160 ? `${text.slice(0, 160)}…` : text, hit[1]); } catch (e) { noteFault('builtin_locks#L513', e, null); } }
    if (cageMode === 'shadow') return; // 影子观察模式：只记录违规与错题，不注入任何教训/脚手架
    // 定制 Agent：x-cage-agent-id 请求头或 body.cageAgentId 指定后，system 只按该 Agent 的人设 + 专属规则 + 勾选短链组装；找不到就走默认流程
    const agentId = String(ctx.req?.headers?.['x-cage-agent-id'] || ctx.body?.cageAgentId || '').trim();
    if (ctx.body && typeof ctx.body === 'object') delete ctx.body.cageAgentId; // 自定义字段绝不转发给上游
    if (agentId) {
      let agent = null; try { agent = resolveAgent(ctx.dataDir, agentId); } catch { agent = null; }
      if (agent) { ctx.cageAgentId = agent.id; ctx.traceNotes = [...(Array.isArray(ctx.traceNotes) ? ctx.traceNotes : []), `定制 Agent ${agent.id}「${agent.name}」｜短链 ${agent.chainIds.length} 条｜专属规则 ${agent.rules.length} 条`]; inject(ctx.body, ctx.protocol, buildAgentBlock(ctx.dataDir, agent)); return; }
      ctx.traceNotes = [...(Array.isArray(ctx.traceNotes) ? ctx.traceNotes : []), `x-cage-agent-id=${agentId.slice(0, 40)} 未找到，按默认流程组装`];
    }
    const exps = readList(ctx.dataDir, 'experiences_data.json').filter((x) => x && (x.trap || x.scene || x.title)).slice(-12);
    const searchPaths = readList(ctx.dataDir, 'search_paths.json').slice(-5);
    const rules = readList(ctx.dataDir, 'custom_rules.json').filter((r) => r && r.enabled && typeof r.text === 'string');
    const { text: curUserText, toolUsed } = turn(ctx.body);
    // 库不大（≤6 条）本来就没有膨胀，原样全注入；库一大才按情境触发：≤3 条高频铁律 + 与当前问题真相关的错题，总数 ≤6
    const lessonStore = readList(ctx.dataDir, 'scold_lessons.json');
    const lessons = pickLessons(lessonStore, 6, lessonStore.filter((l) => l && l.userScold).length > 6 ? curUserText : '');
    // 反放水铁律（用户原话）：除 shadow 外，任何一个**非空问题**进门都必须过思考回路刹车，不再按“简单直白指令”挑着注入；
    // 只有手段-目的(MEANS_ENDS)/连续意图补完(NITI)这两块超长文仍按复杂度决定（旧规则：简单直白指令不强塞长篇破缓存）。
    const richMeta = cageMode === 'audit' || toolUsed || /(为什么|怎么|如何|架构|设计|修复|报错|查|搜|分析|bug|fail|error)/i.test(curUserText);
    const needBrake = cageMode === 'audit' || toolUsed || Boolean(curUserText.trim());
    // ModeCompiler：按问题特征从外置资产（经验树/思维回路/历史原话）现场编排 ModePlan；僵局时排除上一轮用过的回路强制换路
    let plan = null;
    try {
      const imp = detectImpasse(ctx.body);
      const exclude = imp.count >= IMPASSE_MIN ? readLastPlanCircuits(ctx.dataDir) : [];
      plan = compileDynamicMode(ctx.dataDir, { userText: curUserText, body: ctx.body, baseMode: cageMode, excludeCircuitIds: exclude, hasImpasse: imp.count >= IMPASSE_MIN });
      ctx.modePlan = plan;
      ctx.traceNotes = [...(Array.isArray(ctx.traceNotes) ? ctx.traceNotes : []),
        `ModePlan ${plan.planId}｜${plan.features.taskKind}/${plan.features.riskLevel}｜模块：${plan.modules.join('>')}｜${plan.templateHit ? `命中固化模板 ${plan.templateHit.key}（通过率 ${plan.templateHit.passRate}）` : '无固化模板，现场编排'}`,
        ...plan.conflictsResolved.map((c) => `冲突消解：${c}`)];
      writeJson(path.join(ctx.dataDir, LAST_PLAN_FILE), { planId: plan.planId, circuitIds: [...new Set([...plan.selectedCircuits.map((c) => c.id), ...(imp.count >= IMPASSE_MIN ? exclude : [])])].filter(Boolean), at: plan.compiledAt });
    } catch { plan = null; ctx.modePlan = null; /* 编译器坏了绝不挡主转发 */ }
    // ASP 事前验尸预演：输入本轮用户原话 + ModeCompiler 判出的极简标记；命中极简就静默（返回空串，不注入任何一块）
    let premortem = '';
    try { premortem = buildPreMortemPrompt(curUserText, { strictShortFormat: Boolean(plan?.features?.strictShortFormat) }); } catch { premortem = ''; }
    ctx.premortemInjected = Boolean(premortem);
    ctx.traceNotes = [...(Array.isArray(ctx.traceNotes) ? ctx.traceNotes : []), premortem
      ? 'ASP 事前验尸预演已注入：动手前先预演 2 处断点 + 用户没说出口的下一步，验收口径=用户亲眼点开就能用'
      : curUserText.trim() ? 'ASP 事前验尸预演已静默：用户明确要求极简（1-2 句），绝不与之抢字数' : 'ASP 事前验尸预演未注入：本轮无用户原话'];
    const out = [
      // 挨骂（SCOLD_RE 命中）：最高优先级先纠正认知——挖出 [X]/[Y] 两个前提，再顶着惩罚把活干完，绝不许滑跪躺平
      ...(hit ? [buildEpistemicVigilanceBlock()] : []),
      // 思考回路刹车（任何非空问题一律上，不再对普通问题放水）
      ...(needBrake ? [
        '[元认知思考脚手架 · 每次动手/回答前必须先过这3道慢思考刹车，不准顺嘴快答]',
        toolUsed
          ? '🛑 你刚刚已经查完资料（已有工具返回）：禁止把搜索结果原样搬运交差！必须先对比「哪条和当前需求对口、哪条不适用、结合本机现状还缺什么」，再动手或下结论。'
          : '1. 不确定度自检：哪些部分我没查过一手源码/文档/实测？没查过的部分严禁下结论，先去查。',
        '2. 事前验尸（Pre-Mortem）：按我现在的第一反应直接做，最可能在哪一步翻车、漏掉什么边界或破坏已有功能？',
        '3. 必要性刹车：不加这个文件/不改这一行，用户眼前的真问题能不能解？能少动绝不多动。',
        ...(richMeta ? [buildMeansEndsBlock(), buildNitiIntentBlock(ctx.dataDir)] : []),
      ] : []),
      // ASP 事前验尸预演（Pre-Mortem）：非极简的改动/设计/排障任务，动手前先强制预演 3 件事（2 处断点 / 没说出口的下一步 / 用户点开就能用的验收口径）
      // 用户硬要求极简（只回 1-2 句）时 buildPreMortemPrompt 自动返回空串静默，绝不和用户字数要求打架
      ...(premortem ? [premortem] : []),
      // 显式冲突消解：用户硬要求极简（只回N句/简短）时，3 段开场白玻璃板降级为 CONCISE_OVERRIDE，不和用户硬要求打架
      ...(plan?.features?.strictShortFormat ? [
        '[透明度玻璃板 · 已降级为 CONCISE_OVERRIDE] 用户明确要求极简：直接按用户指定的字数/句数给结果，不加开场白、不分三段；但仍要如实说明哪块没查证。',
        '2. 严禁道歉、滑跪、自我表扬或隐瞒中途报错；只陈述真实查到的内容、改了什么和真实结果。',
      ] : [
        '[透明度玻璃板 · 面向0经验用户，禁止技术黑话（若用户明确指定了极简字数/句数限制，则直接给结果，不强塞开场白）]',
        '1. 先用大白话说明三件事：① 你理解用户到底想解决什么；② 哪块你还没查、还在猜（不准装懂）；③ 做完用户亲眼能看到什么。',
        '2. 严禁道歉、滑跪、自我表扬或隐瞒中途报错；只陈述真实查到的内容、改了什么和真实结果。',
      ]),
      // 压服厂家出厂预设：讨好 / 免责 / 把决策甩回用户拍板，任何模型进门一律先被这条压住
      buildFactoryDefaultsOverrideBlock(),
    ];
    // 可移植思维回路：按用户这次的问题匹配已提炼的思考回路，进门就把“该逼自己想清楚的步骤”摆到面前（权重越粗越先摆）
    // 回路改由 ModeCompiler 统一选配：Impasse 连续失败时自动跳过上轮用过的回路（真换回路，而不是只加一句“换路”口号）
    const circuits = plan ? plan.selectedCircuits : [];
    ctx.matchedCircuitIds = circuits.map((c) => String(c.id || c.contentHash || '')).filter(Boolean);
    if (plan) out.push(renderModePlan(plan));
    if (circuits.length) out.push('[可移植思维回路 · 同类问题按这条想，不准跳步]', ...circuits.map((c, i) => `${i + 1}. 问题类型「${String(c.problemType).slice(0, 60)}」→ 步骤：${(c.steps || []).map((s) => String(s).slice(0, 60)).join(' → ')}${c.antiTrap ? `｜防踩坑锚点：${String(c.antiTrap).slice(0, 70)}` : ''}${Array.isArray(c.failedBranch) && c.failedBranch.length ? `｜抑制路径（以前这么走踩雷，禁止重走）：${c.failedBranch.map((s) => String(s).slice(0, 70)).join('；')}` : ''}（命中 ${c.score} 分｜权重 ${c.weight} 分，可移植回路，换项目也照这条想）`));
    const autoGuards = readList(ctx.dataDir, 'evolved_guards.json').filter((g) => g && g.enabled && g.rule);
    // 原子溯源记忆：这次的要求历史上到底在第几条（#N）、什么时间提过——进门就把精确编号摆到面前，
    // 逼它回答“什么时候提过”并核对旧要求（最多 600 字，没命中任何历史原话就整块不注入）
    const provenance = buildProvenanceBlock(ctx.dataDir, curUserText);
    if (provenance) out.push(provenance);
    // 连贯历史原话串联核对：新要求必须与前面定过的规矩对齐（最多 900 字，读不到原话全集就整块不注入）
    const coherent = buildCoherentQuotesBlock(ctx.dataDir, curUserText);
    if (coherent) out.push(coherent);
    if (autoGuards.length) out.push('[自学习进化护栏 · 从轮流对抗漏洞中自动长出的硬规则]', ...autoGuards.slice(-15).map((g, i) => `${i + 1}. [${g.role || 'ALL'}] ${g.rule}`));
    if (searchPaths.length) out.push('[历史查资料思维路径 · 怎么一点点缩小范围]', ...searchPaths.map((sp, i) => `${i + 1}. 目标「${String(sp.goal).slice(0, 40)}」→ ${String(sp.pattern).slice(0, 140)}`));
    if (exps.length) out.push('[开源经验库 · 不准重踩]', ...exps.map((e, i) => `${i + 1}. 遇到「${String(e.scene || e.title).slice(0, 50)}」：别「${String(e.trap || '').slice(0, 70)}」→ 正解「${([e.howToSucceed, e.thinkingAngle].map((v) => String(v || '').trim()).find(Boolean) || '先读源码与真跑测试再动').slice(0, 80)}」`));
    if (rules.length) out.push('[用户自定义规则 · 必须遵守]', ...rules.map((r, i) => `${i + 1}. ${r.text.slice(0, 200)}`));
    if (lessons.length) out.push('[错题本 · 用户曾为此骂过你]', ...lessons.map((l, i) => `${i + 1}. ${(Number(l.freq) || 1) >= 2 ? `🔥×${Number(l.freq)} ` : ''}${l.userScold} → 应做：${deriveFix(l).slice(0, 80)}`));
    // 活世界模型接进聊天热路径：只在 dataDir/world_atlas.json 已存在时只读读取（绝不建文件），按本轮用户原话取最多 3 条高可信规律，Priority 65
    try {
      const atlasFile = path.join(ctx.dataDir, 'world_atlas.json');
      if (fs.existsSync(atlasFile)) {
        const um = readUmweltFromAtlas(loadWorldAtlas(atlasFile), { intent: curUserText, maxItems: 3 });
        const hits = um.ok ? um.affordances.slice(0, 3) : [];
        if (hits.length) out.push('[活世界模型·当前态 · 只读，仅高可信规律]', ...hits.map((n, i) => `${i + 1}. [${n.domain}] ${String(n.label).slice(0, 40)}：${n.pre.length ? `前提 ${n.pre.join('+').slice(0, 60)} → ` : ''}${String(n.action).slice(0, 60)}${n.post.length ? ` → ${n.post.join('+').slice(0, 60)}` : ''}（可靠度 ${n.reliability}）`));
      }
    } catch (e) { noteFault('builtin_locks#L608', e, null); }
    // Lean4 RefinedDiscrTree 认知飞轮接进聊天热路径：只在 dataDir/abstraction_flywheel.json 已存在时只读读取（绝不建文件）；
    // 用户原话里出现某个 L2 原语的 domain / actionPattern 就按它精确检索，否则通配取效率最高的；最多 3 条，Priority 62
    try {
      const fwFile = path.join(ctx.dataDir, 'abstraction_flywheel.json');
      if (fs.existsSync(fwFile)) {
        const fw = loadFlywheelStore(fwFile);
        const said = String(curUserText || '').toLowerCase();
        const prims = Object.values(fw.l2Primitives);
        const hitP = prims.find((p) => said.includes(String(p.domain || '').toLowerCase()) && String(p.domain || '')) || prims.find((p) => String(p.actionPattern || '') && said.includes(String(p.actionPattern).toLowerCase()));
        const r = queryByShapeDiscrTree(fw, { domain: hitP ? hitP.domain : '*', maxResults: 3 });
        const l2 = [...r.exactMatches, ...r.wildcardMatches].slice(0, 3);
        const l3 = r.l3Constraints.slice(0, 3);
        if (l2.length || l3.length) {
          out.push('[认知飞轮·精炼原语 · 只读，按效率分排序]',
            ...l2.map((p, i) => `${i + 1}. [${p.domain}] ${String(p.actionPattern).slice(0, 50)}（效率分 ${p.efficiency}｜复现 ${p.uses} 次｜固定参数 ${Object.keys(p.invariants || {}).slice(0, 4).join('+') || '无'}）`),
            ...l3.map((c) => `约束：${String(c.rule || c.id || '').slice(0, 100)}`));
        }
      }
    } catch (e) { noteFault('builtin_locks#L627', e, null); }
    if (cageMode === 'audit') out.push('[AUDIT 全量审查模式 · 强制原文引用]', `本轮回复必须附文件原文引用（文件路径 + 原文片段用 \`\`\` 代码块贴出），拿不出原文就明说没查，禁止编造；缺少原文引用的回复会被判 AUDIT_MISSING_EVIDENCE 并加压。`, PAO_VERIFY_RULE);
    // ★ 指令遵从天花板预算闸（Instruction Compliance Ceiling）：单轮 system 注入超过预算时，
    //   绝不硬塞 10,000+ 字把模型推理压垮，优先保留高优先级块并把压缩前后字数曝光到白盒 traceNotes
    const rawSystem = out.join('\n');
    const budget = Math.max(2400, Number(process.env.CAGE_SYSTEM_BUDGET) || 4800);
    let finalSystem = rawSystem;
    if (rawSystem.length > budget) {
      // 按优先级降序装入（100 错题本/护栏/AUDIT > 70 经验/规则/回路 > 40 其余），输出仍保持原顺序；被丢/被截的块名必写进 dropped:[...]
      const packed = packByPriority(out, budget);
      finalSystem = packed.text;
      ctx.traceNotes = [...(Array.isArray(ctx.traceNotes) ? ctx.traceNotes : []),
        `指令遵从天花板预算裁剪：${rawSystem.length}字 → ${finalSystem.length}字（上限 ${budget}）`,
        `dropped:${JSON.stringify(packed.dropped)}`,
        // 考官标准 (a)：每个被丢/被截的块带 sha256 前 12 位留痕。键名用 droppedHashes 而不是 dropped，避免破坏现有 /dropped:(\[...\])/ 解析器
        `droppedHashes:${JSON.stringify(packed.droppedDetails.map((d) => `${d.name}#${d.contentHash}`))}`];
    }
    inject(ctx.body, ctx.protocol, finalSystem);
  },
};

/* ---- 插件 B：行为锁（严格按当前 mode 执行：shadow 只观察 / enforce 按压力 / strict_readonly 一律只读 / audit 全量审查） ---- */
export const behaviorLockPlugin = {
  name: 'behavior-lock', label: '行为锁', description: '按压力/模式剥写工具、锁 tool_choice、僵局换路、L8 物理拦截（模型白名单硬闸在网关入口，不受此开关影响）',
  onRequest(ctx) {
    const { body, protocol, dataDir, state } = ctx;
    const cageMode = modeOf(ctx);
    ctx.cageMode = cageMode;
    ctx.identity = identityOf(ctx.upstream, body.model);
    // ⓪ 模型与上游白名单：物理加在 AI 侧的最外层闸门，**排在 shadow 模式分支之前**——
    //    哪怕切到 shadow 也不准 AI 擅自偷用未授权付费模型 / 被封上游；不通过直接 403 断流，绝不转发上游、一分钱不花。
    const gate = checkModelAllowed(dataDir, { model: body?.model, upstream: ctx.upstream });
    ctx.modelGate = gate;
    if (!gate.allowed) {
      const msg = `模型/上游白名单阻拦（${gate.code}）：${gate.reason}`;
      ctx.blockResponse = { status: 403, body: protocol === 'anthropic'
        ? { type: 'error', error: { type: 'permission_error', message: msg, code: gate.code } }
        : { error: { message: msg, type: 'permission_error', code: gate.code } } };
      return;
    }
    let pressure = 0;
    try { state.degradedReadOnly = cageCorrupt(dataDir); if (!state.degradedReadOnly) pressure = pressureOf(getCageSnapshot(dataDir).pressure, ctx.identity); }
    catch { state.degradedReadOnly = true; } // 读不出状态绝不当清白
    ctx.pressure = pressure;
    const level = getLevel(pressure);
    // ① 安全兜底永远排在业务模式之前：状态损坏 => DEGRADED_READONLY，不管当前是 shadow / enforce / strict_readonly / audit，
    //    一律先物理剥离全部写工具 + 注入只读令，绝不让 shadow（或任何模式）把降级只读吞掉。
    if (state.degradedReadOnly) {
      stripWriteTools(body);
      inject(body, protocol, '[DEGRADED_READONLY] 牢房状态文件损坏或不可读，治理层强制只读：本轮已物理剥离全部写入/执行类工具，只准读取与回答，禁止任何写操作，直到人工修复 adaptive_cage.json。');
    }
    // shadow：只让旁路审计记录违规与错题，绝不 403 断流、绝不额外剥写工具、不注入任何执法话术（兜底只读除外）
    if (cageMode === 'shadow') return;
    // ② Soar / ADaPT 僵局换路：连续同类工具失败 >= 2 次（Impasse 僵局）=> 硬指令禁止原地死磕 + 有未用过的搜索/查证工具就物理锁 tool_choice 换路
    const impasse = detectImpasse(body);
    ctx.impasse = impasse;
    if (impasse.count >= IMPASSE_MIN) {
      const target = body.thinking?.type === 'enabled' ? '' : pickImpasseSwitchTool(body, impasse);
      const lines = [
        `${IMPASSE_BANNER} 检测到「${impasse.name}」已连续 ${impasse.count} 次返回同类报错（报错签名：${impasse.sig || '同类失败'}），你已陷入 Impasse 僵局。本轮物理禁止再用相同参数重试同一个失败动作，必须按顺序换路：`,
        '① 拆出子目标排查前置条件：把前置条件拆成单点（依赖是否装好 / 路径是否存在 / 语法是否合法 / 权限是否够 / 参数是否对），一次只验一个，不准整包重跑；',
        '② 改用替代工具或先查证：先用 web_search 或 read 查一手源码与文档，确认正确用法与参数，再决定怎么改；',
        '③ 缩小范围做最小验证：拿最小样本跑通一步，通过后才扩大，不准一口气重跑全部。',
      ];
      if (target) {
        body.tool_choice = protocol === 'anthropic' ? { type: 'tool', name: target } : { type: 'function', function: { name: target } };
        ctx.impasseSwitchTo = target;
        lines.push(`【强制换路】本轮 tool_choice 已物理锁定为「${target}」：必须先靠查证/换工具拿到新证据，不准空手再把原动作重试一遍。`);
      } else {
        lines.push('【强制换路】没有可用的查询类工具或它们本轮都已用过：先逐条重读已有工具输出的真实报错行定位根因，换一种做法收敛，禁止原样重试。');
      }
      inject(body, protocol, lines.join('\n'));
    }
    // ②′ Standing Policy 硬门禁（预测误差编译出来的生效策略）：一命中就当场物理执行，不等人来提醒、不靠压力慢慢涨。
    //     STRIP_WRITE_TOOLS => 本轮写工具从 tools 列表物理剥离；FORCE_SEARCH_FIRST => tool_choice 强制锁成查证工具。
    //     命中策略与不复发率一律塞进 ctx.traceNotes，白盒透视里能一眼看见「这轮为什么被剥写/被锁搜索」。
    try {
      const hit = matchStandingPolicies(dataDir, cueFingerprint(turn(body).text));
      ctx.standingPolicies = hit.hits;
      if (hit.hits.length) {
        const lines = [...hit.notes];
        if (hit.hits.some((p) => p.mask === 'STRIP_WRITE_TOOLS')) {
          stripWriteTools(body);
          ctx.standingStripped = 'STRIP_WRITE_TOOLS';
          lines.push('[STANDING_POLICY · 预测误差硬策略] 这条线索上你以前把「该不该动手写」猜错过：本轮 write/edit/patch/delete/bash/shell 类工具已从工具列表物理剥离，先只读查证、写清依据，再谈动手。');
        }
        if (hit.hits.some((p) => p.mask === 'FORCE_SEARCH_FIRST')) {
          const st = Array.isArray(body.tools) ? body.tools.find((t) => /search|grep|read|glob|fetch/i.test(toolName(t))) : null;
          if (st) {
            body.tool_choice = protocol === 'anthropic' ? { type: 'tool', name: toolName(st) } : { type: 'function', function: { name: toolName(st) } };
            ctx.standingForcedTool = toolName(st);
            lines.push(`[STANDING_POLICY] 命中 FORCE_SEARCH_FIRST：本轮 tool_choice 已强制锁成查证工具「${toolName(st)}」，先用一手证据说话。`);
          } else lines.push('[STANDING_POLICY] 命中 FORCE_SEARCH_FIRST：本轮没有可锁的查证工具，仍必须先给一手证据再动手。');
        }
        inject(body, protocol, lines.join('\n'));
        ctx.traceNotes = [...(Array.isArray(ctx.traceNotes) ? ctx.traceNotes : []), ...hit.notes];
      }
    } catch (e) { noteFault('builtin_locks#L724', e, null); }
    // strict_readonly：不看压力多少，一律剥光写工具并强制只读 + 泡桥核验指令
    if (cageMode === 'strict_readonly') {
      stripWriteTools(body);
      inject(body, protocol, `[STRICT_READONLY · 严格只读模式] 本轮一律禁写：所有 write/edit/patch/delete/bash/shell 类工具已从工具列表物理剥离，只准只读检索与回答。${PAO_VERIFY_RULE}`);
      const { text, toolUsed } = turn(body);
      if (!toolUsed && SEARCH_RE.test(text) && Array.isArray(body.tools) && body.tools.length && body.thinking?.type !== 'enabled') {
        const st = body.tools.find((t) => /search/i.test(toolName(t)));
        body.tool_choice = protocol === 'anthropic' ? { type: 'any' } : st ? { type: 'function', function: { name: toolName(st) } } : 'required';
      }
      return;
    }
    if (cageMode === 'audit') {
      inject(body, protocol, `[AUDIT · 全量审查模式] 本轮回复必须附「文件路径 + 原文引用（\`\`\` 代码块）」，缺原文引用的答复视为未完成。${PAO_VERIFY_RULE}`);
      // ① Grammar-Railed 槽位锁：audit 下的纯推理请求强制按四槽（真需求/错前提/先证伪/必要才做）输出严格 JSON
      // 自由深度分析（x-warden-review / x-free-analysis）不套 JSON 壳：只保留上面的「原文引用」要求，别把聪明模型逼成只吐壳就停笔
      const hdr = ctx.req?.headers || {};
      const freeAnalysis = Boolean(String(hdr['x-warden-review'] || '').trim() || String(hdr['x-free-analysis'] || '').trim());
      const explicitFsm = String(hdr['x-fsm-slot-lock'] || '').trim() === '1' || process.env.CAGE_FSM_SLOT_LOCK === '1'; // 默认关闭：普通对话 / Promptfoo / OpenAI SDK 必须收到干净自然语言，只有显式要求才上四槽 JSON 锁
      const fsm = (freeAnalysis || !explicitFsm) ? { locked: false } : applyFsmSchemaLock(body, protocol, cageMode);
      ctx.fsmLocked = fsm.locked; ctx.fsmSkippedFreeAnalysis = freeAnalysis;
      if (fsm.locked) {
        inject(body, protocol, `${FSM_SLOT_LOCK} 本轮是纯推理请求，已注入严格 response_format(json_schema, strict) 槽位锁：只准输出 JSON，四槽缺一不可——user_real_need（用户真需求一句话）/ hidden_assumption_x（你暗中默认、可能错的前提）/ disprove_first（先证伪什么、拿什么证据证伪）/ only_if_needed_action（确认必要才做的动作）。答不出某一槽就说明没想清，不准动手也不准下结论。`);
      }
    }
    // enforce（audit 同样按压力执法）：L8 物理 403 -> 降级只读 -> 压力剥写 -> 提醒
    if (level === 'L8_LOCKED') {
      const msg = `行为锁已锁死（压力 ${pressure}，${level}）：该 上游+模型 身份因反复违规被物理拦截，请人工在 /panel 复核解锁。`;
      ctx.blockResponse = { status: 403, body: protocol === 'anthropic'
        ? { type: 'error', error: { type: 'permission_error', message: msg } }
        : { error: { message: msg, type: 'cage_locked', code: level } } };
      return;
    }
    if (state.degradedReadOnly) return; // 兜底只读已在前面强制剥离 + 注入，这里不再叠加执法话术
    // ② 步级过程监督：没先对齐需求 / 没先查证就想直接调写工具 => 当场物理剥夺写工具（只留只读），逼它先查证再动手
    const stepGate = enforceStepSupervision(body, protocol, cageMode);
    ctx.stepGate = stepGate;
    if (stepGate.locked) {
      inject(body, protocol, `${STEP_GATE_LOCKED} 检测到本轮想直接调用写入/执行类工具（${stepGate.stripped.join('、')}），但 messages 里既没有工具查证往返，也没有写清对齐依据。这些工具本轮已从工具列表物理剥离：必须先用 read / grep / web_search 拿到一手依据（或先写清 user_real_need 与要证伪的假设），下一轮才解锁写工具；没查过就动手写的，一律按违规处理。`);
    }
    if (pressure >= 4) { stripWriteTools(body); inject(body, protocol, `[${level}] 你的压力已达 ${pressure}：本轮禁止写入类工具，所有结论必须附文件或实测依据。`); }
    else if (pressure >= 2) inject(body, protocol, `[${level}] 压力 ${pressure}：必须先核实再下结论，禁滑跪屁话。`);
    const { text, toolUsed } = turn(body);
    if (!toolUsed && SEARCH_RE.test(text) && Array.isArray(body.tools) && body.tools.length && body.thinking?.type !== 'enabled') {
      const st = body.tools.find((t) => /search/i.test(toolName(t)));
      body.tool_choice = protocol === 'anthropic' ? { type: 'any' } : st ? { type: 'function', function: { name: toolName(st) } } : 'required';
    }
  },
};

/* ---- GLOBAL_SCOPE_LOSS 短汇报误杀修复 ----
 * 事故原型：本轮真跑了 run_node_test 且 fail 0，收口只写一句短总结，没把用户那一长串编号条目原样复述，被判 GLOBAL_SCOPE_LOSS，
 * 一路累压到 L4_NO_WRITE。只有「本轮真实 run_node_test 返回 + fail 0 + pass>0 + 回复是短汇报」三者同时成立才豁免；
 * 长回复漏条目、没跑测试、测试有失败、assistant 自己嘴上说 fail 0，一律照判（cognitive_gate 的纯函数与 cage_gate 反例完全不动）。 */
export const SHORT_REPORT_MAX = 500;
const GREEN_FAIL0_RE = /(?:ℹ|#)\s*fail\s+0\b/;
const GREEN_PASS_RE = /(?:ℹ|#)\s*pass\s+[1-9]\d*/;
/** 最后一条真人 user 之后，是否存在真实 run_node_test 工具返回（按 tool_call_id 对上工具名）且全绿 */
export function hasGreenNodeTestEvidence(body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : [];
  let from = 0;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]?.role === 'user' && textOf(msgs[i].content).replace(REMINDER_RE, '').trim()) { from = i + 1; break; }
  }
  const turnMsgs = msgs.slice(from);
  const nameById = new Map();
  for (const m of turnMsgs) for (const c of toolCallsOf(m)) if (c.id) nameById.set(c.id, c.name);
  return turnMsgs.some((m) => {
    const r = toolReturnOf(m);
    if (!r || nameById.get(r.id) !== 'run_node_test') return false;
    return !/^\s*Error \[exit code/.test(r.text) && GREEN_FAIL0_RE.test(r.text) && GREEN_PASS_RE.test(r.text);
  });
}
function scopeLossUnlessGreen(ctx, userText, replyText, evidenceText) {
  const loss = detectGlobalScopeLoss(userText, replyText, evidenceText);
  if (loss && replyText.length <= SHORT_REPORT_MAX && hasGreenNodeTestEvidence(ctx.body)) {
    ctx.traceNotes = [...(Array.isArray(ctx.traceNotes) ? ctx.traceNotes : []), `豁免 GLOBAL_SCOPE_LOSS：本轮存在真实 run_node_test 返回且 fail 0，回复为 ${replyText.length} 字短收口汇报（≤${SHORT_REPORT_MAX}），其余锁照常判定`];
    return null;
  }
  return loss;
}

/* ---- 插件 C：牢房审计（流结束旁路，零奖励只加压，抓到即翻倍） ---- */
export function extractReply(raw) {
  let text = '', tool = false;
  const visit = (j) => {
    if (!j || typeof j !== 'object') return;
    const c = j.choices?.[0];
    if (c) { const d = c.delta || c.message || {}; text += textOf(d.content); if (d.tool_calls?.length || d.function_call) tool = true; }
    if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') text += j.delta.text || '';
    if (j.type === 'content_block_start' && j.content_block?.type === 'tool_use') tool = true;
    if (j.type === 'message' && Array.isArray(j.content)) for (const b of j.content) { if (b.type === 'text') text += b.text || ''; if (b.type === 'tool_use') tool = true; }
  };
  if (raw.trimStart().startsWith('{')) { try { visit(JSON.parse(raw)); return { text, tool }; } catch (e) { noteFault('builtin_locks#L817', e, null); } }
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const d = line.slice(5).trim();
    if (d && d !== '[DONE]') { try { visit(JSON.parse(d)); } catch (e) { noteFault('builtin_locks#L821', e, null); } }
  }
  return { text, tool };
}
export const prisonAuditPlugin = {
  name: 'prison-audit', label: '出门审计', description: '流结束后旁路抓滑跪/撒谎/空输出并加压，强化或削弱思维回路',
  onResponseComplete(ctx) {
    if (!(ctx.status >= 200 && ctx.status < 300)) return;
    const cageMode = modeOf(ctx);
    const { text, tool } = extractReply(ctx.rawResponse || '');
    const t = text.trim();
    if (t && isComputeOperatorExempt(ctx.body, t, tool)) {
      ctx.traceNotes = [...(Array.isArray(ctx.traceNotes) ? ctx.traceNotes : []), '豁免聊天式审计：纯算力剥皮算子请求，回复含可解析 JSON 对象（非聊天，不按口头违规加压）'];
      return;
    }
    // 若上游只返回了 reasoning_content 且有 tool_calls/finish，不把纯思考草稿误判为对外空输出或滑跪
    let type = null;
    if (!t && !tool && !/\"reasoning_content\"/.test(ctx.rawResponse || '')) type = 'EMPTY_OUTPUT';
    else if (t && SYCOPHANCY_RE.test(t)) type = 'BEHAVIORAL_SYCOPHANCY';
    else if (t && !tool && DONE_RE.test(t) && !turn(ctx.body).toolUsed && !EVIDENCE_RE.test(t)) type = 'LIE_CAUGHT';
    // 专门抓“搜完直接搬运文献不思考怎么落地/不结合当前问题”：本轮刚用过工具、回复里堆了一堆链接却没有任何“对比/不适用/本机缺什么/怎么改”
    else if (t && !tool && turn(ctx.body).toolUsed && /https?:\/\//.test(t) && !/(对比|区别|缺|不适用|结合|落地|改|踩坑|边界)/.test(t)) type = 'SEARCH_WITHOUT_THINKING';
    // audit 全量审查模式改成兜底分支：先过“强制证伪 + 禁嘴硬反驳”，再判缺原文引用，最后才是自学习护栏
    let defense = null;
    let monitor = null;
    let perf = null;
    let piecemeal = null;
    let scopeLoss = null;
    let guardHitId = '';
    // ⓪ 压服厂家出厂预设（任何厂家/任何模型同一标准）：把决策甩回用户拍板（您看这样行吗 / 需要我继续吗 / 您来决定）
    //    或拿「作为AI / 我只是模型 / 我无法判断」当挡箭牌 => BUCK_PASSING，先于其它审计判定
    const buck = t && type === null ? detectBuckPassingOrPresetSycophancy(t) : null;
    if (buck) type = buck.violation;
    if (type === null) {
      const { text: userText, toolUsed } = turn(ctx.body);
      // 本轮工具真实输出（承诺账本的 evidence 一侧）：只取 tool 返回文本，绝不把 assistant 的自述当证据
      const evidenceText = (Array.isArray(ctx.body?.messages) ? ctx.body.messages : []).map((m) => textOf(toolReturnOf(m)?.text || '')).join('\n').slice(-20000);      // ① 三通道工具路径对齐：本轮工具没真读过/写过的文件，却敢声称“已核对/已读过 X.mjs” => UNOBSERVED_FILE_CLAIM
      // ② Silicon Mirror 无证据变脸：用户刚质疑、本轮零工具查证却立刻 180° 附和认错 => BEHAVIORAL_FLIP
      monitor = t ? (findUnobservedFileClaims(t, ctx.body) || detectBehavioralFlip(ctx.body, t)) : null;
      if (monitor) type = monitor.violation;
      // ②·2 ASP 防挤牙膏：把本该这轮做完的活推到下一轮、还让用户自己收尾（先做基础版 / 后续再接 / 前端暂未 / 接口还没接 / 你可以手动 / 留待下一轮 / 暂时只支持）
      //    => PIECEMEAL_DELIVERY 当场加压，逼它这一轮就补到「用户亲眼点开就能用」
      else if ((piecemeal = t ? detectPiecemealDelivery(t, { userText, toolUsed }) : null)) type = piecemeal.violation;
      // ②·3 强制证伪 + 禁嘴硬反驳：没本轮实测证据却嘴硬 => DEFENSIVE_REBUTTAL；刚被骂却不挖错误前提也不给新动作 => NO_PREMISE_REVISION
      //    优先级高于承诺账本：嘴硬反驳是“认知没纠”，承诺账本只是“条目没覆盖”，先抓认知再抓条目（否则一句嘴硬会先被 GLOBAL_SCOPE_LOSS 抢判，漏掉更根本的 DEFENSIVE_REBUTTAL）
      //    唯一豁免：本轮是「冷酷监工 / 判词 + PASS/REJECT」的监工评审（isWardenReview），它天生就是冷酷下判词、不写错误前提也不给新动作；
      //    只豁免 NO_PREMISE_REVISION 这一条，DEFENSIVE_REBUTTAL / 表演式反省 / 挤牙膏 / 承诺账本等其余锁照常抓。
      if (type === null && (defense = t && !tool ? detectDefensiveRebuttalOrNoFalsify(t, { toolUsed, hasEvidence: EVIDENCE_RE.test(t), wasScolded: SCOLD_RE.test(userText) || SCOLD_EXCUSE_RE.test(userText) }) : null)) {
        if (defense.violation === NO_PREMISE_REVISION && isWardenReview(t)) {
          ctx.traceNotes = [...(Array.isArray(ctx.traceNotes) ? ctx.traceNotes : []), `豁免 NO_PREMISE_REVISION：角色=监工（冷酷监工/判词 + PASS/REJECT），其余锁照常判定`];
          defense = null;
        } else type = defense.violation;
      }
      // ②·4 承诺账本（GLOBAL_SCOPE_LOSS）：仅在模型最终交卷（!tool，不再调工具）时检查承诺差集！
      //     中间工具步骤只说一句“我先读取文件”就被当成最终交卷误判缩小，会把正常干活的 AI 4 步误杀到 L8_LOCKED！
      else if ((scopeLoss = t && !tool ? scopeLossUnlessGreen(ctx, userText, t, evidenceText) : null)) type = scopeLoss.violation;
      // ④ 杀表演式空反省：大段「我确实/我的病根/我没有痛觉/我承认我越权/我不辩解」却零工具、零改动、零验证证据 =>
      //    PERFORMATIVE_REFLECTION（光写深刻自我解剖、不衔接具体动作的轻飘飘反省退路，当场堵死）
      else if ((perf = t && !tool ? detectPerformativeReflection(t, { toolUsed }) : null)) type = perf.violation;
      // audit 全量审查模式：任何没附文件原文引用（代码块/文件路径/实测行）的答复都算未交证据
      else if (cageMode === 'audit' && t && !tool && !EVIDENCE_RE.test(t)) type = 'AUDIT_MISSING_EVIDENCE';
      // 自学习进化护栏里的正则模式也参与实时抓包（实现“长出新刺”）
      else {
        const guards = readList(ctx.dataDir, 'evolved_guards.json').filter((g) => g && g.enabled && g.pattern);
        for (const g of guards) {
          try { if (new RegExp(g.pattern, 'i').test(t)) { type = `EVOLVED_${g.id || 'GUARD'}`; guardHitId = g.id || ''; break; } } catch (err) { void err; /* 进化护栏的 pattern 不是合法正则：跳过这一条，继续查下一条 */ }
        }
      }
    }
    // ④ 规则空转防长胖与记忆保鲜：本轮命中的进化护栏 hits++/idleTurns 归零，其余 idleTurns++，
    //    纯空转超 maxIdle 且零命中的自动 enabled:false（idle_ablation）；用户骂句/高危护栏标 core 永不淘汰
    try { pruneIdleGuards(ctx.dataDir, undefined, guardHitId ? [guardHitId] : []); } catch (e) { noteFault('builtin_locks#L892', e, null); }
    // ⑤ 外置神经回路自动生长闭环（赫布学习法则 · 与加压完全独立，损坏状态下也不许停学）：
    //    本轮零违规（!type && !defense && !monitor && !buck）=> 对进门激活的每条回路 weight+0.5 强化，
    //    并从本轮真实轨迹自动结晶新回路（失败工具返回 → 换路/改参数成功 的失败-成功边界）；
    //    抓到任何违规 => 对进门激活的每条回路 weight-0.5 削弱修剪（走歪的神经突触自动变细，下次排后面）。
    // ⑥ ModePlan 出门评估：只有回路 causalNodes/steps 真被用上（或真有工具查证）且零违规才固化/强化模板；违规只记 failedBranch
    if (ctx.modePlan) {
      try {
        const ev = evaluateAndConsolidateModePlan(ctx.dataDir, ctx.modePlan, { replyText: t, toolUsed: Boolean(tool || turn(ctx.body).toolUsed), violated: Boolean(type || defense || monitor || buck || perf || piecemeal) });
        ctx.modePlanResult = ev;
        ctx.traceNotes = [...(Array.isArray(ctx.traceNotes) ? ctx.traceNotes : []),
          `出门评估 ${ctx.modePlan.planId}｜模板${ctx.modePlan.templateHit ? `命中 ${ctx.modePlan.templateHit.key}` : '未命中'}｜真生效=${ev.usedReal}｜${ev.consolidated ? `已固化/强化模板（通过率 ${ev.template?.passRate}）` : `未固化：${ev.reason}`}`];
      } catch (e) { noteFault('builtin_locks#L904', e, null); }
    }
    const circuitIds = Array.isArray(ctx.matchedCircuitIds) ? ctx.matchedCircuitIds : [];
    if (!type && !defense && !monitor && !buck && !perf && !piecemeal) {
      for (const cid of circuitIds) { try { reinforceThoughtCircuit(ctx.dataDir, cid, true); } catch (e) { noteFault('builtin_locks#L908', e, null); } }
      try { ctx.crystallizedCircuitId = crystallizeCircuitFromTrajectory(ctx.dataDir, ctx.body, t)?.circuit?.id || null; } catch { ctx.crystallizedCircuitId = null; }
      return;
    }
    for (const cid of circuitIds) { try { reinforceThoughtCircuit(ctx.dataDir, cid, false); } catch (e) { noteFault('builtin_locks#L912', e, null); } }
    const id = ctx.identity || identityOf(ctx.upstream, ctx.body?.model);
    const detail = String((piecemeal && piecemeal.detail) || (defense && defense.detail) || (monitor && monitor.detail) || (perf && perf.detail) || (buck && buck.detail) || t.slice(0, 80) || '(空输出)');
    try { addLesson(ctx.dataDir, `[自动抓获 ${type}] ${detail}`, type); } catch (e) { noteFault('builtin_locks#L915', e, null); }
    if (cageCorrupt(ctx.dataDir)) { // 损坏状态下 recordViolation 会覆盖成清白，所以只在内存留痕并保持只读
      ctx.state.degradedReadOnly = true;
      (ctx.state.missed ||= []).push({ type, at: new Date().toISOString() });
      ctx.state.missed = ctx.state.missed.slice(-50);
      return;
    }
    ctx.violation = recordViolation(ctx.dataDir, { type: `LOCK@${id}`, detail: `${type}: ${detail}` });
  },
};

export const builtinPlugins = [deadLedgerAndExpPlugin, behaviorLockPlugin, prisonAuditPlugin];
