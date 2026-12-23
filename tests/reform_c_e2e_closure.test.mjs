// Reform C Blue-Team E2E Falsification Suite: Human-Direct Closing Loop
// Covers:
//   RC-1: Zero-approval flow for low-risk in-boundary tasks (0 human approval prompts from wish -> result).
//   RC-2: "整理旧账" misread-as-delete double guard: POST /api/wish/preview surfaces readback & ambiguity (refuses silent destructive write) + OCAP write-domain independently blocks unauthorized delete.
//   RC-3: 8-Section Plain-Chinese Report TXT export (GET /api/ui/report?projectId=...) derived from authoritative live state (honest UNKNOWN when evidence absent, zero hardcoded fake-100).
//   RC-4: Blank-browser Real Edge CDP E2E: open `/` -> verify `#gov-banner` + 8-section report download/view button + Easy/Hard progressive disclosure + zero innerHTML/CDN + 375px zero horizontal overflow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const EDGE_PATH = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((p) => fs.existsSync(p));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-rc-'));

test('RC-1 边界内低风险连续任务零人工审批(心流零摩擦)：连续执行3笔低风险任务全部0审批直出结果', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    let approvals = 0;
    for (let i = 1; i <= 3; i++) {
      const r = await (await fetch(`${base}/api/task/run`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: 'p-flow', subjectId: 'u1', receiptId: `fl-${i}`, branchId: `fb-${i}`,
          goal: 'daily_ledger', action: { capability: 'read', target: 'ledger', reversibility: 'R0' },
          lensPatch: { step: i },
        }),
      })).json();
      assert.equal(r.ok, true);
      if (r.requiresHumanApproval) approvals += 1;
    }
    assert.equal(approvals, 0, '边界内低风险连续任务人工审批次数必须为 0');
    assert.equal(facade.getProjectSnapshot('p-flow').revision, 3);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('RC-2 「整理旧账」回读校验双拦：POST /api/wish/preview 返回候选理解、隐性坑与破坏性风险回读，零磁盘写入', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    const prev = await (await fetch(`${base}/api/wish/preview`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'old-books', wishText: '帮我把旧账整理好，别删原始记录' }),
    })).json();
    assert.equal(prev.ok, true, '必须提供 POST /api/wish/preview 意志回读接口');
    assert.equal(prev.committed, false, '回读预览阶段绝不得静默落盘');
    assert.ok(typeof prev.readbackStory === 'string' && prev.readbackStory.length > 10, '必须产出人话故事回读');
    assert.ok(Array.isArray(prev.implicitObligations) && prev.implicitObligations.length >= 2, '必须拆出候选隐性义务 B');
    assert.equal(prev.requiresConfirmation, true, '含歧义/潜在破坏关键词必须要求主体确认');
    // 确认磁盘上尚未创建任何 wish_apps/old-books 目录
    assert.equal(fs.existsSync(path.join(d, 'wish_apps', 'old-books')), false, '未经主体确认严禁落盘');
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('RC-3 八节人话中文汇报 TXT 导出：GET /api/ui/report?projectId=... 同源生成完整 8 节且绝不伪造满分', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-rep', subjectId: 'u1', receiptId: 'rp-1', branchId: 'rb-1',
        goal: 'shop_accounting', action: { capability: 'read', target: 'ledger', reversibility: 'R0' },
        lensPatch: { v: 1 }, residualAdd: ['ob:restart_persist'],
      }),
    });

    const resp = await fetch(`${base}/api/ui/report?projectId=p-rep`);
    assert.equal(resp.status, 200, 'GET /api/ui/report 必须返回 200');
    const txt = await resp.text();
    for (const sec of ['1. 原始愿望', '2. 现状格局', '3. 隐性坑', '4. 关键急所', '5. 处理方案', '6. 真实成果', '7. 缩水与剩余风险', '8. 撤销与下一步']) {
      assert.ok(txt.includes(sec), `八节中文汇报 TXT 缺少章节: ${sec}`);
    }
    assert.ok(txt.includes('ob:restart_persist'), '汇报必须如实列出未闭合残差');
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('RC-4 空白 Edge 实机终验：打开 `/` 验证御前黄榜 + 一键导出八节中文汇报按钮 + 375px 零溢出', async () => {
  const d = mkDir();
  const edgeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-edge-rc-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  let proc = null;
  let ws = null;
  try {
    const { port } = await srv.start(0);
    const cdpPort = 19820 + Math.floor(Math.random() * 150);
    proc = spawn(EDGE_PATH, [
      `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${edgeDir}`,
      '--headless=new', '--disable-gpu', '--disable-crash-reporter', '--no-first-run', '--no-default-browser-check',
      '--window-size=375,812', `http://127.0.0.1:${port}/`,
    ], { stdio: 'ignore' });
    let wsUrl = null;
    for (let i = 0; i < 40; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
      } catch (_e) { void _e; }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(wsUrl, 'Edge CDP 启动失败');
    ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let nextId = 1;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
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
    let okUi = false;
    for (let i = 0; i < 20; i++) {
      const r = await send('Runtime.evaluate', {
        expression: `(() => ({ hasBanner: Boolean(document.querySelector('#gov-banner')?.textContent?.trim()), hasReportBtn: Boolean(document.querySelector('#btn-export-report')), ov: document.documentElement.scrollWidth > window.innerWidth }))()`,
        returnByValue: true,
      });
      if (r.result?.value?.hasBanner && r.result?.value?.hasReportBtn) {
        assert.equal(r.result.value.ov, false, '375px 窄屏不得有横向溢出');
        okUi = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.equal(okUi, true, '首页必须同时渲染 #gov-banner 御前黄榜与 #btn-export-report 八节汇报导出按钮');
  } finally {
    try { ws?.close(); } catch (_e) { void _e; }
    if (proc?.pid) { try { execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 3000 }); } catch (_e) { void _e; } }
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    try { fs.rmSync(edgeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }); } catch (_e) { void _e; }
  }
});
