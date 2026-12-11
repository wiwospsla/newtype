// core/engineer_agent.mjs — 有自主性的工程师个体（零依赖 · 零相对 import · <=195 行）
// 6 个器官：①自我模型 ②工作记忆/目标栈 ③SOAR 僵局+动力学切 Mode ④交卷硬闸 ⑤聚焦工作窗 ⑥空闲探测。
// 联动全靠 ports 注入（computeDynamicsMode / recordGrowthStep）；缺端口用内置兜底，拔掉别的模块本模块照跑。
// 只写 dataDir 下 engineer_self.json / working_memory.json；所有 load* 只读不落盘。
import fs from 'node:fs';
import path from 'node:path';

const SELF_FILE = 'engineer_self.json';
const MEM_FILE = 'working_memory.json';
const IMPASSE_AT = 2; // 同一错误签名连撞几次算僵局
const DEAD_MAX = 20; const STACK_MAX = 8;
const BUDGET0 = 1; const BUDGET_FAIL = 0.25; const BUDGET_WIN = 0.1; // 探索预算：失败花掉，成功回血
const WEAK_RATE = 0.5; const WEAK_MIN_N = 2; // 至少 2 次样本且胜率 <50% 才算弱项
const str = (v) => String(v ?? '').trim();
const key = (v) => { const s = str(v); return s === '__proto__' ? '_proto_' : s; };
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const r3 = (x) => Math.round(x * 1000) / 1000;
const plainObj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const readJson = (f) => { try { return plainObj(JSON.parse(fs.readFileSync(f, 'utf8'))); } catch { return {}; } };
function writeAtomic(file, obj) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; } // 个体自己的账写不进去不能拖垮主任务
}
/** 无 ports.computeDynamicsMode 时的兜底：公式与 world_zoom.computeDynamicsMode 同口径。 */
function fallbackMode({ budgetI = 0, inertia = 1, viscosity = 1, confirmC = 0, residualR = 0, reCrit = 1.5, redlineHit = false } = {}) {
  const reynolds = (num(budgetI) * num(inertia, 1)) / Math.max(0.1, num(viscosity, 1));
  if (redlineHit === true) return { reynolds, mode: 'stop_readonly', why: '红线命中，只读止损' };
  if (reynolds >= reCrit) return { reynolds, mode: 'turbulent_explore', why: `re=${reynolds.toFixed(2)} >= ${reCrit}，先探索不提交` };
  if (confirmC < 0.6 || residualR > 0.3) return { reynolds, mode: 'probe_diagnose', why: `C=${confirmC} 或 R=${residualR} 未达标，先探针诊断` };
  return { reynolds, mode: 'laminar_execute', why: '层流：确认度够、残差小，直接执行' };
}
const weakOf = (domains) => Object.entries(domains).filter(([, d]) => num(d?.n) >= WEAK_MIN_N && num(d.wins) / num(d.n) < WEAK_RATE).map(([k]) => k);
const COMPLETED_KEYS_MAX = 500;
const emptyMem =() => ({ goal: '', stack: [], deadEnds: [], errCounts: {}, completedKeys: {}, mode: 'laminar_execute', modeWhy: '', updatedAt: '' });

export function createEngineerAgent(opts) {
  const { dataDir, ports = {} } = opts ?? {};
  if (!dataDir) throw new Error('createEngineerAgent: 缺少 dataDir');
  const selfFile = path.join(String(dataDir), SELF_FILE);
  const memFile = path.join(String(dataDir), MEM_FILE);
  const dyn = typeof ports.computeDynamicsMode === 'function' ? ports.computeDynamicsMode : fallbackMode;
  const now = () => new Date().toISOString();

  /* ① 持久自我模型：各领域胜率 / 策略战绩 / 弱项域 / 剩余探索预算 */
  function loadSelfModel() {
    const j = readJson(selfFile);
    const domains = plainObj(j.domains);
    return { domains, strategies: plainObj(j.strategies), budgetI: Math.max(0, num(j.budgetI, BUDGET0)), weakDomains: weakOf(domains), updatedAt: str(j.updatedAt) };
  }
  function updateCompetence({ domain, passed, strategy } = {}) {
    const m = loadSelfModel();
    const bump = (tbl, k) => {
      const c = plainObj(tbl[k]); const n = num(c.n) + 1; const wins = num(c.wins) + (passed === true ? 1 : 0);
      tbl[k] = { n, wins, rate: r3(wins / n) };
    };
    bump(m.domains, key(domain) || 'general');
    if (key(strategy)) bump(m.strategies, key(strategy));
    m.budgetI = r3(Math.min(BUDGET0, Math.max(0, m.budgetI + (passed === true ? BUDGET_WIN : -BUDGET_FAIL))));
    m.updatedAt = now();
    const { weakDomains, ...disk } = m;
    writeAtomic(selfFile, disk);
    return { ...m, weakDomains: weakOf(m.domains) };
  }

  /* ② 持久工作记忆 + 目标栈：重启后同一目标断点续跑，已试死路不再走 */
  function loadWorkingMemory() {
    const j = readJson(memFile);
    const arr = (v) => (Array.isArray(v) ? v : []);
    return { ...emptyMem(), goal: str(j.goal), stack: arr(j.stack).filter((s) => s && typeof s === 'object'), deadEnds: arr(j.deadEnds).map(str).filter(Boolean),
      errCounts: plainObj(j.errCounts), completedKeys: plainObj(j.completedKeys), mode: str(j.mode) || 'laminar_execute', modeWhy: str(j.modeWhy), updatedAt: str(j.updatedAt) };
  }
  const saveMem = (m) => { m.updatedAt = now(); writeAtomic(memFile, m); return m; };
  const addDead = (m, sig) => { if (sig && !m.deadEnds.includes(sig)) m.deadEnds = [...m.deadEnds, sig].slice(-DEAD_MAX); };
  /** 同一目标 = 续跑（保留栈与死路）；换目标 = 清空重来。 */
  function setGoal(goal) {
    const g = str(goal); const m = loadWorkingMemory();
    return saveMem(m.goal === g ? m : { ...emptyMem(), goal: g });
  }
  function pushSubgoal({ reason, goal, mode, sig } = {}) {
    const m = loadWorkingMemory();
    if (m.stack.length >= STACK_MAX) return { ok: false, reason: 'STACK_FULL', depth: m.stack.length };
    const sub = { reason: str(reason), goal: str(goal), mode: str(mode) || m.mode, sig: key(sig), at: now() };
    m.stack.push(sub); saveMem(m);
    return { ok: true, subgoal: sub, depth: m.stack.length };
  }
  function popSubgoal(result = {}) {
    const m = loadWorkingMemory(); const top = m.stack.pop();
    if (!top) return null;
    if (top.sig) delete m.errCounts[top.sig]; // 僵局解除，同一错下次再撞可以重新触发
    if (result?.deadEnd === true) addDead(m, top.sig || key(top.reason));
    saveMem(m);
    return { ...top, result };
  }
  function recordDeadEnd(sig) {
    const m = loadWorkingMemory(); addDead(m, key(sig)); saveMem(m);
    return m.deadEnds;
  }

  /* ③ SOAR 僵局自生子目标 + 动力学自主切 Mode：同签名连撞 >=2 次 = 僵局 */
  function onStepOutcome({ errorSig, passed, domain, redlineHit } = {}) {
    const m = loadWorkingMemory(); const self = loadSelfModel(); const sig = key(errorSig);
    if (passed === true) m.errCounts = {};
    else if (sig) m.errCounts[sig] = num(m.errCounts[sig]) + 1;
    const stuck = Math.max(0, ...Object.values(m.errCounts).map((v) => num(v)));
    const weak = self.weakDomains.includes(key(domain));
    const d = dyn({ budgetI: self.budgetI, inertia: 1 + 0.3 * stuck, confirmC: weak ? 0.4 : 0.8, residualR: passed === true ? 0 : (2 + stuck) / 10, redlineHit: redlineHit === true });
    let subgoal = null;
    if (passed !== true && sig && num(m.errCounts[sig]) >= IMPASSE_AT) {
      addDead(m, sig);
      if (!m.stack.some((s) => s.sig === sig) && m.stack.length < STACK_MAX) {
        subgoal = { reason: `SOAR_IMPASSE:${sig}`.slice(0, 160), goal: `同一错误连撞 ${m.errCounts[sig]} 次：先诊断根因并换路，别原样重试 → ${sig}`.slice(0, 240), mode: d.mode, sig, at: now() };
        m.stack.push(subgoal);
      }
    }
    m.mode = d.mode; m.modeWhy = str(d.why); saveMem(m);
    return { mode: d.mode, reynolds: d.reynolds, why: m.modeWhy, impasse: subgoal !== null, subgoal, stuck };
  }

  /* ④ 交卷前强制自检硬闸：动了文件没在最后一次改动后跑绿测，物理拦下 */
  function checkDeliveryGate({ editedFiles = [], ranGreenTest = false, ranWiringCheck = false } = {}) {
    const files = [...new Set((Array.isArray(editedFiles) ? editedFiles : []).map((f) => str(f).replaceAll('\\', '/')).filter(Boolean))];
    if (files.length > 0 && ranGreenTest !== true) {
      return { ok: false, reason: 'DELIVERY_GATE_BLOCKED', message: `[交卷硬闸] 你改了 ${files.length} 个文件（${files.slice(0, 5).join(', ')}），但最后一次改动之后没有跑绿测。先 run_node_test 跑相关测试并确认全绿，再交卷。` };
    }
    const warnings = files.some((f) => f.startsWith('core/')) && !ranWiringCheck ? ['改了 core/ 却没跑 check_real_wiring'] : [];
    let growth = null;
    if (files.length > 0 && typeof ports.recordGrowthStep === 'function') { // 只有真动过文件的交付才算一步成长
      growth = ports.recordGrowthStep({ runId: `eng-${Date.now().toString(36)}`, bucket: 'engineer', conflictCount: loadWorkingMemory().deadEnds.length, usedStrategy: loadWorkingMemory().mode, passed: true });
    }
    return { ok: true, files, warnings, growth };
  }

  /* ⑤ 微观聚焦工作窗：把当前状态压成 <=maxChars 的短指令，防弱模型上下文过载 */
  function buildFocusedBrief({ maxChars = 600 } = {}) {
    const m = loadWorkingMemory(); const s = loadSelfModel(); const top = m.stack.at(-1);
    const lines = [];
    if (m.goal) lines.push(`【总目标】${m.goal.slice(0, 160)}`);
    if (top) lines.push(`【当前子目标】${top.goal.slice(0, 120)}`);
    lines.push(`【Mode】${m.mode}${m.modeWhy ? `：${m.modeWhy.slice(0, 60)}` : ''}`);
    if (s.weakDomains.length) lines.push(`【弱项提醒】${s.weakDomains.slice(0, 3).join('、')} 胜率低：先 lookup_experience / query_world_graph 再动手`);
    if (m.deadEnds.length) lines.push(`【已试死路·别重走】${m.deadEnds.slice(-4).map((d) => d.slice(0, 50)).join(' | ')}`);
    const text = lines.join('\n');
    return text.length > maxChars ? `${text.slice(0, Math.max(1, maxChars - 1))}…` : text;
  }

  /* ⑥ 空闲主动填空白：只给 R0/R1 低风险提案，绝不自动提 R3 */
  function pickIdleExploration({ worldGraph = null, eulerField = null, deadLetters = [] } = {}) {
    const pending = (Array.isArray(deadLetters) ? deadLetters : []).filter((l) => l && l.digested !== true);
    if (pending.length) {
      const l = pending.at(-1);
      return { risk: 'R0', kind: 'digest_dead_letter', target: str(l.source) || 'unknown', goal: `只读归因这条未消化死信：${str(l.reason).slice(0, 80)}`, why: `未消化死信 ${pending.length} 条` };
    }
    const hot = Object.values(plainObj(eulerField?.slots ?? eulerField)).filter((x) => x && typeof x === 'object' && num(x.errorGrad) > 0).sort((a, b) => num(b.errorGrad) - num(a.errorGrad))[0];
    if (hot) return { risk: 'R1', kind: 'probe_hot_slot', target: str(hot.slotId), goal: `只读复现并定位热点槽位 ${hot.slotId} 的报错`, why: `errorGrad=${hot.errorGrad} 最高` };
    const nodes = worldGraph?.nodes instanceof Map ? [...worldGraph.nodes.values()] : [];
    const edgeList = Array.isArray(worldGraph?.edges) ? worldGraph.edges : worldGraph?.edges instanceof Map ? [...worldGraph.edges.values()] : [];
    const proven = new Set(edgeList.filter((e) => e.relation === 'belongs_to' && str(e.from).startsWith('Evidence:')).map((e) => e.to));
    const gap = nodes.find((n) => n.layer === 'CausalRule' && !n.archived && !proven.has(n.id));
    if (gap) return { risk: 'R1', kind: 'fill_graph_gap', target: str(gap.id), goal: `为因果规则 ${gap.id} 补一条真实测试物证`, why: '世界图谱缺口：规则没有物证' };
    return null;
  }

  /* ⑦ 幂等步骤：同 key 已完成就直接回缓存、绝不再跑副作用；新 key 跑完才原子落盘（崩在落盘前 = 重启后重做，不会双写已落盘的步） */
  const inflight = new Map();
  function runIdempotentStep(stepKey, fn) {
    const k = key(stepKey);
    if (!k) return Promise.reject(new Error('runIdempotentStep: 缺少 key')); // 统一返回 Promise，调用方只需一种错误通道
    if (typeof fn !== 'function') return Promise.reject(new Error('runIdempotentStep: fn 必须是函数'));
    const done = loadWorkingMemory().completedKeys;
    if (Object.hasOwn(done, k)) return Promise.resolve({ skipped: true, cached: done[k].result });
    if (inflight.has(k)) return inflight.get(k); // 同进程并发同 key：共用一次执行
    const p = (async () => {
      const result = await fn();
      const m = loadWorkingMemory(); // 重读：fn 期间别的步骤可能改过账
      m.completedKeys[k] = { at: now(), result: result === undefined ? null : result };
      const ks = Object.keys(m.completedKeys);
      if (ks.length > COMPLETED_KEYS_MAX) {
        const oldest = ks.filter((x) => x !== k).sort((x, y) => str(m.completedKeys[x]?.at).localeCompare(str(m.completedKeys[y]?.at)));
        for (const old of oldest.slice(0, ks.length - COMPLETED_KEYS_MAX)) delete m.completedKeys[old];
      }
      const persisted = writeAtomic(memFile, { ...m, updatedAt: now() });
      return { skipped: false, result, persisted };
    })().finally(() => inflight.delete(k));
    inflight.set(k, p);
    return p;
  }

  return { loadSelfModel, updateCompetence, loadWorkingMemory, setGoal, pushSubgoal, popSubgoal, recordDeadEnd, onStepOutcome, checkDeliveryGate, buildFocusedBrief, pickIdleExploration, runIdempotentStep };
}
