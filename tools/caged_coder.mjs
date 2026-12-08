// tools/caged_coder.mjs — 让 DeepSeek / Claude 真正物理穿过 18900 笼子写代码与跑测试的最小执行器
// 根治“workflow 绕过笼子裸跑 / 普通 fetch 没工具写不了代码”的死结：每一轮 tool_calls 都强制经过 18900 笼子受步级禁写、白盒 Diff 与轨迹结晶管束。
// 主动工具：read/edit/write/rollback_file、run_node_test、lookup_experience、query_world_graph、record_verified_lesson。
// 防作弊工位：--protect-tests 物理禁止改已有 tests/*.test.mjs；edit/write 前自动备份到内存栈，可 rollback_file 无损还原。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DECISIONS_FILE } from '../core/ab_loop.mjs';
import { isDeadEnd, readNegativeSpace } from '../core/negative_space.mjs';
import { searchExperiencesFts } from '../core/sqlite_store.mjs';
import { createWorldGraph, ingestToWorldGraph, queryWorldGraph, LAYERS } from '../core/world_experience_graph.mjs';
// 防自欺硬检查 + 实测账：check_real_wiring / run_mutation_verify 与 run_node_test 通过后的哈希链记账都走 facade（真实入口通电）
import { createWorldFacade } from '../core/world_facade.mjs';
// 圈 4（全局→主体）自诊弃权 + 圈 3（主体→全局）依赖完备工具发现：开跑前查边界/最小工具形态，收尾失败时反推根因
import { diagnoseThorns, evaluateAbstention } from '../core/vigil_self_heal.mjs';
import { discoverToolForm } from '../core/global_discovery.mjs';
// 圈 1 挑原石门控 + 圈 2 生态位自重构：开场冒泡 data/attention_bank.json 的高 STI 避坑项，run_node_test 后挑原石、记账、防臃肿
import { filterRawStone, loadAttentionBank, saveAttentionBank, bumpAttention, restructureStorageNiche } from '../core/niche_restructurer.mjs';
// 认知调度中枢：偏差向量 Δ 把关交卷 / 神经电流召回历史节点 / OPEN-DAG 折叠长链 / 3T 仲裁并行批次
import { propagateNeuralCurrent, computeDeviation, deviationStalled, deviationHint, extractExpectedFiles, createExecutionDag, advanceDagNode, dagSummary, arbitrateParallelBatch } from '../core/cognitive_hub.mjs';
// 微内核黑板：多面认知 × 情景变化流（事先/事中/事后）× 势图-工具互促 × BB1 机会主义调度，能力举手才上场，结果带 5 流走势
import { createMicrokernelBoard, registerKnowledgeSource, recordSituationDelta, attachToolToPotential, tickOpportunisticSchedule, trajectorySnapshot } from '../core/microkernel_board.mjs';
// VSM 5 通道纵流核：疏通/防震荡（System 2）与痛觉直通举手进微内核池，交卷时 System 3* 独立黑盒抽检
import { unclogSystem2, probeSystem3Star, evaluateAlgedonic } from '../core/vsm_channels.mjs';
// 自认知外部校准：置信度不信嘴吹，按「原文证据 / node_modules 是否就绪 / 历史胜率」物理封顶后再喂给弃权门禁
import { calibrateSelfConfidence } from '../core/self_calibration.mjs';
import { probeUnknownRepo } from '../core/portable_sync.mjs';
// 面向弱模型的 3 行可抄例：开场把冒泡的避坑项清场蒸馏后贴给模型；事中真实报错时由机会主义插件 worked_example_jit 即时投喂（拔掉零影响）
import { packWeakModelFeed } from '../core/worked_example_distiller.mjs';
// 逻辑再描述 + 创造桥：作为机会主义知识源挂进微内核池（举手才上场，不写死步骤）
import { redescribeChainsToLogic } from '../core/logic_redescription.mjs';
import { breakFixationCK } from '../core/creative_bridge.mjs';
// 可变形笼子：按实时信号（缺环境/低确认度/测试失败/撞越界红线/漏项）声明式算出当前笼子形态，多形态叠加，挂进微内核机会主义池
import { createMorphPolicy, evaluateCageMorph, FLOW_MODE } from '../core/adaptive_morph_cage.mjs';
import { retractPremise, createBeliefStore, assertBelief } from '../core/belief_digest.mjs';
import { createSceneWorld, applyOverlayLayer, removeOverlayLayer } from '../core/scene_world_kernel.mjs';
import { createDelWorld, applyDelEvent, checkSubjectCoherence } from '../core/multi_subject_del.mjs';
import { detectHostTools } from './detect_host_tools.mjs';
import { closureLedgerStatus } from '../core/closure_ledger.mjs';
import { entrenchmentStatus } from '../core/epistemic_entrenchment.mjs';
import { dispatchDownstreamCommand, synthesizeUpstreamReport } from '../core/mediator_governor.mjs';
import { chunkSlowTraceToFast } from '../core/three_flows.mjs';
import { assignCounterfactualCredit } from '../core/niche_restructurer.mjs';
import { buildRepoMap } from '../core/repo_map.mjs';
import { createEffectBus, emitEffects, drainStepEffects, drainBlockEffects, drainBriefEffects, busAuditReport } from '../core/effect_bus.mjs';
import { assembleBriefViaEffectBus } from './coder_brief_plugins.mjs';
import { createWorkspaceTx, preActCheck, feedRunOutcomeToAtlas, diagnoseHarnessSelf } from './act_guard.mjs';
import { composeModes } from '../core/mode_stack.mjs';

const WORKSPACE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FOLD_CHAR_BUDGET = Number(process.env.CAGE_FOLD_CHARS || 64000);
const msgChars = (ms) => list(ms).reduce((s, m) => s + String(m?.content ?? '').length, 0);
const CAGE_URL = process.env.CAGE_URL || 'http://127.0.0.1:18900/v1/chat/completions';
const CAGE_TIMEOUT_MS = 180000; // 单次请求硬上限：先于 undici 的 headersTimeout(300s) 主动掐断，再自动重试 1 次
const BACKUP_MAX = 50; // 内存备份栈上限
const TEST_FILE_RE = /^tests\/.*\.test\.mjs$/i;
const flat = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const list = (v) => (Array.isArray(v) ? v : []);
/** 长链 Context Rot 根治：把较早（最近 keepTail 条之前）的巨型 read_file 返回（>600 字）原地折成 <=120 字摘要，保留路径与 msg# 引用；折过的不再重复折 */
export function foldBigReads(messages, keepTail = 10) {
  const calls = new Map();
  for (const m of list(messages)) for (const c of list(m?.tool_calls)) { let a = {}; try { a = JSON.parse(c.function?.arguments || '{}'); } catch { /* 参数坏了就没有路径 */ } calls.set(c.id, { name: c.function?.name, rel: String(a.rel_path ?? '') }); }
  // 每个文件路径「最新一次」read_file 的原文永不折叠：刚读完的大源码（如 dns.js 16.5k 字）不能在下一步被抹成摘要，否则模型被迫重读形成死循环
  const latestByPath = new Map();
  for (let i = 0; i < list(messages).length; i++) {
    const m = messages[i];
    const c = m?.role === 'tool' ? calls.get(m.tool_call_id) : null;
    if (c?.name === 'read_file') latestByPath.set(c.rel, i);
  }
  let folded = 0;
  for (let i = 0; i < messages.length - keepTail; i++) {
    const m = messages[i];
    if (m?.role !== 'tool' || typeof m.content !== 'string' || m.content.length <= 600 || calls.get(m.tool_call_id)?.name !== 'read_file') continue;
    if (latestByPath.get(calls.get(m.tool_call_id).rel) === i) continue;
    const head = `[已折叠 read_file ${calls.get(m.tool_call_id).rel.slice(0, 50)} ${m.content.length}字 @msg#${i}] `;
    m.content = (head + flat(m.content)).slice(0, 120); folded++;
  }
  return folded;
}

function safeResolve(ws, relPath) {
  const full = path.resolve(ws, String(relPath || ''));
  if (!full.toLowerCase().startsWith(ws.toLowerCase() + path.sep)) throw new Error(`路径越界拒绝访问: ${relPath}`);
  return full;
}
/** 已存在的 tests/*.test.mjs（新建测试文件不受限，只有改动既有测试才算作弊） */
const isProtectedTest = (ws, full) => TEST_FILE_RE.test(path.relative(ws, full).split(path.sep).join('/')) && fs.existsSync(full);

const fn = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
export const TOOLS = [
  fn('read_file', '读取当前工作区内的文本文件（支持 offset/limit 行号分页读取大文件）', {
    rel_path: { type: 'string' },
    offset: { type: 'number', description: '起始行号（1-based，默认1）' },
    limit: { type: 'number', description: '最多返回行数（默认650，最大1200，大文件一次读完）' },
  }, ['rel_path']),
  fn('edit_file', '精准替换当前工作区内已有文本文件中的唯一字面片段（改前自动备份，可 rollback_file 还原）', {
    rel_path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' },
  }, ['rel_path', 'old_string', 'new_string']),
  fn('write_file', '新建或覆盖当前工作区内的文本文件（覆盖前自动备份；.mjs 写完自动做 0ms 语法预检）', {
    rel_path: { type: 'string' }, content: { type: 'string' },
  }, ['rel_path', 'content']),
  fn('rollback_file', '把最近一次 edit_file/write_file 改动前的内容原样还原（可填 rel_path 只还原该文件最近一次；改坏了就用它）', { rel_path: { type: 'string' } }),
  fn('run_node_test', '运行工作区内指定的 node --test 文件并返回真实输出', { test_files: { type: 'array', items: { type: 'string' } } }, ['test_files']),
  fn('lookup_experience', '动手前先查：从经验库（SQLite/FTS，退化到 JSON）与负空间（反链死路/禁忌）里找同类踩坑与禁忌', {
    query: { type: 'string', description: '场景/报错/打算做的动作，一句话' }, limit: { type: 'number', description: '最多返回几条（默认5）' },
  }, ['query']),
  fn('query_world_graph', '查世界经验图谱：从当前状态沿 requires/causes 找到目标状态的因果路径，并列出被 blocks 排除的死路', {
    current_states: { type: 'array', items: { type: 'string' } }, goal_state: { type: 'string' }, domain: { type: 'string' },
  }, ['goal_state']),
  fn('record_verified_lesson', '把一条经验写入 decisions.jsonl。只收带真实 test_output 的：必须是本会话 run_node_test 真实输出里的原文片段，编的一律拒收', {
    scene: { type: 'string' }, trap: { type: 'string' }, how_to_succeed: { type: 'string' },
    test_output: { type: 'string', description: '从 run_node_test 返回里原样截取的证据片段（≥20字）' }, test_file: { type: 'string' },
  }, ['scene', 'trap', 'how_to_succeed', 'test_output']),
  fn('route_compute_op', '按能力分流：给任务特征（hasError/hasCode/isVagueText/isNewRule/needUserSummary）与可选各算子历史胜率 stats，返回算子序列/降级备选，并为序列首个算子生成极简纯算力指令（payload 填该算子输入槽）', {
    frame: { type: 'object' }, stats: { type: 'object' }, payload: { type: 'object' },
  }, ['frame']),
  fn('check_real_wiring', '防自欺体检：调用 world_facade.checkArchitectureHealth 检查当前工作区，直接暴露 reverseDeps / orphans / fakeWired', {}),
  fn('grep_code', '项目认知检索：在当前工作区按正则搜符号/变量/函数定义与调用（只读，最多返回 40 条 file:line）', {
    pattern: { type: 'string' }, rel_dir: { type: 'string', description: '子目录（默认 .）' },
  }, ['pattern']),
  fn('inspect_exports', '项目拼贴目录：一键扫描指定目录下所有 .mjs 文件的精确 export 符号表与行数，先看已有轮子再拼贴复用', {
    rel_dir: { type: 'string', description: '子目录（默认 core）' },
  }),
  fn('repo_map', '结构依赖图：一次看清整个工程每个 .mjs/.js 的行数、相对 import 依赖、带完整参数签名的 export（只读，跨文件调用前先看它，别猜参数）', {
    maxFiles: { type: 'number', description: '最多列几个文件（默认 60）' },
  }),
  fn('detect_host_tools', '一键检测本机可用命令行工具（node/git/python/rg/tar/gh/docker/pwsh/curl），只读不写盘', {
    timeoutMs: { type: 'number' },
  }),
  fn('run_mutation_verify', '防假绿：对刚改完的源码文件做变异测试（> 改 >=、=== 改 !==、首个 if 守卫失效），每个变异体都重跑指定测试；变异体居然也通过 = FAKE_GREEN（测试没真测到）。跑完一定把源码还原', {
    rel_path: { type: 'string', description: '被变异的源码文件（不能是 tests/*.test.mjs）' },
    test_files: { type: 'array', items: { type: 'string' }, description: '用来杀变异体的测试文件' },
  }, ['rel_path', 'test_files']),
  fn('checkpoint_workspace', '多文件事务检查点：begin 开启 / rollback 一键整批还原本事务改过与新建的全部文件 / commit 归档。大改动前先 begin，改坏了 rollback', {
    op: { type: 'string', enum: ['begin', 'rollback', 'commit'] }, label: { type: 'string', description: 'begin 时的事务标签' },
  }, ['op']),
  fn('pre_act_check', '动作前预演并声明回滚代价：rollback_cost=irreversible 会被物理拦截；命中死路也拦截；否则返回 ALLOW + PPA 预演', {
    action: { type: 'string' }, rel_path: { type: 'string' }, rollback_cost: { type: 'string', enum: ['low', 'medium', 'high', 'irreversible'] },
  }, ['action', 'rel_path']),
];

const TRANSIENT_RE = /(UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|UND_ERR_CONNECT_TIMEOUT|ECONNRESET|ETIMEDOUT|EPIPE|socket hang up|fetch failed|TimeoutError|AbortError|aborted due to timeout|timed? ?out)/i;
/** 请求笼子：每次带 AbortSignal.timeout(180000)，响应体读取也算在超时内；瞬时超时/断连自动重试 1 次，其余错误原样抛 */
export async function cageFetch(url, init, { timeoutMs = CAGE_TIMEOUT_MS, retries = 1, fetchImpl = globalThis.fetch } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      const text = await r.text();
      return { ok: r.ok, status: r.status, text, attempts: attempt + 1 };
    } catch (e) {
      const blob = `${e?.name} ${e?.code} ${e?.cause?.code} ${e?.cause?.name} ${e?.message}`;
      if (attempt < retries && TRANSIENT_RE.test(blob)) continue;
      throw e;
    }
  }
}

const readJsonSafe = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

/** 一套工具执行器：备份栈 / 测试保护 / 真实测试输出账本都封在闭包里，互不串台 */
export function createToolExecutor({ workspace = WORKSPACE, dataDir = process.env.CAGE_DATA_DIR || path.join(workspace, 'data'), protectTests = false } = {}) {
  const ws = path.resolve(workspace);
  const backups = []; // 栈：{ rel, p, existed, content(Buffer|null), at }
  const testOutputs = []; // 本会话 run_node_test 的真实输出（record_verified_lesson 只认这里出现过的原文）

  const guardWrite = (rel) => {
    const p = safeResolve(ws, rel);
    if (protectTests && isProtectedTest(ws, p)) return { err: `Error: --protect-tests 已开启，物理禁止修改已有测试 ${rel}。测试是验收标准，改测试迎合代码就是作弊：请改源码让测试通过。` };
    return { p };
  };
  const tx = createWorkspaceTx(ws); const actGuardErrors = []; // 事务检查点；回流/自诊失败如实记账，不吞
  const backup = (rel, p) => {
    tx.recordTouch(rel, p); // 有活跃事务时登记改前快照；无事务时返回 NO_ACTIVE_TX，无副作用
    const existed = fs.existsSync(p);
    backups.push({ rel: String(rel), p, existed, content: existed ? fs.readFileSync(p) : null, at: new Date().toISOString() });
    if (backups.length > BACKUP_MAX) backups.shift();
  };
  const rollback = (rel) => {
    let i = backups.length - 1;
    if (rel) { const want = safeResolve(ws, rel); i = -1; for (let k = backups.length - 1; k >= 0; k--) if (backups[k].p === want) { i = k; break; } }
    if (i < 0) return `Error: 没有可还原的备份${rel ? `（${rel}）` : ''}`;
    const [b] = backups.splice(i, 1);
    if (b.existed) fs.writeFileSync(b.p, b.content); else fs.rmSync(b.p, { force: true });
    return `OK: rolled back ${b.rel}（${b.existed ? '已还原为改前原内容' : '改前不存在，已删除新建文件'}，栈内剩余备份 ${backups.length} 条）`;
  };

  /** 账本尾行是不是 appendHashChained 写出的链行（seq + hash + payload 俱全） */
  const chainTail = (file) => {
    try {
      const last = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim()).at(-1);
      const t = last ? JSON.parse(last) : null;
      return Boolean(t && Number.isInteger(t.seq) && typeof t.hash === 'string' && 'payload' in t);
    } catch (err) { void err; /* 账链尾读不出：按「无有效链尾」判 false，不放行 */ return false; }
  };
  let facadeInst = null;
  const getFacade = () => (facadeInst ??= createWorldFacade(dataDir)); // 懒创建：不用这几个工具就不碰 dataDir
  /** 跑 node --test：退出码 0 才算过；非 0 / 超时一律返回 Error 文本 */
  const nodeTest = (files) => {
    const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; // 嵌套 node --test 必须清掉，否则子进程静默
    try { return { code: 0, out: execFileSync(process.execPath, ['--test', ...files], { cwd: ws, encoding: 'utf8', timeout: 120000, env }) }; }
    catch (e) { return { code: e.status ?? 1, out: `Error [exit code: ${e.status ?? 1}]: ${String(e.stdout || '')}\n${String(e.stderr || e.message || e)}` }; }
  };
  /** run_node_test 退出码 0 后自动记一条真实实测账：decisions.jsonl 哈希链 + euler_field 槽位；失败如实回报，绝不吞 */
  const ledgerGreenRun = (files, out) => {
    try {
      const num = (k) => { const m = out.match(new RegExp(`(?:ℹ|#)\\s*${k}\\s+(\\d+)`)); return m ? Number(m[1]) : 0; };
      const rels = files.map((f) => path.relative(ws, f).split(path.sep).join('/'));
      const [tests, pass, fail, skipped] = [num('tests'), num('pass'), num('fail'), num('skipped')];
      const f = getFacade();
      const a = f.appendHashChained(DECISIONS_FILE, { kind: 'run_node_test_pass', testFiles: rels, tests, pass, fail, evidenceHash: `sha256:${crypto.createHash('sha256').update(out).digest('hex')}` });
      const e = f.recordEulerField({ slotId: `run_node_test:${rels.join('+')}`.slice(0, 120), errorGrad: fail, congestion: skipped, fluxIn: tests, fluxOut: pass, bedHeight: tests });
      return `\n[实测账] decisions.jsonl 哈希链：${a.ok ? `已追加 seq=${a.row.seq}` : `写入失败 ${a.reason}${a.detail ? `(${a.detail})` : ''}`}｜euler_field：${e.ok ? `已记 ${e.entry.slotId}` : `写入失败 ${e.reason}`}`;
    } catch (err) { return `\n[实测账] 记账异常：${String(err?.message || err)}`; }
  };

  /** run_node_test 跑完（成败都算，只要有真实输出）：把这次真实实测经生产三流总线扇出到 state_ledger / beliefs / scene_world 三个盘上节点 */
  const fanOutRun = (files, out, code) => {
    try {
      if (!String(out ?? '').trim()) return '';
      const rels = files.map((f) => path.relative(ws, f).split(path.sep).join('/')).join('+');
      const ref = `sha256:${crypto.createHash('sha256').update(out).digest('hex')}`;
      const passed = code === 0;
      const r = getFacade().flowBus.emitProductionEvent({
        id: `run:${ref.slice(7, 19)}`, cue: 'run_node_test', action: rels.slice(0, 120), outcome: passed ? 'pass' : 'fail', contextKey: 'caged_coder',
        verbatimRef: ref, scope: `test:${rels}`.slice(0, 120), claim: passed ? 'green' : 'red', nodeId: `run:${ref.slice(7, 19)}`, label: rels.slice(0, 120), passed,
        profile: { P: passed ? 1 : 0, C: 1, O: 0.5, L: 0.5 },
      });
      const s = (x) => (x?.skipped ? 'skip' : x?.ok === false && x.error === 'SAME_CLAIM_ACTIVE' ? 'ok(existing)' : x?.ok === false ? `fail(${x.error ?? x.reason ?? x.stage})` : 'ok'); // 同一 claim 已生效 = 幂等已确认，不是失败
      return r.ok ? `\n[三流扇出] ledger:${s(r.fannedOut.ledger)} belief:${s(r.fannedOut.belief)} scene:${s(r.fannedOut.scene)}` : `\n[三流扇出] 拒收 ${r.error}`;
    } catch (err) { return `\n[三流扇出] 异常：${String(err?.message || err)}`; }
  };

  /** 圈 1+2：run_node_test 跑完先过挑原石门控；失败 → 避坑项高 STI 冒泡，成功 → 稳步衰减；再跑一次生态位手术防臃肿。账本出错不影响主循环 */
  const nicheFile = path.join(dataDir, 'attention_bank.json');
  const updateNiche = (files, out, code) => {
    try {
      const rels = files.map((f) => path.relative(ws, f).split(path.sep).join('/')).join('+');
      const id = `avoid:${rels}`.slice(0, 120);
      const ref = `sha256:${crypto.createHash('sha256').update(String(out)).digest('hex')}`;
      const bank = loadAttentionBank(nicheFile);
      const known = [...Object.values(bank.items), ...Object.values(bank.archived)].map((i) => i?.cue);
      const stone = filterRawStone({ verbatimRef: ref, cue: id, surprisal: code === 0 ? (bank.items[id] ? 0.6 : 0.1) : 0.8, interventional: backups.length > 0 }, known);
      if (code !== 0 && stone.keep) bumpAttention(bank, id, 3, { kind: 'avoid', cue: id, verbatimRef: ref, text: errSig('run_node_test', out).replace(/^[^:]*:/, '') });
      else if (code === 0 && bank.items[id]) bumpAttention(bank, id, -1);
      const r = restructureStorageNiche(bank);
      saveAttentionBank(nicheFile, bank);
      return `\n[生态位] 原石:${stone.keep ? stone.reason : `过滤(${stone.reason})`}｜活跃 ${r.kept}｜本轮冷归档 ${r.archivedNow.length}`;
    } catch (err) { return `\n[生态位] 异常：${String(err?.message || err)}`; }
  };

  function execTool(name, args = {}) {
    try {
      if (name === 'read_file') {
        const p = safeResolve(ws, args.rel_path);
        const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
        const start = Math.max(1, Number(args.offset) || 1);
        const limit = Math.max(10, Math.min(1200, Number(args.limit) || 650));
        const slice = lines.slice(start - 1, start - 1 + limit).map((l, i) => `${start + i}: ${l}`).join('\n');
        return `[${args.rel_path} lines ${start}-${Math.min(lines.length, start - 1 + limit)} of ${lines.length}]\n${slice}`;
      }
      if (name === 'edit_file') {
        const g = guardWrite(args.rel_path); if (g.err) return g.err;
        const src = fs.readFileSync(g.p, 'utf8');
        const oldStr = String(args.old_string ?? '');
        const newStr = String(args.new_string ?? '');
        // Windows 克隆的 CRLF 文件：read_file 给 LLM 的是 LF，原样匹配必败 → 退而按 LF 规范化匹配，写回时还原磁盘原换行风格
        let base = src; let needle = oldStr; let repl = newStr; let restoreCrlf = false;
        if (oldStr && !src.includes(oldStr) && src.includes('\r\n')) {
          base = src.replace(/\r\n/g, '\n'); needle = oldStr.replace(/\r\n/g, '\n'); repl = newStr.replace(/\r\n/g, '\n'); restoreCrlf = true;
        }
        if (!needle || !base.includes(needle)) {
          const lineNoHint = /^\s*\d+: /m.test(oldStr) ? '（提示：old_string 疑似带了 read_file 的行号前缀如 "12: "，行号前缀不是文件内容，请去掉）' : '';
          return `Error: old_string 未在 ${args.rel_path} 中找到${lineNoHint}`;
        }
        const parts = base.split(needle);
        if (parts.length > 2) return `Error: old_string 在 ${args.rel_path} 中出现 ${parts.length - 1} 次，请提供更具体上下文`;
        backup(args.rel_path, g.p);
        const merged = parts.join(repl);
        fs.writeFileSync(g.p, restoreCrlf ? merged.replace(/\n/g, '\r\n') : merged, 'utf8');
        let synWarn = '';
        if (/\.[cm]?js$/i.test(g.p)) { try { execFileSync(process.execPath, ['--check', g.p], { stdio: 'pipe', timeout: 5000 }); } catch (e) { synWarn = ` ⚠️ 语法预检失败: ${String(e.stderr || e.message).slice(0, 180)}`; } }
        return `OK: edited ${args.rel_path}（已备份改前内容，可 rollback_file 还原；备份栈 ${backups.length} 条）${synWarn}`;
      }
      if (name === 'write_file') {
        const g = guardWrite(args.rel_path); if (g.err) return g.err;
        backup(args.rel_path, g.p);
        fs.mkdirSync(path.dirname(g.p), { recursive: true });
        fs.writeFileSync(g.p, String(args.content ?? ''), 'utf8');
        let synWarn = '';
        if (/\.[cm]?js$/i.test(g.p)) { try { execFileSync(process.execPath, ['--check', g.p], { stdio: 'pipe', timeout: 5000 }); } catch (e) { synWarn = ` ⚠️ 语法预检失败: ${String(e.stderr || e.message).slice(0, 180)}`; } }
        return `OK: wrote ${args.rel_path} (${Buffer.byteLength(String(args.content ?? ''))} bytes)（已备份改前内容，可 rollback_file 还原；备份栈 ${backups.length} 条）${synWarn}`;
      }
      if (name === 'grep_code') {
        const base = args.rel_dir && args.rel_dir !== '.' ? safeResolve(ws, args.rel_dir) : ws;
        let re; try { re = new RegExp(String(args.pattern || ''), 'i'); } catch { return 'Error: 无效正则表达式'; }
        const hits = [];
        const walk = (d) => {
          if (hits.length >= 40) return;
          for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            if (e.name === 'node_modules' || e.name === '.git' || e.name === 'backups') continue;
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p);
            else if (/\.(?:mjs|js|ts|json|md|html|txt)$/i.test(e.name)) {
              const rel = path.relative(ws, p).replaceAll('\\', '/');
              fs.readFileSync(p, 'utf8').split(/\r?\n/).forEach((ln, idx) => {
                if (hits.length < 40 && re.test(ln)) hits.push(`${rel}:${idx + 1}: ${ln.trim().slice(0, 120)}`);
              });
            }
          }
        };
        if (fs.existsSync(base)) {
          if (fs.statSync(base).isFile()) {
            const rel = path.relative(ws, base).replaceAll('\\', '/');
            fs.readFileSync(base, 'utf8').split(/\r?\n/).forEach((ln, idx) => {
              if (hits.length < 40 && re.test(ln)) hits.push(`${rel}:${idx + 1}: ${ln.trim().slice(0, 120)}`);
            });
          } else walk(base);
        }
        return hits.length ? hits.join('\n') : '(无匹配)';
      }
      if (name === 'inspect_exports') {
        const relDir = String(args.rel_dir || 'core');
        const base = relDir === '.' ? ws : safeResolve(ws, relDir);
        if (!fs.existsSync(base)) return `Error: 目录不存在 ${relDir}`;
        const rows = [];
        for (const e of fs.readdirSync(base, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          if (!e.isFile() || !/\.[cm]?js$/i.test(e.name)) continue;
          const p = path.join(base, e.name);
          const s = fs.readFileSync(p, 'utf8');
          const exps = [...s.matchAll(/export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z0-9_]+)/g)].map((m) => m[1]);
          rows.push(`${path.relative(ws, p).replaceAll('\\', '/')} (${s.split(/\r?\n/).length}行): ${exps.join(', ') || '(无具名导出)'}`);
        }
        return rows.join('\n') || '(无 .mjs 文件)';
      }
      if (name === 'repo_map') { const m = buildRepoMap(ws, { maxFiles: Number(args.maxFiles) > 0 ? Number(args.maxFiles) : 60 }); return `fileCount=${m.fileCount} edgeCount=${m.edgeCount}\n${m.promptText}`; }
      if (name === 'detect_host_tools') return JSON.stringify(detectHostTools({ timeoutMs: args.timeoutMs }));
      if (name === 'rollback_file') return rollback(args.rel_path);
      if (name === 'checkpoint_workspace') {
        const op = String(args.op ?? ''); const r = op === 'begin' ? tx.beginCheckpoint(args.label) : op === 'rollback' ? tx.rollbackCheckpoint() : op === 'commit' ? tx.commitCheckpoint() : { ok: false, error: 'op 只能是 begin/rollback/commit' };
        return r.ok ? JSON.stringify(r) : `Error: ${r.error}`;
      }
      if (name === 'pre_act_check') {
        const r = preActCheck({ action: args.action, relPath: args.rel_path, rollbackCost: args.rollback_cost ?? 'low', deadEndCheck: isDeadEnd(dataDir, { pre: [], action: String(args.action ?? '') }) });
        return r.ok ? JSON.stringify(r) : `Error: ${r.verdict} ${r.reason}`;
      }
      if (name === 'run_node_test') {
        const files = list(args.test_files).map((f) => safeResolve(ws, f));
        if (!files.length) return 'Error: test_files 不能为空';
        const { code, out } = nodeTest(files);
        testOutputs.push(out);
      if (fs.existsSync(path.join(dataDir, 'world_atlas.json')) || process.env.CAGE_ATLAS_FEED === '1') { // 仅在活世界模型已存在/显式开启时回流，只读测试不被污染
        try { feedRunOutcomeToAtlas(dataDir, { files: files.map((f) => path.relative(ws, f).split(path.sep).join('/')), passed: code === 0, errorSig: code === 0 ? '' : String(out).slice(-8000), ref: `sha256:${crypto.createHash('sha256').update(out).digest('hex')}` }); } catch (e) { actGuardErrors.push(`feedRunOutcomeToAtlas: ${String(e?.message || e)}`); }
      }
        return out.slice(-4000) + (code === 0 ? ledgerGreenRun(files, out) : '') + fanOutRun(files, out, code) + updateNiche(files, out, code);
      }
      if (name === 'route_compute_op') {
        const { routeCapability, buildOperatorPrompt } = getFacade().stripper;
        const route = routeCapability(args.frame || {}, args.stats || {});
        return JSON.stringify({ ...route, prompt: buildOperatorPrompt(route.ops[0], args.payload || {}) }, null, 1).slice(0, 6000);
      }
      if (name === 'check_real_wiring') return JSON.stringify(getFacade().checkArchitectureHealth(ws), null, 1);
      if (name === 'run_mutation_verify') {
        const g = safeResolve(ws, args.rel_path);
        const relOf = (p) => path.relative(ws, p).split(path.sep).join('/');
        if (TEST_FILE_RE.test(relOf(g))) return 'Error: run_mutation_verify 只对源码做变异，不能变异测试文件本身';
        const tf = list(args.test_files).map((f) => safeResolve(ws, f));
        if (!tf.length) return 'Error: test_files 不能为空';
        const original = fs.readFileSync(g, 'utf8');
        backup(args.rel_path, g); // 兜底：进程中途被杀也能 rollback_file 还原
        let runs = 0; let res;
        const runner = (code) => { runs++; fs.writeFileSync(g, code, 'utf8'); return nodeTest(tf).code === 0; };
        try { res = getFacade().verify_gate.mutationCheck(original, runner); }
        finally { fs.writeFileSync(g, original, 'utf8'); } // 无论成败，源码必须原样还原
        const survived = res.survivedMutants.map(({ kind, code }) => {
          let at = 0; while (at < original.length && original[at] === code[at]) at++;
          return { kind, line: original.slice(0, at).split('\n').length, snippet: code.slice(Math.max(0, at - 40), at + 60) };
        });
        return JSON.stringify({ file: relOf(g), testFiles: tf.map(relOf), testRuns: runs, restored: fs.readFileSync(g, 'utf8') === original, ok: res.ok, verdict: res.verdict, total: res.total ?? 0, survivedMutants: survived }, null, 1).slice(0, 6000);
      }
      if (name === 'lookup_experience') {
        const q = flat(args.query);
        if (!q) return 'Error: query 不能为空';
        const hits = searchExperiencesFts(dataDir, q, Number(args.limit) || 5);
        const dead = isDeadEnd(dataDir, { pre: [], action: q });
        const ns = readNegativeSpace(dataDir);
        const low = q.toLowerCase();
        const taboos = ns.taboos.filter((t) => String(t.pattern || '').split('|').some((tok) => tok.trim() && low.includes(tok.trim().toLowerCase()))).slice(0, 5);
        return JSON.stringify({ query: q, engine: hits.engine, experienceCount: hits.count, experiences: hits.hits, negativeSpace: { deadEnd: dead.dead, kind: dead.kind || '', reason: dead.reason || '', matchedTaboos: taboos.map((t) => ({ pattern: t.pattern, reason: t.reason })), antiChainsTotal: ns.antiChains.length } }, null, 1).slice(0, 6000);
      }
      if (name === 'query_world_graph') {
        const goal = flat(args.goal_state);
        if (!goal) return 'Error: goal_state 不能为空';
        let records = readJsonSafe(path.join(dataDir, 'world_graph_records.json'), null);
        if (!Array.isArray(records)) {
          // 没有专门的图谱记录就从经验库现拆：场景 = 前置状态，做法 = 动作，踩坑 = failureModes
          records = list(readJsonSafe(path.join(dataDir, 'experiences_data.json'), [])).map((c, i) => ({ id: String(c.id || `EXP-${i + 1}`), domain: String(c.domain || 'general'), scenario: String(c.scene || c.title || `s${i}`), preStates: [String(c.scene || c.title || '')].filter(Boolean), action: String(c.howToSucceed || ''), postStates: [`solved:${String(c.scene || c.title || i)}`], failureModes: [String(c.trap || '')].filter(Boolean) }));
        }
        const graph = ingestToWorldGraph(createWorldGraph(), records);
        const res = queryWorldGraph(graph, { domain: args.domain || null, currentStates: list(args.current_states).map(String), goalState: goal });
        const layers = Object.values(LAYERS).map((l) => [l, [...graph.nodes.values()].filter((n) => n.layer === l).length]);
        return JSON.stringify({ goal, nodes: graph.nodes.size, edges: graph.edges.length, layers: Object.fromEntries(layers), ...res }, null, 1).slice(0, 6000);
      }
      if (name === 'record_verified_lesson') {
        const scene = flat(args.scene), trap = flat(args.trap), how = flat(args.how_to_succeed), ev = flat(args.test_output);
        if (!scene || !trap || !how) return 'Error: scene / trap / how_to_succeed 都必须写清';
        if (ev.length < 20) return 'Error: test_output 太短（<20字），不是真实测试输出，拒收';
        const real = testOutputs.find((o) => flat(o).includes(ev));
        if (!real) return `Error: test_output 不是本会话 run_node_test 的真实输出原文片段（本会话已跑 ${testOutputs.length} 次测试），拒收。先真跑测试，再从返回里原样截取证据。`;
        const passed = /(?:ℹ|#)\s*fail\s+0\b/.test(real) && !/^Error \[exit code/.test(real.trim());
        const row = { ts: new Date().toISOString(), bucket: 'verified_lesson', chainId: '', success: passed, reward: 0, kind: 'verified_lesson', lesson: { scene, trap, howToSucceed: how }, evidence: { testFile: flat(args.test_file), testOutput: ev.slice(0, 600), sha: crypto.createHash('sha256').update(real).digest('hex').slice(0, 12) } };
        fs.mkdirSync(dataDir, { recursive: true });
        const ledger = path.join(dataDir, DECISIONS_FILE);
        // 账本尾行已是哈希链行时必须接着走链：裸 append 一行会让 verifyHashChain 报 CHAIN_BROKEN，也会让后面的实测账再也写不进去
        if (chainTail(ledger)) {
          const w = getFacade().appendHashChained(DECISIONS_FILE, row);
          if (!w.ok) return `Error: 哈希链账本写入失败 ${w.reason}${w.detail ? `(${w.detail})` : ''}`;
        } else fs.appendFileSync(ledger, `${JSON.stringify(row)}\n`, 'utf8');
        return `OK: 已写入 ${DECISIONS_FILE}（证据校验通过，该次测试${passed ? '全绿' : '含失败'}，sha ${row.evidence.sha}）`;
      }
      return `Error: unknown tool ${name}`;
    } catch (e) {
      return `Error [exit code: ${e.status ?? 1}]: ${String(e.stdout || '')}\n${String(e.stderr || e.message || e)}`.slice(0, 3500);
    }
  }
  return { execTool, backups, testOutputs, actGuardErrors, tx, dataDir, workspace: ws, engineer: () => getFacade().createEngineer() }; // 有自主性的工程师个体：经 facade 端口取，账落 dataDir
}

/** 工具报错签名：去掉数字/耗时后取一行，让“同一个错”在多次重试里签名一致（SOAR 僵局判定用） */
const errSig = (name, out) => {
  const lines = String(out).split('\n').map((l) => l.trim()).filter(Boolean);
  const hit = lines.find((l) => /^(?:✖|not ok|AssertionError|\w*Error\b)/.test(l)) || lines[0] || '';
  return `${name}:${hit.replace(/\d+(?:\.\d+)?/g, '#').slice(0, 80)}`;
};
/** 测试输出内容签名：抹掉耗时/时间戳噪声后做 FNV-1a 哈希，原样报错签名一致、报错内容变了签名才变 */
export const testOutSig = (out) => {
  const s = String(out).replace(/\(\d+(?:\.\d+)?ms\)/g, '').replace(/duration_ms\s+[\d.]+/g, '').replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z?/g, '').slice(-1500);
  let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return `${s.length}:${h.toString(16)}`;
};
const MAX_GATE_BOUNCE = 2; // 交卷硬闸最多打回 2 次，防死循环
const MAX_DEV_BOUNCE = 3; // 偏差 Δ 未收敛的交卷最多再打回 3 次；仍未收敛就如实 ok:false，绝不假报成功
const EDIT_TOOLS = new Set(['edit_file', 'write_file']); // 连续只调这类工具不跑测 = 在盲改
const READ_ONLY_TOOLS = new Set(['read_file', 'grep_code', 'inspect_exports', 'lookup_experience']); // 只读工具集：停止空读计数与 BLOCK_TOOL 共用
const HALT_STALL_STEPS = 4; // 停滞/盲改被注入阻尼后仍连续 4 步没缩小，痛觉直通线停机，不再白烧步数

/** 圈 3 注册表：由真实 TOOLS 派生（id=工具名=能力名），前置/Mode 提示是显式声明，不靠猜 */
const TOOL_META = { edit_file: ['read_file', 'builder'], write_file: ['read_file', 'builder'], rollback_file: ['read_file', 'builder'], run_node_test: ['read_file', 'qa'], run_mutation_verify: ['run_node_test', 'qa'], check_real_wiring: ['', 'cicd'], record_verified_lesson: ['run_node_test', 'librarian'], lookup_experience: ['', 'librarian'], query_world_graph: ['', 'librarian'], read_file: ['', 'architect'], grep_code: ['', 'architect'], inspect_exports: ['', 'architect'], detect_host_tools: ['', 'architect'], route_compute_op: ['', 'product'], repo_map: ['', 'architect'], checkpoint_workspace: ['read_file', 'builder'], pre_act_check: ['read_file', 'builder'] };
const TOOL_REGISTRY = TOOLS.map((t) => { const [req, mode] = TOOL_META[t.function.name] || ['', '']; return { id: t.function.name, caps: [t.function.name], requires: req ? [req] : [], modeHint: mode ? [mode] : [], cost: 1 }; });
function preflight(task, eng, workspace) {
  const disp = dispatchDownstreamCommand(String(task || ''));
  const subText = disp.ok && Array.isArray(disp.subTasks) ? disp.subTasks.map((s) => s.text).join(' ') : String(task || '');
  const caps = ['read_file'];
  if (/搜|查符号|export|拼贴|grep/i.test(subText)) caps.push('grep_code', 'inspect_exports');
  if (/改|写|新建|修|edit|write|fix|导出/i.test(subText)) caps.push('edit_file');
  if (/测试|test|绿/i.test(subText)) caps.push('run_node_test');
  if (/通电|wiring|孤儿|假接入/i.test(subText)) caps.push('check_real_wiring');
  if (/变异|mutation|假绿/i.test(subText)) caps.push('run_mutation_verify');
  if (/经验|教训|lesson/i.test(subText)) caps.push('lookup_experience');
  let selfModel; try { selfModel = eng?.loadSelfModel(); } catch { selfModel = undefined; }
  const domain = Object.keys(selfModel?.domains || {}).find((d) => (selfModel.weakDomains || []).includes(d) && String(task).includes(d)) || 'general';
  let probe = null; try { probe = probeUnknownRepo(workspace); } catch { /* 探不到就按环境就绪处理，不拦任务 */ }
  const dm = selfModel?.domains && Object.hasOwn(selfModel.domains, domain) ? selfModel.domains[domain] : null;
  const n = Number(dm?.n) || 0;
  const wins = dm?.rate !== undefined && dm?.rate !== null && Number.isFinite(Number(dm.rate)) ? Number(dm.rate) * n : Number(dm?.wins) || 0;
  // 确认度不再靠写死字数，而由统御官意图清晰度（!needConfirm）+ 环境就绪 + 历史胜率综合校准
  const calibration = calibrateSelfConfidence({ verbalConfidence: 1, domainHistory: { n, wins }, envReady: probe?.missingNodeModules !== true, hasVerbatimEvidence: disp.ok && !disp.needConfirm });
  const boundaryCheck = evaluateAbstention({ domain, confirmationC: calibration.calibrated, selfModel, availableTools: TOOL_REGISTRY, requiredCapabilities: caps });
  return { boundaryCheck, toolForm: discoverToolForm(TOOL_REGISTRY, caps), calibration, envReady: probe?.missingNodeModules !== true, dispatch: disp };
}

export async function runCagedCodingTask({ model = 'deepseek-chat', task, maxSteps = 8, protectTests = false, dataDir, workspace, fetchImpl, activeStrategy = null } = {}) {
  const exec = createToolExecutor({ protectTests, ...(dataDir ? { dataDir } : {}), ...(workspace ? { workspace } : {}) });
  // 自迭代策略真生效：阅读瘫痪阈值 / 自动事务检查点 / 按状况叠加多 Mode（三头六臂）
  const readCap = Math.max(2, Number(activeStrategy?.maxReadStreak) || 4);
  const autoTx = activeStrategy?.requireCheckpoint === true ? exec.tx.beginCheckpoint('auto_strategy_tx') : null;
  const modeIds = ['builder', 'librarian'];
  if (activeStrategy?.exploreMode === 'divergent' || /架构|优化|重构|architect|refactor|optimi[sz]e/i.test(String(task))) modeIds.push('architect');
  const composedModes = composeModes(modeIds, { touchedUi: /UI|界面|前端|按钮|页面|面板|frontend/i.test(String(task)) });
  // 有自主性的工程师个体：同一任务重启续跑（目标栈/死路持久化），个体自己的账出错绝不拖垮主任务
  let eng = null;
  try { eng = exec.engineer(); eng.setGoal(task); } catch { eng = null; }
  const brief0 = (() => { try { return eng ? eng.buildFocusedBrief() : ''; } catch (err) { void err; /* 非关键只读降级：简报生成失败当无简报 */ return ''; } })();
  // 圈 4 + 圈 3：开跑前一次边界自检（弃权门禁）+ 最小完备工具形态（只把摘要写进开场上下文，不拦任务）
  const { boundaryCheck, toolForm, calibration, envReady, dispatch } = preflight(task, eng, exec.workspace);
  // 工具遥测：只记 工具名 → { calls, fails, totalMs }，累加落盘 dataDir/tool_telemetry.json；不存任何参数/输出文本，落盘失败不拦任务
  const telemetryFile = path.join(exec.dataDir, 'tool_telemetry.json'); const runStats = {};
  const bump = (o, k, failed, ms) => { const s = (o[k] ??= { calls: 0, fails: 0, totalMs: 0 }); s.calls = (Number(s.calls) || 0) + 1; s.fails = (Number(s.fails) || 0) + (failed ? 1 : 0); s.totalMs = (Number(s.totalMs) || 0) + Math.max(0, ms | 0); };
  const recordTool = (name, failed, ms) => {
    const k = String(name || 'unknown').slice(0, 60); bump(runStats, k, failed, ms);
    try { const all = readJsonSafe(telemetryFile, {}); const a = (all && typeof all === 'object' && !Array.isArray(all)) ? all : {}; bump(a, k, failed, ms); fs.mkdirSync(exec.dataDir, { recursive: true }); fs.writeFileSync(telemetryFile, JSON.stringify(a, null, 1)); } catch { /* 遥测落盘失败不影响主任务 */ }
  };
  const toolStatsNow = () => JSON.parse(JSON.stringify(runStats));
  let lastTestOutSig = ''; let madeProgress = false; // 上次测试输出签名 / 本步是否有实质进展（真编辑或测试输出变了）
 let editStreak = 0; let stallStreak = 0; // 连续只改不测的步数 / 连续停滞步数
  let readOnlyStreak = 0; // 连续只读（read_file/grep_code/inspect_exports/lookup_experience）零编辑的步数；调了 edit_file/write_file 立刻清零
  // 开场全部简报：每个认知器官是 coder_brief_plugins 里的一条声明式插件，统一经 effect_bus 的 INJECT_BRIEF 发射并一处排空拼出 brief
  const { brief, injectedBriefSections, bankAvoid, nicheBubble } = assembleBriefViaEffectBus({ workspace: exec.workspace, dataDir: exec.dataDir, task, brief0, toolForm, boundaryCheck, calibration, dispatch });
  // 多 Mode 叠加结果经 effect_bus 的 INJECT_BRIEF 真注入开场简报（modes / gates / strict）
  const modeBus = createEffectBus();
  emitEffects(modeBus, 'mode_stack', { effects: [{ kind: 'INJECT_BRIEF', section: 'mode_stack', priority: 90, text: `[多Mode叠加·三头六臂] modes=${composedModes.modes.join('+')} strict=${composedModes.strict} 必过门禁=${composedModes.gates.join(',')}${composedModes.writable ? '' : ' (只读)'}${activeStrategy ? ` | 自迭代策略=${JSON.stringify(activeStrategy)}` : ''}` }] });
  const modeBrief = drainBriefEffects(modeBus, { maxChars: 800 }).text;
  const messages = [{ role: 'user', content: `${task}\n\n[工程师个体·聚焦工作窗]\n${brief}\n${modeBrief}` }];
  const events = []; let sawFail = false; // events = 本轮真实事件流（工具成败/门禁打回/步数耗尽），收尾失败时交给 VIGIL 反推根因
  const selfDiagnosis = () => (sawFail || events.some((e) => e.ok === false) ? { selfDiagnosis: { boundaryCheck, ...diagnoseThorns(events) } } : {});
  const trace = []; const edited = new Set(); let greenAfterEdit = false; let wired = false; let bounces = 0;
  // 认知中枢：任务里明确要求交付的文件 = 期望态；每步实地读磁盘算偏差 Δ，OPEN-DAG 折叠长链
  const expectedFiles = extractExpectedFiles(task); let devBounces = 0; let wiringOk = true; const mags = [];
  const dag = createExecutionDag(String(task).slice(0, 60));
  // requireTest 只在任务点名了交付物时强制：纯问答/只读任务没有“期望态”，Δ 恒收敛；改了文件没跑测的老口径仍由 checkDeliveryGate 管
  const deviationNow = () => computeDeviation({ workspaceDir: exec.workspace, expectedFiles, ranGreenTest: greenAfterEdit, requireTest: expectedFiles.length > 0 || morphFlags.testFailed, wiredOk: wiringOk });
  // 微内核：能力不排固定顺序，各自带触发谓词，黑板每个阶段只调度“举手”的；黑板自己的账出错绝不拖垮主任务
  const board = createMicrokernelBoard(task); let lastMag = null;
  const miss = (b) => b.cognition.env.missing ?? [];
  const closureNow = () => { try { return closureLedgerStatus(exec.dataDir).closureGate; } catch (err) { void err; /* 非关键只读降级：账本读不出当未知 */ return null; } }; // 未闭环账本只读闸；读不出来不拖垮主任务
  registerKnowledgeSource(board, { id: 'vigil', circle: 'risk', canTrigger: (b) => b.cognition.risk.failed === true, urgency: () => 0.9, run: () => ({ thornCount: diagnoseThorns(events).thornCount }) });
  registerKnowledgeSource(board, { id: 'state_compiler', circle: 'env', canTrigger: (b) => miss(b).length > 0, urgency: (b) => Math.min(1, miss(b).length / 5), run: (b) => ({ gaps: miss(b).slice(0, 6) }) });
  registerKnowledgeSource(board, { id: 'niche', circle: 'self', canTrigger: (b) => b.phase === 'pre' && Boolean(nicheBubble), urgency: () => 0.4, run: () => ({ bubble: nicheBubble.slice(0, 120) }) });
  // 事中即时投喂：只在真实报错（risk.failed）且账本里有词面命中的避坑项（且没喂过）时举手；一路顺风 0 执行
  const effectBus = createEffectBus(); // 统一类型效应总线：器官只 emit，每步末尾 drainStepEffects 一处注入
  const jitFed = new Set();
  let creativeInjectedCount = 0; let jitInjectedCount = 0; let logicDistilledCount = 0; // activeEffects 起作用实证账：真注入/真落盘才 +1
  const lastErr = () => String(events.filter((e) => e.ok === false).at(-1)?.error ?? '');
  const jitFeed = () => packWeakModelFeed(bankAvoid.filter((i) => !jitFed.has(i.id)), { contextKey: 'caged_coder', triggerError: lastErr(), maxItems: 2, minHit: 1 });
  registerKnowledgeSource(board, { id: 'worked_example_jit', circle: 'risk', canTrigger: (b) => b.cognition.risk.failed === true && jitFeed().count > 0, urgency: () => 0.7, run: () => {
    const f = jitFeed(); f.examples.forEach((e) => jitFed.add(e.id));
    emitEffects(effectBus, 'worked_example_jit', f.promptText
      ? { effects: [{ kind: 'INJECT_STEP', section: 'worked_example_jit', priority: 70, text: `[对症3行可抄例] 刚才的报错在避坑账本里有同类，照抄：\n${f.promptText}` }] }
      : { noOp: true });
    return { fed: f.examples.map((e) => e.id) };
  } });
  // VSM：状态哈希/偏差轨迹由 tickBoard 逐步累积；谁举手谁上——没震荡/没撞红线时这两个能力 0 执行
  const vsmHashes = []; const vsmMags = []; let vsmRedline = false; let lastProbe = null;
  const vsmUnclog = () => unclogSystem2({ stateHashes: vsmHashes, magnitudes: vsmMags, errorRate: events.length ? events.filter((e) => e.ok === false).length / events.length : 0 });
  const vsmSummary = () => {
    try {
      lastProbe = probeSystem3Star({ expectedFiles, presentFiles: expectedFiles.filter((f) => fs.existsSync(path.join(exec.workspace, f))), testPassed: !(edited.size > 0 || expectedFiles.length > 0) || greenAfterEdit, wiringOk });
      return { probe: lastProbe, unclog: vsmUnclog(), algedonic: evaluateAlgedonic({ redlineHit: vsmRedline, auditFailed: !lastProbe.ok }) };
    } catch (err) { void err; /* 非关键只读降级：VSM 摘要算不出当无摘要 */ return null; }
  };
  registerKnowledgeSource(board, { id: 'vsm_unclog', circle: 'risk', canTrigger: () => vsmUnclog().clogged, urgency: () => 0.8, run: () => vsmUnclog() });
  registerKnowledgeSource(board, { id: 'vsm_algedonic', circle: 'risk', canTrigger: () => evaluateAlgedonic({ redlineHit: vsmRedline, auditFailed: lastProbe ? !lastProbe.ok : false }).escalate, urgency: () => 1, run: () => evaluateAlgedonic({ redlineHit: vsmRedline, auditFailed: lastProbe ? !lastProbe.ok : false }) });
  // 可变形笼子：每步用实时信号重算形态；全没命中 = FLOW_OPEN 不举手（0 执行）。只报告形态与被堵能力，不改主循环行为
  const morphPolicy = createMorphPolicy(); const morphFlags = { testFailed: false, fakeGreen: false };
  const morphNow = () => {
    try {
      let omitted = 0; try { omitted = deviationNow().missing.length; } catch { /* 偏差算不出就当没漏项 */ }
      return evaluateCageMorph(morphPolicy, { envReady, confirmationC: calibration.calibrated, testFailed: morphFlags.testFailed, mutationFakeGreen: morphFlags.fakeGreen, pathEscapeHit: vsmRedline, omittedCommitCount: omitted });
    } catch (err) { void err; /* 非关键只读降级：笼子形态算不出当无形态 */ return null; }
  };
  registerKnowledgeSource(board, { id: 'adaptive_morph_cage', circle: 'risk', canTrigger: () => { const m = morphNow(); return Boolean(m?.ok) && m.primaryMode !== FLOW_MODE; }, urgency: () => (morphNow()?.escalate ? 1 : 0.55), run: () => { const m = morphNow(); return { activeModes: m.activeModes, blocked: m.blockedCapabilities }; } });
  // 逻辑再描述：真实工具成败事件够 4 条且出现过失败才举手，把事件链归纳成规则（缺出处的事件核自己会拒收）
  registerKnowledgeSource(board, { id: 'logic_redescription', circle: 'self', canTrigger: (b) => b.cognition.risk.failed === true && events.length >= 4, urgency: () => 0.5, run: () => {
    const r = redescribeChainsToLogic(events.map((e, i) => ({ id: `ev${i}`, verbatimRef: `event#${i}`, action: String(e.source || 'gate'), pre: [], post: e.ok === false ? [] : ['ok'], failed: e.ok === false })), { minSupport: 2 });
    return { rules: r.rules.length, pending: r.pendingObservation.length };
  } });
  // 创造桥：停滞已连续 2 步没缩小 = 固着僵局，举手做 C-K 破固着（路径越界/物理禁止是硬红线，绝不松弛）
  registerKnowledgeSource(board, { id: 'creative_bridge', circle: 'risk', canTrigger: () => stallStreak >= 2, urgency: () => 0.6, run: () => {
    const err = lastErr(); const r = breakFixationCK({ assumptions: [err] }, { goal: String(task).slice(0, 60), blockedBy: [err] }, { hardRedlines: ['路径越界', '物理禁止'] });
    const prompts = (r.conceptPrompts ?? []).slice(0, 2);
    const ptxt = prompts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).filter(Boolean).join('；');
    emitEffects(effectBus, 'creative_bridge', ptxt // 本步末尾真注入 messages，不再算完就扔
      ? { effects: [{ kind: 'INJECT_STEP', section: 'creative_bridge', priority: 60, text: `[创造桥·破固着建议] 已连续停滞，换个角度（硬红线不松弛）：${ptxt}` }] }
      : { noOp: true });
    return { relaxed: r.relaxed ?? [], locked: r.locked ?? [], prompts };
  } });
  // 慢转快 Chunking + 统御官上行防漏核销 + 反事实信用：仅在 post 收尾阶段举手，绝不平时瞎跑
  registerKnowledgeSource(board, { id: 'three_flows_chunk', circle: 'learning', canTrigger: (b) => b.phase === 'post' && greenAfterEdit && trace.length >= 3, urgency: () => 0.5, run: () => {
    const steps = trace.flatMap((t) => list(t.toolCalls).map((tool) => ({ action: tool, ok: true })));
    return chunkSlowTraceToFast({ id: `tr:${Date.now()}`, steps, passed: true, verbatimRef: `trace#steps:${trace.length}` });
  } });
  registerKnowledgeSource(board, { id: 'closure_ledger', circle: 'metacog', canTrigger: () => closureNow()?.canSwitchTopic === false, urgency: () => 0.9, run: () => {
    const g = closureNow(); // 盘上有 MUST_CLOSE 未闭环项：举手预警（只读，不写盘）
    return { canSwitchTopic: g.canSwitchTopic, tension: g.tension, blocking: g.blockingLoops.map((l) => l.id) };
  } });
  const entrenchNow = () => { try { return entrenchmentStatus(exec.dataDir); } catch (err) { void err; /* 非关键只读降级：信念快照读不出当未知 */ return null; } }; // 信念权重只读快照；读不出来不拖垮主任务
  registerKnowledgeSource(board, { id: 'epistemic_entrenchment', circle: 'metacog', canTrigger: () => (entrenchNow()?.highWeightCount ?? 0) > 0, urgency: () => 0.6, run: () => {
    const e = entrenchNow(); // 盘上有高权重信念：举手提醒被骂/施压时先剥离情绪、只认带出处的反证（只读，不写盘）
    return { entrenchment: { highWeightCount: e.highWeightCount, byTier: e.byTier, top: e.highWeight.slice(0, 3).map((b) => ({ id: b.id, weight: b.weight, tier: b.tier })) } };
  } });
  registerKnowledgeSource(board, { id: 'governor_post_audit', circle: 'metacog', canTrigger: (b) => b.phase === 'post', urgency: () => 0.45, run: () => {
    const credit = assignCounterfactualCredit({ withExpSuccess: greenAfterEdit, withoutExpSuccess: !sawFail });
    const rep = synthesizeUpstreamReport([{ subId: 'caged_coder', status: greenAfterEdit ? 'ok' : 'failed', summary: `steps=${trace.length}`, verbatimRef: `trace#steps:${trace.length}` }], { level: 'L1' });
    return { credit: credit.verdict, reportOk: rep.ok };
  } });
  const tickBoard = (phase, signal, dev, ref) => {
    try {
      if (phase === 'post') vsmSummary();
      vsmHashes.push(`${[...dev.missing].sort().join('|')}#${sawFail}`); vsmMags.push(dev.magnitude);
      recordSituationDelta(board, { phase, signal, prevMag: lastMag ?? dev.magnitude, nextMag: dev.magnitude, cognitionPatch: { env: { missing: dev.missing }, risk: { failed: sawFail }, self: { edited: edited.size, greenAfterEdit }, user: { task: String(task).slice(0, 60) } }, verbatimRef: ref });
      lastMag = dev.magnitude; tickOpportunisticSchedule(board);
    } catch { /* 黑板失败不影响交付 */ }
  };
  const mkSnapshot = () => { try { return trajectorySnapshot(board); } catch (err) { void err; /* 非关键只读降级：轨迹快照失败当无快照 */ return null; } };
  tickBoard('pre', 'task_start', deviationNow(), 'task#0');
  /** 神经电流召回：以失败节点为种子、按当前 Δ 温度扩散，返回有界的相关历史节点（<=5） */
  const recall = (dev) => {
    try {
      const all = [...dag.active, ...dag.folded];
      const r = propagateNeuralCurrent(all.map((n) => n.id), all.filter((n) => n.parentId).map((n) => [n.id, n.parentId]), all.filter((n) => n.status === 'failed').map((n) => n.id), { temperature: dev.temperature, hops: 2, maxActive: 5 });
      return r.active.filter((a) => !a.id.startsWith('tool:')).map((a) => a.id).join(' | ');
    } catch (err) { void err; /* 非关键只读降级：神经电流召回失败当无召回 */ return ''; }
  };
  // 升华落盘：跑绿收尾时把本轮真实成败事件链归纳成规则，与盘上 explicit_logic.json 按 action 安全合并（原子写；坏盘不覆盖；没抽出新规则不写盘）
  const distillLogicOnGreen = () => {
    try {
      if (!(greenAfterEdit === true && events.length >= 2)) return 0;
      const evs = events.filter((e) => e.source);
      if (evs.length < 2) return 0;
      let touched = false;
      const chains = evs.map((e, i) => { if (e.source === 'edit_file' || e.source === 'write_file') touched = true; return { id: `ev${i}`, verbatimRef: `event#${i}`, action: String(e.source), pre: e.ok === false ? [`红:${String(e.error || e.message || 'fail').slice(0, 60)}`] : (touched ? ['已改动文件'] : []), post: e.ok === false ? [] : ['ok'], failed: e.ok === false }; });
      const red = redescribeChainsToLogic(chains, { minSupport: 1 });
      if (!red.rules.length) return 0;
      const file = path.join(exec.dataDir, 'explicit_logic.json');
      let old = [];
      if (fs.existsSync(file)) { const j = JSON.parse(fs.readFileSync(file, 'utf8')); old = Array.isArray(j) ? j : Array.isArray(j?.rules) ? j.rules : []; } // 坏盘直接抛 → catch → 不覆盖
      const byAction = new Map(old.map((r) => [String(r?.action ?? ''), r]));
      let added = 0;
      for (const n of red.rules) {
        const e = byAction.get(n.action);
        if (!e) { byAction.set(n.action, n); added++; continue; }
        const cb = [...new Set([...(e.counterBounds ?? []), ...(n.counterBounds ?? [])])];
        if (cb.length !== (e.counterBounds ?? []).length) { byAction.set(n.action, { ...e, counterBounds: cb, support: (e.support ?? 0) + (n.support ?? 0), rawRefs: [...new Set([...(e.rawRefs ?? []), ...(n.rawRefs ?? [])])] }); added++; }
      }
      if (!added) return 0;
      fs.mkdirSync(exec.dataDir, { recursive: true });
      const tmpf = `${file}.${process.pid}.${Date.now()}.tmp`;
      try { fs.writeFileSync(tmpf, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), rules: [...byAction.values()] }, null, 1), 'utf8'); fs.renameSync(tmpf, file); } catch (e) { fs.rmSync(tmpf, { force: true }); throw e; }
      logicDistilledCount += added;
      return added;
    } catch { return 0; }
  };
  // 起作用实证账：只数“真改变了给模型的输入 / 真落盘 / 真被阻塞”的部件
  let morphBlockedCount = 0; // 真实物理拦截次数：只在 MORPH_CAGE_BLOCKED 真拦下模型工具调用时 +1（不再是“策略里写了几个词”）
  const activeEffectsNow = () => ({ injectedBriefSections, creativeInjectedCount, jitInjectedCount, logicDistilledCount, morphBlockedCount });
  // 唯一出口：所有 return 只传“本出口特有字段”，公共尾巴由这里统一补齐，物理杜绝某个出口漏字段
  const finalizeResult = (patch) => ({ ...patch, modeStack: composedModes, appliedStrategy: activeStrategy, autoCheckpoint: autoTx, activeEffects: activeEffectsNow(), toolStats: toolStatsNow(), closureGate: closureNow(), entrenchment: entrenchNow(), dagSummary: dagSummary(dag), microkernel: mkSnapshot(), vsm: vsmSummary(), cageMorph: morphNow(), effectAudit: busAuditReport(effectBus), harnessSelfCheck: diagnoseHarnessSelf({ toolStats: toolStatsNow(), effectAudit: busAuditReport(effectBus), activeEffects: activeEffectsNow(), trace }), ...selfDiagnosis() });
  const finish = (passed, why) => { try { eng?.updateCompetence({ domain: [...edited][0]?.split('/')[0] || 'general', passed, strategy: why }); } catch { /* 个体账失败不影响交付 */ } };
  for (let step = 1; step <= maxSteps; step++) {
    if (msgChars(messages) > FOLD_CHAR_BUDGET) foldBigReads(messages); // 按真实上下文字节压力动态折叠（不再写死 step>=8）
    const r = await cageFetch(CAGE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, stream: false, tools: TOOLS, messages }),
    }, { fetchImpl });
    let j = null;
    try { j = JSON.parse(r.text); } catch (err) { void err; /* 返回体不是 JSON：保持 j=null，按纯文本处理 */ }
    if (!r.ok) throw new Error(`18900 笼子返回 HTTP ${r.status}: ${r.text.slice(0, 300)}`);
    const msg = j?.choices?.[0]?.message || {};
    messages.push(msg);
    const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    trace.push({ step, toolCalls: calls.map((c) => c.function?.name), hasContent: Boolean(msg.content), attempts: r.attempts });
    if (!calls.length) {
      // 交卷硬闸：改了文件却没在最后一次改动后跑绿测，打回继续修（最多 2 次，防死循环）
      const gate = eng ? eng.checkDeliveryGate({ editedFiles: [...edited], ranGreenTest: greenAfterEdit, ranWiringCheck: wired }) : { ok: true };
      if (!gate.ok) { sawFail = true; events.push({ ok: false, message: `${gate.reason || 'DELIVERY_GATE_BLOCKED'} 被门禁打回` }); }
      if (!gate.ok && bounces < MAX_GATE_BOUNCE) {
        bounces++;
        trace[trace.length - 1].gateBounce = bounces;
        messages.push({ role: 'user', content: gate.message });
        continue;
      }
      // 偏差 Δ 硬闸：任务点名要交付的文件磁盘上缺了 / 没跑绿测 / 接线断了 = 没收敛，物理打回；打回耗尽也绝不假报 ok:true
      const dev = deviationNow(); mags.push(dev.magnitude);
      const hub = { deviation: dev };
      if (!dev.converged) {
        sawFail = true; events.push({ ok: false, message: `DEVIATION_NOT_CONVERGED ${dev.missing.join(',')}` });
        trace[trace.length - 1].deviation = dev.missing;
        if (devBounces < MAX_DEV_BOUNCE) {
          devBounces++; trace[trace.length - 1].devBounce = devBounces;
          messages.push({ role: 'user', content: `[交卷被偏差向量 Δ 拦下] ${deviationHint(dev, mags)}。磁盘上这些交付物/验收项还没满足，不许只口头说“做完了”：真的去 write_file / run_node_test 补齐，再交卷。` });
          continue;
        }
        finish(false, 'deviation_not_converged');
        tickBoard('post', 'deviation_not_converged', dev, `msg#${messages.length - 1}`);
        return finalizeResult({ ok: false, converged: false, model, steps: step, trace, finalReply: msg.content || '', error: 'DEVIATION_NOT_CONVERGED', ...hub });
      }
      finish(gate.ok, gate.ok ? 'delivered' : 'gate_overridden');
      distillLogicOnGreen(); // 跑绿收尾：本轮成败链升华落盘，下一轮开场 buildLogicBrief 真吃到
      tickBoard('post', 'delivered', dev, `msg#${messages.length - 1}`);
      return finalizeResult({ ok: true, model, steps: step, trace, finalReply: msg.content || '', ...(gate.ok ? {} : { gateBlocked: true }), ...hub });
    }
    const notes = [];
    // 3T 仲裁：先按资源冲突分批，同批 Promise.all；结果按原 calls 顺序回填，tool_call_id 严格配对
    const parsed = calls.map((c, idx) => {
      let args = {};
      try { args = JSON.parse(c.function?.arguments || '{}'); } catch (err) { void err; /* 参数 JSON 损坏：保持 args 为空对象，由后续校验报缺参 */ }
      return { c, idx, args, id: c.id, name: c.function?.name, path: args.rel_path };
    });
    const plan = arbitrateParallelBatch(parsed);
    const outs = new Array(parsed.length);
    const blockFx = drainBlockEffects(effectBus); // 上一步 BLOCK_TOOL 在此唯一排空，只挡这一轮
    const readBlocked = blockFx.toolNames.length > 0 && parsed.length > 0 && parsed.every((p) => READ_ONLY_TOOLS.has(p.name));
    for (const batch of plan.batches) {
      const morphGate = morphNow(); // 项9：笼子形态物理生效，只在真触发 PROBE_ONLY/SANDBOX_LOCK（环境未就绪/红线）时拦写
      const hardLock = morphGate?.ok && Array.isArray(morphGate.blockedCapabilities) && (envReady === false || vsmRedline === true)
        && (morphGate.activeModes || []).some((m) => m === 'PROBE_ONLY' || m === 'SANDBOX_LOCK');
      await Promise.all(batch.map(async (p) => {
        if (hardLock && morphGate.blockedCapabilities.includes(p.name)) { morphBlockedCount++; outs[p.idx] = `Error: [MORPH_CAGE_BLOCKED:${morphGate.primaryMode}] 当前笼子形态禁止调用 ${p.name}`; return; }
        if (readBlocked && blockFx.toolNames.includes(p.name)) { outs[p.idx] = `Error: [BLOCK_TOOL:READ_PARALYSIS] ${blockFx.reasons[0] ?? '连续只读'}；请改用 edit_file / write_file / run_node_test，不要再重复 ${p.name}`; recordTool(p.name, true, 0); return; }
        const t0 = Date.now(); const o = exec.execTool(p.name, p.args); outs[p.idx] = o;
        recordTool(p.name, /^Error/.test(String(o).trim()), Date.now() - t0);
      }));
    }
    trace[trace.length - 1].batches = plan.batches.map((b) => b.map((p) => p.idx)); trace[trace.length - 1].conflictsResolved = plan.conflictsResolved;
    madeProgress = false;
    for (const { c, args, name, idx } of parsed) {
      const out = outs[idx] ?? `Error: tool ${name} 未执行`;
      messages.push({ role: 'tool', tool_call_id: c.id, content: out });
      const bad = /^Error/.test(String(out).trim());
      const testRed = name === 'run_node_test' && (bad || /(?:ℹ|#)\s*fail\s+[1-9]/.test(String(out)) || !/(?:ℹ|#)\s*fail\s+0\b/.test(String(out)) || !/(?:ℹ|#)\s*pass\s+[1-9]/.test(String(out)));
      if (testRed) sawFail = true;
      events.push({ source: name, ok: !(bad || testRed), ...(bad || testRed ? { error: errSig(name, out).replace(/^[^:]*:/, '') } : {}) });
      if (events.length > 200) events.shift();
      if (/路径越界|物理禁止/.test(String(out))) vsmRedline = true;
      if ((name === 'edit_file' || name === 'write_file') && !bad) { edited.add(String(args.rel_path).replaceAll('\\', '/')); greenAfterEdit = false; madeProgress = true; }
      if (name === 'check_real_wiring' && !bad) { wired = true; try { wiringOk = JSON.parse(out).ok === true; } catch { /* 解析不了不当成断线 */ } }
      if (name === 'run_node_test') {
        greenAfterEdit = !testRed; morphFlags.testFailed = testRed;
        const sig = testOutSig(out); if (sig !== lastTestOutSig) { if (lastTestOutSig !== '') madeProgress = true; lastTestOutSig = sig; } // 报错内容变了 = 在推进；首次跑测只建基线
      }
      if (name === 'run_mutation_verify') morphFlags.fakeGreen = /FAKE_GREEN/.test(String(out));
      advanceDagNode(dag, { id: `s${step}.${idx}:${name}${args.rel_path ? `:${String(args.rel_path).slice(0, 40)}` : ''}`, status: bad || testRed ? 'failed' : 'done', parentId: `tool:${name}`, summary: bad || testRed ? errSig(name, out) : `${name} ok`, rawRef: `msg#${messages.length - 1}` });
      if (!eng || !(bad || name === 'run_node_test')) continue; // 只有报错与测试结果才驱动 SOAR，读文件的成功不冲掉连撞计数
      try {
        const o = eng.onStepOutcome({ errorSig: bad ? errSig(name, out) : '', passed: !bad, domain: [...edited][0]?.split('/')[0] || 'general', redlineHit: /路径越界|物理禁止/.test(String(out)) });
        if (o.impasse) { notes.push(`[SOAR 僵局] ${o.subgoal.goal}（Mode=${o.mode}）`); trace[trace.length - 1].impasse = o.subgoal.reason; }
      } catch { /* 个体失败不影响主循环 */ }
    }
    // 每步执行完刷新 Δ：把实时偏差与温度反馈回循环；连续 2 步没缩小就注入换路提示（+ 神经电流召回的相关失败节点）
    const dev = deviationNow(); mags.push(dev.magnitude);
    trace[trace.length - 1].deviation = { magnitude: dev.magnitude, temperature: dev.temperature };
    try { if (mags.length >= 2) attachToolToPotential(board, { potentialType: 'deviation', toolId: [...new Set(parsed.map((p) => p.name))].join('+'), beforeMag: mags.at(-2), afterMag: dev.magnitude, verbatimRef: `msg#${messages.length - 1}` }); } catch { /* 势图-工具挂接失败不拦主循环 */ }
    tickBoard('in', `step${step}`, dev, `msg#${messages.length - 1}`);
    // VSM 阻尼真注入：检出 DEVIATION_STALL 或连续 >=3 步只调编辑工具不跑测，把 dampingActions 写进 messages 逼模型换路
    editStreak = parsed.length > 0 && parsed.every((p) => EDIT_TOOLS.has(p.name)) ? editStreak + 1 : 0;
    // 阅读瘫痪：连续只读零编辑 >=4 步且任务需要改/修，温柔注入一条纠偏（不停机）；一旦调了编辑工具立刻清零
    if (parsed.some((p) => p.name === 'edit_file' || p.name === 'write_file')) readOnlyStreak = 0;
    else if (parsed.length > 0 && parsed.every((p) => READ_ONLY_TOOLS.has(p.name))) readOnlyStreak++;
    else readOnlyStreak = 0;
    if (readOnlyStreak >= readCap && (expectedFiles.length > 0 || morphFlags.testFailed || /改|修|写|新建|修复|edit|write|fix/i.test(String(task)))) {
      emitEffects(effectBus, 'read_paralysis_breaker', { effects: [{ kind: 'BLOCK_TOOL', toolNames: ['read_file'], reason: `连续 ${readOnlyStreak} 步只读零编辑，已有可读内容，read_file 被挡回` }] });
      notes.push(`[认知纠偏·停止空读] 你已连续 ${readOnlyStreak} 步只读未改动，当前信息已足够，请立刻调用 edit_file/write_file 动手修改并跑测验证！`);
      trace[trace.length - 1].readParalysis = readOnlyStreak;
    }
    const readSeen = (runCagedCodingTask._readSeen ??= new Set());
    if (step === 1) readSeen.clear();
    const isNewRead = parsed.length > 0 && parsed.every((p) => {
      if (!(p.name === 'read_file' || p.name === 'list_dir' || p.name === 'grep' || p.name === 'lookup_experience' || p.name === 'grep_code' || p.name === 'inspect_exports' || p.name === 'repo_map' || p.name === 'detect_host_tools')) return false;
      const k = `${p.name}:${JSON.stringify(p.args || {})}`;
      if (readSeen.has(k)) return false;
      readSeen.add(k);
      return true;
    });
    const improved = mags.length >= 2 && mags.at(-1) < mags.at(-2);
    const clog = vsmUnclog(); const stalled = !improved && !isNewRead && clog.reasons.includes('DEVIATION_STALL'); const editLoop = editStreak >= 3;
    stallStreak = (improved || madeProgress) ? 0 : (stalled || editLoop ? stallStreak + 1 : 0); // 真编辑或测试报错内容变了 = 迭代在进步，不算停滞
    if (stalled) emitEffects(effectBus, 'vsm_unclog', { effects: clog.dampingActions.map((a, i) => ({ kind: 'INJECT_STEP', section: `vsm_unclog_stall_${i}`, priority: 80, text: `[VSM 阻尼] ${a}` })) });
    if (editLoop) emitEffects(effectBus, 'vsm_unclog', { effects: [{ kind: 'INJECT_STEP', section: 'vsm_unclog_edit_loop', priority: 80, text: `[VSM 阻尼] SWITCH_PATH: 已连续 ${editStreak} 步只改文件没跑测试，先 run_node_test 拿真实输出，再决定下一步` }] });
    if (stalled || editLoop) trace[trace.length - 1].damping = { reasons: clog.reasons, editStreak, stallStreak };
    // 痛觉直通：停滞被注入阻尼后仍连续 HALT_STALL_STEPS 步没缩小 = 阻断未解，提前停机
    if (stalled && stallStreak >= HALT_STALL_STEPS) {
      const pain = evaluateAlgedonic({ redlineHit: vsmRedline, oscillationUnresolved: true, auditFailed: lastProbe ? !lastProbe.ok : false });
      if (pain.escalate) {
        sawFail = true; events.push({ ok: false, message: `ALGEDONIC_HALT ${pain.signals.join(',')}` });
        finish(false, 'algedonic_halt');
        tickBoard('post', 'algedonic_halt', dev, `msg#${messages.length - 1}`);
        return finalizeResult({ ok: false, haltedByAlgedonic: true, model, steps: step, trace, error: 'ALGEDONIC_HALT', signals: pain.signals, action: pain.action, deviation: dev });
      }
    }
    if (expectedFiles.length > 0 && !dev.converged) {
      const near = deviationStalled(mags) ? recall(dev) : '';
      notes.push(`${deviationHint(dev, mags)}${near ? `｜相关失败节点：${near}` : ''}`);
    }
    const stepFx = drainStepEffects(effectBus); // 每步唯一的效应排空点：jit / 创造桥 / VSM 阻尼全在这里一次注入
    if (stepFx.sections.includes('worked_example_jit')) { trace[trace.length - 1].workedExampleJit = true; jitInjectedCount++; }
    if (stepFx.sections.includes('creative_bridge')) { trace[trace.length - 1].creativeBridge = true; creativeInjectedCount++; }
    notes.push(...stepFx.messages);
    if (notes.length) messages.push({ role: 'user', content: notes.join('\n') }); // 必须排在全部 tool 消息之后，保持 tool_calls 配对完整
  }
  finish(false, 'max_steps');
  events.push({ ok: false, error: 'max_steps_reached' });
  tickBoard('post', 'max_steps', deviationNow(), `msg#${messages.length - 1}`);
  return finalizeResult({ ok: false, model, steps: maxSteps, trace, error: 'max_steps_reached', deviation: deviationNow() });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  const arg = (n) => { const i = process.argv.indexOf(n); const v = i >= 0 ? process.argv[i + 1] : undefined; return v !== undefined && !v.startsWith('--') ? v : undefined; };
  const task = arg('--task') || '';
  const workspace = arg('--workspace') ? path.resolve(arg('--workspace')) : undefined; // Bug A：之前这两个参数被吞，任务直接污染 D:\newtype
  const dataDir = arg('--data-dir') ? path.resolve(arg('--data-dir')) : undefined;
  const model = arg('--model') || 'deepseek-chat';
  const maxSteps = arg('--max-steps') !== undefined ? Math.max(4, Number(arg('--max-steps')) || 16) : 16;
  const protectTests = process.argv.includes('--protect-tests');
  if (!task) { console.error('用法: node tools/caged_coder.mjs --model deepseek-chat --max-steps 16 [--protect-tests] [--workspace <目录>] [--data-dir <目录>] --task "<任务>"'); process.exit(2); }
  const res = await runCagedCodingTask({ model, task, maxSteps, protectTests, workspace, dataDir });
  console.log(JSON.stringify(res, null, 2));
}
