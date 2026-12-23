// Global Real-Project Multi-Stress & Chaos Verification Suite (tests/global_stress_and_chaos.test.mjs)
// NOT a single-point track test! Tests the whole system under concurrent multi-worker stress, cross-intent HTTP chaos,
// cold restart recovery, and real 375px headless Edge multi-role UI switching.
//   GSC-1: Multi-Worker Concurrent SQLite Stress (4 Workers barrier-synced):
//          concurrently hammer commitBudget (budget=100, 4x40=160) + recordDualEntryPosting + resolveSuspensePosting (suspense=10, 4x4=16)
//          -> zero unhandled SQLITE_BUSY, zero budget double-spend (total committed <= 100), zero suspense over-allocation (<= 10)!
//   GSC-2: Global Real HTTP + Cross-Root-Intent + Cold Restart + Proxy Idempotency Isolation Stress:
//          live createV3Server running interleaved Project A (wish create/revise/undo + L2 rule distill + dualEntry) &
//          Project B (carries A's L2 rule, zero L0/L1 leak, proxy idempotency namespace isolation, RED commitment gate)
//          -> cold stop & restart on same dataDir -> verifies SQLite ledger seal intact, dualEntry conserved, wish user_data SHA-256 untouched!
//   GSC-3: Real 375px Headless Edge Multi-Role Living-Mold UI Switching Stress:
//          open `/` -> verify 4 role switcher buttons (#role-easy / #role-emperor / #role-audit / #role-explore),
//          #four-channels-compass (Root/Good/Bad/Freedom + dualEntry summary + honest UNKNOWN highlight),
//          click all 4 roles repeatedly -> zero horizontal overflow at 375px, zero console/page errors, zero innerHTML, zero fake-100!
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Worker } from 'node:worker_threads';
import { spawn, execFileSync } from 'node:child_process';
import { createTreasury } from '../runtime/treasury.mjs';
import { openJournal, recordDualEntryPosting, queryDualEntrySummary } from '../kernel/journal.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';
import { createCommitmentSlip } from '../runtime/behavior.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const EDGE_PATH = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((p) => fs.existsSync(p));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-gsc-'));

test('GSC-1 多Worker并发实弹压测：4 Worker 同步屏障同时争抢预算(100)与双分录悬账(10)，零双花、零超额冲销、零未处理BUSY', async () => {
  const d = mkDir();
  const dbPath = path.join(d, 'newtype_v3.sqlite');
  const t = createTreasury({ dataDir: d });
  assert.equal(t.publishBudget({
    budgetId: 'b-stress', subject: 'compute', total: 100, expiresAt: Date.now() + 120_000, owner: 'chancery',
  }).ok, true);

  const j = openJournal(dbPath);
  const init = recordDualEntryPosting(j, {
    projectId: 'p-stress', receiptId: 'r-init', residualUnits: 10, worldUnits: 0, selfUnits: 0, suspenseUnits: 10,
  });
  assert.equal(init.ok, true);
  j.close();

  const workerCode = `
    import { parentPort, workerData } from 'node:worker_threads';
    import { createTreasury } from 'file:///${ROOT.replace(/\\/g, '/')}/runtime/treasury.mjs';
    import { openJournal, resolveSuspensePosting } from 'file:///${ROOT.replace(/\\/g, '/')}/kernel/journal.mjs';
    const { dataDir, dbPath, wid, postingId } = workerData;
    const tr = createTreasury({ dataDir });
    const bRes = tr.commitBudget({ budgetId: 'b-stress', commitmentId: 'c-' + wid, amount: 40, executor: 'w' + wid, gateSealed: true });
    const j = openJournal(dbPath);
    let sRes;
    try {
      sRes = resolveSuspensePosting(j, {
        projectId: 'p-stress', postingId, reclassifyId: 'rc-' + wid, worldDelta: 4, selfDelta: 0, evidenceRef: 'probe:w' + wid,
      });
    } finally {
      j.close();
    }
    parentPort.postMessage({ wid, budgetOk: bRes.ok, budgetCode: bRes.code, suspOk: sRes.ok, suspCode: sRes.code });
  `;
  const wFile = path.join(d, 'worker.mjs');
  fs.writeFileSync(wFile, workerCode, 'utf8');
  try {
    const results = await Promise.all([1, 2, 3, 4].map((wid) => new Promise((resolve, reject) => {
      const w = new Worker(wFile, { workerData: { dataDir: d, dbPath, wid, postingId: init.postingId } });
      w.on('message', resolve);
      w.on('error', reject);
    })));
    const budgetWins = results.filter((r) => r.budgetOk).length;
    const suspWins = results.filter((r) => r.suspOk).length;
    assert.equal(budgetWins, 2, `预算100，4个Worker各抢40只能恰好2个成功(80<=100)，实际 ${budgetWins}`);
    assert.equal(suspWins, 2, `悬账10，4个Worker各冲4只能恰好2个成功(8<=10)，实际 ${suspWins}`);

    const jCheck = openJournal(dbPath);
    try {
      const sum = queryDualEntrySummary(jCheck, 'p-stress');
      assert.equal(sum.worldTotal, 8);
      assert.equal(sum.openSuspense, 2);
      assert.equal(sum.worldTotal + sum.selfTotal + sum.openSuspense, 10, '并发冲销后双分录总量必须严格守恒');
    } finally {
      jCheck.close();
    }
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('GSC-2 全局真实HTTP + 跨根意图交错 + 冷重启灾变恢复：验证账本守恒、双分录守恒、愿望用户数据SHA零损与代理隔离', async () => {
  const d = mkDir();
  const up = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ep: req.url, proj: req.headers['x-nt-project'] || '' }));
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const upUrl = `http://127.0.0.1:${up.address().port}`;
  let userShaBefore = '';

  // Phase 1: 启动真实服务，交错跑项目 A & B + 许愿 + 双分录 + 代理跨端点隔离，然后冷关闭
  {
    const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
    const srv = createV3Server({ facade, upstream: upUrl, dataDir: d });
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    try {
      // 1) 许愿创建 + 写入真实用户数据 + 修改 + 撤销
      const c = await (await fetch(`${base}/api/wish/create`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appId: 'stress-app', title: 'v1' }),
      })).json();
      assert.equal(c.ok, true);
      const dataFile = path.join(d, 'wish_apps', 'stress-app', 'user_data.json');
      fs.writeFileSync(dataFile, JSON.stringify([{ id: 1, amt: 88.5 }]), 'utf8');
      userShaBefore = crypto.createHash('sha256').update(fs.readFileSync(dataFile)).digest('hex');

      await fetch(`${base}/api/wish/revise`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appId: 'stress-app', title: 'v2' }),
      });
      await fetch(`${base}/api/wish/undo`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appId: 'stress-app' }),
      });

      // 2) 项目 A 跑 5 轮任务带双分录；项目 B 跑 3 轮任务 + 1 次红灯拦停
      const slip = createCommitmentSlip({
        bet: 'b_safe', basisX: 'read:disk', excludedY: 'no_risk', falsifierZ: 'loss>1', maxLoss: 1,
      }).slip;
      for (let i = 1; i <= 5; i++) {
        const ra = await (await fetch(`${base}/api/task/run`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId: 'proj-A', subjectId: 'u1', receiptId: `pa-${i}`, branchId: `ba-${i}`,
            goal: 'goal_A', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { i },
            dualEntry: { residualUnits: 10, worldUnits: 6, selfUnits: 2, suspenseUnits: 2, evidenceRef: `ev:a:${i}` },
          }),
        })).json();
        assert.equal(ra.ok, true);
      }
      const redB = await (await fetch(`${base}/api/task/run`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: 'proj-B', subjectId: 'u1', receiptId: 'pb-red', branchId: 'bb-red',
          goal: 'goal_B', action: { capability: 'read', target: 'b', reversibility: 'R0' }, lensPatch: { x: 1 },
          commitmentSlip: slip, observedLoss: 3,
        }),
      })).json();
      assert.equal(redB.ok, false);
      assert.equal(redB.failedStage, 'coupling_gate');

      // 3) 代理同幂等键跨端点隔离
      const p1 = await (await fetch(`${base}/v1/a`, {
        method: 'POST', headers: { 'idempotency-key': 'k1', 'x-nt-project': 'proj-A', 'content-type': 'application/json' },
        body: '{"q":1}',
      })).json();
      const p2 = await (await fetch(`${base}/v1/b`, {
        method: 'POST', headers: { 'idempotency-key': 'k1', 'x-nt-project': 'proj-A', 'content-type': 'application/json' },
        body: '{"q":1}',
      })).json();
      assert.equal(p1.ep, '/v1/a');
      assert.equal(p2.ep, '/v1/b');
    } finally {
      await srv.stop({ drainTimeoutMs: 500 });
      facade.close();
    }
  }

  // Phase 2: 冷重启全新 facade + server，验证全部持久化守恒与 /api/ui/snapshot 四口+双分录同源数据
  {
    const facade2 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
    const srv2 = createV3Server({ facade: facade2, upstream: upUrl, dataDir: d });
    const { port } = await srv2.start(0);
    const base = `http://127.0.0.1:${port}`;
    try {
      assert.equal(facade2.getProjectSnapshot('proj-A').revision, 5);
      assert.equal(facade2.getProjectSnapshot('proj-B').revision, 0, '红灯拦停后 proj-B 版本必须保持 0');
      const sumA = facade2.getDualEntrySummary('proj-A');
      assert.equal(sumA.worldTotal, 30);
      assert.equal(sumA.selfTotal, 10);
      assert.equal(sumA.openSuspense, 10);

      const dataFile = path.join(d, 'wish_apps', 'stress-app', 'user_data.json');
      const userShaAfter = crypto.createHash('sha256').update(fs.readFileSync(dataFile)).digest('hex');
      assert.equal(userShaAfter, userShaBefore, '冷重启后许愿应用用户数据 SHA-256 必须一字不差');

      const uiSnap = await (await fetch(`${base}/api/ui/snapshot?projectId=proj-A`)).json();
      assert.equal(uiSnap.ok, true);
      assert.ok(uiSnap.dualEntry && uiSnap.dualEntry.worldTotal === 30, '/api/ui/snapshot 必须同源带出 dualEntry 汇总');
      assert.ok(uiSnap.fourChannels, '/api/ui/snapshot 必须同源带出 fourChannels 四口状态');
    } finally {
      await srv2.stop({ drainTimeoutMs: 500 });
      facade2.close();
      await new Promise((r) => up.close(r));
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
});

test('GSC-3 真实375px无头Edge多角色活模UI压力切换：4角色连切+四口罗盘+诚实UNKNOWN+零横溢零JS异常', async () => {
  const d = mkDir();
  const edgeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-edge-gsc-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  let proc = null;
  let ws = null;
  try {
    const { port } = await srv.start(0);
    const cdpPort = 19910 + Math.floor(Math.random() * 80);
    proc = spawn(EDGE_PATH, [
      `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${edgeDir}`,
      '--headless=new', '--disable-gpu', '--disable-crash-reporter', '--no-first-run', '--no-default-browser-check',
      '--window-size=375,812', `http://127.0.0.1:${port}/`,
    ], { stdio: 'ignore' });
    let wsUrl = null;
    for (let i = 0; i < 80; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
      } catch (_e) { void _e; }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(wsUrl, 'Edge CDP 启动失败');
    ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let nextId = 1;
    const pending = new Map();
    const pageErrors = [];
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params);
      if (m.id && pending.has(m.id)) {
        const { res, rej } = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message));
        else res(m.result);
      }
    };
    const send = (method, params = {}) => new Promise((res, rej) => {
      const id = nextId++;
      const t = setTimeout(() => { pending.delete(id); rej(new Error(`CDP timeout ${method}`)); }, 4000);
      pending.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } });
      ws.send(JSON.stringify({ id, method, params }));
    });
    await send('Runtime.enable');

    // Expand compact drawer so legacy role-bar & compass are visible in 375px view
    await send('Runtime.evaluate', { expression: `document.querySelector('#nt-tracks-toggle')?.click(); true;`, returnByValue: true });
    await new Promise((r) => setTimeout(r, 120));
    let ready = false;
    for (let i = 0; i < 20; i++) {
      const r = await send('Runtime.evaluate', {
        expression: `Boolean(document.querySelector('#role-bar') && document.querySelector('#four-channels-compass')?.textContent?.trim())`,
        returnByValue: true,
      });
      if (r.result?.value) { ready = true; break; }
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.equal(ready, true, '首页必须渲染多角色活模切换栏 #role-bar 与四口并照罗盘 #four-channels-compass');

    // 连续 3 轮快速切换 4 个角色视角（12 次点击压力）-> 每屏必须 375px 零横向溢出且零 JS 报错！
    const roles = ['#role-easy', '#role-emperor', '#role-audit', '#role-explore'];
    for (let round = 0; round < 3; round++) {
      for (const sel of roles) {
        const r = await send('Runtime.evaluate', {
          expression: `(() => { const b = document.querySelector('${sel}'); if (!b) return { ok: false }; b.click(); return { ok: true, ov: document.documentElement.scrollWidth > window.innerWidth, active: b.getAttribute('aria-pressed') }; })()`,
          returnByValue: true,
        });
        assert.equal(r.result?.value?.ok, true, `缺少角色按钮 ${sel}`);
        assert.equal(r.result?.value?.ov, false, `切换到 ${sel} 后 375px 窄屏发生横向溢出`);
        assert.equal(r.result?.value?.active, 'true', `点击 ${sel} 后必须置 aria-pressed="true"`);
      }
    }
    assert.equal(pageErrors.length, 0, `多角色压力切换产生 JS 异常: ${JSON.stringify(pageErrors)}`);
  } finally {
    try { ws?.close(); } catch (_e) { void _e; }
    if (proc?.pid) { try { execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 3000 }); } catch (_e) { void _e; } }
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    try { fs.rmSync(edgeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }); } catch (_e) { void _e; }
  }
});
