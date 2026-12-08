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

/** 聊天记录 + 烂代码目录 → 精准体检。chatTurns 可为 [{role,text}] 或带 User:/Assistant: 前缀的纯文本；externalPack 可选，挂载后长出 L2/L3 供后续检索 */
export function rescueChatCodebase({ repoDir, chatTurns, externalPack = null, userTaboos = [], availableTools = ['read_file', 'grep_code', 'run_node_test'], level = 'L1' } = {}) {
  const onboard = onboardLegacyRepo(repoDir);
  if (!onboard.ok) return { ok: false, error: onboard.error, repoDir: onboard.repoDir };
  const repoMap = buildRepoMap(repoDir);
  const selfModel = buildStereoscopicSelfModel({ availableTools, hasTests: onboard.probe.testFiles.length > 0 });
  const audit = auditChatAgainstCodebase({ chatTurns, repoMap, triBucket: onboard.triBucket, selfModel, userTaboos });
  if (!audit.ok) return { ok: false, error: audit.error };
  let experience = null; let store = null;
  if (externalPack) {
    store = createFlywheelStore();
    experience = mountExternalExperiencePack(store, externalPack);
  }
  return {
    ok: true,
    repo: { dir: path.resolve(repoDir), fileCount: repoMap.totalFound, routes: repoMap.routes.map((r) => r.route), orphans: repoMap.orphans, tests: onboard.probe.testFiles },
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
