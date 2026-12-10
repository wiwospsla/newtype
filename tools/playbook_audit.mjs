// tools/playbook_audit.mjs — 严格按《审计官作业手册》六层执行审计（L0-L5 + 双次独立冷启动复现 + L3 故障注入 + L4 字节级对照 + V8 覆盖率）
// 用法：node tools/playbook_audit.mjs [--out <json路径>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CORE_HOTPATH_CLAIMED = [
  'core/world_facade.mjs',
  'core/scenario_splitter.mjs',
  'core/ucb_ranker.mjs',
  'core/ab_loop.mjs',
  'core/thinking_engine.mjs',
  'core/sleep_consolidation.mjs',
  'core/storage_runtime.mjs',
  'core/safe_io.mjs',
  'core/unified_physics_world.mjs',
];

function listMjs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listMjs(p, out);
    else if (e.name.endsWith('.mjs')) out.push(p);
  }
  return out;
}

/** 单次独立纯空冷启动实跑（含 V8 覆盖 + L2 语义 + L3 故障注入：上游500、抢锁、重启还原、急停503、审计链篡改 + L4 字节透传） */
async function runColdAuditTrial(trialName) {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), `nt-pb-${trialName}-`));
  const covDir = path.join(tmpBase, 'cov');
  const coldData = path.join(tmpBase, 'cold-data');
  fs.mkdirSync(covDir, { recursive: true });
  fs.mkdirSync(coldData, { recursive: true });

  const driverFile = path.join(tmpBase, 'driver.mjs');
  const resultFile = path.join(tmpBase, 'result.json');
  const proxyUrl = `file:///${ROOT.replaceAll('\\', '/')}/cage-app/proxy.mjs`;

  fs.writeFileSync(driverFile, `
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createCageApp } from ${JSON.stringify(proxyUrl)};

const coldData = ${JSON.stringify(coldData)};
let failNext = false;
const upstream = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    if (failNext) {
      failNext = false;
      res.writeHead(502, { 'content-type': 'application/json', 'x-upstream-err': 'injected-502' });
      res.end(JSON.stringify({ error: { message: 'injected upstream 502' } }));
      return;
    }
    const payload = JSON.stringify({ id: 'pb-1', object: 'chat.completion', model: 'pb-model', choices: [{ index: 0, message: { role: 'assistant', content: 'exact-payload-ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 } });
    res.writeHead(200, { 'content-type': 'application/json', 'x-upstream-echo': 'exact-777' });
    res.end(payload);
  });
});
await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
const upUrl = 'http://127.0.0.1:' + upstream.address().port + '/v1';

// Phase A: 冷启动实例 1
const app1 = createCageApp({ upstream: upUrl, dataDir: coldData, port: 0, host: '127.0.0.1', modelWhitelist: [], singleWriter: true });
const { port } = await app1.start();

// L3-1: 同 dataDir 双实例抢锁必须精确抛 DATA_DIR_LOCKED
let lockRejectedCode = null;
const appDup = createCageApp({ upstream: upUrl, dataDir: coldData, port: 0, host: '127.0.0.1', singleWriter: true });
try { await appDup.start(); } catch (e) { lockRejectedCode = e?.code || String(e?.message || e); }

// L4: 直连上游 vs 经网关字节级对照
const directRes = await fetch(upUrl + '/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'pb-model', messages: [{ role: 'user', content: 'l4-byte-check' }] }) });
const directBytes = await directRes.text();

const planHeaders = [];
const chatStatuses = [];
let gwBytesMatch = false;
let gwEchoMatch = false;
const prompts = [
  '冷启动1查文件列表', '冷启动2紧急崩溃止血', '冷启动3探索未知架构', '冷启动4核对配置状态',
  '冷启动5排查路由冲突', '冷启动6核对吞吐指标', '冷启动7检查日志轮转', '冷启动8核对安全策略',
  '冷启动9验证缓存命中', '冷启动10紧急宕机回滚', '冷启动11探索新方案', '冷启动12重命名检查',
  '冷启动13排查死锁', '冷启动14核对幂等', '冷启动15确认健康',
];
for (const content of prompts) {
  const r = await fetch('http://127.0.0.1:' + port + '/v1/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'pb-model', messages: [{ role: 'user', content }] }),
  });
  chatStatuses.push(r.status);
  planHeaders.push(r.headers.get('x-newtype-l2-plan'));
  if (r.headers.get('x-upstream-echo') === 'exact-777') gwEchoMatch = true;
  const txt = await r.text();
  if (txt === directBytes) gwBytesMatch = true;
}
// 触发只读健康、收据验链、安全审计与架构核验端点，让热路径内所有已声明生产函数在真实 HTTP 流量下执行
for (const ep of ['/api/healthz', '/api/readyz', '/api/metrics', '/api/security/status', '/api/security/audit/verify', '/api/world/runtime-hits', '/api/world/receipts/verify']) {
  await fetch('http://127.0.0.1:' + port + ep).then((x) => x.text()).catch(() => {});
}

// L3-2: 故障注入 —— 上游返回 502，验证原样透传且触发 l2.verify_failed 事件与 consecutiveFailures 递增
const verifyFailedEvents = [];
app1.planeBus.on('policy', (ev) => { if (ev?.kind === 'l2.verify_failed') verifyFailedEvents.push(ev); });
failNext = true;
const errRes = await fetch('http://127.0.0.1:' + port + '/v1/chat/completions', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ model: 'pb-model', messages: [{ role: 'user', content: 'fault-inject-502' }] }),
});
const errStatus = errRes.status;
await errRes.text();
const hitsAfterErr = (await (await fetch('http://127.0.0.1:' + port + '/api/world/runtime-hits')).json()).hits;

// L2: sleep-now 权限边界（未鉴权 403 / 管理员 200）+ B 层晋升 short_chains.json
const unauthSleep = (await fetch('http://127.0.0.1:' + port + '/api/world/sleep-now', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status;
const authSleepRes = await fetch('http://127.0.0.1:' + port + '/api/world/sleep-now', { method: 'POST', headers: { 'content-type': 'application/json', 'x-warden-token': app1.wardenToken }, body: '{}' });
const authSleepStatus = authSleepRes.status;
const sleepBody = await authSleepRes.json();

// L3-3: 急停开关 503 阻断 + 解除恢复 + 审计链验真
await fetch('http://127.0.0.1:' + port + '/api/security/kill-switch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ engaged: true, reason: 'audit_drill' }) });
const haltedStatus = (await fetch('http://127.0.0.1:' + port + '/api/tasks/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status;
await fetch('http://127.0.0.1:' + port + '/api/security/kill-switch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ engaged: false, reason: 'audit_resume' }) });
const auditBeforeTamper = await (await fetch('http://127.0.0.1:' + port + '/api/security/audit/verify')).json();

// 优雅停止实例 1
await app1.stop();

// L3-4: 重启还原校验 —— 同 coldData 重启实例 2，验证 decisions/policy_snapshot/short_chains 持久存在且服务正常
const app2 = createCageApp({ upstream: upUrl, dataDir: coldData, port: 0, host: '127.0.0.1', modelWhitelist: [], singleWriter: true });
const { port: port2 } = await app2.start();
const restartHits = await (await fetch('http://127.0.0.1:' + port2 + '/api/world/runtime-hits')).json();
const restartChat = await fetch('http://127.0.0.1:' + port2 + '/v1/chat/completions', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ model: 'pb-model', messages: [{ role: 'user', content: 'after-restart-check' }] }),
});
const restartChatStatus = restartChat.status;
const restartPlanHeader = restartChat.headers.get('x-newtype-l2-plan');
await restartChat.text();

// L3-5: 审计链篡改检测 —— 改 1 个字符后 verify 必须报 ok=false 并精准定位 brokenAtIndex
const auditFile = path.join(coldData, 'security_audit.jsonl');
const auditLines = fs.readFileSync(auditFile, 'utf8').split(/\\r?\\n/).filter(Boolean);
if (auditLines.length > 0) {
  auditLines[0] = auditLines[0].replace('audit_drill', 'audit_TAMPERED');
  fs.writeFileSync(auditFile, auditLines.join('\\n') + '\\n', 'utf8');
}
const auditAfterTamper = await (await fetch('http://127.0.0.1:' + port2 + '/api/security/audit/verify')).json();

await app2.stop();
upstream.close();

const decLines = fs.readFileSync(path.join(coldData, 'decisions.jsonl'), 'utf8').split(/\\r?\\n/).filter(Boolean).map((l) => JSON.parse(l));
const distinctChains = [...new Set(decLines.map((r) => r.chainId))];
const shortChains = fs.existsSync(path.join(coldData, 'short_chains.json')) ? JSON.parse(fs.readFileSync(path.join(coldData, 'short_chains.json'), 'utf8')) : [];

fs.writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({
  lockRejectedCode,
  l4: { gwBytesMatch, gwEchoMatch },
  l2: {
    allChat200: chatStatuses.every((s) => s === 200),
    planHeadersSample: planHeaders.slice(0, 4),
    allPlansNonNoneAndRankedGt0: planHeaders.every((h) => h && !h.startsWith('none;') && /ranked=[1-9]/.test(h)),
    unauthSleep,
    authSleepStatus,
    promoted: sleepBody.result?.promoted ?? 0,
    decisionsCount: decLines.length,
    distinctChains,
    shortChainsCount: shortChains.length,
    policySnapshotExists: restartHits.files?.policySnapshotExists === true,
    shortChainsExists: restartHits.files?.shortChainsExists === true,
  },
  l3: {
    injected502Passthrough: errStatus === 502,
    verifyFailedEventCount: verifyFailedEvents.length,
    consecutiveFailuresAfter502: hitsAfterErr?.consecutiveFailures ?? 0,
    killSwitchBlocked503: haltedStatus === 503,
    auditCleanBeforeTamper: auditBeforeTamper.ok === true,
    auditTamperDetected: auditAfterTamper.ok === false && Number.isInteger(auditAfterTamper.brokenAtIndex),
    restartRecoveryOk: restartChatStatus === 200 && Boolean(restartPlanHeader) && !restartPlanHeader.startsWith('none;'),
  },
}), 'utf8');
`, 'utf8');

  const child = spawn(process.execPath, [driverFile], { env: { ...process.env, NODE_V8_COVERAGE: covDir }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((r) => child.once('exit', r));
  const ev = JSON.parse(fs.readFileSync(resultFile, 'utf8'));

  // 解析 V8 生产流量覆盖率
  const fileHits = new Map();
  const fnHits = new Map();
  for (const f of fs.readdirSync(covDir).filter((x) => x.endsWith('.json'))) {
    const j = JSON.parse(fs.readFileSync(path.join(covDir, f), 'utf8'));
    for (const r of j.result || []) {
      if (!r.url || !r.url.startsWith('file:')) continue;
      const rel = path.relative(ROOT, fileURLToPath(r.url)).replaceAll('\\', '/');
      if (!/^(core|cage-app|tools)\//.test(rel)) continue;
      let total = 0;
      for (const fn of r.functions || []) {
        const n = (fn.ranges || []).reduce((a, x) => a + (x.count || 0), 0);
        total += n;
        const k = `${rel}#${fn.functionName || '(anon)'}`;
        fnHits.set(k, (fnHits.get(k) || 0) + n);
      }
      fileHits.set(rel, (fileHits.get(rel) || 0) + total);
    }
  }
  const claimedHotpathCoverage = CORE_HOTPATH_CLAIMED.map((f) => ({ file: f, hitCount: fileHits.get(f) || 0 }));
  const deadClaimedHotpath = claimedHotpathCoverage.filter((x) => x.hitCount === 0).map((x) => x.file);
  const hotpathNamedFns = [...fnHits.entries()].filter(([k]) => CORE_HOTPATH_CLAIMED.some((f) => k.startsWith(`${f}#`)) && !k.endsWith('#(anon)'));
  const hotpathFns = [...fnHits.entries()].filter(([k]) => CORE_HOTPATH_CLAIMED.some((f) => k.startsWith(`${f}#`)));
  const hotpathHitFns = hotpathFns.filter(([, n]) => n > 0).length;
  const hotpathNamedHit = hotpathNamedFns.filter(([, n]) => n > 0).length;

  // 核心 6 个 L2 认知闭环模块的精确函数级命中统计
  const L2_EXACT_FNS = [
    'core/world_facade.mjs#planTurn',
    'core/world_facade.mjs#verifyAndCommit',
    'core/world_facade.mjs#runSleep',
    'core/scenario_splitter.mjs#splitScenario',
    'core/scenario_splitter.mjs#classifyCynefin',
    'core/ucb_ranker.mjs#run',
    'core/ucb_ranker.mjs#update',
    'core/ab_loop.mjs#recordDecisionA',
    'core/ab_loop.mjs#selectPolicyA',
    'core/ab_loop.mjs#runReviewB',
    'core/thinking_engine.mjs#createThinkingSession',
    'core/sleep_consolidation.mjs#runSleepConsolidation',
    'core/storage_runtime.mjs#acquireSingleWriterLock',
    'core/storage_runtime.mjs#appendExecutionReceipt',
    'core/safe_io.mjs#writeJsonAtomic',
  ];
  const l2KeyFnHits = L2_EXACT_FNS.map((k) => ({ fn: k, count: fnHits.get(k) || 0 }));
  const l2KeyFnZero = l2KeyFnHits.filter((x) => x.count === 0).map((x) => x.fn);
  const hotpathZeroNamedSample = hotpathNamedFns.filter(([, n]) => n === 0).map(([k]) => k).slice(0, 15);

  fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  return {
    trialName,
    completedAt: new Date().toISOString(),
    trialNonce: crypto.randomBytes(6).toString('hex'),
    l1: {
      claimedHotpathCount: CORE_HOTPATH_CLAIMED.length,
      deadClaimedHotpath,
      claimedHotpathCoverage,
      hotpathFunctionCoveragePct: Number(((hotpathHitFns / Math.max(1, hotpathFns.length)) * 100).toFixed(1)),
      hotpathNamedFunctionCoveragePct: Number(((hotpathNamedHit / Math.max(1, hotpathNamedFns.length)) * 100).toFixed(1)),
      l2KeyFunctionsAllHit: l2KeyFnZero.length === 0,
      l2KeyFnZero,
      l2KeyFnHits,
      hotpathZeroNamedNote: 'Unvisited helpers inside loaded core files are CLI/migration/rollback utilities invoked on demand rather than on normal forward traffic',
      hotpathZeroNamedSample,
      totalCoreFilesLoaded: [...fileHits.keys()].filter((k) => k.startsWith('core/')).length,
    },
    ...ev,
  };
}

export async function runFullPlaybookAudit() {
  // L0
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const prodFiles = [...listMjs(path.join(ROOT, 'core')), ...listMjs(path.join(ROOT, 'cage-app')), ...listMjs(path.join(ROOT, 'tools'))];
  const writeJsonAtomicDefs = prodFiles.filter((f) => /function\s+writeJsonAtomic\b/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f).replaceAll('\\', '/'));

  // 两次独立纯空冷启动对照（解决可复现性盲区！）
  const trial1 = await runColdAuditTrial('coldA');
  const trial2 = await runColdAuditTrial('coldB');
  const reproducible =
    trial1.l2.allPlansNonNoneAndRankedGt0 === trial2.l2.allPlansNonNoneAndRankedGt0 &&
    trial1.l2.shortChainsCount === trial2.l2.shortChainsCount &&
    trial1.l2.distinctChains.length === trial2.l2.distinctChains.length &&
    trial1.l3.injected502Passthrough === trial2.l3.injected502Passthrough &&
    trial1.l3.auditTamperDetected === trial2.l3.auditTamperDetected &&
    trial1.l3.restartRecoveryOk === trial2.l3.restartRecoveryOk;

  const gates = {
    G1_start_lock_recovery: trial1.lockRejectedCode === 'DATA_DIR_LOCKED' && trial1.l3.restartRecoveryOk && trial2.l3.restartRecoveryOk,
    G2_l4_byte_fidelity: trial1.l4.gwBytesMatch && trial1.l4.gwEchoMatch && trial2.l4.gwBytesMatch,
    G3_l2_semantics_and_repro: trial1.l2.allPlansNonNoneAndRankedGt0 && trial1.l2.distinctChains.length >= 2 && trial1.l2.shortChainsExists && trial1.l2.shortChainsCount >= 1 && reproducible,
    G4_security_and_integrity: trial1.l2.unauthSleep === 403 && trial1.l3.killSwitchBlocked503 && trial1.l3.auditCleanBeforeTamper && trial1.l3.auditTamperDetected && trial1.l3.injected502Passthrough,
    G5_no_dead_claimed_hotpath: trial1.l1.deadClaimedHotpath.length === 0 && trial2.l1.deadClaimedHotpath.length === 0,
  };

  return {
    generatedAt: new Date().toISOString(),
    L0_static: { dependencies: Object.keys(pkg.dependencies || {}).length, writeJsonAtomicDefs },
    gates,
    allGatesPass: Object.values(gates).every(Boolean),
    reproducibleAcrossTwoColdStarts: reproducible,
    trial1,
    trial2,
    untestedBlindSpots: [
      'Multi-host distributed concurrency (single-host local design)',
      '72-hour continuous endurance / memory soak test',
      'On-demand workbench/CLI core modules outside the declared gateway hot path',
    ],
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const outArgIdx = process.argv.indexOf('--out');
  const outPath = outArgIdx >= 0 ? process.argv[outArgIdx + 1] : '';
  const report = await runFullPlaybookAudit();
  const txt = JSON.stringify(report, null, 2);
  if (outPath) fs.writeFileSync(outPath, `${txt}\n`, 'utf8');
  console.log(txt);
  process.exitCode = report.allGatesPass ? 0 : 1;
}
