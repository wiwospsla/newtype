// runtime/experience_miner.mjs - Incremental miner over user_data.json (486+ taboos & 1189+ prefs).
// Computes exact coverage against active Experience Schema v1 rules, clusters uncovered utterances
// by domain boundary, and emits TAILORED, utterance-specific DRAFT candidate entries
// (NEVER auto-promotes unverified text, and NEVER returns hardcoded Key templates for unrelated prompts).
// Zero external dependencies; strict <= 240L, <= 140 cols, no raw newline split, no empty catch.

import fs from 'node:fs';
import path from 'node:path';
import { createScopedLearningStore, inferDomainBoundary } from './scoped_learning_loop.mjs';

const normText = (x) => (typeof x === 'string' ? x : String(x?.text ?? x?.raw ?? x?.content ?? '')).trim();

const safeReadJson = (file, fallback) => {
  try {
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;
  } catch {
    return fallback;
  }
};

const INTENT_PATTERNS = [
  { re: /三省六部|古代|管理中枢|制度|体制|治理|监督|分权|御史/i,
    rule: '治理与编排应拆分为“决策/执行/独立审计”三权分离通道，避免执行者自审自签。',
    antiPattern: '把所有控制与自我评价揉进单个代理 prompt 或上帝对象。',
    triggers: ['三省六部', '管理中枢', '分权', '治理'] },
  { re: /医院|商家|行业|客户|现实场景|误诊|返工率/i,
    rule: '面向高风险行业需求，先量化误判/返工代价与人工复核口，再用最小真实样本校验。',
    antiPattern: '拿通用聊天 demo 直接冒充可上线的专业行业方案。',
    triggers: ['行业', '医院', '返工率', '误诊'] },
  { re: /世界观|上帝视角|开放世界|战略|多视角|哲学|康德|尼采/i,
    rule: '复杂世界建模需提供独立上帝视角/全局关系沙盘，并让角色受 BDI 认知盲区与制度代价约束。',
    antiPattern: '只做单一第一人称线性对话或让所有角色全知降智。',
    triggers: ['上帝视角', '世界观', '开放世界', '战略'] },
  { re: /截屏|手机|翻译|屏幕|安卓|ios|ocr/i,
    rule: '移动端/截屏翻译类适配需先定低延迟 OCR+本地缓存链路，再按需经 NewType 代理补充术语与校验。',
    antiPattern: '把重型工程治理面板强塞进手机即时翻译路径拖慢响应。',
    triggers: ['截屏', '手机', '翻译', 'ocr'] },
  { re: /key|密钥|sk-|bearer|401|token|authorization/i,
    rule: '所有上游 Key 仅驻留环境变量或内存请求头，绝不写入代码、日志或 Git 仓库。',
    antiPattern: '将 API Key 硬编码进脚本或跳过推送前密钥正则扫描。',
    triggers: ['key', '401', 'bearer', '密钥'] },
  { re: /笼子|灵活|焊死|切换|形态|模块化|可逆|插件/i,
    rule: '保留刚性安全/证据红线，将策略与视图拆成可逆切换槽位，随场景变化而不必重写骨架。',
    antiPattern: '把特定临时方案焊死成唯一不可切换的流程。',
    triggers: ['笼子', '灵活', '切换', '形态'] },
  { re: /层层叠|叠罗汉|融合.*旧|旧代码|旧体系|平行实现|挑省事/i,
    rule: '新增能力优先在既有主干或旧骨架上做融合瘦身，禁止另起平行层层叠叠。',
    antiPattern: '为省事新开一套重复实现，留下两套旧代码互相打架。',
    triggers: ['层层叠', '融合旧体系', '平行实现', '旧代码'] },
  { re: /生命周期|优化方向|更新就忘|接进|搜完.*理|理论接进/i,
    rule: '每次调研或更新后须按生命周期同步回写契约/文档/经验库，并留下可核查的接通入口。',
    antiPattern: '搜完只嘴上总结不接进主干，下轮更新又忘光。',
    triggers: ['生命周期', '优化方向', '接进', '同步回写'] },
];

const DRAFT_RECIPES = {
  ui_layout: {
    antiPattern: '不经真实浏览器/视口核验直接堆叠界面或压缩交互元素',
    rule: 'UI 改动须保持单屏清晰焦点、无遮挡无 375px 横向溢出，并附真实截图核验。',
    counterexample: '纯后端接口或 CLI 工具输出不适用视觉布局约束。',
  },
  proxy_llm: {
    antiPattern: '跳过代理遥测、忽略重复噪声或空上下文透传',
    rule: '代理层需保留 EMPTY_CTX_PASS 透传、完整遥测与去重锚定，并按任务成本合理路由。',
    counterexample: '静态健康探针 /health 与 /api/readyz 不经 LLM 代理链。',
  },
  persistence_db: {
    antiPattern: '不做备份或未校验作用域就直接覆写历史状态与数据库结构',
    rule: '持久化改动必须支持可回溯快照与作用域隔离，严禁跨项目串档或静默覆写。',
    counterexample: '只读查询接口不需要创建写快照。',
  },
  narrative_rp: {
    antiPattern: '把故事过程锁死黑盒、让角色全知降智或阉割自由输入',
    rule: '叙事须外置 Fabula/Syuzhet、伏笔证据、角色 BDI 盲区及现实制度摩擦，保留自由行动。',
    counterexample: 'NewType 纯工程治理 API 不需要注入故事角色 BDI。',
  },
  arch_gates: {
    antiPattern: '继续往高扇出中枢塞业务逻辑、留空 catch 或绕过三门禁',
    rule: '新功能必须外提独立小模块经统一脊柱转发，缺失必填字段 fail-closed，改动必过三门禁。',
    counterexample: '既有单行 bug 修复或导出转发调整允许就地最小改动。',
  },
  spatial_ego: {
    antiPattern: '跳过空间铺点与悬置矛盾，急着压成扁平结论或偷换概念',
    rule: '复杂问题须先铺质量维度与未定态 OPEN_SUPERPOSITION，再走跨层同构发散与路标收敛。',
    counterexample: '明确的单行拼写/语法修复无需展开四圈发散。',
  },
  communication: {
    antiPattern: '满屏英文黑话或把情绪牢骚照字面当施工指令',
    rule: '面向用户默认大白话中文；先判定语用类型（牢骚抓根因/纠偏/施工/解释）再响应。',
    counterexample: '代码标识符、API 路径与测试断言字面量须保持原样。',
  },
  general: {
    antiPattern: '把未核查的原话直接当成已验证全局规则或口头敷衍了事',
    rule: '先补齐明确作用域 boundary、可执行验收条件与真实证据引用，再申请转正入库。',
    counterexample: '纯情绪感叹或一次性的闲聊片段不适合固化为长期工程规则。',
  },
};

const STOP_RE = /^(好的|继续|可以|行|嗯|哦|啊|吗|呢|靠|唉|\?+|\.+|[\s\W]+)$/;

function locateUserDataFile(repoRoot) {
  const candidates = [
    path.resolve(repoRoot, '..', 'DeepSeekHarness', 'data', 'user_data.json'),
    path.join(repoRoot, 'data', 'user_data.json'),
  ];
  for (const f of candidates) {
    if (fs.existsSync(f)) return f;
  }
  return null;
}

// Derive tailored rule, antiPattern & real topic triggers from the actual utterance text.
function buildTailoredDraft(item, activeRuleCount) {
  const cleanExcerpt = item.text.replace(/[\r\n]+/g, ' ').trim();
  const validBounds = new Set([
    'global', 'ui_layout', 'proxy_llm', 'persistence_db', 'narrative_rp', 'arch_gates', 'spatial_ego', 'communication',
  ]);
  const safeBoundary = validBounds.has(item.boundary) ? item.boundary : 'global';
  const base = DRAFT_RECIPES[safeBoundary] || DRAFT_RECIPES[item.boundary] || DRAFT_RECIPES.general;
  const hit = INTENT_PATTERNS.find((p) => p.re.test(cleanExcerpt));
  const rawTokens = cleanExcerpt.match(/[\u4e00-\u9fa5]{2,5}|[a-zA-Z][a-zA-Z0-9_-]{3,}/g) || [];
  const stopTok = new Set([
    '你们', '我们', '自己', '这个', '那个', '怎么', '什么', '不是', '就是', '因为', '所以', '而且', '其实',
    '如果', '已经', '觉得', '应该', '可以', '还是', '这么', '那么', '这种', '那种', '一下', '一个', '一些',
    '然后', '或者', '但是', '不过', '没有', '现在', '以后', '之前', '问题', '部分', '感觉', 'new', 'newt',
  ]);
  const ventRe = /煞笔|傻逼|他妈|妈的|cnm|nmd|白痴|你们这群|我是让你|滚去|滚回|卧槽/;
  const cleanRaw = rawTokens.filter((t) => !stopTok.has(t.toLowerCase()) && !/^[0-9]+$/.test(t) && !ventRe.test(t));
  const kw = hit
    ? [...new Set(hit.triggers)].slice(0, 5)
    : [...new Set(cleanRaw)].slice(0, 5);
  const triggers = kw.length > 0 ? kw : [safeBoundary];
  const role = ['arch_gates', 'spatial_ego', 'persistence_db'].includes(safeBoundary)
    ? 'human_engineer'
    : (['ui_layout', 'communication'].includes(safeBoundary) ? 'operator' : 'agent');
  const polarity = item.kind === 'taboo' ? 'lesson' : 'experience';
  return {
    ruleId: `draft_${safeBoundary}_${item.kind}_${item.idx}`,
    boundary: safeBoundary,
    severity: item.kind === 'taboo' ? 'P1' : 'P2',
    polarity,
    role,
    symptom: cleanExcerpt.slice(0, 120),
    rootCause: `待审复核：源自历史${item.kind === 'taboo' ? '禁忌' : '偏好'}（未命中既有 ${activeRuleCount} 条主规则触发词）`
      + (hit ? `，识别到「${hit.triggers[0]}」模式。` : '。'),
    antiPattern: hit ? hit.antiPattern : base.antiPattern,
    rule: hit ? hit.rule : base.rule,
    triggers,
    evidenceRef: item.ref,
    status: 'DRAFT_PENDING_REVIEW',
    counterexamples: [base.counterexample],
    rawExcerpt: cleanExcerpt.slice(0, 120),
  };
}

export function mineUncoveredExperiences({ dataDir, repoRoot, maxDrafts = 12 } = {}) {
  const sourceFile = locateUserDataFile(repoRoot);
  if (!sourceFile) return { ok: false, code: 'USER_DATA_NOT_FOUND', searchedFrom: repoRoot };
  const doc = safeReadJson(sourceFile, null);
  if (!doc) return { ok: false, code: 'USER_DATA_PARSE_FAILED', sourceFile };

  const taboos = [...new Set((Array.isArray(doc.taboos) ? doc.taboos : []).map(normText).filter(Boolean))];
  const prefs = [...new Set((Array.isArray(doc.preferences) ? doc.preferences : []).map(normText).filter(Boolean))];
  const all = [
    ...taboos.map((text, idx) => ({ text, kind: 'taboo', idx: idx + 1, ref: `user_data:taboos#${idx + 1}` })),
    ...prefs.map((text, idx) => ({ text, kind: 'pref', idx: idx + 1, ref: `user_data:prefs#${idx + 1}` })),
  ];

  const rules = (createScopedLearningStore(dataDir).getState().rules || []).filter((r) => !r.revoked);
  const byBoundary = {};
  let coveredCount = 0;
  const uncovered = [];

  for (const item of all) {
    const isCovered = rules.some((r) => (r.triggers || []).some((kw) => kw && item.text.includes(kw)));
    if (isCovered) {
      coveredCount += 1;
      continue;
    }
    if (item.text.length < 8 || STOP_RE.test(item.text)) continue;
    const dom = inferDomainBoundary(item.text, 'global');
    byBoundary[dom] = (byBoundary[dom] || 0) + 1;
    uncovered.push({ ...item, boundary: dom });
  }

  uncovered.sort((a, b) => (a.kind === b.kind ? b.text.length - a.text.length : (a.kind === 'taboo' ? -1 : 1)));
  const seenExcerpt = new Set();
  const drafts = [];
  for (const item of uncovered) {
    if (drafts.length >= Math.max(1, Math.min(30, Number(maxDrafts) || 12))) break;
    const sig = item.text.slice(0, 20);
    if (seenExcerpt.has(sig)) continue;
    seenExcerpt.add(sig);
    drafts.push(buildTailoredDraft(item, rules.length));
  }

  const coverageRatio = all.length > 0 ? Number((coveredCount / all.length).toFixed(3)) : 0;
  return {
    ok: true,
    schema: 'newtype.experience_miner.v1',
    sourceFile,
    totalUniqueTaboos: taboos.length,
    totalUniquePrefs: prefs.length,
    totalUniqueItems: all.length,
    activeRuleCount: rules.length,
    coveredCount,
    uncoveredSubstantiveCount: uncovered.length,
    coverageRatio,
    uncoveredByBoundary: byBoundary,
    draftCount: drafts.length,
    drafts,
    disclaimer: '矿工只生成 DRAFT_PENDING_REVIEW 待审草稿，绝不把未复核原话自动塞进 ACTIVE 规则库污染判断。',
  };
}
