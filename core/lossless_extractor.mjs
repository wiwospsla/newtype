// core/lossless_extractor.mjs — 无损结构提取 + 显式剩余 r + 主体双向自定位（《视界论》s = h ∪ r；《一致性即经验发现》一致与不一致都是可采的经验）
// 零相对 import：原文 0 字节封存成 span，教训结构必须引用真实 spanId（悬空拒收）；缺槽位 / 没被覆盖的片段显式记为剩余 r，绝不瞎编补全。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const SLOTS = Object.freeze(['context', 'expectation', 'reality', 'delta', 'rootCause', 'lesson']);
const CORE_SLOTS = Object.freeze(['reality', 'rootCause', 'lesson']);
const HIGH_REL = 0.3;
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const sha = (t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex');
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const emptyStore = () => ({ version: 1, spans: {}, lessons: {} });
const round = (n) => Math.round(n * 1000) / 1000;

export function createExtractorStore() { return emptyStore(); }

/** 缺文件 / 坏盘 / 结构不对：显式降级为安全空仓（不崩溃） */
export function loadExtractorStore(file) {
  if (!fs.existsSync(file)) return emptyStore();
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return emptyStore(); }
  return isRec(j) && isRec(j.spans) && isRec(j.lessons) ? { version: 1, spans: j.spans, lessons: j.lessons } : emptyStore();
}

/** 原子写盘：先写 tmp 再 renameSync；写失败直接抛，不吞错 */
export function saveExtractorStore(file, store) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store), 'utf8');
  fs.renameSync(tmp, file);
  return { ok: true, file };
}

/** 0 字节丢失封存：按 \r?\n 切行但把换行符留在行尾，所有 span.fullText 顺序拼回 = 原文 */
export function captureRawSpans(store, rawText, { origin = 'physical_test', sourceRef = '', domain = 'general', maxLinesPerSpan = 30 } = {}) {
  const text = typeof rawText === 'string' ? rawText : '';
  if (!text.trim()) return { ok: false, error: 'EMPTY_RAW_TEXT' };
  const parts = text.split(/(\r?\n)/); const units = [];
  for (let i = 0; i < parts.length; i += 2) { const u = parts[i] + (parts[i + 1] ?? ''); if (u !== '') units.push(u); }
  const step = Math.max(1, Math.floor(Number(maxLinesPerSpan)) || 30); const ref = str(sourceRef); const spanIds = [];
  for (let s = 0; s < units.length; s += step) {
    const fullText = units.slice(s, s + step).join(''); const lineRange = [s + 1, Math.min(s + step, units.length)];
    const spanId = `sp_${sha(`${ref}\n${lineRange[0]}\n${fullText}`).slice(0, 12)}`;
    store.spans[spanId] = { spanId, sha256: sha(fullText), lineRange, origin: str(origin), sourceRef: ref, domain: str(domain), fullText };
    spanIds.push(spanId);
  }
  return { ok: true, spanIds, totalLines: units.length, spanCount: spanIds.length };
}

/** O(1) 原样还原；intact=false 表示盘上原文被篡改（sha256 对不上） */
export function expandSpan(store, spanId) {
  const sp = Object.hasOwn(store?.spans ?? {}, str(spanId)) ? store.spans[spanId] : null;
  if (!sp) return { ok: false, error: 'SPAN_NOT_FOUND' };
  return { ok: true, spanId: sp.spanId, fullText: sp.fullText, lineRange: sp.lineRange, sourceRef: sp.sourceRef, origin: sp.origin, intact: sha(sp.fullText) === sp.sha256 };
}

/** 6 槽位结构化：每条教训必须挂真实 spanId（悬空拒收）；缺槽位 + 同源未覆盖片段 = 显式剩余 r；效率 e = 复用×覆盖/长度（pattern 提权，trap 隔离并找新目的） */
export function extractLessonStructure(store, { id, spanIds = [], context = '', expectation = '', reality = '', delta = '', rootCause = '', lesson = '', polarity = 'trap', domain = 'general', reuseCount = 1, coveredDomains = 1 } = {}) {
  if (!str(id)) return { ok: false, error: 'MISSING_LESSON_ID' };
  if (polarity !== 'trap' && polarity !== 'pattern') return { ok: false, error: 'BAD_POLARITY' };
  const ids = [...new Set((Array.isArray(spanIds) ? spanIds : []).map(str))];
  if (!ids.length || ids.some((s) => !Object.hasOwn(store.spans, s))) return { ok: false, error: 'DANGLING_SPAN_REF' };
  const slots = { context, expectation, reality, delta, rootCause, lesson };
  const missingSlots = SLOTS.filter((k) => !str(slots[k]).trim());
  const refs = new Set(ids.map((s) => store.spans[s].sourceRef).filter(Boolean));
  const uncoveredSpanIds = Object.values(store.spans).filter((sp) => refs.has(sp.sourceRef) && !ids.includes(sp.spanId)).map((sp) => sp.spanId);
  const completenessRatio = round(((SLOTS.length - missingSlots.length) / SLOTS.length) * (ids.length / (ids.length + uncoveredSpanIds.length)));
  const len = Math.max(1, ids.reduce((n, s) => n + store.spans[s].lineRange[1] - store.spans[s].lineRange[0] + 1, 0));
  const value = round((Math.max(1, Number(reuseCount) || 1) * Math.max(1, Number(coveredDomains) || 1)) / len);
  const efficiency = { value, kind: polarity, use: polarity === 'pattern' ? 'PROMOTE_AND_REUSE' : 'ISOLATE_AND_DISCOVER_NEW_GOAL' };
  const rec = { id: str(id), polarity, domain: str(domain), spanIds: ids, slots: Object.fromEntries(SLOTS.map((k) => [k, str(slots[k])])), residual: { missingSlots, uncoveredSpanIds, completenessRatio, hasResidual: missingSlots.length > 0 || uncoveredSpanIds.length > 0 }, efficiency, reuseCount: Number(reuseCount) || 1, coveredDomains: Number(coveredDomains) || 1 };
  store.lessons[rec.id] = rec;
  return { ok: true, lesson: rec };
}

const tokens = (t) => {
  const s = str(t).toLowerCase(); const out = new Set(s.match(/[a-z0-9_]{2,}/g) ?? []);
  for (const run of s.match(/[\u4e00-\u9fff]+/g) ?? []) for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2));
  return out;
};
const lessonTokens = (l) => tokens(`${l.domain} ${SLOTS.map((k) => l.slots[k]).join(' ')}`);
const overlap = (q, t) => { let n = 0; for (const w of q) if (t.has(w)) n++; return q.size ? n / q.size : 0; };
const ZONE_PLAIN = { KNOWN_TRAP: '你正站在一个踩过的坑上：先按命中的教训避开，别重蹈', REUSABLE_PATTERN: '你站在一条已验证的可复用做法上：直接照用', RESIDUAL_FRONTIER: '你站在没照亮的边缘：已有教训不完整或没命中，先展开原文片段补齐再动手' };

/** 主体双向自定位（纯只读，不改 store）：用英文词 + 中文 2-gram 重合度定位经验教训结构，再判定自己所处区域 */
export function localizeSubject(store, { cues = [], currentFacts = [], goal = '', domain = '', maxMatches = 4 } = {}) {
  const q = tokens([...(Array.isArray(cues) ? cues : []), ...(Array.isArray(currentFacts) ? currentFacts : []), goal].map(str).join(' '));
  const dom = str(domain);
  const scored = Object.values(store?.lessons ?? {}).filter((l) => !dom || l.domain === dom).map((l) => ({ l, score: round(overlap(q, lessonTokens(l))) })).filter((x) => x.score >= HIGH_REL).sort((a, b) => b.score - a.score || a.l.id.localeCompare(b.l.id)).slice(0, Math.max(1, Math.floor(Number(maxMatches)) || 4));
  const hit = scored.map((x) => x.l);
  const zone = hit.some((l) => l.polarity === 'trap') ? 'KNOWN_TRAP'
    : hit.some((l) => l.polarity === 'pattern' && !CORE_SLOTS.some((k) => l.residual.missingSlots.includes(k))) ? 'REUSABLE_PATTERN' : 'RESIDUAL_FRONTIER';
  const covered = new Set(); for (const l of hit) for (const w of lessonTokens(l)) if (q.has(w)) covered.add(w);
  const horizonH = q.size ? round(covered.size / q.size) : 0;
  const residualR = { ratio: round(1 - horizonH), uncoveredCueTerms: [...q].filter((w) => !covered.has(w)).slice(0, 8), missingSlots: [...new Set(hit.flatMap((l) => l.residual.missingSlots))], uncoveredSpanIds: [...new Set(hit.flatMap((l) => l.residual.uncoveredSpanIds))] };
  let nextExpandSpans = [...new Set(hit.flatMap((l) => [...l.residual.uncoveredSpanIds, ...l.spanIds]))].slice(0, 6);
  if (!nextExpandSpans.length) nextExpandSpans = Object.values(store?.spans ?? {}).filter((sp) => !dom || sp.domain === dom).map((sp) => ({ id: sp.spanId, s: overlap(q, tokens(sp.fullText)) })).filter((x) => x.s >= HIGH_REL).sort((a, b) => b.s - a.s).slice(0, 3).map((x) => x.id);
  const matchedLessons = scored.map(({ l, score }) => ({ id: l.id, polarity: l.polarity, domain: l.domain, score, spanIds: l.spanIds, lesson: l.slots.lesson, rootCause: l.slots.rootCause, residual: l.residual, efficiency: l.efficiency }));
  return { ok: true, readOnly: true, zone, matchedLessons, horizonH, residualR, nextExpandSpans, selfPositionPlain: `${ZONE_PLAIN[zone]}（命中 ${hit.length} 条教训，已照亮 ${Math.round(horizonH * 100)}%，剩余 ${Math.round(residualR.ratio * 100)}% 未知）` };
}

/** 只读摘要，供 API / MCP / UI */
export function extractorSnapshot(store) {
  const ls = Object.values(store?.lessons ?? {});
  return { ok: true, readOnly: true, spanCount: Object.keys(store?.spans ?? {}).length, lessonCount: ls.length, trapCount: ls.filter((l) => l.polarity === 'trap').length, patternCount: ls.filter((l) => l.polarity === 'pattern').length, residualLessonIds: ls.filter((l) => l.residual.hasResidual).map((l) => l.id), lessons: ls.slice(0, 20).map((l) => ({ id: l.id, polarity: l.polarity, domain: l.domain, spanIds: l.spanIds, completenessRatio: l.residual.completenessRatio, missingSlots: l.residual.missingSlots, efficiency: l.efficiency.value, lesson: l.slots.lesson.slice(0, 120) })) };
}

// ===== 可逆 DAG 无损蒸馏 + 等价复验门禁（Par for the Proof / LeanPolish）：原始轨迹 0 字节封存，剪枝只改“视图”，失真就把剩余 r 补回 =====
const TRACE_SPAN_LINES = 30;
const STATE_KIND = /^(edit|write|modify|patch|apply|state_change|transition|verify|test|run_node_test|run_test)/i;
const FAIL_RE = /\b(error|fail(ed|ure)?|exception|denied|ENOENT|EACCES|timeout)\b|失败|报错|撞墙/i;
const stepText = (s) => (isRec(s) ? [s.action, s.result, s.output, s.text, s.message].map(str).filter(Boolean).join(' ') : str(s));
function classifyStep(s) {
  const o = isRec(s) ? s : {}; const kind = str(o.kind ?? o.type ?? o.tool); const status = str(o.status ?? o.outcome); const text = stepText(s);
  const failed = o.ok === false || /^(fail|error)/i.test(status) || (o.ok === undefined && !status && FAIL_RE.test(text.replace(/\b(fail|error)s?\s*[:=]?\s*0\b/gi, '')));
  const changed = o.changed === true || STATE_KIND.test(kind) || (!kind && !isRec(s) && /^(edit|write|modify|patch|apply|verify|test)/i.test(text));
  return { failed, changed, key: `${kind}|${str(o.target ?? o.path ?? o.file)}|${text}` };
}

/** 先 0 字节封存完整轨迹，再拆 mainPath（状态跃迁/修改/验证通过）+ boundaryGuards（撞墙失败步，绝不丢）+ residualR（被剪的重复空读/无效重试）；replayVerifier(capsule)===false 即触发 UNFOLD_RESIDUAL 补回再复验 */
export function distillTraceWithEquivalenceGate(store, { traceSteps = [], domain = 'general', replayVerifier = null } = {}) {
  if (!Array.isArray(traceSteps) || !traceSteps.length) return { ok: false, error: 'EMPTY_TRACE' };
  if (!isRec(store) || !isRec(store.spans)) return { ok: false, error: 'INVALID_STORE' };
  if (replayVerifier !== null && typeof replayVerifier !== 'function') return { ok: false, error: 'BAD_REPLAY_VERIFIER' };
  const raw = traceSteps.map((s) => JSON.stringify(s) ?? 'null').join('\n');
  const cap = captureRawSpans(store, raw, { origin: 'physical_test', sourceRef: `trace:${sha(raw).slice(0, 12)}`, domain, maxLinesPerSpan: TRACE_SPAN_LINES });
  if (!cap.ok) return cap;
  const seen = new Set(); const mainPath = []; const boundaryGuards = []; const dropped = [];
  traceSteps.forEach((step, index) => {
    const c = classifyStep(step); const item = { index, step, spanId: cap.spanIds[Math.floor(index / TRACE_SPAN_LINES)] };
    if (c.failed) { boundaryGuards.push({ ...item, guard: 'COUNTEREXAMPLE_BOUNDARY' }); return; }
    if (c.changed && !seen.has(c.key)) { seen.add(c.key); mainPath.push(item); return; }
    dropped.push({ ...item, reason: c.changed ? 'DUPLICATE_RETRY' : 'READ_ONLY_NO_STATE_CHANGE' });
  });
  const build = (main, resid, unfolded) => ({ domain: str(domain) || 'general', mainPath: main, boundaryGuards, residualR: { steps: resid, omittedCount: resid.length, omissionRate: round(resid.length / traceSteps.length), unfolded }, sourceSpanIds: cap.spanIds });
  const ratio = (c) => round((c.mainPath.length + c.boundaryGuards.length) / traceSteps.length);
  let capsule = build(mainPath, dropped, false); let verdict = 'UNVERIFIED_CAPSULE'; let unfoldAction = null;
  if (replayVerifier) {
    if (replayVerifier(capsule) !== false) verdict = 'DISTILL_VERIFIED';
    else {
      unfoldAction = 'UNFOLD_RESIDUAL';
      capsule = build([...mainPath, ...dropped].sort((a, b) => a.index - b.index), [], true);
      if (replayVerifier(capsule) === false) return { ok: false, error: 'EQUIVALENCE_NOT_RESTORABLE', unfoldAction, capsule, compressionRatio: ratio(capsule) };
      verdict = 'UNFOLDED_TO_PRESERVE_EQUIVALENCE';
    }
  }
  return { ok: true, verdict, unfoldAction, capsule, compressionRatio: ratio(capsule) };
}
