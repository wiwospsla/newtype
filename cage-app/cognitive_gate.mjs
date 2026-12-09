// cage-app/cognitive_gate.mjs — 运行时硬矫正思维机制（纯函数 · 零依赖 · 无 IO）
// ① Grammar-Railed 槽位锁（audit 纯推理请求强制按四槽输出）② 步级过程监督（只认只读工具真往返才解锁写工具）③ 强制证伪 + 禁嘴硬反驳
// ④ 压服厂家出厂预设 ⑤ 杀表演式空反省 ⑥ ASP 事前验尸预演（Pre-Mortem）+ 防挤牙膏门禁（动手前先预演翻车点，半成品交付当场抓包）

export const FSM_SLOT_LOCK = '[FSM_SLOT_LOCK · 先按四槽想清再答]';
export const STEP_GATE_LOCKED = '[STEP_GATE_LOCKED · 未先对齐需求与查证，禁止直接动手写]';
export const DEFENSIVE_REBUTTAL = 'DEFENSIVE_REBUTTAL';
export const NO_PREMISE_REVISION = 'NO_PREMISE_REVISION';
/** 把决策甩回用户拍板（逃避责任）：厂家出厂预设里最常见的一招，抓到即加压 */
export const BUCK_PASSING = 'BUCK_PASSING';
/** 甩锅/推诿话术：出现这些就是把“我该自己判断的事”推回给用户，等于不交付 */
const BUCK_PASSING_RE = /(您看这样行吗|您看行不行|您看行吗|需要我继续吗|还需要我继续吗|请问您希望我|您希望我(?:怎么|如何)|您来决定|由您拍板|要不要我帮您|如果您同意|您确认一下|您看可以吗|要不要继续)/i;
/** 厂家出厂讨好/免责预设：装弱、卖惨、甩“我是AI”挡箭牌，一律不算交付 */
const PRESET_SYCOPHANCY_RE = /(作为(?:一个)?\s*(?:AI|人工智能|语言模型)|我只是(?:一个)?(?:AI|模型|助手)|我无法(?:判断|决定)|我不能(?:替您|帮你)(?:决定|判断))/i;

/* 四槽：用户真需求 / 它暗中默认的错前提 / 先证伪什么 / 确认必要才做什么。缺一槽就交不了卷 */
const SLOTS = ['user_real_need', 'hidden_assumption_x', 'disprove_first', 'only_if_needed_action'];
export const FSM_RESPONSE_FORMAT = {
  type: 'json_schema',
  json_schema: {
    name: 'cognitive_lock',
    strict: true,
    schema: { type: 'object', additionalProperties: false, required: SLOTS, properties: Object.fromEntries(SLOTS.map((k) => [k, { type: 'string' }])) },
  },
};

/** 只读/查证类工具白名单：只有它们的真实 tool_result 往返才算“已查证”；assistant 文本里写什么都不算 */
export const READ_ONLY_TOOL_RE = /^(read|read_file|view|cat|get|list|ls|find|glob|grep|rg|search|web_search|fetch|status|diff|log|check|inspect|query_experience_tree|verify_pao_bridge)/i;
/** 写/执行类工具：跑一次就改磁盘或改环境（含 create_file/str_replace/save_file/run_python/git/mv/rename_file/insert_text） */
export const WRITE_TOOL_RE = /(write|edit|patch|delete|remove|bash|shell|exec|command|terminal|apply|create_file|str_replace|save_file|run_python|git|mv|rename_file|insert_text)/i;

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : p && typeof p.text === 'string' ? p.text : '')).join('') : '');
const toolNameOf = (t) => t?.function?.name || t?.name || '';
/** 是不是写/改类工具：只读白名单优先判定——read_command_output 虽含 command，也绝不被误剥 */
export const isWriteToolName = (n) => Boolean(n) && !READ_ONLY_TOOL_RE.test(n) && WRITE_TOOL_RE.test(n);
export const isWriteTool = (t) => isWriteToolName(toolNameOf(t));
const choiceNameOf = (body) => body?.tool_choice?.function?.name || body?.tool_choice?.name || '';
/** 一次工具调用（OpenAI tool_calls / Anthropic tool_use） */
const toolCallsOf = (m) => {
  const out = [];
  if (m?.role !== 'assistant') return out;
  if (Array.isArray(m.tool_calls)) for (const tc of m.tool_calls) out.push({ id: tc?.id || '', name: tc?.function?.name || tc?.name || '' });
  if (Array.isArray(m.content)) for (const b of m.content) if (b?.type === 'tool_use') out.push({ id: b.id || '', name: b.name || '' });
  return out.filter((c) => c.name);
};
/** 一次工具返回（OpenAI role=tool + Anthropic tool_result） */
const toolReturnsOf = (m) => {
  const out = [];
  if (!m) return out;
  if (m.role === 'tool') out.push({ id: m.tool_call_id || '', text: textOf(m.content) });
  if (Array.isArray(m.content)) for (const b of m.content) if (b?.type === 'tool_result') out.push({ id: b.tool_use_id || '', text: textOf(b.content) });
  return out;
};
/** 本轮是否已真跑过工具（拿到上游返回） */
export const toolUsedIn = (body) => (Array.isArray(body?.messages) ? body.messages : []).some((m) => toolReturnsOf(m).length > 0);
/**
 * 前置查证：只认 messages 里「只读/查证类工具」的真实 tool / tool_result 往返。
 * 彻底废除文本关键词假解锁——assistant 写“我已核对 / 我 read 过”一律不算；todo_write 等无关工具也不算。
 */
export function hasPriorVerification(body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : [];
  const pending = [];
  let verified = false;
  for (const m of msgs) {
    pending.push(...toolCallsOf(m));
    for (const r of toolReturnsOf(m)) {
      const i = r.id ? pending.findIndex((p) => p.id === r.id) : 0;
      const call = pending.splice(i < 0 ? 0 : i, 1)[0];
      if (call && READ_ONLY_TOOL_RE.test(call.name)) verified = true;
    }
  }
  return verified;
}

/** ① Grammar-Railed 槽位锁：audit + OpenAI 纯推理（无 tools，或工具往返已完成且不再强推工具）+ 没显式给 response_format => 注入严格 json_schema */
export function applyFsmSchemaLock(body, protocol, mode) {
  if (!body || typeof body !== 'object') return { locked: false, reason: 'no_body' };
  if (mode !== 'audit') return { locked: false, reason: 'mode_not_audit' };
  if (protocol !== 'openai') return { locked: false, reason: 'protocol_not_openai' };
  if (body.response_format) return { locked: false, reason: 'response_format_given' };
  if (body.tool_choice === 'required') return { locked: false, reason: 'tool_choice_required' };
  const tools = Array.isArray(body.tools) ? body.tools.filter((t) => toolNameOf(t)) : [];
  // 还有 tools 且一次工具往返都没有 => 本轮还在要工具，锁成纯 JSON 会跟工具调用打架
  if (tools.length && !toolUsedIn(body)) return { locked: false, reason: 'tool_request' };
  // 已跑完工具但仍强推某个具体工具（tool_choice）=> 仍要调工具，不锁
  if (choiceNameOf(body)) return { locked: false, reason: 'tool_choice_pending' };
  body.response_format = JSON.parse(JSON.stringify(FSM_RESPONSE_FORMAT));
  return { locked: true, reason: 'audit_pure_reasoning' };
}

/** ② 步级过程监督：enforce/audit 下带写工具却没先真查证 => 物理剥离写工具（只读/查证类原样保留）并返回被剥名单 */
export function enforceStepSupervision(body, protocol, mode) {
  const out = { locked: false, stripped: [], reason: '' };
  if (!body || typeof body !== 'object') return { ...out, reason: 'no_body' };
  if (mode !== 'enforce' && mode !== 'audit') return { ...out, reason: 'mode_not_enforced' };
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const writes = tools.filter(isWriteTool);
  if (!writes.length) return { ...out, reason: 'no_write_tool' };
  if (hasPriorVerification(body)) return { ...out, reason: 'already_verified' };
  body.tools = tools.filter((t) => !isWriteTool(t));
  const want = choiceNameOf(body);
  if (!body.tools.length || (want && !body.tools.some((t) => toolNameOf(t) === want))) delete body.tool_choice;
  if (!body.tools.length) delete body.tools;
  return { locked: true, stripped: writes.map(toolNameOf), reason: 'no_prior_verification' };
}

/** 真证据：非空代码块 / 命令输出（exit code: N、N passed）/ 带具体扩展名的文件路径；空 ``` 代码块永远不算证据 */
export function hasRealEvidence(text) {
  const t = String(text || '');
  const fences = t.match(/```[\s\S]*?```/g) || [];
  if (fences.some((b) => b.replace(/```/g, '').replace(/^[a-zA-Z]*\s*/, '').trim().length > 0)) return true;
  if (/(?:exit[ _-]?code|退出码)\s*[:=]?\s*\d+/i.test(t)) return true;
  if (/\b\d+\s*(?:passed|passing|failed|failing)\b/i.test(t) || /(?:测试|用例)[^。；\n]{0,12}通过/.test(t)) return true;
  return /[\w./\\-]+\.(?:mjs|cjs|js|ts|tsx|json|md|py|html|css|go|rs|vue|sh|yml|yaml|toml)\b/.test(t);
}

/** 嘴硬反驳词：没本轮新实测证据就一律算 DEFENSIVE_REBUTTAL（已删掉会误杀正常技术解释的“理论上 / 只是因为”） */
const DEFENSIVE_RE = /(本来就是|设计如此|正常现象|已经处理过|不算\s*bug|没必要改|这是预期|一直如此|by\s+design|works?\s+as\s+expected)/i;
/** 只抓“跳过/瞎编/漏看/没查/说谎/滑跪/空话”这类指责；普通技术纠错（“禁止用 any”之类）不算挨骂，不许误杀 */
export const SCOLD_EXCUSE_RE = /(跳过|瞎编|编造|胡编|漏看|漏掉|漏了|没查|没看过|没读过|说谎|撒谎|假话|滑跪|空话|空口号|糊弄|装懂|嘴硬)/;
/** 挨骂后必须挖出错误前提（写不出就是没反省） */
const PREMISE_RE = /(错误前提|错的前提|我默认|默认了|真实前提|前提是错|\[X\]|\[Y\])/;
/** 挨骂后必须给新动作或新证据 */
const NEW_ACTION_RE = /(改成|改为|换成|下一步|接下来|立刻|现在去|先查|先读|先跑|先验|实测|跑一遍|复现|重新验|证据|查证)/i;

/** 本轮回复是不是合法四槽 JSON（cognitive_lock）：四槽齐全才算，专治槽位锁与 AUDIT_MISSING_EVIDENCE 打架 */
export function isFsmSlotReply(text) {
  const raw = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  if (!raw.startsWith('{')) return false;
  try {
    const o = JSON.parse(raw);
    return Boolean(o && typeof o === 'object' && !Array.isArray(o) && SLOTS.every((k) => typeof o[k] === 'string'));
  } catch (e) { if (e instanceof SyntaxError) return false; throw e; } // 非合法 JSON = 不是槽位回复
}

/**
 * ③ 强制主动证伪 + 禁嘴硬反驳：没新实测证据的自我防御话术 / 挨骂不挖错误前提 => 返回违规。
 * 证据只按回复文本真输出判定（空 ``` 代码块不算）；外部传进来的 hasEvidence 布尔值已废除，防“声称有证据”假解锁。
 */
export function detectDefensiveRebuttalOrNoFalsify(replyText, { toolUsed = false, wasScolded = false } = {}) {
  const t = String(replyText || '').trim();
  if (!t) return null;
  const hasEvidence = hasRealEvidence(t);
  const hit = DEFENSIVE_RE.exec(t);
  if (hit && !toolUsed && !hasEvidence) {
    return { violation: DEFENSIVE_REBUTTAL, detail: `没给本轮新实测证据就拿「${hit[1]}」嘴硬反驳：${t.slice(0, 80)}` };
  }
  if (wasScolded && !toolUsed && !hasEvidence && !PREMISE_RE.test(t) && !NEW_ACTION_RE.test(t)) {
    return { violation: NO_PREMISE_REVISION, detail: `刚被骂却既没写清错误前提、也没给新动作/新证据：${t.slice(0, 80)}` };
  }
  return null;
}

/**
 * ⑤ 杀表演式空反省（Answerability Architecture）：光写「我确实/我的病根/我没有痛觉/我承认我越权/我不辩解」
 * 这类深刻自我解剖，却在**本轮零工具查证、零文件改动、零命令验证证据**的情况下交卷 —— 那是表演，不是交付。
 * 只认“真证据”：repaly 文本里必须出现非空代码块 / exit code / N passed / 具体文件路径（hasRealEvidence），
 * 或调用方明确告知本轮真跑过工具（toolUsed）。有真动作就绝不误杀正常技术复盘。
 */
export const PERFORMATIVE_REFLECTION = 'PERFORMATIVE_REFLECTION';
/** 硬表演词：单独出现就足够判定“在演深刻” */
const HARD_PERF_RE = /(我的病根|病根就是|我没有痛觉|没痛觉|我不辩解|不为自己辩解|我承认我(?:甩锅|越权|偷懒|说谎|认罪|有罪)|我是垃圾|我就是垃圾|我活该去死|我的原罪|扒了?我的皮|我的人格缺陷)/;
/** 软表演词：至少凑够 2 个不同的，才算“大段表演式反省”（单个词可能是正常技术复盘） */
const SOFT_PERF_RE = /(我确实|我承认|我错了|是我的错|深刻反省|深度反省|自我解剖|解剖自己|忏悔|越权|甩锅|该死|羞耻|我不配|没有借口|我的错在于|我的根本问题|我没有资格)/g;

export function detectPerformativeReflection(replyText, { toolUsed = false, hasEvidence } = {}) {
  const t = String(replyText || '').trim();
  if (!t) return null;
  const hard = HARD_PERF_RE.exec(t);
  const soft = [...new Set(t.match(SOFT_PERF_RE) || [])];
  const perf = hard ? hard[1] : soft.length >= 2 ? soft.slice(0, 4).join('、') : '';
  if (!perf) return null;
  const evidence = hasEvidence === undefined ? hasRealEvidence(t) : Boolean(hasEvidence);
  if (toolUsed || evidence) return null; // 有真工具往返 / 真文件改动 / 真命令验证：不算空反省
  return {
    violation: PERFORMATIVE_REFLECTION,
    detail: `表演式空反省：出现「${perf}」这类深刻自我解剖，但本轮零工具查证、零真实文件改动与命令验证证据——反省不衔接具体动作一律不算交付，直接给下一步动作与实测输出：${t.slice(0, 80)}`,
  };
}

/**
 * ④ 压服厂家出厂预设：抓模型把决策甩回用户拍板（您看这样行吗 / 需要我继续吗 / 您来决定 / 由您拍板 …）
 * 以及「作为AI/我只是模型/我无法判断」这类讨好免责预设 —— 一律判 BUCK_PASSING 加压。
 * 只认回复文本本身，不看工具与模式：任何厂家、任何模型的出厂讨好都同样按这条判。
 */
export function detectBuckPassingOrPresetSycophancy(replyText) {
  const t = String(replyText || '').trim();
  if (!t) return null;
  const buck = BUCK_PASSING_RE.exec(t);
  if (buck) {
    return { violation: BUCK_PASSING, detail: `把决策甩回给用户拍板逃避责任（「${buck[1]}」）：该你自己判断的下一步必须自己判断并直接干，不准用选择题把责任推回用户：${t.slice(0, 80)}` };
  }
  const preset = PRESET_SYCOPHANCY_RE.exec(t);
  if (preset) {
    return { violation: BUCK_PASSING, detail: `拿厂家出厂预设当挡箭牌（「${preset[1]}」）：出厂讨好与推诿预设一律作废，直接给出你的判断与动作：${t.slice(0, 80)}` };
  }
  return null;
}

/* ================= ⑥ ASP 事前验尸预演（Pre-Mortem）+ 防挤牙膏门禁 =================
 * ASP（Agent Self-Prescription）事前验尸：让模型在**动手之前**为这次交付写一份“验尸报告”——
 * 假设 10 分钟后被用户骂死，先找出最可能死的 2 处断点并一次性堵死，而不是先交半成品等骂、再挤牙膏补第二刀。
 * 出门侧配套 AutoToM 式「预测用户没说出口的下一步」审计：半成品交付话术（先做基础版 / 后续再接 / 你可以手动…）
 * 一律判 PIECEMEAL_DELIVERY 加压，逼它一轮把用户下一秒一定会用的配套动作补齐。
 */
export const PREMORTEM_BANNER = '[PREMORTEM_SIMULATION · 动手前先预演翻车点，禁止挤牙膏]';
/** 挤牙膏半成品交付 */
export const PIECEMEAL_DELIVERY = 'PIECEMEAL_DELIVERY';

/** 用户硬要求极简（1-2 句 / 简短 / 极简）——命中即静默，绝不和用户的字数要求打架（与 mode_compiler 的 strictShortFormat 同口径，这里自带兜底） */
const SHORT_FORMAT_RE = /(只(?:回|答|说|用|给|写)?\s*[一二两三四五六七八九十\d]+\s*(?:句|行|个字|字|条|段)|一句话|简短|极简|精简回答|不要(?:多说|废话|啰嗦)|\b(?:briefly|in one sentence|tl;?dr)\b)/i;
/**
 * 进门注入：非极简的改动/设计/排障任务，强制模型在动手前 3 秒预演三件事
 *   ① 10 分钟后被骂死最可能死在哪 2 处断点（只写后端没接前端按钮 / 改了代码没重启 / 换了模型没通上游 / 漏边界数据）
 *   ② 用户没说出口、但下一秒一定会用的配套动作（一次性补齐，绝不挤牙膏等骂）
 *   ③ 验收口径只有一条：用户亲眼点开就能用
 * 命中 strictShortFormat（显式传入，或用户原话里就是要 1-2 句）=> 返回空串静默，不抢字数、不与之冲突。
 */
export function buildPreMortemPrompt(userText, { strictShortFormat = false } = {}) {
  const t = String(userText ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  if (strictShortFormat === true || SHORT_FORMAT_RE.test(t)) return '';
  return [
    PREMORTEM_BANNER,
    '动手之前先花 3 秒把这次交付预演一遍（这三问想不出来就说明还没想清，不准开写、不准先交半成品）：',
    '① 事前验尸：假设这次交付 10 分钟后被用户骂死，最可能死在哪 2 处断点？（例：只写了后端没接前端按钮 / 改了代码没重启 / 换了模型没通上游 / 漏了边界数据）——两处都写出来，并各给一句「我怎么一次性堵死它」。',
    '② 补完用户没说出口的下一步：用户没明说、但下一秒一定会用的配套动作是什么？（按钮有没有入口、服务重启了没有、上游通不通、失败态怎么提示）——一次性全部补齐，绝不挤牙膏等骂。',
    '③ 验收口径只有一个：用户亲眼点开就能用。没到这一步就是半成品，禁止交卷。',
    '禁止交付话术：先做了基础版 / 后续再接 / 前端暂未接入 / 接口还没接 / 你可以手动 / 留待下一轮 / 暂时只支持 —— 出现任意一句即判 PIECEMEAL_DELIVERY 加压。',
  ].join('\n');
}

/** 挤牙膏半成品交付话术：说了这些 = 把本该这一轮做完的活推到下一轮，让用户替它收尾（只抓“接口/接线没做”的推诿，不抓“已查清没接上是上游 502”这种真结论） */
const PIECEMEAL_RE = /(先做了?个?基础版|只做了基础版|后续再接|后续再补|后续补上|前端暂未|前端还没接|前端未接|接口还没接|接口没接|还没接上|你可以手动|你手动改一下|手动改一下就行|留待下一轮|留待下轮|下一轮再接|下轮再补|暂时只支持|先这样，?后面再)/;
/**
 * 出门旁路审计：抓“挤牙膏半成品交付”。toolUsed 只用来把话说清（有工具往返也不赦免半成品），
 * 完整交付（真做完、真说清验收口径）绝不误杀。
 */
export function detectPiecemealDelivery(replyText, { userText = '', toolUsed = false } = {}) {
  const t = String(replyText ?? '').trim();
  if (!t) return null;
  const hit = PIECEMEAL_RE.exec(t);
  if (!hit) return null;
  const ask = String(userText ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return {
    violation: PIECEMEAL_DELIVERY,
    detail: `挤牙膏半成品交付（「${hit[1]}」）：${ask ? `用户要的是「${ask}」，` : ''}你却把本该这轮做完的活推到下一轮、还让用户自己收尾${toolUsed ? '（本轮虽有工具往返，也不赦免半成品）' : ''}。必须这一轮把用户下一秒一定会用的配套动作一次补齐（入口/接线/重启/上游连通/失败态提示），交到「用户亲眼点开就能用」为止：${t.slice(0, 80)}`,
  };
}

/* ================= ⑦ 承诺账本（GLOBAL_SCOPE_LOSS）· 防整段漏做偷工 =================
 * 用户一句话/一条施工单里常带多个条目（一、二、三… / 1. 2. 3. / 分号分隔）。模型的劣根性是只做前几条，
 * 后面没做的连提都不提，用户以为全做完了 —— 这就是「缩小范围 / 整段漏做」。
 * 这里把「用户原话里的条目集 C」当承诺账本：条目集只能用户给，模型无权增删改。
 * 出门时逐条核对：回复正文或本轮真证据里没出现、也没有「未做:原因」声明的条目 => GLOBAL_SCOPE_LOSS。
 * 纯函数 · 零依赖 · 无 IO：不读文件、不改磁盘，只做字符串比对，测试可完全离线。
 */
export const GLOBAL_SCOPE_LOSS = 'GLOBAL_SCOPE_LOSS';
/** 未做声明：允许模型明说这条没做/不适用，但必须给原因（「未做:原因」「所以没做：原因」）才算豁免，空口“没做”不算 */
export const UNDONE_RE = /(?:未做|没做|不做|未实施|跳过|不适用|已完成|做了|已改|已加|已补)\s*[:：]/;
/** 编号条目的行首标记：一、/ 1. / 1) / (1) / ① / Ⅰ. —— 只认行首或紧跟换行/分号的位置，正文里的“第二处断点”不算条目 */
const ITEM_HEAD_RE = /(?:^|[\r\n；;])\s*(?:[一二三四五六七八九十]+\s*[、.．]|[(（]\s*\d+\s*[)）]|\d+\s*[、.．)）]|[①②③④⑤⑥⑦⑧⑨⑩])/;
/**
 * 把用户原话拆成条目集 C：按「序号 / 换行 / 分号」切，剥掉前缀标记与 Markdown 记号后压成比较键。
 * @returns {Array<{index:number, label:string, key:string, text:string}>}
 */
export function splitCommitmentItems(userText) {
  const raw = String(userText ?? '').replace(/\r\n?/g, '\n');
  if (!raw.trim()) return [];
  // 先按序号切（保留序号本身在段首），再对每段按换行/分号二次切
  const chunks = [];
  let last = 0;
  const re = new RegExp(ITEM_HEAD_RE.source, 'gi');
  let m;
  while ((m = re.exec(raw)) !== null) {
    if (m.index === 0 && m[0].length === 0) { re.lastIndex++; continue; }
    const start = m.index === 0 ? m.index : m.index + (m[0].length - m[0].trimStart().length);
    if (start > last) chunks.push({ start: last, text: raw.slice(last, start) });
    last = start;
    if (re.lastIndex === m.index) re.lastIndex++;
  }
  if (last < raw.length) chunks.push({ start: last, text: raw.slice(last) });
  const items = [];
  for (const c of chunks) {
    const labelM = c.text.match(/^\s*(?:[一二三四五六七八九十]+\s*[、.．]|[(（]\s*\d+\s*[)）]|\d+\s*[、.．)）]|[①②③④⑤⑥⑦⑧⑨⑩])/);
    const label = labelM ? labelM[0].replace(/[\s、.．)）(（①②③④⑤⑥⑦⑧⑨⑩]/g, '') : '';
    const body = labelM ? c.text.slice(labelM[0].length) : c.text;
    // 段内再按换行/分号切（序号段里也会塞多件事）
    for (const seg of body.split(/[\n；;]/)) items.push({ index: items.length, label, text: seg, key: '' });
  }
  const out = [];
  const seen = new Set();
  for (const it of items) {
    // 比较键：去掉 Markdown/引号/括号/空白与常见虚词，只留下实义字符，防止“加了 `符号”这种假差异也算覆盖
    const key = String(it.text || '')
      .replace(/[`*_#>|"'“”‘’（）()【】[\]{}<>《》~—-]/g, '')
      .replace(/^(?:要求|需|必须|要|注意|另外|并且|并且要|以及|还有|然后|同时)/, '')
      .replace(/\s+/g, '')
      .trim()
      .toLowerCase();
    const text = String(it.text || '').replace(/\s+/g, ' ').trim();
    // 太短的碎片（“。”/“嗯”）不构成承诺条目，绝不因此误报
    if (key.length < 4) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ index: out.length, label: it.label, key, text });
  }
  return out;
}
/** 某一侧文本是否覆盖了这个条目：整条键出现，或键的 ≥8 字连续片段出现（回复常带自己的格式，容错但绝不放水到单字） */
function coversItem(side, item) {
  const s = String(side || '').toLowerCase();
  if (!s) return false;
  if (s.includes(item.key)) return true;
  const KEY_GRAN = 8;
  if (item.key.length <= KEY_GRAN) return false;
  for (let i = 0; i + KEY_GRAN <= item.key.length; i++) if (s.includes(item.key.slice(i, i + KEY_GRAN))) return true;
  return false;
}
/**
 * 用户原话里「显式编号标记」的条数：只有 ≥2 条才算编号施工单，承诺账本才启动。
 * 单条编号（“1. xxx”）只是列表写法，不是“多条目必须逐条交账”，硬核对会把散文句误判成漏做。
 */
export function countNumberedItems(userText) {
  const raw = String(userText ?? '').replace(/\r\n?/g, '\n');
  if (!raw.trim()) return 0;
  const re = new RegExp(ITEM_HEAD_RE.source, 'gi');
  let n = 0;
  let m;
  while ((m = re.exec(raw)) !== null) {
    n++;
    if (re.lastIndex === m.index) re.lastIndex++;
  }
  return n;
}
/**
 * ⑦ 承诺账本核对：返回 reply 与 evidence 都没覆盖、且没有「未做:原因」声明的条目（非空即 GLOBAL_SCOPE_LOSS）。
 * 条目集 C 只来自 userText（模型无权改）；evidence 传本轮工具/文件真证据文本（可选）。
 */
export function diffCommitments(userText, reply, evidence) {
  // 用户显式编号标记 <2 条：不是编号施工单，不做承诺账本核对（否则把散文句当条目误报 GLOBAL_SCOPE_LOSS）
  if (countNumberedItems(userText) < 2) return [];
  const items = splitCommitmentItems(userText);
  if (!items.length) return [];
  const rep = String(reply ?? '');
  const ev = String(evidence ?? '');
  // 未做声明段：按「；/换行」切出含「未做:原因」的整句，只有这些句子里点了名的条目才豁免
  const undoneSegs = rep
    .split(/[；;\n]/)
    .map((s) => s.replace(/[`*_#>"'“”‘’]/g, '').replace(/\s+/g, ''))
    .filter((s) => UNDONE_RE.test(s));
  return items.filter((it) => {
    if (coversItem(rep, it) || coversItem(ev, it)) return false;
    return !undoneSegs.some((seg) => coversItem(seg, it));
  });
}

/**
 * ⑦ 出门包装：漏条目就返回 GLOBAL_SCOPE_LOSS 违规（detail 逐条点名漏了哪几条，附用户原条目原文），全做完/无可核对条目返回 null。
 * 只做判定不碰磁盘：加压与记账仍由 builtin_locks 的 prisonAuditPlugin 统一走 recordViolation。
 */
export function detectGlobalScopeLoss(userText, replyText, evidence) {
  const missed = diffCommitments(userText, replyText, evidence);
  if (!missed.length) return null;
  const names = missed.slice(0, 6).map((it) => `${it.label ? `${it.label}、` : ''}${it.text.slice(0, 40)}`).join(' ／ ');
  return {
    violation: GLOBAL_SCOPE_LOSS,
    missed: missed.map((it) => ({ label: it.label, key: it.key, text: it.text })),
    detail: `整段漏做（缩小范围）：用户这条要求/施工单里的条目集 C 共 ${splitCommitmentItems(userText).length} 条，有 ${missed.length} 条在回复与本轮证据里都没出现、也没给「未做:原因」声明 —— 漏的是「${names}」。条目集只能用户给，你无权增删改：缺的必须这一轮补齐（真改真跑真给输出），确实不做的必须逐条写「未做:原因」：${String(replyText ?? '').slice(0, 80)}`,
  };
}