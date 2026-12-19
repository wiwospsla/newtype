import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-m6-'));
const shaStr = (s) => crypto.createHash('sha256').update(s).digest('hex');
const KEY_CFG = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'data', 'journal_hmac.key'), 'utf8'));

test('M6-01 许愿应用修改不能破坏自身身份(appId/version)且拒绝时配置/用户数据/快照均不变', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const created = await (await fetch(`${base}/api/wish/create`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'app-A', template: 'ledger', title: 'Init' }),
    })).json();
    assert.equal(created.ok, true);
    const cfgPath = path.join(created.appDir, 'app_config.json');
    const cfgHash0 = shaStr(fs.readFileSync(cfgPath, 'utf8'));

    // 尝试通过 patch 篡改 appId 与非法负 version -> 必须拒绝且配置哈希不变
    const bad = await (await fetch(`${base}/api/wish/revise`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'app-A', patch: { appId: 'app-B', version: -1, title: 'Hijack' } }),
    })).json();
    assert.equal(bad.ok, false, '篡改 appId/version 必须被拒绝');
    assert.equal(shaStr(fs.readFileSync(cfgPath, 'utf8')), cfgHash0, '拒绝非法修改时配置哈希必须不变');

    // 合法标题修改仍须成功且保留 appId=app-A
    const ok = await (await fetch(`${base}/api/wish/revise`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'app-A', patch: { title: 'Valid Title' } }),
    })).json();
    assert.equal(ok.ok, true);
    const cfgAfter = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.equal(cfgAfter.appId, 'app-A');
    assert.equal(cfgAfter.title, 'Valid Title');
  } finally {
    await srv.stop();
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M6-02 不存在的仓库不能被包装成 ok:true / PARTIAL；空目录为 COMPLETE', async () => {
  const d = mkDir();
  const emptyDir = path.join(d, 'empty_repo');
  const missingDir = path.join(d, 'does_not_exist_999');
  fs.mkdirSync(emptyDir, { recursive: true });
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    const httpMissing = await (await fetch(`${base}/api/repo/ingest`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootDir: missingDir }),
    })).json();
    assert.equal(httpMissing.ok, false, 'HTTP 接入不存在目录必须返回 ok:false');

    const mcpMissing = await (await fetch(`${base}/api/mcp/call`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'ingest_to_logic', args: { rootDir: missingDir } }),
    })).json();
    assert.equal(mcpMissing.ok, false, 'MCP 接入不存在目录必须返回 ok:false');

    const httpEmpty = await (await fetch(`${base}/api/repo/ingest`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootDir: emptyDir }),
    })).json();
    assert.equal(httpEmpty.ok, true);
    assert.equal(httpEmpty.completeness, 'COMPLETE');
  } finally {
    await srv.stop();
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M6-03 文件读全不代表依赖读全：动态 import(./b.mjs) 必须出现在邻接表', async () => {
  const d = mkDir();
  const repoDir = path.join(d, 'dyn_repo');
  fs.mkdirSync(repoDir, { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'b.mjs'), 'export const b = 1;\n', 'utf8');
  fs.writeFileSync(path.join(repoDir, 'a.mjs'), "export async function load() { return await import('./b.mjs'); }\n", 'utf8');
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  try {
    const res = facade.ingestRepo(repoDir);
    assert.equal(res.ok, true);
    assert.equal((res.adjacency['a.mjs'] || []).includes('b.mjs'), true, '动态 import(./b.mjs) 必须被提取进邻接表');
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M6-04 HTTP 与 MCP 同一接盘预算 maxFiles:0 必须输出一致结果（不再被 || 200 篡改）', async () => {
  const d = mkDir();
  const repoDir = path.join(d, 'three_files');
  fs.mkdirSync(repoDir, { recursive: true });
  for (const n of ['f1.mjs', 'f2.mjs', 'f3.mjs']) fs.writeFileSync(path.join(repoDir, n), 'export const x = 1;\n', 'utf8');
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const http0 = await (await fetch(`${base}/api/repo/ingest`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootDir: repoDir, opts: { maxFiles: 0 } }),
    })).json();
    const mcp0 = await (await fetch(`${base}/api/mcp/call`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'ingest_to_logic', args: { rootDir: repoDir, maxFiles: 0 } }),
    })).json();
    assert.equal(http0.ok, mcp0.ok, 'HTTP 与 MCP 对 maxFiles:0 的成功/失败语义必须一致');
    if (http0.ok) {
      assert.equal(http0.files.length, 0);
      assert.equal(mcp0.result.filesCount, 0, 'MCP 不得用 || 200 把 maxFiles:0 改成 200');
      assert.equal(http0.completeness, 'PARTIAL');
      assert.equal(mcp0.result.completeness, 'PARTIAL');
    }
  } finally {
    await srv.stop();
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M6-05 重启后项目根目标绝不能失忆（重启前后均拒绝漂移目标 B，revision 维持 1）', () => {
  const d = mkDir();
  const f1 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  try {
    const rA = f1.runTask({
      projectId: 'p-root', subjectId: 'u1', receiptId: 'r-a', branchId: 'b-a',
      goal: 'goal_A', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { x: 1 },
    });
    assert.equal(rA.ok, true);
    const rB1 = f1.runTask({
      projectId: 'p-root', subjectId: 'u1', receiptId: 'r-b1', branchId: 'b-b1',
      goal: 'goal_B', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { x: 2 },
    });
    assert.equal(rB1.ok, false);
    assert.equal(rB1.code, 'ROOT_GOAL_DRIFT');
  } finally {
    f1.close();
  }

  // 重启新建 facade -> 必须恢复根目标 goal_A 并继续拒绝 goal_B！
  const f2 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  try {
    const rB2 = f2.runTask({
      projectId: 'p-root', subjectId: 'u1', receiptId: 'r-b2', branchId: 'b-b2',
      goal: 'goal_B', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { x: 3 },
    });
    assert.equal(rB2.ok, false, '重启后绝不能失忆而放行漂移目标 goal_B');
    assert.equal(rB2.code, 'ROOT_GOAL_DRIFT');
    assert.equal(f2.getProjectSnapshot('p-root').revision, 1);
  } finally {
    f2.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M6-06 重启续写不得抹掉历史实体：写入 {x:1} -> 重启追加 {y:2} -> 在线与重放均为 {x:1,y:2}', () => {
  const d = mkDir();
  const f1 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  try {
    const r1 = f1.runTask({
      projectId: 'p-ent', subjectId: 'u1', receiptId: 'r-1', branchId: 'b-1',
      goal: 'goal_A', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { x: 1 },
    });
    assert.equal(r1.ok, true);
  } finally {
    f1.close();
  }

  const f2 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  try {
    const r2 = f2.runTask({
      projectId: 'p-ent', subjectId: 'u1', receiptId: 'r-2', branchId: 'b-2',
      goal: 'goal_A', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { y: 2 },
    });
    assert.equal(r2.ok, true);
    const ents = r2.nextWorld.layers[0].entities;
    assert.equal(ents.x, 1, '重启续写不得抹掉历史实体 x:1');
    assert.equal(ents.y, 2);
    const snap = f2.getProjectSnapshot('p-ent');
    assert.equal(snap.state.worldState.x, 1);
    assert.equal(snap.state.worldState.y, 2);
  } finally {
    f2.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M6-07 桥接幂等必须同时幂等快照：同 idempotencyKey 执行 20 次仅留 1 份有效快照', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    await fetch(`${base}/api/bridge/probe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'cli_mcp_client', healthy: true }) });
    await fetch(`${base}/api/bridge/attach`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'cli_mcp_client' }) });

    let firstSnap = null;
    for (let i = 0; i < 20; i++) {
      const r = await (await fetch(`${base}/api/bridge/execute`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'cli_mcp_client', action: { type: 'set_param', irreversible: false, idempotencyKey: 'idem-snap-1' } }),
      })).json();
      assert.equal(r.ok, true);
      if (i === 0) firstSnap = r.snapshotId;
      else assert.equal(r.snapshotId, firstSnap, '重复幂等执行必须复用同一 snapshotId 而不是新建快照');
    }
    const list = await (await fetch(`${base}/api/bridge/list`)).json();
    const b = list.bridges.find((x) => x.id === 'cli_mcp_client');
    assert.equal(b.snapshots, 1, `20次幂等执行后快照数应为 1，实际 ${b.snapshots}`);
  } finally {
    await srv.stop();
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M6-08 回滚后同 key 并发重试：两者均得新快照 snap-2，绝不外泄已回滚的旧 snap-1', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const post = async (p, body) => (await fetch(`${base}${p}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })).json();
    const id = 'cli_mcp_client';
    await post('/api/bridge/probe', { id, healthy: true });
    await post('/api/bridge/attach', { id });
    const exec = () => post('/api/bridge/execute', { id, action: { type: 'set_param', irreversible: false, idempotencyKey: 'idem-rb' } });

    const first = await exec();
    assert.equal(first.ok, true);
    assert.equal(first.snapshotId, 'snap-1');
    const rb = await post('/api/bridge/rollback', { id, snapshotId: 'snap-1' });
    assert.equal(rb.ok, true);

    const [a, b] = await Promise.all([exec(), exec()]);
    for (const r of [a, b]) {
      assert.equal(r.ok, true);
      assert.equal(r.snapshotId, 'snap-2', `必须返回新快照 snap-2，实际 ${r.snapshotId}`);
      assert.notEqual(r.snapshotId, 'snap-1');
    }
  } finally {
    await srv.stop();
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});
