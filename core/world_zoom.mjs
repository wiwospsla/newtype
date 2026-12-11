// core/world_zoom.mjs — 5 级标准变焦视图 + 动力学 Mode 推荐 + 死信隔离通道（零依赖 · 独立可拆卸）
// 本文件不 import 任何其他模块；模块健康度由调用方通过 health 参数注入（facade 会注入 checkArchitectureHealth 的结果）。
// 死信只写 dataDir/dead_letters.jsonl，绝不碰内核账本。
import fs from 'node:fs';
import path from 'node:path';

const MAX_APPEND_BYTES = 8 * 1024 * 1024; // 追加上限：超过则轮转到 .1，避免日志无界增长
function rotateIfBig(f) { try { if (fs.statSync(f).size > MAX_APPEND_BYTES) fs.renameSync(f, `${f}.1`); } catch (e) { if (e?.code !== 'ENOENT') throw e; } }

const DEAD_FILE = 'dead_letters.jsonl';
const RAW_MAX = 4000;
const rel = (root, f) => path.relative(root, f).replaceAll('\\', '/');
const str = (v) => String(v ?? '').trim();

export const LEVEL_NAMES = ['', '目的', '守恒红线', '功能环节', '模块与接口健康', '文件行号与报错'];
const PURPOSE = ['把经验沉淀成可复用的世界模型', '让每个模块拔掉其余模块仍能独立运行、独立测试'];
const REDLINES = [
  { id: 'zero_deps', label: '零外部 npm 依赖' },
  { id: 'no_reverse_dep', label: 'core/ 不得 import cage-app/ 或 tools/' },
  { id: 'no_orphan', label: 'core/ 不留零入度孤儿模块' },
  { id: 'append_only_A', label: 'A 层账本只追加不改写' },
  { id: 'dead_letter_isolated', label: '坏数据只进死信，不污染内核账本' },
];
const STAGES = [
  { id: 'plan', label: '规划', files: ['core/scenario_splitter.mjs', 'core/ucb_ranker.mjs'] },
  { id: 'verify', label: '验证落账', files: ['core/thinking_engine.mjs', 'core/ab_loop.mjs'] },
  { id: 'sleep', label: '睡眠整合', files: ['core/sleep_consolidation.mjs', 'core/world_experience_graph.mjs'] },
  { id: 'model', label: '世界模型/行为树', files: ['core/world_model_bt.mjs'] },
  { id: 'growth', label: '欧拉场账/成长铁证', files: ['core/euler_growth.mjs'] },
];

function listCore(root) {
  try { return fs.readdirSync(path.join(root, 'core')).filter((n) => n.endsWith('.mjs')).sort().map((n) => path.join(root, 'core', n)); } catch { return []; }
}
const readLines = (f) => { try { return fs.readFileSync(f, 'utf8').split(/\r?\n/); } catch { return null; } };

/** 读死信（坏行跳过）。 */
export function readDeadLetters(dataDir) {
  let txt = '';
  try { txt = fs.readFileSync(path.join(String(dataDir), DEAD_FILE), 'utf8'); } catch { return []; }
  const out = [];
  for (const l of txt.split(/\r?\n/)) { if (!l.trim()) continue; try { out.push(JSON.parse(l)); } catch (_err) { void _err; /* skip */ } }
  return out;
}

/** 追加一条死信。raw 超长截断，永不抛错（死信通道自己不能再制造新故障）。 */
export function appendDeadLetter(dataDir, { source = '', raw = '', reason = '' } = {}) {
  try {
    let rawText;
    try { rawText = typeof raw === 'string' ? raw : JSON.stringify(raw) ?? String(raw); } catch { rawText = String(raw); }
    const truncated = rawText.length > RAW_MAX;
    if (truncated) rawText = rawText.slice(0, RAW_MAX);
    const row = { ts: new Date().toISOString(), source: str(source) || 'unknown', reason: str(reason) || 'unspecified', raw: rawText, truncated };
    fs.mkdirSync(String(dataDir), { recursive: true });
    rotateIfBig(path.join(String(dataDir), DEAD_FILE)); fs.appendFileSync(path.join(String(dataDir), DEAD_FILE), `${JSON.stringify(row)}\n`, 'utf8');
    return { ok: true, row };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e) };
  }
}

/**
 * 雷诺数 re = (I*惯性)/max(0.1, 粘性)。判定顺序（先中先返回）：
 * 红线命中 -> stop_readonly；re>=reCrit -> turbulent_explore；确认度 C<0.6 或残差 R>0.3 -> probe_diagnose；否则 laminar_execute。
 */
export function computeDynamicsMode({ budgetI = 0, confirmC = 0, residualR = 0, reCrit = 1.5, viscosity = 1, inertia = 1, redlineHit = false } = {}) {
  const n = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const reynolds = (n(budgetI, 0) * n(inertia, 1)) / Math.max(0.1, n(viscosity, 1));
  const C = n(confirmC, 0); const R = n(residualR, 0); const crit = n(reCrit, 1.5);
  let mode; let why;
  if (redlineHit === true) { mode = 'stop_readonly'; why = '红线命中，只读止损'; }
  else if (reynolds >= crit) { mode = 'turbulent_explore'; why = `re=${reynolds.toFixed(2)} >= 临界 ${crit}，先探索不提交`; }
  else if (C < 0.6 || R > 0.3) { mode = 'probe_diagnose'; why = `C=${C} 或 R=${R} 未达标，先探针诊断`; }
  else { mode = 'laminar_execute'; why = '层流：确认度够、残差小，直接执行'; }
  return { reynolds, mode, why, inputs: { budgetI: n(budgetI, 0), confirmC: C, residualR: R, reCrit: crit, viscosity: n(viscosity, 1), inertia: n(inertia, 1), redlineHit: redlineHit === true } };
}

/** 5 级变焦。统一返回 { ok, level, name, focus, nodes[{id,label,status,path?,line?,detail?}], zoomIn, zoomOut }。 */
export function buildZoomView({ rootDir, dataDir, level = 4, focus = '', health = null } = {}) {
  const lv = Math.trunc(Number(level));
  if (!(lv >= 1 && lv <= 5)) return { ok: false, reason: 'BAD_LEVEL', level };
  const root = path.resolve(String(rootDir ?? '.'));
  const view = { ok: true, level: lv, name: LEVEL_NAMES[lv], focus: str(focus), nodes: [], zoomIn: lv < 5 ? lv + 1 : null, zoomOut: lv > 1 ? lv - 1 : null };
  const node = (id, label, status = 'info', extra = {}) => view.nodes.push({ id, label, status, ...extra });
  if (lv === 1) PURPOSE.forEach((p, i) => node(`purpose_${i + 1}`, p));
  if (lv === 2) {
    const bad = new Set([...(health?.reverseDeps?.length ? ['no_reverse_dep'] : []), ...(health?.orphans?.length ? ['no_orphan'] : [])]);
    REDLINES.forEach((r) => node(r.id, r.label, health ? (bad.has(r.id) ? 'violated' : 'ok') : 'unknown'));
  }
  if (lv === 3) {
    for (const s of STAGES) {
      const missing = s.files.filter((f) => !fs.existsSync(path.join(root, f)));
      node(s.id, s.label, missing.length ? 'missing' : 'ok', { detail: missing.length ? `缺 ${missing.join(',')}` : s.files.join(',') });
    }
  }
  if (lv === 4) {
    const orphan = new Set(health?.orphans ?? []); const rev = new Set((health?.reverseDeps ?? []).map((d) => d.file));
    for (const f of listCore(root)) {
      const p = rel(root, f); const lines = readLines(f) ?? [];
      const exports = lines.filter((l) => /^export\s/.test(l)).length;
      if (view.focus && !p.includes(view.focus)) continue;
      node(p, p, rev.has(p) ? 'reverse_dep' : orphan.has(p) ? 'orphan' : 'ok', { path: p, detail: `${lines.length} 行 / ${exports} 个导出` });
    }
  }
  if (lv === 5) {
    const target = view.focus ? path.resolve(root, view.focus) : '';
    if (!target || (target !== root && !target.startsWith(root + path.sep))) return { ...view, ok: false, reason: 'FOCUS_REQUIRED_INSIDE_ROOT' };
    const lines = readLines(target);
    if (!lines) return { ...view, ok: false, reason: 'FILE_NOT_FOUND' };
    lines.forEach((l, i) => { if (/^export\s/.test(l)) node(`L${i + 1}`, l.slice(0, 100), 'export', { path: rel(root, target), line: i + 1 }); });
    for (const d of readDeadLetters(dataDir ?? path.join(root, 'data'))) {
      if (str(d.source).includes(view.focus)) node(`dead_${d.ts}`, d.reason, 'error', { path: rel(root, target), detail: d.raw.slice(0, 200) });
    }
  }
  return view;
}
