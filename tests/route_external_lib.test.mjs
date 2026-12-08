// tests/route_external_lib.test.mjs — 专家库懒加载路由寻路器：行数/零依赖 / 路由精准 / 渐进披露导航 / 串联重排 / CLI。夹具全部在 os.tmpdir()。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EXPERT_LIBRARY_MANIFEST, routeExpertLibraries, navigateLocalKnowledgeDir, routeAndDistillForTask } from '../tools/route_external_lib.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = path.join(REPO, 'tools', 'route_external_lib.mjs');
const LOCAL = '专家级项目复盘与共通经验合集.md';
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `route-${n}-`));
const rm = (...ds) => () => ds.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
const DOC = '# 总览\n简介\n## 缓存雪崩 复盘\n缓存同时过期，数据库被打挂，加随机过期时间并限流。\n## 无关章节\n今天天气不错\n';
function fixture(t) {
  const d = mk('kb'); t.after(rm(d));
  fs.writeFileSync(path.join(d, 'a.md'), DOC, 'utf8');
  fs.writeFileSync(path.join(d, 'crlf.txt'), DOC.replace(/\n/g, '\r\n').replace('缓存雪崩 复盘', '缓存预热 笔记'), 'utf8');
  fs.mkdirSync(path.join(d, 'node_modules', 'x'), { recursive: true });
  fs.writeFileSync(path.join(d, 'node_modules', 'x', 'bad.md'), '## 缓存雪崩 复盘\n毒数据\n', 'utf8');
  fs.mkdirSync(path.join(d, '.git'), { recursive: true });
  fs.writeFileSync(path.join(d, '.git', 'bad.md'), '## 缓存雪崩 复盘\n毒数据\n', 'utf8');
  return d;
}

test('① 工具 <=145 行、只依赖 node: 内置 + 已有 core、不碰 world_facade', () => {
  const src = fs.readFileSync(TOOL, 'utf8');
  assert.ok(src.split(/\r?\n/).length <= 145, `行数 ${src.split(/\r?\n/).length}`);
  const specs = [...src.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
  assert.ok(specs.length >= 4 && specs.every((s) => s.startsWith('node:') || s === '../core/epistemic_refinery.mjs'), specs.join(','));
  assert.ok(!/world_facade/.test(src));
  assert.deepEqual(EXPERT_LIBRARY_MANIFEST.map((m) => m.id), ['local_expert_postmortem', 'owasp_cheatsheets', 'node_best_practices', 'danluu_postmortems', 'system_design_primer', 'mathlib4_counterexamples', 'tldr_pages', 'awesome_anti_slop']);
  assert.ok(JSON.stringify(EXPERT_LIBRARY_MANIFEST).length < 6000, '清单只存轻量元数据');
});

test('② 路由精准：大白话问题命中对口库，带 navHints 与按需只读拉取命令', () => {
  const top = (q) => routeExpertLibraries(q).routed[0].id;
  assert.equal(top('后端接口防止被黑，SQL注入和鉴权怎么做'), 'owasp_cheatsheets');
  assert.equal(top('线上服务宕机了，怀疑死锁'), 'danluu_postmortems');
  assert.equal(top('git 撤销上一次提交的命令'), 'tldr_pages');
  assert.equal(top('文章写得很有去AI味 文风'), 'awesome_anti_slop');
  const r = routeExpertLibraries('后端接口防止被黑，SQL注入和鉴权怎么做');
  assert.ok(r.routed.length <= 3 && r.routed[0].navHints.length >= 1);
  assert.match(r.routed[0].fetchCmd, /--depth 1.*--sparse.*OWASP\/CheatSheetSeries/);
  assert.equal(routeExpertLibraries('后端 调试 并发').routed.find((x) => x.id === 'local_expert_postmortem').repo, null);
  assert.equal(routeExpertLibraries('后端 缓存 并发 死锁', { maxLibs: 2 }).routed.length, 2);
  assert.deepEqual(routeExpertLibraries('   '), { ok: false, error: 'EMPTY_QUERY' });
  assert.deepEqual(routeExpertLibraries('zzqq').routed, []);
  const x = routeExpertLibraries('量子纠缠 实验', { extraManifest: [{ id: 'my_lib', repo: 'a/b', tags: ['量子纠缠'] }, { id: '', tags: [] }, null] });
  assert.deepEqual([x.routed[0].id, x.ignoredExtra], ['my_lib', 2]);
});

test('③ 渐进披露导航：标题定位 Top N、跳过 node_modules/.git、CRLF 兼容、卡片截断', (t) => {
  const d = fixture(t);
  const r = navigateLocalKnowledgeDir(d, '缓存雪崩怎么办');
  assert.equal(r.ok, true);
  assert.equal(r.cards[0].heading, '缓存雪崩 复盘');
  assert.ok(r.cards.length <= 3 && r.cards.every((c) => !/node_modules|\.git/.test(c.sourceFile) && !c.excerpt.includes('毒数据')));
  assert.ok(r.cards.some((c) => c.heading === '缓存预热 笔记' && !c.excerpt.includes('\r')), 'CRLF 文件按 split(/\\r?\\n/) 正常切章');
  assert.deepEqual(Object.keys(r.cards[0]).sort(), ['excerpt', 'heading', 'score', 'sourceFile']);
  assert.equal(navigateLocalKnowledgeDir(d, '缓存雪崩', { maxCards: 1 }).cards.length, 1);
  assert.ok(navigateLocalKnowledgeDir(d, '缓存雪崩', { maxCharsPerCard: 8 }).cards.every((c) => c.excerpt.length <= 8));
  assert.equal(navigateLocalKnowledgeDir(path.join(d, 'a.md'), '缓存雪崩').cards[0].sourceFile, path.join(d, 'a.md'));
  assert.deepEqual(navigateLocalKnowledgeDir(path.join(d, 'nope'), '缓存'), { ok: false, error: 'ROOT_NOT_FOUND' });
  assert.deepEqual(navigateLocalKnowledgeDir(d, ''), { ok: false, error: 'INVALID_NAV_INPUT' });
});

test('④ 串联：路由→导航→重排→瘦简报；本地合集经 repoRoot 自动接入；不存在的路径被跳过', (t) => {
  const d = fixture(t); const repo = mk('repo'); t.after(rm(repo));
  fs.writeFileSync(path.join(repo, LOCAL), '## 并发调试踩坑\n并发写同一文件要加锁并原子落盘。\n', 'utf8');
  const r = routeAndDistillForTask({ query: '缓存雪崩 数据库 复盘', localKnowledgePaths: [d, path.join(d, 'ghost')] });
  assert.equal(r.ok, true);
  assert.ok(r.routedLibraries.some((x) => x.id === 'danluu_postmortems'));
  assert.ok(r.extractedCards.length >= 1 && r.extractedCards.length <= 3);
  assert.match(r.conciseBrief, /缓存雪崩 复盘/);
  assert.ok(r.conciseBrief.length < 2500, '简报极瘦');
  const loc = routeAndDistillForTask({ query: '后端 调试 并发', repoRoot: repo });
  assert.match(loc.extractedCards[0].sourceFile, /专家级项目复盘/);
  assert.deepEqual(routeAndDistillForTask({ query: 'zzqq', localKnowledgePaths: ['/ghost'] }).extractedCards, []);
  assert.deepEqual(routeAndDistillForTask({ query: '' }), { ok: false, error: 'EMPTY_QUERY' });
});

test('⑤ CLI：node tools/route_external_lib.mjs "<问题>" --path <目录> 直接吐简报', (t) => {
  const d = fixture(t);
  const out = execFileSync(process.execPath, [TOOL, '缓存雪崩 数据库', '--path', d], { encoding: 'utf8' });
  assert.match(out, /对口专家库/);
  assert.match(out, /缓存雪崩 复盘/);
});
