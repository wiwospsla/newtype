// tools/act_guard.mjs — 「做（Act）」执行力辅助：多文件事务检查点 / 动作前产物预演 / 测试证据回流活世界模型 / 笼内自诊｜零外部 npm 依赖，不碰 world_facade
import fs from 'node:fs';
import path from 'node:path';
import { buildRepoMap } from '../core/repo_map.mjs';
import { createWorldModel, compileReactivePPA } from '../core/world_model_bt.mjs';
import { loadWorldAtlas, saveWorldAtlas, upsertWorldNode, tickAtlas } from '../core/living_world_atlas.mjs';
import { loadExtractorStore, saveExtractorStore, captureRawSpans, extractLessonStructure } from '../core/lossless_extractor.mjs';
import { loadConduitNet, saveConduitNet, adaptConduitFromOutcome } from '../core/morphable_conduit_net.mjs';
import { loadRefineryStore, saveRefineryStore, refineExternalItem } from '../core/epistemic_refinery.mjs';
import { loadAttentionBank, saveAttentionBank, recordExperienceLift } from '../core/niche_restructurer.mjs';
import { loadFlywheelStore, saveFlywheelStore, mountL1Case, runSleepCycle } from '../core/cognitive_abstraction_flywheel.mjs';
function losslessCaptureFailure(dataDir, { id, domain, files, raw }) {
  const lines = raw.split(/\r?\n/);
  const strip = (l) => l.replace(/^\s*Error \[exit code: \d+\]:\s*/, '');
  const skip = (l) => /^\s*[✖ℹ]/.test(strip(l)) || /^[\s{}()[\],;:]*$/.test(l);
  const find = (re) => lines.findIndex((l) => !skip(l) && re.test(strip(l)));
  const hit = [find(/断裂|不合法|超过上限|AssertionError|TypeError|ReferenceError|SyntaxError|失败|FAIL|not ok/), find(/error|fail|not ok|assert|expected|cannot/i)].find((i) => i >= 0);
  const at = hit ?? lines.findIndex((l) => l.trim()); const deathLine = (strip(lines[at]).trim() || lines[at].trim()).slice(0, 200);
  const file = path.join(String(dataDir), 'lossless_lessons.json'); const store = loadExtractorStore(file);
  const cap = captureRawSpans(store, raw, { origin: 'physical_test', sourceRef: id, domain });
  const ex = extractLessonStructure(store, { id: `les:${cap.spanIds[0]}`, spanIds: cap.spanIds, context: `node --test ${files.join(' ') || '(unknown)'}`, expectation: 'tests_green', reality: `L${at + 1}: ${deathLine}`, delta: `期望 tests_green，实际红：${deathLine}`, rootCause: deathLine, lesson: `再跑 ${files.join(' ') || '该测试'} 前先避开：${deathLine}`, polarity: 'trap', domain });
  saveExtractorStore(file, store); // ex.ok 恒为真（id 非空、polarity 固定 trap、span 刚写入）；不变量被破坏时 ex.lesson.id 直接抛 TypeError，不静默吞
  return { deathLine, lossless: { ok: true, file, spanIds: cap.spanIds, lessonId: ex.lesson.id } };
}
const atomicWrite = (p, buf) => { // tmp + rename，半截文件永不出现
  fs.mkdirSync(path.dirname(p), { recursive: true }); const tmp = `${p}.${process.pid}.${Date.now()}.tmp`; fs.writeFileSync(tmp, buf); fs.renameSync(tmp, p); };
export function createWorkspaceTx(workspace) {
  const ws = path.resolve(workspace);
  const open = new Map(); const archived = []; let seq = 0; let active = null;
  const pick = (id) => { const k = id ?? active; return open.has(k) ? { k, tx: open.get(k) } : null; };
  const settle = (k) => { open.delete(k); active = [...open.keys()].at(-1) ?? null; };
  return {
    get activeTxId() { return active; },
    get archived() { return archived.map((a) => ({ ...a })); },
    beginCheckpoint(label = '') {
      seq += 1; const txId = `tx${seq}`; const l = String(label); open.set(txId, { label: l, files: new Map() }); active = txId;
      return { ok: true, txId, label: l };
    },
    recordTouch(relPath, absPath) {
      const cur = pick(null); if (!cur) return { ok: false, error: 'NO_ACTIVE_TX' };
      const p = path.resolve(String(absPath));
      if (p !== ws && !p.startsWith(ws + path.sep)) return { ok: false, error: 'PATH_OUTSIDE_WORKSPACE' };
      if (cur.tx.files.has(p)) return { ok: true, txId: cur.k, recorded: false };
      const existed = fs.existsSync(p); cur.tx.files.set(p, { rel: String(relPath), existed, content: existed ? fs.readFileSync(p) : null });
      return { ok: true, txId: cur.k, recorded: true };
    },
    rollbackCheckpoint(txId) {
      const cur = pick(txId);
      if (!cur) return { ok: false, error: 'NO_SUCH_TX', txId: txId ?? null };
      const restoredFiles = []; const deletedFiles = [];
      for (const [p, s] of cur.tx.files) { if (s.existed) { atomicWrite(p, s.content); restoredFiles.push(s.rel); } else { fs.rmSync(p, { force: true }); deletedFiles.push(s.rel); } }
      settle(cur.k); return { ok: true, txId: cur.k, restoredFiles, deletedFiles };
    },
    commitCheckpoint(txId) {
      const cur = pick(txId);
      if (!cur) return { ok: false, error: 'NO_SUCH_TX', txId: txId ?? null };
      const files = [...cur.tx.files.values()].map((s) => s.rel);
      archived.push({ txId: cur.k, label: cur.tx.label, files }); settle(cur.k);
      return { ok: true, txId: cur.k, committedFiles: files };
    },
  };
}
export const kv = (s) => { const t = String(s); const i = t.indexOf('='); return i > 0 ? [t.slice(0, i), t.slice(i + 1)] : [t, 'true']; };
export function preActCheck({ action, relPath, rollbackCost = 'low', knownFacts = [], deadEndCheck = null } = {}) {
  if (rollbackCost === 'irreversible') return { ok: false, verdict: 'BLOCKED_IRREVERSIBLE', reason: '不可逆高危操作必须先经人工确认与世界模型预演！' };
  if (deadEndCheck?.deadEnd === true) return { ok: false, verdict: 'BLOCKED_DEAD_END', reason: String(deadEndCheck.reason ?? '') };
  const act = String(action ?? '').trim(); const target = String(relPath ?? '').trim();
  if (!act || !target) return { ok: false, verdict: 'BLOCKED_INVALID', reason: 'action 与 relPath 都必填' };
  const facts = Object.fromEntries((Array.isArray(knownFacts) ? knownFacts : []).map(kv));
  const wm = createWorldModel({ workspace_writable: 'true', ...facts });
  wm.defineRule(act, { pre: { workspace_writable: 'true' }, effect: { [target]: 'done' } });
  const pred = wm.predict(act);
  if (!pred.ok) return { ok: false, verdict: 'BLOCKED_PRE_NOT_MET', reason: pred.reason, rollbackCost };
  const ppa = compileReactivePPA({ goalKey: target, goalVal: 'done', worldModel: wm });
  return { ok: true, verdict: 'ALLOW', rollbackCost, expectedPost: { [target]: pred.state[target] }, ppa };
}
export function feedRunOutcomeToAtlas(dataDir, { domain = 'coding_exec', files = [], passed = false, errorSig = '', ref = '', scoreBefore, scoreAfter, injectedAvoidIds = [] } = {}) {
  const file = path.join(String(dataDir), 'world_atlas.json');
  const fl = (Array.isArray(files) ? files : []).map(String).filter(Boolean); const id = `run:${fl.join('+') || 'unknown'}`.slice(0, 120);
  const atlas = loadWorldAtlas(file); const raw = String(errorSig ?? '');
  const cap = !passed && raw.trim() ? losslessCaptureFailure(dataDir, { id, domain, files: fl, raw }) : null;
  const up = upsertWorldNode(atlas, domain, {
    id, label: `node --test ${fl.join(' ') || '(unknown)'}`, action: 'run_node_test', pre: [], post: passed ? ['tests_green'] : [`tests_red:${(cap?.deathLine ?? raw).slice(0, 200)}`],
    tags: ['coding', 'test'], sourceTier: 'physical_test', supports: passed === true, ref: String(ref) || `physical_test:${id}:${Date.now()}` });
  if (!up.ok) return { ok: false, error: up.error };
  const tk = tickAtlas(atlas); if (tk?.ok === false) return { ok: false, error: tk.error };
  saveWorldAtlas(file, atlas);
  const cfile = path.join(String(dataDir), 'conduit_net.json'); let conduit; // 赫布闭环：文件已存在才塑性，不存在绝不新建（只读测试零污染）
  if (fs.existsSync(cfile)) {
    const net = loadConduitNet(cfile); const all = Object.keys(net.pipes); const keys = [domain, ...fl];
    const hit = all.filter((pid) => [pid, net.pipes[pid].from, net.pipes[pid].to].some((s) => keys.some((k) => String(s).includes(k))));
    if (all.length) { // 有精确匹配只强化/削弱匹配管，否则取全部未剪枝管
      const r = adaptConduitFromOutcome(net, { activePipes: hit.length ? hit : all, passed: passed === true });
      saveConduitNet(cfile, net); conduit = { file: cfile, ticks: r.ticks, strengthened: r.strengthened, weakened: r.weakened, flipped: r.flipped }; } }
  let refinery; const rfile = path.join(String(dataDir), 'refinery.json');
  if (fs.existsSync(rfile)) {
    const store = loadRefineryStore(rfile); const runRef = String(ref) || `physical_test:${id}`;
    const r = refineExternalItem(store, {
      origin: 'physical_test', sourceId: runRef, sourceRef: runRef, topicKey: id, boundary: `node --test ${fl.join(' ') || '(unknown)'}`,
      claim: passed ? `${id} 测试通过：必须保持当前改动` : `${id} 测试失败，因为 ${(cap?.deathLine ?? raw).slice(0, 160) || '未知死因'}，必须先修复`,
      when: 'run_node_test', action: `node --test ${fl.join(' ')}`, result: passed ? 'tests_green' : 'tests_red', counterExample: passed !== true, fiberTags: ['coding', 'test'] });
    saveRefineryStore(rfile, store); refinery = { file: rfile, verdict: r.verdict, status: r.status ?? null }; }
  let lift; const bfile = path.join(String(dataDir), 'attention_bank.json'); const ids = (Array.isArray(injectedAvoidIds) ? injectedAvoidIds : []).map(String).filter(Boolean);
  if (ids.length > 0 && Number.isFinite(scoreBefore) && Number.isFinite(scoreAfter) && fs.existsSync(bfile)) {
    const bank = loadAttentionBank(bfile); const graded = {};
    for (const aid of ids) { const it = recordExperienceLift(bank, aid, { scoreBefore, scoreAfter, injected: true, ref: String(ref) }); if (it) graded[aid] = it.causalGrade; }
    saveAttentionBank(bfile, bank); lift = { file: bfile, graded }; }
  let flywheel; const ffile = path.join(String(dataDir), 'abstraction_flywheel.json'); // 认知升维飞轮（与 user_data_upload / forge_specialist 同名）：文件已存在才挂 L1 + 睡一轮，不存在绝不新建（只读测试零污染）
  if (fs.existsSync(ffile)) {
    const fw = loadFlywheelStore(ffile);
    const m = mountL1Case(fw, { domain, situation: id, actionPattern: 'run_node_test', params: { injectedAvoidCount: ids.length }, outcome: passed ? 'pass' : 'fail', cost: 1, evidenceRef: String(ref) || `physical_test:${id}` });
    const sl = m.ok ? runSleepCycle(fw) : null; if (m.ok) saveFlywheelStore(ffile, fw);
    flywheel = { file: ffile, ...(m.ok ? { totalL1: m.totalL1, l2Count: sl.compress.l2Count, l3Count: sl.split.l3Count, sleepCycles: sl.sleepCycles } : { error: m.error }) }; }
  return { ok: true, file, ticks: atlas.ticks, nodeId: id, reliability: up.node.reliability, ...(cap ? { lossless: cap.lossless } : {}), ...(conduit ? { conduit } : {}), ...(refinery ? { refinery } : {}), ...(lift ? { lift } : {}), ...(flywheel ? { flywheel } : {}) };
}
const EDIT_TOOLS = new Set(['edit_file', 'write_file']); const toolName = (c) => (typeof c === 'string' ? c : String(c?.name ?? c?.tool ?? ''));
const CODE_FILE_RE = /\.(?:[cm]?jsx?|tsx?|py|go)$/i; const TEST_FILE_RE = /\.(?:test|spec)\.[^/]+$|(?:^|\/)(?:tests?|__tests__)\//i;
/** 新建孤儿守门员：本轮新建的非测试代码文件若落在最新 repoMap.orphans（没被任何入口 import/require）里，返回 [NEW_ORPHAN_CREATED]；否则 []。repoMap 缺省时现扫 workspace。 */
export function detectCreatedOrphans({ workspace, createdFiles = [], repoMap = null } = {}) {
  const norm = (f) => String(f ?? '').replaceAll('\\', '/').replace(/^\.\//, '');
  const cands = [...new Set((Array.isArray(createdFiles) ? createdFiles : []).map(norm).filter((f) => f && CODE_FILE_RE.test(f) && !TEST_FILE_RE.test(f)))];
  if (!cands.length) return [];
  let map = repoMap; if (!map) { try { map = buildRepoMap(String(workspace), { maxFiles: 400, maxChars: 200 }); } catch { return []; } }
  const orphans = new Set((Array.isArray(map?.orphans) ? map.orphans : []).map(norm));
  const files = cands.filter((f) => orphans.has(f));
  return files.length ? [{ code: 'NEW_ORPHAN_CREATED', files, suggestion: '你新建了未接进主入口的孤儿文件：请直接接进真实入口文件或改写已有入口，别另起炉灶自嗨！' }] : [];
}
export function diagnoseHarnessSelf(args = {}) {
  const base = diagnoseHarnessCore(args); const extra = (Array.isArray(args?.createdOrphans) ? args.createdOrphans : []).filter((o) => o?.code);
  if (!extra.length) return base;
  const issues = [...base.issues, ...extra];
  return { ok: false, issueCount: issues.length, issues, suggestions: issues.map((i) => i.suggestion) };
}
function diagnoseHarnessCore({ toolStats = {}, effectAudit = null, activeEffects = null, trace = [] } = {}) {
  const issues = []; const tr = Array.isArray(trace) ? trace : [];
  for (const [name, s] of Object.entries(toolStats ?? {})) { const calls = Number(s?.calls) || 0; const fails = Number(s?.fails) || 0;
    if (calls >= 2 && fails / calls >= 0.4) issues.push({ code: 'TOOL_HIGH_FAIL_RATE', tool: name, calls, fails, suggestion: `工具 ${name} 失败率 ${Math.round((fails / calls) * 100)}%：先读它最近的真实报错行，改参数或换工具，别原样重试` }); }
  const unrouted = Number(effectAudit?.unroutedCount) || 0; if (unrouted > 0) issues.push({ code: 'UNROUTED_DEAD_OUTPUT', unroutedCount: unrouted, activeEffects: activeEffects ?? null, suggestion: '有器官输出没经 effect_bus 路由（死输出）：给它补 kind 或接入 emitEffects' });
  const para = Math.max(0, ...tr.map((t) => Number(t?.readParalysis) || 0));
  if (para >= 4) issues.push({ code: 'HARNESS_READ_PARALYSIS', readParalysis: para, suggestion: '连续只读不动手：立刻 edit_file/write_file，再 run_node_test 验证' });
  const edited = tr.some((t) => (Array.isArray(t?.toolCalls) ? t.toolCalls : []).some((c) => EDIT_TOOLS.has(toolName(c)))) || Object.keys(toolStats ?? {}).some((k) => EDIT_TOOLS.has(k) && Number(toolStats[k]?.calls) > 0);
  if (tr.length >= 6 && !edited) issues.push({ code: 'ZERO_ACTION_STALL', steps: tr.length, suggestion: '步数已多但零编辑：缩小到最小可交付文件，先写出再迭代' });
  return { ok: issues.length === 0, issueCount: issues.length, issues, suggestions: issues.map((i) => i.suggestion) };
}
