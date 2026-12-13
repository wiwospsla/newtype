// cage-app/wish_ledger_store.mjs — 许愿应用的落盘与账本层（从 wish_amplifier_engine.mjs 拆出，行为不变）：配置/账本读写、记账与 CSV 去重、一句话改界面、SHA-256 撤销栈。零外部依赖。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeJsonAtomic } from '../core/safe_io.mjs';

export const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
export const fileSha = (f) => sha256(fs.readFileSync(f));
const MAX_UNDO = 50; const MAX_ENTRIES = 20000; const MAX_HASHES = 50000;
export const SUPPORTED = ['字大一点', '字小一点', '换成饼图', '换成柱状图', '超支变红', '超支变橙', '暖色主题', '亮色主题', '预算改成 5000', '标题改成 XX'];
const CATEGORIES = [['餐饮', /餐|饭|面|咖啡|奶茶|外卖|美团|饿了么|麦当劳|肯德基|火锅|早点/], ['交通', /地铁|公交|滴滴|打车|高铁|加油|停车|出行/], ['购物', /淘宝|京东|拼多多|超市|商场|购物|天猫/], ['居住', /房租|水电|物业|燃气|宽带|租金/]];
export const fail = (error, status = 400, extra = {}) => ({ ok: false, error, status, ...extra });
export const today = () => new Date().toISOString().slice(0, 10);
export const money = (n) => Math.round(n * 100) / 100;

export const defaultConfig = (title, template = 'ledger') => ({ title, template, fontSize: 15, chartType: 'bar', overBudgetColor: '#dc2626', theme: 'light', monthlyBudget: 3000, version: 1 });
export const P = (dir) => ({ cfg: path.join(dir, 'app_config.json'), data: path.join(dir, 'user_data.json'), meta: path.join(dir, 'meta.json'), snaps: path.join(dir, 'snapshots'), stack: path.join(dir, 'snapshots', 'undo_stack.json') });
/** 严格读取：缺文件或坏 JSON 都抛错（不给空兜底），写入口因此不会把损坏账本覆盖成空结构。 */
export const readStrict = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { const err = new Error(`CORRUPT_OR_MISSING:${path.basename(f)}`); err.code = 'CORRUPT'; throw err; } };
const classify = (merchant, rules) => { const m = String(merchant); if (rules[m]) return rules[m]; for (const [name, re] of CATEGORIES) if (re.test(m)) return name; return '其他'; };

/** 自然语言 → 模板：看板/笔记优先，其余沿用记账默认（调用方决定是否落到 ledger）。 */
export const routeTemplate = (text) => { const t = String(text ?? ''); if (/看板|待办|任务管理|kanban|todo/i.test(t)) return 'kanban'; if (/笔记|知识库|备忘|notes|wiki/i.test(t)) return 'notes'; if (/记账|账本|开销|收支|预算/.test(t)) return 'ledger'; return null; };
export const emptyData = (tpl) => (tpl === 'kanban' ? { cards: [] } : tpl === 'notes' ? { notes: [] } : { entries: [], categoryRules: {}, importedHashes: [] });
const COLS = ['todo', 'doing', 'done']; const MAX_ITEMS = 5000; const txt = (v, n) => String(v ?? '').trim().slice(0, n);
const newId = (k) => `${k}${crypto.randomBytes(5).toString('hex')}`;
const kanbanView = (ud) => ({ cards: ud.cards, count: ud.cards.length, columns: Object.fromEntries(COLS.map((c) => [c, ud.cards.filter((x) => x.column === c).length])) });
/** 任务看板：createCard / editCard / moveCard(todo→doing→done) / list；坏数据结构拒绝写入。 */
function kanbanOp(ud, a, save) {
  const op = String(a.op ?? 'list'); const find = () => ud.cards.find((c) => c.id === String(a.cardId ?? ''));
  if (op === 'list') return { ok: true, ...kanbanView(ud) };
  if (op === 'createCard') { const title = txt(a.title, 80); if (!title) return fail('EMPTY_TITLE'); if (ud.cards.length >= MAX_ITEMS) return fail('TOO_MANY_CARDS'); const card = { id: newId('k'), title, note: txt(a.note, 500), column: 'todo', createdAt: new Date().toISOString() }; ud.cards.push(card); save(); return { ok: true, card, ...kanbanView(ud) }; }
  if (op === 'editCard') { const c = find(); if (!c) return fail('CARD_NOT_FOUND', 404); if (a.title !== undefined) { const t = txt(a.title, 80); if (!t) return fail('EMPTY_TITLE'); c.title = t; } if (a.note !== undefined) c.note = txt(a.note, 500); save(); return { ok: true, card: c, ...kanbanView(ud) }; }
  if (op === 'moveCard') { const c = find(); if (!c) return fail('CARD_NOT_FOUND', 404); const to = String(a.to ?? ''); if (!COLS.includes(to)) return fail('INVALID_COLUMN', 400, { supported: COLS }); c.column = to; if (to === 'done') c.doneAt = new Date().toISOString(); else delete c.doneAt; save(); return { ok: true, card: c, ...kanbanView(ud) }; }
  return fail('UNKNOWN_OP', 400, { supported: ['list', 'createCard', 'editCard', 'moveCard'] });
}
/** 个人笔记知识库：createNote / editNote / tagNote / searchNotes(全文，标题+正文+标签) / list。 */
function notesOp(ud, a, save) {
  const op = String(a.op ?? 'list'); const find = () => ud.notes.find((n) => n.id === String(a.noteId ?? '')); const view = () => ({ notes: ud.notes, count: ud.notes.length });
  if (op === 'list') return { ok: true, ...view() };
  if (op === 'createNote') { const title = txt(a.title, 80); if (!title) return fail('EMPTY_TITLE'); if (ud.notes.length >= MAX_ITEMS) return fail('TOO_MANY_NOTES'); const now = new Date().toISOString(); const note = { id: newId('n'), title, body: txt(a.body, 20000), tags: [], createdAt: now, updatedAt: now }; ud.notes.push(note); save(); return { ok: true, note, ...view() }; }
  if (op === 'editNote') { const n = find(); if (!n) return fail('NOTE_NOT_FOUND', 404); if (a.title !== undefined) { const t = txt(a.title, 80); if (!t) return fail('EMPTY_TITLE'); n.title = t; } if (a.body !== undefined) n.body = txt(a.body, 20000); n.updatedAt = new Date().toISOString(); save(); return { ok: true, note: n, ...view() }; }
  if (op === 'tagNote') { const n = find(); if (!n) return fail('NOTE_NOT_FOUND', 404); const tags = (Array.isArray(a.tags) ? a.tags : [a.tag]).map((t) => txt(t, 20)).filter(Boolean); if (!tags.length) return fail('EMPTY_TAG'); n.tags = [...new Set([...n.tags, ...tags])].slice(0, 30); n.updatedAt = new Date().toISOString(); save(); return { ok: true, note: n, ...view() }; }
  if (op === 'searchNotes') { const q = txt(a.query, 80).toLowerCase(); if (!q) return fail('EMPTY_QUERY'); const hits = ud.notes.filter((n) => [n.title, n.body, ...n.tags].join('\u0000').toLowerCase().includes(q)); return { ok: true, query: q, hits, count: hits.length }; }
  return fail('UNKNOWN_OP', 400, { supported: ['list', 'createNote', 'editNote', 'tagNote', 'searchNotes'] });
}

export function initProject(dir, spec) {
  const p = P(dir); fs.mkdirSync(p.snaps, { recursive: true });
  const tpl = ['kanban', 'notes'].includes(spec.appType) ? spec.appType : 'ledger'; writeJsonAtomic(p.cfg, defaultConfig(spec.title, tpl)); writeJsonAtomic(p.data, emptyData(tpl)); writeJsonAtomic(p.stack, []);
}

function makeEntry(src, rules) {
  let amount = Number(String(src.amount ?? '').replace(/[¥￥,\s]/g, '')); if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 1e9) return null;
  const refund = src.type === 'refund' || /退款|收入|refund/i.test(String(src.type ?? '')) || amount < 0; amount = money(refund ? -Math.abs(amount) : Math.abs(amount));
  const merchant = String(src.merchant ?? src.note ?? '').trim().slice(0, 60) || '未命名'; const given = String(src.category ?? '').trim().slice(0, 10);
  if (given) rules[merchant] = given;
  const d = String(src.date ?? '').trim().replace(/\//g, '-'); const date = /^\d{4}-\d{1,2}-\d{1,2}/.test(d) ? d.slice(0, 10).replace(/-(\d)(?=-|$)/g, '-0$1') : today();
  return { id: `e${crypto.randomBytes(5).toString('hex')}`, date, merchant, amount, type: refund ? 'refund' : 'expense', category: classify(merchant, rules) };
}
function summarize(ud, cfg) {
  const month = today().slice(0, 7); const byCategory = {}; let monthTotal = 0; let allTimeTotal = 0;
  for (const e of ud.entries) { allTimeTotal += e.amount; if (String(e.date).startsWith(month)) { monthTotal += e.amount; byCategory[e.category] = money((byCategory[e.category] ?? 0) + e.amount); } }
  return { entries: ud.entries, count: ud.entries.length, month, monthTotal: money(monthTotal), allTimeTotal: money(allTimeTotal), budget: cfg.monthlyBudget, overBudget: money(monthTotal) > cfg.monthlyBudget, byCategory };
}
/** 账目读写：add / delete / list / import_csv / set_budget。写入前必须能严格读出现有数据，否则拒绝（不覆盖损坏账本）。 */
export function dataOp(dir, a = {}) {
  const p = P(dir); let ud; let cfg;
  try { ud = readStrict(p.data); cfg = readStrict(p.cfg); } catch (e) { return fail('CORRUPT_USER_DATA', 500, { detail: e.message }); }
  const tpl = cfg.template ?? 'ledger'; const save0 = () => writeJsonAtomic(p.data, ud);
  if (tpl === 'kanban') return Array.isArray(ud.cards) ? kanbanOp(ud, a, save0) : fail('CORRUPT_USER_DATA', 500);
  if (tpl === 'notes') return Array.isArray(ud.notes) ? notesOp(ud, a, save0) : fail('CORRUPT_USER_DATA', 500);
  if (!Array.isArray(ud.entries) || !Array.isArray(ud.importedHashes) || typeof ud.categoryRules !== 'object' || !ud.categoryRules) return fail('CORRUPT_USER_DATA', 500);
  const save = () => writeJsonAtomic(p.data, ud); const op = String(a.op ?? 'list');
  if (op === 'list') return { ok: true, ...summarize(ud, cfg) };
  if (op === 'add') {
    const src = a.entry && typeof a.entry === 'object' ? a.entry : {}; const e = makeEntry(src, ud.categoryRules); if (!e) return fail('INVALID_AMOUNT');
    if (ud.entries.length >= MAX_ENTRIES) return fail('TOO_MANY_ENTRIES'); ud.entries.push(e); save(); return { ok: true, added: e, ...summarize(ud, cfg) };
  }
  if (op === 'delete') { const n = ud.entries.length; ud.entries = ud.entries.filter((e) => e.id !== String(a.entryId ?? '')); if (ud.entries.length === n) return fail('ENTRY_NOT_FOUND', 404); save(); return { ok: true, ...summarize(ud, cfg) }; }
  if (op === 'import_csv') {
    const seen = new Set(ud.importedHashes); let imported = 0; let skippedDuplicates = 0; let invalid = 0;
    for (const raw of String(a.csvText ?? '').split(/\r?\n/)) {
      const line = raw.trim(); if (!line) continue; const c = line.split(',').map((x) => x.trim().replace(/^"|"$/g, '')); if (c[0] === '日期' || /^date$/i.test(c[0])) continue;
      const e = makeEntry({ date: c[0], merchant: c[1], amount: c[2], type: c[3] }, {}); if (!e) { invalid += 1; continue; }
      e.category = classify(e.merchant, ud.categoryRules); const h = sha256(`${e.date}|${e.merchant}|${e.amount}|${c[3] ?? ''}`);
      if (seen.has(h)) { skippedDuplicates += 1; continue; }
      if (ud.entries.length >= MAX_ENTRIES) { invalid += 1; continue; }
      seen.add(h); ud.importedHashes.push(h); ud.entries.push(e); imported += 1;
    }
    ud.importedHashes = ud.importedHashes.slice(-MAX_HASHES); if (imported) save(); return { ok: true, imported, skippedDuplicates, invalid, ...summarize(ud, cfg) };
  }
  if (op === 'set_budget') { const b = Number(a.budget); if (!Number.isFinite(b) || b <= 0 || b > 1e9) return fail('INVALID_BUDGET'); cfg.monthlyBudget = b; writeJsonAtomic(p.cfg, cfg); return { ok: true, ...summarize(ud, cfg) }; }
  return fail('UNKNOWN_OP', 400, { supported: ['list', 'add', 'delete', 'import_csv', 'set_budget'] });
}

/** 把一句人话拆成对配置的修改；一句话里可以同时说多件事。 */
const REVISIONS = [
  [/字(?:大一点|大点|放大|调大)/, (c) => { c.fontSize = Math.min(28, c.fontSize + 2); return `字号 → ${c.fontSize}`; }], [/字(?:小一点|小点|缩小|调小)/, (c) => { c.fontSize = Math.max(11, c.fontSize - 2); return `字号 → ${c.fontSize}`; }],
  [/饼图/, (c) => { c.chartType = 'pie'; return '图表 → 饼图'; }], [/柱状图|柱形图/, (c) => { c.chartType = 'bar'; return '图表 → 柱状图'; }],
  [/超支变红/, (c) => { c.overBudgetColor = '#dc2626'; return '超支颜色 → 红'; }], [/超支变橙/, (c) => { c.overBudgetColor = '#ea580c'; return '超支颜色 → 橙'; }],
  [/暖色主题/, (c) => { c.theme = 'warm'; return '主题 → 暖色'; }], [/亮色主题/, (c) => { c.theme = 'light'; return '主题 → 亮色'; }],
];
export function parseRevision(instruction, cfg) {
  const text = String(instruction ?? '').slice(0, 200); const next = { ...cfg }; const changes = [];
  for (const [re, fn] of REVISIONS) if (re.test(text)) changes.push(fn(next));
  const b = /预算改成\s*(\d+(?:\.\d+)?)/.exec(text); if (b && Number(b[1]) > 0 && Number(b[1]) <= 1e9) { next.monthlyBudget = Number(b[1]); changes.push(`月预算 → ${next.monthlyBudget}`); }
  const t = /标题改成\s*([^，。,;；\n]{1,40})/.exec(text); if (t && t[1].trim()) { next.title = t[1].trim(); changes.push(`标题 → ${next.title}`); }
  return { next, changes };
}
export const undoDepthOf = (dir) => { try { const s = readStrict(P(dir).stack); return Array.isArray(s) ? s.length : 0; } catch { return 0; } };

/** 改界面：先存 64 位 SHA-256 快照入持久化撤销栈，再原子写新配置，最后独立核对 user_data.json 的 SHA 未变（变了就回滚）。 */
export function reviseDir(dir, instruction) {
  const p = P(dir); let cfg; let stack;
  try { cfg = readStrict(p.cfg); stack = readStrict(p.stack); readStrict(p.data); } catch (e) { return fail('CORRUPT_PROJECT_FILE', 500, { detail: e.message }); }
  const { next, changes } = parseRevision(instruction, cfg);
  if (!changes.length) return fail('UNRECOGNIZED_REVISION', 400, { supported: SUPPORTED });
  const before = fileSha(p.cfg); const dataBefore = fileSha(p.data); const snapFile = `snap_${Date.now().toString(36)}_${before.slice(0, 8)}.json`;
  writeJsonAtomic(path.join(p.snaps, snapFile), { config: cfg, sha256: before });
  next.version = Number(cfg.version ?? 1) + 1; writeJsonAtomic(p.cfg, next);
  if (fileSha(p.data) !== dataBefore) { writeJsonAtomic(p.cfg, cfg); return fail('USER_DATA_CHANGED_ROLLED_BACK', 500); }
  stack.push({ file: snapFile, sha256: before, at: new Date().toISOString(), changes }); const kept = stack.slice(-MAX_UNDO); writeJsonAtomic(p.stack, kept);
  return { ok: true, changes, config: next, configSha256Before: before, configSha256After: fileSha(p.cfg), userDataUntouched: true, undoDepth: kept.length };
}
export function undoDir(dir) {
  const p = P(dir); let stack;
  try { stack = readStrict(p.stack); readStrict(p.data); } catch (e) { return fail('CORRUPT_PROJECT_FILE', 500, { detail: e.message }); }
  if (!Array.isArray(stack) || !stack.length) return fail('NOTHING_TO_UNDO', 400);
  const top = stack[stack.length - 1]; const snap = readStrictSafe(path.join(p.snaps, String(top.file).replace(/[^\w.-]/g, '')));
  if (!snap) return fail('SNAPSHOT_MISSING', 500); const dataBefore = fileSha(p.data); const shaBefore = fileSha(p.cfg);
  writeJsonAtomic(p.cfg, snap.config); const restored = fileSha(p.cfg);
  if (restored !== top.sha256) { return fail('SNAPSHOT_SHA_MISMATCH', 500, { expected: top.sha256, actual: restored }); }
  writeJsonAtomic(p.stack, stack.slice(0, -1));
  return { ok: true, config: snap.config, configSha256Before: shaBefore, configSha256After: restored, restoredExactSha256: restored === top.sha256, userDataUntouched: fileSha(p.data) === dataBefore, undoDepth: stack.length - 1 };
}
export function readStrictSafe(f) { try { return readStrict(f); } catch { return null; } }
