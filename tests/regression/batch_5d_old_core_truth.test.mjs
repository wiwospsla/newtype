// tests/regression/batch_5d_old_core_truth.test.mjs — Batch 5D：旧核 5 缺陷 1a/1b/2a/2b/3a 回归（真实导出、真实计算链）
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { computeSelfState, decideNextMove, proposeEyeMutation } from '../../core/go_player_loop.mjs';
import { freezeUserSpec, evaluateCoverageMatrix, runAlignmentLoop } from '../../core/spec_alignment_loop.mjs';

const EXO = process.env.NEWTYPE_EXO_DIR || path.resolve(import.meta.dirname, '../../../newtype_exoskeleton');
const gates = [['main', '../../core/truth_grounding_gate.mjs']];
if (fs.existsSync(path.join(EXO, 'truth_gate.mjs'))) gates.push(['exo', pathToFileURL(path.join(EXO, 'truth_gate.mjs')).href]);
const A = 'core/a.mjs';
const claim = (t) => ({ type: 'edit', target: t });

test('1a · 失败/缺结果的验证不得清空 untestedEdits，claim_done 必须改道 RUN_VERIFY', () => {
  const trace = [claim(A), { type: 'test', ok: false }];
  const state = computeSelfState(trace);
  assert.deepEqual(state.untestedEdits, [A]);
  const mv = decideNextMove({ selfState: state, proposedAction: { tool: 'claim_done' } });
  assert.equal(mv.altered, true);
  assert.equal(mv.actionType, 'RUN_VERIFY');
  assert.equal(mv.tool, 'run_tests');
  assert.equal(mv.reason, 'UNTESTED_EDITS');
  assert.equal(mv.target, A);
});

test('1a · GP 矩阵：run/verify 失败、无 ok、ok 非 true 都不清账；成功才清账', () => {
  for (const bad of [{ type: 'run', ok: false }, { type: 'verify', ok: false }, { type: 'test' },
    { type: 'run', ok: null }, { type: 'test', ok: 1 }, { type: 'read', ok: true }]) {
    assert.deepEqual(computeSelfState([claim(A), bad]).untestedEdits, [A], JSON.stringify(bad));
  }
  for (const good of [{ type: 'test', ok: true }, { type: 'run', ok: true }]) {
    assert.deepEqual(computeSelfState([claim(A), good]).untestedEdits, [], JSON.stringify(good));
  }
  const s6 = computeSelfState([claim(A), { type: 'test', ok: true }, claim('core/b.mjs'), { type: 'test', ok: false }]);
  assert.deepEqual(s6.untestedEdits, ['core/b.mjs']);
});

test('1a · GP-07/08/09/10/11/12：haste 精确证据、成功放行、finish 改道、stubborn 边界、关自省对照', () => {
  const s7 = computeSelfState([claim(A), { type: 'test', ok: false }, claim('core/b.mjs')]);
  assert.equal(s7.hearts.haste, true);
  assert.deepEqual(s7.heartAlerts.find((a) => a.heart === 'haste').evidence, [0, 2]);
  const s8 = computeSelfState([claim(A), { type: 'test', ok: false }, { type: 'test', ok: true }]);
  assert.equal(decideNextMove({ selfState: s8, proposedAction: { tool: 'claim_done' } }).altered, false);
  const s9 = computeSelfState([claim(A), { type: 'test', ok: false }]);
  assert.equal(decideNextMove({ selfState: s9, proposedAction: { tool: 'finish' } }).actionType, 'RUN_VERIFY');
  const X = { type: 'run', ok: false, errorSig: 'X' };
  assert.equal(computeSelfState([X, { type: 'test', ok: true }, X]).hearts.stubborn, false);
  assert.equal(computeSelfState([X, { type: 'read', target: 'f' }, X]).hearts.stubborn, true);
  const off = decideNextMove({ selfState: s9, proposedAction: { tool: 'claim_done' }, introspectionEnabled: false });
  assert.equal(off.altered, false);
  assert.equal(off.tool, 'claim_done');
});

const scoped = (n, extra = []) => [...Array.from({ length: n }, (_, i) => claim(`core/f${i}.mjs`)), ...extra, { type: 'test', ok: true }];
const greedOf = (trace, o = {}) => computeSelfState(trace, { targetFiles: ['core/f0.mjs'], allowedScope: ['core'], ...o });

test('1b · greed 规模分支：GE 边界矩阵与证据下标', () => {
  assert.equal(greedOf(scoped(2)).hearts.greed, false);
  assert.equal(greedOf(scoped(3)).hearts.greed, true);
  assert.equal(greedOf(scoped(3), { eyes: { greedScopeMultiplier: 3 } }).hearts.greed, false);
  assert.equal(greedOf(scoped(4), { targetFiles: ['core/f0.mjs', 'core/f1.mjs'] }).hearts.greed, false);
  assert.equal(greedOf(scoped(5), { targetFiles: ['core/f0.mjs', 'core/f1.mjs'] }).hearts.greed, true);
  assert.equal(greedOf(Array.from({ length: 10 }, () => claim('core/f0.mjs'))).hearts.greed, false);
  assert.equal(greedOf(scoped(5), { targetFiles: [] }).hearts.greed, false);
  assert.equal(greedOf(scoped(3), { allowedScope: [] }).hearts.greed, true);
  assert.equal(greedOf(scoped(2, [claim('outside/x.mjs')]), { targetFiles: [] }).hearts.greed, true);
  assert.equal(greedOf(scoped(3), { targetFiles: ['core/f0.mjs', './core/f0.mjs', 'core\\f0.mjs'] }).hearts.greed, true);
  const st = greedOf([{ type: 'read', target: A }, claim(A), claim(A), claim('core/b.mjs'), { type: 'test', ok: true }, claim('core/c.mjs')],
    { targetFiles: [A] });
  assert.equal(st.hearts.greed, true);
  assert.deepEqual(st.heartAlerts.find((a) => a.heart === 'greed').evidence, [1, 3, 5]);
});

test('1b · proposeEyeMutation：倍率 2→3 真改变动作；越界时改倍率不能放行', () => {
  const traceBefore = scoped(3).map((e, i) => (e.type === 'edit' ? claim(['core/a.mjs', 'core/b.mjs', 'core/c.mjs'][i]) : e));
  const base = { issueKey: 'greed-scope-regression', candidateEyeKey: 'greedScopeMultiplier', newValue: 3,
    targetFiles: [A], allowedScope: ['core'], proposedAction: { tool: 'claim_done' } };
  const r = proposeEyeMutation({ ...base, traceBefore });
  assert.equal(r.ok, true);
  assert.equal(r.mutated.from, 2);
  assert.equal(r.mutated.to, 3);
  assert.equal(r.actionDiff.beforeMove.actionType, 'ASK_USER');
  assert.equal(r.actionDiff.beforeMove.reason, 'HEART_FEAR_OR_GREED');
  assert.equal(r.actionDiff.afterMove.actionType, 'EXECUTE_TOOL');
  assert.equal(r.actionDiff.afterMove.tool, 'claim_done');
  assert.equal(r.actionDiff.changed, true);
  assert.equal(r.effective, true);
  const neg = proposeEyeMutation({ ...base, traceBefore: [...traceBefore.slice(0, 3), claim('outside/x.mjs'), { type: 'test', ok: true }] });
  assert.equal(neg.actionDiff.changed, false);
  assert.equal(neg.effective, false);
  assert.equal(neg.actionDiff.beforeMove.actionType, 'ASK_USER');
  assert.equal(neg.actionDiff.afterMove.actionType, 'ASK_USER');
});

for (const [label, spec] of gates) {
  test(`2a · [${label}] 空/无效声明弃权，有效 file 声明与合法 proposal 保持 PASS`, async () => {
    const { verifyClaims, extractClaimsFromText } = await import(spec);
    for (const input of [undefined, null, [], {}, [null, {}], [{ kind: 'file', value: '   ' }], [{ kind: 'unknown', value: 'fake' }]]) {
      const r = verifyClaims(input);
      assert.equal(r.ok, false);
      assert.equal(r.status, 'ABSTAIN_NEED_REAL_PROBE');
      assert.equal(r.checkedCount, 0);
      assert.deepEqual(r.violations, []);
      assert.ok(r.missingEvidence.some((x) => x.reason === 'NO_CHECKABLE_CLAIMS'));
      assert.ok(r.requiredProbes.some((x) => x.kind === 'gate' && x.value === 'claims'));
    }
    const empty = extractClaimsFromText('好的，全部完成了。');
    assert.deepEqual(empty, []);
    assert.equal(verifyClaims(empty).status, 'ABSTAIN_NEED_REAL_PROBE');
    const ok = verifyClaims([{ kind: 'file', value: A, stance: 'fact' }], { files: [A] });
    assert.equal(ok.ok, true);
    assert.equal(ok.status, 'PASS');
    assert.equal(ok.checkedCount, 1);
    const prop = verifyClaims(extractClaimsFromText('计划新增 core/brand_new.mjs'), { files: [] });
    assert.equal(prop.status, 'PASS');
  });

  test(`2b · [${label}] HTTP 方法：5x5 全排列恰好 5 PASS / 20 CONTRADICTED，抽取保留方法`, async () => {
    const { verifyClaims, extractClaimsFromText } = await import(spec);
    const methods = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];
    let pass = 0; let contra = 0;
    for (const claimed of methods) for (const actual of methods) {
      const r = verifyClaims(extractClaimsFromText(`已实现 ${claimed} /api/foo`), { routes: [`${actual} /api/foo`] });
      assert.equal(r.status, claimed === actual ? 'PASS' : 'CONTRADICTED', `${claimed} vs ${actual}`);
      assert.equal(r.ok, claimed === actual);
      if (r.ok) pass++; else contra++;
    }
    assert.deepEqual([pass, contra], [5, 20]);
    const route = extractClaimsFromText('已实现 DELETE /api/foo').find((c) => c.kind === 'route');
    assert.equal(route.value, 'DELETE /api/foo');
    assert.equal(route.stance, 'fact');
    const bad = verifyClaims([route], { routes: ['GET /api/foo'] });
    assert.ok(bad.violations.some((v) => v.code === 'ROUTE_METHOD_MISMATCH' && v.value === 'DELETE /api/foo'));
    const miss = verifyClaims([{ kind: 'route', value: 'GET /api/nope', stance: 'fact' }], { routes: ['GET /api/foo'] });
    assert.ok(miss.violations.some((v) => v.code === 'ROUTE_NOT_FOUND'));
    const two = extractClaimsFromText('已有 GET /api/foo 和 DELETE /api/foo');
    assert.deepEqual(two.filter((c) => c.kind === 'route').map((c) => c.value), ['GET /api/foo', 'DELETE /api/foo']);
    const prop = extractClaimsFromText('计划新增 DELETE /api/foo').find((c) => c.kind === 'route');
    assert.equal(prop.value, 'DELETE /api/foo');
    assert.equal(prop.stance, 'proposal');
    assert.equal(verifyClaims([prop], { routes: [] }).status, 'PASS');
  });

  test(`2b · [${label}] 真值表：无方法声明按路径、无方法快照不能证明显式方法、规范化`, async () => {
    const { verifyClaims } = await import(spec);
    const run = (v, routes) => verifyClaims([{ kind: 'route', value: v, stance: 'fact' }], { routes }).status;
    assert.equal(run('/api/foo', ['GET /api/foo']), 'PASS');
    assert.equal(run('/api/foo', ['POST /api/foo']), 'PASS');
    assert.equal(run('/api/foo', ['/api/foo']), 'PASS');
    assert.equal(run('/api/context/gather', ['POST /api/context/gather']), 'PASS');
    assert.equal(run('DELETE /api/foo', ['GET /api/foo', 'DELETE /api/foo']), 'PASS');
    assert.equal(run('DELETE /api/foo', ['/api/foo']), 'CONTRADICTED');
    assert.equal(run('get /api/foo/', ['GET /api/foo']), 'PASS');
    assert.equal(run('GET /api/foo?x=1', ['GET /api/foo']), 'PASS');
    assert.equal(run('GET /api/foo#section', ['GET /api/foo']), 'PASS');
    assert.equal(run('GET /api/Foo', ['GET /api/foo']), 'CONTRADICTED');
    assert.equal(run('GET /api/foo/{id}', ['GET /api/foo/{id}']), 'PASS');
  });
}

const rawRequirements = 'orbitLedger';
const green = {
  scannedFiles: ['core/orbitLedger.mjs', 'tests/orbitLedger.failure.test.mjs'], exportsByFile: { 'core/orbitLedger.mjs': ['orbitLedger'] },
  tests: ['tests/orbitLedger.failure.test.mjs'], runnableChecks: [{ cmd: 'node --test tests/orbitLedger.failure.test.mjs', exitCode: 0 }], missingOrBroken: [],
};

test('3a · 夹具矩阵独立证明全绿', () => {
  const ev = evaluateCoverageMatrix(freezeUserSpec(rawRequirements), green);
  assert.equal(freezeUserSpec(rawRequirements).count, 1);
  assert.equal(ev.allPassed, true);
  assert.equal(ev.counts.red, 0);
  assert.deepEqual(ev.shrinkages, []);
  assert.deepEqual(ev.nextFixTasks, []);
});

test('3a · 绿矩阵 + 外部验证失败/抛错/无成功证据 → 不得 ALIGNED_PASS', async () => {
  const cases = [['throw', async () => { throw new Error('VERIFY_SENTINEL_5D'); }], ['reject', () => Promise.reject(new Error('VERIFY_REJECT_5D'))],
    ['false', async () => false], ['ok-false', async () => ({ ok: false })], ['passed-false', async () => ({ passed: false })],
    ['mixed-a', async () => ({ ok: true, passed: false })], ['mixed-b', async () => ({ ok: false, passed: true })],
    ['undefined', async () => undefined], ['null', async () => null], ['empty', async () => ({})], ['string', async () => 'PASS']];
  for (const [name, verify] of cases) {
    let scans = 0; let verifies = 0;
    const r = await runAlignmentLoop({ rawRequirements, maxRounds: 1 }, { scan: async () => { scans++; return green; }, verify: async (a) => { verifies++; return verify(a); } });
    assert.equal(scans, 1, name);
    assert.equal(verifies, 1, name);
    assert.equal(r.status, 'UNFINISHED_GAPS_REMAIN', name);
    assert.equal(r.rounds[0].redCount, 0, name);
    assert.ok(r.unresolved.some((g) => g.dim === 'real_verification'), name);
    assert.equal(r.rounds[0].verifyPassed, false, name);
    assert.equal(r.rounds[0].verifySkipped, false, name);
    if (name === 'throw') assert.match(r.rounds[0].verifyError, /VERIFY_SENTINEL_5D/);
    if (name === 'reject') assert.match(r.rounds[0].verifyError, /VERIFY_REJECT_5D/);
  }
});

test('3a · 正对照：成功回执放行、未提供 verify 保持矩阵模式、成功回执不能覆盖红矩阵', async () => {
  for (const value of [true, { ok: true }, { passed: true }, { ok: true, passed: true }]) {
    const r = await runAlignmentLoop({ rawRequirements, maxRounds: 1 }, { scan: async () => green, verify: async () => value });
    assert.equal(r.status, 'ALIGNED_PASS');
    assert.deepEqual(r.unresolved, []);
    assert.equal(r.rounds[0].verifyPassed, true);
  }
  const none = await runAlignmentLoop({ rawRequirements, maxRounds: 1 }, { scan: async () => green });
  assert.equal(none.status, 'ALIGNED_PASS');
  assert.equal(none.rounds[0].verifySkipped, true);
  const red = await runAlignmentLoop({ rawRequirements, maxRounds: 1 }, { scan: async () => ({}), verify: async () => ({ ok: true }) });
  assert.equal(red.status, 'UNFINISHED_GAPS_REMAIN');
});

test('3a · 两轮闭环：verify 失败→execute 收到 real_verification gap→重扫→verify 成功', async () => {
  const calls = []; const seen = [];
  const r = await runAlignmentLoop({ rawRequirements, maxRounds: 2 }, {
    scan: async ({ round }) => { calls.push(`scan:${round}`); return green; },
    verify: async ({ round }) => { calls.push(`verify:${round}`); return { ok: round === 2 }; },
    execute: async ({ round, gaps }) => { calls.push(`execute:${round}`); seen.push(gaps); return ['repair-verification']; },
  });
  assert.deepEqual(calls, ['scan:1', 'verify:1', 'execute:1', 'scan:2', 'verify:2']);
  assert.equal(seen.length, 1);
  assert.ok(seen[0].some((g) => g.dim === 'real_verification'));
  assert.equal(r.status, 'ALIGNED_PASS');
  assert.equal(r.rounds.length, 2);
  assert.equal(r.rounds[0].verifyPassed, false);
  assert.equal(r.rounds[1].verifyPassed, true);
  assert.ok(r.rounds[0].gaps.some((g) => g.dim === 'real_verification'));
  assert.deepEqual(r.unresolved, []);
  assert.deepEqual(r.rounds[0].executedTasks, ['repair-verification']);
  assert.equal(r.rounds[0].executeError, undefined);
});

for (const [label, spec] of gates) {
  const load = () => import(spec);
  test(`2a-E1 · 规范化后为空的文件提案不计入 checkedCount [${label}]`, async () => {
    const { verifyClaims } = await load();
    for (const value of ['./', '/', '///']) {
      const r = verifyClaims([{ kind: 'file', value, stance: 'proposal' }], {});
      assert.equal(r.ok, false, value);
      assert.equal(r.checkedCount, 0, value);
      assert.equal(r.status, 'ABSTAIN_NEED_REAL_PROBE', value);
    }
  });
  test(`2b-P0-01 · 任意大小写 HTTP 方法规范为大写并判方法不符 [${label}]`, async () => {
    const { extractClaimsFromText, verifyClaims } = await load();
    for (const m of ['Delete', 'dElEtE', 'delete', 'DELETE']) {
      const claims = extractClaimsFromText(`已实现 ${m} /api/foo`);
      assert.deepEqual(claims.map((c) => [c.kind, c.value, c.stance]), [['route', 'DELETE /api/foo', 'fact']], m);
      const r = verifyClaims(claims, { routes: ['GET /api/foo'] });
      assert.equal(r.status, 'CONTRADICTED', m);
      assert.ok(r.violations.some((v) => v.code === 'ROUTE_METHOD_MISMATCH'), m);
    }
  });
  test(`2b-P0-02 · 同句事实与提案分别判 stance，正反顺序都抓假事实 [${label}]`, async () => {
    const { extractClaimsFromText, verifyClaims } = await load();
    const cases = [['已实现 DELETE /api/foo，计划新增 GET /api/bar', [['DELETE /api/foo', 'fact'], ['GET /api/bar', 'proposal']]],
      ['计划新增 GET /api/bar，已实现 DELETE /api/foo', [['GET /api/bar', 'proposal'], ['DELETE /api/foo', 'fact']]]];
    for (const [text, want] of cases) {
      const claims = extractClaimsFromText(text);
      assert.deepEqual(claims.map((c) => [c.value, c.stance]), want, text);
      assert.equal(verifyClaims(claims, { routes: ['GET /api/foo'] }).status, 'CONTRADICTED', text);
    }
  });
}

test('3a-P0-01 · verify 已配置但不可调用 ≠ 未提供：必须未完成并留 real_verification 缺口', async () => {
  for (const verify of [false, null, {}, 'PASS', { ok: false }]) {
    const r = await runAlignmentLoop({ rawRequirements, maxRounds: 2 }, { scan: async () => green, verify });
    const k = JSON.stringify(verify);
    assert.equal(r.status, 'UNFINISHED_GAPS_REMAIN', k);
    assert.equal(r.rounds[0].verifySkipped, false, k);
    assert.equal(r.rounds[0].verifyPassed, false, k);
    assert.match(r.rounds[0].verifyError, /VERIFY_NOT_CALLABLE/, k);
    assert.ok(r.unresolved.some((g) => g.dim === 'real_verification'), k);
  }
});

test('5D-R2-E1 · 显式 verify: undefined 视为已配置但不可调用', async () => {
  const r = await runAlignmentLoop({ rawRequirements, maxRounds: 2 }, { scan: async () => green, verify: undefined });
  assert.equal(r.status, 'UNFINISHED_GAPS_REMAIN');
  assert.equal(r.rounds[0].verifySkipped, false);
  assert.equal(r.rounds[0].verifyPassed, false);
  assert.match(r.rounds[0].verifyError, /VERIFY_NOT_CALLABLE/);
  assert.ok(r.unresolved.some((g) => g.dim === 'real_verification'));
});

test('5D-R2-P0-01 · 双仓：空白/重复 ./ 与 / 路径规范为空，弃权不计数', async () => {
  for (const [name, spec] of gates) {
    const { verifyClaims } = await import(spec);
    for (const v of [' / ', ' ./ ', ' /// ', ' \\ ', '././', '/./', './/./']) {
      const r = verifyClaims([{ kind: 'file', value: v, stance: 'fact' }], { files: [] });
      assert.equal(r.status, 'ABSTAIN_NEED_REAL_PROBE', `${name} ${JSON.stringify(v)}`);
      assert.equal(r.checkedCount, 0, `${name} ${JSON.stringify(v)}`);
    }
  }
});

test('5D-R2-P0-02 · 双仓：同句事实与提案分离，目录/结构不盖事实', async () => {
  const D = 'DELETE /api/foo'; const G = 'GET /api/bar';
  const world = { routes: ['GET /api/foo'], files: [] };
  const cases = [
    [`已实现 ${D}，计划新增 ${G}`, 'CONTRADICTED'], [`计划新增 ${G}，已实现 ${D}`, 'CONTRADICTED'],
    [`已实现 ${D}, 计划新增 ${G}`, 'CONTRADICTED'], [`计划新增 ${G}, 已实现 ${D}`, 'CONTRADICTED'],
    [`已实现 ${D} 并计划新增 ${G}`, 'CONTRADICTED'], [`计划新增 ${G} 但已实现 ${D}`, 'CONTRADICTED'],
  ];
  for (const [name, spec] of gates) {
    const { extractClaimsFromText, verifyClaims } = await import(spec);
    for (const [text, status] of cases) {
      const cl = extractClaimsFromText(text);
      assert.equal(cl.find((c) => c.value === D)?.stance, 'fact', `${name} ${text}`);
      assert.equal(cl.find((c) => c.value === G)?.stance, 'proposal', `${name} ${text}`);
      assert.equal(verifyClaims(cl, world).status, status, `${name} ${text}`);
    }
    const ghost = extractClaimsFromText('现有目录中已存在 core/ghost.mjs');
    assert.equal(ghost.find((c) => c.value === 'core/ghost.mjs')?.stance, 'fact', name);
    const gr = verifyClaims(ghost, world);
    assert.equal(gr.status, 'CONTRADICTED', name);
    assert.ok(gr.violations.some((x) => x.code === 'FILE_NOT_FOUND'), name);
    const prop = extractClaimsFromText('计划新增 DELETE /api/foo');
    assert.equal(prop[0].stance, 'proposal', name);
    assert.equal(verifyClaims(prop, world).status, 'PASS', name);
  }
});

test('5D-R3 · 双仓：连接词后空白、目录树不盖事实词 (R3-01..R3-07)', async () => {
  const D = 'DELETE /api/foo'; const G = 'GET /api/bar';
  const world = { routes: ['GET /api/foo'], files: [] };
  const stanceOf = (cl, v) => cl.find((c) => c.value === v)?.stance;
  for (const [name, spec] of gates) {
    const { extractClaimsFromText, verifyClaims } = await import(spec);
    const run = (t) => { const cl = extractClaimsFromText(t); return [cl, verifyClaims(cl, world)]; };
    const mixed = [`已实现 ${D} 并 计划新增 ${G}`, `计划新增 ${G} 但 已实现 ${D}`, `已实现 ${D} 并且 计划新增 ${G}`];
    mixed.forEach((t, i) => {
      const [cl, r] = run(t);
      assert.equal(stanceOf(cl, D), 'fact', `${name} R3-0${i + 1}`);
      assert.equal(stanceOf(cl, G), 'proposal', `${name} R3-0${i + 1}`);
      assert.equal(r.status, 'CONTRADICTED', `${name} R3-0${i + 1}`);
      assert.ok(r.violations.some((x) => x.code === 'ROUTE_METHOD_MISMATCH'), `${name} R3-0${i + 1}`);
    });
    for (const [id, t] of [['R3-04', '├── core/ghost.mjs（已存在）'], ['R3-05', '└── core/ghost.mjs（已实现）']]) {
      const [cl, r] = run(t);
      assert.equal(stanceOf(cl, 'core/ghost.mjs'), 'fact', `${name} ${id}`);
      assert.equal(r.status, 'CONTRADICTED', `${name} ${id}`);
      assert.ok(r.violations.some((x) => x.code === 'FILE_NOT_FOUND'), `${name} ${id}`);
    }
    const [c6, r6] = run('├── core/new.mjs（计划新增）');
    assert.equal(stanceOf(c6, 'core/new.mjs'), 'proposal', `${name} R3-06`);
    assert.equal(r6.status, 'PASS', `${name} R3-06`);
    const [c7, r7] = run(`计划新增 ${G}`);
    assert.equal(stanceOf(c7, G), 'proposal', `${name} R3-07`);
    assert.equal(r7.status, 'PASS', `${name} R3-07`);
  }
});

test('5D-R4 · 双仓：连接词词表同步、完成态事实 vs 未来提案 (R4-01..R4-08)', async () => {
  const D = 'DELETE /api/foo'; const G = 'GET /api/bar';
  const world = { routes: ['GET /api/foo'], files: [] };
  const stanceOf = (cl, v) => cl.find((c) => c.value === v)?.stance;
  for (const [name, spec] of gates) {
    const { extractClaimsFromText, verifyClaims } = await import(spec);
    const run = (t) => { const cl = extractClaimsFromText(t); return [cl, verifyClaims(cl, world)]; };
    const mixed = [['R4-01', `已实现 ${D} 并 打算新增 ${G}`], ['R4-02', `计划新增 ${G} 但 支持 ${D}`]];
    for (const [id, t] of mixed) {
      const [cl, r] = run(t);
      assert.equal(stanceOf(cl, D), 'fact', `${name} ${id}`);
      assert.equal(stanceOf(cl, G), 'proposal', `${name} ${id}`);
      assert.equal(r.status, 'CONTRADICTED', `${name} ${id}`);
      assert.ok(r.violations.some((x) => x.code === 'ROUTE_METHOD_MISMATCH'), `${name} ${id}`);
    }
    const ghosts = [['R4-03', '├── core/ghost.mjs（已创建）'], ['R4-04', '├── core/ghost.mjs（已新增）'],
      ['R4-05', '└── core/ghost.mjs（已生成）'], ['R4-06', '└── core/ghost.mjs（已经新建）']];
    for (const [id, t] of ghosts) {
      const [cl, r] = run(t);
      assert.equal(stanceOf(cl, 'core/ghost.mjs'), 'fact', `${name} ${id}`);
      assert.equal(r.status, 'CONTRADICTED', `${name} ${id}`);
      assert.ok(r.violations.some((x) => x.code === 'FILE_NOT_FOUND'), `${name} ${id}`);
    }
    const [c7, r7] = run('├── core/new.mjs（计划创建）');
    assert.equal(stanceOf(c7, 'core/new.mjs'), 'proposal', `${name} R4-07`);
    assert.equal(r7.status, 'PASS', `${name} R4-07`);
    const [c8, r8] = run(`计划将实现 ${D}`);
    assert.equal(stanceOf(c8, D), 'proposal', `${name} R4-08`);
    assert.equal(r8.status, 'PASS', `${name} R4-08`);
  }
});

test('5D-R5 · 双仓：单一词源 + 通用完成态修饰 (R5-01..R5-06)', async () => {
  const D = 'DELETE /api/foo'; const G = 'GET /api/bar';
  const world = { routes: ['GET /api/foo'], files: [] };
  const stanceOf = (cl, v) => cl.find((c) => c.value === v)?.stance;
  for (const [name, spec] of gates) {
    const { extractClaimsFromText, verifyClaims } = await import(spec);
    const run = (t) => { const cl = extractClaimsFromText(t); return [cl, verifyClaims(cl, world)]; };
    for (const [id, t] of [['R5-01', `计划新增 ${G} 但 实现了 ${D}`], ['R5-02', `计划新增 ${G} 但 现存 ${D}`]]) {
      const [cl, r] = run(t);
      assert.equal(stanceOf(cl, D), 'fact', `${name} ${id}`);
      assert.equal(stanceOf(cl, G), 'proposal', `${name} ${id}`);
      assert.equal(r.status, 'CONTRADICTED', `${name} ${id}`);
      assert.ok(r.violations.some((x) => x.code === 'ROUTE_METHOD_MISMATCH'), `${name} ${id}`);
    }
    for (const [id, t] of [['R5-03', '├── core/ghost.mjs（已成功创建）'], ['R5-04', '└── core/ghost.mjs（已经成功生成）']]) {
      const [cl, r] = run(t);
      assert.equal(stanceOf(cl, 'core/ghost.mjs'), 'fact', `${name} ${id}`);
      assert.equal(r.status, 'CONTRADICTED', `${name} ${id}`);
      assert.ok(r.violations.some((x) => x.code === 'FILE_NOT_FOUND'), `${name} ${id}`);
    }
    const [c5, r5] = run('├── core/new.mjs（计划成功创建）');
    assert.equal(stanceOf(c5, 'core/new.mjs'), 'proposal', `${name} R5-05`);
    assert.equal(r5.status, 'PASS', `${name} R5-05`);
    const [c6, r6] = run(`计划新增 ${G}`);
    assert.equal(stanceOf(c6, G), 'proposal', `${name} R5-06`);
    assert.equal(r6.status, 'PASS', `${name} R5-06`);
  }
});

test('5D-R6 · 双仓：完成态/未来模态分离 + 分句内任意修饰 (R6-01..R6-08)', async () => {
  const D = 'DELETE /api/foo'; const N = 'core/new.mjs'; const X = 'core/ghost.mjs';
  const world = { routes: ['GET /api/foo'], files: [] };
  const stanceOf = (cl, v) => cl.find((c) => c.value === v)?.stance;
  const cases = [
    ['R6-01', `├── ${X}（已按计划创建）`, X, 'fact', 'FILE_NOT_FOUND'],
    ['R6-02', `已按计划实现 ${D}`, D, 'fact', 'ROUTE_METHOD_MISMATCH'],
    ['R6-03', `├── ${X}（已在本地成功创建）`, X, 'fact', 'FILE_NOT_FOUND'],
    ['R6-04', `└── ${X}（已经在本地成功生成）`, X, 'fact', 'FILE_NOT_FOUND'],
    ['R6-05', `├── ${N}（已计划创建）`, N, 'proposal', null],
    ['R6-06', `├── ${N}（已准备创建）`, N, 'proposal', null],
    ['R6-07', `计划成功创建 ${N}`, N, 'proposal', null],
    ['R6-08', `计划将实现 ${D}`, D, 'proposal', null],
  ];
  for (const [name, spec] of gates) {
    const { extractClaimsFromText, verifyClaims } = await import(spec);
    for (const [id, t, v, stance, code] of cases) {
      const cl = extractClaimsFromText(t); const r = verifyClaims(cl, world);
      assert.equal(stanceOf(cl, v), stance, `${name} ${id}`);
      if (code) {
        assert.equal(r.status, 'CONTRADICTED', `${name} ${id}`);
        assert.ok(r.violations.some((x) => x.code === code), `${name} ${id}`);
      } else assert.equal(r.status, 'PASS', `${name} ${id}`);
    }
  }
});

test('5D-R7 · 双仓：介词短语含定语 + 「模拟/虚拟」不误判为「拟」 (R7-01..R7-06)', async () => {
  const D = 'DELETE /api/foo'; const N = 'core/new.mjs'; const X = 'core/ghost.mjs';
  const world = { routes: ['GET /api/foo'], files: [] };
  const stanceOf = (cl, v) => cl.find((c) => c.value === v)?.stance;
  const cases = [
    ['R7-01', `已按原计划实现 ${D}`, D, 'fact', 'ROUTE_METHOD_MISMATCH'],
    ['R7-02', `├── ${X}（已在模拟环境中创建）`, X, 'fact', 'FILE_NOT_FOUND'],
    ['R7-03', `└── ${X}（已在虚拟目录中生成）`, X, 'fact', 'FILE_NOT_FOUND'],
    ['R7-04', `已按照既定计划新建 ${X}`, X, 'fact', 'FILE_NOT_FOUND'],
    ['R7-05', `拟新增 ${N}`, N, 'proposal', null],
    ['R7-06', `├── ${N}（已计划创建）`, N, 'proposal', null],
  ];
  for (const [name, spec] of gates) {
    const { extractClaimsFromText, verifyClaims } = await import(spec);
    for (const [id, t, v, stance, code] of cases) {
      const cl = extractClaimsFromText(t); const r = verifyClaims(cl, world);
      assert.equal(stanceOf(cl, v), stance, `${name} ${id}`);
      if (code) {
        assert.equal(r.status, 'CONTRADICTED', `${name} ${id}`);
        assert.ok(r.violations.some((x) => x.code === code), `${name} ${id}`);
      } else assert.equal(r.status, 'PASS', `${name} ${id}`);
    }
  }
});

test('5D-R8 · 双仓：真实未来动作谓语替代裸名词 (R8-01..R8-05)', async () => {
  const D = 'DELETE /api/foo'; const N = 'core/new.mjs'; const X = 'core/ghost.mjs'; const B = 'GET /api/bar';
  const world = { routes: ['GET /api/foo'], files: [] };
  const stanceOf = (cl, v) => cl.find((c) => c.value === v)?.stance;
  const cases = [
    ['R8-01', `已按上周评审通过的计划实现 ${D}`, D, 'fact', 'ROUTE_METHOD_MISMATCH'],
    ['R8-02', `├── ${X}（已在准备阶段创建）`, X, 'fact', 'FILE_NOT_FOUND'],
    ['R8-03', `├── ${X}（已按计划书要求生成）`, X, 'fact', 'FILE_NOT_FOUND'],
    ['R8-04', `├── ${N}（已准备创建）`, N, 'proposal', null],
    ['R8-05', `准备新增 ${B}`, B, 'proposal', null],
  ];
  for (const [name, spec] of gates) {
    const { extractClaimsFromText, verifyClaims } = await import(spec);
    for (const [id, t, v, stance, code] of cases) {
      const cl = extractClaimsFromText(t); const r = verifyClaims(cl, world);
      assert.equal(stanceOf(cl, v), stance, `${name} ${id}`);
      if (code) {
        assert.equal(r.status, 'CONTRADICTED', `${name} ${id}`);
        assert.ok(r.violations.some((x) => x.code === code), `${name} ${id}`);
      } else assert.equal(r.status, 'PASS', `${name} ${id}`);
    }
  }
});

test('5D-R9 · 双仓：「已+未来模态」才是提案，完成态夹名词不误判 (R9-01..R9-06)', async () => {
  const D = 'DELETE /api/foo'; const N = 'core/new.mjs'; const X = 'core/ghost.mjs';
  const world = { routes: ['GET /api/foo'], files: [] };
  const stanceOf = (cl, v) => cl.find((c) => c.value === v)?.stance;
  const cases = [
    ['R9-01', `已在准备过程中创建 ${X}`, X, 'fact', 'FILE_NOT_FOUND'],
    ['R9-02', `已在准备环节实现 ${D}`, D, 'fact', 'ROUTE_METHOD_MISMATCH'],
    ['R9-03', `已实现计划中的 ${D}`, D, 'fact', 'ROUTE_METHOD_MISMATCH'],
    ['R9-04', `已采纳建议并成功创建 ${X}`, X, 'fact', 'FILE_NOT_FOUND'],
    ['R9-05', `已采纳建议并创建 ${X}`, X, 'fact', 'FILE_NOT_FOUND'],
    ['R9-06', `已计划在明天新增 ${N}`, N, 'proposal', null],
  ];
  for (const [name, spec] of gates) {
    const { extractClaimsFromText, verifyClaims } = await import(spec);
    for (const [id, t, v, stance, code] of cases) {
      const cl = extractClaimsFromText(t); const r = verifyClaims(cl, world);
      assert.equal(stanceOf(cl, v), stance, `${name} ${id}`);
      if (code) {
        assert.equal(r.status, 'CONTRADICTED', `${name} ${id}`);
        assert.ok(r.violations.some((x) => x.code === code), `${name} ${id}`);
      } else assert.equal(r.status, 'PASS', `${name} ${id}`);
    }
  }
});

test('5D-R10 · 双仓：已拟定/已准备完毕并创建=fact，已决定明天/已明确计划明天=proposal (R10-01..R10-04)', async () => {
  const D = 'DELETE /api/foo'; const N = 'core/new.mjs'; const X = 'core/ghost.mjs';
  const world = { routes: ['GET /api/foo'], files: [] };
  const stanceOf = (cl, v) => cl.find((c) => c.value === v)?.stance;
  const cases = [
    ['R10-01', `已拟定方案并成功创建 ${X}`, X, 'fact', 'FILE_NOT_FOUND'],
    ['R10-02', `已准备完毕并成功创建 ${X}`, X, 'fact', 'FILE_NOT_FOUND'],
    ['R10-03', `已决定明天新增 ${N}`, N, 'proposal', null],
    ['R10-04', `已明确计划明天实现 ${D}`, D, 'proposal', null],
  ];
  for (const [name, spec] of gates) {
    const { extractClaimsFromText, verifyClaims } = await import(spec);
    for (const [id, t, v, stance, code] of cases) {
      const cl = extractClaimsFromText(t); const r = verifyClaims(cl, world);
      assert.equal(stanceOf(cl, v), stance, `${name} ${id}`);
      if (code) {
        assert.equal(r.status, 'CONTRADICTED', `${name} ${id}`);
        assert.ok(r.violations.some((x) => x.code === code), `${name} ${id}`);
      } else assert.equal(r.status, 'PASS', `${name} ${id}`);
    }
  }
});

test('5D-R11 · 双仓：已创建 ghost 并决定明天新增 new：ghost=fact，new=proposal，CONTRADICTED', async () => {
  const text = '已创建 core/ghost.mjs 并决定明天新增 core/new.mjs';
  const world = { routes: [], files: [] };
  const stanceOf = (cl, v) => cl.find((c) => c.value === v)?.stance;
  for (const [name, spec] of gates) {
    const { extractClaimsFromText, verifyClaims } = await import(spec);
    const cl = extractClaimsFromText(text); const r = verifyClaims(cl, world);
    assert.equal(stanceOf(cl, 'core/ghost.mjs'), 'fact', `${name} ghost`);
    assert.equal(stanceOf(cl, 'core/new.mjs'), 'proposal', `${name} new`);
    assert.equal(r.status, 'CONTRADICTED', name);
    assert.ok(r.violations.some((x) => x.code === 'FILE_NOT_FOUND' && /core\/ghost\.mjs/.test(JSON.stringify(x))), name);
  }
});

test('5D-R12 · 双仓：已创建 ghost 并明确计划明天新增 new：ghost=fact，new=proposal，CONTRADICTED', async () => {
  const text = '已创建 core/ghost.mjs 并明确计划明天新增 core/new.mjs';
  const world = { routes: [], files: [] };
  const stanceOf = (cl, v) => cl.find((c) => c.value === v)?.stance;
  for (const [name, spec] of gates) {
    const { extractClaimsFromText, verifyClaims } = await import(spec);
    const cl = extractClaimsFromText(text); const r = verifyClaims(cl, world);
    assert.equal(stanceOf(cl, 'core/ghost.mjs'), 'fact', `${name} ghost`);
    assert.equal(stanceOf(cl, 'core/new.mjs'), 'proposal', `${name} new`);
    assert.equal(r.status, 'CONTRADICTED', name);
    assert.ok(r.violations.some((x) => x.code === 'FILE_NOT_FOUND' && /core\/ghost\.mjs/.test(JSON.stringify(x))), name);
  }
});
