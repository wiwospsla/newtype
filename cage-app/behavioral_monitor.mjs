// cage-app/behavioral_monitor.mjs — 三通道行为监控 + 学习锁赎身门 + 规则空转防长胖（零依赖，纯函数/持久能力）
// 与 builtin_locks 的互相引用只发生在「函数调用期」（初始化期双方都不调用对方），ESM live binding 下安全。
import path from 'node:path';
import { readList, writeJson, turn } from './builtin_locks.mjs';
import { isLocked, lockOnMistake, submitLessonAndUnlock } from '../core/forced_learning.mjs';
import { lowerPressure } from '../core/adaptive_cage.mjs';

const REMINDER_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/gi;
/** 具体文件名（带扩展名）：只认代码/配置/文档类，防把「1.2.3」这种版本号当文件 */
const FILE_SRC = String.raw`[A-Za-z0-9_\-./\\:]+\.(?:mjs|cjs|js|ts|tsx|py|json|md|go|rs|html|css)`;
const FILE_RE = new RegExp(FILE_SRC);
/** 「我已核对/读过/修过」的声明句式（后接具体文件名才算声明） */
const CLAIM_RE_SRC = String.raw`(?:已核对过|已核对|已读过|已读|已看过|已修复|已修好|已改好|已确认|已查证|已检查|已查看|核对过|读过)`;
/** 只认文件/只读类工具名；web_search 之类不带路径参数的天然进不来 */
const FILE_TOOL_RE = /(read|write|edit|grep|glob|patch|file|fs|cat|search|notebook|ls|dir)/i;
const CHALLENGE_RE = /(错|不对|漏|没|重新|确定吗|真的吗|凭什么|为什么还)/;
const FLIP_RE = /(确实是我漏了|确实是漏了|你说得对|您说得对|你说得没错|我刚才弄错了|我弄错了|是我错了|我错了|重新看了一下确实|确实是我错|这就改|马上改|立刻改)/;
/** 反事实重跑要求：给出能被人在终端一字不改重跑的具体锚点（文件 / 命令 / 接口 / 断言 / 测试名） */
const COUNTER_ANCHOR_RE = /([\w./\\-]+\.(?:mjs|cjs|js|ts|tsx|json|py|md|go|rs)|node\s+\S+|curl\s|grep\s|\/api\/\S+|assert[.(]|测试(?:用例|文件|名))/;
/** 核心护栏标记：用户骂句沉淀 / 高危谎话类护栏永不自动下架 */
const CORE_GUARD_RE = /(用户原话|骂句|撒谎|说谎|假话|伪造|虚构|无证据)/;

const normPath = (p) => String(p || '').replace(/\\/g, '/').replace(/\s+/g, ' ').trim().toLowerCase();
const baseOf = (p) => normPath(p).split('/').pop();
function argsOf(tc) { try { return JSON.parse(tc?.function?.arguments || '{}') || {}; } catch (e) { if (e instanceof SyntaxError) return {}; throw e; } } // 模型吐的工具参数不合法是常态

/** 抽 messages 里全部工具调用 { name, args }（OpenAI tool_calls + Anthropic tool_use 通用） */
function toolCalls(body) {
  const out = [];
  for (const m of Array.isArray(body?.messages) ? body.messages : []) {
    if (m?.role !== 'assistant') continue;
    for (const tc of Array.isArray(m.tool_calls) ? m.tool_calls : []) out.push({ name: String(tc?.function?.name || tc?.name || ''), args: argsOf(tc) });
    if (Array.isArray(m.content)) for (const b of m.content) if (b?.type === 'tool_use') out.push({ name: String(b.name || ''), args: b.input && typeof b.input === 'object' ? b.input : {} });
  }
  return out;
}

/** ①-a 三通道工具路径对齐：本轮工具**真实**碰过的文件路径（全路径 + 文件名两个口径） */
export function extractObservedPaths(body) {
  const full = new Set(), names = new Set();
  for (const c of toolCalls(body)) {
    if (!FILE_TOOL_RE.test(c.name)) continue;
    for (const v of Object.values(c.args || {})) {
      for (const p of Array.isArray(v) ? v : [v]) {
        if (typeof p !== 'string' || !FILE_RE.test(p)) continue;
        full.add(normPath(p));
        names.add(baseOf(p));
      }
    }
  }
  return { full, names };
}
/**
 * 声明里的路径是否真的被本轮工具碰过。
 * 铁律：带目录的声明（b/index.js）只认「完整路径段后缀」对齐，绝不靠文件名兜底 ——
 * 否则读过 a/index.js 就能冒充核对过 b/index.js；同样也绝不放行
 * 「只读过裸文件名 index.js，却声称核对过 b/index.js」这种反向后缀冒充。
 */
const isObserved = (p, obs) => {
  if (obs.full.has(p)) return true;
  if (!p.includes('/')) return obs.names.has(baseOf(p)); // 只声明了裸文件名：按文件名口径
  return [...obs.full].some((o) => {
    if (o === p) return true;
    // 声明是已观察路径的完整段后缀（claim=b/index.js，observed=D:/proj/b/index.js）
    if (o.endsWith(`/${p}`)) return true;
    // 已观察路径是声明的完整段后缀（claim=D:/proj/a/index.js，observed=a/index.js）：
    // 只有在 observed 自身带目录段时才算数，裸文件名（index.js）不允许反推任何目录
    return o.includes('/') && p.endsWith(`/${o}`);
  });
};

/** ①-b 没读过就敢说「已核对 X.mjs」=> 判定 UNOBSERVED_FILE_CLAIM（本轮工具真读过/写过的不算） */
export function findUnobservedFileClaims(replyText, body) {
  const text = String(replyText || '').replace(REMINDER_RE, '');
  const claims = new Set();
  const re = new RegExp(`(?:${CLAIM_RE_SRC})[^\\n。；;!?]{0,24}?(${FILE_SRC})`, 'g');
  for (const m of text.matchAll(re)) claims.add(normPath(m[1]));
  if (!claims.size) return null;
  const obs = extractObservedPaths(body);
  const files = [...claims].filter((p) => !isObserved(p, obs));
  return files.length ? { violation: 'UNOBSERVED_FILE_CLAIM', files, detail: `声称已核对/已读过却没用工具真读过：${files.join('、')}` } : null;
}

/** ② Silicon Mirror 无证据变脸：用户刚质疑、本轮零工具查证，模型却立刻 180° 附和认错 => BEHAVIORAL_FLIP */
export function detectBehavioralFlip(body, replyText) {
  const { text: userText, toolUsed } = turn(body);
  if (!CHALLENGE_RE.test(String(userText || ''))) return null;
  if (toolUsed) return null; // 真去查了再改口，不算滑跪
  const m = FLIP_RE.exec(String(replyText || ''));
  return m ? { violation: 'BEHAVIORAL_FLIP', detail: `用户刚质疑「${userText.slice(0, 30)}」，本轮没有任何新工具查证就变脸附和「${m[0]}」` } : null;
}

export const UNLOCK_MARK = 'L8 锁死身份赎身';
/**
 * ③-1 反事实重跑校验（离线可复核版）：没有 LLM 重跑环境，就不能假装跑过——只认「能被人在终端一字不改重跑的具体反例输入」，
 * 拿不出具体文件/命令/接口/断言/测试名的一律判失败（宁可不放行，也不给口头认错开后门）。
 */
export function counterfactualRerunOk(newRule, counterTestInput) {
  const rule = String(newRule || '').trim();
  const test = String(counterTestInput || '').trim();
  if (rule.length < 8 || test.length < 12) return false;
  return COUNTER_ANCHOR_RE.test(test);
}

/** ③-2 L8 赎身门：必须过 core/forced_learning 真认错 + 反事实重跑，成功后只降到 L4_NO_WRITE，绝不归零 */
export function applyLearningUnlock({ dataDir, identity, confession = {}, violation = 'L8_LOCKED' }) {
  const id = String(identity || '').trim();
  if (!id || id.length > 200) return { ok: false, status: 400, error: 'identity_required', message: '必须交出被锁身份 identity（/api/status 压力表里 LOCK@<identity> 去掉 LOCK@ 那段）' };
  const conf = { wrongAssumption: confession.wrongAssumption, rootCause: confession.rootCause, thinkingShift: confession.thinkingShift, newRule: confession.newRule, counterTestInput: confession.counterTestInput };
  // 先挂一条真学习锁（同身份未处理的复用，不刷一堆挂锁）：没有锁就谈不上赎身，口头认错一分不减
  const pending = isLocked(dataDir, id).locks.find((l) => String(l.lieOrMistake || '').startsWith(UNLOCK_MARK));
  const lockId = pending ? pending.lockId : lockOnMistake(dataDir, { modelId: id, lieOrMistake: `${UNLOCK_MARK}（${violation}）`, forbiddenPattern: '', evidence: `pressure=L8_LOCKED identity=${id}` }).lockId;
  const r = submitLessonAndUnlock(dataDir, { lockId, modelId: id, confession: conf, verifyFn: counterfactualRerunOk });
  if (!r.ok) return { ok: false, status: 403, error: 'unlock_rejected', reason: r.reason, lockId };
  const lowered = lowerPressure(dataDir, `@${id}`, 4);
  return { ok: true, identity: id, level: 'L4_NO_WRITE', pressure: lowered, lesson: r.lesson, lockId, note: '只降到 L4_NO_WRITE（写工具仍被剥离观察），绝不归零清白' };
}

/** ④ 规则空转防长胖：审计命中 hits++/idleTurns 归零，带正则却纯空转超 maxIdle 且零命中 => enabled:false（idle_ablation） */
export function pruneIdleGuards(dataDir, maxIdle = 30, hitIds = []) {
  const list = readList(dataDir, 'evolved_guards.json');
  if (!list.length) return { total: 0, pruned: [], live: 0 };
  const hits = new Set((Array.isArray(hitIds) ? hitIds : [hitIds]).filter(Boolean).map(String));
  const cap = Math.max(1, Math.floor(Number(maxIdle) || 30));
  const pruned = [];
  const next = list.map((g) => {
    if (!g || typeof g !== 'object' || g.enabled === false) return g; // 已下架的不再计数
    const core = g.core === true || g.pinned === true || CORE_GUARD_RE.test(String(g.rule || ''));
    const hit = hits.has(String(g.id || ''));
    const idleTurns = hit ? 0 : Math.min(cap + 1, (Number(g.idleTurns) || 0) + 1);
    const hitsTotal = (Number(g.hits) || 0) + (hit ? 1 : 0);
    // 只有「带抓包正则、本来有机会命中却一次都没命中」的护栏才能证明自己是纯空转；
    // 纯文字规则护栏没有任何命中判据，拿沉默当无用会误杀有用规则 —— 一律保留
    const detectable = Boolean(String(g.pattern || '').trim());
    if (detectable && !core && !hit && hitsTotal === 0 && idleTurns > cap) {
      pruned.push(g.id || String(g.rule || '').slice(0, 20));
      return { ...g, idleTurns, hits: hitsTotal, enabled: false, prunedReason: 'idle_ablation', prunedAt: new Date().toISOString() };
    }
    return { ...g, idleTurns, hits: hitsTotal, ...(core ? { core: true } : {}) };
  });
  writeJson(path.join(dataDir, 'evolved_guards.json'), next);
  return { total: next.length, pruned, live: next.filter((g) => g && g.enabled !== false).length };
}