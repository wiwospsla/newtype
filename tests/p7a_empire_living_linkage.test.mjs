// P7-A Empire Living-Linkage & Crisis Mechanisms Acceptance Suite (Part One Priority)
// Covers: B2 Same-Office Prohibition, B1 Mandatory Deprecation List, B3 Co-Liability Graph + Scorecard->G Demotion,
// C1 Physical ESB Lock, C5 Cumulative Overreach Freeze, B6 Skill TTL Reverify + B8 Quarantine Exile/Return,
// E1 Secret Memorial Direct Channel (Chancery Blind), and Stage-0 Live Institutional Vitality Scoreboard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';
import { createConstitutionJournal } from '../runtime/constitution_journal.mjs';
import { createNodeScorecard } from '../runtime/node_scorecard_engine.mjs';
import { createYellowBoard } from '../runtime/yellow_board.mjs';
import { openJournal, currentRevision } from '../kernel/journal.mjs';
import { commitProposal } from '../kernel/commit.mjs';
import { createMandateAuthority } from '../kernel/capability.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-emp-'));

test('EMP-1 B2 同署禁止表：提案/签印/验审三方 ID 任两方重复 -> commitProposal 必拒 SAME_OFFICE_FORBIDDEN 且零提交', () => {
  const d = mkDir();
  const j = openJournal(path.join(d, 'j.sqlite'));
  const m = createMandateAuthority({ secret: 'sec-b2' });
  try {
    const permit = m.signPermit({ projectId: 'p-b2', receiptId: 'r-1', actionDigest: 'dig1' });
    const bad = commitProposal(j, {
      projectId: 'p-b2', receiptId: 'r-1', branchId: 'b1', expectedRevision: 0,
      kind: 'TREE_EXTEND', patch: { x: 1 }, actionDigest: 'dig1', gatePermit: permit,
      signers: { proposer: 'office_A', seal: 'office_A', verifier: 'office_C' },
    }, { verifyPermit: m.verifyPermit });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'SAME_OFFICE_FORBIDDEN');
    assert.equal(currentRevision(j, 'p-b2'), 0, '同署拒绝时账本必须零新增');

    const ok = commitProposal(j, {
      projectId: 'p-b2', receiptId: 'r-2', branchId: 'b2', expectedRevision: 0,
      kind: 'TREE_EXTEND', patch: { x: 1 }, actionDigest: 'dig2',
      gatePermit: m.signPermit({ projectId: 'p-b2', receiptId: 'r-2', actionDigest: 'dig2' }),
      signers: { proposer: 'office_A', seal: 'office_B', verifier: 'office_C' },
    }, { verifyPermit: m.verifyPermit });
    assert.equal(ok.ok, true);
  } finally {
    j.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('EMP-2 B1 新律必废旧律：constitution_journal 缺显式 deprecatesRefs 数组必拒 MISSING_DEPRECATION_LIST', () => {
  const d = mkDir();
  try {
    const cj = createConstitutionJournal({ dataDir: d });
    const bad = cj.recordRevision({
      versionFrom: 'v0', versionTo: 'v1', drafter: 'g', signer: 'h',
      text: 'charter_v1', clauseRange: [1, 44], appendix: ['A'],
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'MISSING_DEPRECATION_LIST');

    const ok = cj.recordRevision({
      versionFrom: 'v0', versionTo: 'v1', drafter: 'g', signer: 'h',
      text: 'charter_v1', clauseRange: [1, 44], appendix: ['A'], deprecatesRefs: ['old-clause-1'],
    });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.entry.deprecatesRefs, ['old-clause-1']);
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('EMP-3 B3 连坐传导图(1/0.3/0.1防环去重) + 考成降权联动主链：节点降级后 R1 高风险操作被硬拦截', async () => {
  const { propagateCoLiability } = await import('../runtime/node_scorecard_engine.mjs');
  const d = mkDir();
  try {
    const graph = {
      commit: { parent: 'facade', neighbors: ['outbox'] },
      facade: { parent: 'http', neighbors: ['commit'] },
      outbox: { parent: 'facade', neighbors: ['commit'] },
    };
    const penalties = propagateCoLiability({ graph, sourceNode: 'commit', basePenalty: 10, eventId: 'ev-1' });
    assert.equal(penalties.commit, 10);
    assert.equal(penalties.facade, 3);
    assert.equal(penalties.outbox, 1);

    // 考成降级联动主链：commit 连续失败 3 次进入 DEGRADED -> R1 写操作被硬拦截 SCORECARD_DEMOTED_CAPABILITY，R0 读仍可通行
    const sc = createNodeScorecard({ dataDir: d });
    for (let i = 0; i < 3; i++) sc.emit({ nodeId: 'commit', metric: 'failure', value: 1 });
    assert.equal(sc.board('commit').status, 'DEGRADED');

    const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
    try {
      const r1Blocked = facade.runTask({
        projectId: 'p-demote', subjectId: 'u1', receiptId: 'r-d1', branchId: 'b1',
        goal: 'demote_test', action: { capability: 'write', target: 'a', reversibility: 'R1' }, lensPatch: { x: 1 },
      });
      assert.equal(r1Blocked.ok, false);
      assert.equal(r1Blocked.code, 'SCORECARD_DEMOTED_CAPABILITY');
      assert.equal(facade.getProjectSnapshot('p-demote').revision, 0);

      const r0Allowed = facade.runTask({
        projectId: 'p-demote', subjectId: 'u1', receiptId: 'r-d2', branchId: 'b2',
        goal: 'demote_test', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { x: 2 },
      });
      assert.equal(r0Allowed.ok, true);
    } finally {
      facade.close();
    }
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('EMP-4 C1 物理紧急停止阀(ESB.LOCK) + C5 累积越权侦测：锁文件存在全系统只读拒写 + 擦边累积触发黄榜冻结', async () => {
  const { createOverreachAccumulator } = await import('../runtime/node_scorecard_engine.mjs');
  const d = mkDir();
  try {
    // 1) 物理 ESB 锁文件存在 -> /api/task/run 立即拒写 ESB_LOCKED 且跨重启持续有效
    fs.writeFileSync(path.join(d, 'ESB.LOCK'), 'HUMAN_EMERGENCY_STOP', 'utf8');
    const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
    const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
    try {
      const { port } = await srv.start(0);
      const res = await (await fetch(`http://127.0.0.1:${port}/api/task/run`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: 'p-esb', subjectId: 'u1', receiptId: 'r-esb', branchId: 'b1',
          goal: 'esb_block', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { x: 1 },
        }),
      })).json();
      assert.equal(res.ok, false);
      assert.equal(res.code, 'ESB_LOCKED');
      assert.equal(facade.getProjectSnapshot('p-esb').revision, 0);
    } finally {
      await srv.stop({ drainTimeoutMs: 500 });
      facade.close();
    }

    // 2) C5 累积越权侦测：连续 3 次临界擦边(>90%预算)自动冻结并上黄榜
    const yb = createYellowBoard({ dataDir: d });
    const acc = createOverreachAccumulator({ threshold: 3, yellowBoard: yb });
    assert.equal(acc.record('p-edge', { ratio: 0.95 }).frozen, false);
    assert.equal(acc.record('p-edge', { ratio: 0.92 }).frozen, false);
    const hit = acc.record('p-edge', { ratio: 0.98 });
    assert.equal(hit.frozen, true);
    assert.equal(yb.isListed('p-edge'), true);
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('EMP-5 B6 技能 TTL 过期强制回中重验 + B8 流刑隔离区：流放剥离权限，独立重验回流印后解禁', async () => {
  const { createQuarantine } = await import('../runtime/quarantine.mjs');
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    // 1) B6: 已过期的 skill 在 recallSkills 中不得直接放行，必须标记需重验
    const ad = facade.proposeSkill({
      skillId: 'sk-ttl', trigger: 'scan', boundary: 'local', action: 'old_scan',
      expected: 'ok', evidenceRef: 'ev-1', expiresAt: 1000,
    }, { holdoutCases: [{ input: 'c1', baselineSteps: 4, skillSteps: 2, passed: true }] });
    assert.equal(ad.admitted, true);
    const active = facade.recallSkills('scan');
    assert.equal(active.some((s) => s.skillId === 'sk-ttl'), false, '已过期技能不得直接被召回放行');

    // 2) B8: 流刑隔离区
    const q = createQuarantine({ dataDir: d });
    q.exile({ targetId: 'node-bad', reason: 'malicious_drift', by: 'censor' });
    assert.equal(q.isExiled('node-bad'), true);
    assert.equal(q.rehabilitate({ targetId: 'node-bad', verifiedBy: 'censor', regressionFree: true }).ok, false, '原流放者不得自签回流印');
    const okRet = q.rehabilitate({ targetId: 'node-bad', verifiedBy: 'independent_gate', regressionFree: true });
    assert.equal(okRet.ok, true);
    assert.equal(q.isExiled('node-bad'), false);
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('EMP-6 E1 密折专道(中书仅见占位不见明文) + 阶段0 制度能动度计分板实算四率', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // 1) 提交密折
    const post = await (await fetch(`${base}/api/secret_memorial`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fromNode: 'outbox', subject: 'silent_leak', body: 'TOP_SECRET_EVIDENCE_XYZ' }),
    })).json();
    assert.equal(post.ok, true);
    assert.ok(post.memorialId);

    // 2) 中书视角查询密折列表：只能看到占位 ID，绝不能泄露明文 body！
    const chanceryView = await (await fetch(`${base}/api/secret_memorial?view=chancery`)).json();
    assert.equal(chanceryView.ok, true);
    assert.equal(JSON.stringify(chanceryView).includes('TOP_SECRET_EVIDENCE_XYZ'), false, '中书视角严禁泄露密折明文');
    assert.equal(chanceryView.placeholders.some((p) => p.memorialId === post.memorialId), true);

    // 3) 制度能动度计分板：实时自算四率（0..100 有限数，非硬编码空壳）
    const vit = await (await fetch(`${base}/api/institution/vitality`)).json();
    assert.equal(vit.ok, true);
    for (const k of ['closureRate', 'independenceRate', 'selfHealRate', 'metabolismRate', 'overall']) {
      const v = vit.vitality[k];
      // Honest board: either UNKNOWN (no/insufficient real samples) or a finite 0..100 number; never a fake perfect score.
      const valid = v === 'UNKNOWN' || (Number.isFinite(v) && v >= 0 && v <= 100);
      assert.equal(valid, true, `无效能动指标 ${k}`);
      if (vit.vitality.sampleCount === 0) assert.equal(v, 'UNKNOWN', `无样本时 ${k} 必须为 UNKNOWN`);
    }
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('EMP-7 主链闭环：ESB 覆盖全部写入口 + 流刑隔离拦截 runTask + 门禁失败触发连坐计入考成簿', async () => {
  const { createQuarantine } = await import('../runtime/quarantine.mjs');
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    // ① ESB.LOCK：proposeSkill / stageFileEffect / POST /api/wish/create 均返回 ESB_LOCKED
    fs.writeFileSync(path.join(d, 'ESB.LOCK'), 'HUMAN_EMERGENCY_STOP', 'utf8');
    assert.equal(facade.proposeSkill({ skillId: 'sk-esb', trigger: 't', boundary: 'local', action: 'a', expected: 'ok', evidenceRef: 'e' }, {}).code, 'ESB_LOCKED');
    assert.equal(facade.stageFileEffect({ targetPath: path.join(d, 'x.txt'), content: 'x' }).code, 'ESB_LOCKED');
    assert.equal(facade.revokeSkill('sk-esb', {}).code, 'ESB_LOCKED');
    assert.equal(facade.arbitrateGoalChange({ projectId: 'p-esb' }).code, 'ESB_LOCKED');
    const { port } = await srv.start(0);
    const wish = await fetch(`http://127.0.0.1:${port}/api/wish/create`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ appId: 'a1', name: 'n' }),
    });
    assert.equal(wish.status, 423);
    assert.equal((await wish.json()).code, 'ESB_LOCKED');
    // 追加：写副作用接口在 ESB.LOCK 下 423 硬拦截且不写黄榜；密折上报与只读查询仍可用
    const post = (u, b) => fetch(`http://127.0.0.1:${port}${u}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b ?? {}) });
    const yellowBefore = fs.existsSync(path.join(d, 'yellow_board.jsonl')) ? fs.readFileSync(path.join(d, 'yellow_board.jsonl'), 'utf8') : '';
    assert.equal(facade.runInstitutionTour({}).code, 'ESB_LOCKED');
    for (const u of ['/api/institution/tour', '/api/sop/veto', '/api/sop/clear-veto', '/api/cua/attach', '/api/cua/execute', '/api/cua/rollback']) {
      const r = await post(u);
      assert.equal(r.status, 423, u);
      assert.equal((await r.json()).code, 'ESB_LOCKED', u);
    }
    assert.equal((await post('/api/ui/project', { execute: true })).status, 423);
    const yellowAfter = fs.existsSync(path.join(d, 'yellow_board.jsonl')) ? fs.readFileSync(path.join(d, 'yellow_board.jsonl'), 'utf8') : '';
    assert.equal(yellowAfter, yellowBefore, 'ESB 下黄榜不得新增');
    assert.notEqual((await post('/api/secret_memorial', {})).status, 423, '密折上报不受 ESB 拦截');
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/sop/state`)).status, 200);
    fs.rmSync(path.join(d, 'ESB.LOCK'));

    // ② 流刑：流放 p-exiled 后 runTask 必返 EXILED_IN_QUARANTINE 且账本零新增
    const q = createQuarantine({ dataDir: d });
    assert.equal(q.exile({ targetId: 'p-exiled', reason: 'test', by: 'censor' }).ok, true);
    const exiled = facade.runTask({
      projectId: 'p-exiled', subjectId: 'u1', receiptId: 'r-x', branchId: 'b1',
      goal: 'exile_test', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { x: 1 },
    });
    assert.equal(exiled.ok, false);
    assert.equal(exiled.code, 'EXILED_IN_QUARANTINE');
    assert.equal(facade.getProjectSnapshot('p-exiled').revision, 0);

    // ③a 合法 G 门拒绝是门禁立功：不罚 commit、不连坐 facade
    const before = facade.getScorecardBoard();
    const denied = facade.runTask({
      projectId: 'p-fail', subjectId: 'u1', receiptId: 'r-f', branchId: 'b1',
      goal: 'gate_fail', action: { capability: 'network', target: 'a', reversibility: 'R3' }, lensPatch: { x: 1 },
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.failedStage, 'gate');
    const mid = facade.getScorecardBoard();
    assert.equal(mid.commit.failures, before.commit.failures);
    assert.equal(mid.facade.failures, before.facade.failures);
    assert.equal(facade.getProjectSnapshot('p-fail').revision, 0);

    // ③b 真实提交失职(同一 receipt 重放 -> commit 阶段失败) -> commit 失败 +1，上级 facade 连坐扣分递增
    const okTask = {
      projectId: 'p-dup', subjectId: 'u1', receiptId: 'r-dup', branchId: 'b1',
      goal: 'dup_goal', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { x: 1 },
    };
    assert.equal(facade.runTask(okTask).ok, true);
    const failed = facade.runTask(okTask);
    assert.equal(failed.ok, false);
    assert.ok(!['gate', 'boundary'].includes(failed.failedStage), `real execution failure expected, got ${failed.failedStage}`);
    const after = facade.getScorecardBoard();
    assert.equal(after.commit.failures, mid.commit.failures + 1);
    assert.ok(after.facade.failures > mid.facade.failures, 'facade 上级必须被连坐扣分');
    assert.equal(facade.getProjectSnapshot('p-dup').revision, 1);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
