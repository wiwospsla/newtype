// cage-app/quote_memory.mjs — Agent Zero Memory / AtomMem 原子溯源记忆（零依赖 · 只读 · 无副作用）
// 病根：问过的死都不说什么时候提过。原话全集每条带精确序号（#N），错题本每条带精确时间戳（ts），这里把两者焊死：
// 任何一次提问都能精确答出“这条要求最早/最近是在第几条（#N）、什么时间提过”，并逼它核对旧要求有没有被丢掉。
import fs from 'node:fs';
import path from 'node:path';
import { noteFault } from '../core/safe_io.mjs';

export const PROVENANCE_BANNER = '[历史原话精确溯源 · 必须对照以下编号回答“什么时候提过”并核对旧要求]';
export const QUOTES_FILE = 'user原话全集.txt';
export const PROVENANCE_MAX_CHARS = 600;
/** 纯虚词组合（「的都」「是我」这类）不参与匹配，免得把全库都命中 */
const STOP = new Set('的了是我你他她它们这那就都也不个上下很把被对要会能让没做才再还吗啊呢吧么什一二三和与在有为之人得地着过所但而就怎多少'.split(''));

/** 切词：CJK 相邻二字成组、拉丁数字按词切。零依赖、不引分词库，只做「同一条要求」的粗粒度锚定 */
function tokensOf(text) {
  const t = String(text || '').toLowerCase().replace(/[^\p{Script=Han}a-z0-9]+/gu, ' ');
  const out = new Set();
  for (const seg of t.split(' ').filter(Boolean)) {
    if (/^[a-z0-9]+$/.test(seg)) { if (seg.length >= 2) out.add(seg); continue; }
    const chars = [...seg];
    for (let i = 0; i + 1 < chars.length; i++) if (!(STOP.has(chars[i]) && STOP.has(chars[i + 1]))) out.add(chars[i] + chars[i + 1]);
    if (chars.length === 1 && !STOP.has(chars[0])) out.add(chars[0]);
  }
  return out;
}

/** 解析原话全集（dataDir 上一级目录）：块内 `N. 原话` 逐条保留精确序号 N，绝不丢编号 */
export function readNumberedQuotes(dataDir) {
  try {
    const file = path.join(path.dirname(String(dataDir || '')), QUOTES_FILE);
    if (!fs.existsSync(file)) return [];
    const out = [];
    for (const block of fs.readFileSync(file, 'utf8').split(/\r?\n\s*\r?\n/)) {
      const m = /^\s*#?(\d+)\s*[.、)]\s*([\s\S]+)$/.exec(block.trim());
      if (!m) continue;
      const text = m[2].replace(/\s+/g, ' ').trim();
      if (text) out.push({ no: Number(m[1]), text });
    }
    return out.sort((a, b) => a.no - b.no);
  } catch (e) { return noteFault('quote_memory#1', e, []); }
}

/** 错题本（data/scold_lessons.json）：每条都带精确 ts，用来把“什么时候提过”补成真时间 */
function readLessons(dataDir) {
  try {
    const a = JSON.parse(fs.readFileSync(path.join(String(dataDir), 'scold_lessons.json'), 'utf8'));
    return Array.isArray(a) ? a.filter((x) => x && typeof x.userScold === 'string') : [];
  } catch (e) { return noteFault('quote_memory#2', e, []); }
}
/** 这条原话在错题本里的精确时间戳：原话与 lesson 文本互相包含即视为同一条要求 */
function tsFor(text, lessons) {
  const head = String(text || '').slice(0, 40);
  const hit = lessons.find((l) => {
    const s = String(l.userScold || '').replace(/\s+/g, ' ').trim();
    return s && (s.includes(head) || String(text || '').includes(s.slice(0, 40)));
  });
  return hit && hit.ts ? String(hit.ts) : '';
}

/**
 * 精准溯源：对当前提问做二元组匹配，找出历史上提过同类要求的原话编号。
 * 泛用词闸：过半原话都含的二元组（“定过的规矩”这类套话）一律不参与匹配，避免把陈旧套话当同类要求。
 * 返回 [{ quoteNo:'#5', ts, excerpt, score }]，分数高者在前、同分按编号升序；命中过多时必留“最早 + 最近”。
 */
export function searchQuoteProvenance(dataDir, queryText, limit = 5) {
  const q = tokensOf(queryText);
  if (!q.size) return [];
  const max = Math.max(1, Number(limit) || 5);
  const docs = readNumberedQuotes(dataDir).map((it) => ({ ...it, qt: tokensOf(it.text) }));
  if (!docs.length) return [];
  const cap = Math.max(1, Math.floor(docs.length / 2));
  const keys = [...q].filter((tok) => docs.filter((d) => d.qt.has(tok)).length <= cap);
  if (!keys.length) return [];
  const need = Math.min(2, keys.length); // 至少命中 2 个二元组才算“同一条要求”，短问题也绝不瞎认
  const lessons = readLessons(dataDir);
  let hits = [];
  for (const d of docs) {
    let score = 0;
    for (const tok of keys) if (d.qt.has(tok)) score++;
    if (score < need) continue;
    hits.push({ no: d.no, quoteNo: `#${d.no}`, ts: tsFor(d.text, lessons), excerpt: d.text.slice(0, 90), score });
  }
  hits.sort((a, b) => b.score - a.score || a.no - b.no);
  if (hits.length > max) { // 命中过多：最早提过的那条与最近提过的那条先焊死，再按分数补满，绝不让“最早/最近”被挤掉
    const byTime = hits.slice().sort((a, b) => a.no - b.no);
    const keep = new Set([byTime[0], byTime[byTime.length - 1]]);
    for (const h of hits) { if (keep.size >= max) break; keep.add(h); }
    hits = hits.filter((h) => keep.has(h));
  }
  return hits.map(({ no, ...rest }) => rest);
}

/**
 * 拼「历史原话精确溯源」块（≤600 字）：进门就摆出最早/最近是在第几条（#N）、什么时间提过，
 * 逼它回答“什么时候提过”并逐条核对旧要求有没有被丢掉。
 */
export function buildProvenanceBlock(dataDir, queryText, maxChars = PROVENANCE_MAX_CHARS) {
  const hits = searchQuoteProvenance(dataDir, queryText, 6);
  if (!hits.length) return '';
  const byNo = (a, b) => Number(String(a.quoteNo).slice(1)) - Number(String(b.quoteNo).slice(1));
  const ear = hits.slice().sort(byNo)[0];
  const last = hits.slice().sort(byNo).reverse()[0];
  const head = `${PROVENANCE_BANNER} 同类要求历史上提过 ${hits.length} 次：最早第 ${ear.quoteNo} 条，最近第 ${last.quoteNo} 条。`;
  const line = (h, cut) => `${h.quoteNo} · ${h.ts || '时间未记录'} · ${h.excerpt.slice(0, cut)}${h.excerpt.length > cut ? '…' : ''}`;
  const tail = `回答必须明确写出这条要求最早在第 ${ear.quoteNo} 条（${ear.ts || '时间未记录'}）、最近在第 ${last.quoteNo} 条（${last.ts || '时间未记录'}）提过，并逐条核对上面这些旧要求有没有被你丢掉；覆盖不了的直接说没做到。`;
  for (let cut = 90; cut >= 20; cut -= 10) {
    const text = [head, ...hits.map((h) => line(h, cut)), tail].join('\n');
    if (text.length <= maxChars) return text;
  }
  return [head, line(ear, 20), line(last, 20), tail].join('\n').slice(0, maxChars);
}
