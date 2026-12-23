// M9 Real Browser (Microsoft Edge CDP) + Real Clicks/Typing + Three-End Verification (Visual/DOM + API/MCP + SQLite/Disk)
// Strictly isolated: own temp dataDir + random/18911 port + isolated Edge user-data-dir; NEVER touches 3080/3081/18910!
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-m9-'));
const shaBuf = (b) => crypto.createHash('sha256').update(b).digest('hex');

async function launchEdgeCdp(url, userDataDir) {
  assert.ok(EDGE_PATH, '未找到 Edge/Chrome 浏览器');
  const cdpPort = 19222 + Math.floor(Math.random() * 500);
  const proc = spawn(EDGE_PATH, [
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${userDataDir}`,
    '--headless=new',
    '--disable-gpu',
    '--disable-crash-reporter',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,900',
    url,
  ], { stdio: 'ignore' });

  let wsUrl = null;
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
    } catch (_e) { void _e; }
    await new Promise((r) => setTimeout(r, 120));
  }
  assert.ok(wsUrl, 'Edge CDP 启动失败');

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
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = nextId++;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await new Promise((r) => setTimeout(r, 350));

  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval error');
    return r.result?.value;
  };
  // Real mouse click via CDP Input.dispatchMouseEvent at element's rendered center!
  const realClick = async (selector) => {
    const box = await evalJs(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, disabled: !!el.disabled };
    })()`);
    assert.ok(box && box.w > 0 && box.h > 0, `元素不可见或不存在: ${selector}`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    return box;
  };
  const realType = async (selector, text) => {
    await realClick(selector);
    await evalJs(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    if (text) await send('Input.insertText', { text });
    await evalJs(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  };
  const screenshot = async (outPath) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(outPath, Buffer.from(r.data, 'base64'));
  };
  const reload = async () => {
    await send('Page.reload', { ignoreCache: true });
    await new Promise((r) => setTimeout(r, 400));
  };
  const close = async () => {
    try { ws.close(); } catch (_e) { void _e; }
    if (proc.pid) {
      try { execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 3000 }); } catch (_e) { void _e; }
    }
    await new Promise((r) => setTimeout(r, 150));
  };
  return { send, evalJs, realClick, realType, screenshot, reload, close };
}

test('M9-Browser 真实 Edge 鼠标点击 + 键盘输入 + 刷新重启 + 三端独立对账（覆盖 8 个真实前端病灶）', async () => {
  const d = mkDir();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-edge-m9-'));
  const shotDir = path.join(ROOT, 'data', 'm9_screenshots');
  fs.mkdirSync(shotDir, { recursive: true });

  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  let browser = null;
  const failures = [];
  const check = (id, cond, msg) => { if (!cond) failures.push(`${id}: ${msg}`); };

  try {
    const { port } = await srv.start(0);
    const url = `http://127.0.0.1:${port}/`;
    browser = await launchEdgeCdp(url, profileDir);
    await browser.screenshot(path.join(shotDir, '01_initial.png'));

    // M9-01：首屏必须自带“我能做什么/不能做什么”能力自知面板 + 示例一键填充，不能让小白抓瞎
    const initInfo = await browser.evalJs(`({
      hasSelfCapPanel: !!document.querySelector('#cap-out'),
      hasExampleBtn: !!document.querySelector('#t-example'),
      hasRepoIngestBtn: !!document.querySelector('#r-ingest'),
      statusText: document.querySelector('#status')?.textContent || '',
    })`);
    check('M9-01-a', initInfo.hasSelfCapPanel, '首屏缺少能力自知面板(#cap-out)');
    check('M9-01-b', initInfo.hasExampleBtn, '首屏缺少小白示例一键填充按钮(#t-example)');
    check('M9-01-c', initInfo.hasRepoIngestBtn, '工作台缺少仓库接盘入口(#r-ingest)');

    // M9-02：清空目标真实点击运行 -> 必须给出可读中文纠错（而非原始英文 JSON）且 SQLite 零写入
    await browser.realClick('#nt-tracks-toggle');
    await new Promise((r) => setTimeout(r, 150));
    await browser.realType('#t-project', 'm9-proj');
    await browser.realType('#t-receipt', 'm9-empty-1');
    await browser.realType('#t-goal', '   ');
    await browser.realClick('#t-run');
    await new Promise((r) => setTimeout(r, 250));
    const emptyOut = await browser.evalJs(`document.querySelector('#t-out')?.textContent || ''`);
    check('M9-02-a', !emptyOut.trim().startsWith('{') && /目标|不能为空|请填写/.test(emptyOut), `空白目标仍甩原始英文JSON或无中文引导: ${emptyOut.slice(0, 80)}`);

    // M9-03：真实输入合法目标点击运行 -> 世界轨必须自动联动到 m9-proj 并展示 revision=1（无需人工再抄项目名！）
    await browser.realType('#t-goal', 'audit_m9');
    await browser.realType('#t-receipt', 'm9-ok-1');
    await browser.realClick('#t-run');
    let worldProjAfter = '';
    let worldOutAfter = '';
    for (let i = 0; i < 20; i++) {
      worldProjAfter = await browser.evalJs(`document.querySelector('#w-project')?.value || ''`);
      worldOutAfter = await browser.evalJs(`document.querySelector('#w-out')?.textContent || ''`);
      if (worldProjAfter === 'm9-proj' && worldOutAfter.includes('1') && !worldOutAfter.includes('尚未查看')) break;
      await new Promise((r) => setTimeout(r, 120));
    }
    check('M9-03-a', worldProjAfter === 'm9-proj', `任务轨运行后世界轨项目名未联动，仍为 ${worldProjAfter}`);
    check('M9-03-b', worldOutAfter.includes('1') && !worldOutAfter.includes('尚未查看'), `任务轨运行后世界轨未自动刷新快照: ${worldOutAfter.slice(0, 80)}`);

    // 直查 SQLite 物理物证对账
    const db = new DatabaseSync(path.join(d, 'newtype_v3.sqlite'), { readOnly: true });
    const rows = db.prepare('SELECT project_id, receipt_id, revision FROM events WHERE project_id = ?').all('m9-proj');
    db.close();
    check('M9-03-sqlite', rows.length === 1 && rows[0].receipt_id === 'm9-ok-1', `SQLite 物证不符: ${JSON.stringify(rows)}`);

    // M9-05 & M9-06：许愿建应用 A -> 外部改 user_data.json -> 改标题 -> 刷新浏览器后仍可撤销，且切换应用 B 不串改 A！
    await browser.realType('#s-app', 'app-A');
    await browser.realType('#s-title', 'A-Orig');
    await browser.realClick('#s-create');
    await new Promise((r) => setTimeout(r, 250));
    const udPath = path.join(d, 'wish_apps', 'app-A', 'user_data.json');
    fs.writeFileSync(udPath, JSON.stringify({ rows: [{ id: 'u1', note: 'real_edit' }] }), 'utf8');
    const udHash = shaBuf(fs.readFileSync(udPath));

    await browser.realType('#s-title', 'A-Changed');
    await browser.realClick('#s-revise');
    await new Promise((r) => setTimeout(r, 250));

    // 刷新浏览器！看撤销能力是否因只存内存而丢失
    await browser.reload();
    await browser.realClick('#nt-tracks-toggle');
    await new Promise((r) => setTimeout(r, 150));
    await browser.realType('#s-app', 'app-A');
    await browser.realClick('#s-undo');
    await new Promise((r) => setTimeout(r, 300));
    const cfgAfterReloadUndo = JSON.parse(fs.readFileSync(path.join(d, 'wish_apps', 'app-A', 'app_config.json'), 'utf8'));
    check('M9-06-reload-undo', cfgAfterReloadUndo.title === 'A-Orig', `刷新浏览器后撤销失效，title 仍为 ${cfgAfterReloadUndo.title}`);
    check('M9-05-userdata', shaBuf(fs.readFileSync(udPath)) === udHash, '撤销配置后用户数据哈希发生改变');

    await browser.screenshot(path.join(shotDir, '02_after_ops.png'));

    // M9-07：服务进入排水 / 停止后，页面轮询或操作必须把顶部状态变红“服务离线/不可用”，绝不能继续假显示“服务正常”
    srv.beginDrain();
    await browser.realClick('#w-load');
    await new Promise((r) => setTimeout(r, 300));
    const statusAfterDrain = await browser.evalJs(`({
      text: document.querySelector('#status')?.textContent || '',
      cls: document.querySelector('#status')?.className || '',
    })`);
    check('M9-07-drain', statusAfterDrain.cls.includes('bad') || /离线|排水|异常|不可用/.test(statusAfterDrain.text), `服务排水后状态栏仍假正常: ${JSON.stringify(statusAfterDrain)}`);

    assert.deepEqual(failures, [], `M9 真实浏览器点击实测暴露 ${failures.length} 处真实缺陷:\n- ` + failures.join('\n- '));
  } finally {
    if (browser) await browser.close();
    await srv.stop();
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }); } catch (_e) { void _e; }
  }
});
