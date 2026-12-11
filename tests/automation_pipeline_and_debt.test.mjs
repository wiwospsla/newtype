// tests/automation_pipeline_and_debt.test.mjs — 自动化流水线（ds_audit_cycle / release_gate）+ 旧账回归（inClosureHorizon / ab_loop 真实 pre·post）。全部夹具跑在 os.tmpdir()，不发真网。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAuditPayload, runDsAuditCycle, SHORT_ADVERSARIAL_QUESTIONS, readApiKey, parseArgs } from '../tools/ds_audit_cycle.mjs';
import { verifyExtractedRelease, RULE_DOCS, GATE_FILES, parseArgs as gateArgs } from '../tools/release_gate.mjs';
import { projectPurposePotential } from '../core/mental_simulator.mjs';
import { extractActionableBugs, runLoop, buildClaudeEnv, parseArgs as parseArgs2 } from '../tools/auto_audit_fix_loop.mjs';
import { recordDecisionA, runReviewB } from '../core/ab_loop.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `autopipe-${n}-`));
const lines = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8').split(/\r?\n/).length;

function fixtureRoot() {
  const d = mk('root');
  fs.writeFileSync(path.join(d, 'AUDITOR_CHARTER_V1.md'), 'CHARTER-ONLY-SYSTEM');
  fs.mkdirSync(path.join(d, 'core')); fs.writeFileSync(path.join(d, 'core', 'a.mjs'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(d, 'core', 'b.mjs'), 'export const b = 2;\n');
  return d;
}
const mockFetch = (calls, replies) => async (url, init) => {
  calls.push(JSON.parse(init.body));
  const text = replies[calls.length - 1] ?? 'x';
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: text } }] }), text: async () => text };
};

test('① buildAuditPayload：system 为空，user 只有第 1 条短问 + 全部源码；缺文件/空列表直接抛错', () => {
  const root = fixtureRoot();
  const p = buildAuditPayload(root, ['core/a.mjs', 'core/b.mjs']);
  assert.equal(p.system, '');
  assert.deepEqual(p.questions, SHORT_ADVERSARIAL_QUESTIONS);
  assert.ok(p.user.includes('export const a = 1;') && p.user.includes('export const b = 2;') && p.user.includes('FILE: core/a.mjs'));
  assert.throws(() => buildAuditPayload(root, ['core/nope.mjs']));
  assert.throws(() => buildAuditPayload(root, []), /没有指定/);
});

test('② runDsAuditCycle：reflect 三问——同会话无 system，依次发 3 条短问，两份文件落盘', async () => {
  const root = fixtureRoot(); const calls = [];
  const r = await runDsAuditCycle({ rootDir: root, files: ['core/a.mjs'], outDir: 'out', reflect: true, apiKey: 'k', fetchImpl: mockFetch(calls, ['A1', 'A2', 'A3']) });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].model, 'deepseek-chat');
  for (const c of calls) assert.ok(!c.messages.some((m) => m.role === 'system'), '不得传 system');
  assert.deepEqual(calls[0].messages.map((m) => m.role), ['user']);
  assert.ok(calls[0].messages[0].content.startsWith(SHORT_ADVERSARIAL_QUESTIONS[0]));
  assert.deepEqual(calls[1].messages.map((m) => m.role), ['user', 'assistant', 'user']);
  assert.equal(calls[1].messages.at(-1).content, SHORT_ADVERSARIAL_QUESTIONS[1]);
  assert.equal(calls[1].messages[1].content, 'A1');
  assert.equal(calls[2].messages.at(-1).content, SHORT_ADVERSARIAL_QUESTIONS[2]);
  assert.equal(calls[2].messages[3].content, 'A2');
  const audit = fs.readFileSync(r.auditFile, 'utf8');
  assert.ok(audit.includes('A1') && audit.includes('A2') && audit.includes(SHORT_ADVERSARIAL_QUESTIONS[1]));
  assert.equal(fs.readFileSync(r.reflectFile, 'utf8'), 'A3');
  assert.match(path.basename(r.auditFile), /^ds_cycle_audit_\d+\.md$/); assert.match(path.basename(r.reflectFile), /^ds_cycle_reflect_\d+\.md$/);
});

test('③ reflect=false 只发 2 问；无 Key 抛错不发网；HTTP 非 2xx 抛错', async () => {
  const root = fixtureRoot(); const calls = [];
  const r = await runDsAuditCycle({ rootDir: root, files: ['core/a.mjs'], reflect: false, apiKey: 'k', fetchImpl: mockFetch(calls, ['A', 'B']) });
  assert.equal(calls.length, 2); assert.equal(r.reflectFile, null);
  await assert.rejects(runDsAuditCycle({ rootDir: root, files: ['core/a.mjs'], apiKey: '', fetchImpl: mockFetch(calls, []) }), /DEEPSEEK_API_KEY/);
  assert.equal(calls.length, 2, '没 Key 不许发请求');
  const bad = async () => ({ ok: false, status: 401, text: async () => 'nope' });
  await assert.rejects(runDsAuditCycle({ rootDir: root, files: ['core/a.mjs'], apiKey: 'k', fetchImpl: bad }), /HTTP 401/);
});

test('④ readApiKey：环境变量优先，否则回退 yaml；都没有返回空串；parseArgs 默认 reflect 开', () => {
  const d = mk('cred'); const f = path.join(d, '.credentials.yaml');
  fs.writeFileSync(f, 'OTHER: a\nDEEPSEEK_API_KEY: "sk-yaml"\n');
  assert.equal(readApiKey({ DEEPSEEK_API_KEY: 'sk-env' }, f), 'sk-env');
  assert.equal(readApiKey({}, f), 'sk-yaml');
  assert.equal(readApiKey({}, path.join(d, 'none.yaml')), '');
  const a = parseArgs(['--files', 'a.mjs, b.mjs', '--out-dir', 'x']);
  assert.deepEqual(a.files, ['a.mjs', 'b.mjs']); assert.equal(a.outDir, 'x'); assert.equal(a.reflect, true);
  assert.equal(parseArgs(['--no-reflect']).reflect, false);
});

test('⑤ verifyExtractedRelease：缺任一规则 md / 为空必红，齐全必绿', () => {
  const d = mk('rel');
  assert.equal(verifyExtractedRelease(d).ok, false);
  for (const f of RULE_DOCS) fs.writeFileSync(path.join(d, f), '# rule');
  fs.writeFileSync(path.join(d, 'package.json'), '{}');
  assert.deepEqual(verifyExtractedRelease(d).missing.map((m) => m.file), GATE_FILES, '缺 BUGLOG/L0/L2 门禁文件必红');
  for (const f of GATE_FILES) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), 'x'); }
  assert.deepEqual(verifyExtractedRelease(d), { ok: true, missing: [] });
  for (const f of RULE_DOCS) {
    const bak = fs.readFileSync(path.join(d, f));
    fs.rmSync(path.join(d, f));
    const miss = verifyExtractedRelease(d);
    assert.equal(miss.ok, false); assert.deepEqual(miss.missing, [{ file: f, reason: 'MISSING' }]);
    fs.writeFileSync(path.join(d, f), '  \n');
    assert.equal(verifyExtractedRelease(d).missing[0].reason, 'EMPTY');
    fs.writeFileSync(path.join(d, f), bak);
  }
  assert.equal(verifyExtractedRelease(d).ok, true);
  const g = gateArgs(['--push', '--commit-msg', 'm', '--pub-dir', 'P', '--clean-dir', 'C']);
  assert.deepEqual([g.push, g.commitMsg, g.pubDir, g.cleanDir], [true, 'm', 'P', 'C']);
});

test('⑥ projectPurposePotential：inHorizon 保持直接可执行语义，新增 inClosureHorizon 表示闭包可达', () => {
  const r = projectPurposePotential({
    worldNodes: [{ id: 'A', pre: ['k'], post: ['x'] }, { id: 'B', pre: ['x'], post: ['goal'] }, { id: 'C', pre: ['zzz'], post: ['y'] }],
    knownFacts: ['k'], goalPosts: ['goal'],
  });
  const by = Object.fromEntries(r.nodes.map((n) => [n.id, n]));
  assert.equal(by.A.inHorizon, true); assert.equal(by.A.inClosureHorizon, true);
  assert.equal(by.B.inHorizon, false, 'B 的前置 x 要先跑 A 才有，不是直接可执行');
  assert.equal(by.B.inClosureHorizon, true, 'B 在前向闭包里能发火');
  assert.equal(by.C.inHorizon, false); assert.equal(by.C.inClosureHorizon, false);
});

test('⑦ ab_loop 晋升：带真实 pre/post 原样透传；缺失时 pre 由真实首步生成 entry:<step>，不再是 domain:ab_loop 占位', () => {
  const real = mk('real'); const bare = mk('bare');
  for (let i = 0; i < 3; i++) recordDecisionA(real, { bucket: 'b', chainId: 'c', success: true, combo: ['s1', 's2'], pre: ['has_messages'], post: ['http:2xx'] });
  for (let i = 0; i < 3; i++) recordDecisionA(bare, { bucket: 'b', chainId: 'c', success: true, combo: ['t1', 't2'] });
  const a = runReviewB(real, { force: true }).promoted[0]; const b = runReviewB(bare, { force: true }).promoted[0];
  assert.deepEqual(a.pre, ['has_messages']); assert.deepEqual(a.post, ['http:2xx']);
  assert.deepEqual(b.pre, ['entry:t1']); assert.ok(!JSON.stringify(b).includes('domain:ab_loop'));
  assert.ok(b.post.length === 1 && b.post[0].includes('t2'), 'post 绑定真实末步');
});

test('⑧ 体量与红线：proxy <1730、storage_runtime <=220、新工具零第三方依赖、proxy 带真实 pre/post', () => {
  assert.ok(lines('cage-app/proxy.mjs') < 1730, `proxy ${lines('cage-app/proxy.mjs')} 行`);
  assert.ok(lines('core/storage_runtime.mjs') <= 220);
  const proxy = fs.readFileSync(path.join(REPO, 'cage-app/proxy.mjs'), 'utf8');
  assert.ok(proxy.includes("pre: ['has_messages'") && proxy.includes("'http:2xx'"));
  for (const f of ['tools/ds_audit_cycle.mjs', 'tools/release_gate.mjs']) {
    const imports = [...fs.readFileSync(path.join(REPO, f), 'utf8').matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
    assert.ok(imports.every((i) => i.startsWith('node:')), `${f} 只准 node: 内置模块：${imports}`);
  }
});

test('⑩ release_gate 源码不含 shell:true / shell: process.platform；verifyExtractedRelease 缺 package.json 必红', () => {
  const src = fs.readFileSync(path.join(REPO, 'tools', 'release_gate.mjs'), 'utf8');
  assert.ok(!/shell:\s*true/.test(src) && !/shell:\s*process\.platform/.test(src), 'release_gate 不许走 shell');
  assert.ok(src.includes('--file=-'), 'git commit 必须经 stdin 传消息');
  const d = mk('gate');
  for (const f of RULE_DOCS) fs.writeFileSync(path.join(d, f), 'rule');
  const r = verifyExtractedRelease(d);
  assert.equal(r.ok, false);
  assert.ok(r.missing.some((m) => m.file === 'package.json' && m.reason === 'MISSING'));
  fs.writeFileSync(path.join(d, 'package.json'), '{}');
  for (const f of GATE_FILES) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), 'x'); }
  assert.equal(verifyExtractedRelease(d).ok, true);
});

test('⑪ ab_loop：decisionsBytes 增长即使行数不增也触发 STALE_SNAPSHOT', () => {
  const d = mk('abbytes');
  recordDecisionA(d, { bucket: 'b', chainId: 'c1', success: true });
  const first = runReviewB(d, { force: true });
  assert.ok(first.snapshot.decisionsBytes > 0);
  const snapFile = path.join(d, 'policy_snapshot.json');
  const snap = JSON.parse(fs.readFileSync(snapFile, 'utf8'));
  snap.rowCount = 999; // 行数窗口比不过，只能靠字节数
  fs.writeFileSync(snapFile, JSON.stringify(snap));
  fs.appendFileSync(path.join(d, 'decisions.jsonl'), JSON.stringify({ ts: new Date().toISOString(), bucket: 'b', chainId: 'c1', success: true, reward: 1 }) + '\n');
  const rev = runReviewB(d, { now: Date.now() + 3600 * 1000 });
  assert.ok(rev.signals.includes('STALE_SNAPSHOT'), `signals=${rev.signals}`);
});

test('⑫ mental_simulator：10 级前置链被截断时 unresolved 非空', async () => {
  const { derivePathsFromWorld } = await import('../core/mental_simulator.mjs');
  const worldNodes = Array.from({ length: 10 }, (_, i) => ({ id: `n${i}`, pre: i === 0 ? ['missing-root'] : [`f${i - 1}`], post: [`f${i}`], reliability: 0.9 }));
  const { paths } = derivePathsFromWorld({ worldNodes, goalPosts: ['f9'], knownFacts: [] });
  assert.ok(paths[0].steps.length <= 9);
  assert.ok(paths[0].unresolved.length > 0, '截断后不能静默丢前置');
});

import { parseReflectRules, applyReflectRules, REQUIRED_SECTIONS_PROMPT } from '../tools/ds_audit_cycle.mjs';

test('⑦ buildAuditPayload：无长提示词，user 简短明确含第 1 条测试员短问；3 条短问不预设立场', () => {
  const p = buildAuditPayload(fixtureRoot(), ['core/a.mjs']);
  assert.equal(p.system, '');
  assert.ok(p.user.includes('读全部代码，按功能和模块分类查出真实问题；正常评测结论与四段论挑刺（1.真实缺陷 2.隐藏前提 3.二阶后果 4.盲区）分开写'));
  assert.ok(p.user.includes('export const a = 1;'));
  assert.ok(p.user.split('\n\n')[0].length < 80, '问句部分必须是短句');
  assert.equal(SHORT_ADVERSARIAL_QUESTIONS.length, 3);
  for (const q of SHORT_ADVERSARIAL_QUESTIONS) assert.ok(q.length < 80 && !/必须|不得|严格/.test(q), q);
  assert.equal(REQUIRED_SECTIONS_PROMPT, SHORT_ADVERSARIAL_QUESTIONS[0]);
});

test('⑧ --apply-rules：解析自省两条规则并不重复地追加进两份铁则文件', () => {
  assert.equal(parseArgs(['--apply-rules']).applyRules, true);
  const root = fixtureRoot();
  fs.writeFileSync(path.join(root, 'PROGRAMMER_IRON_LAWS.md'), '1. old\n');
  const txt = '1. **给自己（审计官）**：规则甲必须遵守。\n2. **给开发者**：规则乙必须遵守。';
  assert.deepEqual(parseReflectRules(txt), { auditor: '规则甲必须遵守。', developer: '规则乙必须遵守。' });
  assert.deepEqual(applyReflectRules(root, txt), { auditor: true, developer: true });
  assert.deepEqual(applyReflectRules(root, txt), { auditor: false, developer: false });
  assert.match(fs.readFileSync(path.join(root, 'PROGRAMMER_IRON_LAWS.md'), 'utf8'), /2\. 规则乙必须遵守。/);
});

test('⑩ extractActionableBugs：精准提取未撤回 P1/P2，忽略已撤回/P3/疑点区，0 缺陷返回空数组', () => {
  const md = [
    '# 一、逐行评测', '## 覆盖账本', '| 模块 | 状态 |', '|---|---|', '| a.mjs | P1 误报 |',
    '## 缺陷表（仅收已运行确认项）',
    '### D1 — 真缺陷一', '- **影响**：P1。严重', '- **状态**：已运行确认。',
    '### D2 — 真缺陷二', '- **影响**：P2。', '- **状态**：静态确认。',
    '### D3 — 低级', '- **影响**：P3。', '- **状态**：已运行确认。',
    '### D4 — 撤回项', '- **影响**：P1。', '- **状态**：已撤回，不进缺陷表。',
    '## 疑点区', '### D9 — 疑点', '- **影响**：P1。', '- **状态**：已运行确认。',
    '## 伪造检查表', '| x | P1 |',
  ].join('\n');
  const bugs = extractActionableBugs(md);
  assert.deepEqual(bugs.map((b) => [b.id, b.severity]), [['D1', 'P1'], ['D2', 'P2']]);
  assert.ok(bugs[0].text.includes('真缺陷一'));
  assert.deepEqual(extractActionableBugs('## 缺陷表\n\n无\n## 疑点区\n'), []);
  assert.deepEqual(extractActionableBugs(''), []);
  assert.deepEqual(extractActionableBugs(null), []);
});

test('⑪ runLoop：dry-run 有缺陷不修；0 缺陷 converged；有缺陷则写任务文件→调 claude-local→跑 L1，全程注入 runner', () => {
  const root = fixtureRoot();
  const audit = '## 缺陷表\n### D1 — x\n- **影响**：P1。\n- **状态**：已运行确认。\n';
  const clean = '## 缺陷表\n\n无\n';
  const mkRunner = (audits, calls) => (cmd, args, o) => {
    calls.push([path.basename(cmd), ...args]);
    if (args[0] === 'tools/ds_audit_cycle.mjs') return { status: 0, stdout: `审计已落盘: data/a${calls.length}.md\n`, stderr: '' };
    return { status: 0, stdout: '', stderr: '', env: o?.env };
  };
  const calls1 = []; const log = () => {};
  const r1 = runLoop({ files: ['core/a.mjs'], maxRounds: 3, dryRun: true, release: false }, { runner: mkRunner([audit], calls1), log, readFile: () => audit });
  assert.equal(r1.converged, false); assert.equal(calls1.length, 1);
  const calls2 = []; let n = 0;
  const r2 = runLoop({ files: ['core/a.mjs'], maxRounds: 3, dryRun: false, release: false }, { runner: mkRunner([], calls2), log, readFile: () => (n++ === 0 ? clean : audit) });
  assert.equal(r2.converged, true); assert.equal(calls2.length, 1);
  assert.throws(() => runLoop({ files: [], maxRounds: 1 }, { runner: () => ({}), log }), /--files/);
  assert.deepEqual(parseArgs2(['--files', 'a,b', '--max-rounds', '2', '--dry-run', '--release', '--commit-msg', 'm']), { files: ['a', 'b'], maxRounds: 2, dryRun: true, release: true, commitMsg: 'm', followConsequences: false });
  assert.equal(parseArgs2(['--files', 'a', '--follow-consequences']).followConsequences, true);
  assert.ok(root);
});

test('⑫ buildClaudeEnv：同一 key 同时注入 AUTH_TOKEN/API_KEY，固定 BASE_URL 与 DISABLE_NONESSENTIAL_TRAFFIC，去引号换行', () => {
  const e = buildClaudeEnv('"sk-abc123"\r\n', { PATH: 'x', ANTHROPIC_AUTH_TOKEN: 'old' });
  assert.equal(e.LMUAI_API_KEY, 'sk-abc123');
  assert.equal(e.ANTHROPIC_AUTH_TOKEN, 'sk-abc123');
  assert.equal(e.ANTHROPIC_API_KEY, 'sk-abc123');
  assert.equal(e.ANTHROPIC_BASE_URL, 'http://127.0.0.1:18900');
  assert.equal(e.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1');
  assert.equal(e.PATH, 'x');
  assert.throws(() => buildClaudeEnv(' \n'), /LMUAI_API_KEY/);
});

test('⑨ --with-exoskeleton：parseArgs 识别；带外骨骼事实摘要时 system 仍为空，且默认不附', async () => {
  assert.equal(parseArgs(['--files', 'a.mjs', '--with-exoskeleton']).withExoskeleton, true);
  assert.equal(parseArgs(['--files', 'a.mjs']).withExoskeleton, false);
  const { buildExoskeletonContext } = await import('../tools/ds_audit_cycle.mjs');
  const ctx = await buildExoskeletonContext(REPO, ['core/cognitive_exoskeleton.mjs']);
  assert.match(ctx, /外骨骼参考/); assert.match(ctx, /被审文件相关 \d+ 条/);
  const p = buildAuditPayload(REPO, ['core/cognitive_exoskeleton.mjs'], { exoskeletonContext: ctx });
  assert.equal(p.system, ''); assert.ok(p.user.includes(ctx) && p.user.includes('===== FILE: core/cognitive_exoskeleton.mjs'));
  assert.ok(!buildAuditPayload(REPO, ['core/cognitive_exoskeleton.mjs']).user.includes('外骨骼参考'));
});

test('⑫ runLoop --follow-consequences：二阶后果进 roundSummary.secondOrderQueue，并把牵连文件并入下一轮审计目标；不带参数则不并入', () => {
  const audit = '## 缺陷表\n### D1 — x\n- **影响**：P1。\n- **状态**：已运行确认。\n'; const clean = '## 缺陷表\n\n无\n';
  const fiber = { attachPoint: ({ point }) => (point === 'core/a.mjs' ? { tactile: { secondOrderConsequences: [{ file: 'cage-app/x.mjs', hop: 1 }, { file: 'core/a.mjs', hop: 1 }], perspectiveHits: [] } } : { tactile: { secondOrderConsequences: [], perspectiveHits: [{ issue: 'h' }] } }) };
  const run = (follow) => { const audited = []; let n = 0;
    const runner = (cmd, args) => { if (args[0] === 'tools/ds_audit_cycle.mjs') { audited.push(args[2]); return { status: 0, stdout: `审计已落盘: data/a${audited.length}.md\n`, stderr: '' }; } return { status: 0, stdout: '', stderr: '' }; };
    const orig = process.env.LMUAI_API_KEY; process.env.LMUAI_API_KEY = 'k';
    try { const r = runLoop({ files: ['core/a.mjs'], maxRounds: 3, dryRun: true, release: false, followConsequences: follow }, { runner, log: () => {}, readFile: () => (n++ === 0 ? audit : clean), fiber }); return { r, audited }; } finally { if (orig === undefined) delete process.env.LMUAI_API_KEY; else process.env.LMUAI_API_KEY = orig; } };
  const on = run(true); assert.deepEqual(on.r.rounds[0].secondOrderQueue.map((q) => q.file), ['cage-app/x.mjs']); assert.deepEqual(on.r.rounds[0].followed, ['cage-app/x.mjs']);
  const off = run(false); assert.equal(off.r.rounds[0].secondOrderQueue[0].file, 'cage-app/x.mjs'); assert.equal(off.r.rounds[0].followed, undefined);
});
