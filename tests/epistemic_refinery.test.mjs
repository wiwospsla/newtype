// tests/epistemic_refinery.test.mjs — 外部杂乱数据炼油厂 + 血统防火墙（全部夹具跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileForagingQueries, rankForagedResults, ORIGIN_TIERS, LICENSE_TIERS, createRefineryStore, loadRefineryStore, saveRefineryStore, refineExternalItem, recordSourceOutcome, applySourceDecay, refinerySnapshot } from '../core/epistemic_refinery.mjs';
import { handleMcpMessage } from '../tools/mcp_server.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `refinery-${n}-`));
const rm = (...ds) => () => ds.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
const call = (dataDir, name, args) => JSON.parse(handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { dataDir }).result.content[0].text);
const T0 = Date.UTC(2025, 0, 1); const DAY = 86400_000;
/** 一条合格的外部条目；按需覆盖字段 */
const item = (o = {}) => ({ sourceId: 'src-a', sourceRef: 'https://example.test/a', claim: 'Node 20 下 fs.rename 必须先写 tmp 再替换', boundary: '仅限 Windows 与 NTFS', origin: 'community', topicKey: 'atomic-write', now: T0, ...o });

test('① 核心 <=245 行、零相对 import、常量冻结；world_facade 没被碰', () => {
  const s = src('core/epistemic_refinery.mjs');
  assert.ok(s.split(/\r?\n/).length <= 245, `${s.split(/\r?\n/).length} 行`);
  assert.ok(!/from\s+['"]\./.test(s) && !/import\(/.test(s), '零相对 import');
  assert.ok(!/node:child_process|node:http|node:net/.test(s), '纯核不碰进程/网络');
  assert.ok(Object.isFrozen(ORIGIN_TIERS) && Object.isFrozen(LICENSE_TIERS));
  assert.deepEqual(ORIGIN_TIERS, { physical_test: 0.95, official_doc: 0.90, human_primary: 0.80, community: 0.55, ai_generated: 0.0 });
  assert.deepEqual([...LICENSE_TIERS], ['A_OPEN', 'B_SEMI', 'C_FINGERPRINT']);
  assert.equal(src('core/world_facade.mjs').split('\n').length, 212, 'world_facade.mjs 行数应保持 212');
  assert.deepEqual(createRefineryStore(), { version: 1, refined: {}, quarantine: [], sources: {}, stats: { ingested: 0, promoted: 0, quarantined: 0, blockedAiCollapse: 0 } });
});

test('② 血统防火墙：AI 二次转述被物理拦截；无出处/无边界/纯吐槽进隔离区，主库不被污染', () => {
  const s = createRefineryStore();
  const ai = refineExternalItem(s, item({ origin: 'ai_generated', sourceId: 'gpt-x' }));
  assert.deepEqual([ai.ok, ai.verdict, ai.reason], [false, 'BLOCKED_AI_COLLAPSE', '禁止纯AI二次转述直接污染主世界模型']);
  assert.equal(s.stats.blockedAiCollapse, 1);
  assert.deepEqual([Object.keys(s.refined).length, s.quarantine.length], [0, 0], '被拦的 AI 转述连隔离区都不进');
  const withProof = refineExternalItem(s, item({ origin: 'ai_generated', endorsedBy: ['physical_test'], sourceId: 'gpt-y' }));
  assert.equal(withProof.ok, true, '有一手 physical_test 背书的 AI 条目可进入验证');
  assert.equal(withProof.status, 'UNREPRODUCED', 'AI 转述自己不能当 physical_test 升格');
  const bare = refineExternalItem(s, { origin: 'community', claim: '随便说说' });
  assert.deepEqual([bare.ok, bare.verdict], [false, 'QUARANTINED']);
  assert.ok(['sourceRef', 'boundary'].every((c) => bare.failedChecks.includes(c)), bare.failedChecks.join());
  const rant = refineExternalItem(s, item({ claim: '这玩意太烂了气死我了', topicKey: 'rant' }));
  assert.deepEqual([rant.verdict, rant.failedChecks], ['QUARANTINED', ['actionable']]);
  const badOrigin = refineExternalItem(s, item({ origin: 'rumor', topicKey: 'bad-origin' }));
  assert.ok(badOrigin.failedChecks.includes('origin'));
  assert.equal(refineExternalItem(s, item({ claim: '太烂了', when: '写盘时', action: '先写 tmp', result: '不留半截文件', topicKey: 'wat' })).ok, true, '显式 when/action/result 算实操');
  assert.ok(!Object.hasOwn(s.refined, 'rant') && !Object.hasOwn(s.refined, 'bad-origin'), '隔离条目绝不进主库');
  assert.equal(s.quarantine.length, 3);
  assert.ok(s.quarantine.every((q) => q.verdict === 'QUARANTINED' && q.failedChecks.length > 0));
  assert.deepEqual([s.stats.ingested, s.stats.quarantined], [6, 3]);
  assert.throws(() => refineExternalItem(null, {}), TypeError);
  const evil = refineExternalItem(s, item({ sourceId: '__proto__', topicKey: '__proto__' }));
  assert.equal(evil.ok, true); assert.equal({}.confidence, undefined, '外部键不许污染原型');
  assert.ok(Object.hasOwn(s.sources, '~__proto__'));
});

test('③ 三角验证：1 源 UNREPRODUCED / 3 独立源 VERIFIED / 反例 DISPUTED / physical_test 直升', () => {
  const s = createRefineryStore();
  const one = refineExternalItem(s, item());
  assert.deepEqual([one.status, one.independentSources], ['UNREPRODUCED', 1]);
  assert.ok(one.confidence <= 0.55, `置信封顶 0.55，实际 ${one.confidence}`);
  const dup = refineExternalItem(s, item());
  assert.deepEqual([dup.status, dup.independentSources], ['UNREPRODUCED', 1], '同一来源重复转载不算独立');
  assert.equal(refineExternalItem(s, item({ sourceId: 'src-b' })).status, 'UNREPRODUCED', '2 源仍不够');
  const three = refineExternalItem(s, item({ sourceId: 'src-c', fiberTags: ['spatial_physical', 'math'], level: 'high', license: 'A_OPEN' }));
  assert.deepEqual([three.status, three.independentSources, three.escalate], ['TRIANGULATED_VERIFIED', 3, false]);
  assert.ok(three.confidence > 0.55 && three.uncertainty < 0.45);
  assert.equal(s.stats.promoted, 1);
  const e = s.refined['atomic-write'];
  assert.deepEqual([e.fiberTags, e.level, e.license], [['spatial_physical', 'math'], 'high', 'A_OPEN']);
  const dis = refineExternalItem(s, item({ sourceId: 'comment-1', counterExample: true, claim: '评论区：NFS 上并不成立' }));
  assert.deepEqual([dis.status, dis.escalate, dis.confidence, dis.counterExamples], ['DISPUTED', true, null, 1], '冲突上抛，不给平均置信');
  assert.equal(s.refined['atomic-write'].tiers['src-a'], 0.55, '支持来源记录原样保留，不被反例抹掉');
  const phys = refineExternalItem(s, item({ origin: 'physical_test', sourceId: 'lab', topicKey: 'lab-fact' }));
  assert.deepEqual([phys.status, phys.independentSources], ['TRIANGULATED_VERIFIED', 1]);
  assert.ok(phys.confidence >= 0.75);
  const lone = refineExternalItem(s, item({ sourceId: 'x', topicKey: 'lonely-counter', counterExample: true }));
  assert.equal(lone.status, 'DISPUTED', '只有反例也必须显示为争议，警示信号不被吞');
  assert.equal(refineExternalItem(s, item({ topicKey: '  Atomic   WRITE ' })).key, 'atomic write', '主题键标准化归并（大小写折叠、空白压成单空格）');
});

test('④ 动态信誉 + 半衰期保鲜 + 原子磁盘往返与坏盘降级', (t) => {
  const dd = mk('disk'); t.after(rm(dd));
  const s = createRefineryStore();
  refineExternalItem(s, item());
  const r0 = s.sources['src-a'].reputation;
  const hit = recordSourceOutcome(s, 'src-a', { matchedReality: true, now: T0 });
  assert.ok(hit.reputation > r0 && hit.hits === 1, '命中升权');
  const miss = recordSourceOutcome(s, 'src-a', { matchedReality: false, now: T0 });
  const miss2 = recordSourceOutcome(s, 'src-a', { matchedReality: false, now: T0 });
  assert.ok(miss.reputation < hit.reputation && miss2.reputation < miss.reputation, '打脸降权，且重于命中');
  assert.deepEqual([miss2.hits, miss2.misses], [1, 2]);
  assert.equal(s.sources['src-a'].lastVerifiedAt, T0);
  assert.throws(() => recordSourceOutcome(s, 'src-a', { matchedReality: 'yes' }), TypeError);
  assert.throws(() => recordSourceOutcome(s, '', { matchedReality: true }), TypeError);
  const fresh = applySourceDecay(s, { now: T0 + DAY });
  assert.deepEqual(fresh.staleKeys, [], '1 天内不算过期');
  const u1 = s.refined['atomic-write'].uncertainty;
  const old = applySourceDecay(s, { now: T0 + 60 * DAY });
  assert.deepEqual(old.staleKeys, ['atomic-write']);
  assert.ok(s.refined['atomic-write'].uncertainty > u1, '久未复核 → uncertainty 抬高');
  assert.throws(() => applySourceDecay(s, { halfLifeMs: 0 }), RangeError);
  const f = path.join(dd, 'sub', 'refinery.json');
  saveRefineryStore(f, s);
  assert.deepEqual(loadRefineryStore(f), JSON.parse(JSON.stringify(s)), '往返无损');
  assert.deepEqual(fs.readdirSync(path.dirname(f)), ['refinery.json'], '原子写盘不留 tmp');
  const empty = createRefineryStore();
  fs.writeFileSync(f, '{坏盘'); assert.deepEqual(loadRefineryStore(f), empty);
  fs.writeFileSync(f, '[]'); assert.deepEqual(loadRefineryStore(f), empty);
  assert.deepEqual(loadRefineryStore(path.join(dd, 'nope.json')), empty);
  assert.throws(() => loadRefineryStore(dd), (e) => e.code === 'EISDIR', '非 ENOENT 的真异常不被吞');
  const before = JSON.stringify(s); refinerySnapshot(s);
  assert.equal(JSON.stringify(s), before, '摘要纯只读');
});

test('⑤ 通电：HTTP 端点只读、MCP 工具、UI 同步、接线体检全空', async (t) => {
  const dd = mk('http'); t.after(rm(dd));
  const app = createCageApp({ dataDir: dd, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); });
  const snapDir = () => fs.readdirSync(dd).sort().join('|'); const before = snapDir();
  const none = await (await fetch(`http://127.0.0.1:${port}/api/world/refinery`)).json();
  assert.deepEqual([none.ok, none.readOnly, none.stats.ingested, none.entries], [true, true, 0, []]);
  assert.equal(snapDir(), before, '缺文件时端点不许新建文件');
  assert.equal(call(dd, 'epistemic_refinery_status', {}).persisted, false);
  assert.equal(snapDir(), before, 'MCP 缺文件也不写盘');

  const s = createRefineryStore();
  for (const id of ['a', 'b', 'c']) refineExternalItem(s, item({ sourceId: id }));
  refineExternalItem(s, item({ origin: 'ai_generated' }));
  const file = path.join(dd, 'refinery.json'); saveRefineryStore(file, s);
  const bytes = fs.readFileSync(file);
  const res = await fetch(`http://127.0.0.1:${port}/api/world/refinery`);
  const j = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual([j.byStatus.TRIANGULATED_VERIFIED, j.stats.blockedAiCollapse, j.entries[0].independentSources], [1, 1, 3]);
  const m = call(dd, 'epistemic_refinery_status', {});
  assert.deepEqual([m.persisted, m.byStatus.TRIANGULATED_VERIFIED, m.readOnly], [true, 1, true]);
  const list = handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { dataDir: dd }).result.tools;
  assert.ok(list.some((x) => x.name === 'epistemic_refinery_status'));
  assert.ok(bytes.equals(fs.readFileSync(file)), 'GET 端点与 MCP 工具 0 字节写盘');

  const ui = src('cage-app/user_ui.html');
  assert.match(ui, /\['refinery',\s*'[^']+',/, 'ORGANS 里要有 refinery');
  assert.match(ui, /const WORLD_JSON = \[[^\]]*'refinery', 'atlas'\]/, 'WORLD_JSON 里 refinery 在 atlas 之前且 atlas 仍是末尾');
  assert.match(src('cage-app/admin_api.mjs'), /from '\.\.\/core\/epistemic_refinery\.mjs'/);
  assert.match(src('tools/mcp_server.mjs'), /from '\.\.\/core\/epistemic_refinery\.mjs'/);
  assert.deepEqual(checkArchitectureHealth(REPO), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});

test('⑦ 反 AI 垃圾觅食：3 路正交查询 + AI 水文 0 分被拦 + 一手现场排最前', () => {
  for (const empty of ['', '   ', null, undefined, {}, { label: ' ' }]) assert.deepEqual(compileForagingQueries(empty), { ok: false, error: 'EMPTY_HOLE' });
  const q = compileForagingQueries({ id: 'h1', label: 'Windows CRLF 导致 edit_file 匹配失败', constraints: ['forbid:silent_drop'] }, { domain: 'winops' });
  assert.deepEqual([q.ok, q.domain, q.topic], [true, 'winops', 'Windows CRLF 导致 edit_file 匹配失败']);
  assert.deepEqual(Object.keys(q.queries), ['authoritative', 'firstHandIssues', 'counterexamples']);
  assert.match(q.queries.authoritative, /official documentation/); assert.match(q.queries.firstHandIssues, /github issues/); assert.match(q.queries.firstHandIssues, /postmortem/);
  for (const w of ['pitfall', 'breaks when', 'data loss']) assert.ok(q.queries.counterexamples.includes(w), w);
  for (const v of Object.values(q.queries)) assert.ok(v.includes('Windows CRLF') && v.includes('forbid:silent_drop') && v.startsWith('winops'), v);
  assert.equal(new Set(Object.values(q.queries)).size, 3, '3 路查询互不相同');
  const g = compileForagingQueries('  x  ');
  assert.deepEqual([g.domain, g.topic, g.queries.authoritative.startsWith('"x"')], ['general', 'x', true]);
  const docs = [
    { id: 'ai', title: 'Windows CRLF edit_file 匹配失败 best practices', text: '总之非常重要 top 10 ERR_X 复现步骤 v1.2.3', origin: 'ai_generated', url: 'u1' },
    { id: 'issue', title: 'Windows CRLF edit_file 匹配失败', text: '复现步骤: v2.3.1 报错 ENOENT，CRLF 导致匹配失败，踩坑 data loss', origin: 'human_primary', url: 'u2' },
    { id: 'blog', title: 'Windows CRLF edit_file 匹配失败 指南', text: '总之 非常重要 best practices top 10', origin: 'community', url: 'u3' },
  ];
  const r = rankForagedResults(docs, 'Windows CRLF edit_file 匹配失败');
  assert.deepEqual([r.ok, r.blockedSlopCount, r.ranked.map((d) => d.id)], [true, 1, ['issue', 'blog', 'ai']]);
  const [issue, blog, ai] = r.ranked;
  assert.deepEqual([ai.forageScore, ai.blockedSlop, blog.blockedSlop, issue.blockedSlop], [0, true, false, false], 'AI 水文即使塞满一手信号词也是 0 分');
  assert.deepEqual([issue.firstHandSignals, blog.firstHandSignals, blog.slopHits >= 3, blog.forageScore], [4, 0, true, 0], '营销套话扣到 0 且不会出负分');
  assert.ok(issue.forageScore > blog.forageScore && issue.url === 'u2');
  const off = rankForagedResults([{ id: 'off', title: '无关内容 abc', text: 'ENOENT v1.2.3 复现', origin: 'human_primary' }, docs[1]], 'Windows CRLF edit_file 匹配失败');
  assert.deepEqual(off.ranked.map((d) => d.id), ['issue', 'off'], '主题不重合的一手文档排在对口文档后面');
  assert.deepEqual(rankForagedResults(), { ok: true, ranked: [], blockedSlopCount: 0 });
  assert.deepEqual(rankForagedResults('x', 'y'), { ok: true, ranked: [], blockedSlopCount: 0 });
  assert.equal(rankForagedResults([null, 7, { title: 'a' }], 'a').ranked.length, 1, '非对象条目被丢弃');
});
