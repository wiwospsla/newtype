// cage-app/wish_amplifier_engine.mjs — 许愿式编程放大器：一句话愿望 → 放大补漏 → 真实落盘独立账本应用 → 隔离验收 → 一句话改界面 → 一键撤销（零外部依赖）
// 目录：<dataDir>/wishes/<wishId>/ { meta.json, app_config.json（界面配置）, user_data.json（用户数据，与配置物理分离）, snapshots/undo_stack.json + 快照 }
// 诚实边界：只有「账本/清单」两类应用；银行直连、多人共享、云备份未实现，会在 pendingFeatures 里如实列出。损坏的 user_data.json 一律拒绝写入，绝不静默覆盖。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeJsonAtomic, noteFault } from '../core/safe_io.mjs';

const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
const fileSha = (f) => sha256(fs.readFileSync(f));
const ID_RE = /^w[a-z0-9]{6,24}$/; const MAX_UNDO = 50; const MAX_ENTRIES = 20000; const MAX_HASHES = 50000;
const SUPPORTED = ['字大一点', '字小一点', '换成饼图', '换成柱状图', '超支变红', '超支变橙', '暖色主题', '亮色主题', '预算改成 5000', '标题改成 XX'];
const CATEGORIES = [['餐饮', /餐|饭|面|咖啡|奶茶|外卖|美团|饿了么|麦当劳|肯德基|火锅|早点/], ['交通', /地铁|公交|滴滴|打车|高铁|加油|停车|出行/], ['购物', /淘宝|京东|拼多多|超市|商场|购物|天猫/], ['居住', /房租|水电|物业|燃气|宽带|租金/]];
const fail = (error, status = 400, extra = {}) => ({ ok: false, error, status, ...extra });
const today = () => new Date().toISOString().slice(0, 10);
const money = (n) => Math.round(n * 100) / 100;

/** 愿望放大：把一句模糊的话补成人话需求，并主动补上小白没想到的隐性坑；已跑通与待补功能如实分开。 */
export function amplifyWish(wish) {
  const text = String(wish ?? '').trim().slice(0, 500);
  const ledger = /账|花钱|支出|预算|收支|开销|理财|消费/.test(text); const appType = ledger ? 'ledger' : 'tracker';
  const title = ledger ? '我的私人智能账本' : '我的清单与记录';
  const common = ['代码版本与用户数据严格物理分离：改界面只动 app_config.json，绝不碰 user_data.json', '每次改界面前自动做 64 位 SHA-256 备份，刷新或重启后仍可一键撤销', '所有数据原子落盘，重启不丢'];
  const ledgerOnly = ['微信/支付宝账单重复导入自动去重（按每行 SHA-256 指纹）', '退款自动抵扣支出（负数金额或「退款」类型）', '按商户自动分类并记住你的手动分类', '默认月预算 3000 元，可随时改，超支红色提醒'];
  const autoFilledSafeguards = ledger ? [...ledgerOnly, ...common] : ['重复记录自动去重（按每行 SHA-256 指纹）', ...common];
  const pendingFeatures = ledger ? ['银行卡/支付平台直连自动同步（未实现，目前靠粘贴 CSV）', '多人共享与云端备份（未实现，仅本机落盘）', '按月份切换与年度报表（未实现，目前只看当月）'] : ['清单专属字段（未实现，目前沿用账目结构，金额栏当数量）', '多人共享与云端备份（未实现，仅本机落盘）'];
  return { appType, title, plainSummary: ledger ? '一个只存在你本机的私人账本：记一笔、导入微信/支付宝账单、看柱状图或饼图、超预算会变红，一句话就能改界面。' : '一个只存在你本机的清单与记录小程序：随手记、看统计图、一句话改界面。', autoFilledSafeguards, defaults: { monthlyBudget: 3000, chartType: 'bar', fontSize: 15, theme: 'light' }, pendingFeatures, originalWish: text };
}

const defaultConfig = (title) => ({ title, fontSize: 15, chartType: 'bar', overBudgetColor: '#dc2626', theme: 'light', monthlyBudget: 3000, version: 1 });
const P = (dir) => ({ cfg: path.join(dir, 'app_config.json'), data: path.join(dir, 'user_data.json'), meta: path.join(dir, 'meta.json'), snaps: path.join(dir, 'snapshots'), stack: path.join(dir, 'snapshots', 'undo_stack.json') });
/** 严格读取：缺文件或坏 JSON 都抛错（不给空兜底），写入口因此不会把损坏账本覆盖成空结构。 */
const readStrict = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { const err = new Error(`CORRUPT_OR_MISSING:${path.basename(f)}`); err.code = 'CORRUPT'; throw err; } };
const classify = (merchant, rules) => { const m = String(merchant); if (rules[m]) return rules[m]; for (const [name, re] of CATEGORIES) if (re.test(m)) return name; return '其他'; };

function initProject(dir, spec) {
  const p = P(dir); fs.mkdirSync(p.snaps, { recursive: true });
  writeJsonAtomic(p.cfg, defaultConfig(spec.title)); writeJsonAtomic(p.data, { entries: [], categoryRules: {}, importedHashes: [] }); writeJsonAtomic(p.stack, []);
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
function dataOp(dir, a = {}) {
  const p = P(dir); let ud; let cfg;
  try { ud = readStrict(p.data); cfg = readStrict(p.cfg); } catch (e) { return fail('CORRUPT_USER_DATA', 500, { detail: e.message }); }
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
const undoDepthOf = (dir) => { try { const s = readStrict(P(dir).stack); return Array.isArray(s) ? s.length : 0; } catch { return 0; } };

/** 改界面：先存 64 位 SHA-256 快照入持久化撤销栈，再原子写新配置，最后独立核对 user_data.json 的 SHA 未变（变了就回滚）。 */
function reviseDir(dir, instruction) {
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
function undoDir(dir) {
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
function readStrictSafe(f) { try { return readStrict(f); } catch { return null; } }

/** 自动隔离验收：在临时沙箱里真跑 4 项（不碰用户真实数据），沙箱用完即删。 */
function verifyProject(realDir, spec) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wish-verify-')); const checks = []; const rec = (name, ok, detail) => checks.push({ name, ok: ok === true, detail: String(detail).slice(0, 200) });
  try {
    initProject(tmp, spec); const day = today();
    const added = dataOp(tmp, { op: 'add', entry: { amount: 25.5, merchant: '验收咖啡', date: day } }); const listed = dataOp(tmp, { op: 'list' });
    rec('记账写入与读回一致', added.ok && listed.entries.length === 1 && listed.entries[0].amount === 25.5 && listed.entries[0].category === '餐饮', `读回 ${listed.entries?.length} 笔`);
    const csv = `日期,商户,金额,类型\n${day},验收地铁,3,支出\n${day},验收地铁,3,支出`; const i1 = dataOp(tmp, { op: 'import_csv', csvText: csv }); const i2 = dataOp(tmp, { op: 'import_csv', csvText: csv });
    rec('重复账单导入去重生效', i1.imported === 1 && i1.skippedDuplicates === 1 && i2.imported === 0 && i2.skippedDuplicates === 2, `首次 ${i1.imported}/${i1.skippedDuplicates}，二次 ${i2.imported}/${i2.skippedDuplicates}`);
    dataOp(tmp, { op: 'set_budget', budget: 20 }); const over = dataOp(tmp, { op: 'list' }); dataOp(tmp, { op: 'add', entry: { amount: 10, merchant: '验收退款', type: 'refund', date: day } }); const back = dataOp(tmp, { op: 'list' });
    rec('超支预警计算准确', over.monthTotal === 28.5 && over.overBudget === true && back.monthTotal === 18.5 && back.overBudget === false, `超支时 ${over.monthTotal}，退款后 ${back.monthTotal}`);
    const cfg0 = fileSha(P(tmp).cfg); const data0 = fileSha(P(tmp).data); const rv = reviseDir(tmp, '字大一点、换成饼图'); const un = undoDir(tmp);
    rec('改界面后撤销恢复原 SHA-256 且用户数据零丢失', rv.ok && un.ok && fileSha(P(tmp).cfg) === cfg0 && fileSha(P(tmp).data) === data0 && rv.userDataUntouched && un.userDataUntouched, `配置 ${cfg0.slice(0, 12)}… 还原=${fileSha(P(tmp).cfg) === cfg0}`);
  } catch (e) { rec('验收过程无异常', false, e?.message ?? e); } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { noteFault('wish.verify.cleanup', e, null); } }
  return { passed: checks.length === 4 && checks.every((c) => c.ok), checks, configSha256: fileSha(P(realDir).cfg), verifiedAt: new Date().toISOString() };
}

export function createWishAmplifier({ dataDir, collector = null } = {}) {
  const root = path.join(path.resolve(dataDir ?? '.'), 'wishes');
  const note = (name, r) => { try { collector?.record?.({ source: 'wish_amplifier', kind: 'route', name, status: r?.ok === false ? 'bad' : 'ok', output: { ok: r?.ok ?? null, error: r?.error ?? null } }); } catch (e) { noteFault('wish.collector', e, null); } return r; };
  const dirOf = (id) => { const w = String(id ?? ''); if (!ID_RE.test(w)) return null; const d = path.join(root, w); return fs.existsSync(path.join(d, 'meta.json')) ? d : null; };
  const withDir = (id, fn) => { const d = dirOf(id); if (!d) return fail('WISH_NOT_FOUND', 404, { wishId: String(id ?? '').slice(0, 40) }); try { return fn(d); } catch (e) { noteFault('wish.op', e, null); return fail('WISH_OP_FAILED', 500, { detail: String(e?.message ?? e).slice(0, 120) }); } };
  const snapshotOf = (d) => { const p = P(d); const meta = readStrict(p.meta); const config = readStrict(p.cfg); return { meta, config, configSha256: fileSha(p.cfg), undoDepth: undoDepthOf(d) }; };

  function createWish({ wish = '' } = {}) {
    const text = String(wish ?? '').trim(); if (!text) return note('createWish', fail('EMPTY_WISH', 400));
    try {
      const spec = amplifyWish(text); const wishId = `w${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`; const dir = path.join(root, wishId); const at = () => new Date().toISOString();
      const steps = []; const step = (id, name, detail) => steps.push({ id, name, status: 'done', at: at(), detail });
      step(1, '听懂你的愿望', spec.appType === 'ledger' ? '识别为私人智能账本' : '识别为通用清单与记录'); step(2, '自动补全你没想到的坑', `补了 ${spec.autoFilledSafeguards.length} 项保护`);
      initProject(dir, spec); step(3, '真实创建独立应用', `落盘到 wishes/${wishId}/`); step(4, '界面配置与用户数据物理分离', 'app_config.json 与 user_data.json 是两个文件');
      const proof = verifyProject(dir, spec); steps.push({ id: 5, name: '自动隔离验收', status: proof.passed ? 'done' : 'failed', at: at(), detail: `${proof.checks.filter((c) => c.ok).length}/${proof.checks.length} 项通过` });
      step(6, '可以打开试用', `/wish-preview?id=${wishId}`);
      writeJsonAtomic(P(dir).meta, { wishId, createdAt: at(), appType: spec.appType, title: spec.title, amplifiedSpec: spec, steps, proof });
      const snap = snapshotOf(dir); const humanSummary = `已为你做好「${spec.title}」，自动补了 ${spec.autoFilledSafeguards.length} 项你没想到的保护；隔离验收 ${proof.passed ? '全部通过' : '有未通过项，详见证明'}。还没做的：${spec.pendingFeatures.join('；')}。`;
      return note('createWish', { ok: true, wishId, previewUrl: `/wish-preview?id=${wishId}`, proofUrl: `/api/wish/proof?id=${wishId}`, amplifiedSpec: spec, steps, config: snap.config, proof, humanSummary });
    } catch (e) { noteFault('wish.create', e, null); return note('createWish', fail('WISH_CREATE_FAILED', 500, { detail: String(e?.message ?? e).slice(0, 120) })); }
  }
  const getWish = (wishId) => withDir(wishId, (d) => { const s = snapshotOf(d); const m = s.meta; return { ok: true, wishId: m.wishId, appType: m.appType, title: s.config.title, amplifiedSpec: m.amplifiedSpec, steps: m.steps, proof: m.proof, config: s.config, configSha256: s.configSha256, undoDepth: s.undoDepth, previewUrl: `/wish-preview?id=${m.wishId}` }; });
  function listWishes() {
    let names = []; try { names = fs.readdirSync(root).filter((n) => ID_RE.test(n)); } catch { names = []; }
    const wishes = names.map((n) => readStrictSafe(path.join(root, n, 'meta.json'))).filter(Boolean).map((m) => ({ wishId: m.wishId, title: m.title, appType: m.appType, createdAt: m.createdAt, passed: m.proof?.passed === true })).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 200);
    return { ok: true, wishes };
  }
  const reviseWish = (wishId, { instruction = '' } = {}) => note('reviseWish', withDir(wishId, (d) => { const r = reviseDir(d, instruction); return r.ok ? { ...r, wishId } : r; }));
  const undoWish = (wishId) => note('undoWish', withDir(wishId, (d) => { const r = undoDir(d); return r.ok ? { ...r, wishId } : r; }));
  const operateWishData = (wishId, args = {}) => note(`data:${String(args?.op ?? 'list')}`, withDir(wishId, (d) => { const r = dataOp(d, args ?? {}); return r.ok ? { ...r, wishId } : r; }));
  /** 本愿望专属汇报：只读本愿望自己的文件，不引用任何其他任务。 */
  function buildWishReportTxt(wishId) {
    const w = getWish(wishId); if (!w.ok) return `愿望汇报\n找不到这个愿望（${String(wishId ?? '').slice(0, 40)}），没有可汇报的内容。\n`;
    const d = dirOf(wishId); const ud = dataOp(d, { op: 'list' }); const sp = w.amplifiedSpec; const pr = w.proof; const L = [];
    L.push(`愿望汇报：${w.title}`, `愿望编号：${w.wishId}`, `你的原话：${sp.originalWish}`, '', '【一、做到哪一步了】'); w.steps.forEach((s) => L.push(`${s.id}. ${s.name}：${s.status === 'done' ? '已完成' : '未通过'}（${s.detail}）`));
    L.push('', '【二、我替你补上的坑】'); sp.autoFilledSafeguards.forEach((x, i) => L.push(`${i + 1}. ${x}`));
    L.push('', '【三、验收证据（在隔离沙箱里真跑的）】'); pr.checks.forEach((c) => L.push(`- ${c.ok ? '通过' : '未通过'}：${c.name}（${c.detail}）`)); L.push(`- 当前界面配置 SHA-256（64 位）：${w.configSha256}`, `- 验收时间：${pr.verifiedAt}`);
    L.push('', '【四、还没做的（不瞒报）】'); sp.pendingFeatures.forEach((x, i) => L.push(`${i + 1}. ${x}`));
    L.push('', '【五、现在的账本与撤销】', `- 已记 ${ud.ok ? ud.count : '未知'} 笔，本月合计 ${ud.ok ? ud.monthTotal : '未知'} 元，月预算 ${w.config.monthlyBudget} 元，${ud.ok && ud.overBudget ? '已超支' : '未超支'}`, `- 可撤销界面修改的步数：${w.undoDepth}（刷新或重启后依然有效，撤销不会动你的账本数据）`);
    return `${L.join('\n')}\n`;
  }
  return { createWish, getWish, listWishes, reviseWish, undoWish, operateWishData, buildWishReportTxt };
}
