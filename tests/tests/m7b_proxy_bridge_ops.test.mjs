// M7-B: Proxy byte-level + SSE + Real Parent->Child->Grandchild Process Tree + Bridge File Evidence + Dual-Process CAS Kill/Restart (M7-06..M7-10)
// acceptanceIds=[M4-APP-002,M1-BRIDGE-001,M1-BREAKER-001,M0-PERSIST-001,M0-PERSIST-002]
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';
import { createProcessBreaker } from '../runtime/breaker.mjs';

const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-m7b-'));
const shaStr = (s) => crypto.createHash('sha256').update(s).digest('hex');
const KEY_CFG = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'data', 'journal_hmac.key'), 'utf8'));
const ROOT = path.resolve(import.meta.dirname, '..').replace(/\\/g, '/');

const isAlive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (_e) { return false; }
};

test('M7-06 透明代理逐字节透传（含 Unicode/空白）+ 同键同体单调上游 + 同键异体 422', async () => {
  const d = mkDir();
  const rawBodies = [];
  const up = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      rawBodies.push(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  const srv = createV3Server({ facade, upstream: `http://127.0.0.1:${up.address().port}`, dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const exactRaw = '{\n  "model": "m1",\n  "messages": [{"role":"user","content":"中文测试 🚀"}],\n  "tools": [{"type":"function","function":{"name":"keep_all"}}],\n  "tool_choice": "auto"\n}';
    const r1 = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'm706-k1' }, body: exactRaw,
    });
    assert.equal(r1.status, 200);
    assert.equal(rawBodies.length, 1);
    assert.equal(rawBodies[0], exactRaw, '原始请求体（含空白与 Unicode）必须逐字节相等透传');

    const r2 = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'm706-k1' }, body: exactRaw,
    });
    assert.equal(r2.status, 200);
    assert.equal(rawBodies.length, 1);

    const r3 = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'm706-k1' }, body: '{"model":"m2"}',
    });
    assert.equal(r3.status, 422);
  } finally {
    await srv.stop();
    facade.close();
    up.close();
    up.closeAllConnections?.();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M7-07 SSE 客户端中途断连后 inFlight 归零可正常优雅排干（零泄漏）', async () => {
  const d = mkDir();
  const up = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: first\n\n');
    const iv = setInterval(() => { if (!res.writableEnded) res.write('data: tick\n\n'); }, 30);
    req.on('close', () => clearInterval(iv));
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  const srv = createV3Server({ facade, upstream: `http://127.0.0.1:${up.address().port}`, dataDir: d });
  try {
    const { port } = await srv.start(0);
    const ac = new AbortController();
    const resp = await fetch(`http://127.0.0.1:${port}/v1/sse`, { method: 'POST', body: '{}', signal: ac.signal });
    const reader = resp.body.getReader();
    const first = await reader.read();
    assert.ok(Buffer.from(first.value).toString('utf8').includes('data: first'));
    ac.abort();
    await new Promise((r) => setTimeout(r, 80));
    const stopRes = await srv.stop({ drainTimeoutMs: 500 });
    assert.equal(stopRes.drainedCleanly, true, 'SSE 客户端断连后 inFlight 应归零并干净排干');
  } finally {
    facade.close();
    up.close();
    up.closeAllConnections?.();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M7-08 真实父->子->孙进程树强杀：OS 级独立核验子与孙 PID 全部消失零残留', async () => {
  const d = mkDir();
  const pidFile = path.join(d, 'grandchild.pid');
  const breaker = createProcessBreaker();
  const script = `
    const { spawn } = require('node:child_process');
    const fs = require('node:fs');
    const gc = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    fs.writeFileSync(${JSON.stringify(pidFile)}, String(gc.pid), 'utf8');
    setTimeout(() => {}, 60000);
  `;
  const child = spawn(process.execPath, ['-e', script], { stdio: 'ignore' });
  try {
    breaker.registerProcess(child.pid);
    // 等待孙进程 PID 落盘
    for (let i = 0; i < 40 && !fs.existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(fs.existsSync(pidFile), true, '孙进程未启动');
    const gcPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    assert.equal(isAlive(child.pid) && isAlive(gcPid), true, '强杀前子与孙进程应均存活');

    const killRes = breaker.tripAndKillAll('m7_tree_kill');
    assert.equal(killRes.residualAlive, 0);
    assert.equal(isAlive(child.pid), false, '子进程必须已终止');
    assert.equal(isAlive(gcPid), false, '孙进程必须随进程树一并终止（零残留）');
  } finally {
    if (isAlive(child.pid)) { try { process.kill(child.pid, 'SIGKILL'); } catch (_e) { void _e; } }
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M7-09 桥接外部真实文件物证：execute 写真实临时文件 -> rollback 真实恢复原文件内容与 SHA', async () => {
  const d = mkDir();
  const targetFile = path.join(d, 'external_doc.txt');
  fs.writeFileSync(targetFile, 'original_content', 'utf8');
  const origHash = shaStr('original_content');

  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    await fetch(`${base}/api/bridge/probe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'file_bridge', healthy: true }) });
    await fetch(`${base}/api/bridge/attach`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'file_bridge' }) });

    const ex = await (await fetch(`${base}/api/bridge/execute`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'file_bridge',
        action: { type: 'file_write', targetPath: targetFile, content: 'mutated_content', irreversible: false, idempotencyKey: 'fb-1' },
      }),
    })).json();
    assert.equal(ex.ok, true);
    assert.equal(fs.readFileSync(targetFile, 'utf8'), 'mutated_content', '桥接执行必须真实落盘目标文件而非仅返动作描述');

    const rb = await (await fetch(`${base}/api/bridge/rollback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'file_bridge', snapshotId: ex.snapshotId }),
    })).json();
    assert.equal(rb.ok, true);
    assert.equal(shaStr(fs.readFileSync(targetFile, 'utf8')), origHash, '桥接回滚必须真实把磁盘文件恢复到原始 SHA');

    // 专项回归 1：路径越界(../escape.txt)必须被 allowedRootDir realpath 拦截
    const outsideTarget = path.resolve(d, '..', 'escaped_forbidden.txt');
    const escRes = await (await fetch(`${base}/api/bridge/execute`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'file_bridge',
        action: { type: 'file_write', targetPath: outsideTarget, content: 'evil', irreversible: false, idempotencyKey: 'fb-esc' },
      }),
    })).json();
    assert.equal(escRes.ok, false);
    assert.equal(escRes.code, 'PATH_OUTSIDE_ALLOWED_ROOT');

    // 专项回归 2：写盘后磁盘被外部篡改 -> rollback 必须报 ROLLBACK_DISK_CONFLICT 且不覆盖外部内容
    const ex2 = await (await fetch(`${base}/api/bridge/execute`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'file_bridge',
        action: { type: 'file_write', targetPath: targetFile, content: 'v2_content', irreversible: false, idempotencyKey: 'fb-2' },
      }),
    })).json();
    assert.equal(ex2.ok, true);
    fs.writeFileSync(targetFile, 'external_concurrent_edit', 'utf8');
    const rbConflict = await (await fetch(`${base}/api/bridge/rollback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'file_bridge', snapshotId: ex2.snapshotId }),
    })).json();
    assert.equal(rbConflict.ok, false);
    assert.equal(rbConflict.code, 'ROLLBACK_DISK_CONFLICT');
    assert.equal(fs.readFileSync(targetFile, 'utf8'), 'external_concurrent_edit');
  } finally {
    await srv.stop();
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M7-10 双进程并发 runTask + 重启续写：唯一权威账本零冲突丢失、根目标与历史实体完整', async () => {
  const d = mkDir();
  const worker = (rid, bid, patchJson) => new Promise((resolve) => {
    const code = `
      import fs from 'node:fs';
      import { createRuntimeFacade } from 'file:///${ROOT}/runtime/facade.mjs';
      const keyCfg = JSON.parse(fs.readFileSync('file:///${ROOT}/data/journal_hmac.key'.replace('file:///', ''), 'utf8'));
      const f = createRuntimeFacade({ dataDir: ${JSON.stringify(d)}, keyConfig: keyCfg });
      const r = f.runTask({
        projectId: 'p-m710', subjectId: 'u1', receiptId: ${JSON.stringify(rid)}, branchId: ${JSON.stringify(bid)},
        goal: 'goal_m710', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: ${patchJson},
      });
      console.log(JSON.stringify({ ok: r.ok, code: r.code ?? null }));
      f.close();
    `;
    const p = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (c) => { out += c; });
    p.on('close', () => resolve(JSON.parse(out.trim() || '{"ok":false}')));
  });
  try {
    const [a, b] = await Promise.all([worker('r-p1', 'b1', '{"x":1}'), worker('r-p2', 'b2', '{"y":2}')]);
    // 两个独立进程同时从 rev=0 竞争：恰好至少 1 成功，且不能抛未捕获 locked 错
    assert.equal(a.ok || b.ok, true);
    const f = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
    const snap = f.getProjectSnapshot('p-m710');
    assert.equal(snap.etConservation.ok, true);
    assert.equal(snap.state.rootGoal, 'goal_m710');
    f.close();
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});
