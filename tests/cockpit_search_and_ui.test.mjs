// tests/cockpit_search_and_ui.test.mjs — 综合搜索与智能分类：后端引擎 + GET /api/cockpit/search + UI 钩子（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const get = (port, p) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p, agent: false }, (res) => {
    const c = []; res.on('data', (x) => c.push(x));
    res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
  }).on('error', reject);
});
const long = (s) => s + '补充说明'.repeat(60); // > 200 字

// 10 条：4 经验（其中 1 条 auto-harvest 噪音）、4 教训（3 条重复）、2 规则
function seed(dir) {
  fs.writeFileSync(path.join(dir, 'experiences_data.json'), JSON.stringify([
    { id: 'E1', scene: '运行 node --test 测试验证', trap: '只看退出码不看断言', howToSucceed: '核对全绿', hits: 1, createdAt: '2026-12-01T00:00:00Z' },
    { id: 'E2', scene: '写入 json 文件落盘', trap: '编码丢字', howToSucceed: long('逐字确认内容'), hits: 5, createdAt: '2026-12-02T00:00:00Z' },
    { id: 'E3', scene: '改 proxy 路由端点', trap: '漏接口令', howToSucceed: '走命名路由表', hits: 0, createdAt: '2026-12-03T00:00:00Z' },
    { id: 'E4', scene: '调用 bash 执行步骤时', trap: 'Error: boom\n    at run (/x/y.mjs:1:2)', howToSucceed: '先查证', source: 'auto-harvest:bash', hits: 0, createdAt: '2026-12-04T00:00:00Z' },
  ]));
  fs.writeFileSync(path.join(dir, 'scold_lessons.json'), JSON.stringify([
    { id: 'L1', ts: '2026-12-05T00:00:00Z', userScold: '别再碰红线 world_facade' },
    { id: 'L2', ts: '2026-12-06T00:00:00Z', userScold: '别再碰红线 world_facade！' },
    { id: 'L3', ts: '2026-12-07T00:00:00Z', userScold: '别再碰红线 world_facade' },
    { id: 'L4', ts: '2026-12-08T00:00:00Z', userScold: '页面按钮要能点' },
  ]));
  fs.writeFileSync(path.join(dir, 'custom_rules.json'), JSON.stringify([
    { id: 'R1', text: '回答短一点', enabled: true, ts: '2026-12-09T00:00:00Z' },
    { id: 'R2', text: '必须先测试验证再汇报', enabled: true, ts: '2026-12-09T01:00:00Z' },
  ]));
}

test('综合搜索端到端：关键词 / facets / 去噪 / 折叠 / 4 种排序 / 分页', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-search-')); seed(dir);
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start();
  console.log = log;
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const S = async (qs = '') => { const r = await get(port, '/api/cockpit/search' + (qs ? `?${qs}` : '')); assert.equal(r.status, 200); assert.equal(r.json.ok, true); return r.json; };

  // 去噪：默认 cleanOnly，auto-harvest 被滤；折叠：3 条重复教训 → 1 条 ×3
  const clean = await S();
  assert.equal(clean.total, 7); // 3 经验 + 2 教训（折叠后）+ 2 规则
  assert.deepEqual(clean.facets.kind, { experience: 3, lesson: 2, rule: 2 });
  const red = clean.items.find((x) => x.text.includes('红线'));
  assert.equal(red.repeatCount, 3); assert.equal(red.severity, 'high'); assert.equal(red.kind, 'lesson');
  const noisy = await S('cleanOnly=false');
  assert.equal(noisy.total, 8); assert.equal(noisy.facets.kind.experience, 4);
  assert.ok(noisy.items.some((x) => x.source === 'auto-harvest:bash'));

  // 4 维 facets
  assert.deepEqual(clean.facets.lengthBucket, { short: 6, medium: 0, long: 1 });
  assert.deepEqual(clean.facets.severity, { high: 1, medium: 2, low: 4 });
  assert.equal(clean.facets.scene['测试验证'], 2); assert.equal(clean.facets.scene['文件读写'], 1);
  assert.equal(clean.facets.scene['路由协议'], 1); assert.equal(clean.facets.scene['架构红线'], 1);
  assert.equal(clean.facets.scene['界面交互'], 1);
  assert.equal(Object.values(clean.facets.scene).reduce((a, b) => a + b, 0), 7);

  // 关键词 + 组合过滤
  const kw = await S('q=' + encodeURIComponent('测试验证'));
  assert.equal(kw.matched, 2); assert.ok(kw.items.every((x) => x.text.includes('测试验证')));
  assert.equal((await S('kind=rule')).matched, 2);
  assert.equal((await S('lengthBucket=long')).items[0].id, 'E2');
  assert.equal((await S('severity=high&kind=lesson')).matched, 1);
  assert.equal((await S('scene=' + encodeURIComponent('文件读写'))).matched, 1);
  assert.equal((await S('q=zzz-no-such')).matched, 0);

  // 4 种排序
  const ids = async (sort) => (await S('sort=' + sort)).items.map((x) => x.id);
  const recent = await ids('recent'); assert.equal(recent[0], 'R2'); assert.equal(recent[recent.length - 1], 'E1');
  assert.equal((await ids('hits'))[0], 'E2'); // hits 5 + repeat 1 = 6 > L3 的 0 + 3
  const hitsItems = (await S('sort=hits')).items;
  for (let i = 1; i < hitsItems.length; i++) assert.ok(hitsItems[i - 1].hits + hitsItems[i - 1].repeatCount >= hitsItems[i].hits + hitsItems[i].repeatCount);
  assert.equal((await ids('severity'))[0], 'L3');
  const shortest = (await S('sort=shortest')).items;
  for (let i = 1; i < shortest.length; i++) assert.ok(shortest[i - 1].length <= shortest[i].length);
  assert.equal(shortest[shortest.length - 1].id, 'E2');

  // 分页
  const p1 = await S('pageSize=3&page=1'), p3 = await S('pageSize=3&page=3'), p9 = await S('pageSize=3&page=9');
  assert.equal(p1.items.length, 3); assert.equal(p1.pages, 3); assert.equal(p3.items.length, 1); assert.equal(p9.page, 3);
  assert.equal(new Set([...p1.items, ...(await S('pageSize=3&page=2')).items, ...p3.items].map((x) => x.id)).size, 7);
});

test('UI 钩子齐全且 world_facade 未动', () => {
  const html = fs.readFileSync(path.join(root, 'cage-app', 'user_ui.html'), 'utf8');
  for (const id of ['globalSearchInput', 'globalSearchPanel', 'scoldSubSearch', 'ruleSubSearch', 'summonBar']) assert.ok(html.includes(`id="${id}"`), id);
  assert.ok(html.includes('Ctrl+K') && /key\.toLowerCase\(\) === 'k'/.test(html));
  assert.ok(html.includes('/api/cockpit/search'));
  const facade = path.join(root, 'core', 'world_facade.mjs');
  if (fs.existsSync(facade)) {
    const fSrc = fs.readFileSync(facade, 'utf8');
    assert.ok(!fSrc.includes('cockpit_search') && fSrc.split(/\r?\n/).length <= 220, 'world_facade.mjs 未被改动或膨胀');
  }
  const src = fs.readFileSync(path.join(root, 'cage-app', 'cockpit_search.mjs'), 'utf8');
  assert.ok(!/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(src), '不得有空 catch');
  assert.ok(!/split\('\\n'\)/.test(src));
});
