// tests/lossless_extractor.test.mjs — 无损结构提取 + 显式剩余 r + 主体双向自定位（全部夹具跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { distillTraceWithEquivalenceGate, SLOTS, createExtractorStore, loadExtractorStore, saveExtractorStore, captureRawSpans, expandSpan, extractLessonStructure, localizeSubject, extractorSnapshot } from '../core/lossless_extractor.mjs';
import { feedRunOutcomeToAtlas } from '../tools/act_guard.mjs';
import { handleMcpMessage } from '../tools/mcp_server.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `lossless-${n}-`));
const rm = (...ds) => () => ds.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
const call = (dataDir, name, args) => JSON.parse(handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { dataDir }).result.content[0].text);
const sha = (t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex');
/** 混合 CRLF / LF / 空行 / 中文 / 无结尾换行的完整多行日志：8 个物理行 */
const LOG = 'TAP version 13\r\n# Subtest: atomic write\nnot ok 1 - rename 失败 ✖\r\n\r\n  error: EPERM rename\n  expected: true\r\n  actual: false\n1..1';
const FULL = { context: 'node --test atomic', expectation: 'tests_green', reality: 'not ok 1', delta: '期望绿实际红', rootCause: 'EPERM rename 目标被占用', lesson: '先写 tmp 再 rename' };
const ERR_NO_ID = { ok: false, error: 'DANGLING_SPAN_REF' };

test('① 核心 <=245 行、零相对 import、常量冻结；world_facade 没被碰', () => {
  const s = src('core/lossless_extractor.mjs');
  assert.ok(s.split(/\r?\n/).length <= 245, `${s.split(/\r?\n/).length} 行`);
  assert.ok(!/from\s+['"]\./.test(s) && !/import\(/.test(s), '零相对 import');
  assert.ok(!/node:child_process|node:http|node:net/.test(s), '纯核不碰进程/网络');
  assert.ok(Object.isFrozen(SLOTS));
  assert.deepEqual([...SLOTS], ['context', 'expectation', 'reality', 'delta', 'rootCause', 'lesson']);
  assert.equal(src('core/world_facade.mjs').split('\n').length, 212, 'world_facade.mjs 行数应保持 212');
  assert.deepEqual(createExtractorStore(), { version: 1, spans: {}, lessons: {} });
});

test('② 封存 0 字节失真 + 100% 原样还原；空文本拒收；不存在 spanId 返回 SPAN_NOT_FOUND', () => {
  const s = createExtractorStore();
  const cap = captureRawSpans(s, LOG, { sourceRef: 'run:t', maxLinesPerSpan: 3 });
  assert.deepEqual([cap.ok, cap.totalLines, cap.spanCount], [true, 8, 3]);
  assert.equal(new Set(cap.spanIds).size, 3);
  const back = cap.spanIds.map((id) => expandSpan(s, id));
  assert.ok(back.every((r) => r.ok && r.intact === true && r.sourceRef === 'run:t' && r.origin === 'physical_test'));
  assert.deepEqual(back.map((r) => r.lineRange), [[1, 3], [4, 6], [7, 8]]);
  assert.ok(Buffer.from(back.map((r) => r.fullText).join(''), 'utf8').equals(Buffer.from(LOG, 'utf8')), '顺序拼回 = 原文 0 字节差');
  assert.ok(cap.spanIds.every((id) => s.spans[id].sha256 === sha(s.spans[id].fullText)));
  const one = captureRawSpans(createExtractorStore(), LOG); // 默认每 span 30 行 → 1 个
  assert.equal(one.spanCount, 1);
  const s2 = createExtractorStore(); const ids2 = captureRawSpans(s2, 'a\nb\n').spanIds;
  assert.equal(ids2.map((id) => expandSpan(s2, id).fullText).join(''), 'a\nb\n', '结尾换行不丢');
  const again = captureRawSpans(s, LOG, { sourceRef: 'run:t', maxLinesPerSpan: 3 });
  assert.deepEqual(again.spanIds, cap.spanIds, '同源同文 spanId 稳定');
  assert.equal(Object.keys(s.spans).length, 3, '重复封存不重复入库');
  const n = Object.keys(s.spans).length;
  for (const bad of ['', '   \n\t', null, undefined, 42]) assert.deepEqual(captureRawSpans(s, bad), { ok: false, error: 'EMPTY_RAW_TEXT' });
  assert.equal(Object.keys(s.spans).length, n, '空文本拒收不入库');
  for (const id of ['sp_nope', '__proto__', 'toString', '', undefined]) assert.deepEqual(expandSpan(s, id), { ok: false, error: 'SPAN_NOT_FOUND' });
  assert.deepEqual(expandSpan(null, 'x'), { ok: false, error: 'SPAN_NOT_FOUND' });
  s.spans[cap.spanIds[0]].fullText += 'x';
  assert.equal(expandSpan(s, cap.spanIds[0]).intact, false, '盘上原文被篡改要被 sha256 揭穿');
});

test('③ 教训结构：悬空 spanIds 拒收；缺 rootCause 显式剩余；6 槽位齐全 ratio=1；pattern/trap 区分与效率分', () => {
  const s = createExtractorStore();
  const cap = captureRawSpans(s, LOG, { sourceRef: 'run:y' }); // 8 行 1 个 span
  const [sid] = cap.spanIds;
  for (const spanIds of [['sp_ghost'], [], undefined, [sid, 'sp_ghost']]) assert.deepEqual(extractLessonStructure(s, { id: 'x', spanIds, ...FULL }), { ok: false, error: 'DANGLING_SPAN_REF' });
  assert.deepEqual(extractLessonStructure(s, { id: 'x', spanIds: ['__proto__'], ...FULL }), { ok: false, error: 'DANGLING_SPAN_REF' });
  assert.deepEqual(Object.keys(s.lessons), [], '悬空引用拒收后不入库');
  assert.deepEqual(extractLessonStructure(s, { id: '', spanIds: [sid], ...FULL }), { ok: false, error: 'MISSING_LESSON_ID' });
  assert.deepEqual(extractLessonStructure(s, { id: 'x', spanIds: [sid], polarity: 'weird', ...FULL }), { ok: false, error: 'BAD_POLARITY' });

  const miss = extractLessonStructure(s, { id: 'les:miss', spanIds: [sid], ...FULL, rootCause: '' });
  assert.equal(miss.ok, true);
  assert.equal(miss.lesson.residual.hasResidual, true);
  assert.deepEqual(miss.lesson.residual.missingSlots, ['rootCause']);
  assert.deepEqual(miss.lesson.residual.uncoveredSpanIds, []);
  assert.equal(miss.lesson.residual.completenessRatio, 0.833, '5/6 槽位');
  assert.equal(miss.lesson.slots.rootCause, '', '缺的槽位留空，绝不瞎编补全');
  const blank = extractLessonStructure(s, { id: 'les:blank', spanIds: [sid], ...FULL, lesson: '   ' });
  assert.ok(blank.lesson.residual.missingSlots.includes('lesson'), '纯空白也算缺');

  const full = extractLessonStructure(s, { id: 'les:full', spanIds: [sid, sid], ...FULL });
  assert.deepEqual(full.lesson.spanIds, [sid], 'spanIds 去重');
  assert.equal(full.lesson.residual.completenessRatio, 1);
  assert.deepEqual([full.lesson.residual.hasResidual, full.lesson.residual.missingSlots, full.lesson.residual.uncoveredSpanIds], [false, [], []]);
  assert.deepEqual(Object.keys(full.lesson.slots), [...SLOTS]);

  const p = extractLessonStructure(s, { id: 'les:p', spanIds: [sid], ...FULL, polarity: 'pattern', reuseCount: 4, coveredDomains: 2 });
  const t = extractLessonStructure(s, { id: 'les:t', spanIds: [sid], ...FULL, polarity: 'trap' });
  assert.deepEqual(p.lesson.efficiency, { value: 1, kind: 'pattern', use: 'PROMOTE_AND_REUSE' }, '(4×2)/8 行');
  assert.deepEqual(t.lesson.efficiency, { value: 0.125, kind: 'trap', use: 'ISOLATE_AND_DISCOVER_NEW_GOAL' }, '(1×1)/8 行');
  assert.ok(p.lesson.efficiency.value > t.lesson.efficiency.value);

  const s2 = createExtractorStore(); // 3 个 span 同源：只引第 1 个 → 另外 2 个是显式剩余
  const ids = captureRawSpans(s2, LOG, { sourceRef: 'run:z', maxLinesPerSpan: 3 }).spanIds;
  const part = extractLessonStructure(s2, { id: 'les:part', spanIds: [ids[0]], ...FULL });
  assert.deepEqual(part.lesson.residual.uncoveredSpanIds.sort(), [ids[1], ids[2]].sort());
  assert.equal(part.lesson.residual.hasResidual, true);
  assert.equal(part.lesson.residual.completenessRatio, 0.333, '槽位全 × 覆盖 1/3');
  assert.equal(extractorSnapshot(s2).residualLessonIds[0], 'les:part');
});
/** 6 槽位都含同一段文字的教训入参（便于控制自定位命中词） */
const slotsOf = (txt, o = {}) => ({ context: `ctx ${txt}`, expectation: `exp ${txt}`, reality: `real ${txt}`, delta: `delta ${txt}`, rootCause: `cause ${txt}`, lesson: `do ${txt}`, ...o });
/** 三种区域各一条教训的仓：trap(coding) / pattern(db) / 缺 rootCause 的 pattern(ops，同源 3 span 只引 1 个) */
function buildStore() {
  const s = createExtractorStore();
  const a = captureRawSpans(s, 'not ok EPERM rename\n目标被杀毒软件占用', { sourceRef: 'run:a', domain: 'coding' }).spanIds;
  extractLessonStructure(s, { id: 'les:trap', spanIds: a, polarity: 'trap', domain: 'coding', ...slotsOf('EPERM rename 杀毒软件占用') });
  const b = captureRawSpans(s, 'sqlite wal ok', { sourceRef: 'run:b', domain: 'db' }).spanIds;
  extractLessonStructure(s, { id: 'les:pat', spanIds: b, polarity: 'pattern', domain: 'db', ...slotsOf('sqlite wal checkpoint') });
  const c = captureRawSpans(s, 'kubectl rollout restart failed\nline two\nline three', { sourceRef: 'run:c', domain: 'ops', maxLinesPerSpan: 1 }).spanIds;
  extractLessonStructure(s, { id: 'les:res', spanIds: [c[0]], polarity: 'pattern', domain: 'ops', ...slotsOf('kubectl rollout restart', { rootCause: '' }) });
  return { s, a, b, c };
}

test('④ 主体自定位：KNOWN_TRAP / REUSABLE_PATTERN / RESIDUAL_FRONTIER 精准且只读；原子往返与坏盘降级', (t) => {
  const { s, a, b, c } = buildStore();
  const before = JSON.stringify(s);
  const trap = localizeSubject(s, { cues: ['EPERM rename'] });
  assert.deepEqual([trap.ok, trap.readOnly, trap.zone], [true, true, 'KNOWN_TRAP']);
  assert.deepEqual(trap.matchedLessons.map((m) => m.id), ['les:trap']);
  assert.deepEqual([trap.horizonH, trap.residualR.ratio], [1, 0]);
  assert.deepEqual(trap.nextExpandSpans, a);
  assert.equal(trap.matchedLessons[0].efficiency.kind, 'trap');
  assert.equal(localizeSubject(s, { cues: ['杀毒软件占用'] }).zone, 'KNOWN_TRAP', '中文 2-gram 也能定位');
  const pat = localizeSubject(s, { goal: 'sqlite wal checkpoint', domain: 'db' });
  assert.deepEqual([pat.zone, pat.matchedLessons.map((m) => m.id), pat.nextExpandSpans], ['REUSABLE_PATTERN', ['les:pat'], b]);
  const res = localizeSubject(s, { currentFacts: ['kubectl rollout restart'] });
  assert.equal(res.zone, 'RESIDUAL_FRONTIER', '核心槽位 rootCause 缺失的 pattern 不能当可复用做法');
  assert.deepEqual(res.residualR.missingSlots, ['rootCause']);
  assert.deepEqual([...res.nextExpandSpans].sort(), [...c].sort(), '下一步该展开：同源未覆盖片段 + 已引片段');
  assert.deepEqual([...res.residualR.uncoveredSpanIds].sort(), [c[1], c[2]].sort());
  const none = localizeSubject(s, { goal: 'zzqq_unknown_thing', domain: 'ops' });
  assert.deepEqual([none.zone, none.matchedLessons, none.horizonH, none.residualR.ratio], ['RESIDUAL_FRONTIER', [], 0, 1]);
  const onSpan = localizeSubject(s, { goal: 'rollout restart failed', domain: 'ops', maxMatches: 1 });
  assert.ok(onSpan.nextExpandSpans.includes(c[0]));
  const both = localizeSubject(s, { cues: ['EPERM', 'kubectl'] });
  assert.equal(both.zone, 'KNOWN_TRAP', '同时命中 trap 与 pattern 时先避坑');
  const half = localizeSubject(s, { cues: ['eperm ghostterm'] });
  assert.deepEqual([half.horizonH, half.residualR.uncoveredCueTerms], [0.5, ['ghostterm']]);
  assert.match(trap.selfPositionPlain, /踩过的坑/);
  assert.equal(localizeSubject(s, { cues: ['EPERM'], domain: 'db' }).zone, 'RESIDUAL_FRONTIER', 'domain 过滤生效');
  assert.equal(JSON.stringify(s), before, '自定位纯只读，store 0 字节没变');

  const dd = mk('disk'); t.after(rm(dd));
  const f = path.join(dd, 'sub', 'lossless_lessons.json');
  assert.deepEqual(saveExtractorStore(f, s), { ok: true, file: f });
  assert.deepEqual(loadExtractorStore(f), JSON.parse(before), '往返无损');
  assert.deepEqual(fs.readdirSync(path.dirname(f)), ['lossless_lessons.json'], '原子写盘不留 tmp');
  const empty = createExtractorStore();
  fs.writeFileSync(f, '{坏盘'); assert.deepEqual(loadExtractorStore(f), empty);
  fs.writeFileSync(f, '[]'); assert.deepEqual(loadExtractorStore(f), empty);
  fs.writeFileSync(f, '{"spans":[],"lessons":{}}'); assert.deepEqual(loadExtractorStore(f), empty);
  assert.deepEqual(loadExtractorStore(path.join(dd, 'nope.json')), empty);
  assert.deepEqual(localizeSubject(loadExtractorStore(f), { cues: ['EPERM'] }).matchedLessons, [], '坏盘降级成空仓后自定位仍可用');
  assert.throws(() => saveExtractorStore(path.join(f, 'x.json'), s), '写不进去直接抛，不吞错');
});

test('⑤ 通电：HTTP 只读端点、MCP lossless_localize、UI 入口、act_guard 真封存/封存失败报错、接线体检全空', async (t) => {
  const dd = mk('http'); t.after(rm(dd));
  const app = createCageApp({ dataDir: dd, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); });
  const url = (q = '') => `http://127.0.0.1:${port}/api/world/lossless-lessons${q}`;
  const snapDir = () => fs.readdirSync(dd).sort().join('|'); const before = snapDir();
  const none = await (await fetch(url())).json();
  assert.deepEqual([none.ok, none.readOnly, none.persisted, none.spanCount, none.lessonCount], [true, true, false, 0, 0]);
  assert.equal(snapDir(), before, '缺文件时端点不许新建文件');
  const mNone = call(dd, 'lossless_localize', { cues: ['EPERM'] });
  assert.deepEqual([mNone.persisted, mNone.zone, mNone.readOnly], [false, 'RESIDUAL_FRONTIER', true]);
  assert.equal(snapDir(), before, 'MCP 缺文件也不写盘');

  const { s } = buildStore();
  const file = path.join(dd, 'lossless_lessons.json'); saveExtractorStore(file, s);
  const bytes = fs.readFileSync(file); const afterSave = snapDir();
  assert.ok(afterSave.split('|').includes('lossless_lessons.json') && !afterSave.includes('.tmp'), '原子写盘不留 tmp');
  const res = await fetch(url('?cues=EPERM%20rename'));
  const j = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual([j.persisted, j.lessonCount, j.trapCount, j.patternCount, j.localize.zone], [true, 3, 1, 2, 'KNOWN_TRAP']);
  assert.deepEqual(j.residualLessonIds, ['les:res']);
  assert.equal((await (await fetch(url())).json()).localize, undefined, '无 cues/goal 不附带自定位');
  const m = call(dd, 'lossless_localize', { cues: ['EPERM rename'] });
  assert.deepEqual([m.persisted, m.zone, m.snapshot.lessonCount, m.matchedLessons[0].id], [true, 'KNOWN_TRAP', 3, 'les:trap']);
  assert.equal(call(dd, 'lossless_localize', { goal: 'sqlite wal checkpoint', domain: 'db' }).zone, 'REUSABLE_PATTERN');
  const list = handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { dataDir: dd }).result.tools;
  assert.ok(list.some((x) => x.name === 'lossless_localize'));
  assert.ok(bytes.equals(fs.readFileSync(file)), 'GET 端点与 MCP 工具 0 字节写盘');
  assert.equal(snapDir(), afterSave, 'GET / MCP 读取前后目录文件清单不变（不新增任何文件）');

  const ui = src('cage-app/user_ui.html');
  assert.match(ui, /\['lossless-lessons',\s*'[^']+',/, 'ORGANS 里要有 lossless-lessons');
  assert.match(ui, /const WORLD_JSON = \[[^\]]*'lossless-lessons'/, 'WORLD_JSON 要拉取 lossless-lessons');
  for (const [rel, re] of [['cage-app/admin_api.mjs', /from '\.\.\/core\/lossless_extractor\.mjs'/], ['tools/mcp_server.mjs', /from '\.\.\/core\/lossless_extractor\.mjs'/], ['tools/act_guard.mjs', /from '\.\.\/core\/lossless_extractor\.mjs'/], ['tools/coder_brief_plugins.mjs', /from '\.\.\/core\/lossless_extractor\.mjs'/]]) assert.match(src(rel), re, rel);

  const gd = mk('guard'); t.after(rm(gd));
  const raw = 'TAP version 13\r\nnot ok 1 - atomic rename\r\n  error: EPERM rename tmp\r\n  at file.mjs:3\n1..1';
  const ok = feedRunOutcomeToAtlas(gd, { files: ['tests/a.test.mjs'], passed: false, errorSig: raw });
  assert.deepEqual([ok.ok, ok.lossless.ok], [true, true]);
  const st = loadExtractorStore(ok.lossless.file);
  assert.equal(ok.lossless.spanIds.map((id) => expandSpan(st, id).fullText).join(''), raw, '失败全文经 act_guard 0 字节封存');
  const les = st.lessons[ok.lossless.lessonId];
  assert.deepEqual([les.polarity, les.slots.rootCause, les.residual.hasResidual], ['trap', 'not ok 1 - atomic rename', false]);
  assert.equal(localizeSubject(st, { cues: ['EPERM rename'] }).zone, 'KNOWN_TRAP', '封存的真实失败可被自定位命中');
  const pass = feedRunOutcomeToAtlas(mk('pass'), { files: ['tests/b.test.mjs'], passed: true });
  assert.equal(pass.lossless, undefined, '通过的运行不封存教训');
  const blocker = path.join(gd, 'not_a_dir'); fs.writeFileSync(blocker, 'x');
  assert.throws(() => feedRunOutcomeToAtlas(blocker, { files: ['tests/c.test.mjs'], passed: false, errorSig: raw }), '无损封存写盘失败必须报错，不许吞');
  assert.equal(fs.readFileSync(blocker, 'utf8'), 'x', '失败不破坏原有文件');

  assert.deepEqual(checkArchitectureHealth(REPO), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});

test('⑥ 边界：非字符串入参必须被强转成字符串；缺文件必须在读盘前就返回空仓', () => {
  const s = createExtractorStore();
  const cap = captureRawSpans(s, 'a\n', { sourceRef: 7, origin: 42 });
  const r = expandSpan(s, cap.spanIds[0]);
  assert.deepEqual([r.sourceRef, r.origin], ['7', '42'], '数字 sourceRef/origin 要被 str() 强转为字符串');
  const missing = path.join(os.tmpdir(), `lossless-missing-${process.pid}-${Date.now()}.json`);
  const realRead = fs.readFileSync; let reads = 0;
  fs.readFileSync = (...a) => { reads++; return realRead(...a); };
  try { assert.deepEqual(loadExtractorStore(missing), { version: 1, spans: {}, lessons: {} }); } finally { fs.readFileSync = realRead; }
  assert.equal(reads, 0, '文件不存在时不许触碰 readFileSync（existsSync 守卫要生效）');
});

test('⑦ 可逆 DAG 无损蒸馏：封存 0 字节 + mainPath/boundaryGuards/residualR + 失真自动 UNFOLD_RESIDUAL', () => {
  const s = createExtractorStore();
  assert.deepEqual(distillTraceWithEquivalenceGate(s, {}), { ok: false, error: 'EMPTY_TRACE' });
  assert.deepEqual(distillTraceWithEquivalenceGate(s, { traceSteps: [] }), { ok: false, error: 'EMPTY_TRACE' });
  assert.deepEqual(distillTraceWithEquivalenceGate({}, { traceSteps: [1] }), { ok: false, error: 'INVALID_STORE' });
  assert.deepEqual(distillTraceWithEquivalenceGate(s, { traceSteps: [1], replayVerifier: 'x' }), { ok: false, error: 'BAD_REPLAY_VERIFIER' });
  assert.equal(Object.keys(s.spans).length, 0, '拒收路径不许残留封存');
  const steps = [
    { kind: 'read_file', target: 'a.mjs', text: '读 a' }, { kind: 'read_file', target: 'a.mjs', text: '读 a' },
    { kind: 'edit_file', target: 'a.mjs', text: '改 a' }, { kind: 'edit_file', target: 'a.mjs', text: '改 a' },
    { kind: 'run_node_test', ok: false, text: 'fail 2 ENOENT' },
    { kind: 'edit_file', target: 'a.mjs', text: '再改 a' }, { kind: 'run_node_test', text: 'pass 5 fail 0' },
  ];
  const idx = (a) => a.map((x) => x.index);
  const r = distillTraceWithEquivalenceGate(s, { traceSteps: steps, domain: 'winops' });
  assert.deepEqual([r.ok, r.verdict, r.unfoldAction], [true, 'UNVERIFIED_CAPSULE', null]);
  assert.deepEqual([idx(r.capsule.mainPath), idx(r.capsule.boundaryGuards), idx(r.capsule.residualR.steps)], [[2, 5, 6], [4], [0, 1, 3]], '"fail 0" 不是失败；撞墙步进守卫；重复空读/重试进剩余');
  assert.deepEqual(r.capsule.residualR.steps.map((x) => x.reason), ['READ_ONLY_NO_STATE_CHANGE', 'READ_ONLY_NO_STATE_CHANGE', 'DUPLICATE_RETRY']);
  assert.deepEqual([r.capsule.boundaryGuards[0].guard, r.capsule.residualR.omittedCount, r.capsule.residualR.omissionRate, r.capsule.residualR.unfolded, r.compressionRatio, r.capsule.domain], ['COUNTEREXAMPLE_BOUNDARY', 3, 0.429, false, 0.571, 'winops']);
  assert.equal(r.capsule.sourceSpanIds.length, 1);
  const back = expandSpan(s, r.capsule.sourceSpanIds[0]);
  assert.deepEqual([back.fullText, back.intact], [steps.map((x) => JSON.stringify(x)).join('\n'), true], '原始轨迹 0 字节封存且可无损还原');
  const calls = [];
  const ok = distillTraceWithEquivalenceGate(createExtractorStore(), { traceSteps: steps, replayVerifier: (c) => { calls.push(c.residualR.unfolded); return true; } });
  assert.deepEqual([ok.verdict, ok.unfoldAction, calls], ['DISTILL_VERIFIED', null, [false]], '一次通过不展开');
  calls.length = 0;
  const un = distillTraceWithEquivalenceGate(createExtractorStore(), { traceSteps: steps, replayVerifier: (c) => { calls.push(c.residualR.unfolded); return c.residualR.unfolded; } });
  assert.deepEqual([un.ok, un.verdict, un.unfoldAction, calls], [true, 'UNFOLDED_TO_PRESERVE_EQUIVALENCE', 'UNFOLD_RESIDUAL', [false, true]], '失真 => 先验压缩版，再验展开版');
  assert.deepEqual([idx(un.capsule.mainPath), idx(un.capsule.boundaryGuards), un.capsule.residualR.omittedCount, un.capsule.residualR.unfolded, un.compressionRatio], [[0, 1, 2, 3, 5, 6], [4], 0, true, 1]);
  const bad = distillTraceWithEquivalenceGate(createExtractorStore(), { traceSteps: steps, replayVerifier: () => false });
  assert.deepEqual([bad.ok, bad.error, bad.unfoldAction], [false, 'EQUIVALENCE_NOT_RESTORABLE', 'UNFOLD_RESIDUAL']);
  const long = Array.from({ length: 65 }, (_, i) => ({ kind: 'edit_file', target: `f${i}`, text: `e${i}` }));
  const l = distillTraceWithEquivalenceGate(createExtractorStore(), { traceSteps: long });
  assert.deepEqual([l.capsule.sourceSpanIds.length, l.capsule.mainPath.length, l.capsule.mainPath[64].spanId === l.capsule.sourceSpanIds[2], l.capsule.mainPath[29].spanId === l.capsule.sourceSpanIds[0], l.compressionRatio], [3, 65, true, true, 1]);
});
