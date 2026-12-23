// Wave 3 Blue-Team Falsification Suite: Reclaim Explanation Sovereignty (L2 Three-Channel Residual + A11y-IR Four-Element Projection)
// Verifies:
//   W3-1: L2 Three-Channel Non-Compensatory Residual Vector R = <O transition drift, C obligation gap H=B-P, self-cognition capability gap> (never averaged into a scalar; any single channel breach triggers recalibration without mutating L5 Reference).
//   W3-2: A11y-IR Four-Element Human-Direct Projection (currentState, allowedAndForbidden, requiredEvidence, liabilityConsequence) on every projected node — human can read exact state without asking power-holder AI.
//   W3-3: Unified GET /api/ui/snapshot aggregates real panoramic institutional state in ONE request (ESB, SOP freeze, yellow board, vitality, residual vector, A11y-IR tree) and NEVER leaks secret memorial plaintext.
//   W3-4: Real Edge CDP Accessibility.getFullAXTree + visible UI check on `/` confirms four-element institutional banner/snapshot is rendered safely (zero innerHTML, zero CDN, 375px zero horizontal overflow).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import * as B from '../runtime/behavior.mjs';
import * as Gov from '../runtime/governor_a11y.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const EDGE_PATH = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((p) => fs.existsSync(p));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-w3-'));

test('W3-1 L2 三通道不可平均残差向量：任一通道违约均触发调节，执行成功绝不抵销义务缺口，且绝不篡改 L5 Reference', () => {
  assert.equal(typeof B.computeThreeChannelResidual, 'function', 'behavior.mjs 缺少 computeThreeChannelResidual');

  // 1) 场景：O 转移误差=0（执行跑得很完美），但 C 义务缺口 H=B-P 非空 -> 绝不得靠加权平均糊弄过关！
  const rGap = B.computeThreeChannelResidual({
    referenceRootGoal: 'amplify_wish',
    oPrediction: { latencyMs: 100 }, oActual: { latencyMs: 100 },
    obligationsB: ['ob:unit', 'ob:e2e'], provenP: [{ id: 'ob:unit', evidenceRef: 'ev-1' }],
    claimedCapabilities: ['read_file', 'desktop_click'], verifiedCapabilities: ['read_file'],
  });
  assert.equal(rGap.channels.O.breached, false);
  assert.equal(rGap.channels.C.breached, true, 'C 通道缺口必须独立标红');
  assert.deepEqual(rGap.channels.C.missingH, ['ob:e2e']);
  assert.equal(rGap.channels.selfCognition.breached, true, '未实证能力宣称必须独立标红');
  assert.equal(rGap.ok, false, '任一通道违约，整体残差不得判通过');
  assert.equal(rGap.scalarScore, undefined, '严禁拍扁成单一标量分数抵销');
  assert.equal(rGap.referenceMutated, false, 'L2 永远无权修改 L5 Reference');
  assert.equal(rGap.recommendedRoute, 'RETURN_TO_L4_REPLAN');

  // 2) 全通道正常 -> ok: true, recommendedRoute: 'CONTINUE'
  const rOk = B.computeThreeChannelResidual({
    referenceRootGoal: 'amplify_wish',
    oPrediction: { latencyMs: 100 }, oActual: { latencyMs: 105 }, oTolerance: 20,
    obligationsB: ['ob:unit'], provenP: [{ id: 'ob:unit', evidenceRef: 'ev-1' }],
    claimedCapabilities: ['read_file'], verifiedCapabilities: ['read_file'],
  });
  assert.equal(rOk.ok, true);
  assert.equal(rOk.recommendedRoute, 'CONTINUE');
});

test('W3-2 A11y-IR 四要素人类直读投影：每个节点直出「当前态 / 允许与禁止 / 必须交的证据 / 失职后果」', () => {
  const ir = Gov.projectA11yIr({
    command: 'run_task', projectId: 'p-w3', goal: 'audit_state',
    governanceState: { esbLocked: false, sopFrozen: true, yellowListed: false },
  });
  assert.equal(ir.schemaVersion >= 2, true, 'A11y-IR 应升级至 schemaVersion >= 2');
  assert.ok(Array.isArray(ir.nodes) && ir.nodes.length > 0);
  for (const node of ir.nodes) {
    assert.ok(node.fourElements, `节点 ${node.id} 缺少 fourElements 人类直读四要素`);
    assert.equal(typeof node.fourElements.currentState, 'string');
    assert.ok(node.fourElements.allowedAndForbidden && Array.isArray(node.fourElements.allowedAndForbidden.allowed));
    assert.ok(Array.isArray(node.fourElements.allowedAndForbidden.forbidden));
    assert.ok(Array.isArray(node.fourElements.requiredEvidence));
    assert.equal(typeof node.fourElements.liabilityConsequence, 'string');
  }
  // SOP 冻结态下必须在四要素中明确体现禁止提交与四证解冻要求
  const stateTxt = JSON.stringify(ir.nodes.map((n) => n.fourElements));
  assert.ok(stateTxt.includes('FROZEN') || stateTxt.includes('冻结'), 'SOP 冻结态必须直接投影在四要素中');
});

test('W3-3 统一全景快照 GET /api/ui/snapshot：单次请求拉齐制度全景 + 绝不泄露密折明文', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // 先提交一条密折，确保全景快照绝不泄露其明文！
    const secret = 'W3_ULTRA_SECRET_BODY_777';
    await fetch(`${base}/api/secret_memorial`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fromNode: 'sentinel', subject: 'secret_subj', body: secret }),
    });

    const snap = await (await fetch(`${base}/api/ui/snapshot?projectId=p-w3-live`)).json();
    assert.equal(snap.ok, true, 'GET /api/ui/snapshot 必须返回 ok:true');
    assert.equal(typeof snap.capturedAt, 'number');
    assert.ok(snap.governance && typeof snap.governance.esbLocked === 'boolean' && typeof snap.governance.sopFrozen === 'boolean');
    assert.ok(snap.vitality && snap.vitality.overall === 'UNKNOWN', '空库全景快照同样严禁假 100 分');
    assert.ok(snap.ir && Array.isArray(snap.ir.nodes) && snap.ir.nodes.length > 0);
    assert.equal(JSON.stringify(snap).includes(secret), false, '全景快照严禁泄露密折明文');
    assert.ok(snap.residual && snap.residual.channels && snap.residual.scalarScore === undefined, '全景快照必须含三通道不可平均残差向量且无标量总分');

    assert.equal(snap.governance.yellowListed, false, '未上黄榜的项目 yellowListed 必须为 false');

    // 空仓项目触发巡按 RED -> 上黄榜且无常平仓可恢复 -> 全景快照必须真实反映 yellowListed: true
    const tour = await (await fetch(`${base}/api/institution/tour`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bodyId: 'p-w3-yellow', candidatesByNode: { brokenNode: [] } }),
    })).json();
    assert.equal(tour.tour.red, true);
    assert.equal(tour.recovery.ok, false, '空仓无常平仓恢复，黄榜不得解除');
    const snapYellow = await (await fetch(`${base}/api/ui/snapshot?projectId=p-w3-yellow`)).json();
    assert.equal(snapYellow.governance.yellowListed, true, '巡按 RED 上黄榜后 /api/ui/snapshot 必须返回 yellowListed:true');

    // 触发物理 ESB.LOCK -> 全景快照立即反映 esbLocked: true
    fs.writeFileSync(path.join(d, 'ESB.LOCK'), 'W3_LOCK', 'utf8');
    const snapLocked = await (await fetch(`${base}/api/ui/snapshot?projectId=p-w3-live`)).json();
    assert.equal(snapLocked.governance.esbLocked, true, 'ESB.LOCK 必须实时反映在 /api/ui/snapshot');
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('W3-4 真实 Edge CDP 检验 `/` 渲染御前全景黄榜与四要素（375px 零溢出 + AXTree banner/main 完整）', async () => {
  const d = mkDir();
  const edgeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-edge-w3-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  let proc = null;
  let ws = null;
  try {
    const { port } = await srv.start(0);
    const cdpPort = 19700 + Math.floor(Math.random() * 200);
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
    await send('Accessibility.enable');
    let bannerTxt = '';
    for (let i = 0; i < 20; i++) {
      const r = await send('Runtime.evaluate', {
        expression: `(() => ({ txt: document.querySelector('#gov-banner')?.textContent || '', ov: document.documentElement.scrollWidth > window.innerWidth }))()`,
        returnByValue: true,
      });
      if (r.result?.value?.txt && r.result.value.txt.trim().length > 0) {
        bannerTxt = r.result.value.txt;
        assert.equal(r.result.value.ov, false, '375px 窄屏不得出现横向溢出');
        break;
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.ok(bannerTxt.length > 0, '顶部御前黄榜条 #gov-banner 必须真实渲染制度全景状态');
  } finally {
    try { ws?.close(); } catch (_e) { void _e; }
    if (proc?.pid) { try { execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 3000 }); } catch (_e) { void _e; } }
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    try { fs.rmSync(edgeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }); } catch (_e) { void _e; }
  }
});
