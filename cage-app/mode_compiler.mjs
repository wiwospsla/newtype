// cage-app/mode_compiler.mjs — 动态经验/思维回路组合编译器（零依赖）：不再靠写死的静态 Mode 过日子。
// 进门：抽 5 维问题特征 -> 从外置资产（经验树/思维回路/历史原话）选配 -> 显式冲突消解 -> 复用高通过率模板或按因果拓扑排成 ModePlan。
// 出门：只有「回路里的 causalNodes/steps 真被回复用上（或真有工具查证）且未违规」才固化/强化模板；违规只记 failedBranch，下次换排法。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { queryExperienceTree } from './exp_tree.mjs';
import { matchThoughtCircuits } from './thought_circuits.mjs';
import { searchQuoteProvenance } from './quote_memory.mjs';
import { noteFault } from '../core/safe_io.mjs';

export const TEMPLATES_FILE = 'mode_templates.json';
export const PASS_RATE_MIN = 0.6; // 固化模板被复用所需的真实通过率下限
const TOPO = ['BRAKE_3Q', 'IMPASSE_SWITCH', 'CIRCUIT', 'EXPERIENCE', 'PROVENANCE', 'ROOT_CAUSE', 'MULTI_SOURCE', 'TEST_FIRST', 'EVIDENCE_FIRST', 'WRITE_GATE', 'GLASS_BOARD'];
const ALT_TOPO = ['BRAKE_3Q', 'IMPASSE_SWITCH', 'EXPERIENCE', 'CIRCUIT', 'PROVENANCE', 'ROOT_CAUSE', 'MULTI_SOURCE', 'TEST_FIRST', 'EVIDENCE_FIRST', 'WRITE_GATE', 'GLASS_BOARD'];
const KIND_MODULES = { debug: ['ROOT_CAUSE', 'EVIDENCE_FIRST'], research: ['MULTI_SOURCE'], code: ['TEST_FIRST'], audit: ['EVIDENCE_FIRST'], chat: [] };
const ASSET_WANT = { debug: ['CIRCUIT', 'EXPERIENCE'], research: ['CIRCUIT', 'EXPERIENCE', 'PROVENANCE'], code: ['CIRCUIT', 'EXPERIENCE', 'PROVENANCE'], audit: ['CIRCUIT', 'PROVENANCE'], chat: ['CIRCUIT', 'EXPERIENCE'] };
export const MODULE_DESC = {
  BRAKE_3Q: '先过 3 道慢思考刹车（不确定度/事前验尸/必要性）', IMPASSE_SWITCH: '连续失败：禁止原样重试，换回路换工具', CIRCUIT: '按命中的思维回路逐步想，不跳步',
  EXPERIENCE: '对口经验：别重踩旧坑', PROVENANCE: '核对历史原话编号，旧要求不准丢', ROOT_CAUSE: '先复现再定位，一次只验一个前提', MULTI_SOURCE: '至少两个独立来源交叉对比再下结论',
  TEST_FIRST: '先写验证再动手，改完真跑一遍', EVIDENCE_FIRST: '结论必须附真实输出/文件原文', WRITE_GATE: '写入类动作前先对齐需求并查证', GLASS_BOARD: '开场用大白话说清：想解决什么/哪没查/做完能看到什么',
  CONCISE_OVERRIDE: '用户硬要求极简：直接按字数/句数给结果，不加开场白',
};
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('') : '');
const ERR_RE = /(exit code:\s*[1-9]|SyntaxError|ReferenceError|TypeError|ENOENT|EPERM|AssertionError|Error:|failed|失败|报错|Cannot find|not defined)/i;
const rank = (list) => (m) => { const i = list.indexOf(m); return i < 0 ? 99 : i; };
const canon = (mods) => mods.map((m) => (m === 'CONCISE_OVERRIDE' ? 'GLASS_BOARD' : m));
export function readModeTemplates(dataDir) { const a = readJson(path.join(String(dataDir || ''), TEMPLATES_FILE), []); return Array.isArray(a) ? a.filter((x) => x && typeof x === 'object') : []; }
function writeTemplates(dataDir, list) {
  fs.mkdirSync(dataDir, { recursive: true });
  const f = path.join(dataDir, TEMPLATES_FILE), t = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(t, JSON.stringify(list.slice(-100), null, 2), 'utf8'); fs.renameSync(t, f);
}
/** 末尾连续 >=2 次工具返回报错 => 僵局（与 builtin_locks.detectImpasse 同口径的轻量版，避免循环依赖） */
function trailingFailures(body) {
  let n = 0;
  for (const m of (Array.isArray(body?.messages) ? body.messages : [])) {
    const blocks = m?.role === 'tool' ? [m] : Array.isArray(m?.content) ? m.content.filter((b) => b?.type === 'tool_result') : [];
    if (!blocks.length) continue;
    n = blocks.some((b) => ERR_RE.test(textOf(b.content))) ? n + 1 : 0;
  }
  return n;
}
/** 纯规则抽 5 维问题特征 */
export function extractProblemFeatures(userText, body) {
  const t = String(userText || '');
  const taskKind = /(报错|bug|error|exception|崩|排障|修复|不工作|失败|stack|fail)/i.test(t) ? 'debug'
    : /(审查|审计|核对|验真|audit|review)/i.test(t) ? 'audit'
      : /(调研|研究|搜索|查资料|对比|论文|成熟项目|开源项目|research|survey)/i.test(t) ? 'research'
        : /(写|实现|新建|创建|重构|代码|函数|接口|implement|refactor|create)/i.test(t) ? 'code' : 'chat';
  const needWrite = /(写|新建|创建|修改|改成|实现|修复|重构|删除|write|edit|create|implement|fix|patch)/i.test(t);
  const strictShortFormat = /(只(?:回|答|说|用|给)?\s*[一二两三四五六七八九十\d]+\s*(?:句|行|个字|字|条)|一句话|简短|极简|精简回答|不要(?:多说|废话|啰嗦)|\b(?:briefly|in one sentence|tl;?dr)\b)/i.test(t);
  const hasImpasse = trailingFailures(body) >= 2;
  const riskLevel = /(删除|生产|线上|密钥|password|secret|rm -rf|drop |force|部署|deploy|支付)/i.test(t) ? 'high' : needWrite ? 'medium' : 'low';
  return { taskKind, needWrite, strictShortFormat, hasImpasse, riskLevel };
}
/** 进门：选配外置资产 + 冲突消解 + 模板复用/拓扑排序 => ModePlan */
export function compileDynamicMode(dataDir, { userText = '', body = {}, baseMode = 'enforce', excludeCircuitIds = [], hasImpasse = false } = {}) {
  const features = extractProblemFeatures(userText, body);
  if (hasImpasse) features.hasImpasse = true;
  const guard = (fn) => { try { return userText.trim() ? fn() : []; } catch (e) { return noteFault('mode_compiler#1', e, []); } };
  const exclude = new Set((excludeCircuitIds || []).map(String));
  const rawCircuits = guard(() => matchThoughtCircuits(dataDir, userText, 3 + exclude.size));
  const isExcluded = (c) => exclude.has(String(c.id)) || exclude.has(String(c.contentHash));
  const selectedCircuits = rawCircuits.filter((c) => !isExcluded(c)).slice(0, 3);
  const selectedExperiences = guard(() => queryExperienceTree(dataDir, userText, 4));
  const quotes = guard(() => searchQuoteProvenance(dataDir, userText, 4));
  const conflictsResolved = [];
  const skipped = rawCircuits.filter(isExcluded);
  if (skipped.length) conflictsResolved.push(`Impasse：跳过上轮走不通的回路 ${skipped.map((c) => c.id).join('、')}，改用 ${selectedCircuits.map((c) => c.id).join('、') || '（无其它回路，退回刹车+查证）'}`);
  for (const e of selectedExperiences.filter((x) => x.disputed)) conflictsResolved.push(`经验情境「${String(e.situation).slice(0, 30)}」存在相反做法：动手前先核实自己属于哪一边，不盲信单条`);
  // 模块选取：基础刹车 + 问题类型专属 + 真命中的外置资产（没命中的资产绝不凭空占位）
  const has = { CIRCUIT: selectedCircuits.length, EXPERIENCE: selectedExperiences.length, PROVENANCE: quotes.length };
  const set = new Set(['BRAKE_3Q', 'GLASS_BOARD', ...KIND_MODULES[features.taskKind], ...ASSET_WANT[features.taskKind].filter((m) => has[m])]);
  if (features.hasImpasse) set.add('IMPASSE_SWITCH');
  if (features.needWrite && features.riskLevel !== 'low') set.add('WRITE_GATE');
  const key = `${features.taskKind}|${features.riskLevel}`;
  const tpl = readModeTemplates(dataDir).find((x) => x.key === key);
  const templateHit = tpl && tpl.passCount >= 1 && tpl.passRate >= PASS_RATE_MIN ? { key, passRate: tpl.passRate, passCount: tpl.passCount, totalCount: tpl.totalCount } : null;
  let order = rank(TOPO);
  if (templateHit && Array.isArray(tpl.modules)) { const tr = rank(tpl.modules), topo = rank(TOPO); order = (m) => (tr(m) < 99 ? tr(m) : 100 + topo(m)); }
  else if (tpl && (tpl.failedBranch || []).includes([...set].sort((a, b) => rank(TOPO)(a) - rank(TOPO)(b)).join('>'))) order = rank(ALT_TOPO); // 老排法踩过雷：换排法
  let modules = [...set].sort((a, b) => order(a) - order(b));
  if (features.strictShortFormat && modules.includes('GLASS_BOARD')) { // 硬要求 > 软脚手架：3 段开场白玻璃板降级
    modules = modules.map((m) => (m === 'GLASS_BOARD' ? 'CONCISE_OVERRIDE' : m));
    conflictsResolved.push('strictShortFormat（用户明确要求极简）与「3段开场白玻璃板」冲突：玻璃板降级为 CONCISE_OVERRIDE，直接按字数/句数给结果');
  }
  const planId = `mp-${crypto.createHash('sha256').update(`${userText}|${Date.now()}|${Math.random()}`).digest('hex').slice(0, 12)}`;
  return { planId, baseMode, features, modules, conflictsResolved, selectedExperiences, selectedCircuits, selectedQuotes: quotes, excludedCircuitIds: [...exclude], templateHit, compiledAt: new Date().toISOString() };
}
/** 把 ModePlan 渲染成可注入 system 的块（只列真命中的资产） */
export function renderModePlan(plan) {
  const f = plan.features, cut = (s, n) => String(s ?? '').slice(0, n);
  return ['[动态 ModePlan · 本轮灵活编排的外置经验与回路]',
    `planId=${plan.planId}｜问题特征：${f.taskKind}｜写入=${f.needWrite}｜极简=${f.strictShortFormat}｜僵局=${f.hasImpasse}｜风险=${f.riskLevel}｜${plan.templateHit ? `复用固化模板（通过率 ${plan.templateHit.passRate}）` : '现场编排（无高通过率模板）'}`,
    `按因果顺序执行：${plan.modules.map((m, i) => `${i + 1}.${m}（${MODULE_DESC[m]}）`).join(' → ')}`,
    ...plan.conflictsResolved.map((c) => `冲突消解：${c}`),
    ...plan.selectedExperiences.map((e, i) => `对口经验${i + 1}：情境「${cut(e.situation, 40)}」→ 做法「${cut(e.practice, 60)}」${e.trap ? `；别踩「${cut(e.trap, 50)}」` : ''}`),
    ...plan.selectedQuotes.map((q) => `历史原话 ${q.quoteNo}：${cut(q.excerpt, 50)}`)].join('\n');
}
const gramsOf = (s) => {
  const out = new Set();
  for (const w of String(s || '').toLowerCase().split(/[^\u4e00-\u9fa5a-z0-9]+/)) { if (/^[a-z0-9]+$/.test(w)) { if (w.length >= 3) out.add(w); } else for (let i = 0; i < w.length - 1; i++) out.add(w.slice(i, i + 2)); }
  for (const g of ['必须', '禁止', '不准', '真实', '不要', '需要', '原样']) out.delete(g);
  return out;
};
/** 这条回路的 causalNodes/steps 关键词是否真被回复用上（命中 >= max(3, 25%)） */
const circuitUsed = (c, reply) => {
  const g = gramsOf([...(c.causalNodes || []), ...(c.steps || []).filter((s) => !/^【/.test(s))].join(' '));
  if (!g.size) return false;
  return [...g].filter((x) => reply.includes(x)).length >= Math.min(g.size, Math.max(3, Math.ceil(g.size * 0.25)));
};
/** 出门：真实生效才固化/强化模板；违规/报错只记 failedBranch；被检索却没真用不奖励 */
export function evaluateAndConsolidateModePlan(dataDir, plan, { replyText = '', toolUsed = false, violated = false } = {}) {
  if (!plan || !plan.features) return { ok: false, usedReal: false, consolidated: false, reason: 'no_plan' };
  const reply = String(replyText || '').toLowerCase(), circuits = plan.selectedCircuits || [];
  const usedReal = circuits.length > 0 && (toolUsed === true || circuits.some((c) => circuitUsed(c, reply)));
  const key = `${plan.features.taskKind}|${plan.features.riskLevel}`, mods = canon(plan.modules), sig = mods.join('>');
  const list = readModeTemplates(dataDir); let tpl = list.find((x) => x.key === key); const now = new Date().toISOString();
  const rate = (x) => { x.passRate = x.totalCount ? Number((x.passCount / x.totalCount).toFixed(2)) : 0; };
  if (violated) {
    if (!tpl) { tpl = { key, taskKind: plan.features.taskKind, riskLevel: plan.features.riskLevel, modules: mods, passCount: 0, totalCount: 0, failedCount: 0, passRate: 0, failedBranch: [], createdAt: now }; list.push(tpl); }
    tpl.totalCount += 1; tpl.failedCount = (tpl.failedCount || 0) + 1; rate(tpl);
    tpl.failedBranch = [...new Set([...(tpl.failedBranch || []), sig])].slice(-10); tpl.lastFailedPlanId = plan.planId; tpl.updatedAt = now;
    writeTemplates(dataDir, list);
    return { ok: true, usedReal, consolidated: false, reason: 'violated_failed_branch_recorded', template: tpl };
  }
  if (!usedReal) { // 光被检索没真用：不强化；已有模板只加分母，让真实通过率如实下降
    if (tpl) { tpl.totalCount += 1; rate(tpl); tpl.updatedAt = now; writeTemplates(dataDir, list); }
    return { ok: true, usedReal: false, consolidated: false, reason: circuits.length ? 'retrieved_but_not_really_used' : 'no_circuit_selected', template: tpl || null };
  }
  if (!tpl) { tpl = { key, taskKind: plan.features.taskKind, riskLevel: plan.features.riskLevel, modules: mods, passCount: 0, totalCount: 0, failedCount: 0, passRate: 0, failedBranch: [], createdAt: now }; list.push(tpl); }
  Object.assign(tpl, { modules: mods, circuitIds: circuits.map((c) => c.id), lastPlanId: plan.planId, updatedAt: now });
  tpl.passCount += 1; tpl.totalCount += 1; rate(tpl);
  writeTemplates(dataDir, list);
  return { ok: true, usedReal: true, consolidated: true, reason: 'consolidated', template: tpl };
}
