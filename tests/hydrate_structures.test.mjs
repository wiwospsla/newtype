// tests/hydrate_structures.test.mjs — 外部灌装脚本的真实验收（跑在 os.tmpdir()，绝不碰真实 data 目录）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hydrateStructures, normalizeEntry, isNoise, extractTaboos, compileShortChain, main } from '../tools/hydrate_structures.mjs';
import { readNegativeSpace } from '../core/negative_space.mjs';
import { readUserLayer } from '../core/user_links.mjs';
import { readPlaybook } from '../cage-app/ace_playbook.mjs';
import { querySectionsByScope, SECTIONS_FILE } from '../core/sheaf_glue.mjs';

const mkDir = (t, prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const write = (dir, file, data) => fs.writeFileSync(path.join(dir, file), JSON.stringify(data, null, 2), 'utf8');
const read = (dir, file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));

// 真实字段形态样本：trap + howToSucceed（ace_playbook.candidatesOf 认的那套）+ 纯排期噪音 + 禁令
const EXPERIENCES = [
  { id: 'e1', title: 'Windows 下 execFileSync 找不到模块', trap: '用 cwd 解析相对路径导入模块', howToSucceed: '一律用 pathToFileURL + 相对本文件的绝对路径导入', thinkingAngle: '先分清相对谁', domain: 'coding', hits: 5 },
  { id: 'e2', title: '写文件前不建目录', trap: '临时 dataDir 不存在直接写盘导致 ENOENT', howToSucceed: '任何写盘动作前先 fs.mkdirSync(dir, { recursive: true })', domain: 'coding', hits: 3 },
  { id: 'e3', title: '12天 90秒demo 冷启动排期', scene: '12天 90秒demo 冷启动', domain: 'coding' }, // 噪音：只有排期字眼，无做法无雷区
  { id: 'e4', title: '空口口号', trap: '', howToSucceed: '', domain: 'coding' },                    // 无分叉
];
const LESSONS = [
  { id: 's1', title: 'deepseek 独立写完再监工', trap: '几个 agent 同时上互相等，谁也没写', howToSucceed: '先让一个 agent 独立写完，其余只做监工复核', domain: 'agent' },
  { id: 's2', title: 'PowerShell 传多行中文 JSON', trap: 'ConvertTo-Json 把多行中文转义坏了，后端只扫到 1 行', howToSucceed: '改用 Node fetch + JSON.stringify 发送，避开 PS 编码', domain: 'coding' },
];
const RULES = [
  { id: 'r1', rule: '禁止调用 wuying 付费通道', reason: '禁止付费通道', scope: 'user' },
  { id: 'r2', pattern: 'sk-|Bearer', reason: '密钥明文进日志', scope: 'global' },
];

test('① 噪音过滤：只含「12天/90秒demo/冷启动」且无做法无雷区的跳过并记入 skippedNoise，一条都不许凭空消失', (t) => {
  const dir = mkDir(t, 'hydrate-noise-');
  write(dir, 'experiences_data.json', EXPERIENCES);
  write(dir, 'scold_lessons.json', LESSONS);
  write(dir, 'custom_rules.json', RULES);

  const r = hydrateStructures(dir);
  assert.equal(r.ok, true);
  const noiseIds = r.skippedNoise.map((x) => x.id);
  assert.deepEqual(noiseIds, ['e3'], '排期噪音必须被跳过并留痕');
  assert.equal(r.skippedNoise[0].reason, 'schedule_demo_noise');

  // 守恒：输入条数 = 提纯原子数 + 噪音数（不许静默丢件）
  assert.equal(r.counts.input, EXPERIENCES.length + LESSONS.length + RULES.length);
  assert.equal(r.counts.input, r.counts.atoms + r.counts.noise);

  // 纯函数层直测：isNoise 认得排期，且不误杀真实经验
  assert.equal(isNoise(normalizeEntry(EXPERIENCES[2])), true);
  assert.equal(isNoise(normalizeEntry(EXPERIENCES[0])), false);
});

test('② negative_space.json：反链 + 禁忌真实落盘，且被 isDeadEnd 当场认出来', (t) => {
  const dir = mkDir(t, 'hydrate-neg-');
  write(dir, 'experiences_data.json', EXPERIENCES);
  write(dir, 'custom_rules.json', RULES);
  const r = hydrateStructures(dir);

  const ns = readNegativeSpace(dir);
  assert.ok(ns.antiChains.length >= 3, `反链应 >= 3，实际 ${ns.antiChains.length}`);
  assert.ok(ns.taboos.length >= 3, `禁忌应 >= 3，实际 ${ns.taboos.length}`);
  assert.equal(r.verified.antiChains, ns.antiChains.length);
  assert.equal(r.verified.taboos, ns.taboos.length);

  // 禁令正文「禁止调用 wuying 付费通道」必须抽出来（只做安全子串匹配）
  const pats = ns.taboos.map((x) => x.pattern);
  assert.ok(pats.some((p) => p.includes('wuying')), `禁忌未抽出 wuying，实际 ${pats.join('|')}`);
  // 显式 pattern 原样保留
  assert.ok(pats.includes('sk-|Bearer'));

  // 反链带 net/来源，能溯源回原始文件
  const chained = ns.antiChains.find((x) => x.action.includes('cwd'));
  assert.ok(chained, '缺 "cwd 相对路径" 反链');
  assert.match(chained.source, /^legacy:experiences_data\.json#e1$/);
  assert.equal(chained.net, 'coding');
});

test('③ ace_playbook.json：有雷区+正解的经验进账本；缺分叉的被闸门拒收且如实记进 rejected（绝不静默）', (t) => {
  const dir = mkDir(t, 'hydrate-ace-');
  write(dir, 'experiences_data.json', EXPERIENCES);
  write(dir, 'scold_lessons.json', LESSONS);
  const r = hydrateStructures(dir);
  const pb = readPlaybook(dir);

  assert.ok(pb.count >= 3, `账本应 >= 3 条，实际 ${pb.count}`);
  const traps = pb.entries.map((e) => e.temptingTrap);
  assert.ok(traps.some((x) => x.includes('cwd')), '缺 cwd 雷区');
  assert.ok(traps.some((x) => x.includes('ConvertTo-Json')), '缺 PS 编码雷区');
  // 每条都必须同时有雷区和正解（账本硬门）
  for (const e of pb.entries) {
    assert.ok(e.temptingTrap.length >= 4 && e.action.length >= 4, `账本里有半截条目: ${e.id}`);
  }
  assert.equal(r.verified.aceEntries, pb.count);
});

test('④ short_chains.json：标准短链带 pre/steps/post/fallback/contentHash，按 contentHash 去重，重复跑不翻倍', (t) => {
  const dir = mkDir(t, 'hydrate-sc-');
  write(dir, 'experiences_data.json', EXPERIENCES);
  write(dir, 'scold_lessons.json', LESSONS);
  const r1 = hydrateStructures(dir);
  const chains = read(dir, 'short_chains.json');
  assert.ok(chains.length >= 4, `短链应 >= 4，实际 ${chains.length}`);
  for (const c of chains) {
    for (const k of ['id', 'name', 'pre', 'steps', 'post', 'fallback', 'purposeHints', 'source', 'contentHash']) {
      assert.ok(k in c, `短链缺字段 ${k}`);
    }
    assert.ok(Array.isArray(c.post) && c.post.length > 0, 'post 为空 -> planner 的 O(1) 索引查不到');
    assert.ok(Array.isArray(c.steps) && c.steps.length >= 1);
  }
  // post 唯一可索引：按 post 建索引不丢链
  const idx = new Map();
  for (const c of chains) for (const p of c.post) idx.set(p, [...(idx.get(p) || []), c.id]);
  assert.equal([...idx.values()].flat().length, chains.length, 'post 索引丢链');
  // contentHash 去重
  assert.equal(new Set(chains.map((c) => c.contentHash)).size, chains.length);
  assert.equal(r1.verified.shortChains, chains.length);

  // 幂等：第二次跑不新增（只可能因计数合并而非追加）
  const before = chains.length;
  const r2 = hydrateStructures(dir);
  assert.equal(read(dir, 'short_chains.json').length, before, '重复灌装不得让短链翻倍');
  assert.equal(r2.counts.shortChains, 0, '第二次不应有新增短链');
});

test('⑤ user_links.json + sheaf_sections.json：按领域建链与局部截面，且截面能被 querySectionsByScope 查回', (t) => {
  const dir = mkDir(t, 'hydrate-links-');
  write(dir, 'experiences_data.json', EXPERIENCES);
  write(dir, 'scold_lessons.json', LESSONS);
  write(dir, 'custom_rules.json', RULES);
  const r = hydrateStructures(dir);

  const layer = readUserLayer(dir);
  assert.ok(layer.links.length >= 2, `链接应 >= 2，实际 ${layer.links.length}`);
  const coding = layer.links.find((l) => l.chainId === 'sc-domain-coding');
  assert.ok(coding, '缺 coding 领域经验链');
  assert.equal(coding.type, 'experience');
  assert.equal(coding.context.domain, 'coding');
  assert.ok(coding.eff > 0 && coding.confirmed >= 1);
  assert.ok(coding.dependsOn.length > 0, '链接必须能溯源回原始条目');

  // 截面：scope 与 values 键同形后不许被裁空
  const secs = read(dir, SECTIONS_FILE);
  assert.ok(secs.length >= 2, `截面应 >= 2，实际 ${secs.length}`);
  for (const s of secs) {
    assert.ok(s.scope.length > 0, '截面 scope 被裁空');
    assert.ok(Object.keys(s.values).length > 0, '截面 values 被裁空（scope 与 values 键不同形）');
    assert.ok(s.values[s.scope[0]].lessons >= 1);
  }
  assert.equal(querySectionsByScope(dir, ['coding']).length, 1);
  assert.equal(querySectionsByScope(dir, ['agent']).length, 1);
});

test('⑥ CLI --data-dir：空目录也能跑通（不崩、不留半截），且返回真实回读计数', (t) => {
  const dir = mkDir(t, 'hydrate-cli-');
  const r = main(['--data-dir', dir]);
  assert.equal(r.ok, true);
  assert.equal(r.dataDir, dir);
  // 空输入：没有任何条目，但 5 个结构文件不许是"半截 JSON"
  for (const f of ['negative_space.json', 'ace_playbook.json', 'short_chains.json', 'user_links.json', 'sheaf_sections.json', 'hydrate_report.json']) {
    const full = path.join(dir, f);
    assert.ok(fs.existsSync(full), `${f} 未生成`);
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(full, 'utf8')), `${f} 是坏 JSON`);
  }
  assert.equal(r.counts.atoms, 0);
  assert.deepEqual(r.skippedNoise, []);
});

test('⑦ dry-run 一个字节都不落盘（先看报告再决定执行）', (t) => {
  const dir = mkDir(t, 'hydrate-dry-');
  write(dir, 'experiences_data.json', EXPERIENCES);
  const before = fs.readdirSync(dir).sort();
  const r = hydrateStructures(dir, { dryRun: true });
  assert.equal(r.dryRun, true);
  assert.deepEqual(fs.readdirSync(dir).sort(), before, 'dry-run 落盘了');
  assert.ok(r.counts.antiChains > 0, 'dry-run 也要给出会灌多少');
  assert.equal(r.verified, null);
});

test('⑧ 纯函数：extractTaboos 抽禁令、compileShortChain 无动作返回 null（不生造空链）', () => {
  const tabs = extractTaboos(normalizeEntry({ id: 'x', rule: '禁止调用 wuying 付费通道', reason: '禁令' }));
  assert.ok(tabs.length >= 1);
  assert.ok(tabs[0].pattern.includes('wuying'));
  assert.equal(tabs[0].scope, 'global');

  assert.equal(compileShortChain(normalizeEntry({ id: 'y', trap: '有雷区但没做法' })), null);
  const c = compileShortChain(normalizeEntry({ id: 'z', trap: '踩了坑', howToSucceed: '改用绝对路径', domain: 'coding' }));
  assert.ok(c && c.post.length === 1 && c.pre.includes('domain:coding'));
});
