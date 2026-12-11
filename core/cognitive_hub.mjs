// core/cognitive_hub.mjs — 认知调度中枢（零相对 import · 只用 node:fs / node:path · <=175 行）
// ① 活储存神经电流扩散 ② 双面认知偏差向量 Δ ③ OPEN-DAG 有界带环长链 ④ 多行为并行冲突仲裁（3T Arbitrator）
// 全是确定性函数（computeDeviation 只读磁盘、不写）：caged_coder 主循环每步靠它们掌权——读 Δ 决定放不放行、分批并发、折叠长链。
import fs from 'node:fs';
import path from 'node:path';

const str = (v) => String(v ?? '').trim();
const arr = (v) => (Array.isArray(v) ? v : []);
const r3 = (x) => Math.round(x * 1000) / 1000;
const clamp01 = (x) => Math.min(1, Math.max(0, Number.isFinite(Number(x)) ? Number(x) : 0));
const normPath = (p) => str(p).replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase();
const CURRENT_FLOOR = 0.05; // 电流低于此值视为噪声，不进活跃子图
export const READ_TOOLS = Object.freeze(['read_file', 'list_dir', 'grep', 'lookup_experience', 'query_world_graph', 'check_real_wiring']);
export const WRITE_TOOLS = Object.freeze(['write_file', 'edit_file', 'rollback_file']);
export const BARRIER_TOOLS = Object.freeze(['run_node_test', 'run_mutation_verify', 'record_verified_lesson']);
export const DAG_WINDOW = 12; const FOLD_KEEP = 40;

/* ① 活储存神经电流：温度越高衰减越慢（扩得广），越低衰减越快（聚焦）；返回有界活跃子图，绝不爆上下文 */
export function propagateNeuralCurrent(nodes, edges, seedIds, { temperature = 0.5, hops = 2, maxActive = 8 } = {}) {
  const T = clamp01(temperature);
  const decay = r3(0.2 + 0.7 * T);
  const ids = new Set(arr(nodes).map((n) => str(n && typeof n === 'object' ? n.id : n)).filter(Boolean));
  const adj = new Map();
  const link = (a, b, w) => { ids.add(a); ids.add(b); if (!adj.has(a)) adj.set(a, []); adj.get(a).push([b, w]); };
  for (const e of arr(edges)) {
    const [a, b, w] = Array.isArray(e) ? e : [e?.from, e?.to, e?.weight];
    const [x, y] = [str(a), str(b)];
    if (!x || !y) continue;
    const wn = w === null || w === undefined || w === '' ? NaN : Number(w); // 缺省/非数字 = 默认导电 1；显式 0 是合法权重 0（不导电）
    const wt = Number.isFinite(wn) ? Math.min(1, Math.max(0, wn)) : 1;
    link(x, y, wt); link(y, x, wt); // 神经连接双向导电
  }
  const cur = new Map(); const hopOf = new Map(); let frontier = new Map();
  for (const s of arr(seedIds).map(str)) if (ids.has(s)) { cur.set(s, 1); hopOf.set(s, 0); frontier.set(s, 1); }
  for (let h = 1; h <= Math.max(0, Math.floor(Number(hops) || 0)); h++) {
    const next = new Map();
    for (const [u, c] of frontier) {
      for (const [v, w] of adj.get(u) ?? []) {
        const val = c * w * decay;
        if (val >= CURRENT_FLOOR && val > (cur.get(v) ?? 0) && val > (next.get(v) ?? 0)) next.set(v, val);
      }
    }
    for (const [v, val] of next) { cur.set(v, val); hopOf.set(v, h); }
    frontier = next;
  }
  const active = [...cur].map(([id, c]) => ({ id, current: r3(c), hop: hopOf.get(id) }))
    .sort((a, b) => b.current - a.current || (a.id < b.id ? -1 : 1)).slice(0, Math.max(0, Math.floor(Number(maxActive) || 0)));
  return { active, temperature: T, decay };
}

/* ② 双面认知偏差向量 Δ：环境态（磁盘上真有什么）对照自身态（跑过绿测/杀过变异/接过线），缺什么精确点名 */
export function computeDeviation({ workspaceDir, expectedFiles = [], ranGreenTest = false, requireTest = true, ranMutationKilled = false, requireMutation = false, wiredOk = true } = {}) {
  const root = path.resolve(str(workspaceDir) || '.');
  const missing = []; const present = [];
  for (const f of [...new Set(arr(expectedFiles).map((x) => str(x).replaceAll('\\', '/')).filter(Boolean))]) {
    const full = path.resolve(root, f);
    let state = 'MISSING_FILE';
    if (full.startsWith(root + path.sep)) { // 越界路径一律当缺失，防指到工作区外凑数
      try { const st = fs.statSync(full); if (st.isFile()) state = st.size > 0 ? '' : 'EMPTY_FILE'; } catch (_err) { void _err; /* 不存在 = 缺失 */ }
    }
    if (state === 'MISSING_FILE' && /^[\w.-]+\.json$/i.test(f)) { try { if (fs.statSync(path.join(root, 'data', f)).size > 0) state = ''; } catch (_err) { void _err; /* data/ 里也没有 = 真缺失 */ } } // 运行时状态文件（无目录的 .json）真身在 data/
    if (state) missing.push(`${state}:${f}`); else present.push(f);
  }
  if (requireTest && ranGreenTest !== true) missing.push('TEST_NOT_GREEN');
  if (requireMutation && ranMutationKilled !== true) missing.push('MUTATION_NOT_KILLED');
  if (wiredOk !== true) missing.push('WIRING_BROKEN');
  const magnitude = missing.length;
  return { missing, present, magnitude, converged: magnitude === 0, temperature: Math.min(1, 0.2 + magnitude * 0.2) };
}
/** 连续 2 步偏差没缩小（且仍未收敛）= 原路死磕，调用方据此注入换路提示 */
export function deviationStalled(mags) {
  const m = arr(mags).map(Number); const n = m.length;
  return n >= 3 && m[n - 1] > 0 && m[n - 1] >= m[n - 2] && m[n - 2] >= m[n - 3];
}
export const deviationHint = (dev, mags) => `[偏差Δ·温度${r3(dev.temperature)}] 仍差 ${dev.magnitude} 项：${dev.missing.slice(0, 6).join('、')}${deviationStalled(mags) ? '。连续 2 步没缩小：别再原样重试，换工具/换路径，先补缺口再说' : ''}`;
const FILE_RE = /[\w@.\-/\\]+\.(?:mjs|cjs|js|ts|json|md|html|css|py)\b/gi;
const CREATE_RE = /新建|创建|新增|生成|交付|产出|写|create|write|add |deliver|generate/i;
const DENY_RE = /不碰|不要|不许|禁止|别碰|绝不|只读|do not|don't/i;
const INTENT_RE = /新建|创建|新增|生成|交付|产出|写|建|改|修|create|write|add |deliver|generate|fix/i; // 整段任务的写/建/改意图
const READ_RE = /读取|看看|查看|跑了|运行|引用|例如|比如|比如说|原本|旧|示例/; // 跨行规则额外排除：前文是“读取/查看/跑了/举例”的文件
const PLACEHOLDER_RE = /(?:^|\/)(?:x{3,}|y{3,}|foo|bar|none|nope|missing|fake|dummy|sample)(?:\.test)?\.[a-z]+$/i; // 任务说明里的占位名（xxx.mjs）不是交付物
const RUNTIME_DATA_RE = /(?:^|[_\-])(?:bank|runs|ledger|config|logic)\.jsonl?$|^entrenchment\.jsonl?$/i; // 运行期数据文件名（*_bank/*_runs/*_ledger/*_config/*_logic.json、entrenchment.json）
const NEG_EXAMPLE_RE = /(?:不要把|不再把|举例|例如|比如|排除|绝不进|非|不是|误报成|不包含|不含|不应含)[^。；，,\n]{0,25}$/; // 文件名紧跟举例/反例否定词（同一小句内）= 只是被提及，不是必交文件
const EXPLICIT_NEW_RE = /(?:新建|创建|新增|create|add)\s*$/i; // 文件名紧前是「新建/创建/新增」才算明确要在根目录建这个 json
/** ① 文件名前 24 字（按句/行切）带「新建/写/交付…」且无「不碰/禁止/只读…」→ 交付物；
 *  ② 跨行规则：整段有写/建/改意图 + 文件以「文件 x」「x 导出」「x.test.mjs」形式出现 + 前 24 字（只按句切、不按换行切）无禁止/只读/读取 → 也算 */
export function extractExpectedFiles(task) {
  const out = new Set(); const s = String(task ?? ''); const intent = INTENT_RE.test(s);
  for (const m of s.matchAll(FILE_RE)) {
    const win = s.slice(Math.max(0, m.index - 24), m.index);
    const ctx = win.slice(Math.max(win.lastIndexOf('。'), win.lastIndexOf('\n'), win.lastIndexOf('；'), win.lastIndexOf(';')) + 1);
    const sent = win.slice(Math.max(win.lastIndexOf('。'), win.lastIndexOf('；'), win.lastIndexOf(';')) + 1);
    const f = m[0].replaceAll('\\', '/').replace(/^\.\//, '');
    if (/^[a-z]+:|^\/|\.\./i.test(f) || PLACEHOLDER_RE.test(f) || f.startsWith('dataDir/')) continue; // dataDir/ 是运行期数据目录占位，不是仓库交付物
    if (NEG_EXAMPLE_RE.test(s.slice(Math.max(0, m.index - 40), m.index))) continue; // 「不再把根目录 acceptance.test.mjs 误报成…」「例如 x.mjs」只是举例，别当漏交
    if (!f.includes('/') && /\.jsonl?$/i.test(f) && (RUNTIME_DATA_RE.test(f) || !EXPLICIT_NEW_RE.test(win))) continue; // 裸 .json 多半是运行期数据文件：命中数据名模式或没有明确「新建 x.json」就不算仓库根交付物
    const tail = s.slice(m.index + m[0].length, m.index + m[0].length + 8);
    const spec = /文件\s*$/.test(win) || /^\s*(?:导出|export)/i.test(tail) || /\.test\.[cm]?[jt]s$/i.test(f);
    if ((CREATE_RE.test(ctx) && !DENY_RE.test(ctx)) || (intent && spec && !DENY_RE.test(sent) && !READ_RE.test(sent))) out.add(f);
  }
  return [...out].slice(0, 20);
}

/* ③ OPEN-DAG：已完成节点折叠成紧凑摘要（留 rawRef 回溯原文），失败节点原地重试计 attempts，活跃窗口恒 <= DAG_WINDOW */
export const createExecutionDag = (goalId) => ({ goalId: str(goalId), active: [], folded: [], foldedTotal: 0, window: DAG_WINDOW });
function fold(dag, n, why) {
  dag.folded.push({ id: n.id, parentId: n.parentId, status: why || n.status, summary: n.summary.slice(0, 60), rawRef: n.rawRef, attempts: n.attempts });
  dag.foldedTotal++;
  if (dag.folded.length > FOLD_KEEP) dag.folded.shift();
  dag.active = dag.active.filter((x) => x.id !== n.id);
}
export function advanceDagNode(dag, { id, status = 'running', parentId = '', summary = '', rawRef = '' } = {}) {
  const k = str(id);
  if (!k) return dag;
  const prev = dag.active.find((x) => x.id === k) ?? { id: k, attempts: 0, parentId: '', summary: '', rawRef: '' };
  const n = { ...prev, status, parentId: str(parentId) || prev.parentId, summary: str(summary) || prev.summary, rawRef: str(rawRef) || prev.rawRef };
  if (status === 'failed') n.attempts = prev.attempts + 1; // 局部环：同一节点失败后可再次 running，次数累加
  dag.active = [...dag.active.filter((x) => x.id !== k), n];
  if (status === 'done') fold(dag, n);
  while (dag.active.length > dag.window) fold(dag, dag.active.find((x) => x.status !== 'running' && x.id !== k) ?? dag.active[0], 'evicted');
  return dag;
}
export const dagSummary = (dag) => ({ goalId: dag.goalId, active: dag.active.length, window: dag.window, folded: dag.foldedTotal, failed: dag.active.filter((x) => x.status === 'failed').map((x) => x.id), retries: [...dag.active, ...dag.folded].reduce((s, x) => s + x.attempts, 0) });

/* ④ 3T 并行冲突仲裁：只读同批并发；写不同 path 同批、同 path 串行；测试/变异/记教训排在写之后各自独立成屏障批 */
export function arbitrateParallelBatch(calls) {
  const list = arr(calls).filter((c) => c && typeof c === 'object');
  const kind = (c) => (WRITE_TOOLS.includes(c.name) ? 'w' : BARRIER_TOOLS.includes(c.name) ? 'b' : 'r');
  const writes = list.filter((c) => kind(c) === 'w');
  const touched = new Set(writes.map((c) => normPath(c.path)).filter(Boolean));
  const reads = list.filter((c) => kind(c) === 'r');
  const late = reads.filter((c) => touched.has(normPath(c.path)) || (c.name === 'check_real_wiring' && writes.length > 0)); // 读的正是本轮要写的文件 / 体检要看写后的仓库：排在写之后
  const early = reads.filter((c) => !late.includes(c));
  const waves = []; const last = new Map(); let conflictsResolved = 0; let maxWave = -1;
  for (const w of writes) {
    const key = normPath(w.path) || '*'; // 没写 path 的写 = 可能撞任何文件：跟所有写串行
    const wave = (key === '*' ? maxWave : Math.max(last.get(key) ?? -1, last.get('*') ?? -1)) + 1;
    if (wave > 0) conflictsResolved++;
    (waves[wave] ??= []).push(w); last.set(key, wave); maxWave = Math.max(maxWave, wave);
  }
  const barriers = list.filter((c) => kind(c) === 'b').map((c) => [c]);
  const batches = [[...early, ...(waves[0] ?? [])], ...waves.slice(1), late, ...barriers].filter((b) => b && b.length > 0); // 无冲突的只读与第 0 波写互不抢文件，可同批
  return { batches, conflictsResolved, barrierCount: barriers.length, maxParallel: Math.max(0, ...batches.map((b) => b.length)) };
}

/* 契约 + 自检快照：给 /api/world/hub-state 用，纯内存 + 只读一次磁盘探测，不写盘 */
export const HUB_CONTRACT = Object.freeze({ organs: ['propagateNeuralCurrent', 'computeDeviation', 'createExecutionDag/advanceDagNode', 'arbitrateParallelBatch'], dagWindow: DAG_WINDOW, readTools: READ_TOOLS, writeTools: WRITE_TOOLS, barrierTools: BARRIER_TOOLS, temperatureFormula: 'min(1, 0.2 + magnitude * 0.2)' });
export function hubSelfCheck() {
  const nodes = ['a', 'b', 'c', 'd', 'e']; const edges = [['a', 'b'], ['a', 'c'], ['b', 'd'], ['c', 'e']];
  const hot = propagateNeuralCurrent(nodes, edges, ['a'], { temperature: 1 }); const cold = propagateNeuralCurrent(nodes, edges, ['a'], { temperature: 0 });
  const plan = arbitrateParallelBatch([{ id: 1, name: 'read_file', path: 'x' }, { id: 2, name: 'write_file', path: 'y' }, { id: 3, name: 'write_file', path: 'y' }, { id: 4, name: 'run_node_test' }]);
  const dev = computeDeviation({ workspaceDir: path.resolve('.'), expectedFiles: ['__hub_selfcheck_absent__.mjs'], requireTest: false });
  return { neural: { hotActive: hot.active.length, coldActive: cold.active.length }, arbitrator: { batches: plan.batches.map((b) => b.map((c) => c.id)), conflictsResolved: plan.conflictsResolved }, deviation: { missing: dev.missing, converged: dev.converged }, ok: hot.active.length > cold.active.length && plan.conflictsResolved === 1 && dev.missing.length === 1 };
}
