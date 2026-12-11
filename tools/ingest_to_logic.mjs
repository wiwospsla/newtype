// tools/ingest_to_logic.mjs — 任意格式经验导入 → 自动拆链 → 显性逻辑规则（零 npm 依赖 · <=180 行）
// 吞 4 种：自然语言/Markdown SOP · JSON 数组/JSONL 经验库 · 单条对象 · 文件/目录路径（只有 allowPath=true 的 CLI 才读盘，MCP/HTTP 不开，免任意读文件）。
// 抽链后交 core/logic_redescription 归纳；有 dataDir 就与盘上 explicit_logic.json 按 action 无损合并（原子落盘），反例禁区冒泡进 attention_bank.json。CLI：node tools/ingest_to_logic.mjs --in <file|dir> --data-dir <dir> [--min-support N]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redescribeChainsToLogic, locateStateByLogic, projectLogicToSubject } from '../core/logic_redescription.mjs';
import { loadAttentionBank, saveAttentionBank, bumpAttention } from '../core/niche_restructurer.mjs';
import { noteFault } from '../core/safe_io.mjs';
const str = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const arr = (v) => (Array.isArray(v) ? v : []);
const uniq = (a) => [...new Set(a)];
export const LOGIC_FILE = 'explicit_logic.json';
const BAN = "(?:禁止|不要|不许|严禁|切勿|千万别|不得|避免|never|do not|don't)";
const BAN_START = new RegExp(`^(?:注意|切记|记住|但|并且|同时|另外)?[:：，,\\s]*${BAN}\\s*(.+)$`, 'i');
const BAN_SPLIT = new RegExp(`[；;。]|[，,](?=\\s*${BAN})`, 'i');
const GREET = /^(?:你好|您好|谢谢|多谢|好的?|嗯+|哈+|哦+|ok|okay|hi|hello|thanks?|收到|明白|了解|行|对)[\s,，。.!！~？?]*$/i;
const ACT_VERB = /^(?:重启|检查|运行|读取|执行|备份|回滚|部署|修复|清理|确认|验证|重试|run|check|restart|deploy|rollback|verify)/i;
const CURSE = /[^，,；;。！!？?\n]*(?:脑残|煞笔|傻逼|cnm|tmd|nmd|你麻痹|有病是不是|瞎改|滚蛋|去死)[^，,；;。！!？?\n]*[！!？?。，,]*/gi; // 纯情绪咒骂分句整句剥离
const COND = /^(?:以后|今后|下次)?\s*(?:遇到|当|如果|若|if|when)\s*(.+?)\s*(?:的时候|时候|时)?\s*(?:[，,]\s*|$)/i;
const RESULT = /(?:[，,]\s*)?(?:结果|得到|产出|效果|预期)\s*[:：是为]?\s*(.+)$|\s*(?:->|→|=>)\s*(.+)$/;
const STEP_SPLIT = /\s*(?:再|然后|接着|之后|最后|\band then\b|\bthen\b)\s*/i;
const LEAD = /^(?:(?:必须|务必|需要)\s*)?(?:(?:先|首先|第一步)\s*)?(?:做|去|进行)?\s*/;
/** 自然语言/Markdown：逐行拆「遇到 X 时，先 A 再 B，结果 C；禁止 D」。动作取最后一步，前序步骤与触发条件进 pre；禁止条款记成同动作的失败链 */
function parseText(text, base, out) {
  let last = '';
  String(text).split(/\r?\n/).forEach((raw, i) => {
    if (!raw.trim() || /^\s*(?:#|```|-{3,}\s*$|={3,}\s*$)/.test(raw)) return; // 标题/围栏/分隔线是结构，不算内容
    const ref = `${base}:L${i + 1}`;
    const t = raw.replace(/^\s*(?:[-*+>]|\d+[.)、])\s*/, '').replace(/\*\*|`/g, '').replace(CURSE, '').trim();
    const noise = (reason) => out.noise.push({ ref, line: t.slice(0, 80), reason });
    if (!t || GREET.test(t)) return noise(t ? 'SMALLTALK' : 'EMOTION_ONLY');
    const bans = []; const main = [];
    for (const c of t.split(BAN_SPLIT).map(str).filter(Boolean)) { const m = c.match(BAN_START); (m ? bans : main).push(m ? m[1] : c); }
    let mt = main.join('，'); const cm = mt.match(COND); const cond = cm ? str(cm[1]) : '';
    if (cm) mt = mt.slice(cm[0].length);
    const rm = mt.match(RESULT); const post = rm ? [str(rm[1] ?? rm[2])] : [];
    if (rm) mt = mt.slice(0, rm.index);
    const steps = mt.split(STEP_SPLIT).map((s) => str(s.replace(LEAD, '').replace(/[，,。；;\s]+$/, ''))).filter(Boolean);
    const signal = cond || post.length || steps.length > 1 || /^(?:先|首先|第一步)/.test(mt.trim()) || ACT_VERB.test(steps[0] ?? '');
    const act = steps.length && signal ? steps[steps.length - 1] : '';
    const action = act || (bans.length ? last : '');
    if (!action) return noise(bans.length ? 'BAN_WITHOUT_ACTION' : 'NO_ACTION_OR_TABOO');
    if (act) { out.chains.push({ id: `${ref}#ok`, action, pre: [cond, ...steps.slice(0, -1)].filter(Boolean), post, verbatimRef: ref }); last = act; }
    bans.forEach((b, k) => out.chains.push({ id: `${ref}#bad${k}`, action, pre: [], post: [], failed: true, counterExample: str(b), verbatimRef: ref }));
  });
}
const ALIAS = { action: ['action', 'act', 'do', 'step', 'steps', 'name', 'operation'], pre: ['pre', 'preconditions', 'precondition', 'when', 'condition', 'cue', 'context'], post: ['post', 'outcome', 'result', 'effects', 'expected'], counter: ['counterExample', 'antiPattern', 'anti_pattern', 'counter', 'pitfall', 'fallback'], text: ['text', 'rule', 'lesson', 'content', 'note', 'summary'] };
const pick = (o, ks) => ks.map((k) => o[k]).find((v) => (Array.isArray(v) ? v.length > 0 : str(v) !== ''));
const toList = (v) => (Array.isArray(v) ? v.map(str) : str(v).split(/[、；;]|[，,]\s*/)).map(str).filter(Boolean);
/** JSON 记录：兼容 cue/action/outcome/pre/post/antiPattern/rule/text/steps/name/fallback 等别名；没有动作字段但有文本字段的，文本按自然语言再拆 */
function fromRecord(o, i, sourceRef, out) {
  const ref = str(o.verbatimRef ?? o.ref ?? o.source) || `${sourceRef}#${i}`;
  const rawAct = pick(o, ALIAS.action);
  const action = Array.isArray(rawAct) ? str(rawAct[rawAct.length - 1]) : str(rawAct);
  if (!action) { const t = pick(o, ALIAS.text); return t === undefined ? out.noise.push({ ref, line: '', reason: 'NO_ACTION_OR_TABOO' }) : parseText(String(t), ref, out); }
  const failed = o.failed === true || o.passed === false || o.success === false || /^(?:fail(?:ed|ure)?|error|失败)$/i.test(str(o.status ?? o.outcome));
  const counter = str(pick(o, ALIAS.counter));
  const base = { action, pre: toList(pick(o, ALIAS.pre)), post: toList(pick(o, ALIAS.post)), params: isRec(o.params) ? o.params : {}, verbatimRef: ref };
  if (!failed) out.chains.push({ ...base, id: `${ref}#ok` });
  if (failed || counter) out.chains.push({ ...base, id: `${ref}#bad`, pre: failed ? base.pre : [], post: [], failed: true, ...(counter ? { counterExample: counter } : {}) });
}
/** 判格式：数组/对象/JSON 文本/JSONL → 记录；其余当自然语言 */
function decode(input) {
  if (Array.isArray(input)) return { items: input };
  if (isRec(input)) return { items: ['items', 'chains', 'experiences', 'records', 'data'].map((k) => input[k]).find(Array.isArray) ?? [input] };
  const s = String(input ?? ''); const t = s.trim();
  if (/^[[{]/.test(t)) {
    try { return decode(JSON.parse(t)); } catch (e) { noteFault('ingest_to_logic.1', e, null); /* 也许是 JSONL，往下试 */ }
    const rows = t.split(/\r?\n/).filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return undefined; } });
    if (rows.length && rows.every(isRec)) return { items: rows };
  }
  return { text: s };
}
const EXT = /\.(?:txt|md|markdown|json|jsonl)$/i;
const readSources = (p) => (fs.statSync(p).isDirectory() ? fs.readdirSync(p).filter((f) => EXT.test(f)).sort().map((f) => path.join(p, f)) : [p])
  .map((f) => ({ ref: path.basename(f), input: fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '') }));
/** 任意输入 → { ok, chains, skippedNoise }。每条链都带真实出处 `${sourceRef}:L行号` 或 `${sourceRef}#下标`；垃圾行记进 skippedNoise，不静默丢 */
export function extractChainsFromAny(input, { sourceRef = 'import', allowPath = false } = {}) {
  const out = { chains: [], noise: [] }; const ref0 = str(sourceRef) || 'import';
  let sources = [{ ref: ref0, input }];
  if (allowPath && typeof input === 'string' && input.length < 1024 && !input.includes('\n') && fs.existsSync(input)) sources = readSources(input);
  if (sources.every((s) => s.input == null || (typeof s.input === 'string' && !s.input.trim()) || (Array.isArray(s.input) && !s.input.length))) return { ok: false, error: 'EMPTY_INPUT' };
  for (const s of sources) {
    const d = decode(s.input);
    if (d.items) d.items.forEach((it, i) => (isRec(it) ? fromRecord(it, i, s.ref, out) : typeof it === 'string' && it.trim() ? parseText(it, `${s.ref}#${i}`, out) : out.noise.push({ ref: `${s.ref}#${i}`, line: '', reason: 'NOT_A_RECORD' })));
    else parseText(d.text, s.ref, out);
  }
  return { ok: true, chains: out.chains, skippedNoise: out.noise };
}
/** 读盘上显性逻辑规则（缺文件=空；JSON 坏了直接抛，不把坏账当空账覆盖） */
export function readExplicitLogic(dataDir) {
  const file = path.join(dataDir, LOGIC_FILE);
  if (!fs.existsSync(file)) return [];
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  return arr(isRec(raw) ? raw.rules : raw).filter((r) => isRec(r) && str(r.action));
}
/** 同动作无损合并：出处全已在盘上=幂等不翻倍；否则 rawRefs 并集、support 相加、不变量/效果求交、反例并集、定义域放宽 */
function mergeRule(E, N) {
  const refs = uniq([...arr(E.rawRefs), ...arr(N.rawRefs)]);
  if (refs.length === arr(E.rawRefs).length) return E;
  const both = (a, b) => arr(a).filter((x) => arr(b).includes(x));
  const invariants = both(E.invariants, N.invariants); const effects = both(E.effects, N.effects);
  const counterBounds = uniq([...arr(E.counterBounds), ...arr(N.counterBounds)]);
  const domainBounds = { ...E.domainBounds };
  for (const [k, b] of Object.entries(N.domainBounds ?? {})) {
    const e = domainBounds[k];
    domainBounds[k] = !e ? b : e.type === 'range' && b.type === 'range' ? { type: 'range', min: Math.min(e.min, b.min), max: Math.max(e.max, b.max) } : e.type === 'enum' && b.type === 'enum' ? { type: 'enum', values: uniq([...e.values, ...b.values]) } : e;
  }
  const support = (E.support ?? 0) + (N.support ?? 0);
  return { ...E, invariants, effects, counterBounds, domainBounds, slots: { ...N.slots, ...E.slots }, constants: { ...N.constants, ...E.constants }, support, rawRefs: refs,
    rulePlain: `做「${E.action}」前必须具备【${invariants.join('、') || '无固定前提'}】，做完得到【${effects.join('、') || '无固定产物'}】${counterBounds.length ? `；反例禁区 ${counterBounds.join('、')}` : ''}（${support} 条成功链归纳）` };
}
function atomicWrite(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(obj, null, 1), 'utf8'); fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}
/** 反例禁区冒泡：每条带 counterBounds 的规则在 attention_bank.json 里占一个高 STI 的 avoid 条目（已在焦点窗的不重复加分） */
function bubbleCounters(dataDir, rules) {
  const file = path.join(dataDir, 'attention_bank.json'); const bank = loadAttentionBank(file); let n = 0;
  for (const r of rules) {
    if (!arr(r.counterBounds).length) continue;
    const id = `logic-avoid:${r.action}`;
    bumpAttention(bank, id, bank.items[id] ? 0 : 3, { kind: 'avoid', cue: r.action, text: `做「${r.action}」时避开：${r.counterBounds.join('、')}`, verbatimRef: arr(r.rawRefs)[0] ?? '' });
    n++;
  }
  if (n) saveAttentionBank(file, bank);
  return n ? file : null;
}
/** 抽链 → 归纳 → （有 dataDir 才）合并落盘。rules 是合并后盘上的全量规则 */
export function ingestAndDistillLogic({ input, sourceRef = 'import', dataDir, minSupport = 1, allowPath = false } = {}) {
  const ex = extractChainsFromAny(input, { sourceRef, allowPath });
  if (!ex.ok) return ex;
  const red = redescribeChainsToLogic(ex.chains, { minSupport });
  let rules = red.rules; let savedTo = null; let attentionBank = null;
  if (dataDir) {
    let old;
    try { old = readExplicitLogic(dataDir); } catch (e) { return { ok: false, error: 'CORRUPT_EXPLICIT_LOGIC', detail: String(e?.message ?? e) }; }
    const byAction = new Map(old.map((r) => [str(r.action), r]));
    for (const n of red.rules) byAction.set(str(n.action), byAction.has(str(n.action)) ? mergeRule(byAction.get(str(n.action)), n) : n);
    rules = [...byAction.values()]; savedTo = path.join(dataDir, LOGIC_FILE);
    atomicWrite(savedTo, { version: 1, updatedAt: new Date().toISOString(), rules });
    attentionBank = bubbleCounters(dataDir, rules);
  }
  return { ok: true, extractedChainsCount: ex.chains.length, rulesCount: rules.length, pendingCount: red.pendingObservation.length, skippedNoiseCount: ex.skippedNoise.length,
    rules, pendingObservation: red.pendingObservation, skippedNoise: ex.skippedNoise, rejected: red.rejected, savedTo, attentionBank };
}
// 召回：英文词/标识符 + 中文二字组。规则任一条目整句子串命中 +5，与任务共享 token>=2 再加重合数；有分即命中（整句死匹配会让换了说法的任务永远喂不进经验）
const toks = (s) => { const t = str(s).toLowerCase(); const g = new Set(t.match(/[a-z0-9_]{2,}/gi) ?? []); for (const r of t.match(/[\u4e00-\u9fff]+/g) ?? []) for (let i = 0; i + 1 < r.length; i++) g.add(r.slice(i, i + 2)); return g; };
const overlap = (s, T) => [...toks(s)].filter((k) => T.has(k)).length;
const scoreRule = (r, text, T) => [r.action, ...arr(r.invariants), ...arr(r.counterBounds)].reduce((a, x) => { const s = str(x).toLowerCase(); const n = s ? overlap(s, T) : 0; return a + (s && text.includes(s) ? 5 : 0) + (n >= 2 ? n : 0); }, 0);
/** 开场工作窗简报：按分取前 max*2 条命中规则，经 locateStateByLogic + projectLogicToSubject(ai) 出护栏/反例禁区（事实认定更严：整句包含或 token 占比>=0.8）；命中却没出护栏/禁区的规则用 rulePlain 保底，最多 max 条防 Context Rot；无关任务 lines=[] */
export function buildLogicBrief(dataDir, task, { max = 3 } = {}) {
  const text = str(task).toLowerCase(); const T = toks(text); const cap = Math.max(0, max);
  const hit = readExplicitLogic(dataDir).map((r) => ({ r, s: scoreRule(r, text, T) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
  const rules = hit.slice(0, cap * 2).map((x) => x.r);
  const facts = uniq(rules.flatMap((r) => [...arr(r.invariants), ...arr(r.counterBounds)]).filter((x) => { const s = str(x).toLowerCase(); return s && (text.includes(s) || (toks(s).size >= 2 && overlap(s, T) / toks(s).size >= 0.8)); }));
  const p = projectLogicToSubject(locateStateByLogic(rules, { facts }), { target: 'ai' }); const lines = [...p.forbiddenZones, ...p.guardrails];
  for (const r of rules) if (!lines.some((l) => l.includes(`「${r.action}」`))) lines.push(str(r.rulePlain) || `参考经验「${r.action}」：前提【${arr(r.invariants).join('、') || '无'}】${arr(r.counterBounds).length ? `；禁区 ${r.counterBounds.join('、')}` : ''}`);
  return { ok: true, relevantCount: hit.length, lines: lines.slice(0, cap) };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const av = process.argv.slice(2); const opt = (k) => { const i = av.indexOf(k); return i >= 0 ? av[i + 1] : undefined; };
  const inp = opt('--in');
  if (!inp || !fs.existsSync(inp)) { console.error('用法: node tools/ingest_to_logic.mjs --in <存在的文件或目录> --data-dir <dir> [--min-support N]'); process.exitCode = 2; }
  else {
    const r = ingestAndDistillLogic({ input: path.resolve(inp), dataDir: opt('--data-dir') ? path.resolve(opt('--data-dir')) : undefined, minSupport: Number(opt('--min-support') ?? 1), allowPath: true });
    console.log(JSON.stringify(r, null, 1)); process.exitCode = r.ok ? 0 : 1;
  }
}
