// Batch 5F 反假绿硬验收：一句话意图编译器 compileNaturalIntent × 局部反连大目的 anchorLocalToPurpose（真实临时磁盘 + 真实子进程重启读回）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { compileNaturalIntent, anchorLocalToPurpose, runNeuralIntentGovernance, STANDARD_BOUNDARY } from '../cage-app/compute_space_plan.mjs';
import * as hub from '../cage-app/compute_space_hub.mjs';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (root, rel, body) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
const SENT = '帮我做个本地记账软件，数据不能丢';
const JARGON = /[XYZ]:\w+|H\s*=\s*B|premise|boundary|exception|acceptance|Residual/i;

test('F1 一句话记账需求：11 槽立体铺点 + explicit 引原文 + inferred 不升级 + unknown 为 null + ≤3 句人话追问', () => {
  const r = compileNaturalIntent(SENT);
  assert.equal(r.ok, true); assert.equal(r.status, 'CLARIFY');
  assert.deepEqual(r.slots.map((s) => s.key), [...STANDARD_BOUNDARY]);
  const by = (src) => r.slots.filter((s) => s.source === src);
  assert.ok(by('explicit').length >= 4);
  for (const s of by('explicit')) { assert.ok(s.evidence.length > 0); assert.ok(s.evidence.every((e) => SENT.includes(e)), `${s.key} 证据必须是原文子串`); assert.ok(SENT.includes(s.value)); }
  assert.ok(by('inferred').length >= 1);
  for (const s of by('inferred')) { assert.ok(s.evidence.every((e) => String(e).length > 4)); assert.equal(s.hard, false); assert.ok(!r.present.includes(s.key), '推断不得冒充已确认'); assert.ok(!r.rootIntent.hardConstraints.includes(s.value)); }
  for (const s of by('unknown')) { assert.equal(s.value, null); assert.deepEqual(s.evidence, []); }
  assert.deepEqual(r.rootIntent.hardConstraints, ['数据不能丢']);
  const B = [...STANDARD_BOUNDARY]; const P = by('explicit').map((s) => s.key);
  assert.deepEqual(r.present, B.filter((k) => P.includes(k))); assert.deepEqual([...r.holes].sort(), B.filter((k) => !P.includes(k)).sort());
  assert.ok(r.questions.length >= 1 && r.questions.length <= 3);
  for (const q of r.questions) assert.ok(!JARGON.test(q), `追问含黑话: ${q}`);
  assert.ok(r.questions.some((q) => /换设备|没有网络|撤销/.test(q)));
  const ext = compileNaturalIntent(SENT, { requiredBoundaryPoints: ['Z:privacy'] }); assert.ok(ext.baseline.includes('Z:privacy') && ext.holes.includes('Z:privacy'));
  const other = compileNaturalIntent('我想写个小游戏'); assert.notDeepEqual(other.slots.map((s) => s.value), r.slots.map((s) => s.value));
  assert.equal(hub.compileNaturalIntent, compileNaturalIntent); assert.equal(hub.anchorLocalToPurpose, anchorLocalToPurpose);
});

test('F2 矛盾硬约束：CONFLICT + 先问优先级 + 执行门禁 executor 0 次、业务目录零写入', () => {
  const s = '必须完全离线本地运行，同时实时云端多人同步';
  const r = compileNaturalIntent(s); assert.equal(r.status, 'CONFLICT'); assert.ok(r.conflicts.length > 0);
  assert.ok(s.includes(r.conflicts[0].a) && s.includes(r.conflicts[0].b)); assert.match(r.questions[0], /哪个更重要/); assert.ok(r.questions.length <= 3);
  const custom = compileNaturalIntent('只用红色，并且只用蓝色', { conflictPairs: [{ a: '只用红色', b: '只用蓝色', reason: '颜色互斥' }] }); assert.equal(custom.status, 'CONFLICT');
  const biz = tmp('5f_biz_'); let calls = 0; const executor = () => { calls++; fs.writeFileSync(path.join(biz, 'out.txt'), 'x'); return { actualEntities: [] }; };
  for (const arg of [{ userInput: s }, { intent: r }, { utterance: s }]) {
    const g = runNeuralIntentGovernance({ ...arg, goal: 'g', executor, verifier: () => ({ ok: true, evidence: 'e' }) });
    assert.equal(g.ok, false); assert.equal(g.blockedAt, 'L4_INTENT_CONFLICT'); assert.equal(g.toolCalls, 0); assert.ok(g.conflicts.length > 0);
  }
  assert.equal(calls, 0); assert.deepEqual(fs.readdirSync(biz), []);
  const ok = runNeuralIntentGovernance({ userInput: '做个本地记账软件', goal: 'g', executor, verifier: () => null }); assert.notEqual(ok.blockedAt, 'L4_INTENT_CONFLICT');
});

test('F3 按钮/函数/报错三类起点反连大目的；断边返回 UNANCHORED 且不伪造路径；rootDir 真实建边', () => {
  const root = compileNaturalIntent(SENT).rootIntent;
  const edges = [['ui.saveButton', 'addEntry'], ['addEntry', 'src/ledger.mjs'], ['src/ledger.mjs', root.id], ['ERR_WRITE_FAIL', 'src/store.mjs'], ['src/store.mjs', 'src/ledger.mjs']];
  const graph = { edges, constraints: { 'src/store.mjs': ['写盘必须原子'] } };
  for (const t of ['ui.saveButton', 'addEntry', 'ERR_WRITE_FAIL']) {
    const r = anchorLocalToPurpose({ localTarget: t, rootIntent: root, graph, persist: false });
    assert.ok(r.paths.length >= 1, t); for (const p of r.paths) { assert.equal(p[0], t); assert.equal(p.at(-1), root.id); for (let i = 0; i + 1 < p.length; i++) assert.ok(edges.some(([a, b]) => a === p[i] && b === p[i + 1]), '路径每一跳都必须是真实边'); }
    assert.ok(r.upstream.includes(root.id)); assert.ok(r.inheritedConstraints.includes('数据不能丢')); assert.equal(r.status, 'UNVERIFIED'); assert.equal(r.ok, false);
  }
  const mid = anchorLocalToPurpose({ localTarget: 'addEntry', rootIntent: root, graph, persist: false }); assert.deepEqual(mid.downstream, ['ui.saveButton']);
  assert.ok(anchorLocalToPurpose({ localTarget: 'ERR_WRITE_FAIL', rootIntent: root, graph, persist: false }).inheritedConstraints.includes('写盘必须原子'));
  const cut = { edges: edges.filter(([a, b]) => !(a === 'src/ledger.mjs' && b === root.id)) };
  for (const t of ['ui.saveButton', 'addEntry', 'ERR_WRITE_FAIL', '根本不存在的节点']) { const r = anchorLocalToPurpose({ localTarget: t, rootIntent: root, graph: cut, persist: false, verifier: () => ({ ok: true, evidence: ['x'] }), change: { localTestPassed: true } }); assert.equal(r.status, 'UNANCHORED'); assert.equal(r.ok, false); assert.deepEqual(r.paths, []); }
  const proj = tmp('5f_proj_'); put(proj, 'src/ledger.mjs', 'export function addEntry(e) { return e; }\n'); put(proj, 'src/app.mjs', "import { addEntry } from './ledger.mjs';\nexport const run = () => addEntry(1);\n");
  const auto = anchorLocalToPurpose({ rootDir: proj, localTarget: 'addEntry', rootIntent: root, persist: false });
  assert.deepEqual(auto.paths, [['addEntry', 'src/ledger.mjs', 'src/app.mjs', root.id]]); assert.ok(auto.downstream.includes('src/app.mjs') === false && auto.upstream.includes('src/app.mjs'));
  // F3b：孤立废弃文件（无人引用、非入口）不得自动直连根目的
  put(proj, 'src/orphan_dead.mjs', 'export function deadCode() { return 0; }\n');
  for (const t of ['src/orphan_dead.mjs', 'deadCode']) { const o = anchorLocalToPurpose({ rootDir: proj, localTarget: t, rootIntent: root, persist: false, verifier: () => ({ ok: true, evidence: ['x'] }), change: { localTestPassed: true } }); assert.equal(o.status, 'UNANCHORED', t); assert.equal(o.ok, false); assert.deepEqual(o.paths, []); }
  const bound = anchorLocalToPurpose({ rootDir: proj, rootAnchors: ['src/orphan_dead.mjs'], localTarget: 'src/orphan_dead.mjs', rootIntent: root, persist: false }); assert.deepEqual(bound.paths, [['src/orphan_dead.mjs', root.id]], '显式声明的锚点才可连根');
  assert.deepEqual(auto.paths, anchorLocalToPurpose({ rootDir: proj, localTarget: 'addEntry', rootIntent: root, persist: false }).paths, '入口 app.mjs 仍连根');
});

// ── F4/F5 共用：真实项目 + 真实子进程「重启读回」验证器 ──
const GOOD = "import fs from 'node:fs';\nexport function save(f, d) { fs.writeFileSync(f, JSON.stringify(d)); }\nexport function load(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return []; } }\n";
const BAD = "const mem = [];\nexport function save(f, d) { mem.push(d); }\nexport function load(f) { return []; }\n";
function setup() {
  const proj = tmp('5f_p_'); const dataDir = tmp('5f_d_'); const store = path.join(proj, 'src/store.mjs'); put(proj, 'src/store.mjs', GOOD);
  const url = pathToFileURL(store).href; const dbf = path.join(proj, 'ledger.json'); const entries = [{ id: 1, amount: 5 }, { id: 2, amount: 9 }];
  const run = (code) => execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  const saveRun = (data) => run(`import { save } from ${JSON.stringify(url)}; save(${JSON.stringify(dbf)}, ${JSON.stringify(data)});`);
  const loadRun = () => run(`import { load } from ${JSON.stringify(url)}; process.stdout.write(JSON.stringify(load(${JSON.stringify(dbf)})));`);
  const same = (a, b) => JSON.stringify(JSON.parse(a)) === JSON.stringify(b);
  // 每个缺口各自的真实实证：GAP_PERSIST=重启读回；GAP_UNDO=真撤销（回写少一条后全新进程读回）。evidenceByGap 逐项绑定
  const proofs = { GAP_PERSIST: () => { fs.rmSync(dbf, { force: true }); saveRun(entries); const b = loadRun(); return { ok: same(b, entries), proof: `restart-readback:${b}` }; },
    GAP_UNDO: () => { fs.rmSync(dbf, { force: true }); saveRun(entries); saveRun(entries.slice(0, 1)); const b = loadRun(); return { ok: same(b, entries.slice(0, 1)), proof: `undo-readback:${b}` }; } };
  const verifierFor = (resolves, claimed = resolves) => () => {
    const evidenceByGap = {}; for (const g of resolves) evidenceByGap[g] = proofs[g]();
    const ok = resolves.every((g) => evidenceByGap[g].ok);
    return { ok, evidence: resolves.map((g) => evidenceByGap[g].proof), evidenceByGap, resolves: ok ? claimed : undefined };
  };
  const rootIntent = { ...compileNaturalIntent(SENT).rootIntent, gaps: ['GAP_PERSIST', 'GAP_UNDO'] };
  const edges = [['ui.saveButton', 'src/store.mjs'], ['src/store.mjs', rootIntent.id]];
  const call = (extra) => anchorLocalToPurpose({ rootDir: proj, dataDir, localTarget: 'ui.saveButton', rootIntent, graph: { edges }, change: { localTestPassed: true, summary: 'move save button left' }, ...extra });
  return { proj, dataDir, store, verifierFor, call, state: () => JSON.parse(fs.readFileSync(path.join(dataDir, 'purpose_anchor_state.json'), 'utf8')) };
}

test('F4 目的门：局部单测绿但重启丢数据 → BLOCKED，已通过 v1 毫发无损；无验证器 → UNVERIFIED', () => {
  const w = setup();
  const v1 = w.call({ verifier: w.verifierFor(['GAP_UNDO']) }); assert.equal(v1.status, 'PASS'); assert.equal(v1.committedVersion, 'v1');
  const snap = JSON.stringify(w.state().roots[v1.paths[0].at(-1)] ?? w.state().roots); const v1rec = JSON.stringify(w.state().roots[Object.keys(w.state().roots)[0]].versions[0]);
  fs.writeFileSync(w.store, BAD); // 故意破坏真实持久化
  const b = w.call({ verifier: w.verifierFor(['GAP_PERSIST']) });
  assert.equal(b.status, 'BLOCKED'); assert.equal(b.ok, false); assert.equal(b.checks.find((c) => c.name === 'local_test').ok, true); assert.equal(b.checks.find((c) => c.name === 'root_verifier').ok, false);
  const after = w.state(); const st = after.roots[Object.keys(after.roots)[0]];
  assert.equal(st.versions.length, 1); assert.equal(JSON.stringify(st.versions[0]), v1rec); assert.equal(b.committedVersion, 'v1');
  assert.ok(b.invalidated.length >= 1 && st.evidence.every((e) => e.valid === false), '旧证据必须失效');
  assert.ok(b.residualAfter.length > v1.residualAfter.length, '失效后根级缺口回升，不能留着旧绿');
  const u = w.call({}); assert.equal(u.status, 'UNVERIFIED'); assert.equal(u.ok, false);
  assert.equal(w.call({ verifier: () => ({ ok: true, evidence: [] }) }).status, 'UNVERIFIED');
  assert.equal(w.call({ verifier: () => { throw new Error('boom'); } }).status, 'BLOCKED');
  assert.equal(w.call({ verifier: w.verifierFor(['GAP_PERSIST']), change: { localTestPassed: false } }).status, 'BLOCKED');
  assert.equal(w.state().roots[Object.keys(w.state().roots)[0]].versions.length, 1); assert.ok(snap.length > 0);
});

test('F5 真修复持久化 → 重启读回通过 → v1→v2、Residual 真实下降；相同输入重跑幂等', () => {
  const w = setup();
  const v1 = w.call({ verifier: w.verifierFor(['GAP_UNDO']) }); assert.equal(v1.status, 'PASS');
  fs.writeFileSync(w.store, BAD); assert.equal(w.call({ verifier: w.verifierFor(['GAP_PERSIST']) }).status, 'BLOCKED');
  fs.writeFileSync(w.store, GOOD); // 真修复
  const fix = w.call({ verifier: w.verifierFor(['GAP_PERSIST']) });
  assert.equal(fix.status, 'PASS'); assert.equal(fix.ok, true); assert.equal(fix.committedVersion, 'v2');
  assert.deepEqual(fix.residualBefore.sort(), ['GAP_PERSIST', 'GAP_UNDO']); assert.ok(fix.residualAfter.length < fix.residualBefore.length); assert.ok(!fix.residualAfter.includes('GAP_PERSIST'));
  assert.match(fix.humanSummary, /✅/);
  const again = w.call({ verifier: w.verifierFor(['GAP_PERSIST']) });
  assert.equal(again.status, 'PASS'); assert.deepEqual(again.residualAfter, fix.residualAfter); assert.equal(again.committedVersion, 'v2');
  const st = w.state(); const root = st.roots[Object.keys(st.roots)[0]]; assert.deepEqual(root.versions.map((v) => v.version), ['v1', 'v2']);
  assert.equal(root.evidence.filter((e) => e.valid && e.resolves.includes('GAP_PERSIST')).length, 1, '同一修复不重复记账');
  const dry = w.call({ verifier: w.verifierFor(['GAP_PERSIST']), persist: false }); assert.equal(dry.status, 'PASS'); assert.equal(JSON.stringify(w.state()), JSON.stringify(st), 'persist:false 不得写盘');
  fs.writeFileSync(path.join(w.dataDir, 'purpose_anchor_state.json'), '{bad'); assert.equal(w.call({ verifier: w.verifierFor(['GAP_PERSIST']) }).status, 'BLOCKED');
});

test('F4b 未验证变更(UNVERIFIED)也必须失效受影响旧证据并重算 Residual，不残留旧绿，版本不前进', () => {
  const w = setup();
  const v1 = w.call({ verifier: w.verifierFor(['GAP_UNDO']) }); assert.equal(v1.status, 'PASS'); assert.equal(v1.committedVersion, 'v1'); assert.ok(!v1.residualAfter.includes('GAP_UNDO'));
  for (const extra of [{}, { verifier: () => ({ ok: true, evidence: [] }) }]) {
    const w2 = setup(); w2.call({ verifier: w2.verifierFor(['GAP_UNDO']) });
    const u = w2.call(extra); assert.equal(u.status, 'UNVERIFIED'); assert.equal(u.ok, false);
    assert.ok(u.invalidated.length > 0); assert.ok(u.residualAfter.includes('GAP_UNDO'), '旧证据消掉的缺口必须重新浮出'); assert.equal(u.committedVersion, 'v1');
    const root = w2.state().roots[Object.keys(w2.state().roots)[0]]; assert.equal(root.versions.length, 1); assert.ok(root.evidence.every((e) => e.valid === false));
  }
  const noChange = anchorLocalToPurpose({ rootDir: w.proj, dataDir: w.dataDir, localTarget: 'ui.saveButton', rootIntent: { ...compileNaturalIntent(SENT).rootIntent, gaps: ['GAP_PERSIST', 'GAP_UNDO'] }, graph: { edges: [['ui.saveButton', 'src/store.mjs'], ['src/store.mjs', compileNaturalIntent(SENT).rootIntent.id]] } });
  assert.equal(noChange.status, 'UNVERIFIED'); assert.deepEqual(noChange.invalidated, [], '没有真实变更时不动旧证据');
});

test('F5b resolves 必须逐项有对应实证：只有 GAP_PERSIST 证据却顺带核销 GAP_UNDO → UNDO 被拒并保留在 Residual', () => {
  const w = setup();
  const sneaky = w.call({ verifier: w.verifierFor(['GAP_PERSIST'], ['GAP_PERSIST', 'GAP_UNDO']) });
  assert.equal(sneaky.status, 'PASS'); assert.ok(!sneaky.residualAfter.includes('GAP_PERSIST')); assert.ok(sneaky.residualAfter.includes('GAP_UNDO'));
  assert.deepEqual(sneaky.rejectedResolves, ['GAP_UNDO']);
  const mismatch = w.call({ verifier: () => ({ ok: true, evidence: ['restart-readback:x'], evidenceByGap: { GAP_UNDO: { ok: true, proof: 'p' } }, resolves: ['GAP_PERSIST'] }), change: { localTestPassed: true, summary: 'gapId 错配' } });
  assert.ok(mismatch.rejectedResolves.includes('GAP_PERSIST'), 'gapId 错配必拒');
  const bare = w.call({ verifier: () => ({ ok: true, evidence: ['restart-readback:x'], resolves: ['GAP_UNDO'] }), change: { localTestPassed: true, summary: '无逐项证据' } });
  assert.deepEqual(bare.rejectedResolves, ['GAP_UNDO']); assert.ok(bare.residualAfter.includes('GAP_UNDO'));
  const objEv = w.call({ verifier: () => ({ ok: true, evidence: [{ gapId: 'GAP_UNDO', ok: true, proof: 'undo ok' }], resolves: ['GAP_UNDO'] }), change: { localTestPassed: true, summary: '对象证据' } });
  assert.deepEqual(objEv.rejectedResolves, []); assert.ok(!objEv.residualAfter.includes('GAP_UNDO'));
  // 裸字符串（否定语义 / 子串误匹配）绝不能核销 GAP_UNDO
  for (const [str, summary] of [['GAP_UNDO 未验证', '否定语义字符串'], ['GAP_UNDO_EXTRA passed', '子串误匹配字符串']]) {
    const r = w.call({ verifier: () => ({ ok: true, evidence: [str], resolves: ['GAP_UNDO'] }), change: { localTestPassed: true, summary } });
    assert.deepEqual(r.rejectedResolves, ['GAP_UNDO'], summary); assert.ok(r.residualAfter.includes('GAP_UNDO'), summary);
  }
  // 对象证据缺 ok:true 或 proof 为空也必拒
  for (const e of [{ gapId: 'GAP_UNDO', proof: 'undo ok' }, { gapId: 'GAP_UNDO', ok: true, proof: '  ' }, { gapId: 'GAP_UNDO_EXTRA', ok: true, proof: 'p' }, { gapId: 'GAP_UNDO', ok: true, proof: false }, { ok: true, proof: {} }]) {
    const r = w.call({ verifier: () => ({ ok: true, evidence: [e], resolves: ['GAP_UNDO'] }), change: { localTestPassed: true, summary: '残缺对象证据' } });
    assert.deepEqual(r.rejectedResolves, ['GAP_UNDO'], JSON.stringify(e)); assert.ok(r.residualAfter.includes('GAP_UNDO'));
  }
});
