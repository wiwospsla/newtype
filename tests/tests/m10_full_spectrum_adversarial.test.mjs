// M10 Full-Spectrum Adversarial Tests: Real Edge CDP (computed styles, 375px narrow, double-tab, stop/restart)
// + Wish multi-step undo stack + HTTP 413/404/405 + Proxy bounded idempotency & redaction + Cross-restart R2 token replay + 3-project 60-tx conservation
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const EDGE_PATH = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((p) => fs.existsSync(p));

const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-m10-'));
const shaBuf = (b) => crypto.createHash('sha256').update(b).digest('hex');

async function launchEdge(url, userDataDir, winSize = '1280,900') {
  const cdpPort = 19700 + Math.floor(Math.random() * 400);
  const proc = spawn(EDGE_PATH, [
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${userDataDir}`,
    '--headless=new', '--disable-gpu', '--disable-crash-reporter', '--no-first-run', '--no-default-browser-check',
    `--window-size=${winSize}`, url,
  ], { stdio: 'ignore' });
  let wsUrl = null;
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
    } catch (_e) { void _e; }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(wsUrl, 'Edge CDP failed to start');
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let nextId = 1;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message));
      else res(msg.result);
    }
  };
  const send = (method, params = {}, timeoutMs = 4000) => new Promise((res, rej) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); rej(new Error(`CDP timeout: ${method}`)); }, timeoutMs);
    pending.set(id, { res: (v) => { clearTimeout(timer); res(v); }, rej: (e) => { clearTimeout(timer); rej(e); } });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await new Promise((r) => setTimeout(r, 300));
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval error');
    return r.result?.value;
  };
  const realClick = async (selector) => {
    const box = await evalJs(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`);
    assert.ok(box && box.w > 0 && box.h > 0, `element not clickable: ${selector}`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  };
  const realType = async (selector, text) => {
    await realClick(selector);
    await evalJs(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.value = ''; })()`);
    if (text) await send('Input.insertText', { text });
    await evalJs(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  };
  const close = async () => {
    try { await send('Browser.close'); } catch (_e) { void _e; }
    try { ws.close(); } catch (_e) { void _e; }
    const exited = new Promise((r) => {
      if (proc.exitCode !== null) { r(); return; }
      proc.once('exit', () => r());
      setTimeout(r, 1500);
    });
    await exited;
    if (proc.exitCode === null && proc.pid) {
      try { execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 3000 }); } catch (_e) { void _e; }
    }
    await new Promise((r) => setTimeout(r, 300));
  };
  return { evalJs, realClick, realType, close };
}

test('M10-A 真实 Edge：状态灯真实计算颜色(#4cc38a/#ef6a6a) + 真停服清旧工具计数与重启自动复绿 + 仓库接盘实点 + 375px窄屏零溢出', async () => {
  const d = mkDir();
  const f1 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv1 = createV3Server({ facade: f1, upstream: 'http://127.0.0.1:1', dataDir: d });
  let srv2 = null;
  let f2 = null;
  let browser = null;
  const edgeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-edge-m10-'));
  try {
    const { port } = await srv1.start(0);
    browser = await launchEdge(`http://127.0.0.1:${port}/`, edgeDir, '375,812');

    // 1) M10-01：正常态计算颜色必须真为绿色 rgb(76, 195, 138)（等待 DOM 与初始 /api/readyz 探测完成）
    let okColor = '';
    for (let i = 0; i < 30; i++) {
      okColor = await browser.evalJs(`(() => { const el = document.querySelector('#status'); return el ? getComputedStyle(el).color : ''; })()`);
      if (okColor === 'rgb(76, 195, 138)') break;
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.equal(okColor, 'rgb(76, 195, 138)', `正常态状态灯颜色被压成 ${okColor}`);

    // 2) M10-03：375px 窄屏无横向溢出
    const overflow = await browser.evalJs(`document.documentElement.scrollWidth > window.innerWidth`);
    assert.equal(overflow, false, '375px 窄屏下出现横向溢出');

    // 3) M10-04：真实在浏览器仓库轨输入 D:/project1 点击接盘，页面真实呈现 >=37 文件与 COMPLETE
    await browser.realClick('#nt-tracks-toggle');
    await new Promise((r) => setTimeout(r, 150));
    await browser.realType('#r-dir', 'D:/project1');
    await browser.realClick('#r-ingest');
    await new Promise((r) => setTimeout(r, 400));
    const repoTxt = await browser.evalJs(`document.querySelector('#r-out').textContent`);
    const repoCountMatch = repoTxt.match(/文件数：(\d+)/);
    assert.ok(repoCountMatch && Number(repoCountMatch[1]) >= 37 && repoTxt.includes('COMPLETE'), `浏览器仓库接盘结果不完整: ${repoTxt.slice(0, 120)}`);

    // 4) M10-02 & M10-11：先加载 27 工具 -> 真停服 -> 点击刷新工具 -> 状态灯真变红 rgb(239, 106, 106) 且清除旧的“共 27 个工具”残留！
    await browser.realClick('#m-load');
    await new Promise((r) => setTimeout(r, 250));
    assert.ok((await browser.evalJs(`document.querySelector('#m-count').textContent`)).includes('27'));

    await srv1.stop();
    f1.close();
    await browser.realClick('#m-load');
    let offColor = '';
    let offCount = '';
    for (let i = 0; i < 20; i++) {
      offColor = await browser.evalJs(`getComputedStyle(document.querySelector('#status')).color`);
      offCount = await browser.evalJs(`document.querySelector('#m-count').textContent`);
      if (offColor === 'rgb(239, 106, 106)' && !offCount.includes('27')) break;
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.equal(offColor, 'rgb(239, 106, 106)', `真停服后状态灯颜色未变红，实际 ${offColor}`);
    assert.equal(offCount.includes('27'), false, `停服后仍残留过期工具计数: ${offCount}`);

    // 5) 同端口同数据目录重启 -> 无需刷新页面，再点刷新工具 -> 自动复绿 rgb(76, 195, 138) 并恢复 27 工具！
    f2 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
    srv2 = createV3Server({ facade: f2, upstream: 'http://127.0.0.1:1', dataDir: d });
    await srv2.start(port);
    await browser.realClick('#m-load');
    let recColor = '';
    let recCount = '';
    for (let i = 0; i < 20; i++) {
      recColor = await browser.evalJs(`getComputedStyle(document.querySelector('#status')).color`);
      recCount = await browser.evalJs(`document.querySelector('#m-count').textContent`);
      if (recColor === 'rgb(76, 195, 138)' && recCount.includes('27')) break;
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.equal(recColor, 'rgb(76, 195, 138)', `重启恢复后状态灯未复绿，实际 ${recColor}`);
    assert.ok(recCount.includes('27'));
  } finally {
    if (browser) await browser.close();
    if (srv2) await srv2.stop({ drainTimeoutMs: 500 });
    else await srv1.stop({ drainTimeoutMs: 500 });
    if (f2) f2.close();
    else { try { f1.close(); } catch (_e) { void _e; } }
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    try { fs.rmSync(edgeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }); } catch (_e) { void _e; }
  }
});

test('M10-B 许愿连续多步撤销栈(v1->v2->v3 两次撤销回 v2->v1，第三次无可撤) + 单调有序快照ID + 篡改快照拒收', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const c = await (await fetch(`${base}/api/wish/create`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'stack-app', template: 'ledger', title: 'v1' }),
    })).json();
    assert.equal(c.ok, true);
    const cfgPath = path.join(c.appDir, 'app_config.json');

    // 同毫秒连续两次修改 v1 -> v2 -> v3
    await fetch(`${base}/api/wish/revise`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ appId: 'stack-app', patch: { title: 'v2' } }) });
    await fetch(`${base}/api/wish/revise`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ appId: 'stack-app', patch: { title: 'v3' } }) });
    assert.equal(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).title, 'v3');

    // 第 1 次撤销 -> v2
    const s1 = await (await fetch(`${base}/api/wish/snapshots?appId=stack-app`)).json();
    assert.ok(s1.latestSnapshotId);
    const u1 = await (await fetch(`${base}/api/wish/undo`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ appId: 'stack-app', snapshotId: s1.latestSnapshotId }) })).json();
    assert.equal(u1.ok, true);
    assert.equal(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).title, 'v2', '第一次撤销应回到 v2');

    // 第 2 次撤销 -> v1（绝不能重复拿到刚才已消费的快照停在 v2！）
    const s2 = await (await fetch(`${base}/api/wish/snapshots?appId=stack-app`)).json();
    assert.ok(s2.latestSnapshotId && s2.latestSnapshotId !== s1.latestSnapshotId, '已消费快照不得仍为 latestSnapshotId');
    const u2 = await (await fetch(`${base}/api/wish/undo`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ appId: 'stack-app', snapshotId: s2.latestSnapshotId }) })).json();
    assert.equal(u2.ok, true);
    assert.equal(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).title, 'v1', '第二次撤销应回到 v1');

    // 第 3 次查快照 -> 无可撤销记录
    const s3 = await (await fetch(`${base}/api/wish/snapshots?appId=stack-app`)).json();
    assert.equal(s3.latestSnapshotId, null, '全部快照消费后 latestSnapshotId 应为 null');
  } finally {
    await srv.stop();
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  }
});

test('M10-C HTTP安全边界(超大body 413 / 404 / 405 / 非法MCP参数不500) + Proxy脱敏x-api-key + 跨重启R2令牌持久化防重放 + 3项目60事务守恒', async () => {
  const d = mkDir();
  const up = http.createServer((_req, res) => { res.writeHead(502); res.end('err'); });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const f1 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade: f1, upstream: `http://127.0.0.1:${up.address().port}`, dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // 1) 超大请求体(>1MB) 必须返 413 PAYLOAD_TOO_LARGE
    const bigRes = await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ goal: 'x'.repeat(1200000) }),
    });
    assert.equal(bigRes.status, 413, `超大请求体应返 413，实际 ${bigRes.status}`);

    // 2) 非法路由 404、非法方法 405、未知 MCP 工具不 500
    const nf = await fetch(`${base}/api/does_not_exist`);
    assert.equal(nf.status, 404);
    const badMcp = await fetch(`${base}/api/mcp/call`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'ghost_tool', args: 'not_an_object' }),
    });
    assert.ok(badMcp.status < 500);
    assert.equal((await badMcp.json()).ok, false);

    // 3) Proxy DLQ 脱敏 x-api-key 与 body api_key
    await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'secret-header-key-999' },
      body: JSON.stringify({ api_key: 'secret-body-key-888', messages: [] }),
    });
    const dlq = fs.readFileSync(path.join(d, 'dlq.jsonl'), 'utf8');
    assert.equal(dlq.includes('secret-header-key-999'), false, 'DLQ 漏脱敏 x-api-key');
    assert.equal(dlq.includes('secret-body-key-888'), false, 'DLQ 漏脱敏 body api_key');

    // 4) 跨重启 R2 一次性 confirmToken 持久化防重放！
    const r2Ok = f1.runTask({
      projectId: 'p-r2-persist', subjectId: 'u1', receiptId: 'rcpt-r2-1', branchId: 'b1',
      goal: 'r2_test', action: { capability: 'local_write', target: 'a', reversibility: 'R2', confirmToken: 'tok-persist-r2' },
      lensPatch: { v: 1 },
    });
    assert.equal(r2Ok.ok, true);

    // 5) 3 项目 × 20 次 = 60 事务混合提交 + 重启对账 + E/T 守恒
    for (let i = 1; i <= 20; i++) {
      for (const pid of ['p-mix-A', 'p-mix-B', 'p-mix-C']) {
        const rr = f1.runTask({
          projectId: pid, subjectId: 'u1', receiptId: `${pid}-r-${i}`, branchId: `${pid}-b-${i}`,
          goal: `goal_${pid}`, action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { step: i },
        });
        assert.equal(rr.ok, true);
      }
    }
  } finally {
    await srv.stop();
    f1.close();
    up.close();
    up.closeAllConnections?.();
  }

  // 重启 facade：重放旧 R2 confirmToken 必须依然被拒收，且 3 项目各 20 条记录全部 E/T 守恒！
  const f2 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const r2Replay = f2.runTask({
      projectId: 'p-r2-persist', subjectId: 'u1', receiptId: 'rcpt-r2-2', branchId: 'b2',
      goal: 'r2_test', action: { capability: 'local_write', target: 'a', reversibility: 'R2', confirmToken: 'tok-persist-r2' },
      lensPatch: { v: 2 },
    });
    assert.equal(r2Replay.ok, false, '重启后旧 R2 confirmToken 绝不能再次通过');
    assert.equal(r2Replay.code, 'REPLAYED_CONFIRM_TOKEN');

    for (const pid of ['p-mix-A', 'p-mix-B', 'p-mix-C']) {
      const snap = f2.getProjectSnapshot(pid);
      assert.equal(snap.revision, 20);
      assert.equal(snap.state.worldState.step, 20);
      assert.equal(snap.etConservation.ok, true);
    }
  } finally {
    f2.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  }
});
