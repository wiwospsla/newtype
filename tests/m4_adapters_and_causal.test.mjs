import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-m4-'));
const shaStr = (s) => crypto.createHash('sha256').update(s).digest('hex');
const KEY_CFG = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'data', 'journal_hmac.key'), 'utf8'));

test('M4-1 唯一 HTTP 入口 + 透明代理零截肢(tools逐字节透传) + 幂等422 + 排水503 + DLQ + 单页工作台合规', async () => {
  const d = mkDir();
  const captured = [];
  let failUpstream = false;
  const up = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (failUpstream) { res.writeHead(502); res.end('bad_gw'); return; }
      captured.push(JSON.parse(body || '{}'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'cmpl-1', choices: [{ message: { content: 'ok' } }] }));
    });
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  const srv = createV3Server({ facade, upstream: `http://127.0.0.1:${up.address().port}`, dataDir: d });
  try {
    // facade 不得暴露底层 db/journal 句柄
    assert.equal(facade.db, undefined);
    assert.equal(facade.journal, undefined);

    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // 1) 单页多轨工作台 / 合规（零外链 CDN、零 innerHTML、零 range 滑栏）
    const uiRes = await fetch(`${base}/`);
    assert.equal(uiRes.status, 200);
    const html = await uiRes.text();
    assert.equal(/https?:\/\/cdn|unpkg\.com|jsdelivr/i.test(html), false, '禁止外链 CDN');
    assert.equal(html.includes('innerHTML'), false, '禁止 innerHTML');
    assert.equal(html.includes('type="range"'), false, '禁止原生滑栏');

    // 2) 透明代理零截肢：tools 与 tool_choice 逐字节深等透传
    const reqBody = {
      model: 'test-m',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [{ type: 'function', function: { name: 'edit_file', parameters: { type: 'object' } } }],
      tool_choice: 'auto',
    };
    const p1 = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'ik-proxy-1' },
      body: JSON.stringify(reqBody),
    });
    assert.equal(p1.status, 200);
    assert.deepEqual(captured[0].tools, reqBody.tools, 'tools 必须逐字节透传绝不删减');
    assert.deepEqual(captured[0].tool_choice, reqBody.tool_choice);

    // 同键同体幂等回放（上游只收到 1 次）
    const p1Replay = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'ik-proxy-1' },
      body: JSON.stringify(reqBody),
    });
    assert.equal(p1Replay.status, 200);
    assert.equal(captured.length, 1);

    // 同键异体 -> 422 拦截
    const pConflict = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'ik-proxy-1' },
      body: JSON.stringify({ ...reqBody, model: 'different-model' }),
    });
    assert.equal(pConflict.status, 422);

    // 上游 502 -> 记录脱敏 DLQ
    failUpstream = true;
    const pFail = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer sk-secret-123456' },
      body: JSON.stringify(reqBody),
    });
    assert.equal(pFail.status, 502);
    const dlqTxt = fs.readFileSync(path.join(d, 'dlq.jsonl'), 'utf8');
    assert.equal(dlqTxt.includes('sk-secret-123456'), false, 'DLQ 必须脱敏密钥');

    // 优雅排水 readyz -> 503
    srv.beginDrain();
    const rz = await fetch(`${base}/api/readyz`);
    assert.equal(rz.status, 503);
  } finally {
    await srv.stop();
    facade.close();
    up.close();
    up.closeAllConnections?.();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M4-2 27/27 MCP 工具双向集合相等 + 6 路由外部软件桥接 + 许愿放大器物理分离与无损撤销', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // 1) 27/27 MCP 工具精确双向集合相等
    const invMcp = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'contracts/inventory/mcp26.json'), 'utf8'))
      .map((x) => x.id.replace(/^mcp\//, '')).sort();
    const mcpRes = await (await fetch(`${base}/api/mcp/tools`)).json();
    const liveNames = mcpRes.tools.map((t) => t.name).sort();
    assert.deepEqual(liveNames, invMcp, '27 个 MCP 工具必须与冻结总账 100% 集合相等');

    const callRes = await (await fetch(`${base}/api/mcp/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'world_health', args: { projectId: 'p-mcp' } }),
    })).json();
    assert.equal(callRes.ok, true);

    // 2) /api/bridge/* 6 路由 + 不可逆拒回滚
    await fetch(`${base}/api/bridge/probe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'cli_mcp_client', healthy: true }) });
    await fetch(`${base}/api/bridge/attach`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'cli_mcp_client' }) });
    const listB = await (await fetch(`${base}/api/bridge/list`)).json();
    assert.equal(listB.bridges.some((b) => b.id === 'cli_mcp_client' && b.state === 'ATTACHED'), true);
    const exIrrev = await (await fetch(`${base}/api/bridge/execute`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'cli_mcp_client', action: { type: 'overwrite_vrm', irreversible: true, idempotencyKey: 'b-1' } }),
    })).json();
    assert.equal(exIrrev.ok, true);
    const rbRes = await (await fetch(`${base}/api/bridge/rollback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'cli_mcp_client', snapshotId: exIrrev.snapshotId }),
    })).json();
    assert.equal(rbRes.ok, false);
    assert.equal(rbRes.code, 'NOT_REVERSIBLE');
    await fetch(`${base}/api/bridge/detach`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'cli_mcp_client' }) });

    // 3) 许愿放大器：配置/用户数据物理分离 + 撤销配置绝不伤用户新增数据 + 有界飞轮 maxRounds<=3
    const wCreate = await (await fetch(`${base}/api/wish/create`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'my-ledger', template: 'ledger', title: 'Family Ledger' }),
    })).json();
    assert.equal(wCreate.ok, true);
    const userDataPath = path.join(wCreate.appDir, 'user_data.json');
    fs.writeFileSync(userDataPath, JSON.stringify({ rows: [{ key: 'user_new_row', amount: 88 }] }), 'utf8');
    const userDataHashBefore = shaStr(fs.readFileSync(userDataPath, 'utf8'));

    const wRev = await (await fetch(`${base}/api/wish/revise`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'my-ledger', patch: { title: 'Changed Title' } }),
    })).json();
    assert.equal(wRev.ok, true);

    const wUndo = await (await fetch(`${base}/api/wish/undo`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'my-ledger', snapshotId: wRev.snapshotId }),
    })).json();
    assert.equal(wUndo.ok, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(wCreate.appDir, 'app_config.json'), 'utf8')).title, 'Family Ledger');
    assert.equal(shaStr(fs.readFileSync(userDataPath, 'utf8')), userDataHashBefore, '撤销配置绝不能改动 user_data.json 任何字节');
    assert.equal(JSON.parse(fs.readFileSync(userDataPath, 'utf8')).rows[0].key, 'user_new_row');

    const wFly = await (await fetch(`${base}/api/wish/flywheel`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'my-ledger', requestedRounds: 10 }),
    })).json();
    assert.equal(wFly.ok, true);
    assert.ok(wFly.roundsExecuted <= 3, '有界飞轮必须硬封顶 maxRounds <= 3');
  } finally {
    await srv.stop();
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M4-3 先验冻结 causal_preregistration.json SHA-256 + 4 项预注册因果实验双分支反事实对照', async () => {
  const preregPath = path.resolve(import.meta.dirname, '..', 'tests', 'causal_preregistration.json');
  const prereg = JSON.parse(fs.readFileSync(preregPath, 'utf8'));
  const { sha256: expectedHash, ...body } = prereg;
  assert.equal(shaStr(JSON.stringify(body)), expectedHash, 'causal_preregistration.json SHA-256 冻结校验失败');

  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  try {
    // CAUSAL-1-VIEWPOINT：双分支对照（无干预相同；换 viewpoint 路线改变）
    const c1BaseA = facade.evaluateRoute({ viewpoint: 'understand', blocked: [] });
    const c1BaseB = facade.evaluateRoute({ viewpoint: 'understand', blocked: [] });
    const c1Interv = facade.evaluateRoute({ viewpoint: 'frugal', blocked: [] });
    assert.equal(c1BaseA.chosen, c1BaseB.chosen, '无因不变');
    assert.notEqual(c1BaseA.chosen, c1Interv.chosen, '换视角必须改变选路');

    // CAUSAL-2-CORRIDOR：封锁首选走廊真实绕行
    const c2Interv = facade.evaluateRoute({ viewpoint: 'understand', blocked: [c1BaseA.chosen] });
    assert.notEqual(c2Interv.chosen, c1BaseA.chosen, '封走廊必须真实绕行');

    // CAUSAL-3-RETRACT：撤前提仅撤依赖结论，独立结论完好
    const c3 = facade.runRetractExperiment();
    assert.equal(c3.dependentRetracted, true);
    assert.equal(c3.independentIntact, true);

    // CAUSAL-4-IDEMPOTENT-RESTART：跨重启 + 重复提交同 receiptId，世界仅变更一次
    const t1 = facade.runTask({
      projectId: 'p-causal4', subjectId: 'u1', receiptId: 'rcpt-c4', branchId: 'b1',
      goal: 'offline_audit', action: { capability: 'read', target: 'a.mjs', reversibility: 'R0' },
      lensPatch: { summary: 'once' },
    });
    assert.equal(t1.ok, true);
    facade.close();

    const facade2 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
    try {
      const tReplay = facade2.runTask({
        projectId: 'p-causal4', subjectId: 'u1', receiptId: 'rcpt-c4', branchId: 'b1',
        goal: 'offline_audit', action: { capability: 'read', target: 'a.mjs', reversibility: 'R0' },
        lensPatch: { summary: 'once' },
      });
      assert.equal(tReplay.ok, false);
      assert.equal(tReplay.code, 'REPLAYED_RECEIPT');
      const snap = facade2.getProjectSnapshot('p-causal4');
      assert.equal(snap.revision, 1, '重启加重复提交后世界必须只变一次');
      assert.equal(snap.etConservation.ok, true);
    } finally {
      facade2.close();
    }
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});
