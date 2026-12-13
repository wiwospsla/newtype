// tools/audit_91cores_runtime_hits.mjs — 用原生 node:inspector 精确覆盖率（callCount:true）审计 core/*.mjs 的真实运行命中。
// 铁律：只经真实生产入口跑场景，绝不遍历 import core 刷命中；「仅被加载」(LOADED_ONLY) 不等于「被调用」(ACTIVE_CALLED)。零外部依赖。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import inspector from 'node:inspector';
import { pathToFileURL, fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '..');

/** 静态导出名：export function / export const|let|class / export { a, b as c }。解析不到的由覆盖率侧标 UNKNOWN。 */
export function staticExports(src) {
  const names = new Set(); let m;
  const decl = /^export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm; while ((m = decl.exec(src))) names.add(m[1]);
  const list = /^export\s*\{([^}]*)\}/gm; while ((m = list.exec(src))) for (const part of m[1].split(',')) { const n = part.trim().split(/\s+as\s+/).pop().trim(); if (n && n !== 'default') names.add(n); }
  return [...names];
}
const post = (session, method, params) => new Promise((resolve, reject) => session.post(method, params, (err, res) => (err ? reject(err) : resolve(res))));

/** 单文件覆盖率归并：functions 为 V8 precise coverage 的 functions；未加载(无 functions)=ZERO_HIT，已加载但导出未被调用=LOADED_ONLY。 */
export function summarizeCoverageForFile(scriptUrl, functions, exportedNames = []) {
  if (!Array.isArray(functions)) return { scriptUrl, status: 'ZERO_HIT', loaded: false, exportCallCount: 0, calledFunctions: [], unknownFunctions: [] };
  const counts = new Map(); for (const fn of functions) { if (!fn.functionName) continue; const n = fn.ranges[0]?.count ?? 0; counts.set(fn.functionName, counts.has(fn.functionName) ? null : n); }
  const calledFunctions = []; const unknownFunctions = [];
  for (const name of exportedNames) { if (!counts.has(name) || counts.get(name) === null) unknownFunctions.push(name); else if (counts.get(name) > 0) calledFunctions.push({ name, callCount: counts.get(name) }); }
  const top = functions.find((fn) => fn.functionName === '' && fn.ranges[0]?.startOffset === 0); const loaded = top ? (top.ranges[0].count ?? 0) > 0 : true;
  const exportCallCount = calledFunctions.reduce((acc, x) => acc + x.callCount, 0);
  return { scriptUrl, status: exportCallCount > 0 ? 'ACTIVE_CALLED' : 'LOADED_ONLY', loaded, exportCallCount, calledFunctions, unknownFunctions };
}

/** 默认生产场景：全部经 cage-app 生产入口，每步独立 try/catch 并如实记录成败。 */
async function productionScenario(rootDir, tmp, log) {
  const imp = (rel) => import(pathToFileURL(path.join(rootDir, rel)).href);
  const step = async (name, fn) => { try { await fn(); log.push({ step: name, ok: true }); } catch (e) { log.push({ step: name, ok: false, error: String(e?.message ?? e).slice(0, 160) }); } };
  const need = (cond, msg) => { if (!cond) throw new Error(msg); };
  const dataDir = path.join(tmp, 'data'); fs.mkdirSync(dataDir, { recursive: true });
  await step('wish_amplifier:create/revise/operate/undo/flywheel', async () => {
    const eng = await imp('cage-app/wish_amplifier_engine.mjs'); const amp = eng.createWishAmplifier({ dataDir, rootDir });
    for (const wish of ['做个个人记账本', '做个个人待办任务看板', '做个本地学习笔记知识库']) {
      const c = amp.createWish({ wish }); if (!c?.ok || !c?.wishId) throw new Error(`createWish failed: ${wish} ${JSON.stringify(c)?.slice(0, 100)}`);
      const id = c.wishId; const ok = (r, what) => { if (r?.ok !== true) throw new Error(`${what} failed: ${wish} ${JSON.stringify(r)?.slice(0, 100)}`); return r; };
      ok(amp.reviseWish(id, { instruction: '字大一点' }), 'reviseWish'); ok(amp.operateWishData(id, { op: 'list' }), 'operateWishData(list)'); ok(amp.undoWish(id), 'undoWish'); ok(amp.getWish(id), 'getWish');
      const txt = amp.buildWishReportTxt(id); if (typeof txt !== 'string' || !txt.trim() || txt.includes('找不到这个愿望')) throw new Error(`buildWishReportTxt failed: ${wish}`);
      if (wish.includes('记账')) { ok(amp.operateWishData(id, { op: 'add', entry: { amount: 12, merchant: '咖啡' } }), 'operateWishData(add)'); ok(await amp.runFlywheelCycle(id, {}), 'runFlywheelCycle'); }
    }
  });
  await step('compute_space_hub:compileNaturalIntent+longHorizon', async () => {
    const hub = await imp('cage-app/compute_space_hub.mjs'); const c = hub.compileNaturalIntent('我想做一个本地记账应用，数据不能上传，要能导出账单');
    const ldir = path.join(tmp, 'lh'); fs.mkdirSync(ldir, { recursive: true });
    const chain = hub.createLongHorizonIntentChain({ dataDir: ldir, rootGoal: '本地记账应用', constraints: ['数据不上传'], acceptance: ['可导出账单'], requiredPoints: ['export'] });
    await hub.evaluateLongHorizonStep({ dataDir: ldir, stepIndex: 1, actionSummary: '实现导出账单', touchedPoints: ['export'], constraintsSatisfied: ['数据不上传'], modelId: 'audit', executor: async () => ({ ok: true }), chain, rootIntent: c?.rootIntent });
  });
  await step('mess_to_clarity:diagnoseMessAndContinue', async () => {
    const m = await imp('cage-app/mess_to_clarity_engine.mjs'); const d = path.join(tmp, 'mess'); fs.mkdirSync(d, { recursive: true });
    m.diagnoseMessAndContinue({ rootDir, dataDir: d, explicitUserIntent: { text: '修复登录超时问题', goals: ['修复登录超时问题'] }, artifacts: [{ kind: 'note', text: '已修复，全绿' }], previousClaims: [{ claim: '已修复，全绿' }] });
  });
  await step('virtual_commander:create', async () => {
    const v = await imp('cage-app/virtual_commander_engine.mjs'); const d = path.join(tmp, 'vc'); fs.mkdirSync(d, { recursive: true }); v.createVirtualCommander({ rootDir, dataDir: d });
  });
  await step('l2_gateway:evaluateGatewayGoodView', async () => {
    const g = await imp('cage-app/l2_gateway_bridge.mjs'); const hub = await imp('cage-app/compute_space_hub.mjs');
    const gv = g.evaluateGatewayGoodView({ goodViewHub: hub.createComputeSpaceHub({ rootDir, dataDir }), sessionKey: 'audit', body: { messages: [{ role: 'user', content: '帮我修复登录超时' }] }, dataDir, commit: false });
    need(gv && gv.ok !== false, `evaluateGatewayGoodView 失败 ${gv?.error ?? ''}`);
  });
  await step('stage2_fact_space:openFactSpace/projectNode/refreshFactSpace', async () => {
    const hub = (await imp('cage-app/compute_space_hub.mjs')).createComputeSpaceHub({ rootDir, dataDir });
    const space = hub.openFactSpace({ task: '修复登录超时', rootDir }); need(space.ok === true && space.current?.nodes?.length > 0, 'openFactSpace 无节点');
    const nodeId = space.current.nodes[0].nodeId; const proj = hub.projectNode(space, nodeId, { role: 'verifier' }); need(proj && proj.ok !== false, `projectNode 失败 ${proj?.error ?? ''}`);
    const ref = hub.refreshFactSpace(space, { nowMs: Date.now() + 1 }); need(ref.ok === true && ref.newRevision === 2, 'refreshFactSpace 未升版本');
  });
  await step('stage3_effect_loop:dispatch/recordBelief/retract/chooseNext', async () => {
    const hub = (await imp('cage-app/compute_space_hub.mjs')).createComputeSpaceHub({ rootDir, dataDir }); const d = path.join(tmp, 'eff'); fs.mkdirSync(d, { recursive: true });
    const args = { effectId: 'audit-e1', action: 'write', payload: {}, claims: [{ kind: 'file', value: 'core/effect_bus.mjs', stance: 'fact' }], world: { files: ['core/effect_bus.mjs'], toolReceipts: [], taskId: 't1', nowMs: 1000 }, dataDir: d, executor: () => ({ wrote: 'file-x', n: 1 }) };
    const r1 = hub.dispatchEffectWithVerdict(args); need(r1.ok === true && r1.committed === true, `dispatch 未提交 ${r1.error ?? ''}`);
    need(hub.dispatchEffectWithVerdict(args).idempotentReplay === true, '同 effectId 重放未幂等');
    need(hub.recordExperienceBelief({ expId: 'x1', action: 'targeted_fix', weight: 2, dataDir: d }).ok === true, 'recordExperienceBelief 失败');
    const pick = hub.chooseNextActionWithReflection({ task: '修登录', candidates: ['targeted_fix', 'reset_all_config'], dataDir: d }); need(pick.action === 'targeted_fix', '经验未加权');
    need(hub.retractExperienceAndReflect({ expId: 'x1', reason: '审计撤回', dataDir: d }).ok === true, 'retract 失败');
    const after = hub.chooseNextActionWithReflection({ task: '修登录', candidates: ['targeted_fix', 'reset_all_config'], dataDir: d }); need(after.reflectionReason, '撤回后未反思改道');
  });
  await step('batch5c_shape_loop:runShapeExtensionLoop', async () => {
    const plan = await imp('cage-app/compute_space_plan.mjs');
    const out = plan.runStandardShapeExtensionLoop(); need(out.ok === true && out.rounds?.length >= 1, `形状闭环失败 ${out.error ?? out.stopReason ?? ''}`);
    need(plan.runStandardShapeExtensionLoop({ shape: null }).ok === false, 'shape=null 应断开');
  });
  await step('batch5d_5f:runNeuralIntentGovernance+anchorLocalToPurpose', async () => {
    const hub = await imp('cage-app/compute_space_hub.mjs'); const FULL = { X: ['object', 'role', 'scene'], Y: ['motive', 'goal', 'task', 'evidence'], Z: ['premise', 'boundary', 'exception', 'acceptance'] }; let calls = 0;
    const act = { id: 'act1', intention: '修复登录', goalContribution: '解除阻塞', permission: { allowed: true, grantId: 'grant-repo-write' }, consistency: '不违背既有约束', verification: 'node --test', traceability: 'quote#1' };
    const base = { goal: '修复登录', utterance: '把登录修好', intentPoints: FULL, executor: () => { calls += 1; return { actualEntities: ['act1'] }; }, verifier: () => ({ ok: true, evidence: 'node --test exit 0' }), expectedEntities: ['act1'] };
    const go = hub.runNeuralIntentGovernance({ ...base, candidateAction: act }); need(go.gate === 'Go' && go.ok === true && calls === 1, `Go 门失败 ${go.gate}`);
    const nogo = hub.runNeuralIntentGovernance({ ...base, candidateAction: { ...act, intention: undefined } }); need(nogo.gate === 'NoGo' && calls === 1, 'NoGo 门应拦截且 executor 不再调用');
    const root = hub.compileNaturalIntent('我想做一个本地记账应用，数据不能上传，要能导出账单').rootIntent;
    const graph = { edges: [['ui.saveButton', 'addEntry'], ['addEntry', 'src/ledger.mjs'], ['src/ledger.mjs', root.id]] };
    const anchored = hub.anchorLocalToPurpose({ localTarget: 'addEntry', rootIntent: root, graph, persist: false }); need(anchored.status !== 'UNANCHORED', `反连失败 ${anchored.status}`);
    need(hub.anchorLocalToPurpose({ localTarget: 'orphan.mjs', rootIntent: root, graph, persist: false }).status === 'UNANCHORED', '孤立起点应 UNANCHORED');
  });
  await step('batch5i_http_gateway:/api/intent/compile+anchor+long-horizon', async () => { // 第 11 条：经 createCageApp 真实监听随机端口 + fetch，验证 200 与 400，最后关闭释放端口
    const { createCageApp } = await imp('cage-app/proxy.mjs'); const dd = path.join(tmp, 'http'); fs.mkdirSync(dd, { recursive: true });
    const app = createCageApp({ upstream: 'http://127.0.0.1:1/v1', dataDir: dd, port: 0 });
    try {
      const { port } = await app.start(); const call = async (p, body) => { const r = await fetch(`http://127.0.0.1:${port}/api/intent/${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
      const c = await call('compile', { sentence: '我想做一个本地记账应用，数据不能上传，要能导出账单' }); need(c.status === 200 && c.json.rootIntent?.id, `compile 非 200: ${c.status}`);
      need((await call('compile', { sentence: '   ' })).status === 400, 'compile 空句应 400');
      const graph = { edges: [['addEntry', 'src/ledger.mjs'], ['src/ledger.mjs', c.json.rootIntent.id]] };
      const a = await call('anchor', { localTarget: 'addEntry', rootIntent: c.json.rootIntent, graph }); need(a.status === 200 && a.json.status && a.json.status !== 'UNANCHORED', `anchor 失败 ${a.status} ${a.json.status}`);
      need((await call('anchor', { rootIntent: c.json.rootIntent })).status === 400, 'anchor 缺 localTarget 应 400');
      const cr = await call('long-horizon', { op: 'create', rootGoal: '本地记账应用', constraints: ['数据不上传'], acceptance: ['可导出账单'], requiredPoints: ['export'] }); need(cr.status === 200 && cr.json.ok === true, `create 失败 ${cr.status}`);
      const st = await call('long-horizon', { op: 'step', stepIndex: 1, actionSummary: '本地记账应用导出账单', touchedPoints: ['export'], constraintsSatisfied: ['数据不上传'] }); need(st.status === 200 && st.json.go === true, `step 失败 ${st.status} ${st.json.error ?? ''}`);
      need((await call('long-horizon', { op: 'bogus' })).status === 400, '非法 op 应 400'); need((await call('long-horizon', { op: 'step' })).status === 400, 'step 缺参应 400');
    } finally { await app.stop(); }
  });
  await step('H-04_fault_injection:corrupt_config->undoWish rollback', async () => {
    const eng = await imp('cage-app/wish_amplifier_engine.mjs'); const dd = path.join(tmp, 'h04'); fs.mkdirSync(dd, { recursive: true }); const amp = eng.createWishAmplifier({ dataDir: dd, rootDir });
    const r = amp.createWish({ wish: '做个个人待办任务看板' }); need(r?.wishId, 'createWish 失败'); const cfg = path.join(dd, 'wishes', r.wishId, 'app_config.json'); const usr = path.join(dd, 'wishes', r.wishId, 'user_data.json');
    const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); const cfg0 = sha(cfg);
    need(amp.reviseWish(r.wishId, { instruction: '字大一点' }).ok === true, 'revise 失败'); amp.operateWishData(r.wishId, { op: 'createCard', title: '故障前新增' }); const usrBefore = sha(usr);
    fs.writeFileSync(cfg, '{"broken": <<<not json'); // 故障注入：写入损坏配置
    const un = amp.undoWish(r.wishId); need(un.ok === true && un.restoredExactSha256 === true, `回滚失败 ${JSON.stringify(un).slice(0, 100)}`);
    need(sha(cfg) === cfg0, '回滚后配置 SHA 与原始不一致'); need(sha(usr) === usrBefore, '回滚误伤用户数据');
  });
}

/** 审计入口：返回结构化 JSON 铁证并（可选）落盘。extraScenario(rootDir,tmp) 供测试用校准夹具追加场景。 */
export async function run91CoresRuntimeAudit({ rootDir = DEFAULT_ROOT, outFile = null, extraScenario = null, coresDir = 'core', skipDefaultScenario = false } = {}) {
  const dir = path.join(rootDir, coresDir); const files = fs.readdirSync(dir).filter((n) => n.endsWith('.mjs')).sort();
  const cores = files.map((f) => ({ file: `${coresDir}/${f}`, url: pathToFileURL(path.join(dir, f)).href, exports: staticExports(fs.readFileSync(path.join(dir, f), 'utf8')) }));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'audit91-')); const log = []; const session = new inspector.Session(); session.connect();
  let coverage;
  try {
    await post(session, 'Profiler.enable'); await post(session, 'Profiler.startPreciseCoverage', { callCount: true, detailed: true });
    if (!skipDefaultScenario) await productionScenario(rootDir, tmp, log);
    if (typeof extraScenario === 'function') { try { await extraScenario(rootDir, tmp); log.push({ step: 'extraScenario', ok: true }); } catch (e) { log.push({ step: 'extraScenario', ok: false, error: String(e?.message ?? e).slice(0, 160) }); } }
    coverage = (await post(session, 'Profiler.takePreciseCoverage')).result; await post(session, 'Profiler.stopPreciseCoverage'); await post(session, 'Profiler.disable');
  } finally { session.disconnect(); fs.rmSync(tmp, { recursive: true, force: true }); }
  const byUrl = new Map(coverage.map((s) => [s.url, s]));
  const perCore = cores.map((c) => {
    const script = byUrl.get(c.url); return { file: c.file, ...summarizeCoverageForFile(c.url, script?.functions, c.exports) };
  });
  const count = (s) => perCore.filter((x) => x.status === s).length; const totalCores = cores.length; const activeCalledCount = count('ACTIVE_CALLED');
  const body = { totalCores, activeCalledCount, loadedOnlyCount: count('LOADED_ONLY'), zeroHitCount: count('ZERO_HIT'), hitRate: totalCores ? activeCalledCount / totalCores : 0, command: 'node tools/audit_91cores_runtime_hits.mjs', exitCode: log.some((x) => !x.ok) ? 1 : 0, scenarios: log, scenario: log, honestyNote: '函数按名称匹配 V8 精确覆盖率；重名或无法归属的导出标入 unknownFunctions，不计入命中。', perCore };
  const artifactSha256 = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex'); const result = { ...body, artifactSha256 };
  if (outFile) { fs.mkdirSync(path.dirname(outFile), { recursive: true }); fs.writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`); }
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--out'); const outFile = i > 0 ? path.resolve(process.argv[i + 1]) : path.join(DEFAULT_ROOT, 'data', 'audit_91cores_runtime_hits.json');
  run91CoresRuntimeAudit({ outFile }).then((r) => {
    process.exitCode = r.exitCode;
    console.log(`cores=${r.totalCores} ACTIVE_CALLED=${r.activeCalledCount} LOADED_ONLY=${r.loadedOnlyCount} ZERO_HIT=${r.zeroHitCount} hitRate=${r.hitRate.toFixed(3)} sha256=${r.artifactSha256}`);
    for (const s of r.scenario) console.log(`  [${s.ok ? 'ok' : 'FAIL'}] ${s.step}${s.error ? ` — ${s.error}` : ''}`);
    console.log(`  → ${outFile}`);
  }).catch((e) => { console.error(e); process.exit(1); });
}
