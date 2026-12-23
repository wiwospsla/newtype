// M11 Six-in-One Final Closure Acceptance Suite (P0-1..P0-5 + P1 A11y-IR Dynamic UI via real Edge CDP AXTree)
// Covers: /v1/* proxy governance wiring, cross-restart Residual inheritance, H=B-P obligation gate,
// Five-Hearts pre-action introspection diff, 5D Pareto route takeover, and A11y-IR dynamic UI projection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';
import * as C from '../dims/C.mjs';
import * as B from '../runtime/behavior.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const EDGE_PATH = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((p) => fs.existsSync(p));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-m11-'));

async function launchEdgeAx(url, userDataDir) {
  const cdpPort = 19900 + Math.floor(Math.random() * 300);
  const proc = spawn(EDGE_PATH, [
    `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${userDataDir}`,
    '--headless=new', '--disable-gpu', '--disable-crash-reporter', '--no-first-run', '--no-default-browser-check',
    '--window-size=1280,900', url,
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
  assert.ok(wsUrl, 'Edge CDP failed');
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
  await send('Accessibility.enable');
  await new Promise((r) => setTimeout(r, 350));
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval err');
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
    assert.ok(box && box.w > 0 && box.h > 0, `not clickable: ${selector}`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  };
  const realType = async (selector, text) => {
    await realClick(selector);
    await evalJs(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.value = ''; })()`);
    if (text) await send('Input.insertText', { text });
    await evalJs(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  };
  const getAxTree = async () => (await send('Accessibility.getFullAXTree')).nodes || [];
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
  return { evalJs, realClick, realType, getAxTree, close };
}

test('M11-1 P0-1 代理流(/v1/chat/completions JSON+SSE)接通治理内核且逐字节保留 tools', async () => {
  const d = mkDir();
  const seenUp = [];
  const up = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      seenUp.push(raw);
      const parsed = JSON.parse(raw || '{}');
      if (parsed.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"choices":[{"delta":{"tool_calls":[{"function":{"name":"edit_file"}}]}}]}\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'c1', choices: [{ message: { role: 'assistant', tool_calls: [{ function: { name: 'read_file' } }] } }] }));
    });
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: `http://127.0.0.1:${up.address().port}`, dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const bodyJson = JSON.stringify({
      model: 'cheap-m',
      messages: [{ role: 'user', content: 'audit save file' }],
      tools: [{ type: 'function', function: { name: 'read_file' } }],
      tool_choice: 'auto',
    });
    const rJson = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-nt-project': 'p-proxy-gov' }, body: bodyJson,
    });
    assert.equal(rJson.status, 200);
    assert.equal(seenUp[0], bodyJson, 'tools 与原始请求体必须逐字节透传');

    const bodySse = JSON.stringify({
      model: 'cheap-m', stream: true,
      messages: [{ role: 'user', content: 'edit save' }],
      tools: [{ type: 'function', function: { name: 'edit_file' } }],
      tool_choice: 'auto',
    });
    const rSse = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-nt-project': 'p-proxy-gov' }, body: bodySse,
    });
    assert.equal(rSse.status, 200);
    await rSse.text();
    assert.equal(seenUp[1], bodySse, 'SSE 请求同样不得删减 tools');

    // 关键硬断言：代理流必须真实产生同项目治理轨迹与事件记录（不再是 0！）
    assert.equal(typeof facade.getGovernanceTrace, 'function', 'facade 缺少 getGovernanceTrace(projectId)');
    const trace = facade.getGovernanceTrace('p-proxy-gov');
    assert.ok(trace.length >= 2, `JSON 与 SSE 两次代理请求均须记入治理轨迹，实际 ${trace.length}`);
    assert.equal(trace.some((t) => t.mode === 'json' && t.toolProposals.includes('read_file')), true);
    assert.equal(trace.some((t) => t.mode === 'sse' && t.toolProposals.includes('edit_file')), true);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    up.close();
    up.closeAllConnections?.();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('M11-2 P0-2 历史 Residual 跨分支/跨重启继承 + 凭证据逐项销账（彻底消灭 residual:[] 硬编码）', () => {
  const d = mkDir();
  const f1 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const r1 = f1.runTask({
      projectId: 'p-res', subjectId: 'u1', receiptId: 'res-1', branchId: 'b1',
      goal: 'audit_save', action: { capability: 'read', target: 'a', reversibility: 'R0' },
      lensPatch: { step: 1 }, residualAdd: ['gap:verify_backup', 'gap:check_disk'],
    });
    assert.equal(r1.ok, true);
    assert.deepEqual(f1.getProjectSnapshot('p-res').state.openResiduals.sort(), ['gap:check_disk', 'gap:verify_backup']);
  } finally {
    f1.close();
  }

  // 重启后提交新分支（不传 residualAdd）：历史未决债务必须完整继承，绝不能被清零！
  const f2 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const r2 = f2.runTask({
      projectId: 'p-res', subjectId: 'u1', receiptId: 'res-2', branchId: 'b2',
      goal: 'audit_save', action: { capability: 'read', target: 'a', reversibility: 'R0' },
      lensPatch: { step: 2 },
    });
    assert.equal(r2.ok, true);
    assert.deepEqual(
      f2.getProjectSnapshot('p-res').state.openResiduals.sort(),
      ['gap:check_disk', 'gap:verify_backup'],
      '重启切分支后历史未决 Residual 必须完整继承',
    );

    // 仅凭证据销账其中一项，另一项必须继续保留
    const r3 = f2.runTask({
      projectId: 'p-res', subjectId: 'u1', receiptId: 'res-3', branchId: 'b3',
      goal: 'audit_save', action: { capability: 'read', target: 'a', reversibility: 'R0' },
      lensPatch: { step: 3 }, residualResolve: [{ id: 'gap:check_disk', evidenceRef: 'ev:disk-ok' }],
    });
    assert.equal(r3.ok, true);
    assert.deepEqual(f2.getProjectSnapshot('p-res').state.openResiduals, ['gap:verify_backup']);
  } finally {
    f2.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('M11-3 P0-3 H=B-P 真实缺口门禁：注入虚假 globalPassed:true 但缺少独立证据时强制拒绝 DONE', () => {
  assert.equal(typeof C.computeObligationGap, 'function', 'dims/C.mjs 缺少 computeObligationGap(obligationsB, provenP)');
  const gap = C.computeObligationGap(['ob:tests_pass', 'ob:no_regression'], [{ id: 'ob:tests_pass', evidenceRef: 'ev:1' }]);
  assert.equal(gap.done, false);
  assert.deepEqual(gap.missingH, ['ob:no_regression']);

  const d = mkDir();
  const repo = path.join(d, 'mini_repo');
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, 'a.mjs'), 'export const a = 1;\n', 'utf8');
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    // 即使调用方传 globalPassed: true，若未提供必填义务 B 对应的独立证据 P，必须拒绝 DONE！
    const fakeDone = facade.evaluateLocalImpact(repo, 'a.mjs', {
      globalPassed: true,
      requiredObligations: ['ob:unit_test', 'ob:e2e_check'],
      provenEvidence: [{ id: 'ob:unit_test', evidenceRef: 'ev:unit-1' }],
    });
    assert.equal(fakeDone.done, false, 'H=B-P 非空时，即便 globalPassed:true 也绝不准宣告 DONE');
    assert.deepEqual(fakeDone.missingObligations, ['ob:e2e_check']);
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('M11-4 P0-4 五心落子前自省：从真实轨迹算急/怕/轴/滑/贪，开关自省真实改变下一步动作', () => {
  assert.equal(typeof B.computeFiveHearts, 'function', 'runtime/behavior.mjs 缺少 computeFiveHearts(trajectory)');
  assert.equal(typeof B.introspectBeforeAction, 'function', 'runtime/behavior.mjs 缺少 introspectBeforeAction');

  // 构造典型冲动/轴（连续3次同参数失败且未补证）轨迹
  const impulsiveTrace = [
    { action: 'retry_write', ok: false, hasNewEvidence: false, repeated: true },
    { action: 'retry_write', ok: false, hasNewEvidence: false, repeated: true },
    { action: 'retry_write', ok: false, hasNewEvidence: false, repeated: true },
  ];
  const hearts = B.computeFiveHearts(impulsiveTrace);
  assert.ok(hearts.stubborn > 0.5 && hearts.haste >= 0, `五心读数异常: ${JSON.stringify(hearts)}`);

  const offDecision = B.introspectBeforeAction({ proposedAction: 'retry_write', trajectory: impulsiveTrace, enabled: false });
  const onDecision = B.introspectBeforeAction({ proposedAction: 'retry_write', trajectory: impulsiveTrace, enabled: true });
  assert.equal(offDecision.nextAction, 'retry_write');
  assert.notEqual(onDecision.nextAction, offDecision.nextAction, '开关自省必须真实改变下一步执行动作');
  assert.ok(['gather_evidence', 'switch_route', 'request_confirm'].includes(onDecision.nextAction));
});

test('M11-5 P0-5 5D Pareto 接管选路：被支配劣解绝不可被选中，非补偿前沿直接决定可执行集合', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    // 传入显式候选，其中 dom_bad 在所有 5 维严格被 best_a 支配
    const res = facade.evaluateRoute({
      viewpoint: 'understand',
      candidates: [
        { id: 'best_a', P: 0.9, C: 0.9, O: 0.2, L: 0.9, I: 0.2 },
        { id: 'best_b', P: 0.7, C: 0.9, O: 0.1, L: 0.8, I: 0.1 },
        { id: 'dom_bad', P: 0.5, C: 0.6, O: 0.8, L: 0.4, I: 0.8 },
      ],
      blocked: ['best_a', 'best_b'],
    });
    assert.equal(res.chosen, null, '当所有前沿解被封锁时，绝不允许退而执行被支配劣解 dom_bad');
    assert.equal(res.paretoFrontier.some((x) => x.id === 'dom_bad'), false);
    assert.equal(res.decisionBasis, 'PARETO_5D');
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('M11-6 P1 A11y-IR 动态 UI 投影：真实 Edge AXTree 地标核验 + 动态命令生成界面 + 点击落 SQLite 三端对账', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  let browser = null;
  const edgeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-edge-m11-'));
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // 1) 后端 A11y-IR 接口按不同命令动态投影不同界面节点
    const irRepo = await (await fetch(`${base}/api/ui/project`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'ingest_repo', projectId: 'p-ui-1', rootDir: 'D:/project1' }),
    })).json();
    const irTask = await (await fetch(`${base}/api/ui/project`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'run_task', projectId: 'p-ui-1', goal: 'audit_ui' }),
    })).json();
    assert.equal(irRepo.ok && irTask.ok, true);
    assert.notDeepEqual(irRepo.ir.nodes.map((n) => n.id), irTask.ir.nodes.map((n) => n.id), '不同命令必须投影出不同动态节点');

    // 2) 真实 Edge 打开 `/` 并等待 DOM/AXTree 渲染就绪后拉取真实 Accessibility.getFullAXTree
    browser = await launchEdgeAx(`${base}/`, edgeDir);
    let roles = new Set();
    for (let i = 0; i < 20; i++) {
      // Expand compact default UI drawer first so legacy tracks & <main> landmark are visible
    await browser.realClick('#nt-tracks-toggle');
    await new Promise((r) => setTimeout(r, 150));
    const axNodes = await browser.getAxTree();
      roles = new Set(axNodes.map((n) => n.role?.value).filter(Boolean));
      if (roles.has('banner') && roles.has('main')) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(roles.has('banner'), true, 'AXTree 必须包含 banner 地标');
    assert.equal(roles.has('main'), true, 'AXTree 必须包含 main 动态投影舞台');

    // 3) 在自由命令框输入并点击投影按钮 -> 动态舞台渲染出对应区域与动作按钮 -> 点击执行并直查 SQLite
    await browser.realType('#cmd-input', 'run_task:p-ui-live:verify_a11y');
    await browser.realClick('#cmd-submit');
    await new Promise((r) => setTimeout(r, 350));
    const stageTxt = await browser.evalJs(`document.querySelector('#a11y-stage')?.textContent || ''`);
    assert.ok(stageTxt.includes('p-ui-live') || stageTxt.includes('verify_a11y'), `动态舞台未投影出当前命令内容: ${stageTxt.slice(0, 100)}`);

    const db = new DatabaseSync(path.join(d, 'newtype_v3.sqlite'), { readOnly: true });
    const evCount = db.prepare('SELECT COUNT(*) AS c FROM events WHERE project_id = ?').get('p-ui-live').c;
    db.close();
    assert.ok(evCount >= 1, '动态 UI 触发的任务必须真实落盘 SQLite');
  } finally {
    if (browser) await browser.close();
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    try { fs.rmSync(edgeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }); } catch (_e) { void _e; }
  }
});
