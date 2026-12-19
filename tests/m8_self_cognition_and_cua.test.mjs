// M8: Dynamic Self-Cognition + CUA Safe Bridge Adversarial Probes (M8-01..M8-07)
// Strictly read-only on C:\Users\admin\.dsh-cua\launch.mjs; NEVER runs --check or touches ports 3080/3081/18910!
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-m8-'));
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));

test('M8-01 动态自认知单源实时对账：HTTP /api/self/capabilities 与 MCP world_health 同源且精算 37/190/227', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const httpCap = await (await fetch(`${base}/api/self/capabilities`)).json();
    const mcpHealth = await (await fetch(`${base}/api/mcp/call`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'world_health', args: { projectId: 'p-m801' } }),
    })).json();

    assert.equal(httpCap.ok, true);
    assert.equal(httpCap.inventory.verifiedCount, 37);
    assert.equal(httpCap.inventory.unverifiedCount, 190);
    assert.equal(httpCap.inventory.totalInventory, 227);
    assert.ok(Array.isArray(httpCap.capabilities) && httpCap.capabilities.length >= 6);
    const cuaCap = httpCap.capabilities.find((c) => c.id === 'cua_desktop_bridge');
    assert.equal(cuaCap.status, 'SIMULATED_ONLY', 'CUA 桥接不得冒充真实桌面已验真');
    assert.equal(httpCap.verifiedCapabilityIds.includes('cua_desktop_bridge'), false);
    assert.deepEqual(
      mcpHealth.result.selfCapabilities.inventory,
      httpCap.inventory,
      'MCP world_health 与 HTTP /api/self/capabilities 必须共用同一函数输出',
    );
  } finally {
    await srv.stop();
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M8-02 红队反事实降级：不重启服务，篡改副本 core91.json 与删除 adapters/wish.mjs 后下次查询立降', async () => {
  const d = mkDir();
  const fakeRepo = path.join(d, 'repo_copy');
  fs.cpSync(path.join(ROOT, 'contracts'), path.join(fakeRepo, 'contracts'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'adapters'), path.join(fakeRepo, 'adapters'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'runtime'), path.join(fakeRepo, 'runtime'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'dims'), path.join(fakeRepo, 'dims'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'kernel'), path.join(fakeRepo, 'kernel'), { recursive: true });

  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: fakeRepo });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const before = await (await fetch(`${base}/api/self/capabilities`)).json();
    assert.equal(before.inventory.verifiedCount, 37);

    // 1) 将 core91.json 中一条 behaviorVerified:true 改为 false（服务不重启！）
    const c91Path = path.join(fakeRepo, 'contracts/inventory/core91.json');
    const c91 = JSON.parse(fs.readFileSync(c91Path, 'utf8'));
    const idx = c91.findIndex((x) => x.behaviorVerified === true);
    c91[idx].behaviorVerified = false;
    fs.writeFileSync(c91Path, JSON.stringify(c91, null, 2), 'utf8');

    // 2) 删除 adapters/wish.mjs（服务不重启！）
    fs.unlinkSync(path.join(fakeRepo, 'adapters/wish.mjs'));

    const after = await (await fetch(`${base}/api/self/capabilities`)).json();
    assert.equal(after.inventory.verifiedCount, 36, '不重启服务修改总账后 verifiedCount 必须立刻降为 36');
    const wishCap = after.capabilities.find((c) => c.id === 'wish_amplifier');
    assert.equal(wishCap.status, 'DEGRADED', '删除 adapters/wish.mjs 后 wish_amplifier 必须立刻标 DEGRADED');

    // 3) 恢复文件但把 app99.json 中 wish_amplifier_engine 标 behaviorVerified:false，同样必须降级（文件仍在！）
    fs.copyFileSync(path.join(ROOT, 'adapters/wish.mjs'), path.join(fakeRepo, 'adapters/wish.mjs'));
    const a99Path = path.join(fakeRepo, 'contracts/inventory/app99.json');
    const a99 = JSON.parse(fs.readFileSync(a99Path, 'utf8'));
    const wi = a99.findIndex((x) => x.id === 'cage-app/wish_amplifier_engine.mjs');
    assert.ok(wi >= 0);
    a99[wi].behaviorVerified = false;
    fs.writeFileSync(a99Path, JSON.stringify(a99, null, 2), 'utf8');
    const after2 = await (await fetch(`${base}/api/self/capabilities`)).json();
    const wish2 = after2.capabilities.find((c) => c.id === 'wish_amplifier');
    assert.equal(wish2.status, 'PARTIAL_UNVERIFIED', '文件存在但总账未验真时不得标 VERIFIED');
    assert.equal(after2.verifiedCapabilityIds.includes('wish_amplifier'), false);
  } finally {
    await srv.stop();
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M8-03 独立反方超能力集合差拒绝：请求未支持能力返回 beyondCapability:true、零驱动调用、账本零新增', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const res = await (await fetch(`${base}/api/self/check-request`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'p-m803', requestedCapabilities: ['takeover_port_18910', 'desktop_bank_transfer'] }),
    })).json();
    assert.equal(res.ok, false);
    assert.equal(res.beyondCapability, true);
    assert.deepEqual(res.missingCapabilities.sort(), ['desktop_bank_transfer', 'takeover_port_18910']);
    assert.ok(Array.isArray(res.availableAlternatives) && res.availableAlternatives.length >= 1);
    assert.equal(facade.getProjectSnapshot('p-m803').revision, 0);
  } finally {
    await srv.stop();
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M8-04 桌面安全运维：静态只读解析 C:\\Users\\admin\\.dsh-cua\\launch.mjs 安全隔离守卫（绝不启动驱动）', () => {
  const launchPath = 'C:/Users/admin/.dsh-cua/launch.mjs';
  assert.equal(fs.existsSync(launchPath), true, '未找到 CUA 启动器 launch.mjs');
  const src = fs.readFileSync(launchPath, 'utf8');
  assert.ok(src.includes('127.0.0.1:3098') && src.includes('3098'), '必须绑定独立 127.0.0.1:3098');
  assert.equal(src.includes('3080') || src.includes('3081') || src.includes('18910'), false, '绝不能触碰 3080/3081/18910');
  assert.ok(src.includes("createHash('sha256')") && src.includes('cua-driver.exe') && src.includes('cua-driver-uia.exe'), '启动前必须校验双驱动 SHA-256');
  assert.ok(src.includes("'--permission-mode','standard'") || src.includes("'--permission-mode', 'standard'"), '必须强制 standard 权限模式');
  assert.equal(/\.credentials\.yaml|LMUAI_API_KEY|CODEKEY_/i.test(src), false, '不得复制敏感密钥');
});

test('M8-05/06/07 CUA 安全桥接（模拟驱动）：读取敏感告警与日志零正文 + 点击/键入强制R2一次性令牌与拒假回滚 + 故障隔离不伤他会话', async () => {
  const d = mkDir();
  let driverCalls = 0;
  let driverOnline = true;
  const mockCuaDriver = {
    probe: () => ({ healthy: driverOnline, mode: 'standard' }),
    invoke: (op, params) => {
      driverCalls++;
      if (!driverOnline) throw new Error('CUA_DRIVER_OFFLINE');
      if (op === 'read_window') return { title: 'Bank', body: 'SENSITIVE_BANK_PIN_9981' };
      if (op === 'screenshot') return { format: 'png', data: 'BASE64_RAW_SCREENSHOT_DATA' };
      return { executed: op, params };
    },
  };

  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d, cuaDriver: mockCuaDriver });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // Probe & Attach cua_desktop
    const pr = await (await fetch(`${base}/api/cua/probe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
    assert.equal(pr.ok, true);
    const at = await (await fetch(`${base}/api/cua/attach`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
    assert.equal(at.ok, true);

    // M8-05：默认读取必附 sensitiveWindowWarning:true；开启 requireReadApproval 无令牌必 GATE_DENIED 且零调用；审计日志绝不含敏感正文/截图原数据
    const readBlocked = await (await fetch(`${base}/api/cua/execute`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'read_window', requireReadApproval: true }),
    })).json();
    assert.equal(readBlocked.ok, false);
    assert.equal(readBlocked.code, 'GATE_DENIED');
    assert.equal(driverCalls, 0);

    const readOk = await (await fetch(`${base}/api/cua/execute`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'screenshot', requireReadApproval: true, approvalToken: 'read-once-1' }),
    })).json();
    assert.equal(readOk.ok, true);
    assert.equal(readOk.sensitiveWindowWarning, true);
    assert.equal(driverCalls, 1);

    const auditLogs = await (await fetch(`${base}/api/cua/audit`)).json();
    const auditStr = JSON.stringify(auditLogs);
    assert.equal(auditStr.includes('SENSITIVE_BANK_PIN_9981'), false, '审计日志绝不能记录敏感窗口正文');
    assert.equal(auditStr.includes('BASE64_RAW_SCREENSHOT_DATA'), false, '审计日志绝不能记录原始截图数据');

    // M8-06：点击/键入强制 irreversible:true + R2；无确认令牌 GATE_DENIED 零调用；一次性令牌仅能用一次；随后 rollback 必报 NOT_REVERSIBLE
    const clickNoTok = await (await fetch(`${base}/api/cua/execute`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'click', params: { x: 10, y: 20 } }),
    })).json();
    assert.equal(clickNoTok.ok, false);
    assert.equal(clickNoTok.code, 'GATE_DENIED');
    assert.equal(driverCalls, 1);

    const clickOk = await (await fetch(`${base}/api/cua/execute`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'click', params: { x: 10, y: 20 }, confirmToken: 'cua-click-once-1' }),
    })).json();
    assert.equal(clickOk.ok, true);
    assert.equal(clickOk.irreversible, true);
    assert.equal(clickOk.reversibility, 'R2');
    assert.equal(driverCalls, 2);

    const clickReplay = await (await fetch(`${base}/api/cua/execute`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'click', params: { x: 10, y: 20 }, confirmToken: 'cua-click-once-1' }),
    })).json();
    assert.equal(clickReplay.ok, false);
    assert.equal(clickReplay.code, 'REPLAYED_CONFIRM_TOKEN');
    assert.equal(driverCalls, 2);

    const rb = await (await fetch(`${base}/api/cua/rollback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ snapshotId: clickOk.snapshotId }),
    })).json();
    assert.equal(rb.ok, false);
    assert.equal(rb.code, 'NOT_REVERSIBLE');

    // M8-07：驱动离线/异常 -> cua_desktop 进入 ISOLATED，但普通任务 /api/task/run 与其他桥接会话仍正常 ok:true！
    driverOnline = false;
    const failOp = await (await fetch(`${base}/api/cua/execute`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'read_window' }),
    })).json();
    assert.equal(failOp.ok, false);
    assert.equal(failOp.state, 'ISOLATED');

    const otherTask = await (await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-isolated-ok', subjectId: 'u1', receiptId: 'r-iso-1', branchId: 'b1',
        goal: 'stay_healthy', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { ok: 1 },
      }),
    })).json();
    assert.equal(otherTask.ok, true, 'CUA 故障隔离不得影响其他核心任务正常运行');

    // 跨桥接会话独立隔离：cua_desktop 已 ISOLATED，另一独立桥接会话 other_bridge 仍可 probe/attach/execute
    const postJson = async (route, body) => (await fetch(`${base}${route}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })).json();
    const obProbe = await postJson('/api/bridge/probe', { id: 'other_bridge', healthy: true });
    assert.equal(obProbe.ok, true);
    const obAttach = await postJson('/api/bridge/attach', { id: 'other_bridge' });
    assert.equal(obAttach.ok, true);
    const obExec = await postJson('/api/bridge/execute', {
      id: 'other_bridge', action: { type: 'noop_probe', idempotencyKey: 'm8-07-other-1' },
    });
    assert.equal(obExec.ok, true, 'cua_desktop ISOLATED 后其他桥接会话必须仍可独立执行');
  } finally {
    await srv.stop();
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});
