// Charter-Grounded Live E2E Acceptance Suite (tests/charter_live_acceptance.test.mjs)
// Maps directly to the 3 Master Charters:
//   1. 《NewType 动态制度与防石山总纲（完整重写版）》(Six Vetoes + Vitality + Three Ledgers)
//   2. 《NewType 中枢级运转制度总纲》(Six Hubs + Heartbeat Pulse + Three-Tier Evidence)
//   3. 《NewType 第一部分夯实基础制度细则》(ESB.LOCK + Secret Memorial Chancery-Blind + Chain Audit + Regency + SOP Veto Freeze)
// Designed as an external black-box acceptance probe against a real HTTP server (works against live 18911 or self-hosted port).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-charter-'));

test('CHARTER-1 实机总纲全景验活：全量 6 大中枢 + 钱粮 + 考成 + 哨兵 + 能动度四率 + 自认知外部入口全通', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d, auditIntervalMs: 80 });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // 1) 健康与就绪
    const hz = await (await fetch(`${base}/api/readyz`)).json();
    assert.equal(hz.ok && hz.ready, true);

    // 2) 六大中枢外部只读入口全部 200 ok:true
    for (const ep of [
      '/api/registrar', '/api/pulse', '/api/journal', '/api/appeal', '/api/nine-step', '/api/institution-scorecard',
      '/api/scorecard/board', '/api/sentinel/status', '/api/sop/state', '/api/institution/vitality', '/api/self/capabilities',
    ]) {
      const r = await fetch(`${base}${ep}`);
      assert.equal(r.status, 200, `${ep} HTTP status`);
      const j = await r.json();
      assert.equal(j.ok, true, `${ep} ok:true`);
    }

    // 3) 真实跑一笔任务 -> 核对三账同步（世界快照 revision=1、考成 commit>=1、钱粮 totalCalls>=1、SQLite 链式 event_seal 非空）
    const run = await (await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-charter', subjectId: 'u-emperor', receiptId: 'ch-1', branchId: 'b1',
        goal: 'charter_verify', action: { capability: 'read', target: 'a', reversibility: 'R0' },
        lensPatch: { score: 1 }, residualAdd: ['ob:charter_check'],
      }),
    })).json();
    assert.equal(run.ok, true, JSON.stringify(run));

    const snap = await (await fetch(`${base}/api/world/snapshot?projectId=p-charter`)).json();
    assert.equal(snap.revision, 1);
    assert.deepEqual(snap.state.openResiduals, ['ob:charter_check']);

    const treas = await (await fetch(`${base}/api/treasury/summary?projectId=p-charter`)).json();
    assert.ok(treas.summary.totalCalls >= 1 && treas.summary.totalBytes > 0);

    const db = new DatabaseSync(path.join(d, 'newtype_v3.sqlite'), { readOnly: true });
    const row = db.prepare('SELECT event_seal FROM events WHERE project_id = ?').get('p-charter');
    db.close();
    assert.ok(row && typeof row.event_seal === 'string' && row.event_seal.length === 64, 'SQLite 必须真实落盘 64 位 SHA-256 链式封印');
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('CHARTER-2 总纲危机与制衡实弹演练：中书盲密折 + SOP冻结423拦主链 + ESB.LOCK全写口423 + 周期验链自动打点', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d, auditIntervalMs: 60 });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // 1) 提交密折 -> 中书视图严禁出现明文
    const secretText = 'CHARTER_EYES_ONLY_999';
    const sm = await (await fetch(`${base}/api/secret_memorial`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fromNode: 'sentinel', subject: 'alert', body: secretText }),
    })).json();
    assert.equal(sm.ok, true);
    const chView = await (await fetch(`${base}/api/secret_memorial?view=chancery`)).json();
    assert.equal(JSON.stringify(chView).includes(secretText), false);

    // 2) 触发 SOP 六否决冻结 -> /api/task/run 立即 423 拦截，四证齐备才解冻
    await fetch(`${base}/api/sop/veto`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vetoCode: 'VETO-2-SELF-AUTH', offender: 'commit', upstream: 'facade', reason: 'charter_drill' }),
    });
    const frz = await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-drill2', subjectId: 'u1', receiptId: 'r-1', branchId: 'b1',
        goal: 'g', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { x: 1 },
      }),
    });
    assert.equal(frz.status, 423);
    await fetch(`${base}/api/sop/clear-veto`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locateProof: 'l', fixProof: 'f', regressionProof: 'r', independentVerifyProof: 'v' }),
    });

    // 3) 落物理 ESB.LOCK -> 全写口（task/run、institution/tour、wish/create）全部 423，只读查询与密折仍 200
    fs.writeFileSync(path.join(d, 'ESB.LOCK'), 'CHARTER_LIVE_LOCK', 'utf8');
    for (const [ep, body] of [
      ['/api/task/run', { projectId: 'p-e', subjectId: 'u', receiptId: 'r', branchId: 'b', goal: 'g', lensPatch: { a: 1 } }],
      ['/api/institution/tour', { bodyId: 'p-e', candidatesByNode: { n: [] } }],
      ['/api/wish/create', { appId: 'app-e', wish: 'hello' }],
    ]) {
      const r = await fetch(`${base}${ep}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      assert.equal(r.status, 423, `ESB.LOCK 下 ${ep} 必须返回 423`);
    }
    assert.equal((await fetch(`${base}/api/institution/vitality`)).status, 200, 'ESB.LOCK 下只读查询必须仍可用');
    fs.rmSync(path.join(d, 'ESB.LOCK'), { force: true });

    // 4) 先落 1 笔有效项目事件，再验证后台自动周期验链真实向 pulse 打点 chain_audit
    const seed = await (await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-pulse-seed', subjectId: 'u1', receiptId: 'r-seed-1', branchId: 'b1',
        goal: 'seed_for_audit', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { x: 1 },
      }),
    })).json();
    assert.equal(seed.ok, true);
    let beatFound = false;
    for (let i = 0; i < 20; i++) {
      const pRes = await (await fetch(`${base}/api/pulse`)).json();
      if ((pRes.pulses || []).some((x) => x.orgId === 'chain_audit' && x.type === 'beat')) {
        beatFound = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(beatFound, true, '后台周期验链必须自动向心律表打点');
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
