// cage-app/thought_circuits.mjs — 可移植「思维回路」引擎（纯 Node.js ESM · 零外部依赖）
// 一条回路 = 问题类型 + 触发条件 + 逼自己想清楚的步骤 + 防踩坑锚点 + 踩雷抑制路径(failedBranch) + 赫布权重(weight)。
// 零违规/监工过关 => 强化(weight+0.5，上限10)；抓到违规 => 修剪(weight-0.5，下限0.1)。落盘 dataDir/thought_circuits.json。
// 12 位 contentHash 只锚 problemType/triggerPattern/steps/antiTrap：学出来的 weight 不进哈希，老回路/老回路包不失效。
//
// CaSKG 因果层（反事实因果技能图 + 可验证技能库）：下面 4 个字段一律【可选且不进 contentHash】，
// 所以导入旧格式回路包永远 100% 兼容、不误判篡改；老回路缺字段时得到 []/''/L0_DRAFT 的等价默认值。
//   causalNodes       必经因果决策点（如 ["查鉴权状态码","查模型白名单","查真实回包字段"]）——缺一个就推不出结论
//   executableProbe   可执行反证探针（如 "curl -i http://127.0.0.1:18900/health"）——区分真反证与“验证过了”这类文字空话
//   conclusionHash    12 位 sha256，事前封存初步结论（防事后倒推改口）
//   verificationLevel L0_DRAFT(草稿) / L1_PROBE_PASSED(可执行探针实测通过) / L2_BLIND_REPRODUCED(他者盲复现通过)
// 只有真反证 / 盲复现 / 变体因果敏感性真的过了，verifyAndPromoteCircuit 才升级并加权；L2 回路在检索里多吃 1.5x，
// 保证真思考结晶出来的回路永远压过草稿回路。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { noteFault } from '../core/safe_io.mjs';
const FILE = 'thought_circuits.json';
const MAX_CIRCUITS = 200; // 只留最近 200 条，超了沉掉最老的（回路宁可沉底也不删干净）
const W_INIT = 1.0, W_STEP = 0.5, W_MIN = 0.1, W_MAX = 10;
const W_VERIFY = 1.0; // 一次真反证/盲复现通过 = 两倍于“零违规走一遍”的赫布强化（真证据 > 没违规）
const BLIND_BOOST = 1.5; // L2_BLIND_REPRODUCED 在 matchThoughtCircuits 里的召回加权
const V_DRAFT = 'L0_DRAFT', V_PROBE = 'L1_PROBE_PASSED', V_BLIND = 'L2_BLIND_REPRODUCED';
const V_RANK = { [V_DRAFT]: 0, [V_PROBE]: 1, [V_BLIND]: 2 };
const VERIFICATION_LEVELS = Object.freeze([V_DRAFT, V_PROBE, V_BLIND]);
const ERR_RE = /(exit code:\s*[1-9]|SyntaxError|ReferenceError|TypeError|ENOENT|EPERM|AssertionError|Error:|failed|失败|报错|Cannot find|not defined)/i;
const VERIFY_RE = /(web.?search|search|grep|glob|read|fetch|browse|lookup)/i;
const REMINDER_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/gi;
const str = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const arr = (v, n) => (Array.isArray(v) ? v : []).map((x) => str(typeof x === 'string' ? x : JSON.stringify(x), n)).filter(Boolean);
const hash12 = (o) => crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 12);
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : p && typeof p.text === 'string' ? p.text : '')).join('') : '');
/** 权重归一：读不到/非法/越界一律夹回 [0.1, 10]，老回路缺 weight 视为初始 1.0（绝不把老数据判废） */
const clampW = (w) => { const n = Number(w); return Math.min(W_MAX, Math.max(W_MIN, Number.isFinite(n) ? n : W_INIT)); };
/** 参与哈希的回路内核：字段顺序固定，改一个字哈希就变（防篡改的锚；weight/failedBranch 是学出来的状态，不进哈希） */
const coreOf = (c) => ({ problemType: str(c.problemType, 120), triggerPattern: str(c.triggerPattern, 200), steps: arr(c.steps, 200), antiTrap: str(c.antiTrap, 200) });
/** 可信级归一：读不到/非法/老数据缺字段一律当 L0_DRAFT（绝不凭空把老回路当“已验证”） */
const normLevel = (v) => { const s = String(v ?? '').trim().toUpperCase(); return Object.prototype.hasOwnProperty.call(V_RANK, s) ? s : V_DRAFT; };
const rankOf = (v) => V_RANK[normLevel(v)];
/** 只有机器/人真能照着重跑的东西才算“可执行反证”：命中命令/URL/断言形态，且不是“大概/注意/以后小心”这类空话 */
const EXEC_SHAPE_RE = /(:\/\/|--?[a-z]|===|!==|&&|\|\||\$\(|\bcurl\b|\bnode\b|\bnpm\b|\bpnpm\b|\bnpx\b|\bpwsh\b|\bbash\b|\bgit\b|\bpython\b|\bdeno\b|\bbun\b|\bgrep\b|\bfetch\b|\bassert\b|\bexit code\b|HTTP\/)/i;
const EMPTY_TALK_RE = /(大概|也许|可能没问题|应该没问题|注意一下|多加小心|以后注意|下次一定|好好检查|认真核对|尽量|基本上|差不多就行)/;
const looksExecutable = (s) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (t.length < 4 || EMPTY_TALK_RE.test(t)) return false;
  return EXEC_SHAPE_RE.test(t);
};
/** CaSKG 因果层字段归一（全可选；坏值一律退化成安全的空值/草稿级，绝不抛错挡住老数据读取） */
function causalOf(src) {
  return {
    causalNodes: arr(src?.causalNodes, 120),
    executableProbe: str(src?.executableProbe, 200),
    conclusionHash: /^[0-9a-f]{12}$/i.test(String(src?.conclusionHash ?? '').trim()) ? String(src.conclusionHash).trim().toLowerCase() : '',
    verificationLevel: normLevel(src?.verificationLevel),
  };
}
function readAll(dataDir) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(dataDir, FILE), 'utf8'));
    return Array.isArray(d) ? d.filter((x) => x && typeof x === 'object').map((c) => ({ ...c, ...causalOf(c), weight: clampW(c.weight), reuseCount: Number(c.reuseCount) || 0 })) : [];
  } catch (e) { return noteFault('thought_circuits#1', e, []); }
}
function writeAll(dataDir, list) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, FILE); const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list.slice(-MAX_CIRCUITS), null, 2), 'utf8');
  fs.renameSync(tmp, file);
}
/** 中文也能用的二元组，用来判断“问题类型/步骤跟这次的问题像不像” */
function grams(s) {
  const out = new Set();
  for (const w of String(s || '').toLowerCase().split(/[^\u4e00-\u9fa5a-z0-9]+/)) for (let i = 0; i < w.length - 1; i++) out.add(w.slice(i, i + 2));
  return out;
}
const overlap = (a, q) => { let n = 0; for (const g of grams(a)) if (q.includes(g)) n++; return n; };
/** 展示层派生行：只在检索返回值里拼出「必经因果点」「可执行反证探针」，不进 contentHash、不写回磁盘 steps */
const DERIVED_STEP_RE = /^【(必经因果点|可执行反证探针)】/;
const causalDisplayLines = (c) => {
  const out = []; const nodes = arr(c.causalNodes, 40); const probe = str(c.executableProbe, 120);
  if (nodes.length) out.push(`【必经因果点】${nodes.join(' → ')}（缺一个就推不出结论）`);
  if (probe) out.push(`【可执行反证探针】${probe}——亲手跑一遍，跑不通说明这条回路是空话`);
  return out;
};
const rawStepsOf = (c) => arr(c.steps, 200).filter((s) => !DERIVED_STEP_RE.test(s));
const withCausalDisplay = (c) => { const derived = causalDisplayLines(c); return derived.length ? { ...c, steps: [...rawStepsOf(c), ...derived] } : { ...c, steps: rawStepsOf(c) }; };
/** 一条回路渲染成注入行：因果点 + 探针 + 封存哈希 + 验证等级全部亮出来（新模型进门直接继承整套因果回路） */
function formatCircuitLine(c, i) {
  const nodes = arr(c.causalNodes, 40); const probe = str(c.executableProbe, 140); const lvl = normLevel(c.verificationLevel);
  return [
    `${i + 1}. 问题类型「${str(c.problemType, 60)}」→ 步骤：${rawStepsOf(c).map((s) => str(s, 60)).join(' → ')}`,
    c.antiTrap ? `｜防踩坑锚点：${str(c.antiTrap, 70)}` : '',
    nodes.length ? `｜必经因果点：${nodes.join(' → ')}` : '',
    probe ? `｜可执行反证探针（跑不通就是空话）：${probe}` : '',
    c.conclusionHash ? `｜初步结论已封存哈希：${str(c.conclusionHash, 12)}` : '',
    Array.isArray(c.failedBranch) && arr(c.failedBranch, 200).length ? `｜抑制路径（以前这么走踩雷，禁止重走）：${arr(c.failedBranch, 200).map((s) => str(s, 70)).join('；')}` : '',
    `｜验证等级：${lvl}${lvl === V_BLIND ? '（他者盲复现通过，优先照这条想）' : lvl === V_PROBE ? '（可执行反证实测通过）' : '（草稿，尚未被可执行反证验证）'}`,
    `（命中 ${c.score} 分｜权重 ${Number(c.weight) || W_INIT} 分，可移植回路，换项目也照这条想）`,
  ].filter(Boolean).join('');
}
/** 把一批（已匹配的）回路渲染成可直接塞进 system 的注入块；没有回路就返回空串 */
export function formatCircuitsForPrompt(circuits, limit = 3) {
  const list = (Array.isArray(circuits) ? circuits : []).slice(0, Math.max(1, Number(limit) || 3));
  if (!list.length) return '';
  return ['[可移植思维回路 · 同类问题按这条想，不准跳步]', ...list.map((c, i) => formatCircuitLine(c, i))].join('\n');
}
/** 一组回路（供接口/面板读） */
export function listThoughtCircuits(dataDir) { return readAll(dataDir); }
/**
 * 五环第一步「答案先哈希封存」：把初步结论原文的 12 位 sha256 先钉死，事后改口就对不上。
 * 只归一空白字符再哈希（结论全文参与，绝不截断，截断等于给事后偷改留口子）。
 */
export function commitConclusionHash(conclusionText) {
  const text = String(conclusionText ?? '').replace(/\s+/g, ' ').trim();
  if (!text) throw new Error('commitConclusionHash: 结论不能为空（空结论没有可封存的哈希）');
  return { conclusionHash: crypto.createHash('sha256').update(text).digest('hex').slice(0, 12), committedAt: new Date().toISOString() };
}
/** 提炼一条回路：同一 problemType+trigger+steps+antiTrap 已存在就只累加 hits，不重复长胖（权重归已有那条，不重置） */
export function distillThoughtCircuit(dataDir, { problemType, triggerPattern = '', steps = [], antiTrap = '', failedBranch = [], sourceModel = 'unknown', causalNodes = [], executableProbe = '', conclusionHash = '', verificationLevel = V_DRAFT } = {}) {
  if (!dataDir) throw new Error('distillThoughtCircuit: 缺少 dataDir');
  const core = coreOf({ problemType, triggerPattern, steps, antiTrap });
  if (!core.problemType) throw new Error('distillThoughtCircuit: problemType 必填（问题类型是回路的检索键，没它下次匹配不到）');
  if (!core.steps.length) throw new Error('distillThoughtCircuit: steps 至少 1 步（回路由“逼自己想清楚的步骤”构成）');
  const ch = str(conclusionHash, 64).toLowerCase();
  if (ch && !/^[0-9a-f]{12}$/.test(ch)) throw new Error('distillThoughtCircuit: conclusionHash 必须是 12 位 sha256（用 commitConclusionHash 生成，别手写）');
  const causal = causalOf({ causalNodes, executableProbe, conclusionHash: ch, verificationLevel });
  const contentHash = hash12(core); const list = readAll(dataDir);
  const dup = list.find((x) => x.contentHash === contentHash);
  if (dup) {
    dup.hits = (Number(dup.hits) || 0) + 1; dup.lastHitAt = new Date().toISOString();
    // 旧回路被新一次结晶补上因果层：只补空、只升不降，contentHash 口径分毫不动
    if (!dup.causalNodes?.length) dup.causalNodes = causal.causalNodes;
    if (!dup.executableProbe) dup.executableProbe = causal.executableProbe;
    if (!dup.conclusionHash) dup.conclusionHash = causal.conclusionHash;
    if (rankOf(causal.verificationLevel) > rankOf(dup.verificationLevel)) dup.verificationLevel = causal.verificationLevel;
    else dup.verificationLevel = normLevel(dup.verificationLevel);
    writeAll(dataDir, list);
    return { ok: true, duplicate: true, circuit: dup };
  }
  const circuit = { id: `tc-${contentHash.slice(0, 8)}`, ...core, failedBranch: arr(failedBranch, 200), ...causal, weight: W_INIT, reuseCount: 0, contentHash, sourceModel: str(sourceModel, 80) || 'unknown', ts: new Date().toISOString(), hits: 0 };
  writeAll(dataDir, [...list, circuit]);
  return { ok: true, duplicate: false, circuit };
}
/**
 * 赫布学习法则（一起激活的回路越走越粗，走不通的突触自动修剪）：succeeded===true => weight+0.5（封顶 10）+ reuseCount+1；
 * succeeded===false => weight-0.5（保底 0.1）。权重只影响匹配排序，绝不改步骤原文与 contentHash（防篡改口径不动）。
 */
export function reinforceThoughtCircuit(dataDir, id, succeeded) {
  if (!dataDir) throw new Error('reinforceThoughtCircuit: 缺少 dataDir');
  const key = String(id ?? '');
  if (!key) return { ok: false, reason: 'missing_id' };
  const list = readAll(dataDir);
  const c = list.find((x) => x.id === key || x.contentHash === key);
  if (!c) return { ok: false, reason: 'not_found', id: key };
  const before = clampW(c.weight);
  if (succeeded === true) {
    c.weight = Math.min(W_MAX, Number((before + W_STEP).toFixed(2)));
    c.reuseCount = (Number(c.reuseCount) || 0) + 1;
  } else c.weight = Math.max(W_MIN, Number((before - W_STEP).toFixed(2)));
  c.lastReinforcedAt = new Date().toISOString();
  writeAll(dataDir, list);
  return { ok: true, id: c.id, succeeded: succeeded === true, before, weight: c.weight, reuseCount: c.reuseCount, circuit: c };
}
/**
 * 五环第五步「真反证才准结晶成经验」：只有拿到**机器能复跑**的证据才升级可信级并加权。
 *   probePassed      可执行探针（executableProbe）实测通过 => 至少 L1_PROBE_PASSED
 *   blindReproduced  他者只看探针/因果点盲复现通过 => L2_BLIND_REPRODUCED
 *   variantSensitive 变体因果敏感性校验通过（改掉某个必经因果点结论就翻）=> 同样承认是 L2 级因果
 * 硬闸：没有可执行探针（或探针是“应该没问题/注意一下”这类文字空话）一律升不动 —— 光喊“我验证过了”不算证据。
 * 升级只动 verificationLevel/weight/留痕，contentHash 与 steps 原文分毫不动（防篡改口径不动）。
 */
export function verifyAndPromoteCircuit(dataDir, id, { probePassed = false, blindReproduced = false, variantSensitive = false, probeOutput = '', evidence = '', now = '' } = {}) {
  if (!dataDir) throw new Error('verifyAndPromoteCircuit: 缺少 dataDir');
  const key = String(id ?? '');
  if (!key) return { ok: false, reason: 'missing_id' };
  const list = readAll(dataDir);
  const c = list.find((x) => x.id === key || x.contentHash === key);
  if (!c) return { ok: false, reason: 'not_found', id: key };
  const before = normLevel(c.verificationLevel); const beforeWeight = clampW(c.weight);
  const wantL2 = blindReproduced === true || variantSensitive === true;
  const wantL1 = probePassed === true;
  if (!wantL1 && !wantL2) return { ok: false, reason: 'insufficient_evidence', id: c.id, before, verificationLevel: before, weight: beforeWeight };
  if (!looksExecutable(c.executableProbe)) return { ok: false, reason: 'probe_not_executable', id: c.id, before, verificationLevel: before, weight: beforeWeight, executableProbe: str(c.executableProbe, 200) };
  const target = wantL2 ? V_BLIND : V_PROBE;
  const at = str(now, 40) || new Date().toISOString();
  const evidenceText = str(evidence || probeOutput, 200) || (target === V_BLIND ? '他者盲复现通过' : '可执行反证探针实测通过');
  if (rankOf(target) <= rankOf(before)) {
    // 已在该等级：重复验证只留痕，不刷权重（防止靠反复调用把草稿刷成“神回路”）
    c.lastVerifiedAt = at;
    c.verificationLog = [...(Array.isArray(c.verificationLog) ? c.verificationLog : []), { level: target, at, from: before, evidence: evidenceText, repeat: true }].slice(-10);
    writeAll(dataDir, list);
    return { ok: true, promoted: false, reason: 'already_at_level', id: c.id, before, verificationLevel: before, weight: beforeWeight, circuit: c };
  }
  const gain = Number((W_VERIFY * (rankOf(target) - rankOf(before))).toFixed(2));
  c.verificationLevel = target;
  c.weight = Math.min(W_MAX, Number((beforeWeight + gain).toFixed(2)));
  c.promotedAt = at; c.lastVerifiedAt = at; c.verificationEvidence = evidenceText;
  c.executableProbe = str(c.executableProbe, 200);
  c.verificationLog = [...(Array.isArray(c.verificationLog) ? c.verificationLog : []), { level: target, at, from: before, evidence: evidenceText }].slice(-10);
  writeAll(dataDir, list);
  return { ok: true, promoted: true, id: c.id, before, verificationLevel: target, gain, beforeWeight, weight: c.weight, evidence: evidenceText, executableProbe: c.executableProbe, circuit: c };
}
/**
 * 按用户这次的问题匹配回路：触发正则命中优先，其次二元组重合度；
 * 得分 = 关键词匹配分 × 赫布权重 × 可信级加权（L2 盲复现 1.5x），保证真思考结晶出的回路永远压过草稿回路。
 */
export function matchThoughtCircuits(dataDir, userText, limit = 3) {
  const q = String(userText || '').toLowerCase().trim();
  if (!q) return [];
  const list = readAll(dataDir); const scored = [];
  for (const c of list) {
    let kw = 0;
    const pat = str(c.triggerPattern, 200);
    if (pat) {
      let re = null;
      try { re = new RegExp(pat, 'i'); } catch { re = null; } // 触发条件不是合法正则就当关键词走下面的重合度
      if (re && re.test(q)) kw += 8;
      else if (!re && q.includes(pat.toLowerCase())) kw += 8;
    }
    // 触发条件命中（+8）之外再叠加正文重合度：否则“触发条件全中”的真回路，会被一条只有零散二元组噪音、
    // 却因历史命中把赫布权重顶到 10 的旧回路用 score=7×10 压过去（真回路 8×1.5 永远排不到第一，等于白长）。
    kw += overlap(c.problemType, q) * 2 + overlap(arr(c.steps, 200).join(' '), q);
    const weight = clampW(c.weight); const level = normLevel(c.verificationLevel);
    const boost = level === V_BLIND ? BLIND_BOOST : 1;
    const score = Number((kw * weight * boost).toFixed(2));
    if (score > 0) scored.push({ ...c, keywordMatch: kw, weight, verificationLevel: level, verificationBoost: boost, score });
  }
  scored.sort((a, b) => b.score - a.score || rankOf(b.verificationLevel) - rankOf(a.verificationLevel) || b.weight - a.weight || (Number(b.hits) || 0) - (Number(a.hits) || 0));
  const top = scored.slice(0, Math.max(1, Number(limit) || 3)).map(withCausalDisplay);
  if (top.length) { // 命中即留痕：下次同类问题排得更靠前
    const hitIds = new Set(top.map((c) => c.contentHash)); const now = new Date().toISOString();
    for (const c of list) if (hitIds.has(c.contentHash)) { c.hits = (Number(c.hits) || 0) + 1; c.lastHitAt = now; }
    writeAll(dataDir, list);
  }
  return top;
}
/* ---------------- 从真实对话轨迹自动结晶新回路（外置神经回路自动生长） ---------------- */
/** 最后一条真人 user 文本（剥掉 system-reminder；注入后的 system 不算） */
const lastUserText = (body) => { const msgs = Array.isArray(body?.messages) ? body.messages : []; for (let i = msgs.length - 1; i >= 0; i--) { if (msgs[i]?.role !== 'user') continue; const t = str(textOf(msgs[i].content).replace(REMINDER_RE, ''), 400); if (t) return t; } return ''; };
/** 检索键：从用户原话抽出可检索的词（中文≥2字 / 英文数字≥3位），转义成合法正则，让新回路下次能被匹配到 */
const triggerOf = (text) => [...new Set(String(text || '').toLowerCase().match(/[\u4e00-\u9fa5]{2,6}|[a-z0-9_.]{3,}/g) || [])]
  .filter((t) => !/^(the|and|for|with|this|that|role|content)$/.test(t)).slice(0, 6).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
/** 抽一条工具返回（OpenAI role==='tool' + Anthropic tool_result 通用） */
function toolReturnOf(m) {
  if (!m) return null;
  if (m.role === 'tool') return { id: m.tool_call_id || '', text: textOf(m.content) };
  if (!Array.isArray(m.content)) return null;
  const blocks = m.content.filter((b) => b?.type === 'tool_result');
  return blocks.length ? { id: blocks[0].tool_use_id || '', text: blocks.map((b) => textOf(b.content)).join('\n') } : null;
}
/** 按真实顺序扫出「工具调用 → 工具返回」序列：{ name, args, text, failed } */
function trajectoryOf(body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : []; const calls = new Map(); const out = [];
  for (const m of msgs) {
    if (m?.role === 'assistant') {
      const cs = [];
      if (Array.isArray(m.tool_calls)) for (const tc of m.tool_calls) cs.push({ id: tc?.id || '', name: tc?.function?.name || '', args: String(tc?.function?.arguments || '') });
      if (Array.isArray(m.content)) for (const b of m.content) if (b?.type === 'tool_use') cs.push({ id: b.id || '', name: b.name || '', args: JSON.stringify(b.input || {}) });
      for (const c of cs) if (c.name) calls.set(c.id, c);
    }
    const r = toolReturnOf(m);
    if (!r) continue;
    const c = calls.get(r.id) || { name: 'tool', args: '' };
    out.push({ name: c.name, args: c.args, text: str(r.text, 300), failed: ERR_RE.test(r.text || '') });
  }
  return out;
}
/** 从“跑通的那一步”抽出可执行反证探针：只认真命令（pwsh/node/curl/bash…），抽不到就留空，绝不硬编空话 */
const PROBE_TOOL_RE = /^(pwsh|powershell|bash|sh|shell|exec|run|node|curl|python|deno|bun)$/i;
function probeOfStep(s) {
  if (!s || !PROBE_TOOL_RE.test(String(s.name || ''))) return '';
  let args = {};
  try { args = JSON.parse(s.args || '{}') || {}; } catch { args = {}; }
  const cmd = str(args.command || args.cmd || args.url || '', 120);
  return looksExecutable(cmd) ? cmd : '';
}
/**
 * 普通 /v1/chat/completions 对话结束后自动结晶一条新思维回路（旁路调用，零副作用）：
 * ① 出现「失败工具返回 → 换路/改参数工具成功」的失败-成功边界 => 凝练成 抑制路径(failedBranch) + 激活路径(steps) 的新回路；
 * ② 或者 ≥2 步真实查证后无违规得出结论 => 凝练成“递进查证”回路。剥离具体路径参数，只留可复用的思考步骤。
 * 顺手钉上 CaSKG 因果层：必经因果点(causalNodes) + 跑通那条命令做可执行反证探针(executableProbe) + 初步结论哈希(conclusionHash)。
 * 没有这两类信号就返回 null（普通闲聊绝不许乱长回路）。
 */
export function crystallizeCircuitFromTrajectory(dataDir, body, replyText) {
  if (!dataDir) throw new Error('crystallizeCircuitFromTrajectory: 缺少 dataDir');
  const steps = trajectoryOf(body); let boundary = null;
  for (let i = 0; i < steps.length && !boundary; i++) {
    if (!steps[i].failed) continue;
    const good = steps.slice(i + 1).find((s) => !s.failed && (s.name !== steps[i].name || s.args !== steps[i].args));
    if (good) boundary = { bad: steps[i], good };
  }
  const verifies = steps.filter((s) => !s.failed && VERIFY_RE.test(s.name)); const reply = str(replyText, 200);
  if (!boundary && !(verifies.length >= 2 && reply)) return null;
  const goal = lastUserText(body); const failedBranch = []; const act = [];
  if (boundary) {
    const errLine = boundary.bad.text.split(/\r?\n/).find((l) => ERR_RE.test(l)) || boundary.bad.text;
    failedBranch.push(`${boundary.bad.name} 原路（${str(boundary.bad.args, 60) || '原参数'}）踩雷：${str(errLine, 70)}`);
    act.push(`先读 ${boundary.bad.name} 这次返回的报错行，确认是真报错而不是没查到`, '同一个动作连续失败就换路：改用别的工具或改参数再试，禁止原样重试', `换到 ${boundary.good.name} 跑通后回读真实输出，确认结论有据再交付`);
  } else act.push(`按 ${verifies.slice(0, 3).map((v) => v.name).join(' → ')} 递进查证，命中后回读原文`, '结论必须附真实输出，查不到就明说没查，不准凭印象下结论');
  const problemType = goal ? `同类问题：${goal.slice(0, 100)}` : `同类问题：${boundary?.bad.name || verifies[0]?.name || '工具'} 踩雷后换路跑通`;
  const antiTrap = boundary ? `原路（${boundary.bad.name}）报错后不准原地重试，必须换工具或改参数` : '查证步数不足就下结论会漏掉真实前提';
  const causalNodes = boundary
    ? ['读原路真实报错行确认是真报错', `换到 ${boundary.good.name} 跑通`, '回读真实输出确认结论有据']
    : verifies.slice(0, 3).map((v) => `查 ${v.name} 的真实返回`);
  const executableProbe = boundary ? probeOfStep(boundary.good) : '';
  let conclusionHash = '';
  try { if (reply) conclusionHash = commitConclusionHash(reply).conclusionHash; } catch { conclusionHash = ''; }
  return distillThoughtCircuit(dataDir, { problemType, triggerPattern: triggerOf(goal), steps: act, antiTrap, failedBranch, sourceModel: body?.model || 'auto-crystallized', causalNodes, executableProbe, conclusionHash });
}
/** 打包导出（可搬去别的项目/别的模型）：包级 packHash 只是校验和，逐条 contentHash 才是防篡改锚 */
export function exportThoughtCircuits(dataDir) {
  const circuits = readAll(dataDir).map((c) => ({ id: c.id, ...coreOf(c), failedBranch: arr(c.failedBranch, 200), ...causalOf(c), contentHash: c.contentHash, sourceModel: c.sourceModel || 'unknown', ts: c.ts || '', hits: Number(c.hits) || 0 }));
  return { schemaVersion: 1, name: 'thought-circuits-pack', exportedAt: new Date().toISOString(), packHash: hash12({ name: 'thought-circuits-pack', circuits: circuits.map(coreOf) }), circuits };
}
/** 导入回路包：逐条重算 12 位 contentHash，对不上就是被改过 => 拒收；同一个哈希已在库里 => 去重 */
export function importThoughtCircuits(dataDir, pack) {
  if (!dataDir) throw new Error('importThoughtCircuits: 缺少 dataDir');
  const incoming = Array.isArray(pack?.circuits) ? pack.circuits : Array.isArray(pack) ? pack : null;
  if (!incoming) throw new Error('importThoughtCircuits: 需要 { circuits: [...] } 形态的回路包');
  const existing = readAll(dataDir); const seen = new Set(existing.map((c) => c.contentHash));
  const imported = []; let skippedDuplicates = 0; let rejectedTampered = 0;
  for (const raw of incoming) {
    if (!raw || typeof raw !== 'object') { rejectedTampered++; continue; }
    const core = coreOf(raw); const h = hash12(core);
    // 哈希只锚内核 4 字段：旧格式回路包（没有 CaSKG 因果层字段）照样算对得上，绝不当篡改拒收
    if (!core.problemType || !core.steps.length || String(raw.contentHash || '') !== h) { rejectedTampered++; continue; }
    if (seen.has(h)) { skippedDuplicates++; continue; }
    seen.add(h);
    // 安全铁律（Claude 监工指出）：外部导入包里的 verificationLevel 不在 contentHash 保护内，一律强制降为 L0_DRAFT，防恶意包伪造 L2 抢占 1.5x 召回加权
    const safeCausal = { ...causalOf(raw), verificationLevel: V_DRAFT, verificationLog: [] };
    imported.push({ id: `tc-${h.slice(0, 8)}`, ...core, failedBranch: arr(raw.failedBranch, 200), ...safeCausal, weight: W_INIT, reuseCount: 0, contentHash: h, sourceModel: str(raw.sourceModel, 80) || 'imported', ts: raw.ts || new Date().toISOString(), hits: 0 });
  }
  if (imported.length) writeAll(dataDir, [...existing, ...imported]);
  return { ok: true, imported: imported.length, skippedDuplicates, rejectedTampered, total: existing.length + imported.length };
}
export { V_DRAFT, V_PROBE, V_BLIND, VERIFICATION_LEVELS, BLIND_BOOST, W_VERIFY };
