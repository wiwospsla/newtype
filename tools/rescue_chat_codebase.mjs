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
