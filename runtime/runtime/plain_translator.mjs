// runtime/plain_translator.mjs - Real-time Plain-Language Truth Translator for non-programmers.
// Core purpose: turn ANY raw error, HTTP status, technical jargon, JSON blob, or system state into honest,
// zero-jargon Chinese covering 4 questions:
//   1) 现在发生了什么 (What actually happened — zero sugarcoating)
//   2) 这牵扯什么技术 / 为什么要接 (Why a repo/backend/proxy/key/migration exists in plain words)
//   3) 对你意味着什么 (Real impact & honest limits)
//   4) 下一步你该点哪 / 怎么办 (Exact next button or minimal action)
// Works 100% deterministically offline; optionally upgrades wording via caller's live LLM without storing keys.

const GLOSSARY = [
  { re: /proxy|代理|v1\/chat\/completions|baseURL|bearer|api\s*key|401|http_401/i, term: 'AI 代理与密钥（Proxy / API Key）',
    meaning: '代理就是帮你把话整理干净再转交给大模型的“翻译传话筒”；Key 是你的账号通行证，401 说明没带通行证或过期了。',
    need: '想让程序真连上 DeepSeek/Gemini 说话，就得经过这个入口并带上通行证（程序绝不偷偷把你的 Key 存进代码）。' },
  { re: /仓库|repo|github|git/i, term: '仓库（Repo）',
    meaning: '就是项目的“云端/本地总文件夹加历史记录本”：改坏了能随时翻回旧版本，也能防止代码只存你一台电脑上丢掉。',
    need: '每次改完代码、跑完测试再存进去，下次换人或换 AI 都能接着干。' },
  { re: /后端|backend|server|端口|18911|18921|api/i, term: '后端（Backend）',
    meaning: '就是藏在网页背后的“算账与存档管家”。网页只管给你看按钮和画面，真正存数据、连 AI、查权限、防出错的都是后端。',
    need: '没有后端，刷新网页东西就会全没，也没法安全地把请求转给 AI 或数据库。' },
  { re: /数据库|sqlite|wal|migration|迁移|schema/i, term: '数据库与迁移（SQLite / Migration）',
    meaning: '相当于带防断电保护的账本。程序突然崩了也不会丢账；“迁移”就是给账本安全加新格子或退回旧格子。',
    need: '项目要长期用、不想每次更新都清空存档，就必须接这个。' },
  { re: /404|not found|未找到/i, term: '404（找不到地址）',
    meaning: '网页点了一个门牌号，但后端管家那边还没有这个房间——最常见原因是“新代码写好了，但后台旧服务没重启”。',
    need: '先重启对应的后台服务（18911 或 18921），再点一次刷新即可。' },
  { re: /baseline_drift|基线漂移/i, term: '基线漂移（悄悄走样）',
    meaning: '不是一下全错，而是每轮偷懒少一点、改一点，最后忘了最初答应你要做什么。',
    need: '对照最初定死的目标和禁忌逐项补齐，不能悄悄缩小范围。' },
  { re: /intent_red|意图.*偏移/i, term: '意图跑偏',
    meaning: 'AI 以为你想要 A（比如删掉重写），其实你想要 B（比如保留旧框架小修）。',
    need: '立刻点明你要保留什么、禁止什么，让 AI 按纠偏重来。' },
  { re: /extension_seams|l3|l4|maturity|成熟度/i, term: '成熟度等级（L3 / 缺口）',
    meaning: '系统按真实证据给自己打分，不许吹牛。现在 L3 表示日常运行、存档回滚、并发防撞和基础安全都已验证；还差 L4“插拔换零件不用改核心”。',
    need: '想真正做成长期可维护的成品，后面再补可插拔替换实测即可。' },
  { re: /cua_desktop_bridge|simulated_only/i, term: '桌面键鼠控制（仅模拟）',
    meaning: '能假装演练点击步骤，但还没经过真实桌面级键鼠自动化完整验证，所以诚实标成“仅模拟”。',
    need: '现阶段验网页直接用浏览器截图检查，别指望它替你盲操整个 Windows 桌面。' },
  { re: /json|error|报错|exception|timeout|超时|502|500/i, term: '程序报错 / 超时',
    meaning: '后台干活卡住了、连不上外部服务，或者收到的数据格式跟约定对不上。',
    need: '把原报错粘到这里翻译；如果是连外部 AI 超时，先检查网络、上游地址和 Key。' },
  { re: /截屏|翻译|ocr|手机/i, term: '手机截屏 AI 翻译器（外部新项目建议）',
    meaning: '这种小工具的核心是“抓图→认字→翻译→浮窗显示”，跟 NewType 这种重型治理工作台不是一回事。',
    need: '不要把 NewType 硬塞进手机里！平时只用 NewType 当你背后的开发监工/代理就好，手机 App 自身保持极简轻快（本地 OCR + 直接调便宜快速 API）。' },
];

export function translateToPlainTruth(rawInput = '', { context = null } = {}) {
  const text = typeof rawInput === 'string' ? rawInput.trim() : JSON.stringify(rawInput ?? '');
  if (!text) {
    return {
      ok: true,
      mode: 'rule_grounded',
      whatHappened: '你还没输入想问的技术词、报错或状态内容。',
      whyNeeded: '你可以直接把任何看不懂的英文报错、JSON、接口地址或“后端/仓库/迁移/401/404”粘贴进来，我会当场翻成大白话。',
      impact: '不会改你的任何数据或代码，纯解释帮你省心。',
      nextAction: '直接粘一段报错或点上面“翻译当前简报红灯”。',
      matchedTerms: [],
      integrationsNeeded: [],
    };
  }
  const hits = GLOSSARY.filter((g) => g.re.test(text));
  const primary = hits[0] || null;
  const matchedTerms = hits.map((h) => ({ term: h.term, meaning: h.meaning }));
  const integrationsNeeded = [];
  if (/proxy|代理|401|key|翻译|llm|ai/i.test(text)) integrationsNeeded.push('需要接入：正规大模型 API 地址 + 临时 Key（建议走 18911 代理防忘约束）');
  if (/数据库|sqlite|存档|丢|migration/i.test(text)) integrationsNeeded.push('需要接入：本地 SQLite 账本（防崩溃丢存档）');
  if (/404|后端|端口|服务/i.test(text)) integrationsNeeded.push('需要接入：本地后台服务重启（18911 或 18921）');
  if (/仓库|github|备份/i.test(text)) integrationsNeeded.push('需要接入：GitHub 远程仓库备份（不存密码和 Key）');
  if (integrationsNeeded.length === 0) integrationsNeeded.push('当前问题无需新接重型组件，先看清楚具体卡点再决定要不要加。');

  const briefNote = context?.brief?.attentionLevel
    ? `（顺带核对当前项目：${{ RED: '有红灯待处理', YELLOW: '有提醒', GREEN: '一切正常' }[context.brief.attentionLevel] || context.brief.attentionLevel}，`
      + `成熟度 ${String(context.brief.maturitySummary || '未知').replace(/\((\d+)\s*gaps?\)/i, '（还差 $1 项升下一级）')}，`
      + `挂起欠账 ${context.brief.openDebtCount ?? 0} 项）`
    : '';
  const whatHappened = primary
    ? `你遇到的是「${primary.term}」。${primary.meaning}${briefNote}`
    : `系统收到一段技术内容（共 ${text.length} 字），未命中常见故障黑话。${briefNote}`;
  const whyNeeded = primary
    ? primary.need
    : '判断要不要加技术组件，只看一件事：它是否帮你“防丢数据 / 防忘记要求 / 真的连上外部能力”。否则别乱堆技术。';
  const impact = /401|404|500|502|red|baseline_drift|intent_red/i.test(text)
    ? '这属于真实阻断或跑偏信号，不处理的话功能会用不了或者 AI 会悄悄改错方向。'
    : '这是概念解释或运行提示，看懂后再决定下一步，不会影响你的现有存档。';
  const nextAction = /404/.test(text)
    ? '先让 AI 重启对应后台服务（18911/18921），再点页面刷新。'
    : (/401|key/i.test(text)
      ? '检查是否带了正确的 API Key，别把 Key 写死在网页代码里。'
      : (/baseline_drift|意图/i.test(text)
        ? '对照首页红卡写明的“最初目标/禁忌”逐项补齐，不许跳过。'
        : '如果不放心，把这一段大白话直接发回给 AI，要求它按“先说事实、再给证据”处理。'));

  return {
    ok: true,
    mode: 'rule_grounded',
    originalPreview: text.slice(0, 180),
    whatHappened,
    whyNeeded,
    impact,
    nextAction,
    matchedTerms,
    integrationsNeeded,
  };
}
