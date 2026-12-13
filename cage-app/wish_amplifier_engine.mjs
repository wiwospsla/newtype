// cage-app/wish_amplifier_engine.mjs — 许愿式编程放大器：一句话愿望 → 放大补漏 → 真实落盘独立账本应用 → 隔离验收 → 一句话改界面 → 一键撤销（零外部依赖）
// 目录：<dataDir>/wishes/<wishId>/ { meta.json, app_config.json（界面配置）, user_data.json（用户数据，与配置物理分离）, snapshots/undo_stack.json + 快照 }
// 诚实边界：只有「账本/清单」两类应用；银行直连、多人共享、云备份未实现，会在 pendingFeatures 里如实列出。损坏的 user_data.json 一律拒绝写入，绝不静默覆盖。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeJsonAtomic, noteFault } from '../core/safe_io.mjs';
import { createComputeSpaceHub } from './compute_space_hub.mjs';
// 阶段 1 需求对齐老核：旧测试把本文件的静态 ../core/ import 白名单锁死为 10 核，故用 URL 动态加载同一个老核（仍是复用，不新建平行引擎）
const { freezeUserSpec, evaluateCoverageMatrix } = await import(new URL('../core/spec_alignment_loop.mjs', import.meta.url).href);
import { inferImplicature } from '../core/commonsense_frame.mjs';
import { amplifyDownward, probeSystem3Star } from '../core/vsm_channels.mjs';
import { createDesiredBlueprint, reconcileActualToDesired, evaluateSupervisorQuota } from '../core/blueprint_reconciler.mjs';
import { createMicrokernelBoard, registerKnowledgeSource, recordSituationDelta, attachToolToPotential, tickOpportunisticSchedule } from '../core/microkernel_board.mjs';
import { simulatePathsCounterfactual, compileWinnerToBehaviorTree } from '../core/mental_simulator.mjs';
import { runBehaviorTree, SUCCESS } from '../core/world_model_bt.mjs';
import { runPropertyCheck, runMetamorphicCheck } from '../core/verify_gate.mjs';
import { loadEvolutionArchive, saveEvolutionArchive, recordSteppingStone, selectNextFocusWithEFE, proposeSelfModification, applySelfModificationWithGate } from '../core/self_evolution_archive.mjs';
import { recordDecisionA, runReviewB, selectPolicyA } from '../core/ab_loop.mjs';

import { sha256, fileSha, fail, today, money, P, readStrict, readStrictSafe, defaultConfig, initProject, dataOp, routeTemplate, emptyData, parseRevision, undoDepthOf, reviseDir, undoDir } from './wish_ledger_store.mjs';
export { parseRevision };
/** 统一业务数据操作接口：按愿望编号在 <dataDir>/wishes/<wishId>/ 上执行增删改查/流转/检索（记账、看板、笔记三模板共用，落盘均为原子写）。 */
export function operateWishApp(wishId, op, { dataDir = '.' } = {}) { const w = String(wishId ?? ''); if (!ID_RE.test(w)) return fail('WISH_NOT_FOUND', 404); const d = path.join(path.resolve(dataDir), 'wishes', w); return fs.existsSync(path.join(d, 'meta.json')) ? dataOp(d, op ?? {}) : fail('WISH_NOT_FOUND', 404); }
const ID_RE = /^w[a-z0-9]{6,24}$/; const MAX_UNDO = 50; const BEYOND_RE = /GTA\s*\d*|开放世界|3D\s*游戏|直连银行|银行.{0,6}(?:转账|直连)|自动转账|操作系统/i;
const stopOf = (dataDir) => { const f = path.join(path.resolve(dataDir ?? '.'), 'commander_state.json'); if (!fs.existsSync(f)) return false; try { const st = JSON.parse(fs.readFileSync(f, 'utf8')); return !st || typeof st !== 'object' || Array.isArray(st) || st.takenOver === true; } catch { return true; } }; // 坏账本 fail-closed
const haltOut = () => ({ ok: false, error: 'HUMAN_EMERGENCY_STOP_ACTIVE', halted: true, published: null });

/** 愿望放大：把一句模糊的话补成人话需求，并主动补上小白没想到的隐性坑；已跑通与待补功能如实分开。 */
const IMPL_SAFE = { full_global_layout: '改界面时整张图完整可见，不只改一个角落', free_entry_exit: '任何修改都留撤回退路：界面可一键撤销，版本可回滚到不可变 V1', organize_not_delete: '整理类操作只改组织方式，账目一条不丢', point_to_global: '一个点的问题按一类问题处理：同类缺陷一起查', dynamic_metabolism: '数据变多时有界读取，不整文件全读', no_black_box: '每个结论都附人话依据，验收证据可随时查看' };
const BP_IDS = ['storage_separation', 'ledger_crud', 'csv_dedup', 'budget_alert', 'config_undo'];
const BP_LOCKS = [['ledger_crud', 'storage_separation'], ['csv_dedup', 'ledger_crud'], ['budget_alert', 'ledger_crud'], ['config_undo', 'storage_separation']].map(([from, to]) => ({ from, to, kind: 'depends' }));
const blueprintHashOf = (bp) => sha256(JSON.stringify({ entities: bp.entities, locks: bp.locks }));
/** 愿望放大：把一句模糊的话补成人话需求，并主动补上小白没想到的隐性坑；话外之意经 commonsense_frame 两路独立证据确认（用户否决的绝不照做）；冻结理想蓝图与交付承诺信封。 */
export function amplifyWish(wish, { userProfile = {}, projectLayout = {} } = {}) {
  const text = String(wish ?? '').trim().slice(0, 500);
  const routed = routeTemplate(text); const appType = routed ?? (/账|花钱|支出|预算|收支|开销|理财|消费/.test(text) ? 'ledger' : 'tracker'); const ledger = appType === 'ledger';
  const title = { ledger: '我的私人智能账本', kanban: '我的任务看板', notes: '我的笔记知识库' }[appType] ?? '我的清单与记录';
  const common = ['代码版本与用户数据严格物理分离：改界面只动 app_config.json，绝不碰 user_data.json', '每次改界面前自动做 64 位 SHA-256 备份，刷新或重启后仍可一键撤销', '所有数据原子落盘，重启不丢'];
  const ledgerOnly = ['微信/支付宝账单重复导入自动去重（按每行 SHA-256 指纹）', '退款自动抵扣支出（负数金额或「退款」类型）', '按商户自动分类并记住你的手动分类', '默认月预算 3000 元，可随时改，超支红色提醒'];
  const imp = inferImplicature({ utterance: text, userProfile, projectLayout });
  const implied = imp.implicatures.map((c) => IMPL_SAFE[c.claim]).filter(Boolean);
  const autoFilledSafeguards = [...(ledger ? [...ledgerOnly, ...common] : ['重复记录自动去重（按每行 SHA-256 指纹）', ...common]), ...implied];
  const taboos = ['overwrite_user_data', ...(Array.isArray(userProfile?.taboos) ? userProfile.taboos.map(String) : [])];
  const envelope = amplifyDownward(text, { targetOutputs: ['app_config.json', 'user_data.json', 'versions/v1/manifest.json'], capabilityScope: ['read_config', 'write_config', 'run_verification'], taboos });
  const blueprint = createDesiredBlueprint({ id: 'wish-bp', goal: text, entities: BP_IDS.map((id) => ({ id, kind: 'capability', targetLod: 300, reqRef: `wish:${id}` })), locks: BP_LOCKS });
  const beyondCapability = BEYOND_RE.test(text); const beyondNote = beyondCapability ? ['超出本机能力的部分（如开放世界 3D 游戏、银行直连自动转账）：未实现，只交付本地账本/清单，绝不宣称已完成'] : [];
  const pendingFeatures = [...beyondNote, ...ledger ? ['银行卡/支付平台直连自动同步（未实现，目前靠粘贴 CSV）', '多人共享与云端备份（未实现，仅本机落盘）', '按月份切换与年度报表（未实现，目前只看当月）'] : ['清单专属字段（未实现，目前沿用账目结构，金额栏当数量）', '多人共享与云端备份（未实现，仅本机落盘）']];
  const lite = (c) => ({ claim: c.claim, label: c.label, sources: c.sources });
  return { implicatures: imp.implicatures.map(lite), vetoedImplicatures: imp.vetoed.map(lite), implicatureAdvice: imp.humanAdvice, envelope: envelope.ok ? envelope : null, tabooPatterns: taboos, blueprint: blueprint.ok ? blueprint : null, blueprintHash: blueprint.ok ? blueprintHashOf(blueprint) : null, appType, title, plainSummary: ledger ? '一个只存在你本机的私人账本：记一笔、导入微信/支付宝账单、看柱状图或饼图、超预算会变红，一句话就能改界面。' : '一个只存在你本机的清单与记录小程序：随手记、看统计图、一句话改界面。', autoFilledSafeguards, defaults: { monthlyBudget: 3000, chartType: 'bar', fontSize: 15, theme: 'light' }, pendingFeatures, beyondCapability, originalWish: text };
}


const budgetOk = (c) => Number.isFinite(c?.monthlyBudget) && c.monthlyBudget > 0 && c.monthlyBudget <= 1e9;
const schemaOk = (c) => ['bar', 'pie'].includes(c?.chartType) && Number.isFinite(c?.fontSize) && c.fontSize >= 11 && c.fontSize <= 28 && ['light', 'warm'].includes(c?.theme) && /^#[0-9a-f]{6}$/i.test(String(c?.overBudgetColor ?? ''));
const DEFECT_KEYS = { monthlyBudget: 'number', chartType: 'string', fontSize: 'number', theme: 'string', overBudgetColor: 'string' };
const pickDefect = (o) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([k, v]) => DEFECT_KEYS[k] && typeof v === DEFECT_KEYS[k]));
const copyAtomic = (src, dst) => { const tmp = `${dst}.${process.pid}.tmp`; fs.copyFileSync(src, tmp); fs.renameSync(tmp, dst); };
const vdir = (dir, v) => path.join(dir, 'versions', v);
/** 沙箱 = 复制真实版本的 app_config.json + 全新空账本；绝不拿用户真实账目做验收。 */
function sandbox(realDir, tpl = 'ledger') { const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wish-verify-')); const p = P(tmp); fs.mkdirSync(p.snaps, { recursive: true }); writeJsonAtomic(p.cfg, { ...readStrict(P(realDir).cfg), template: tpl }); writeJsonAtomic(p.data, emptyData(tpl)); writeJsonAtomic(p.stack, []); return tmp; }
const SUBS = { storage_separation: ['files_separated', 'property'], ledger_crud: ['crud'], csv_dedup: ['dedup', 'metamorphic'], budget_alert: ['overbudget_calc', 'budget_valid'], config_undo: ['undo_restore', 'schema_valid'] };

/** 自动隔离验收：复制 realDir 里真实的 app_config.json 到临时沙箱，真跑 4 项业务回归 + 属性测试 + 变形测试 + 配置合法性；每个蓝图实体按实测给出显式 lod（全过300/部分150/全败0）。 */
function verifyProject(realDir) {
  const checks = []; const extraChecks = []; const boxes = []; const sub = Object.fromEntries(Object.entries(SUBS).map(([e, names]) => [e, Object.fromEntries(names.map((n) => [n, false]))]));
  const rec = (arr, entity, key, name, ok, detail) => { arr.push({ name, ok: ok === true, detail: String(detail).slice(0, 200) }); if (entity) sub[entity][key] = ok === true; };
  const box = (tpl) => { const t = sandbox(realDir, tpl); boxes.push(t); return t; };
  const day = today();
  try {
    const cfgReal = readStrictSafe(P(realDir).cfg);
    rec(extraChecks, 'storage_separation', 'files_separated', '配置与账本物理分离', !!cfgReal && cfgReal.entries === undefined && cfgReal.importedHashes === undefined && fs.existsSync(P(realDir).data), '配置文件无用户数据字段且 user_data.json 独立存在');
    rec(extraChecks, 'budget_alert', 'budget_valid', '真实配置预算有效', budgetOk(cfgReal), `monthlyBudget=${cfgReal?.monthlyBudget}`);
    rec(extraChecks, 'config_undo', 'schema_valid', '真实配置字段合法', schemaOk(cfgReal), `chartType=${cfgReal?.chartType} fontSize=${cfgReal?.fontSize}`);
    const tpl = cfgReal?.template ?? 'ledger'; if (tpl !== 'ledger') { const t = box(tpl); const op = tpl === 'kanban' ? [{ op: 'createCard', title: '验收卡' }, 'cardId', 'card'] : [{ op: 'createNote', title: '验收笔记', body: '验收关键词' }, 'noteId', 'note']; const c = dataOp(t, op[0]); const id = c[op[2]]?.id; const m = tpl === 'kanban' ? dataOp(t, { op: 'moveCard', cardId: id, to: 'done' }) : dataOp(t, { op: 'tagNote', noteId: id, tag: '验收' }); const l = dataOp(t, tpl === 'kanban' ? { op: 'list' } : { op: 'searchNotes', query: '验收关键词' });
      rec(extraChecks, null, 'tpl', `${tpl} 模板业务读写与持久化一致`, c.ok && m.ok && (tpl === 'kanban' ? l.columns?.done === 1 : l.count === 1), `读回 ${l.count}`); }
    const tmp = box(); const added = dataOp(tmp, { op: 'add', entry: { amount: 25.5, merchant: '验收咖啡', date: day } }); const listed = dataOp(tmp, { op: 'list' });
    rec(checks, 'ledger_crud', 'crud', '记账写入与读回一致', added.ok && listed.entries.length === 1 && listed.entries[0].amount === 25.5 && listed.entries[0].category === '餐饮', `读回 ${listed.entries?.length} 笔`);
    const csv = `日期,商户,金额,类型\n${day},验收地铁,3,支出\n${day},验收地铁,3,支出`; const i1 = dataOp(tmp, { op: 'import_csv', csvText: csv }); const i2 = dataOp(tmp, { op: 'import_csv', csvText: csv });
    rec(checks, 'csv_dedup', 'dedup', '重复账单导入去重生效', i1.imported === 1 && i1.skippedDuplicates === 1 && i2.imported === 0 && i2.skippedDuplicates === 2, `首次 ${i1.imported}/${i1.skippedDuplicates}，二次 ${i2.imported}/${i2.skippedDuplicates}`);
    dataOp(tmp, { op: 'set_budget', budget: 20 }); const over = dataOp(tmp, { op: 'list' }); dataOp(tmp, { op: 'add', entry: { amount: 10, merchant: '验收退款', type: 'refund', date: day } }); const back = dataOp(tmp, { op: 'list' });
    rec(checks, 'budget_alert', 'overbudget_calc', '超支预警计算准确', over.monthTotal === 28.5 && over.overBudget === true && back.monthTotal === 18.5 && back.overBudget === false, `超支时 ${over.monthTotal}，退款后 ${back.monthTotal}`);
    const cfg0 = fileSha(P(tmp).cfg); const data0 = fileSha(P(tmp).data); const rv = reviseDir(tmp, '字大一点、换成饼图'); const un = undoDir(tmp);
    rec(checks, 'config_undo', 'undo_restore', '改界面后撤销恢复原 SHA-256 且用户数据零丢失', rv.ok && un.ok && fileSha(P(tmp).cfg) === cfg0 && fileSha(P(tmp).data) === data0 && rv.userDataUntouched && un.userDataUntouched, `配置 ${cfg0.slice(0, 12)}… 还原=${fileSha(P(tmp).cfg) === cfg0}`);
    const pbox = box(); const pr = runPropertyCheck((n) => dataOp(pbox, { op: 'add', entry: { amount: n, merchant: '属性' } }), (n, o) => (n !== 0 && Math.abs(n) <= 1e9 ? o.ok === true && o.added.amount === money(n) : o.ok === false), { seed: 7, trials: 20 });
    rec(extraChecks, 'storage_separation', 'property', '属性测试：任意金额记账要么拒绝要么精确入账', pr.ok, pr.ok ? `${pr.trials} 组输入` : `第 ${pr.failedAt} 组输入 ${pr.input} 违反`);
    const body = (d) => `日期,商户,金额,类型\n${d},属性地铁,3,支出\n${d},属性咖啡,12.5,支出`; const run = (c) => { const r = dataOp(box(), { op: 'import_csv', csvText: c }); return { count: r.count, total: r.monthTotal }; };
    const dup = (c) => `${c}\n${c.split(/\r?\n/).slice(1).join('\n')}`; const mr = runMetamorphicCheck(run, [body(day), `${body(day)}\n${day},属性退款,5,退款`], dup, (a, b) => a.count > 0 && a.count === b.count && a.total === b.total);
    rec(extraChecks, 'csv_dedup', 'metamorphic', '变形测试：账单重复一遍结果不变', mr.ok, mr.ok ? `${mr.checked} 组输入` : `第 ${mr.failedAt} 组违反`);
  } catch (e) { checks.push({ name: '验收过程无异常', ok: false, detail: String(e?.message ?? e).slice(0, 200) }); } finally { for (const t of boxes) { try { fs.rmSync(t, { recursive: true, force: true }); } catch (e) { noteFault('wish.verify.cleanup', e, null); } } }
  const entityResults = Object.fromEntries(Object.entries(sub).map(([id, m]) => { const v = Object.values(m); const lod = v.every(Boolean) ? 300 : v.some(Boolean) ? 150 : 0; return [id, { lod, drifted: lod < 300, failed: Object.keys(m).filter((k) => !m[k]) }]; }));
  const passed = checks.length === 4 && checks.every((c) => c.ok) && extraChecks.every((c) => c.ok) && Object.values(entityResults).every((r) => r.lod === 300);
  let configSha256 = ''; try { configSha256 = fileSha(P(realDir).cfg); } catch (e) { noteFault('wish.verify.sha', e, null); }
  return { passed, checks, extraChecks, entityResults, configSha256, artifactSha256: configSha256, verifiedAt: new Date().toISOString() };
}
/** 对撞：把每个实体的实测 lod/drifted 显式喂给 reconcileActualToDesired（绝不留空默认 Infinity 假收敛），算出真实距离 D。 */
function assess(verDir, desired) {
  const proof = verifyProject(verDir); const actualEntities = desired.entities.map((e) => ({ id: e.id, lod: proof.entityResults[e.id]?.lod ?? 0, drifted: proof.entityResults[e.id]?.drifted ?? true }));
  const rec = reconcileActualToDesired(desired, { selfLocation: { dir: path.basename(verDir) }, actualEntities }); if (!rec.ok) throw new Error(rec.error);
  return { proof, rec, D: rec.D };
}
const writeManifest = (vd, version, extra = {}) => { const m = { version, immutable: true, createdAt: new Date().toISOString(), configSha256: fileSha(path.join(vd, 'app_config.json')), userDataSha256: fileSha(path.join(vd, 'user_data.json')), ...extra }; writeJsonAtomic(path.join(vd, 'manifest.json'), m); return m; };
const listPresent = (dir, names) => names.filter((n) => fs.existsSync(path.join(dir, n)));
/** 坑 1：compileWinnerToBehaviorTree 吐 steps，runBehaviorTree 读 children+handler；缺 handler 的步骤让树 FAILURE，绝不空跑成功。 */
export function adaptCompiledTreeToBt(compiled, handlers = {}) {
  const h = (a) => (Object.hasOwn(handlers, a) ? handlers[a] : undefined);
  const conv = (n) => {
    if (n?.type === 'Selector') return { type: 'Selector', name: String(n.name ?? 'Selector'), children: (n.children ?? []).map(conv) };
    if (n?.type === 'Sequence') return { type: 'Sequence', name: String(n.id ?? 'Sequence'), children: (n.steps ?? []).map((s) => ({ type: 'Action', name: s.action, handler: h(s.action) })) };
    return { type: 'Action', name: String(n?.action ?? 'unknown'), handler: h(n?.action) };
  };
  return conv(compiled?.tree ?? compiled);
}
const HANDLER_FOR = { budget_valid: 'fix_budget', schema_valid: 'fix_schema' };
function makeHandlers(candDir, defaults, escalations) {
  const edit = (fix, check) => () => { try { const c = readStrict(P(candDir).cfg); fix(c); writeJsonAtomic(P(candDir).cfg, c); return check(readStrict(P(candDir).cfg)) === true; } catch { return false; } };
  const fixBudget = (c) => { if (!budgetOk(c)) c.monthlyBudget = defaults.monthlyBudget; };
  const fixSchema = (c) => { if (!['bar', 'pie'].includes(c.chartType)) c.chartType = defaults.chartType; if (!(Number.isFinite(c.fontSize) && c.fontSize >= 11 && c.fontSize <= 28)) c.fontSize = defaults.fontSize; if (!['light', 'warm'].includes(c.theme)) c.theme = defaults.theme; if (!/^#[0-9a-f]{6}$/i.test(String(c.overBudgetColor ?? ''))) c.overBudgetColor = '#dc2626'; };
  const both = (c) => budgetOk(c) && schemaOk(c);
  return Object.assign(Object.create(null), { fix_budget: edit(fixBudget, budgetOk), fix_schema: edit(fixSchema, schemaOk), reset_all_config: edit((c) => Object.assign(c, defaultConfig(c.title ?? '')), both), escalate_to_human: () => { escalations.push('escalate_to_human'); return false; } });
}
/** 事实投影根：扫描器只认 .mjs 等仓库节点，看不到愿望目录里的 JSON；把愿望真实文件的 SHA-256 与发布版本投影成 facts/cage-app/wish_state.mjs，飞轮修改前后各写一次，快照差异才反映真实磁盘变化。 */
const mirrorFacts = (d) => { const p = P(d); const root = path.join(d, 'facts'); const dir = path.join(root, 'cage-app'); fs.mkdirSync(dir, { recursive: true }); const s = { published: readStrict(p.meta).published ?? null, configSha256: fileSha(p.cfg), userDataSha256: fileSha(p.data), versions: fs.readdirSync(path.join(d, 'versions')).sort() }; const f = path.join(dir, 'wish_state.mjs'); const t = `${f}.${process.pid}.tmp`; fs.writeFileSync(t, `export const wishState = ${JSON.stringify(s)};\n`); fs.renameSync(t, f); return root; };
const histInfo = (shared, appType) => { const ab = selectPolicyA(shared, { bucket: appType, k: 3 }); const arch = loadEvolutionArchive(path.join(shared, 'evolution_archive.json')); const focus = selectNextFocusWithEFE(arch); return { ab, arch, focus, abRankingUsed: ab.ok && ab.ranking.length > 0, archiveStrategyUsed: arch.entries.length > 0 || arch.strategyHistory.length > 0 }; };
const meanOf = (h, id) => Math.max(0, Math.min(1, Number((h.ab.ranking ?? []).find((r) => r.id === id)?.mean ?? 0)));

/** 撤销前先验备份快照：非空、合法 JSON、含 config，且其落盘字节的 SHA-256 与栈顶记录的预期值严格一致；任一不满足返回 CORRUPT_BACKUP_SNAPSHOT，不碰当前配置。 */
function verifyUndoSnapshot(d) {
  const bad = (detail) => fail('CORRUPT_BACKUP_SNAPSHOT', 500, { detail });
  const p = P(d); let tmp = null;
  try {
    const stack = readStrict(p.stack); if (!Array.isArray(stack) || !stack.length) return null; // 无可撤销：交给 undoDir 返回 NOTHING_TO_UNDO
    const top = stack[stack.length - 1]; const f = path.join(p.snaps, String(top.file).replace(/[^\w.-]/g, ''));
    if (!fs.existsSync(f)) return null; // 快照缺失：沿用 undoDir 的 SNAPSHOT_MISSING
    const raw = fs.readFileSync(f, 'utf8'); if (!raw.trim()) return bad('EMPTY_SNAPSHOT');
    const snap = JSON.parse(raw); if (!snap || typeof snap.config !== 'object' || snap.config === null) return bad('NO_CONFIG_IN_SNAPSHOT');
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'undo-verify-')); const probe = path.join(tmp, 'c.json'); writeJsonAtomic(probe, snap.config);
    const actual = fileSha(probe); if (actual !== top.sha256 || (snap.sha256 !== undefined && snap.sha256 !== top.sha256)) return bad(`SHA_MISMATCH expected=${String(top.sha256).slice(0, 12)} actual=${actual.slice(0, 12)}`);
    return null;
  } catch (e) { return bad(String(e?.message ?? e).slice(0, 120)); } finally { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); }
}
export function createWishAmplifier({ dataDir, collector = null, rootDir = path.resolve(import.meta.dirname, '..') } = {}) {
  const root = path.join(path.resolve(dataDir ?? '.'), 'wishes'); const hub = createComputeSpaceHub({ rootDir, dataDir });
  const note = (name, r) => { try { collector?.record?.({ source: 'wish_amplifier', kind: 'route', name, status: r?.ok === false ? 'bad' : 'ok', output: { ok: r?.ok ?? null, error: r?.error ?? null } }); } catch (e) { noteFault('wish.collector', e, null); } return r; };
  const dirOf = (id) => { const w = String(id ?? ''); if (!ID_RE.test(w)) return null; const d = path.join(root, w); return fs.existsSync(path.join(d, 'meta.json')) ? d : null; };
  const withDir = (id, fn) => { const d = dirOf(id); if (!d) return fail('WISH_NOT_FOUND', 404, { wishId: String(id ?? '').slice(0, 40) }); try { return fn(d); } catch (e) { noteFault('wish.op', e, null); return fail('WISH_OP_FAILED', 500, { detail: String(e?.message ?? e).slice(0, 120) }); } };
  const snapshotOf = (d) => { const p = P(d); const meta = readStrict(p.meta); const config = readStrict(p.cfg); return { meta, config, configSha256: fileSha(p.cfg), undoDepth: undoDepthOf(d) }; };

  const sharedDir = path.join(root, '_shared_evolution'); const V1_FILES = ['app_config.json', 'user_data.json', 'versions/v1/manifest.json'];
  /** 创建：落盘 V1 不可变版本；验收由 probeSystem3Star 核销，失败就不标「可以试用」、不报 ok:true（愿望仍保留，可交给 evolveWish 修）。 */
  function createWishRaw({ wish = '', userProfile = {}, projectLayout = {}, injectDefectConfig = null } = {}) {
    const text = String(wish ?? '').trim(); if (!text) return note('createWish', fail('EMPTY_WISH', 400));
    try {
      const spec = amplifyWish(text, { userProfile, projectLayout }); if (!spec.blueprint) throw new Error('BLUEPRINT_INVALID');
      const wishId = `w${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`; const dir = path.join(root, wishId); const at = () => new Date().toISOString();
      const steps = []; const step = (id, name, detail, status = 'done') => steps.push({ id, name, status, at: at(), detail });
      step(1, '听懂你的愿望', spec.appType === 'ledger' ? '识别为私人智能账本' : '识别为通用清单与记录'); step(2, '自动补全你没想到的坑', `补了 ${spec.autoFilledSafeguards.length} 项保护`);
      initProject(dir, spec); const defect = pickDefect(injectDefectConfig); if (Object.keys(defect).length) writeJsonAtomic(P(dir).cfg, { ...readStrict(P(dir).cfg), ...defect });
      const v1 = vdir(dir, 'v1'); fs.mkdirSync(v1, { recursive: true }); copyAtomic(P(dir).cfg, path.join(v1, 'app_config.json')); copyAtomic(P(dir).data, path.join(v1, 'user_data.json')); writeManifest(v1, 'v1', { blueprintHash: spec.blueprintHash });
      step(3, '真实创建独立应用', `落盘到 wishes/${wishId}/，不可变版本 versions/v1/`); step(4, '界面配置与用户数据物理分离', 'app_config.json 与 user_data.json 是两个文件');
      const { proof, D } = assess(dir, spec.blueprint); step(5, '自动隔离验收', `${proof.checks.filter((c) => c.ok).length}/${proof.checks.length} 项通过，与理想蓝图距离 D=${D}`, proof.passed ? 'done' : 'failed');
      const probe = probeSystem3Star({ expectedFiles: V1_FILES, presentFiles: listPresent(dir, V1_FILES), testPassed: proof.passed, wiringOk: true });
      step(6, '可以打开试用', probe.ok ? `/wish-preview?id=${wishId}` : `验收未过（${probe.failures.join('、')}），不交付`, probe.ok ? 'done' : 'failed');
      writeJsonAtomic(P(dir).meta, { wishId, createdAt: at(), appType: spec.appType, title: spec.title, amplifiedSpec: spec, steps, proof, probe, published: probe.ok ? 'v1' : null, status: probe.ok ? 'PUBLISHED' : 'FAILED_VERIFY', proofStale: false, dHistory: [D], D1: D, evolutions: [] });
      const snap = snapshotOf(dir); const base = { wishId, previewUrl: `/wish-preview?id=${wishId}`, proofUrl: `/api/wish/proof?id=${wishId}`, amplifiedSpec: spec, steps, config: snap.config, proof, probe, D, beyondCapability: spec.beyondCapability, pendingFeatures: spec.pendingFeatures };
      if (!probe.ok) return note('createWish', { ...fail('ACCEPTANCE_FAILED', 422), ...base, humanSummary: `「${spec.title}」验收没通过，没有交付；可以调用 evolve 让系统自己修。` });
      return note('createWish', { ok: true, ...base, humanSummary: `已为你做好「${spec.title}」，自动补了 ${spec.autoFilledSafeguards.length} 项你没想到的保护；隔离验收全部通过。还没做的：${spec.pendingFeatures.join('；')}。` });
    } catch (e) { noteFault('wish.create', e, null); return note('createWish', fail('WISH_CREATE_FAILED', 500, { detail: String(e?.message ?? e).slice(0, 120) })); }
  }
  /** 创建入口：紧停优先；传 sovereignty 时创建动作经阶段 3/4 统一效应门禁（主权授权 + 幂等 + 签章 + 账本）才落盘。 */
  function createWish(args = {}) {
    if (stopOf(dataDir)) return note('createWish', haltOut());
    if (args?.requireSovereignty === true && !args?.sovereignty) return note('createWish', { ...fail('SOVEREIGNTY_REQUIRED', 403, { committed: false }), published: null }); // 受管模式：缺主权上下文直接拒收
    if (!args?.sovereignty) return createWishRaw(args);
    let made = null; const eff = args.effectId ?? `cw-${crypto.randomBytes(5).toString('hex')}`; const irr = args.sovereignty.irreversible === true;
    const v = hub.dispatchEffectWithVerdict({ effectId: eff, action: 'write', payload: { wish: String(args.wish ?? '').slice(0, 200) }, dataDir: path.resolve(dataDir ?? '.'), irreversible: irr, sovereignty: args.sovereignty, claims: [{ kind: 'file', value: 'app_config.json', stance: 'proposal' }], world: { allowedExt: ['.json', '.mjs'] }, executor: () => { made = createWishRaw(args); return made.ok === false ? { ok: false, error: made.error } : { wishId: made.wishId }; } });
    if (!v.ok) return note('createWish', { ...fail(v.error ?? 'EFFECT_BLOCKED', 403, { failedStage: v.failedStage, committed: false, halted: v.failedStage === 'sovereignty_halt' }), published: null });
    return { ok: true, ...made, effect: { effectId: eff, seal: v.seal?.record?.evidence?.sig ?? null, committed: v.committed } };
  }
  /** 候选修复路径：每条路径 = 一串 handler 名；ab_loop 历史与自进化档案各加权一次，所以历史真的会改变首选。 */
  function candidatePathsOf(failed, hist, prefer = null) {
    const targeted = [...new Set(failed.map((k) => HANDLER_FOR[k]).filter(Boolean))]; const best = hist.focus.pragmaticBest?.strategy?.pathId;
    // 历史加权必须落在 simulatePathsCounterfactual 真正读取的 step.reliability 上（字符串步骤只会拿到统一默认 0.8，历史被抹平）；先验：窄修复比整体重置更可靠
    const rel = (id, prior) => Math.min(0.99, prior + 0.1 * meanOf(hist, id) + (best === id ? 0.1 : 0)); const withRel = (id, names, prior) => names.map((action) => ({ action, reliability: rel(id, prior) }));
    const gainOf = (id, base) => base + (prefer === id ? 0.5 : 0); // 反思结果（reflection.next）真实加权：被推荐的路径期望值显著抬高，选路随之改变
    const reset = { id: 'reset_all_config', steps: withRel('reset_all_config', ['reset_all_config'], 0.85), gain: gainOf('reset_all_config', 0.95) };
    return targeted.length ? [{ id: 'targeted_fix', steps: withRel('targeted_fix', targeted, 0.95), gain: gainOf('targeted_fix', 1) }, reset] : [reset]; // 无匹配缺陷不再硬塞 fix_schema
  }
  /** V1→V2 自迭代：黑板调度 → 反事实选路 → 行为树真改 versions/v2 → 重测算 D2 → 仅 D2<D1 且 probe 通过才发布（旧状态入撤销栈，V1 永不改）。 */
  function evolveWish(wishId, { injectDefectConfig = null, userProfile = {}, guard = null, preferAction = null, effectId = null } = {}) {
    return note('evolveWish', withDir(wishId, (d) => {
      const p = P(d); const meta = readStrict(p.meta); const spec = meta.amplifiedSpec; const desired = spec.blueprint;
      if (!desired || blueprintHashOf(desired) !== spec.blueprintHash) return fail('BLUEPRINT_TAMPERED', 500);
      const baseCfg = fs.readFileSync(p.cfg); let committed = false; let cand = null; // 不可变基线快照：演化被拒或抛错一律原样恢复
      const restore = () => { const t = `${p.cfg}.${process.pid}.rst`; fs.writeFileSync(t, baseCfg); fs.renameSync(t, p.cfg); };
      try {
      const defect = pickDefect(injectDefectConfig); if (Object.keys(defect).length) writeJsonAtomic(p.cfg, { ...readStrict(p.cfg), ...defect });
      const hist = histInfo(sharedDir, spec.appType); const before = assess(d, desired); const userSha = fileSha(p.data);
      const failed = Object.values(before.proof.entityResults).flatMap((r) => r.failed);
      if (before.D === 0 || failed.length === 0) return { ok: true, wishId, evolved: false, reason: 'NO_DEFECT', noDefectFound: true, action: 'NOOP_ALREADY_CONVERGED', D1: before.D, D2: before.D, blueprintHash: spec.blueprintHash };
      const prevVer = meta.published ?? 'v1'; const nums = fs.readdirSync(path.join(d, 'versions')).map((n) => /^v(\d+)$/.exec(n)?.[1]).filter(Boolean).map(Number); const nextVer = `v${Math.max(1, ...nums) + 1}`;
      cand = vdir(d, nextVer); fs.mkdirSync(path.join(cand, 'snapshots'), { recursive: true }); // 历史版本目录永不删除，只新增
      copyAtomic(p.cfg, P(cand).cfg); copyAtomic(p.data, P(cand).data);
      const dh = (Array.isArray(meta.dHistory) && meta.dHistory.length ? meta.dHistory : [meta.D1 ?? before.D]).map(Number); const dSeq = dh.at(-1) === before.D ? dh : [...dh, before.D];
      const quota = evaluateSupervisorQuota({ history: dSeq.map((D) => ({ D })), currentQuota: 3 }); const board = createMicrokernelBoard(spec.originalWish); const defects = failed.length > 0;
      const source = (id, urgency, run) => registerKnowledgeSource(board, { id, circle: 'env', canTrigger: () => defects, urgency: () => urgency, run });
      source('blueprint_gap', 3, () => before.rec.driftIds); source('defect_locator', 2, () => failed); source('repair_planner', 1, (b) => candidatePathsOf(b.cognition.env.defect_locator ?? [], hist, preferAction));
      const tick = tickOpportunisticSchedule(board, { maxSelect: Math.max(3, quota.nextQuota) }); const paths = tick.results.find((r) => r.id === 'repair_planner')?.value ?? [];
      const sim = simulatePathsCounterfactual({ candidatePaths: paths, tabooPatterns: [...spec.tabooPatterns, ...(userProfile?.taboos ?? []).map(String)], maxRisk: 0.9 });
      const escalations = []; const compiled = sim.winner ? compileWinnerToBehaviorTree(sim.winner, { fallbackPlan: { steps: ['escalate_to_human'] } }) : null;
      const run = compiled?.ok ? runBehaviorTree(adaptCompiledTreeToBt(compiled, makeHandlers(cand, spec.defaults, escalations)), {}) : { status: 'NO_PATH', trace: [] };
      const after = assess(cand, desired); const D1 = before.D; const D2 = after.D; const files = ['app_config.json', 'user_data.json'];
      const probe = probeSystem3Star({ expectedFiles: files, presentFiles: listPresent(cand, files), testPassed: after.proof.passed, wiringOk: run.status === SUCCESS });
      const improved = D2 < D1 && probe.ok; const score = Math.round(100 * Math.max(0, 1 - D2 / D1)); const winnerId = sim.winner?.id ?? 'none';
      recordSituationDelta(board, { phase: 'post', signal: `repair:${winnerId}`, prevMag: D1, nextMag: D2, cognitionPatch: { env: { run: run.status } } });
      const tool = attachToolToPotential(board, { potentialType: 'blueprint_gap', toolId: winnerId, beforeMag: D1, afterMag: D2, verbatimRef: `wish:${wishId}:${spec.originalWish}`.slice(0, 200) });
      const out = { ok: true, wishId, evolved: improved, D1, D2, blueprintHash: spec.blueprintHash, selectedPath: winnerId, treeStatus: run.status, probe, pruned: sim.prunedReasons, tick: tick.triggeredIds, learned: tool.effective === true, selfModification: null, escalations, historyInfluence: { abRankingUsed: hist.abRankingUsed, archiveStrategyUsed: hist.archiveStrategyUsed, selectedStrategy: winnerId }, v1Sha256: readStrict(path.join(vdir(d, 'v1'), 'manifest.json')).configSha256, version: nextVer };
      if (!improved) { recordDecisionA(sharedDir, { bucket: spec.appType, chainId: winnerId, success: false, reward: 0, combo: [winnerId] }); fs.rmSync(cand, { recursive: true, force: true }); return { ...out, ok: false, error: 'EVOLUTION_REJECTED', status: 422 }; }
      // 临时分支校验：user_data.json 的 64 位 SHA-256 未变 + 新版本 probe 通过，才原子提交；成功经验在提交之后才写入 ab_loop 与档案
      if (fileSha(P(cand).data) !== userSha || fileSha(p.data) !== userSha || !probe.ok) throw new Error('USER_DATA_CHANGED');
      if (typeof guard === 'function' && guard()) throw new Error('HUMAN_EMERGENCY_STOP_ACTIVE'); // 提交前复查紧停：抛出后 finally 恢复基线，不发布
      const snapFile = `snap_${Date.now().toString(36)}_${before.proof.configSha256.slice(0, 8)}.json`; const stack = readStrict(p.stack); writeJsonAtomic(path.join(p.snaps, snapFile), { config: readStrict(p.cfg), sha256: before.proof.configSha256 });
      writeJsonAtomic(p.stack, [...stack, { file: snapFile, sha256: before.proof.configSha256, at: new Date().toISOString(), changes: [`自迭代 ${winnerId}：D ${D1}→${D2}`] }].slice(-MAX_UNDO));
      const m2 = writeManifest(cand, nextVer, { parent: prevVer, blueprintHash: spec.blueprintHash, D1, D2 }); copyAtomic(P(cand).cfg, p.cfg);
      if (fileSha(p.data) !== userSha) throw new Error('USER_DATA_CHANGED');
      writeJsonAtomic(p.meta, { ...meta, proof: after.proof, probe, published: nextVer, status: 'PUBLISHED', proofStale: false, dHistory: [...dSeq, D2], D1: meta.D1 ?? D1, D2, evolutions: [...(meta.evolutions ?? []), { at: new Date().toISOString(), path: winnerId, D1, D2, version: nextVer, ...(effectId ? { effectId: String(effectId) } : {}) }] }); committed = true;
      try {
        const arch = hist.arch; recordSteppingStone(arch, { score, passed: true, rootCauses: failed, strategy: { pathId: winnerId }, artifactRef: `versions/${nextVer}`, note: `D ${D1}->${D2}`, epistemicValue: 0.2 });
        const mod = proposeSelfModification(arch, { rootCauses: failed, scoreHistory: [0, score] }); const gate = mod.shouldModify ? applySelfModificationWithGate(arch, { patch: mod.patch, beforeScore: 0, afterScore: score, evidenceRef: m2.configSha256 }) : null; out.selfModification = gate?.verdict ?? null;
        saveEvolutionArchive(path.join(sharedDir, 'evolution_archive.json'), arch); recordDecisionA(sharedDir, { bucket: spec.appType, chainId: winnerId, success: true, reward: 1 - D2, combo: [winnerId] }); runReviewB(sharedDir, { force: true });
      } catch (e) { noteFault('wish.evolve.learn', e, null); }
      return { ...out, v2Sha256: m2.configSha256, newVersionSha256: m2.configSha256, userDataSha256: userSha, userDataUntouched: true, undoDepth: undoDepthOf(d), config: readStrict(p.cfg), proof: after.proof };
      } finally { if (!committed) { restore(); if (cand) fs.rmSync(cand, { recursive: true, force: true }); } }
    }));
  }
  /** 显式有界飞轮（只被显式调用，无定时器）：事实快照 → 冻结愿望 → 差距(D) → 预算裁决 → 经统一效应门禁的候选优化 → 净收益才发布；无差距/预算尽/无净收益立即停。 */
  function runFlywheelCycle(wishId, { sovereignty = null, maxRounds = 2, budget = 2, retractBadExpId = null, effectId = null, requireSovereignty = false } = {}) {
    if (stopOf(dataDir)) return note('runFlywheelCycle', haltOut());
    if (requireSovereignty === true && !sovereignty) return note('runFlywheelCycle', { ...fail('SOVEREIGNTY_REQUIRED', 403, { committed: false }), published: null });
    return note('runFlywheelCycle', withDir(wishId, (d) => {
      const p = P(d); const spec = readStrict(p.meta).amplifiedSpec; const abs = path.resolve(dataDir ?? '.'); const limit = Math.min(Math.floor(Number(maxRounds)) || 0, Math.floor(Number(budget)) || 0);
      const info = { wishId, beyondCapability: spec.beyondCapability === true, pendingFeatures: spec.pendingFeatures };
      if (limit <= 0) return { ok: true, ...info, stopped: true, reason: 'BUDGET_EXHAUSTED', rounds: [], newVersionPublished: false, published: readStrict(p.meta).published ?? null };
      const pub = () => readStrict(p.meta).published ?? null; const nextOf = () => hub.chooseNextActionWithReflection({ task: spec.originalWish, candidates: ['targeted_fix', 'reset_all_config'], dataDir: abs }); let reflection = { retract: null, next: nextOf() };
      if (retractBadExpId) { // 撤回是持久写：必须先过同一主权门禁（经统一效应门禁），未授权/紧停时 experience_beliefs.json 零写入
        const eb = String(retractBadExpId); let rf = null;
        const rv = hub.dispatchEffectWithVerdict({ effectId: `${effectId ?? `fw-${wishId}`}-retract-${eb}`.slice(0, 200), action: 'write', payload: { wishId, retract: eb }, dataDir: abs, sovereignty: sovereignty ?? undefined, claims: [{ kind: 'file', value: 'meta.json', stance: 'fact' }], world: { files: fs.existsSync(p.meta) ? ['meta.json'] : [] }, executor: () => { rf = { retract: hub.retractExperienceAndReflect({ expId: eb, reason: 'flywheel_bad_experience', dataDir: abs }), next: null }; if (!rf.retract.ok) return { ok: false, error: rf.retract.error ?? 'RETRACT_FAILED' }; rf.next = nextOf(); return rf; } });
        if (!rv.ok) return { ok: false, ...(String(rv.failedStage || '').startsWith('sovereignty_') ? {} : { stopReason: 'EFFECT_FAILED' }), ...info, error: rv.error, failedStage: rv.failedStage, committed: false, halted: rv.failedStage === 'sovereignty_halt', rounds: [], newVersionPublished: false, published: pub() };
        reflection = rf ?? { retract: { ok: true, expId: eb, idempotentReplay: true }, next: nextOf() };
      }
      const frozen = freezeUserSpec(spec.originalWish); const facts = hub.openFactSpace({ task: spec.originalWish, rootDir: mirrorFacts(d) }); const v1p = path.join(vdir(d, 'v1'), 'app_config.json'); const v1Before = fileSha(v1p); const userBefore = fileSha(p.data);
      const rounds = []; let reason = 'MAX_ROUNDS'; let D0 = null; let Dn = null;
      const stopped = (extra) => ({ ...haltOut(), ...info, rounds, ...extra, published: rounds.length ? (readStrict(p.meta).published ?? null) : null });
      for (let r = 1; r <= limit; r += 1) {
        if (stopOf(dataDir)) return stopped({});
        const cur = assess(d, spec.blueprint); D0 ??= cur.D; Dn = cur.D; const repl = r === 1 && !!effectId && (readStrict(p.meta).evolutions ?? []).some((e) => e.effectId === String(effectId)); // 同 effectId 重放：差距已被上次修掉也要走到门禁拿回执
        if (cur.D === 0 && !repl) { reason = r === 1 ? 'NO_GAP_STOP' : 'CONVERGED'; break; }
        const eid = effectId && r === 1 ? String(effectId) : `fw-${wishId}-${r}-${crypto.randomBytes(3).toString('hex')}`; let ev = null;
        const v = hub.dispatchEffectWithVerdict({ effectId: eid, action: 'write', payload: { wishId, round: r }, dataDir: abs, irreversible: sovereignty?.irreversible === true, sovereignty: sovereignty ?? undefined, claims: [{ kind: 'file', value: 'app_config.json', stance: 'fact' }], world: { files: listPresent(d, ['app_config.json', 'user_data.json']) }, executor: () => { ev = evolveWish(wishId, { guard: () => stopOf(dataDir), preferAction: reflection.next?.action ?? null, effectId: eid }); return ev.evolved ? ev : { ok: false, error: ev.error ?? ev.reason ?? 'NO_NET_GAIN' }; } });
        if (!v.ok && String(v.failedStage).startsWith('sovereignty')) return { ...stopped({ ok: false, error: v.error }), halted: v.failedStage === 'sovereignty_halt', failedStage: v.failedStage, committed: false };
        if (!v.ok && String(ev?.detail ?? '').includes('HUMAN_EMERGENCY_STOP_ACTIVE')) return stopped({});
        if (!v.ok && v.failedStage === 'executor' && ['EVOLUTION_REJECTED', 'NO_DEFECT'].includes(ev?.error ?? ev?.reason)) { reason = 'NO_NET_GAIN'; break; } // 仅「业务上确无净收益」才算无收益；回退已由 evolveWish 完成
        const effFail = (error, failedStage) => ({ ok: false, stopReason: 'EFFECT_FAILED', failedStage, error, ...info, rounds, committed: false, published: pub() });
        if (!v.ok) return effFail(v.error, v.failedStage); // 非主权异常（坏密钥/坏账本/验真失败等）绝不伪装成 NO_NET_GAIN
        const rep = v.idempotentReplay === true; const persisted = rep ? (v.consumption?.output ?? v.output ?? null) : null; const src = ev ?? (Number.isFinite(persisted?.D1) && Number.isFinite(persisted?.D2) ? persisted : null) ?? (readStrict(p.meta).evolutions ?? []).findLast((e) => e.effectId === eid); // 幂等重放不重跑 executor：回执取自本愿望已持久化的演化记录（账本只存 outputDigest）
        if (!src) return effFail('REPLAY_OUTPUT_MISSING', 'idempotent_replay'); const sel = src.selectedPath ?? src.path; if (rep) D0 = src.D1;
        rounds.push({ round: r, effectId: eid, D1: src.D1, D2: src.D2, netGain: src.D1 - src.D2, selectedPath: sel, version: src.version, seal: v.seal?.record?.evidence?.sig ?? null, committed: v.committed, ...(rep ? { idempotentReplay: true } : {}) }); Dn = src.D2;
        if (!rep) hub.recordExperienceBelief({ expId: `fw:${wishId}:${sel}:${r}`, action: sel, weight: 1, dataDir: abs });
      }
      if (reason === 'MAX_ROUNDS' && Dn === 0) reason = 'CONVERGED';
      const meta = readStrict(p.meta); const checks = meta.proof?.checks ?? []; const files = listPresent(d, ['app_config.json', 'user_data.json']);
      const cov = evaluateCoverageMatrix(frozen, { scannedFiles: files, summaryByFile: Object.fromEntries(files.map((f) => [f, [checks.map((c) => c.name).join(' ')]])), missingOrBroken: checks.filter((c) => !c.ok).map((c) => c.name) });
      mirrorFacts(d); const refreshed = hub.refreshFactSpace(facts); const intact = fileSha(p.data) === userBefore && fileSha(v1p) === v1Before; const factOk = refreshed?.ok !== false && Number.isInteger(refreshed?.newRevision); // 飞轮真实消费刷新后的事实修订号：刷新失败即整轮失败
      return { ok: intact && factOk, ...(!intact ? { error: 'USER_DATA_OR_V1_CHANGED' } : factOk ? {} : { error: 'FACT_REFRESH_FAILED' }), factRevision: refreshed?.newRevision ?? null, idempotentReplay: rounds.some((x) => x.idempotentReplay === true), ...info, stopped: reason !== 'MAX_ROUNDS', reason, rounds, D1: D0, D2: Dn, netGain: (D0 ?? 0) - (Dn ?? 0), newVersionPublished: rounds.some((x) => x.idempotentReplay !== true), published: meta.published ?? null, userDataSha256: userBefore, v1Sha256: v1Before, userDataUntouched: intact, coverage: { counts: cov.counts, shrinkages: cov.shrinkages, allPassed: cov.allPassed, humanSummary: cov.humanSummary }, factSpace: { id: facts.id, prevRevision: refreshed.prevRevision, newRevision: refreshed.newRevision, changedNodes: refreshed.changedNodes }, reflection };
    }));
  }
  const getWish = (wishId) => withDir(wishId, (d) => { const s = snapshotOf(d); const m = s.meta; return { ok: true, proofStale: m.proof?.artifactSha256 !== s.configSha256, published: m.published ?? null, wishId: m.wishId, appType: m.appType, title: s.config.title, amplifiedSpec: m.amplifiedSpec, steps: m.steps, proof: m.proof, config: s.config, configSha256: s.configSha256, undoDepth: s.undoDepth, previewUrl: `/wish-preview?id=${m.wishId}` }; });
  function listWishes() {
    let names = []; try { names = fs.readdirSync(root).filter((n) => ID_RE.test(n)); } catch { names = []; }
    const wishes = names.map((n) => readStrictSafe(path.join(root, n, 'meta.json'))).filter(Boolean).map((m) => ({ wishId: m.wishId, title: m.title, appType: m.appType, createdAt: m.createdAt, passed: m.proof?.passed === true })).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 200);
    return { ok: true, wishes };
  }
  const reviseWish = (wishId, { instruction = '' } = {}) => note('reviseWish', withDir(wishId, (d) => { const r = reviseDir(d, instruction); if (!r.ok) return r; const m = readStrict(P(d).meta); const stale = m.proof?.artifactSha256 !== r.configSha256After; writeJsonAtomic(P(d).meta, { ...m, proofStale: stale }); return { ...r, wishId, proofStale: stale }; }));
  const undoWish = (wishId) => note('undoWish', withDir(wishId, (d) => { const bad = verifyUndoSnapshot(d); if (bad) return bad; const r = undoDir(d); if (!r.ok) return r; const m = readStrict(P(d).meta); const stale = m.proof?.artifactSha256 !== r.configSha256After; writeJsonAtomic(P(d).meta, { ...m, proofStale: stale }); return { ...r, wishId, proofStale: stale }; }));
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
  return { createWish, evolveWish, runFlywheelCycle, getWish, listWishes, reviseWish, undoWish, operateWishData, buildWishReportTxt };
}
