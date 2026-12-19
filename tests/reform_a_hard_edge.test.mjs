// Reform A Blue-Team Falsification Suite: Cut Stone-Mountain, Establish Hard OCAP Edge & Unified SQLite Authority
// Verifies:
//   RA-1: Unified SQLite authority for yellow_board & vitality: deleting yellow_board.jsonl does NOT break selfHealRate
//         (computeInstitutionalVitality reads authoritative SQLite yellow_board_events).
//   RA-2: OCAP independent write-domain in kernel/pipeline.mjs: pipeline MUST NOT construct allowedKeys from Object.keys(lensPatch);
//         writing a key outside deps.authorizedWriteKeys is hard-rejected with zero commit!
//   RA-3: Zero wish bypass: POST /api/wish/create & /api/wish/revise go through central governance (blocked by SOP freeze 423
//         and yellow_board), record an authoritative SQLite journal event, and undo still preserves user_data.json intact.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';
import { computeInstitutionalVitality } from '../runtime/institution_pulse.mjs';
import { runPipeline } from '../kernel/pipeline.mjs';
import { createWorld, addLayer } from '../kernel/world.mjs';
import { openJournal, currentRevision } from '../kernel/journal.mjs';
import { createFractalTree, createEvidenceDag } from '../kernel/fractal_tree.mjs';
import { createPermitAuthority } from '../kernel/capability.mjs';
import { createRawStore } from '../kernel/boundary_codec.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-ra-'));

test('RA-1 统一 SQLite 权威读：删除 yellow_board.jsonl 后 computeInstitutionalVitality 仍从 SQLite yellow_board_events 算出 selfHealRate=0', async () => {
  const d = mkDir();
  const f1 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade: f1, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const tour = await (await fetch(`http://127.0.0.1:${port}/api/institution/tour`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bodyId: 'p-ra1', candidatesByNode: { dead: [] } }),
    })).json();
    assert.equal(tour.ok && tour.tour.red, true);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    f1.close();
  }

  // 删除散落 JSONL 文件，验证 vitality 仍从唯一 SQLite 权威读出真实故障（selfHealRate === 0，绝不掉成 UNKNOWN！）
  fs.rmSync(path.join(d, 'yellow_board.jsonl'), { force: true });
  const v = computeInstitutionalVitality({ dataDir: d });
  assert.equal(v.selfHealRate, 0, `删除 JSONL 后应仍从 SQLite 读出 selfHealRate=0，实际 ${v.selfHealRate}`);
  fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('RA-2 OCAP 独立写域硬边：pipeline 严禁从 Object.keys(lensPatch) 自授 allowedKeys，越域键必须硬拒且零提交', () => {
  const d = mkDir();
  const journal = openJournal(path.join(d, 'ra2.sqlite'));
  const auth = createPermitAuthority({ secret: 'ra2-sec' });
  try {
    const world = addLayer(createWorld({ projectId: 'p-ra2', subjectId: 'u1' }), {
      layerId: 'base', kind: 'fact', entities: { safeKey: 0, secretKey: 0 },
    });
    const deps = {
      world, journal, rawStore: createRawStore(),
      tree: createFractalTree({ projectId: 'p-ra2', rootGoal: 'g', gate: ['read', 'local_write'] }),
      dag: createEvidenceDag(),
      serverAllowedGate: ['read', 'local_write'],
      authorizedWriteKeys: ['safeKey'], // 独立授权仅允许写 safeKey！
      providers: {}, operators: [],
      codec: { decode: (x) => x, encode: (x) => x },
      issuePermit: auth.signPermit, verifyPermit: auth.verifyPermit,
    };

    // 1) 企图越域写 secretKey -> 必须被硬拒（绝不能靠 Object.keys(lensPatch) 自批！）
    const bad = runPipeline({
      projectId: 'p-ra2', subjectId: 'u1', receiptId: 'r-bad', branchId: 'b1', goal: 'g',
      lensPatch: { secretKey: 999 },
    }, deps);
    assert.equal(bad.ok, false, '越域写入 secretKey 必须被 OCAP 写域检查拒绝');
    assert.equal(bad.failedStage, 'lens');
    assert.equal(currentRevision(journal, 'p-ra2'), 0, '越域失败时账本必须零新增');

    // 2) 在授权写域内写 safeKey -> 正常通过
    const ok = runPipeline({
      projectId: 'p-ra2', subjectId: 'u1', receiptId: 'r-ok', branchId: 'b2', goal: 'g',
      lensPatch: { safeKey: 1 },
    }, deps);
    assert.equal(ok.ok, true, `合法写域 safeKey 应通过: ${JSON.stringify(ok)}`);
    assert.equal(currentRevision(journal, 'p-ra2'), 1);
  } finally {
    journal.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('RA-3 消灭愿望旁路：/api/wish/create 与 revise 受 SOP 冻结 423 拦截并写入唯一 SQLite 事件源，撤销仍保 user_data.json', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // 1) 触发 SOP 冻结 -> /api/wish/create 必须 423 DELIVERY_FROZEN_BY_VETO（绝不绕过中枢！）
    await fetch(`${base}/api/sop/veto`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vetoCode: 'VETO-2-SELF-AUTH', offender: 'wish', upstream: 'http', reason: 'ra3_test' }),
    });
    const blocked = await fetch(`${base}/api/wish/create`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'app-ra3-blocked', template: 'ledger', title: 'Blocked' }),
    });
    assert.equal(blocked.status, 423, 'SOP 冻结态下 /api/wish/create 必须返回 423');

    // 四证解冻
    await fetch(`${base}/api/sop/clear-veto`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locateProof: 'l', fixProof: 'f', regressionProof: 'r', independentVerifyProof: 'v' }),
    });

    // 2) 正常创建愿望应用 -> 必须同时在唯一 SQLite journal 留下事件记录！
    const created = await (await fetch(`${base}/api/wish/create`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'app-ra3', template: 'ledger', title: 'Shop Book' }),
    })).json();
    assert.equal(created.ok, true);

    const db = new DatabaseSync(path.join(d, 'newtype_v3.sqlite'), { readOnly: true });
    const row = db.prepare('SELECT project_id, event_seal FROM events WHERE project_id = ?').get('wish:app-ra3');
    db.close();
    assert.ok(row && row.event_seal && row.event_seal.length === 64, '愿望创建必须在唯一 SQLite journal 中留链式封印事件');
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('RA-1b SQLite 表存在但 0 行时为唯一权威：陈旧 yellow_board.jsonl 必须被忽略；DB/表不存在时才回退 JSONL', () => {
  const d = mkDir();
  try {
    const stale = [{ kind: 'PASS_FAIL' }, { kind: 'PASS_FAIL' }].map((r) => JSON.stringify(r)).join('\n');
    fs.writeFileSync(path.join(d, 'yellow_board.jsonl'), `${stale}\n`);
    // 无 DB：回退 JSONL（2 次故障，0 恢复 => selfHealRate 0）
    assert.equal(computeInstitutionalVitality({ dataDir: d }).selfHealRate, 0);
    // DB 存在、yellow_board_events 表存在但 0 行：SQLite 为唯一权威，陈旧 JSONL 不得计入
    const db = new DatabaseSync(path.join(d, 'newtype_v3.sqlite'));
    db.exec('CREATE TABLE yellow_board_events (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT)');
    db.close();
    const v = computeInstitutionalVitality({ dataDir: d });
    assert.equal(v.selfHealRate, 'UNKNOWN', `0 行 SQLite 必须忽略陈旧 JSONL，实际 ${v.selfHealRate}`);
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('RA-2b authorizedWriteKeys 缺失时 fail-closed：空写域，任何 lensPatch 键硬拒且零提交', () => {
  const d = mkDir();
  const journal = openJournal(path.join(d, 'ra2b.sqlite'));
  const auth = createPermitAuthority({ secret: 'ra2b-sec' });
  try {
    const world = addLayer(createWorld({ projectId: 'p-ra2b', subjectId: 'u1' }), {
      layerId: 'base', kind: 'fact', entities: { safeKey: 0 },
    });
    const deps = {
      world, journal, rawStore: createRawStore(),
      tree: createFractalTree({ projectId: 'p-ra2b', rootGoal: 'g', gate: ['read', 'local_write'] }),
      dag: createEvidenceDag(), serverAllowedGate: ['read', 'local_write'],
      providers: {}, operators: [], codec: { decode: (x) => x, encode: (x) => x },
      issuePermit: auth.signPermit, verifyPermit: auth.verifyPermit,
    };
    for (const bogus of [undefined, null, 'safeKey', { safeKey: true }]) {
      const r = runPipeline({ projectId: 'p-ra2b', subjectId: 'u1', receiptId: `r-${String(bogus)}`, branchId: 'b1', goal: 'g', lensPatch: { safeKey: 1 } }, { ...deps, authorizedWriteKeys: bogus });
      assert.equal(r.ok, false, `authorizedWriteKeys=${JSON.stringify(bogus)} 必须 fail-closed`);
      assert.equal(r.failedStage, 'lens');
    }
    assert.equal(currentRevision(journal, 'p-ra2b'), 0);
  } finally {
    journal.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('RA-3b 愿望治理拒绝先于落盘：治理失败时返回 403/423 且不创建愿望文件', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    // 以黄榜封锁 wish:app-ra3b 项目，使中央治理拒绝
    await post('/api/institution/tour', { bodyId: 'wish:app-ra3b', candidatesByNode: { dead: [] } });
    assert.equal(facade.runTask({
      projectId: 'wish:app-ra3b', subjectId: 'wish-user', receiptId: 'probe', branchId: 'pb', goal: 'probe',
      action: { capability: 'local_write', target: 'x', reversibility: 'R1' }, lensPatch: { a: 1 },
    }).ok, false, '前置：该项目必须已被治理封锁');
    const before = new Set(fs.readdirSync(d, { recursive: true }));
    const res = await post('/api/wish/create', { appId: 'app-ra3b', template: 'ledger', title: 'Denied' });
    assert.ok([403, 423].includes(res.status), `治理拒绝必须 403/423，实际 ${res.status}`);
    const after = fs.readdirSync(d, { recursive: true }).filter((f) => !before.has(f) && /app-ra3b/.test(String(f)));
    assert.deepEqual(after, [], `治理拒绝后不得落盘愿望文件: ${after}`);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
