// cage-app/model_router.mjs — 按授权模型自动多上游路由 + OpenAI↔Anthropic 透明互转（零外部依赖 · 纯 Node.js ESM）
// 铁律：① 只有 defaultUpstream 是标准远程上游、或调用方显式给了 routeMap 才按模型名自动改道，127.0.0.1 本地假上游绝不动；
// ② 改道只是「建议」，调用方必须再拿路由后的 upstream 过 checkModelAllowed：命中封禁上游 / 未授权模型一律 403 断流；
// ③ 互转只做语义等价映射，Anthropic 必填的 max_tokens 绝不悄悄删掉，回包也原样搬回 OpenAI 结构给网页。

/** 默认路由目标：claude-* 走 Anthropic 协议上游，deepseek-* 走 OpenAI 协议上游 */
export const ROUTE_TARGETS = Object.freeze({
  claude: Object.freeze({ upstream: 'https://api.lmuai.ai', upstreamProtocol: 'anthropic' }),
  deepseek: Object.freeze({ upstream: 'https://api.deepseek.com/v1', upstreamProtocol: 'openai' }),
});
/** 标准远程上游白名单：只有这些 host 才允许「按模型名自动改道」，其余（尤其 127.0.0.1 测试假上游）一律不改道 */
const REMOTE_HOSTS = new Set(['api.deepseek.com', 'api.lmuai.ai', 'api.codekey.ai', 'api.anthropic.com', 'api.openai.com']);
const LOCAL_HOST_RE = /^(127\.|localhost$|::1$|\[::1\]$|0\.0\.0\.0$)/i;
const hostOf = (u) => { try { return new URL(String(u || '')).hostname.toLowerCase(); } catch (e) { if (e instanceof TypeError) return ''; throw e; } }; // 非法 URL 只会抛 TypeError
export const isLocalUpstream = (u) => LOCAL_HOST_RE.test(hostOf(u));
export const isStandardRemoteUpstream = (u) => REMOTE_HOSTS.has(hostOf(u));
const DEFAULT_SUGGEST = [['claude', ROUTE_TARGETS.claude], ['deepseek', ROUTE_TARGETS.deepseek]];
const suggestFor = (m) => DEFAULT_SUGGEST.find(([p]) => m.startsWith(p))?.[1] || null;

/** routeMap 归一化：[{match|prefix, upstream, upstreamProtocol}] / { "claude-": {...} } / Map 三种写法都认 */
function rulesOf(routeMap, warnings = []) {
  if (!routeMap) return [];
  let rules;
  if (routeMap instanceof Map) rules = [...routeMap.entries()].map(([k, v]) => ({ k, v }));
  else if (Array.isArray(routeMap)) rules = routeMap.filter((r) => r && typeof r === 'object').map((r) => ({ k: String(r.match ?? r.prefix ?? ''), v: r }));
  else rules = Object.entries(routeMap).map(([k, v]) => ({ k, v }));
  // 空字符串前缀会匹配所有模型，既不能当通配悄悄生效也不能静默吞掉：丢弃该规则并显式记 warning
  return rules.filter(({ k }) => {
    if (String(k) !== '') return true;
    warnings.push({ code: 'route_map_empty_prefix', message: 'routeMap 含空字符串前缀 \'\'，该规则已被忽略' });
    return false;
  });
}

/** 多上游路由决策：{ model, upstream, upstreamProtocol, routed, reason }；routed=false 表示原样沿用 defaultUpstream */
export function resolveRouteForModel(model, defaultUpstream, routeMap = null, defaultProtocol = 'openai') {
  const base = String(defaultUpstream || '');
  const m = String(model || '').trim();
  const warnings = [];
  const rules = rulesOf(routeMap, warnings);
  const withWarn = (r) => (warnings.length ? { ...r, warnings } : r); // 无告警时返回结构与之前完全一致
  for (const { k, v } of rules) { // 调用方显式规则永远优先于按前缀的默认建议
    if (k && v && v.upstream && m.toLowerCase().startsWith(String(k).toLowerCase())) {
      return withWarn({ model: m, upstream: String(v.upstream), upstreamProtocol: String(v.upstreamProtocol || 'openai'), routed: true, reason: 'route_map' });
    }
  }
  const sug = suggestFor(m.toLowerCase());
  // 按模型名前缀的「自动」改道只认标准远程上游：只要默认上游是 127.0.0.1 / 内网自建网关，一律不改道（本地假上游零影响）。
  // routeMap 里显式写死的规则则永远优先照办（上面已处理），所以「显式传 routeMap」照样能按模型切上游。
  const canAuto = isStandardRemoteUpstream(base);
  if (!sug || !canAuto) return withWarn({ model: m, upstream: base, upstreamProtocol: defaultProtocol, routed: false, reason: sug ? 'not_standard_remote' : 'no_model_rule' });
  return withWarn({ model: m, upstream: sug.upstream, upstreamProtocol: sug.upstreamProtocol, routed: true, reason: 'model_prefix' });
}

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : String(p?.text || ''))).join('') : '');
const toolIn = (t) => (t?.function ? { name: String(t.function.name || ''), ...(t.function.description ? { description: String(t.function.description) } : {}), input_schema: t.function.parameters || { type: 'object', properties: {} } } : (t && typeof t === 'object' ? t : null));
const CHOICE = { auto: { type: 'auto' }, required: { type: 'any' }, none: { type: 'none' } };
const parseArgs = (s) => { try { return JSON.parse(String(s || '{}')); } catch (e) { if (e instanceof SyntaxError) return {}; throw e; } }; // 模型吐的参数不合法是常态；JSON.parse 只会抛 SyntaxError，其他异常照实上抛

/** OpenAI /v1/chat/completions 请求体 → Anthropic /v1/messages 请求体（一律非流式，回包再透明转回 OpenAI） */
export function openaiToAnthropicBody(body = {}) {
  const src = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const msgs = Array.isArray(src.messages) ? src.messages : [];
  const system = msgs.filter((m) => m && (m.role === 'system' || m.role === 'developer')).map((m) => textOf(m.content)).filter(Boolean).join('\n\n');
  const messages = [];
  for (const m of msgs) {
    if (!m || typeof m !== 'object' || m.role === 'system' || m.role === 'developer') continue;
    if (m.role === 'tool') { messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: String(m.tool_call_id || ''), content: textOf(m.content) }] }); continue; }
    const text = textOf(m.content);
    const blocks = text ? [{ type: 'text', text }] : [];
    for (const t of Array.isArray(m.tool_calls) ? m.tool_calls : []) blocks.push({ type: 'tool_use', id: String(t?.id || ''), name: String(t?.function?.name || ''), input: parseArgs(t?.function?.arguments) });
    if (blocks.length) messages.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: blocks });
  }
  // stream 原样跟随调用方；claude-sonnet-5-5 写代码需要足够 max_tokens（默认 4096 防截断）
  const out = { model: String(src.model || ''), max_tokens: Math.max(1, Number(src.max_tokens || src.max_completion_tokens || 4096) || 4096), messages, stream: src.stream === true };
  const warnings = []; // 被网关剥离/降级的字段名；不可枚举挂在 out 上，JSON.stringify 永远看不到
  Object.defineProperty(out, '__cageWarnings', { value: warnings, enumerable: false });
  if (system) out.system = system;
  // ★ 真机实测（api.lmuai.ai）：claude-sonnet-5-5 不吃非默认 temperature，带了直接 400
  //   `400: claude-sonnet-5-5 does not support non-default temperature`。转包时按 Anthropic 默认值 1 判：非默认一律剥离
  //   （等于默认值 1 的照常传，别的模型一个字节都不动），错误体绝不透传成网页上的「AI 不说话」。
  const noDefaultTemp = String(src.model || '').trim().toLowerCase() === 'claude-sonnet-5-5'; // 精确匹配：claude-sonnet-5-5-mini 等变体不误伤
  if (src.temperature !== undefined) { if (noDefaultTemp && Number(src.temperature) !== 1) warnings.push('temperature_stripped'); else out.temperature = src.temperature; }
  if (src.top_p !== undefined) out.top_p = src.top_p;
  const stop = Array.isArray(src.stop) ? src.stop : src.stop ? [src.stop] : [];
  if (stop.length) out.stop_sequences = stop.map(String).filter(Boolean);
  const tools = (Array.isArray(src.tools) ? src.tools : []).map(toolIn).filter(Boolean);
  if (tools.length) out.tools = tools;
  // ★ 真机实测（api.lmuai.ai）：claude-sonnet-5-5 不吃 forced tool_choice（type:'tool'/'any'），带了直接 400
  //   降级为 { type: 'auto' } 防止上游直接报错断流；其余模型原样透传。
  const tc = typeof src.tool_choice === 'string' ? CHOICE[src.tool_choice] : src.tool_choice;
  if (!tools.length && tc && tc.type !== 'none' && tc.type !== 'auto') warnings.push('tool_choice_dropped');
  if (tools.length && tc) {
    if (noDefaultTemp) {
      if (tc.type !== 'none' && tc.type !== 'auto') warnings.push('tool_choice_downgraded');
      out.tool_choice = tc.type === 'none' ? { type: 'none' } : { type: 'auto' };
    } else if (tc.function?.name) out.tool_choice = { type: 'tool', name: String(tc.function.name) };
    else if (typeof tc === 'object') out.tool_choice = tc; // 无工具时绝不发 tool_choice，免得上游报错
  }
  return out;
}

/** Anthropic content 数组里的 tool_use 块 → OpenAI message.tool_calls（input 对象一律 JSON.stringify 成 arguments 字符串） */
function toolCallsOf(blocks) {
  const out = [];
  for (const b of blocks) {
    if (!b || b.type !== 'tool_use') continue;
    const input = b.input && typeof b.input === 'object' ? b.input : {};
    out.push({ id: String(b.id || `call_cage_${out.length}`), type: 'function', function: { name: String(b.name || ''), arguments: JSON.stringify(input) } });
  }
  return out;
}

const STOP_REASON_MAP = { end_turn: 'stop', stop_sequence: 'stop', max_tokens: 'length', tool_use: 'tool_calls' };
/** 已知 stop_reason 按表映射；其他非空未知值（refusal / pause_turn 等）原样透传，空值兜底 'stop' */
function mapStopReason(r) { const s = String(r || ''); return s ? (STOP_REASON_MAP[s] || s) : 'stop'; }

/** Anthropic /v1/messages 回包 → OpenAI chat.completion（网页只认 choices[0].message.content，转回后前端零改动）
 *  ★ 工具调用也不丢：content 数组里的 tool_use 块整块转成 OpenAI message.tool_calls，有问题就 finish_reason: "tool_calls" */
export function anthropicToOpenaiJson(anthJson = {}, model = '') {
  const blocks = Array.isArray(anthJson?.content) ? anthJson.content : [];
  const content = blocks.filter((b) => b && b.type === 'text').map((b) => String(b.text || '')).join('');
  const toolCalls = toolCallsOf(blocks);
  const finish = toolCalls.length
    ? 'tool_calls'
    : mapStopReason(anthJson?.stop_reason);
  const prompt = Number(anthJson?.usage?.input_tokens) || 0;
  const completion = Number(anthJson?.usage?.output_tokens) || 0;
  const message = { role: 'assistant', content };
  if (toolCalls.length) message.tool_calls = toolCalls; // 没工具调用就绝不塞一个空数组上去（免得网页误判）
  return {
    id: String(anthJson?.id || `chatcmpl-cage-${Date.now()}`), object: 'chat.completion', created: Math.floor(Date.now() / 1000),
    model: String(model || anthJson?.model || ''), choices: [{ index: 0, message, finish_reason: finish }],
    usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion }, cageProtocol: 'anthropic->openai',
  };
}

/** 拼一条标准 OpenAI SSE 行：`data: {...}\n\n` */
const sseChunk = (id, model, delta, finishReason = null, usage = null) => {
  const chunk = {
    id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: String(model || ''),
    choices: [{ index: 0, delta: delta && typeof delta === 'object' ? delta : {}, finish_reason: finishReason }],
  };
  if (usage) chunk.usage = usage;
  return `data: ${JSON.stringify(chunk)}\n\n`;
};

/**
 * Anthropic SSE 事件 → OpenAI SSE 行（stream: true 的实时互转，边收边推，绝不在内存里攒到流结束）。
 * 认这些事件：message_start（开场 role）/ content_block_start（tool_use 开一个 tool_calls 槽）/
 * content_block_delta（text_delta → delta.content；input_json_delta → 工具参数增量）/ message_delta（stop_reason → finish_reason）/
 * message_stop（收尾 data: [DONE]）。返回本次该推给网页的字符串（不认识的返回 ''，绝不乱造行）。
 * state 可选（同一个流传同一个对象）：记住下一个工具槽位序号，多工具并行时 index 才不会串。
 */
export function anthropicSseChunkToOpenaiLines(eventType, dataObj, model = '', id = '', state = null) {
  const t = String(eventType || dataObj?.type || '');
  const obj = dataObj && typeof dataObj === 'object' ? dataObj : {};
  const outId = String(id || obj?.message?.id || `chatcmpl-cage-${Date.now()}`);
  if (t === 'message_start') {
    if (state && typeof state === 'object') state.inputTokens = Number(obj?.message?.usage?.input_tokens) || 0; // 记下 prompt 用量，结尾 usage 才算得出 prompt_tokens
    return sseChunk(outId, model || obj?.message?.model, { role: 'assistant' });
  }
  if (t === 'content_block_start') {
    const blk = obj?.content_block || {};
    if (blk.type !== 'tool_use') return ''; // 文本块开场不推空 delta，等真正的 text_delta 再推
    const slot = state && typeof state === 'object' ? (Number(state.toolIndex) || 0) : Math.max(0, Number(obj?.index) || 0);
    if (state && typeof state === 'object') {
      state.toolIndex = slot + 1;
      if (!state.blockToSlot) state.blockToSlot = new Map();
      state.blockToSlot.set(Number(obj?.index), slot); // Anthropic block index → OpenAI tool slot，交错 delta 按它精确归位
    }
    return sseChunk(outId, model, { tool_calls: [{ index: slot, id: String(blk.id || `call_cage_${slot}`), type: 'function', function: { name: String(blk.name || ''), arguments: '' } }] });
  }
  if (t === 'content_block_delta') {
    const d = obj?.delta || {};
    if (d.type === 'text_delta') return sseChunk(outId, model, { content: String(d.text || '') });
    if (d.type === 'input_json_delta') {
      const mapped = state && typeof state === 'object' && state.blockToSlot instanceof Map ? state.blockToSlot.get(Number(obj?.index)) : undefined;
      const slot = Number.isInteger(mapped) ? mapped : (state && typeof state === 'object' ? Math.max(0, (Number(state.toolIndex) || 1) - 1) : Math.max(0, Number(obj?.index) || 0)); // 查不到映射才回退到最近一个槽
      return sseChunk(outId, model, { tool_calls: [{ index: slot, function: { arguments: String(d.partial_json || '') } }] });
    }
    if (d.type === 'thinking_delta') return sseChunk(outId, model, { reasoning_content: String(d.thinking || '') }); // 思考增量映射成 OpenAI 兼容的 reasoning_content
    return ''; // signature_delta 之类：网页 OpenAI 结构里没地方放，原样丢弃也不编造
  }
  if (t === 'message_delta') {
    const reason = String(obj?.delta?.stop_reason || '');
    const au = obj?.usage && typeof obj.usage === 'object' ? obj.usage : null;
    if (!reason && !au) return '';
    const fin = reason ? mapStopReason(reason) : null;
    const inTok = Number(au?.input_tokens) || (state && typeof state === 'object' ? Number(state.inputTokens) || 0 : 0);
    const outTok = Number(au?.output_tokens) || 0;
    return sseChunk(outId, model, {}, fin, au ? { prompt_tokens: inTok, completion_tokens: outTok, total_tokens: inTok + outTok } : null); // usage 透传给 OpenAI SDK
  }
  if (t === 'message_stop') return 'data: [DONE]\n\n';
  return '';
}
