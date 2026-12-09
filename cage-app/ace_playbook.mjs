// cage-app/ace_playbook.mjs — ACE 增量原子账本 + 外部纯提示词活作弊单（零外部依赖 · 纯 Node.js ESM）
// 铁律：① 只做增量演进（同分叉点只加计数、只补空字段，绝不整篇重写覆盖原边界细节）；② 空泛口号一律拒收：必须写清「诱人错路/失效机制 temptingTrap」+「正解动作 action」这组对比分叉；
// ③ 净分崩掉（带偏 >= 3 且多于有用）只降级 archived:true 归档，绝不删除；④ 活作弊单是脱离本代理的纯提示词，贴进任何外部聊天框都能用。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
// ★ 零依赖同义词扩展 + BM25：用户换一套同义词问（字面零重合）也能召回对口的坑
import { bm25Score, SEMANTIC_MIN_SCORE } from './semantic_rank.mjs';
import { noteFault } from '../core/safe_io.mjs';
export const PLAYBOOK_FILE = 'ace_playbook.json';
const MAX_ENTRIES = 500; // 账本上限：超量只丢最老的一条，绝不无限涨
const LEGACY_FILE = 'experiences_data.json';
// 纯口号判定：整条只是「注意/小心/谨慎…」这种没有对比分叉的空话
const SLOGAN_RE = /^(注意|小心|谨慎|仔细|认真|用心|多想|多查|努力|加油|别出错|不要出错|保持谨慎|三思|反复检查|多注意)[！!。，,.\s]*$/;
const hash12 = (o) => crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 12);
const txt = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v) => Math.max(0, Number(v) || 0);
const WIDTHS = { trigger: 120, temptingTrap: 300, pivotPoint: 240, action: 400, anchor: 200 };
const FIELDS = Object.keys(WIDTHS);
/** 读账本：文件坏了/还没长出来一律当空数组（绝不因为账本坏掉把调用方拖垮） */
function readAll(dataDir) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(dataDir, PLAYBOOK_FILE), 'utf8'));
    return (Array.isArray(d) ? d : Array.isArray(d?.entries) ? d.entries : []).filter((x) => x && typeof x === 'object');
  } catch (e) { return noteFault('ace_playbook#1', e, []); }
}
/** 写账本：先写临时文件再 rename（原子替换，绝不留半截 JSON） */
function writeAll(dataDir, list) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, PLAYBOOK_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list.slice(-MAX_ENTRIES), null, 2), 'utf8');
  fs.renameSync(tmp, file);
}
const coreOf = (e) => Object.fromEntries(FIELDS.map((k) => [k, txt(e?.[k], WIDTHS[k])]));
const branchKeyOf = (e) => String(e?.pivotPoint || e?.trigger || e?.contentHash || '').toLowerCase().replace(/\s+/g, '');
const shouldArchive = (e) => num(e?.harmfulCount) >= 3 && num(e?.harmfulCount) > num(e?.helpfulCount);
/** 证据指针归一：[{ quoteId, quoteText, model }]，至少要有原话编号或原文片段，最多留 10 条 */
const evRefsOf = (v) => (Array.isArray(v) ? v : []).filter((x) => x && typeof x === 'object')
  .map((x) => ({ quoteId: txt(x.quoteId, 40), quoteText: txt(x.quoteText, 400), model: txt(x.model, 60) })).filter((x) => x.quoteId || x.quoteText).slice(0, 10);

/** ACE 增量原子加条：{ id, trigger, temptingTrap, pivotPoint, action, anchor, helpfulCount, harmfulCount, archived, quoteRef, updatedAt, contentHash } */
export function upsertDeltaEntry(dataDir, entry = {}) {
  const core = coreOf(entry || {});
  // 拒收空泛口号：缺「诱人错路」或「正解动作」、或整条只是「注意/小心」这类没有对比分叉的话，一律不进账本
  if (!core.temptingTrap || !core.action || core.temptingTrap.length < 4 || core.action.length < 4 || SLOGAN_RE.test(core.action)) {
    return { ok: false, reason: 'missing_contrastive_trap', message: '拒收空泛口号：必须同时写清「诱人错路/失效机制（temptingTrap）」与「正解动作（action）」，只有「注意/小心」这类口号不进账本' };
  }
  const contentHash = hash12(core);
  const branchKey = branchKeyOf(core) || contentHash;
  const delta = { helpfulCount: num(entry?.helpfulCount), harmfulCount: num(entry?.harmfulCount) };
  const now = new Date().toISOString();
  const list = readAll(dataDir);
  const hit = list.find((x) => x.contentHash === contentHash || x.id === String(entry?.id || '') || branchKeyOf(x) === branchKey);
  if (hit) { // 同分叉点：只合并计数 + 只补空字段，原 temptingTrap/action/anchor 原文分毫不动（绝不整篇重写覆盖）
    hit.helpfulCount = num(hit.helpfulCount) + delta.helpfulCount;
    hit.harmfulCount = num(hit.harmfulCount) + delta.harmfulCount;
    for (const k of FIELDS) if (!hit[k] && core[k]) hit[k] = core[k];
    hit.quoteRef = hit.quoteRef || txt(entry?.quoteRef, 120);
    const addRefs = evRefsOf(entry?.evidenceRefs); // 同结论再来一份证据：只追加不重复，旧证据分毫不动
    if (addRefs.length) { const old = evRefsOf(hit.evidenceRefs); const seen = new Set(old.map((x) => `${x.quoteId}|${x.quoteText}`)); hit.evidenceRefs = [...old, ...addRefs.filter((x) => !seen.has(`${x.quoteId}|${x.quoteText}`))].slice(0, 10); }
    if (!hit.model && txt(entry?.model, 60)) hit.model = txt(entry.model, 60);
    hit.updatedAt = now;
    hit.archived = hit.archived === true || shouldArchive(hit);
    writeAll(dataDir, list);
    return { ok: true, action: 'merged', total: list.length, archived: hit.archived === true, entry: hit };
  }
  const refs = evRefsOf(entry?.evidenceRefs); const model = txt(entry?.model, 60);
  const rec = { id: `ace-${contentHash.slice(0, 8)}`, ...core, ...delta, archived: false, quoteRef: txt(entry?.quoteRef, 120), updatedAt: now, contentHash, ...(refs.length ? { evidenceRefs: refs } : {}), ...(model ? { model } : {}) };
  rec.archived = shouldArchive(rec);
  writeAll(dataDir, [...list, rec]);
  return { ok: true, action: 'inserted', total: list.length + 1, archived: rec.archived === true, entry: rec };
}
/** 记账一次实战反馈：helpful===true 加有用，否则加带偏；带偏 >= 3 且多于有用就自动 archived:true 降级归档（绝不删除） */
export function feedbackEntry(dataDir, id, helpful) {
  const key = String(id || '').trim();
  const list = readAll(dataDir);
  const hit = list.find((x) => x.id === key || x.contentHash === key);
  if (!hit) return { ok: false, reason: 'not_found', id: key, message: '账本里找不到这条（可能还没加过或已被沉底清理）' };
  const wasArchived = hit.archived === true;
  if (helpful === true) hit.helpfulCount = num(hit.helpfulCount) + 1;
  else hit.harmfulCount = num(hit.harmfulCount) + 1;
  hit.updatedAt = new Date().toISOString();
  hit.archived = wasArchived || shouldArchive(hit);
  writeAll(dataDir, list);
  return { ok: true, id: hit.id, helpful: helpful === true, archived: hit.archived === true, archivedNow: hit.archived === true && !wasArchived, helpfulCount: hit.helpfulCount, harmfulCount: hit.harmfulCount, entry: hit };
}
/** 只读账本视图（面板脚注与 GET /api/playbook 共用）：归档单列，绝不隐藏、绝不清零 */
export function readPlaybook(dataDir) {
  const entries = readAll(dataDir);
  const archived = entries.filter((x) => x.archived === true).length;
  return { file: PLAYBOOK_FILE, entries, count: entries.length, active: entries.length - archived, archived };
}
/** 检索打分的逐字命中数：问题字符命中越多越靠前（原口径，字面重合时排序零变化） */
function literalHitsOf(item, q) {
  const hay = `${item.trigger} ${item.temptingTrap} ${item.pivotPoint} ${item.action} ${item.anchor}`.toLowerCase();
  let hit = 0;
  for (const ch of new Set(q)) if (ch.trim() && hay.includes(ch)) hit += 1;
  return hit;
}
/** 检索打分：逐字命中 × 10 + 净分（有用-带偏）加分 + ACE 账本优先（被实战反馈校准过）
 *  ★ 字面零重合时由同义词扩展 + BM25（semantic_rank.mjs）兜底给分：用户换一套说法问，对口的坑照样排得出来 */
function scoreOf(item, q, semScore = 0) {
  const literal = literalHitsOf(item, q);
  const hit = literal || Math.min(3, Number(semScore) || 0); // 逐字有命中就按逐字算，口径不变；逐字全零才用同义词兜底
  return hit * 10 + (num(item.helpfulCount) - num(item.harmfulCount)) * 2 + Math.min(6, item.helpfulCount) + (item.source === 'ace_playbook' ? 5 : 0);
}
/** 同一条坑去重：账本与经验库各来一份时只留一条（诱人错路 + 正解动作的字符重叠过半即视为同一条，账本优先保留） */
const charset = (s) => new Set(String(s || '').replace(/[\s\p{P}]/gu, ''));
function sameLesson(a, b) {
  const A = charset(`${a.temptingTrap}${a.action}`); const B = charset(`${b.temptingTrap}${b.action}`);
  if (!A.size || !B.size) return false;
  let hit = 0; for (const ch of B) if (A.has(ch)) hit += 1;
  return hit / Math.min(A.size, B.size) >= 0.7;
}
/** 两个来源：ACE 账本（带诱人错路 + 正解动作）与 experiences_data.json（带 trap + howToSucceed 的净分条目） */
function candidatesOf(dataDir) {
  const out = [];
  for (const e of readAll(dataDir)) {
    if (e.archived === true || !txt(e.temptingTrap, 300) || !txt(e.action, 400)) continue; // 归档的不出战（只降级不删除）
    out.push({ id: e.id, source: 'ace_playbook', trigger: txt(e.trigger, 120), temptingTrap: txt(e.temptingTrap, 300), pivotPoint: txt(e.pivotPoint, 240), action: txt(e.action, 400), anchor: txt(e.anchor, 200), helpfulCount: num(e.helpfulCount), harmfulCount: num(e.harmfulCount) });
  }
  let exps = [];
  try { const d = JSON.parse(fs.readFileSync(path.join(dataDir, LEGACY_FILE), 'utf8')); exps = Array.isArray(d) ? d : []; } catch { exps = []; }
  for (const e of exps) {
    const trap = txt(e?.trap, 300); const ok = txt(e?.howToSucceed, 400);
    if (!trap || !ok || e?.disputed === true) continue;
    out.push({ id: String(e?.id || e?.contentHash || ''), source: 'experiences_data', trigger: txt(e?.title || e?.scene, 120), temptingTrap: trap, pivotPoint: txt(e?.thinkingAngle, 240), action: ok, anchor: txt(e?.verificationGrade || '', 40), helpfulCount: Math.max(1, num(e?.hits)), harmfulCount: 0 });
  }
  return out;
}

/** 外部纯提示词活作弊单：脱离本代理代码、直接贴进任何外部聊天框就能激活思维（只取带雷区+带做法的净分条目，按问题检索 Top-K） */
export function buildExternalCheatsheet(dataDir, queryText, limit = 6) {
  const q = txt(queryText, 400).toLowerCase();
  const k = Math.min(12, Math.max(1, Number(limit) || 6));
  const all = candidatesOf(dataDir);
  // 同义词扩展 + BM25 兜底（semantic_rank.mjs）：整批语料一起打分才可比，换一套同义说法问也能召回对口的坑
  const sem = q ? bm25Score(q, all.map((x) => `${x.trigger} ${x.temptingTrap} ${x.pivotPoint} ${x.action} ${x.anchor}`)) : [];
  const ranked = q
    ? all.map((x, i) => ({ x, s: Number(sem[i]) || 0, score: scoreOf(x, q, sem[i]) }))
      .filter((r) => literalHitsOf(r.x, q) > 0 || r.s >= SEMANTIC_MIN_SCORE) // 两条路任一过线才进候选，绝不放不相干的条目进来
      .sort((a, b) => b.score - a.score).map((r) => r.x)
    : all.sort((a, b) => (b.helpfulCount - b.harmfulCount) - (a.helpfulCount - a.harmfulCount));
  const picked = [];
  for (const x of ranked) {
    const at = picked.findIndex((p) => sameLesson(p, x)); // 同一条坑：账本版本（被实战反馈校准过）顶掉经验库版本
    if (at < 0) { picked.push(x); if (picked.length >= k) break; } else if (x.source === 'ace_playbook' && picked[at].source !== 'ace_playbook') picked[at] = x;
  }
  const lines = picked.map((x, i) => [
    `${i + 1}. 诱人错路（看着顺、实际会翻车）：${x.temptingTrap}`,
    `   分叉决策点（走到这里必须停下换方向）：${x.pivotPoint || x.trigger || '一开始就别顺着默认思路走'}`,
    `   正解动作（照这个做）：${x.action}`,
  ].join('\n'));
  const prompt = [
    '【外部活作弊单｜照抄进任何外部 AI 聊天框即可】',
    q ? `我要问的问题是：${q}` : '我接下来要问的问题见下一句。',
    '',
    '请你回答前先按下面这份「踩过的坑 → 分叉决策点 → 正解动作」清单自查，一条都不许跳过：',
    ...(lines.length ? lines : ['（暂无对口的坑记录：请先自己列出这个问题的 2 个诱人错路再动手）']),
    '',
    '硬性要求（每条都要做到）：',
    '① 开口前先写一行自检钩子：[暗设前提X / 证伪点 / 未查证] —— 写清这条回答默认了什么前提、哪一句最可能被证伪、哪些还没查证。',
    '② 任何结论后面必须跟能亲手复现的验证动作；没验证就直说没验证，不许用「大概/应该」糊过去。',
    '③ 走到上面任一「分叉决策点」就明确说一句「这里我换了方向，因为…」，别默默顺着错路往下写。',
  ].join('\n');
  return { ok: true, query: txt(queryText, 400), limit: k, count: picked.length, items: picked, prompt };
}

const bigrams = (s) => { const t = String(s || '').replace(/[\s\p{P}]/gu, '').toLowerCase(); const o = new Set(); for (let i = 0; i + 1 < t.length; i += 1) o.add(t.slice(i, i + 2)); return o; };
/** 跨模型因果证据反查（只读不写盘）：模型 B 拿结论文本来问「依据是什么」→ 命中账本里带 evidenceRefs 的结论，返回原话编号 + 原文片段。
 *  命中口径：问句是结论字段的子串（或反过来），或问句 2 字组 >= 60% 落在该条结论字段里；归档条目照样可查（归档只是不出战，依据不能丢） */
export function findConclusionProvenance(dataDir, conclusionQuery) {
  const q = txt(conclusionQuery, 400).toLowerCase();
  if (q.length < 2) return { ok: true, found: false, evidenceRefs: [] };
  const qg = bigrams(q); let best = null; let bestScore = 0;
  for (const e of readAll(dataDir)) {
    const evs = evRefsOf(e.evidenceRefs);
    if (!evs.length) continue;
    const fields = [e.action, e.pivotPoint, e.trigger, e.temptingTrap].map((v) => txt(v, 400).toLowerCase()).filter(Boolean);
    let score = 0;
    if (fields.some((f) => f.includes(q) || (f.length >= 6 && q.includes(f)))) score = 1;
    else if (qg.size) { const fg = bigrams(fields.join('')); let hit = 0; for (const g of qg) if (fg.has(g)) hit += 1; if (hit / qg.size >= 0.6) score = hit / qg.size; }
    if (score > bestScore) { best = { e, evs }; bestScore = score; }
  }
  if (!best) return { ok: true, found: false, evidenceRefs: [] };
  const { e, evs } = best;
  return { ok: true, found: true, entryId: e.id, conclusion: txt(e.action, 400), model: txt(e.model, 60) || evs[0].model || '', evidenceRefs: evs };
}
