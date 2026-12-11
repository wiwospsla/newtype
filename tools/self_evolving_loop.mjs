// 测试员(tester) <-> 执行者(coder) 双角色自转引擎：tester 验真→出精准修复单→coder 在笼内执行→tester 独立复验并沉淀经验。零 npm 依赖，兼 CLI。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { runCagedCodingTask } from './caged_coder.mjs';
import { loadAttentionBank, saveAttentionBank, bumpAttention } from '../core/niche_restructurer.mjs';
import { createClosureLedger, loadClosureLedger, addOpenLoop, closeLoop, saveClosureLedger, CLOSURE_CONTRACT } from '../core/closure_ledger.mjs';
import { loadEvolutionArchive, saveEvolutionArchive, recordSteppingStone, selectNextFocusWithEFE, proposeSelfModification, applySelfModificationWithGate, evolutionArchiveSnapshot } from '../core/self_evolution_archive.mjs';
import { noteFault } from '../core/safe_io.mjs';

const READ_ONLY = new Set(['read_file', 'grep_code', 'inspect_exports', 'lookup_experience']);
const LAST_FILE = 'self_loop_last.json';
const FATAL_INFRA = /HTTP\s+(401|402|403|429)|insufficient_balance|ECONNREFUSED|invalid_api_key/i; // 基础设施致命故障：再转多少轮都是白烧
export const SELF_LOOP_CONTRACT = Object.freeze({
  protocol: 'tester<->coder',
  roles: { tester: ['verifyFn 验真', 'diagnoseRunForNextRound 出交接单', '写 closure_ledger + attention_bank'], coder: ['按交接单在笼内 edit_file/write_file 修复', '返回 trace'] },
  handoff: ['passed', 'rootCauses', 'nextPromptPatch', 'shouldContinue'],
  rootCauseCodes: ['READ_PARALYSIS', 'EDIT_MATCH_FAILED', 'DEV_NOT_CONVERGED', 'TEST_FAILED', 'INNER_OUTER_JUDGE_MISMATCH'],
  stateFile: LAST_FILE,
});

const tail = (s, n = 600) => { const t = String(s ?? '').trim(); return t.length > n ? `…${t.slice(-n)}` : t; };
const headTail = (s, n = 900) => { /* 失败摘要头尾都留：开头有造价/sample1 等首个失败点，结尾有汇总 */ const t = String(s ?? '').trim(); if (t.length <= n) return t; const h = Math.ceil(n * 0.5); return `${t.slice(0, h)}\n…(中间省略 ${t.length - n} 字)…\n${t.slice(-(n - h))}`; };
const errSig = (o) => tail(o, 300).replace(/\d+/g, '#'); // 报错签名：抹掉数字/行号/耗时，只比结构

/** 测试员核心：读 coder 本轮 trace + 验真结果，产出结构化交接单 */
export function diagnoseRunForNextRound({ runResult = {}, verifyResult = {}, round = 1 } = {}) {
  const trace = Array.isArray(runResult?.trace) ? runResult.trace : [];
  const passed = verifyResult?.ok === true;
  let run = 0; let readOnlySteps = 0;
  for (const t of trace) {
    const c = Array.isArray(t?.toolCalls) ? t.toolCalls : [];
    run = c.length > 0 && c.every((n) => READ_ONLY.has(n)) ? run + 1 : 0;
    readOnlySteps = Math.max(readOnlySteps, run, Number(t?.readParalysis) || 0);
  }
  const blob = JSON.stringify([runResult?.selfDiagnosis ?? null, runResult?.error ?? '', runResult?.finalReply ?? '', trace.map((t) => t?.editFailed ?? null)]);
  const mag = Number(runResult?.deviation?.magnitude);
  const rootCauses = []; const fixes = [];
  if (!passed && runResult?.ok === true) { rootCauses.push('INNER_OUTER_JUDGE_MISMATCH'); fixes.push('「内外测试官失配！」你上轮内层测试绿了就提前交卷，但外层独立验收考官判定仍未达标！严禁只看内层局部测试就停手，必须直接按外层考官给出的具体未达标项（如造价/性能/边界）改代码或补齐内层断言后再交卷！'); }
  if (readOnlySteps >= 4) { rootCauses.push('READ_PARALYSIS'); fixes.push(`上轮连续 ${readOnlySteps} 步只读不改：信息已足够，第一步就调 edit_file/write_file 动手，禁止再 read_file/grep_code 同一批文件。`); }
  if (/edit_file[^"]{0,80}(Error|失败|未找到|不唯一|匹配)|old_string/.test(blob)) { rootCauses.push('EDIT_MATCH_FAILED'); fixes.push('上轮 edit_file 的 old_string 没匹配上：先 read_file 取目标行原文，逐字复制成 old_string（含缩进），或直接 write_file 整段重写。'); }
  if (!passed && (runResult?.converged === false || runResult?.error === 'DEVIATION_NOT_CONVERGED' || (Number.isFinite(mag) && mag > 0))) { rootCauses.push('DEV_NOT_CONVERGED'); fixes.push('上轮偏差 Δ 没收敛：先补齐任务点名的交付文件，再 run_node_test 跑到全绿才交卷。'); }
  if (!passed) { rootCauses.push('TEST_FAILED'); fixes.push(`独立复验仍红（第 ${round} 轮）。失败摘要：${headTail(verifyResult?.output) || '(验真函数未给输出)'}`); }
  return { passed, round, readOnlySteps, rootCauses, nextPromptPatch: passed ? '' : fixes.join('\n'), shouldContinue: !passed };
}

async function runVerify(verifyFn, ctx) {
  try {
    const v = await verifyFn(ctx);
    const ok = typeof v === 'boolean' ? v : v?.ok === true; // score：verifyFn 给了有限数就保留真实进度分，否则 ok?100:0
    const score = typeof v?.score === 'number' && Number.isFinite(v.score) ? v.score : (ok ? 100 : 0);
    return typeof v === 'boolean' ? { ok, score, output: '' } : { ok, score, output: String(v?.output ?? v?.summary ?? v?.error ?? '') };
  } catch (e) { return { ok: false, score: 0, output: `verifyFn 抛错: ${e?.message || e}` }; }
}

/** 沉淀跨轮经验：失败根因 → attention_bank(avoid)；目标开环/闭环 → closure_ledger。账本出错绝不拖垮主循环 */
function deposit(dataDir, goal, diag, passed) {
  const out = { bank: false, ledger: false };
  try {
    const f = path.join(dataDir, 'attention_bank.json'); const bank = loadAttentionBank(f);
    for (const c of diag.rootCauses) bumpAttention(bank, `selfloop:${c}`, 2, { kind: 'avoid', text: `自转闭环发现根因 ${c}：${diag.nextPromptPatch.split('\n')[0] || ''}`.slice(0, 200), source: 'self_evolving_loop' });
    if (passed) bumpAttention(bank, 'selfloop:fixed', 1, { kind: 'lesson', text: `目标已由 tester<->coder 自转修绿：${String(goal).slice(0, 80)}`, source: 'self_evolving_loop' });
    saveAttentionBank(f, bank); out.bank = true;
  } catch (e) { noteFault('self_evolving_loop.1', e, null); /* 沉淀失败不拦主循环 */ }
  try {
    const f = path.join(dataDir, CLOSURE_CONTRACT.file); const ledger = fs.existsSync(f) ? loadClosureLedger(f) : createClosureLedger();
    const id = `selfloop:${crypto.createHash('sha1').update(String(goal)).digest('hex').slice(0, 10)}`;
    if (passed) closeLoop(ledger, id, { evidenceRef: `selfloop:verify-green:round${diag.round}`, note: 'tester 独立复验全绿' });
    else addOpenLoop(ledger, { id, title: String(goal).slice(0, 80), weight: 'HIGH', reason: diag.rootCauses.join(','), verbatimRef: String(goal).slice(0, 80) });
    saveClosureLedger(f, ledger); out.ledger = true;
  } catch (e) { noteFault('self_evolving_loop.2', e, null); /* 同上 */ }
  return out;
}

/** 物理最佳垫脚石：关键产物原子拷贝进 dataDir/best_snapshots/<rel>，退化时原子还原。越界路径与 IO 错误一律抛出，不吞 */
const within = (root, rel) => { const p = path.resolve(root, rel); const r = path.relative(path.resolve(root), p); if (!r || r.startsWith('..') || path.isAbsolute(r)) throw new Error(`SNAPSHOT_PATH_ESCAPES:${rel}`); return p; };
function copyAtomic(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const tmp = `${to}.${process.pid}.${Date.now()}.tmp`;
  try { fs.copyFileSync(from, tmp); fs.renameSync(tmp, to); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}
const mirror = (fromRoot, toRoot, files) => files.filter((rel) => { const from = within(fromRoot, rel); const to = within(toRoot, rel); if (!fs.existsSync(from)) return false; copyAtomic(from, to); return true; });
const saveBestSnapshot = (workspace, dataDir, snapshotFiles) => mirror(workspace, path.join(dataDir, 'best_snapshots'), snapshotFiles);
const restoreBestSnapshot = (workspace, dataDir, snapshotFiles) => mirror(path.join(dataDir, 'best_snapshots'), workspace, snapshotFiles);
const stratLine = (s) => `[活跃策略·自迭代档案] maxReadStreak=${s.maxReadStreak} requireCheckpoint=${s.requireCheckpoint} preferScriptedGen=${s.preferScriptedGen} exploreMode=${s.exploreMode}`;

/** 自迭代四步：①门禁验收上轮试行的自我改造 ②本轮入档垫脚石 ③退化则建议回滚最优父代 ④按自认知提出下一轮改造补丁。档案落盘失败不拦主循环 */
function evolve(arch, file, { runRef, round, verify, runResult, diag, scores, pending, goal, epistemicValue = 0, niche = 'default' }) {
  const out = { pending: null, hint: '', gate: null, rollback: false, proposed: null, isNewBest: false, mode: '', directive: '' };
  scores.push(verify.score);
  if (pending) out.gate = applySelfModificationWithGate(arch, { patch: pending.patch, beforeScore: pending.beforeScore, afterScore: verify.score, evidenceRef: `${runRef}:round${round}:score${pending.beforeScore}->${verify.score}` }).verdict;
  out.isNewBest = recordSteppingStone(arch, { round, score: verify.score, passed: verify.ok, rootCauses: diag.rootCauses, strategy: arch.activeStrategy, artifactRef: runRef, note: String(goal).slice(0, 120), epistemicValue, niche }).isNewBest;
  const mine = arch.entries.filter((e) => e.artifactRef === runRef); const focus = selectNextFocusWithEFE({ entries: mine }); // 只在本目标的垫脚石里选；EFE 多支点决定回滚/探索/转移
  out.mode = focus.mode; out.directive = focus.attentionShiftDirective;
  if (focus.shouldRollbackToBest) { const b = focus.pragmaticBest; out.rollback = true; out.hint = `\n[回滚建议·垫脚石档案] 本轮得分 ${mine.at(-1).score} 低于第 ${b.round} 轮最优 ${b.score}：先回到第 ${b.round} 轮的做法再分叉，别在改崩的基础上越改越远。`; }
  else if (focus.mode === 'EXPLORE_EPISTEMIC_FRONTIER') out.hint = `\n[探索前沿·保护支点] 本轮得分虽低于最优 ${focus.pragmaticBest.score}，但揭示了新信息（epistemicValue=${mine.at(-1).epistemicValue}）：不回滚，沿此新线索继续深挖。`;
  if (!verify.ok && out.gate !== 'REJECTED_REGRESSION') {
    const m = proposeSelfModification(arch, { harnessSelfCheck: runResult?.harnessSelfCheck ?? null, rootCauses: diag.rootCauses, scoreHistory: scores });
    if (m.shouldModify) { out.proposed = m.patch; out.pending = { patch: m.patch, reasons: m.reasons, beforeScore: verify.score }; }
  }
  try { saveEvolutionArchive(file, arch); } catch (e) { noteFault('self_evolving_loop.3', e, null); /* 档案落盘失败不拦主循环 */ }
  return out;
}

/** 双角色自转：已绿直接收工；否则 tester 出修复单 → coder 执行 → tester 复验 + 沉淀 + 自迭代，最多 maxRounds 轮 */
export async function runSelfEvolvingLoop({ workspace, dataDir, model = 'deepseek-chat', goal, verifyFn, coderFn = runCagedCodingTask, maxRounds = 3, maxStepsPerRound = 12, snapshotFiles = [] } = {}) {
  const history = []; let roundsRun = 0; let prevRun = {}; let pending = null; let hint = ''; const scores = []; let niche = 'default'; let shifts = 0; let directive = ''; let fatalError = '';
  const archFile = path.join(dataDir, 'self_evolution_archive.json'); const arch = loadEvolutionArchive(archFile);
  const runRef = `selfloop:${crypto.createHash('sha1').update(String(goal)).digest('hex').slice(0, 10)}`;
  let verify = await runVerify(verifyFn, { round: 0, phase: 'tester_pre_verify' }); let prevSig = errSig(verify.output);
  const snapDir = path.join(dataDir, 'best_snapshots'); let bestSnapScore = -Infinity; const snapOn = snapshotFiles.length > 0;
  for (const rel of snapshotFiles) { within(workspace, rel); within(snapDir, rel); } // 越界路径开局就抛
  if (snapOn && verify.score > 0 && !snapshotFiles.some((rel) => fs.existsSync(within(snapDir, rel))) && saveBestSnapshot(workspace, dataDir, snapshotFiles).length) {
    bestSnapScore = verify.score; // 基线入档为 round 0，让第 1 轮改崩时档案能判出「退化」
    recordSteppingStone(arch, { round: 0, score: verify.score, passed: verify.ok, strategy: arch.activeStrategy, artifactRef: runRef, note: 'baseline best snapshot' });
  }
  const finish = (ok) => {
    const report = { ok, roundsRun, history, finalVerify: verify, handoffRoleProtocol: 'tester<->coder', activeStrategy: arch.activeStrategy, ...(fatalError ? { fatalError, haltedByInfra: true } : {}) };
    try { fs.mkdirSync(dataDir, { recursive: true }); const lf = path.join(dataDir, LAST_FILE); const tmp = `${lf}.${process.pid}.${Date.now()}.tmp`; try { fs.writeFileSync(tmp, JSON.stringify({ at: Date.now(), goal: String(goal).slice(0, 200), ...report }, null, 1), 'utf8'); fs.renameSync(tmp, lf); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; } } catch (e) { noteFault('self_evolving_loop.4', e, null); /* 状态落盘失败不影响报告 */ }
    return report;
  };
  while (!verify.ok && roundsRun < maxRounds) {
    roundsRun++;
    const brief = diagnoseRunForNextRound({ runResult: prevRun, verifyResult: verify, round: roundsRun });
    const effStrategy = { ...arch.activeStrategy, ...(pending?.patch ?? {}) };
    const task = `${goal}\n\n${directive}[测试员→执行者·第 ${roundsRun} 轮交接单] 根因：${brief.rootCauses.join(',') || '无'}\n${brief.nextPromptPatch}${hint}\n${stratLine(effStrategy)}`;
    let runResult;
    try { runResult = await coderFn({ model, task, maxSteps: maxStepsPerRound, workspace, dataDir, activeStrategy: effStrategy }); }
    catch (e) { runResult = { ok: false, error: `CODER_THROW:${e?.message || e}`, trace: [] }; }
    const coderError = FATAL_INFRA.test(String(runResult?.error ?? '')) ? String(runResult.error) : ''; if (coderError) fatalError = coderError; // 抛错或返回 error 命中致命故障：本轮收尾后熔断
    verify = await runVerify(verifyFn, { round: roundsRun, phase: 'tester_re_verify' });
    const diag = diagnoseRunForNextRound({ runResult, verifyResult: verify, round: roundsRun });
    const deposited = deposit(dataDir, goal, diag, verify.ok);
    const sig = errSig(verify.output); const epistemicValue = sig && sig !== prevSig ? 0.45 : 0.05; prevSig = sig; // 新报错签名=揭示新信息；重复同一报错=几乎无新增
    const ev = evolve(arch, archFile, { runRef, round: roundsRun, verify, runResult, diag, scores, pending, goal, epistemicValue, niche });
    directive = ev.mode === 'ATTENTION_SHIFT_NEW_BASIN' ? `${ev.directive}\n` : ''; if (directive) niche = `basin_${++shifts}`; // 转移后换新盆地标签，停滞计数才会归零
    let physicallyRestored = [];
    if (snapOn && ev.isNewBest) { if (verify.score > bestSnapScore) { saveBestSnapshot(workspace, dataDir, snapshotFiles); bestSnapScore = verify.score; } }
    else if (snapOn && ev.rollback) physicallyRestored = restoreBestSnapshot(workspace, dataDir, snapshotFiles);
    const restoreHint = physicallyRestored.length ? `\n[物理恢复·垫脚石] 磁盘上的 ${physicallyRestored.join(',')} 已被物理恢复成历史最佳版本，请在它之上微调，不要推倒重来。` : '';
    pending = ev.pending; hint = `${ev.hint}${restoreHint}${ev.proposed ? `\n[自我改造补丁·试行] ${JSON.stringify(ev.proposed)}（下轮得分不低于本轮且有证据才固化）` : ''}`;
    history.push({ round: roundsRun, handoffPatch: brief.nextPromptPatch, coderOk: runResult?.ok === true, coderSteps: runResult?.steps ?? runResult?.trace?.length ?? 0, ...(coderError ? { coderError } : {}), passed: verify.ok, score: verify.score, rootCauses: diag.rootCauses, deposited, physicallyRestored, evolution: { gate: ev.gate, rollbackToBest: ev.rollback, proposed: ev.proposed } });
    prevRun = runResult; if (coderError) break;
  }
  return finish(verify.ok);
}

/** 只读：双角色协议契约 + 最近一次自转状态（admin_api 的 GET /api/world/self-loop 用，绝不写盘） */
export function selfLoopStatus(dataDir) {
  let last = null;
  try { last = JSON.parse(fs.readFileSync(path.join(String(dataDir), LAST_FILE), 'utf8')); } catch (e) { noteFault('self_evolving_loop.5', e, null); /* 没跑过 = null */ }
  return { ok: true, readOnly: true, contract: SELF_LOOP_CONTRACT, last, evolution: evolutionArchiveSnapshot(loadEvolutionArchive(path.join(String(dataDir), 'self_evolution_archive.json'))) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  const arg = (n) => { const i = process.argv.indexOf(n); const v = i >= 0 ? process.argv[i + 1] : undefined; return v !== undefined && !v.startsWith('--') ? v : undefined; };
  const workspace = path.resolve(arg('--workspace') || process.cwd()); const dataDir = path.resolve(arg('--data-dir') || path.join(workspace, 'data'));
  const goal = arg('--goal'); const testFile = arg('--verify-test');
  if (!goal || !testFile) { console.error('用法: node tools/self_evolving_loop.mjs --goal "<目标>" --verify-test <测试文件> [--workspace <目录>] [--data-dir <目录>] [--model deepseek-chat] [--max-rounds 3]'); process.exit(2); }
  const verifyFn = () => { try { return { ok: true, output: execFileSync(process.execPath, ['--test', testFile], { cwd: workspace, encoding: 'utf8', timeout: 180000 }) }; } catch (e) { return { ok: false, output: `${e.stdout || ''}${e.stderr || ''}` }; } };
  const rep = await runSelfEvolvingLoop({ workspace, dataDir, goal, verifyFn, model: arg('--model') || 'deepseek-chat', maxRounds: Number(arg('--max-rounds')) || 3 });
  console.log(JSON.stringify(rep, null, 2)); process.exit(rep.ok ? 0 : 1);
}
