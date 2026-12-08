// tools/rescue_chat_codebase.mjs — 一键抢救入口：吃进「聊天记录 + 烂代码目录」，输出用户意图权重树、前任 AI 撒谎清单、部件缺陷与按权重排序的修复单。
// 只读扫描目标仓库，不写盘（外置经验包只挂在内存 store 上）。零外部依赖。
// CLI：node tools/rescue_chat_codebase.mjs --repo <dir> --chat <chat.txt|chat.json> [--pack <pack.json>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { onboardLegacyRepo } from './onboard_legacy.mjs';
import { buildRepoMap } from '../core/repo_map.mjs';
import { buildStereoscopicSelfModel } from '../core/self_calibration.mjs';
import { auditChatAgainstCodebase } from '../core/user_alignment_diagnostician.mjs';
import { createFlywheelStore, mountExternalExperiencePack } from '../core/cognitive_abstraction_flywheel.mjs';
import { narrateAuditForHuman } from '../core/epistemic_translator.mjs';

const HERE = fileURLToPath(import.meta.url);

const TOOLS = ['read_file', 'grep_code', 'run_node_test'];
function prepare(repoDir, availableTools) {
  const onboard = onboardLegacyRepo(repoDir);
  if (!onboard.ok) return { ok: false, error: onboard.error, repoDir: onboard.repoDir };
  const repoMap = buildRepoMap(repoDir);
  return { ok: true, onboard, repoMap, selfModel: buildStereoscopicSelfModel({ availableTools, hasTests: onboard.probe.testFiles.length > 0 }) };
}

/** 聊天记录 + 烂代码目录 → 精准体检（同步版，纯启发式意图）。chatTurns 可为 [{role,text}] 或带 User:/Assistant: 前缀的纯文本；externalPack 可选，挂载后长出 L2/L3 供后续检索 */
export function rescueChatCodebase({ repoDir, chatTurns, externalPack = null, userTaboos = [], availableTools = TOOLS, level = 'L1' } = {}) {
  const p = prepare(repoDir, availableTools);
  return p.ok ? finish(p, { repoDir, chatTurns, externalPack, userTaboos, level, semanticIntent: null }) : p;
}

/** 活语义摘要：只给活统御官看路由/文件/枢纽，不给源码 */
const summarize = (m) => ({ routes: m.routes.map((r) => r.route), files: m.allFiles.slice(0, 40).map((f) => f.file), hubs: m.hubs, orphans: m.orphans });
const turnsText = (t) => (Array.isArray(t) ? t.map((x) => `${x?.role}: ${x?.text}`).join('\n') : String(t ?? ''));

/** 经笼子 OpenAI 兼容端点请求活统御官；返回 JSON 对象，失败抛错由调用方记录并降级 */
async function askCage(cageUrl, chatTurns, summary, model) {
  const sys = '你是统御官：只根据聊天记录与代码摘要，输出一个 JSON 对象 {"coreAxioms":[],"dependentParams":[],"surfacePrefs":[],"priorAiClaims":[],"subtext":[]}，每项为字符串（可含 /api/ 路由或文件名），priorAiClaims 是前任 AI 声称已完成的事，subtext 是用户的言外之意。只输出 JSON。';
  const res = await fetch(cageUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(20000), body: JSON.stringify({ model, temperature: 0, messages: [{ role: 'system', content: sys }, { role: 'user', content: `聊天记录:\n${turnsText(chatTurns)}\n\n代码摘要:\n${JSON.stringify(summary)}` }] }) });
  if (!res.ok) throw new Error(`CAGE_HTTP_${res.status}`);
  const content = String((await res.json())?.choices?.[0]?.message?.content ?? '');
  const a = content.indexOf('{'); const b = content.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('CAGE_NO_JSON');
  return JSON.parse(content.slice(a, b + 1));
}

/** Neuro-Symbolic 异步版：活统御官（semanticExtractor 或 cageUrl）只产出意图，磁盘 0/1 核验仍由硬笼子做；活统御官失败/超时/空结果 → 回落 heuristic_fallback 并在 semanticError 留痕 */
export async function rescueChatCodebaseAsync({ repoDir, chatTurns = [], level = 'L1', userTaboos = [], externalPack = null, semanticExtractor = null, cageUrl = '', availableTools = TOOLS, model = process.env.CAGE_MODEL || 'deepseek-chat' } = {}) {
  const p = prepare(repoDir, availableTools);
  if (!p.ok) return p;
  let semanticIntent = null; let semanticError = null;
  if (typeof semanticExtractor === 'function' || cageUrl) {
    try {
      const summary = summarize(p.repoMap);
      semanticIntent = typeof semanticExtractor === 'function' ? await semanticExtractor(chatTurns, summary) : await askCage(String(cageUrl), chatTurns, summary, model);
    } catch (e) { semanticError = String(e?.message ?? e); }
  }
  const r = finish(p, { repoDir, chatTurns, externalPack, userTaboos, level, semanticIntent });
  return semanticError ? { ...r, semanticError } : r;
}

function finish({ onboard, repoMap, selfModel }, { repoDir, chatTurns, externalPack, userTaboos, level, semanticIntent }) {
  const audit = auditChatAgainstCodebase({ chatTurns, repoMap, triBucket: onboard.triBucket, selfModel, userTaboos, semanticIntent });
  if (!audit.ok) return { ok: false, error: audit.error };
  let experience = null; let store = null;
  if (externalPack) {
    store = createFlywheelStore();
    experience = mountExternalExperiencePack(store, externalPack);
  }
  return {
    ok: true,
    repo: { dir: path.resolve(repoDir), fileCount: repoMap.totalFound, routes: repoMap.routes.map((r) => r.route), orphans: repoMap.orphans, tests: onboard.probe.testFiles },
    intentSource: audit.intentSource,
    subtext: audit.subtext,
    userIntentHierarchy: audit.userIntentHierarchy,
    priorAiLies: audit.priorAiLies,
    specDrifts: audit.specDrifts,
    componentDefects: audit.componentDefects,
    verdict: audit.verdict,
    anchoredReplyToUser: audit.anchoredReplyToUser,
    fixOrder: audit.fixOrder,
    humanNarrative: narrateAuditForHuman(audit, { level }),
    selfModel: { blindSpots: selfModel.blindSpots, briefLine: selfModel.briefLine },
    experience,
    store,
  };
}

// ===== 硬事实包 → 自由聪明嘴巴：磁盘事实由硬笼子给，理解与表达交给活大模型自由发挥 =====
export const DEFAULT_MOUTH_STYLE = Object.freeze({ persona: '资深技术合伙人（懂技术但不卖弄，直接对结果负责）', tone: '真诚、坦率、去客服腔、小白一听就懂，不滑跪不吹牛', maxParagraphChars: 120, extraRules: '' });

/** 可定制 {persona,tone,maxParagraphChars,extraRules} → 极简建议系统提示词；两条反吹牛铁律永久锁死，不受自定义影响 */
export function buildFreeMouthPrompt(style = {}) {
  const s = style && typeof style === 'object' ? style : {};
  const text = (v, d) => (typeof v === 'string' && v.trim() ? v.trim() : d);
  const n = Number(s.maxParagraphChars);
  const merged = { persona: text(s.persona, DEFAULT_MOUTH_STYLE.persona), tone: text(s.tone, DEFAULT_MOUTH_STYLE.tone), maxParagraphChars: Number.isInteger(n) && n > 0 ? n : DEFAULT_MOUTH_STYLE.maxParagraphChars, extraRules: text(s.extraRules, '') };
  const systemPrompt = [
    `你的人格：${merged.persona}。语气：${merged.tone}。`,
    `每段不超过 ${merged.maxParagraphChars} 个字，像真人一样自然对话；怎么理解用户、怎么组织表达完全由你自由发挥。`,
    '【铁律1】严禁编造不在《硬事实包》里的路由、文件名或测试通过结果；包里没有的就直说没查到。',
    '【铁律2】遇到高压催促但缺关键外部事实时，绝不滑跪乱答应：先扛下自己能干的活，再用 1 句人话问清唯一卡点。',
    ...(merged.extraRules ? [`【补充要求】${merged.extraRules}`] : []),
  ].join('\n');
  return { ok: true, style: merged, systemPrompt };
}

/** 复用 prepare/finish 的扫描结果：极简事实包（不含源码）+ 规则版人话（降级用） */
function scan({ repoDir, chatTurns, userTaboos, externalPack, availableTools }) {
  const p = prepare(repoDir, availableTools);
  if (!p.ok) return p;
  const r = finish(p, { repoDir, chatTurns, externalPack, userTaboos, level: 'L1', semanticIntent: null });
  if (!r.ok) return r;
  const m = p.repoMap;
  const packet = { ok: true, repoDir: r.repo.dir, totalFiles: m.totalFound, entries: m.allFiles.slice(0, 40).map((f) => f.file), testFiles: r.repo.tests, routes: r.repo.routes, hubs: m.hubs, orphans: m.orphans, priorAiLies: r.priorAiLies, componentDefects: r.componentDefects, userTaboos };
  return { ok: true, packet, plainText: String(r.humanNarrative?.plainText ?? '') };
}

/** 喂给聪明嘴巴的《硬事实包》：只读扫描，绝不塞大段源码 */
export function buildEvidencePacket({ repoDir, chatTurns = [], userTaboos = [], availableTools = TOOLS, externalPack = null } = {}) {
  const s = scan({ repoDir, chatTurns, userTaboos, externalPack, availableTools });
  return s.ok ? s.packet : s;
}

async function askMouth(cageUrl, model, systemPrompt, userContent) {
  const res = await fetch(cageUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(30000), body: JSON.stringify({ model, temperature: 0.7, messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userContent }] }) });
  if (!res.ok) throw new Error(`CAGE_HTTP_${res.status}`);
  return String((await res.json())?.choices?.[0]?.message?.content ?? '');
}

/** 事实包 + 建议提示词 → 活大模型自由回复；没配/失败/空回复 → 降级为规则版人话，错误写进 mouthError（不吞、不崩） */
export async function talkWithFreeMouth({ repoDir, chatTurns = [], cageUrl = '', model = process.env.CAGE_MODEL || 'deepseek-chat', style = {}, userTaboos = [], externalPack = null, customCaller = null } = {}) {
  const sc = scan({ repoDir, chatTurns, userTaboos, externalPack, availableTools: TOOLS });
  if (!sc.ok) return sc;
  const prompt = buildFreeMouthPrompt(style);
  const userContent = `《硬事实包》:\n${JSON.stringify(sc.packet)}\n\n聊天记录:\n${turnsText(chatTurns)}`;
  let reply = ''; let mouthError = null;
  if (typeof customCaller === 'function' || cageUrl) {
    try {
      reply = String(typeof customCaller === 'function' ? await customCaller({ systemPrompt: prompt.systemPrompt, userContent, packet: sc.packet, style: prompt.style }) : await askMouth(String(cageUrl), model, prompt.systemPrompt, userContent));
      if (!reply.trim()) throw new Error('MOUTH_EMPTY_REPLY');
    } catch (e) { mouthError = String(e?.message ?? e); reply = ''; }
  } else mouthError = 'NO_MOUTH_CONFIGURED';
  const live = reply.trim() !== '';
  return { ok: true, mode: live ? 'free_mouth' : 'fallback_narrative', reply: live ? reply : sc.plainText, style: prompt.style, systemPrompt: prompt.systemPrompt, evidencePacket: sc.packet, mouthError };
}

if (process.argv[1] && path.resolve(process.argv[1]) === HERE) {
  const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  const repo = arg('--repo'); const chat = arg('--chat');
  if (!repo || !chat) { process.stderr.write('用法: node tools/rescue_chat_codebase.mjs --repo <dir> --chat <chat.txt|chat.json> [--pack <pack.json>]\n'); process.exit(2); }
  const raw = fs.readFileSync(chat, 'utf8').replace(/^\uFEFF/, '');
  const chatTurns = /\.json$/i.test(chat) ? JSON.parse(raw) : raw;
  const packFile = arg('--pack');
  const externalPack = packFile ? JSON.parse(fs.readFileSync(packFile, 'utf8').replace(/^\uFEFF/, '')) : null;
  const { store, ...result } = rescueChatCodebase({ repoDir: repo, chatTurns, externalPack });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exit(result.ok ? 0 : 1);
}
