// core/worked_example_distiller.mjs — 面向弱模型的高质量经验：竞争事实前置清场 + 3 行可抄例蒸馏 + 渐进式披露打包
// 零相对 import、零 npm 依赖、纯函数、不写盘：所有上限/策略都走参数，拔掉这个文件不影响任何主流程。
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const num = (v, d = 0) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
/** 截到 <= max 个字符（超长以 … 收尾，结果长度严格不超过 max） */
const cut = (s, max) => { const t = str(s); const n = Math.max(1, Math.floor(num(max, 90))); return t.length <= n ? t : `${t.slice(0, n - 1)}…`; };
const firstSentence = (s) => String(s ?? '').split(/[。；;!！\n]/).map(str).find(Boolean) ?? '';
/** 太泛的词不当对症线索（否则任何 Error 都会命中所有经验） */
export const DEFAULT_STOP_WORDS = Object.freeze(['error', 'exit', 'code', 'test', 'tests', 'node', 'mjs', 'not', 'ok', 'fail', 'pass', 'run_node_test', 'edit_file', 'write_file', 'read_file']);
const tokens = (s, stop) => {
  const t = str(s).toLowerCase();
  const words = (t.match(/[a-z0-9_./:-]{3,}/g) ?? []).map((x) => x.replace(/^[:./-]+|[:./-]+$/g, '')).filter((x) => x.length >= 3);
  const cjk = (t.match(/[\u4e00-\u9fff]+/g) ?? []).flatMap((r) => Array.from({ length: Math.max(0, r.length - 1) }, (_, i) => r.slice(i, i + 2)));
  return [...new Set([...words, ...cjk])].filter((x) => !stop.includes(x));
};

/** ① 竞争事实前置清场：缺原话出处 / 已失效 / 同 scope 或 cue 下落选的竞争项一律隔离进 clearedRivals（只隔离，不改原数据） */
export function clearRivalFacts(candidates = [], { contextKey = '', dropExpired = true } = {}) {
  const clearedRivals = [];
  const out = (item, reason) => clearedRivals.push({ id: isObj(item) ? str(item.id) : '', reason, item });
  let live = [];
  for (const it of Array.isArray(candidates) ? candidates : []) {
    if (!isObj(it)) out(it, 'NOT_AN_OBJECT');
    else if (!str(it.verbatimRef)) out(it, 'MISSING_VERBATIM_REF');
    else if (dropExpired === true && it.validTo != null) out(it, 'EXPIRED');
    else live.push(it);
  }
  const ctx = str(contextKey);
  // 胜负顺序：匹配当前 contextKey > sti > confidence > samples；全平局则先到者留
  const rank = (it) => [ctx && str(it.contextKey) === ctx ? 1 : 0, num(it.sti), num(it.confidence), num(it.samples)];
  const better = (a, b) => { const ra = rank(a); const rb = rank(b); for (let i = 0; i < ra.length; i++) { if (ra[i] < rb[i]) return false; if (ra[i] > rb[i]) return true; } return false; };
  for (const field of ['scope', 'cue']) {
    const winners = new Map();
    for (const it of live) { const k = str(it[field]); if (k && (!winners.has(k) || better(it, winners.get(k)))) winners.set(k, it); }
    live = live.filter((it) => { const k = str(it[field]); if (!k || winners.get(k) === it) return true; out(it, `RIVAL_LOST:${field}:${k}`); return false; });
  }
  return { kept: live, clearedRivals };
}

/** ② 3 行可抄例：[遇到]/[别做]/[照做]，每行严格 <= maxLineChars；缺 verbatimRef 直接拒收 */
export function distillWorkedExample(item, { maxLineChars = 90 } = {}) {
  if (!isObj(item) || !str(item.verbatimRef)) return { ok: false, error: 'MISSING_VERBATIM_REF' };
  const pick = (...keys) => { for (const k of keys) { const s = firstSentence(item[k]); if (s) return s; } return ''; };
  const when = cut(pick('when', 'scene', 'scope', 'cue') || '同类任务', maxLineChars);
  const avoid = cut(pick('avoid', 'trap', 'text', 'claim') || '凭印象盲改', maxLineChars);
  const doInstead = cut(pick('doInstead', 'howToSucceed', 'fix', 'action') || '先 run_node_test 看真实报错行，再对症改源码重跑', maxLineChars);
  const lines = [`[遇到] ${when}`, `[别做] ${avoid}`, `[照做] ${doInstead}`].map((l) => cut(l, maxLineChars));
  return { ok: true, id: str(item.id) || str(item.cue) || str(item.verbatimRef), when, avoid, doInstead, lines, verbatimRef: str(item.verbatimRef) };
}

/** ③ 渐进式披露：先清场；有 triggerError 时词面命中高的排前；只取前 maxItems 条（防 Context Rot）；minHit>0 时只留对症项 */
export function packWeakModelFeed(candidates = [], { contextKey = '', triggerError = '', maxItems = 3, maxLineChars = 90, minHit = 0, stopWords = DEFAULT_STOP_WORDS } = {}) {
  const { kept, clearedRivals } = clearRivalFacts(candidates, { contextKey });
  const toks = tokens(triggerError, Array.isArray(stopWords) ? stopWords : DEFAULT_STOP_WORDS);
  const hits = (it) => { if (!toks.length) return 0; const blob = str([it.id, it.cue, it.scope, it.scene, it.text, it.trap, it.when, it.avoid].join(' ')).toLowerCase(); return toks.filter((t) => blob.includes(t)).length; };
  const scored = kept.map((it, i) => ({ it, i, h: hits(it) })).filter((x) => x.h >= num(minHit)).sort((a, b) => b.h - a.h || num(b.it.sti) - num(a.it.sti) || a.i - b.i);
  const cap = Math.max(0, Math.floor(num(maxItems, 3)));
  const examples = [];
  for (const { it } of scored) {
    if (examples.length >= cap) break;
    const d = distillWorkedExample(it, { maxLineChars });
    if (d.ok) examples.push(d);
  }
  return { ok: true, count: examples.length, clearedCount: clearedRivals.length, clearedRivals, examples, promptText: examples.map((e) => e.lines.join('\n')).join('\n---\n') };
}
