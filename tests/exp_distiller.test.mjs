// tests/exp_distiller.test.mjs — cage-app/exp_distiller.mjs 的独立测试。所有读写都在 os.tmpdir() 里，零写主仓。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deSpecialize, classifyDomain, distillExpertDigest } from '../cage-app/exp_distiller.mjs';

const freshDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'expdist-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const putJson = (dir, name, v) => fs.writeFileSync(path.join(dir, name), typeof v === 'string' ? v : JSON.stringify(v), 'utf8');
const items = (r) => r.categories.flatMap((c) => c.items);

test('① deSpecialize：抹盘符/本地地址/端口/哈希，归一空白，空输入安全', () => {
  assert.equal(deSpecialize('见 D:\\newtype\\core\\a.mjs 文件'), '见 <本地路径> 文件');
  assert.equal(deSpecialize('http://127.0.0.1:18801/v1'), '<本地服务地址>/v1');
  assert.equal(deSpecialize('端口 3080 与 abcdef0123456789'), '端口 <本地端口> 与 <哈希>');
  assert.equal(deSpecialize('端口 8080 保留'), '端口 8080 保留', '非本项目端口不动');
  assert.equal(deSpecialize('  a \n\t b  '), 'a b');
  assert.equal(deSpecialize(null), ''); assert.equal(deSpecialize(undefined), ''); assert.equal(deSpecialize(0), '');
});

test('② classifyDomain：四个工程维度按顺序命中，未命中落 other', () => {
  assert.equal(classifyDomain('端到端 mock 测试').id, 'verify');
  assert.equal(classifyDomain('中文编码 PowerShell').id, 'io');
  assert.equal(classifyDomain('协议 SSE 流式').id, 'arch');
  assert.equal(classifyDomain('反思 惩罚').id, 'discipline');
  assert.equal(classifyDomain('测试 中文').id, 'verify', '多域同时命中时先到先得');
  const o = classifyDomain('zzz'); assert.equal(o.id, 'other'); assert.match(o.title, /^五/);
  assert.equal(classifyDomain('').id, 'other');
});

test('③ 空目录 / 不存在目录 / 空文件 / 坏 JSON / 非数组：全部安全降级为 0 条', (t) => {
  const empty = distillExpertDigest(freshDir(t));
  assert.equal(empty.ok, true);
  assert.deepEqual(empty.categories, []);
  assert.deepEqual(empty.stats, { rawExperiences: 0, distilledRules: 0, searchPaths: 0, scoldLessons: 0, learnedLessons: 0, chains: 0, categories: 0 });
  assert.match(empty.digestHash, /^[0-9a-f]{12}$/);
  assert.match(empty.markdown, /^# 专家级项目复盘与共通经验合集/);
  assert.match(empty.markdown, /原始踩坑经验：0 条/);
  assert.equal(distillExpertDigest(path.join(os.tmpdir(), `expdist-missing-${process.pid}-${Date.now()}`)).stats.rawExperiences, 0);
  const bad = freshDir(t);
  putJson(bad, 'experiences_data.json', 'not json{');
  putJson(bad, 'scold_lessons.json', '');
  putJson(bad, 'learned_lessons.json', { a: 1 });
  putJson(bad, 'search_paths.json', 'null');
  putJson(bad, 'adaptive_cage.json', { chains: 'oops' });
  const r = distillExpertDigest(bad);
  assert.equal(r.ok, true); assert.equal(r.stats.rawExperiences, 0); assert.equal(r.stats.chains, 0);
  putJson(bad, 'adaptive_cage.json', '[broken');
  assert.equal(distillExpertDigest(bad).stats.chains, 0);
});

test('④ 蒸馏：跳过空条目与非对象、归一化去重、字段透传与默认值、去特化落进 Markdown', (t) => {
  const d = freshDir(t);
  putJson(d, 'experiences_data.json', [
    { id: 'exp-1', scene: '启动验证 失败', trap: '漏看 C:\\Users\\bob\\x.js 报错', howToSucceed: '先查 http://127.0.0.1:18801/v1', source: '实测A', hits: 1 },
    { scene: '启动验证 失败!', trap: '漏看 C:\\Users\\bob\\x.js 报错', howToSucceed: '先查 http://127.0.0.1:18801/v1' },
    { title: '仅标题场景', sources: ['来源数组0', '来源数组1'] },
    { scene: '', trap: '' }, {}, 'str', 7,
  ]);
  const r = distillExpertDigest(d);
  assert.equal(r.stats.rawExperiences, 7, '原始条数含垃圾');
  assert.equal(r.stats.distilledRules, 2, '重复项与空项不计入蒸馏');
  const all = items(r);
  assert.equal(all.length, 2);
  const a = all.find((x) => x.id === 'exp-1');
  assert.equal(a.source, '实测A'); assert.equal(a.freq, 1); assert.equal(a.highFreq, false);
  assert.equal(a.thinkingAngle, '先查一手事实与边界，再用真实链路验真');
  assert.equal(a.trap, '漏看 <本地路径> 报错'); assert.equal(a.howToSucceed, '先查 <本地服务地址>/v1');
  const b = all.find((x) => x.id !== 'exp-1');
  assert.equal(b.scene, '仅标题场景'); assert.equal(b.source, '来源数组0'); assert.match(b.id, /^[0-9a-f]{8}$/);
  assert.ok(!r.markdown.includes('bob') && !r.markdown.includes('18801'), '本地信息不得残留在手册里');
  assert.ok(r.markdown.includes('<本地路径>'));
});

test('⑤ 高频铁律：hits>=2、骂句交集晋升、共通写代码标记；低频不晋升；高频排在前面', (t) => {
  const d = freshDir(t);
  putJson(d, 'experiences_data.json', [
    { id: 'low', scene: '验证流程低频', trap: '随手一试', hits: 1 },
    { id: 'hits', scene: '验证流程高命中', trap: '重复踩坑', hits: 5 },
    { id: 'scolded', scene: '代理转发', trap: '流式截断', hits: 1 },
    { id: 'calm', scene: '磁盘写入', trap: '半截文件', hits: 1 },
    { id: 'common', scene: '【共通写代码经验】原子写', trap: '直接覆盖', hits: 1 },
  ]);
  putJson(d, 'scold_lessons.json', [
    { userScold: '代理转发 又 流式截断 了', freq: 2, triggeredRule: 'R1' },
    { userScold: '磁盘写入 还行', freq: 1, triggeredRule: 'R2' },
  ]);
  const r = distillExpertDigest(d);
  const by = Object.fromEntries(items(r).map((x) => [x.id, x]));
  assert.equal(by.low.highFreq, false); assert.equal(by.hits.highFreq, true); assert.equal(by.hits.freq, 5);
  assert.equal(by.scolded.highFreq, true); assert.equal(by.scolded.freq, 2, '骂句 freq=2 → 命中数 +1');
  assert.equal(by.calm.highFreq, false, '只有 1 次且交集不足，不晋升');
  assert.equal(by.common.highFreq, true);
  const verify = r.categories.find((c) => c.items.some((x) => x.id === 'hits'));
  assert.deepEqual(verify.items.map((x) => x.id), ['hits', 'low'], '同分类里高频在前');
  assert.ok(r.markdown.includes('🔥 **[高频致命铁律]** 验证流程高命中'));
  assert.ok(!r.markdown.includes('🔥 **[高频致命铁律]** 验证流程低频'));
});

test('⑥ 手册各段：查资料路径、强制学习锁、短链按 eff 降序且最多 10 条、红线最多 15 条倒序', (t) => {
  const d = freshDir(t);
  putJson(d, 'search_paths.json', [{ goal: '找 D:\\x\\y 入口', pattern: '第1步 → 第2步' }]);
  putJson(d, 'learned_lessons.json', [{ wrongAssumption: '以为端口 3080 通', thinkingShift: '先探活', newRule: '先 curl 再下结论' }]);
  putJson(d, 'adaptive_cage.json', { chains: Array.from({ length: 12 }, (_, i) => ({ eff: i, reuseCount: i + 1, purpose: `p${i}`, steps: ['a', 'b'], nets: ['n'] })) });
  putJson(d, 'scold_lessons.json', Array.from({ length: 20 }, (_, i) => ({ userScold: `骂句${i}`, triggeredRule: `R${i}` })));
  const r = distillExpertDigest(d);
  const md = r.markdown;
  assert.ok(md.includes('## 查资料思维路径') && md.includes('目标：找 <本地路径> 入口'));
  assert.ok(md.includes('**错信假设**：以为端口 <本地端口> 通') && md.includes('**可执行新规则**：先 curl 再下结论'));
  const chainLines = md.split(/\r?\n/).filter((l) => l.includes('[eff='));
  assert.equal(chainLines.length, 10, '短链最多 10 条');
  assert.ok(chainLines[0].includes('目的：p11 → 步骤：a → b') && chainLines[9].includes('目的：p2 '), 'eff 降序');
  const scoldLines = md.split(/\r?\n/).filter((l) => /^\d+\. \[R\d+\]/.test(l));
  assert.equal(scoldLines.length, 15); assert.ok(scoldLines[0].includes('骂句19'), '红线倒序，最新在前');
  assert.deepEqual([r.stats.chains, r.stats.scoldLessons, r.stats.searchPaths, r.stats.learnedLessons], [12, 20, 1, 1]);
});

test('⑦ 只读：蒸馏前后数据目录文件清单与内容不变，且全程在 os.tmpdir()', (t) => {
  const d = freshDir(t);
  assert.ok(path.resolve(d).startsWith(path.resolve(os.tmpdir())));
  putJson(d, 'experiences_data.json', [{ scene: '启动验证', trap: 't', hits: 3 }]);
  const snap = () => fs.readdirSync(d).sort().map((f) => `${f}:${fs.readFileSync(path.join(d, f), 'utf8')}`);
  const before = snap();
  distillExpertDigest(d); distillExpertDigest(d);
  assert.deepEqual(snap(), before);
});
