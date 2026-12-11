// cage-app/exoskeleton_routes.mjs — 认知外骨骼 3 个生产端点（从 workbench_routes.mjs 抽出，不撑爆老文件；零外部依赖）
// POST /api/exoskeleton/translate  言语行为翻译 + 动作空间完整性体检（只读，绝不剪枝肢体）
// POST /api/exoskeleton/self-check 4 槽反向翻译镜 + Empirica 置信度封顶（只读）
// POST /api/governor/translate    统御官单独翻译：dispatchDownstreamCommand + 任一 Mode + 4 槽镜，正常输出与四段论分开返回（只读，不绑下游执行）
// GET  /api/limbs/catalog          本机 CLI + 项目空间 + MCP 注册表 + 检索能力 聚合的开放肢体清单与覆盖缺口（只读）
import { createExoskeletonRegistry, translateUtteranceToContract, translateSelfState, runTranslationMode } from '../core/cognitive_exoskeleton.mjs';
import { dispatchDownstreamCommand } from '../core/mediator_governor.mjs';
import { detectHostTools } from '../tools/detect_host_tools.mjs';
import { loadMcpServers } from './mcp_bridge.mjs';

const CAPABILITY_CLASS = { runtime: 'execute', test: 'execute', shell: 'execute', vcs: 'recover', search: 'perceive', grep: 'perceive', http: 'connect', github: 'connect', sandbox: 'execute', archive: 'modify' };

// 模块级缓存：detectHostTools 是同步 spawn，60s 内跨请求/跨 buildExoskeletonRoutes 调用复用（原先放在函数里，每次重建路由就失效）
const hostCache = { at: 0, tools: [] };
export function buildExoskeletonRoutes({ dataDir, readJsonBody, projectRegistry, registry = createExoskeletonRegistry() }) {
  const post = (p, fn) => ({ method: 'POST', path: p, auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    try { return { body: { ok: true, readOnly: true, ...fn(b.value || {}) } }; } catch (e) { return { status: 400, body: { ok: false, error: String(e?.message ?? e) } }; }
  } });
  const strs = (v) => (Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : []);
  const cmds = (v) => (Array.isArray(v) ? v : []); // ranCommands 保留 { cmd, exitCode } 对象，不能 strs() 压成字符串
  const hostTools = () => { if (Date.now() - hostCache.at > 60000) { const tools = detectHostTools().tools ?? []; hostCache.tools = tools; hostCache.at = Date.now(); } return hostCache.tools; };
  /** 聚合真实肢体：每个来源都带 classes，让覆盖缺口可算；任一来源失败只记 sourceErrors，不影响其他来源。 */
  const collectLimbs = () => {
    const limbs = []; const sourceErrors = [];
    try { for (const t of hostTools()) { if (t?.available === false) continue; limbs.push({ id: `cli:${t.id}`, name: t.id, source: 'host_cli', version: t.version ?? '', classes: [...new Set((t.capabilities ?? []).map((c) => CAPABILITY_CLASS[c]).filter(Boolean))] }); } } catch (e) { sourceErrors.push(`host_cli:${e?.message ?? e}`); }
    try { for (const p of projectRegistry?.listProjects?.() ?? []) limbs.push({ id: `project:${p.projectId}`, name: p.name ?? p.projectId, source: 'project', classes: ['perceive', 'modify'] }); } catch (e) { sourceErrors.push(`project:${e?.message ?? e}`); }
    try { for (const s of loadMcpServers(dataDir)) limbs.push({ id: `mcp:${s.id}`, name: s.id, source: 'mcp_servers', classes: ['connect'] }); } catch (e) { sourceErrors.push(`mcp:${e?.message ?? e}`); }
    limbs.push({ id: 'retrieval:cockpit_search', name: 'cockpit_search', source: 'retrieval', classes: ['perceive', 'reflect'] });
    for (const l of registry.limbs()) limbs.push({ ...l, source: 'registry' }); // source 恒为 registry，不让 limb 自带字段覆盖来源
    return { limbs, sourceErrors };
  };
  return [
    post('/api/exoskeleton/translate', (v) => {
      const contract = translateUtteranceToContract({ utterance: v.utterance, userTaboos: strs(v.userTaboos), availableLimbs: Array.isArray(v.availableLimbs) ? v.availableLimbs : collectLimbs().limbs, registry });
      return { contract };
    }),
    post('/api/exoskeleton/self-check', (v) => ({ mirror: translateSelfState({ proposal: v.proposal, readFiles: strs(v.readFiles), unreadFiles: strs(v.unreadFiles), ranCommands: cmds(v.ranCommands), impactFiles: strs(v.impactFiles), verbalConfidence: v.verbalConfidence ?? 0.85 }) })),
    post('/api/governor/translate', (v) => {
      const text = String(v.text ?? '').trim(); const mode = String(v.mode ?? 'intent').trim() || 'intent'; const userTaboos = strs(v.userTaboos);
      const gov = dispatchDownstreamCommand(text, { userTaboos }); if (!gov.ok) throw new Error(gov.error);
      const availableLimbs = Array.isArray(v.availableLimbs) ? v.availableLimbs : collectLimbs().limbs; const self = { readFiles: strs(v.readFiles), unreadFiles: strs(v.unreadFiles), ranCommands: cmds(v.ranCommands), impactFiles: strs(v.impactFiles) };
      const { output } = runTranslationMode(mode, { ...v, ...self, text, userTaboos, availableLimbs }, registry);
      const mirror = translateSelfState({ proposal: text, ...self, verbalConfidence: v.verbalConfidence ?? 0.85 });
      const separate = v.separateFourSlot !== false;
      return { mode, normalOutput: separate ? output : { ...output, fourSlot: mirror }, fourSlotMirror: separate ? mirror : null, governorCommitments: { ledgerId: gov.ledgerId, commitmentIds: gov.commitmentIds, subTasks: gov.subTasks, attachedTaboos: gov.attachedTaboos, needConfirm: gov.needConfirm, confirmQuestion: gov.confirmQuestion } };
    }),
    { method: 'GET', path: '/api/limbs/catalog', auth: 'public', handler: () => {
      const { limbs, sourceErrors } = collectLimbs(); const covered = [...new Set(limbs.flatMap((l) => l.classes ?? []))];
      const missingClasses = registry.classes().map((c) => c.id).filter((c) => !covered.includes(c));
      return { body: { ok: true, readOnly: true, extensible: true, allLimbsOpen: true, total: limbs.length, limbs, coveredClasses: covered, missingClasses, expansionHints: missingClasses.map((c) => `可 registerLimb 挂载 ${c} 类肢体`), registry: registry.snapshot(), sourceErrors } };
    } },
  ];
}
