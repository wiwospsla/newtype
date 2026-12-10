// cage-app/human_cockpit.mjs — 人类驾驶舱（零外部依赖）：把 Policy / Eval / State 三平面只读句柄翻成普通人 3 秒读懂的总览。
// 铁律：目的只在读时编译成四元组，writtenToOntology 恒为 false；本模块只写 <dataDir>/cockpit/ 下的确认账本，绝不碰 beliefs.json 等本体文件。
// 五维 (P,C,O,L,I) 各自独立给分，没有任何加权平均总分（非补偿）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { noteFault } from '../core/safe_io.mjs';
import { createDesiredBlueprint, reconcileActualToDesired, propagateLockRipple } from '../core/blueprint_reconciler.mjs';
import { routeFuzzyIntent } from '../core/mediator_governor.mjs';
import { evaluatePolicy } from './policy_plane.mjs';
import { appendJsonl, writeJsonAtomic } from './plane_bus.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_WINDOW_MS = 10 * 60 * 1000;
const r3 = (x) => Math.round(x * 1000) / 1000;
const clamp01 = (x) => Math.min(1, Math.max(0, Number.isFinite(x) ? x : 0));
const pct = (x) => `${Math.round(clamp01(x) * 100)}%`;

/** 键排序的稳定序列化，保证同一内容永远同一哈希 */
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v === undefined ? null : v);
}
const sha = (v) => crypto.createHash('sha256').update(stable(v)).digest('hex');

// 触碰红线的口语关键词：只做提示性预检，真正的裁决仍由 Policy 平面负责
const RED_LINES = [
  { re: /world_facade/i, line: '不许改 world_facade' },
  { re: /(写进|写入|塞进|污染).{0,6}(本体|beliefs|信念)|(本体|beliefs\.json).{0,6}(写|改|删)/i, line: '目的不许写进本体' },
  { re: /(删除|清空|drop).{0,8}(全部|所有|数据|账本)/i, line: '不许不可逆地删数据' },
];
const CONSTRAINT_RE = /(不要|别|不能|不许|禁止|必须|一定要|只能|只要|每天|每周|不超过|至少|之前|之后)/;

export function createHumanCockpit({ dataDir, policyPlane, evalPlane, statePlane, bus = null, clock = Date.now, activeViewLoop = null } = {}) {
  if (!dataDir) throw new Error('createHumanCockpit: 缺少 dataDir');
  const dir = path.resolve(String(dataDir));
  const ledger = path.join(dir, 'cockpit', 'confirmations.jsonl');
  const beforeDir = path.join(dir, 'cockpit', 'before');

  // ---------- 确认账本读取 ----------
  function readLedger() {
    let raw = '';
    try { raw = fs.readFileSync(ledger, 'utf8'); } catch (e) { return noteFault(`human_cockpit.read:${ledger}`, e, []); }
    const rows = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try { rows.push(JSON.parse(line)); } catch (e) { noteFault('human_cockpit.ledger_line', e, null); }
    }
    return rows;
  }
  function confirmationStates() {
    const rows = readLedger();
    const undone = new Set(rows.filter((r) => r?.type === 'undo_receipt' && r.ok === true).map((r) => r.id));
    const now = clock();
    return rows.filter((r) => r?.type === 'confirmation').map((r) => ({
      ...r, undone: undone.has(r.id), undoable: !undone.has(r.id) && now <= Number(Date.parse(r.reversibleUntil)),
    }));
  }

  // ---------- 目的 → 读时四元组（不落盘到本体） ----------
  function compileConstraints(purpose) {
    return purpose.split(/[，,。；;！!？?\n]|\r/).map((s) => s.trim()).filter((s) => s && CONSTRAINT_RE.test(s));
  }
  function initiativeBasis(purpose, constraints) {
    if (!purpose) return 0;
    return r3(clamp01(0.4 + 0.15 * Math.min(constraints.length, 3) + (purpose.length >= 6 ? 0.15 : 0)));
  }
  function redLineHits(purpose) { return RED_LINES.filter((x) => x.re.test(purpose)).map((x) => x.line); }

  function translatePurpose({ purpose = '', mode = 'preview' } = {}) {
    const text = String(purpose ?? '').trim().slice(0, 2000);
    const constraints = compileConstraints(text);
    const initiativeBasisI = initiativeBasis(text, constraints);
    const hits = redLineHits(text);
    // 反检：dry-run 只记录不拦截；compass 只带 I 维（目的依据），其余维度本次不参与
    const d = policyPlane.decide({ traceId: 'cockpit-purpose', model: 'cockpit-preview', compass: { I: initiativeBasisI }, mode: 'dry-run' });
    const touchesRedLine = hits.length > 0;
    const policyPreview = { verdict: touchesRedLine ? 'deny' : d.verdict, rule: touchesRedLine ? 'red_line' : d.rule, mode: 'dry-run', dims: d.dims, redLineHits: hits, touchesRedLine };
    return {
      ok: true, mode: 'preview', requestedMode: String(mode), purpose: text, constraints, policyPreview, initiativeBasisI, writtenToOntology: false,
      humanSentence: text ? (touchesRedLine ? `这句话碰到了红线（${hits.join('、')}），不会被执行。` : `听懂了：${text.slice(0, 40)}。这只是预览，没有写进任何本体。`) : '你还没说想做什么。',
    };
  }

  // ---------- 立体白模地形 ----------
  const asEntity = (x) => (x !== null && typeof x === 'object' ? x : { id: String(x ?? '') });
  function buildTerrain({ desiredEntities, actualEntities, locks }) {
    const empty = { stage: 'NO_BLUEPRINT', regions: { CONVERGED: [], MISSING: [], DRIFT: [], ORPHAN: [] }, distanceD: 0, rippleRange: [], probeCost: { units: 0, level: '无', humanSentence: '还没有应然蓝图，无需探测。' }, humanSentence: '还没给出想要的样子，地形是空的。' };
    const desired = createDesiredBlueprint({ id: 'cockpit', entities: (desiredEntities || []).map(asEntity), locks });
    if (!desired.ok) return empty;
    const rec = reconcileActualToDesired(desired, { selfLocation: { at: 'human_cockpit' }, actualEntities: actualEntities || [] });
    if (!rec.ok) return empty;
    const regions = { CONVERGED: rec.convergedIds, MISSING: rec.missingIds, DRIFT: rec.driftIds, ORPHAN: rec.orphanIds };
    const rip = propagateLockRipple(desired, [...rec.missingIds, ...rec.driftIds, ...rec.orphanIds]);
    const rippleRange = rip.ok ? rip.impactedIds : [];
    const units = rec.missingIds.length + rec.driftIds.length + rec.orphanIds.length + rippleRange.length;
    const level = units === 0 ? '无' : units <= 2 ? '低' : units <= 5 ? '中' : '高';
    return {
      stage: rec.stage, regions, distanceD: rec.D, rippleRange,
      probeCost: { units, level, humanSentence: units === 0 ? '不用探，已经对齐。' : `探一下要看 ${units} 处，代价${level}。` },
      humanSentence: `离想要的样子偏了 ${pct(rec.D)}：${rec.missingIds.length} 处缺失、${rec.driftIds.length} 处走样、${rec.orphanIds.length} 处多余。`,
    };
  }

  // ---------- 常驻退路灯 ----------
  function retreatLight() {
    const all = confirmationStates();
    const undoable = all.filter((c) => c.undoable);
    return {
      light: undoable.length > 0 ? 'green' : 'idle', undoableCount: undoable.length,
      latestUndoable: undoable.slice(-3).reverse().map((c) => ({ id: c.id, summary: c.summary, reversibleUntil: c.reversibleUntil, whatIf: 'undo' })),
      humanSentence: undoable.length > 0 ? `我还退得回去：有 ${undoable.length} 件已确认的事可以一键撤销。` : '目前没有待撤销的确认，也没有走不回头的事。',
    };
  }

  // ---------- 总览 ----------
  function buildOverview({ purpose = '', desiredEntities = [], actualEntities = [], locks = [] } = {}) {
    const text = String(purpose ?? '').trim().slice(0, 2000);
    const snap = statePlane.snapshot();
    const scores = evalPlane.scores();
    const policy = policyPlane.loadPolicy();
    const states = confirmationStates();
    const constraints = compileConstraints(text);
    const hits = redLineHits(text);

    const n = snap.counts.receipts + snap.counts.beliefs + snap.counts.closure;
    const C = clamp01((n / (n + 3)) * (snap.partial ? 0.8 : 1));
    const models = Object.entries(scores);
    const worst = models.length ? models.reduce((a, b) => (b[1].score < a[1].score ? b : a)) : null;
    const O = worst ? worst[1].score : 0.5;
    const expired = states.filter((c) => !c.undone && !c.undoable).length;
    const L = states.length ? clamp01(1 - expired / states.length) : 1;
    const I = initiativeBasis(text, constraints);
    const P = !text ? 0.5 : hits.length ? 0.1 : 0.9;
    const dim = (score, label, humanSentence, verbatimRef, key) => {
      const min = policy.dims[key].min; const s = r3(score);
      return { score: s, label, humanSentence, verbatimRef, min, ok: s >= min };
    };
    const compass = {
      P: dim(P, '目的清不清', !text ? '你还没说想做什么，先说一句。' : hits.length ? `目的碰到红线：${hits.join('、')}。` : '目的清楚，没碰红线。', `purpose:${text.slice(0, 40)}|redLineHits=${hits.length}`, 'P'),
      C: dim(C, '有多少证据', `系统手里有 ${n} 条记录可作证据${snap.partial ? '（部分账本残缺）' : ''}。`, `state.snapshot#${snap.id}.counts=${JSON.stringify(snap.counts)}`, 'C'),
      O: dim(O, '做得怎么样', worst ? `最弱的模型 ${worst[0]} 成功率 ${pct(O)}。` : '还没有评测数据，按中性 50% 看。', worst ? `eval.scores.${worst[0]}.score=${O}` : 'eval.scores=empty', 'O'),
      L: dim(L, '能不能退', states.length ? `${states.length} 项确认里，${expired} 项已过撤销窗口。` : '没有确认过任何事，一切都还能退。', `cockpit.confirmations.total=${states.length};expired=${expired}`, 'L'),
      I: dim(I, '主动做的依据', !text ? '没有目的就没有依据，系统不会自作主张。' : `目的里有 ${constraints.length} 条约束，依据强度 ${pct(I)}。`, `purpose.constraints=${constraints.length}`, 'I'),
    };
    // 非补偿裁决：只看每维是否达标，不产出总分；纯函数，不写决策日志
    const verdict = evaluatePolicy(policy, { compass: { P: compass.P.score, C: compass.C.score, O: compass.O.score, L: compass.L.score, I: compass.I.score } });
    const voiProbe = C < 0.5 ? {
      why: `证据不足（C=${compass.C.score}）`,
      suggestion: snap.counts.receipts === 0 ? '先让系统真跑一次请求，留下第一条收据，这是最便宜的探测。' : '先补一条可核验的记录（跑一次测试或确认一件小事），再做决定。',
      cost: '低',
    } : null;

    const terrain = buildTerrain({ desiredEntities, actualEntities, locks });
    const retreat = retreatLight();
    const detail = [
      { text: `你在：${text ? `想做「${text.slice(0, 30)}」，${terrain.humanSentence}` : '还没说目的，系统处于待命状态。'}`, verbatimRef: `${compass.P.verbatimRef};terrain.distanceD=${terrain.distanceD}` },
      { text: `能用：${compass.C.humanSentence}${compass.O.humanSentence}`, verbatimRef: `${compass.C.verbatimRef};${compass.O.verbatimRef}` },
      { text: `做下去会：波及 ${terrain.rippleRange.length} 个相关模块，${terrain.probeCost.humanSentence}`, verbatimRef: `terrain.rippleRange=${JSON.stringify(terrain.rippleRange)};terrain.probeCost.units=${terrain.probeCost.units}` },
      { text: `退路是：${retreat.humanSentence}`, verbatimRef: `cockpit.retreatLight.undoableCount=${retreat.undoableCount}` },
    ];
    return {
      ok: true, compass, compassVerdict: { verdict: verdict.verdict, rule: verdict.rule, nonCompensatory: true },
      narrative: detail.map((d) => d.text), narrativeDetail: detail, voiProbe, terrain, retreatLight: retreat,
      fourSenses: activeViewLoop?.getStatus?.().fourSenses ?? null, purposeQuad: text ? translatePurpose({ purpose: text }) : null, writtenToOntology: false, snapshotId: snap.id,
    };
  }

  // ---------- 三态确认：预览 → 确认 → 可撤销入库 ----------
  function confirmAction({ actor = 'human', summary = '', payload = {}, reversibleMs = DEFAULT_WINDOW_MS } = {}) {
    const p = payload && typeof payload === 'object' ? payload : {};
    const win = Number.isFinite(Number(reversibleMs)) && Number(reversibleMs) > 0 ? Math.min(Number(reversibleMs), DAY_MS) : DEFAULT_WINDOW_MS;
    const now = clock();
    const before = p.before === undefined ? null : p.before;
    const after = p.after === undefined ? p : p.after;
    const id = `cf-${now.toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
    const tuple = {
      id, stage: 'confirmed_reversible', confirmedBy: String(actor || 'human').slice(0, 64), confirmedAt: new Date(now).toISOString(),
      reversibleUntil: new Date(now + win).toISOString(), beforeHash: sha(before), afterHash: sha(after), summary: String(summary || '(未写说明)').slice(0, 500),
    };
    const row = { type: 'confirmation', ...tuple, seal: sha(tuple) };
    if (!writeJsonAtomic(path.join(beforeDir, `${id}.json`), { id, before })) return { ok: false, error: 'WRITE_FAILED' };
    if (!appendJsonl(ledger, row)) return { ok: false, error: 'WRITE_FAILED' };
    bus?.emit({ plane: 'state', kind: 'human_confirm', subject: {}, data: { id, summary: tuple.summary, reversibleUntil: tuple.reversibleUntil } });
    return { ok: true, ...tuple, seal: row.seal };
  }

  function undoConfirmation(id) {
    const key = String(id ?? '');
    const c = confirmationStates().find((x) => x.id === key);
    if (!c) return { ok: false, error: 'NOT_FOUND' };
    if (c.undone) return { ok: false, error: 'ALREADY_UNDONE' };
    if (!c.undoable) return { ok: false, error: 'WINDOW_EXPIRED_USE_COMPENSATION', message: '已过撤销窗口：不能原地删改，请追加一条补偿确认。' };
    const { type, undone, undoable, seal, ...tuple } = c; void type; void undone; void undoable;
    if (sha(tuple) !== seal) return { ok: false, error: 'TAMPERED' };
    let saved = null;
    try { saved = JSON.parse(fs.readFileSync(path.join(beforeDir, `${key.replace(/[^\w-]/g, '')}.json`), 'utf8')); } catch (e) { return noteFault('human_cockpit.read_before', e, { ok: false, error: 'BEFORE_STATE_MISSING' }); }
    if (sha(saved?.before ?? null) !== c.beforeHash) return { ok: false, error: 'TAMPERED' };
    const receipt = { type: 'undo_receipt', id: key, ok: true, restoredHash: c.beforeHash, at: new Date(clock()).toISOString() };
    if (!appendJsonl(ledger, receipt)) return { ok: false, error: 'WRITE_FAILED' };
    bus?.emit({ plane: 'state', kind: 'human_undo', subject: {}, data: { id: key, restoredHash: c.beforeHash } });
    return { ok: true, restoredHash: c.beforeHash, restored: saved.before ?? null, id: key };
  }

  function readRecentExperiences() {
    for (const f of ['experiences_data.json', 'scold_lessons.json']) {
      const p = path.join(dir, f);
      if (!fs.existsSync(p)) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
        const arr = Array.isArray(raw) ? raw : (Array.isArray(raw?.experiences) ? raw.experiences : Array.isArray(raw?.lessons) ? raw.lessons : []);
        const lines = arr.slice(-3).reverse().map((x) => {
          const s = typeof x === 'string' ? x : (x?.lesson || x?.trap || x?.summary || x?.rule || x?.text || x?.title || '');
          return String(s).replace(/\s+/g, ' ').trim().slice(0, 72);
        }).filter(Boolean);
        if (lines.length) return lines;
      } catch (e) { noteFault('human_cockpit.read_exp', e, null); }
    }
    return ['还没有记录过经验，先正常使用即可自动积累。'];
  }

  function summonWidget({ text = '', lastAction = null, desiredEntities = [], actualEntities = [], locks = [] } = {}) {
    const r = routeFuzzyIntent(text, { lastAction });
    const card = r.card;
    if (card === 'experience') {
      return { ok: true, card, title: '最近避坑与经验', lines: readRecentExperiences().slice(0, 3), actions: [{ id: 'refresh', label: '换一批', text: '我要看经验' }, { id: 'expert', label: '打开经验库', openExpert: true }], detailTarget: 'expCard', confidence: r.confidence, ctx: r.ctx };
    }
    if (card === 'progress') {
      const ov = buildOverview({ desiredEntities, actualEntities, locks });
      const dPct = Math.round((1 - (ov.terrain?.distanceD ?? 0)) * 100);
      const fs4 = ov.fourSenses; const l2 = fs4 ? `四感：距离 ${r3(fs4.distance)}｜刻度 ${fs4.scale?.name}｜速度 ${fs4.velocity}｜动势能 K=${r3(fs4.K)}｜瓶颈 ${fs4.allClosed ? '无' : fs4.bottlenecks.join('/')}` : (ov.narrative?.[0] || '当前状态平稳。');
      return { ok: true, card, title: '当前进度一眼看清', fourSenses: fs4 ?? null, lines: [`整体对齐度约 ${dPct}%（偏离距离 D=${ov.terrain?.distanceD ?? 0}）`, l2].slice(0, 2), actions: [{ id: 'next', label: '看下一步', text: '下一步干啥' }, { id: 'expert', label: '看详情', openExpert: true }], detailTarget: 'cockpitCard', confidence: r.confidence, ctx: r.ctx };
    }
    if (card === 'diff_check') {
      const lbl = r.ctx?.label || '最近一次操作';
      const rl = retreatLight();
      return { ok: true, card, title: '觉得哪里不对？', lines: [`你觉得刚才的【${lbl}】不对？`, rl.count > 0 ? `当前有 ${rl.count} 项在可撤回窗口内，可一键退回。` : '可点下方展开底层详情排查原因。'].slice(0, 3), actions: [{ id: 'undo', label: '一键撤回', text: '撤回' }, { id: 'expert', label: '查底层详情', openExpert: true }], detailTarget: 'cockpitCard', confidence: r.confidence, ctx: r.ctx };
    }
    if (card === 'confirm_undo') {
      const rl = retreatLight();
      return { ok: true, card, title: '退路与一键撤回', lines: [rl.count > 0 ? `目前有 ${rl.count} 项可立即退回，最近一项：${rl.latest?.summary || rl.latest?.id || '已确认动作'}` : '目前没有待撤回的操作，可放心继续。'].slice(0, 2), actions: rl.count > 0 ? [{ id: 'do_undo', label: '立即退回', undoId: rl.latest?.id || '' }, { id: 'expert', label: '看账本', openExpert: true }] : [{ id: 'compass', label: '看我在哪', text: '我在哪' }], detailTarget: 'retreatLight', confidence: r.confidence, ctx: r.ctx };
    }
    if (card === 'compass') {
      const ov = buildOverview({ purpose: String(text || ''), desiredEntities, actualEntities, locks });
      return { ok: true, card, title: '我现在在哪 & 下一步', lines: (ov.narrative || []).slice(0, 2), actions: [{ id: 'progress', label: '看进度', text: '给我看进度' }, { id: 'expert', label: '展开完整罗盘', openExpert: true }], detailTarget: 'cockpitCard', confidence: r.confidence, ctx: r.ctx };
    }
    return { ok: true, card: 'fallback', title: '你想直接看哪一块？', lines: ['没完全听清，点下面任意一个立刻弹到你面前：'], actions: [{ id: 'p', label: '给我看进度', text: '给我看进度' }, { id: 'e', label: '我要看经验', text: '我要看经验' }, { id: 'd', label: '这个不对/撤回', text: '这个不对' }], detailTarget: 'summonBar', confidence: r.confidence, ctx: r.ctx };
  }

  return { buildOverview, translatePurpose, confirmAction, undoConfirmation, retreatLight, summonWidget, ledgerFile: ledger };
}
