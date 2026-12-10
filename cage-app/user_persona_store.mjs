// cage-app/user_persona_store.mjs — 本地用户画像（零外部依赖 · 只落本机 ${dataDir}/user_persona.json，永久禁打包）
// 从用户原话里抽口癖 / 爱好 / 沟通风格；复用 user_projection 的情绪隔离（纯发泄不进画像）与 user_links 的偏好层（只读语气）。
// 熟悉度双层：surface（说过多少话）与 deep（积累了多少不同的稳定特征）；回忆度 recollection 随时间指数衰减（半衰期 30 天）。
import path from 'node:path';
import { readJsonOr, writeJsonAtomic, noteFault } from '../core/safe_io.mjs';
import { parseNaturalFeedback } from '../core/user_projection.mjs';
import { readUserLayer } from '../core/user_links.mjs';

export const PERSONA_FILE = 'user_persona.json';
const HALF_LIFE_MS = 30 * 86400000;
const CATCH_RE = /(其实|就是说|对吧|你懂的|说白了|简单说|总之|然后呢|哈哈+|嗯嗯|好嘞|搞定|靠谱|离谱|绝了|行吧|不对啊|直接来|别废话)/g;
const HOBBY_RE = /我(?:特别|很|超|最|一直|也)?(?:喜欢|爱好|热爱|迷上|爱|常常|经常|平时(?:会|爱)?)(?:玩|打|看|听|练|做|养|写|画|跑|骑|钓|弹)?([一-龥A-Za-z0-9]{1,8})/g;
const STOP_HOBBY = new Set(['你', '这个', '那个', '用', '说', '问', '改', '的', '了']);
const now0 = () => Date.now();
const empty = () => ({ version: 1, utterances: 0, emotionOnly: 0, totalChars: 0, questions: 0, exclaims: 0, emoji: 0, polite: 0, catchphrases: {}, hobbies: {}, createdAt: '', updatedAt: '' });

export function createUserPersonaStore(dataDir) {
  if (!dataDir) throw new Error('createUserPersonaStore: 缺少 dataDir');
  const file = path.join(String(dataDir), PERSONA_FILE);
  const load = () => { const d = readJsonOr(file, null, 'user_persona.load'); return d && typeof d === 'object' && !Array.isArray(d) ? { ...empty(), ...d } : empty(); };
  const save = (p, nowMs) => { p.updatedAt = new Date(nowMs).toISOString(); if (!p.createdAt) p.createdAt = p.updatedAt; try { writeJsonAtomic(file, p); return true; } catch (e) { return noteFault('user_persona.save', e, false); } };
  const bump = (bag, key, nowMs) => { if (key === '__proto__') return; const o = bag[key] ?? { count: 0, lastAt: 0 }; bag[key] = { count: o.count + 1, lastAt: nowMs }; };
  const recollection = (o, nowMs) => Math.round(o.count * 0.5 ** (Math.max(0, nowMs - o.lastAt) / HALF_LIFE_MS) * 1e4) / 1e4;
  const rank = (bag, nowMs, limit = 10) => Object.entries(bag).map(([k, o]) => ({ item: k, count: o.count, lastAt: o.lastAt, recollection: recollection(o, nowMs) })).sort((a, b) => b.recollection - a.recollection || (a.item < b.item ? -1 : 1)).slice(0, limit);

  function observeUtterance(text, { nowMs = now0() } = {}) {
    const t = String(text ?? '').trim().slice(0, 2000);
    if (!t) return { ok: false, error: 'EMPTY_UTTERANCE', familiarity: getPersona({ nowMs }).familiarity };
    const p = load(); const fb = parseNaturalFeedback(t);
    p.utterances += 1;
    if (fb.emotionOnly) { p.emotionOnly += 1; save(p, nowMs); return { ok: true, learned: false, reason: 'EMOTION_ONLY', familiarity: getPersona({ nowMs }).familiarity }; } // 纯发泄不当口癖/风格学
    p.totalChars += t.length; if (/[?？]/.test(t)) p.questions += 1; if (/[!！]/.test(t)) p.exclaims += 1;
    if (/[\u{1F300}-\u{1FAFF}☀-➿]/u.test(t)) p.emoji += 1; if (/请|麻烦|谢谢|辛苦/.test(t)) p.polite += 1;
    const phrases = [...t.matchAll(CATCH_RE)].map((m) => m[1].replace(/哈+/, '哈哈'));
    for (const ph of phrases) bump(p.catchphrases, ph, nowMs);
    const hobbies = [];
    for (const m of t.matchAll(HOBBY_RE)) { const h = m[1].replace(/[的了吧呢啊]+$/, ''); if (h.length >= 1 && !STOP_HOBBY.has(h)) { bump(p.hobbies, h, nowMs); hobbies.push(h); } }
    const saved = save(p, nowMs);
    return { ok: true, learned: true, saved, catchphrases: [...new Set(phrases)], hobbies, familiarity: getPersona({ nowMs }).familiarity };
  }

  function getPersona({ nowMs = now0() } = {}) {
    const p = load(); const learned = Math.max(0, p.utterances - p.emotionOnly); const n = Math.max(1, learned);
    const distinct = Object.keys(p.catchphrases).length + Object.keys(p.hobbies).length + (learned >= 3 ? 1 : 0);
    const surface = Math.round((1 - Math.exp(-learned / 8)) * 1e4) / 1e4; const deep = Math.round((1 - Math.exp(-distinct / 6)) * 1e4) / 1e4;
    const avgLen = learned ? p.totalChars / learned : 0;
    const style = { avgLength: Math.round(avgLen * 10) / 10, brevity: learned ? (avgLen <= 20 ? 'terse' : avgLen <= 60 ? 'normal' : 'detailed') : 'unknown', questionRate: Math.round((p.questions / n) * 100) / 100, exclaimRate: Math.round((p.exclaims / n) * 100) / 100, politeRate: Math.round((p.polite / n) * 100) / 100, usesEmoji: p.emoji > 0 };
    const prefs = readUserLayer(dataDir).preferences ?? {};
    return { ok: true, utterances: p.utterances, familiarity: { surface, deep, overall: Math.round(((surface + deep) / 2) * 1e4) / 1e4 }, catchphrases: rank(p.catchphrases, nowMs), hobbies: rank(p.hobbies, nowMs), style, tone: String(prefs.tone ?? ''), updatedAt: p.updatedAt };
  }

  /** 人工校正：只允许改 catchphrases/hobbies（传 {词: 次数} 或词数组），次数 <=0 即删除 */
  function updatePersona(patch = {}, { nowMs = now0() } = {}) {
    const p = load();
    for (const field of ['catchphrases', 'hobbies']) {
      const v = patch?.[field]; if (v === undefined) continue;
      const entries = Array.isArray(v) ? v.map((k) => [k, 1]) : Object.entries(v && typeof v === 'object' ? v : {});
      for (const [k, c] of entries) { const key = String(k).trim().slice(0, 20); if (!key || key === '__proto__') continue; if (Number(c) <= 0) delete p[field][key]; else p[field][key] = { count: Math.min(1000, Math.floor(Number(c)) || 1), lastAt: nowMs }; }
    }
    return { ok: save(p, nowMs), persona: getPersona({ nowMs }) };
  }

  function clearPersona() {
    const p = empty(); const saved = save(p, now0());
    return { ok: saved, cleared: true, persona: getPersona() };
  }

  return { observeUtterance, getPersona, updatePersona, clearPersona, file };
}
