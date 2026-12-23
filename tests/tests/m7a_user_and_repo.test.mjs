// M7-A: Real stereoscopic E2E probes (M7-01..M7-05) against real D:\project1 & live HTTP/MCP
// acceptanceIds=[M4-PAGE-001,M4-APP-001,M4-MCP-019,M1-CORE-056,M1-CORE-067]
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';
import * as L from '../dims/L.mjs';

const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-m7a-'));
const shaBuf = (b) => crypto.createHash('sha256').update(b).digest('hex');
const KEY_CFG = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'data', 'journal_hmac.key'), 'utf8'));
const P1_ROOT = 'D:/project1';

test('M7-01 工作台结构化可发现性 + 空白/非法请求返回可枚举错误码且账本零增量', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // 1) 结构化 DOM/HTML 可发现性断言（目标输入框、状态面板、操作按钮齐备，零 CDN/innerHTML/range）
    const html = await (await fetch(`${base}/`)).text();
    assert.ok(html.includes('<input') || html.includes('<textarea'), '工作台缺少目标输入控件');
    assert.ok(html.includes('<button'), '工作台缺少可执行操作按钮');
    assert.equal(/https?:\/\/cdn|unpkg\.com|jsdelivr/i.test(html), false);
    assert.equal(html.includes('innerHTML'), false);
    assert.equal(html.includes('type="range"'), false);

    // 2) 提交空白 goal 到 /api/task/run -> 必须返回可枚举错误码且账本零增量（绝不能 200 ok:true 或假绿！）
    const emptyRes = await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'p-m701', goal: '   ', receiptId: 'r-empty', branchId: 'b1' }),
    });
    const emptyJson = await emptyRes.json();
    assert.equal(emptyJson.ok, false, '空白 goal 必须被拒绝而非假绿');
    assert.ok(typeof emptyJson.code === 'string' && emptyJson.code.length > 0, '必须返回可枚举错误码');
    assert.equal(facade.getProjectSnapshot('p-m701').revision, 0, '拒绝空白请求时账本必须零增量');

    // 3) 提交非法 JSON -> 必须返回 400 + 可枚举错误码，进程不崩溃
    const badJsonRes = await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: '{broken_json',
    });
    assert.equal(badJsonRes.status, 400, `非法 JSON 应返 400，实际 ${badJsonRes.status}`);
    const badJson = await badJsonRes.json();
    assert.equal(badJson.ok, false);
    assert.equal(badJson.code, 'INVALID_JSON');
  } finally {
    await srv.stop();
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M7-02 许愿记账应用真实 CRUD 可用 + 撤销配置保用户数据 SHA 不变 + 跨重启仍可撤销', async () => {
  const d = mkDir();
  const f1 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  const srv1 = createV3Server({ facade: f1, upstream: 'http://127.0.0.1:1', dataDir: d });
  let appDir = '';
  let snapId = '';
  let userHash = '';
  try {
    const { port } = await srv1.start(0);
    const base = `http://127.0.0.1:${port}`;
    const c = await (await fetch(`${base}/api/wish/create`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'home-ledger', template: 'ledger', title: 'Home Ledger' }),
    })).json();
    assert.equal(c.ok, true);
    appDir = c.appDir;

    // 真实录入用户账目（证明应用数据文件结构可独立 CRUD）
    const udPath = path.join(appDir, 'user_data.json');
    const ud = JSON.parse(fs.readFileSync(udPath, 'utf8'));
    assert.ok(Array.isArray(ud.records || ud.rows || ud.items), '初始化的 user_data.json 应包含可 CRUD 的数组字段');
    const listKey = Array.isArray(ud.records) ? 'records' : Array.isArray(ud.rows) ? 'rows' : 'items';
    ud[listKey].push({ id: 'tx-1', item: 'groceries', amount: 42.5 });
    fs.writeFileSync(udPath, JSON.stringify(ud, null, 2), 'utf8');
    userHash = shaBuf(fs.readFileSync(udPath));

    const rev = await (await fetch(`${base}/api/wish/revise`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'home-ledger', patch: { title: 'Updated Ledger' } }),
    })).json();
    assert.equal(rev.ok, true);
    snapId = rev.snapshotId;
  } finally {
    await srv1.stop();
    f1.close();
  }

  // 重启服务后使用之前持久化的 snapId 无损撤销！
  const f2 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  const srv2 = createV3Server({ facade: f2, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv2.start(0);
    const base = `http://127.0.0.1:${port}`;
    const undo = await (await fetch(`${base}/api/wish/undo`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'home-ledger', snapshotId: snapId }),
    })).json();
    assert.equal(undo.ok, true, `跨重启撤销配置失败: ${JSON.stringify(undo)}`);
    assert.equal(JSON.parse(fs.readFileSync(path.join(appDir, 'app_config.json'), 'utf8')).title, 'Home Ledger');
    assert.equal(shaBuf(fs.readFileSync(path.join(appDir, 'user_data.json'))), userHash, '跨重启撤销绝不能改动用户数据');
  } finally {
    await srv2.stop();
    f2.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M7-03 真实 D:\\project1 盲接：HTTP 与 MCP 同源输出完整文件/SHA/依赖边，验证真实边且禁虚构边', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    const httpRes = await (await fetch(`${base}/api/repo/ingest`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootDir: P1_ROOT, opts: { maxFiles: 200 } }),
    })).json();
    const mcpRes = await (await fetch(`${base}/api/mcp/call`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'ingest_to_logic', args: { rootDir: P1_ROOT, maxFiles: 200 } }),
    })).json();

    assert.equal(httpRes.ok, true);
    assert.equal(mcpRes.ok, true);
    assert.ok(httpRes.files.length >= 30, `project1 应有 >=30 个文件，实际 ${httpRes.files.length}`);
    assert.equal(mcpRes.result.filesCount, httpRes.files.length, 'HTTP 与 MCP 扫描文件数必须完全一致');
    assert.ok(mcpRes.result.adjacency && typeof mcpRes.result.adjacency === 'object', 'MCP 必须返回完整依赖邻接图而非仅计数');
    assert.deepEqual(mcpRes.result.adjacency, httpRes.adjacency, 'HTTP 与 MCP 依赖图必须 100% 同源');

    // 验证两条真实依赖路径成立 + 禁止虚构 relief_30m -> arbiter
    assert.equal(L.analyzeReachability(httpRes.adjacency, 'src/cli/play.mjs', 'src/core/kernel.mjs').reachable, true);
    assert.equal(L.analyzeReachability(httpRes.adjacency, 'src/scenarios/relief_30m.mjs', 'src/core/kernel.mjs').reachable, true);
    assert.equal(
      (httpRes.adjacency['src/scenarios/relief_30m.mjs'] || []).includes('src/streams/arbiter.mjs'),
      false,
      '严禁虚构不存在的 relief_30m -> arbiter 依赖边',
    );
  } finally {
    await srv.stop();
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M7-04 依赖完整性诚实上报：缺失静态依赖(broken import)不得静默忽略，必须进入 missingImports 并标 PARTIAL', () => {
  const d = mkDir();
  const repo = path.join(d, 'broken_dep_repo');
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, 'b.mjs'), 'export const b = 1;\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'a.mjs'), [
    "import { b } from './b.mjs';",
    "import { ghost } from './does_not_exist.mjs';",
    'export async function dyn(p) { return await import(p); }',
    'export const val = b + ghost;',
  ].join('\n'), 'utf8');

  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  try {
    const r = facade.ingestRepo(repo, { maxFiles: 50 });
    assert.equal(r.ok, true);
    assert.equal((r.adjacency['a.mjs'] || []).includes('b.mjs'), true);
    assert.ok(Array.isArray(r.missingImports) && r.missingImports.some((m) => m.includes('does_not_exist.mjs')), '缺失静态依赖必须显式上报 missingImports');
    assert.ok(Array.isArray(r.unresolvedImports) && r.unresolvedImports.length >= 1, '变量动态 import 必须上报 unresolvedImports');
    assert.equal(r.completeness, 'PARTIAL', '存在缺失或未解析依赖时不得报 COMPLETE');
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M7-05 局部改副本 kernel.mjs -> 阳性对照破坏必触发全局 Residual 保留（禁止局部假绿销账）', () => {
  const d = mkDir();
  const copyDir = path.join(d, 'p1_copy');
  fs.cpSync(P1_ROOT, copyDir, { recursive: true, filter: (s) => !s.includes('node_modules') && !s.includes('.git') });
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  try {
    // 1) 故意破坏副本 src/core/kernel.mjs（阳性对照：保留导出签名但在运行时抛明确错误以触发真实测试失败）
    const kPath = path.join(copyDir, 'src/core/kernel.mjs');
    const orig = fs.readFileSync(kPath, 'utf8');
    fs.writeFileSync(
      kPath,
      'export function createInitialState() { throw new Error("INTENTIONAL_KERNEL_CORRUPTION"); }\n'
      + 'export function step() { throw new Error("INTENTIONAL_KERNEL_CORRUPTION"); }\n',
      'utf8',
    );

    const childEnv = { ...process.env };
    delete childEnv.NODE_TEST_CONTEXT;
    let brokenFailed = false;
    let brokenOutput = '';
    try {
      execFileSync(process.execPath, ['--test', 'test/golden.test.mjs'], { cwd: copyDir, env: childEnv, stdio: 'pipe', timeout: 15000 });
    } catch (err) {
      assert.equal(err.signal, null, '阳性对照失败不得因超时或信号终止');
      assert.equal(err.status, 1, `阳性对照应以退出码 1 失败，实际 ${err.status}`);
      brokenOutput = String(err.stdout || '') + String(err.stderr || '');
      brokenFailed = brokenOutput.includes('INTENTIONAL_KERNEL_CORRUPTION');
    }
    assert.equal(brokenFailed, true, `阳性对照必须明确命中 INTENTIONAL_KERNEL_CORRUPTION，实际输出: ${brokenOutput.slice(0, 200)}`);

    // 2) 通过 facade 评估局部改动影响与 Residual：全局测试失败时 Residual 必须非空、done === false！
    assert.equal(typeof facade.evaluateLocalImpact, 'function', 'facade 缺少 evaluateLocalImpact(rootDir, changedRel, { globalPassed })');
    const badImpact = facade.evaluateLocalImpact(copyDir, 'src/core/kernel.mjs', { globalPassed: false });
    assert.equal(badImpact.done, false, '全局测试未通过时严禁宣告 done:true');
    assert.ok(badImpact.affectedFiles.includes('src/cli/play.mjs'), '反向依赖遍历必须照出受影响的 src/cli/play.mjs');
    assert.ok(badImpact.residual.length > 0, '全局失败时 Residual 必须保留非空');

    // 3) 恢复 kernel.mjs 后全局通过 -> Residual 清零
    fs.writeFileSync(kPath, orig, 'utf8');
    execFileSync(process.execPath, ['--test', 'test/golden.test.mjs'], { cwd: copyDir, env: childEnv, stdio: 'pipe', timeout: 15000 });
    const okImpact = facade.evaluateLocalImpact(copyDir, 'src/core/kernel.mjs', { globalPassed: true });
    assert.equal(okImpact.done, true);
    assert.equal(okImpact.residual.length, 0);
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});
