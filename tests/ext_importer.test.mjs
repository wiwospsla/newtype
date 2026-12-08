import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { detectFormat, importExternalToExperiences } from '../cage-app/ext_importer.mjs';
import { buildExperienceTree, queryExperienceTree } from '../cage-app/exp_tree.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const WARDEN = 'ext-importer-test-warden-token';
process.env.CAGE_WARDEN_TOKEN = WARDEN;

// 全部落在 os.tmpdir() 里，跑完即删；dataDir 放在子目录里，后台巡检报告也只写进这个子目录
function tmpDataDir(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-importer-'));
  const dataDir = path.join(base, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return { base, dataDir };
}
const readCards = (dataDir) => {
  try { const a = JSON.parse(fs.readFileSync(path.join(dataDir, 'experiences_data.json'), 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; }
};
const cases = {
  json: JSON.stringify([
    { scene: '外部 JSON 里用 question 字段描述的场景', pitfall: '直接手抄会漏掉雷区字段', answer: '统一映射成标准经验卡' },
    { title: 'JSON 里只给 title 的第二条场景', warning: '不要丢掉出处', how_to_succeed: '自动补上外部来源' },
  ]),
  csv: '场景,雷区,正解\n"CSV 里带,逗号的场景","不要用逗号裸切列","用引号状态机切"\n"多行字段场景","别把换行吞掉","按记录切分"\n',
  md: '## Markdown 二级标题拆出的场景\n- 雷区：不要按空行硬拆\n- 正解：按二级标题拆条\n\n## 另一个 Markdown 场景\n正文说明会被当成正解。\n',
  sql: "INSERT INTO experiences_data VALUES(1,'SQLite dump 无列名场景 a,b','千万不要手工抄值','按 VALUES 元组解析');\n"
    + "INSERT INTO experiences_data (scene,trap,howToSucceed) VALUES('SQLite dump 有列名场景','别靠列顺序猜','按列名映射');\n",
};

test('① 四种格式自动识别：JSON / CSV / Markdown / SQLite .dump 一次全认对', () => {
  assert.equal(detectFormat(cases.json), 'json');
  assert.equal(detectFormat(cases.csv), 'csv');
  assert.equal(detectFormat(cases.md), 'md');
  assert.equal(detectFormat(cases.sql), 'sql');
});

test('② JSON 免重跑导入：映射成标准卡 + 立刻被经验树检索到 + 重复导入自动去重', async (t) => {
  const { dataDir } = tmpDataDir(t);
  const r = importExternalToExperiences({ dataDir, content: cases.json, source: '旧系统导出.json' });
  assert.deepEqual({ ...r, ok: true }, { ok: true, formatDetected: 'json', imported: 2, skippedDuplicates: 0, total: 2 });
  const cards = readCards(dataDir);
  assert.equal(cards.length, 2);
  for (const c of cards) {
    assert.match(c.contentHash, /^[0-9a-f]{12}$/, '每张卡必须带 12 位 contentHash（内容寻址：改一个字哈希就变）');
    assert.equal(c.schemaVersion, 1);
    assert.ok(c.thinkingAngle, '标准卡必须带思考角度，不能黑箱');
    assert.ok(c.sources.includes('旧系统导出.json'), '外部来源必须留成出处，禁止无出处经验');
  }
  assert.equal(cards[0].scene, '外部 JSON 里用 question 字段描述的场景');
  assert.equal(cards[0].trap, '直接手抄会漏掉雷区字段', 'pitfall 要能映射到 trap');
  assert.equal(cards[0].howToSucceed, '统一映射成标准经验卡', 'answer 要能映射到 howToSucceed');
  assert.equal(cards[1].trap, '不要丢掉出处', 'warning 要能映射到 trap');
  assert.equal(cards[1].howToSucceed, '自动补上外部来源', 'how_to_succeed 下划线字段也要认');

  // 免重跑：文件写完立刻就能被 exp_tree 的树与检索看到（没有第二次运行、没有重启）
  const tree = buildExperienceTree(dataDir);
  assert.equal(tree.totalNodes, 2, '经验树节点数必须立刻等于导入后的条数');
  const hits = queryExperienceTree(dataDir, '外部 JSON 里用 question 字段描述的场景 漏掉雷区', 5);
  assert.ok(hits.length >= 1, '刚导入的经验必须马上能被检索到');
  assert.match(hits[0].trap, /漏掉雷区字段/);

  const again = importExternalToExperiences({ dataDir, content: cases.json, source: '旧系统导出.json' });
  assert.equal(again.imported, 0, '同样内容再导一次必须 0 新增');
  assert.equal(again.skippedDuplicates, 2, '同样内容再导一次必须按 contentHash 去重');
  assert.equal(again.total, 2, '去重后总数不变');
  assert.equal(readCards(dataDir).length, 2);
});

test('③ CSV 正确解析引号与逗号：引号里的逗号不切列，四条记录全部落库', async (t) => {
  const { dataDir } = tmpDataDir(t);
  const r = importExternalToExperiences({ dataDir, content: cases.csv, source: '外部库导出.csv' });
  assert.equal(r.formatDetected, 'csv');
  assert.equal(r.imported, 2);
  const cards = readCards(dataDir);
  assert.equal(cards[0].scene, 'CSV 里带,逗号的场景', '引号里的逗号必须原样保留，绝不能被切成两列');
  assert.equal(cards[0].trap, '不要用逗号裸切列');
  assert.equal(cards[0].howToSucceed, '用引号状态机切');
  assert.equal(cards[1].scene, '多行字段场景');
  assert.equal(cards[1].trap, '别把换行吞掉');
  assert.ok(queryExperienceTree(dataDir, 'CSV 里带,逗号 切列', 3).length >= 1, 'CSV 导入的经验也必须马上可检索');
});

test('④ Markdown 按 ## 标题 / - 列表拆条', async (t) => {
  const { dataDir } = tmpDataDir(t);
  const r = importExternalToExperiences({ dataDir, content: cases.md, source: '笔记.md' });
  assert.equal(r.formatDetected, 'md');
  assert.equal(r.imported, 2);
  const cards = readCards(dataDir);
  assert.equal(cards[0].scene, 'Markdown 二级标题拆出的场景');
  assert.equal(cards[0].trap, '不要按空行硬拆', '- 列表里的「雷区：」要归到 trap');
  assert.equal(cards[0].howToSucceed, '按二级标题拆条', '- 列表里的「正解：」要归到 howToSucceed');
  assert.equal(cards[1].scene, '另一个 Markdown 场景');
  assert.match(cards[1].howToSucceed, /正文说明会被当成正解/);

  // 没有 ## 标题时按 - 列表逐条拆（老笔记常见格式）
  const flat = '- 别把外部经验堆成一篇没有条目的日记\n- 正解：每条经验都要能单独检索\n';
  const r2 = importExternalToExperiences({ dataDir, content: flat, source: '散装列表.md' });
  assert.equal(r2.formatDetected, 'md');
  assert.equal(r2.imported, 2, '纯 - 列表也要能逐条拆出来');
  const all = readCards(dataDir);
  assert.ok(all.some((c) => /别把外部经验堆成一篇没有条目的日记/.test(c.trap)), '列表里带「别」的条目要变成雷区');
});

test('⑤ SQLite .dump：无列名按内容补位、有列名按列名映射，全部免重跑落库', async (t) => {
  const { dataDir } = tmpDataDir(t);
  const r = importExternalToExperiences({ dataDir, content: cases.sql, source: 'old.sql' });
  assert.equal(r.formatDetected, 'sql');
  assert.equal(r.imported, 2);
  const cards = readCards(dataDir);
  const positional = cards.find((c) => /无列名场景/.test(c.scene));
  const named = cards.find((c) => /有列名场景/.test(c.scene));
  assert.ok(positional && named, '两条 INSERT 都必须解析成卡');
  assert.match(positional.trap, /千万不要手工抄值/, '没列名时按内容启发式认出雷区列');
  assert.equal(positional.howToSucceed, '按 VALUES 元组解析');
  assert.match(positional.scene, /a,b/, '引号里带逗号的值必须整体保留');
  assert.equal(named.trap, '别靠列顺序猜', '有列名时必须按列名映射');
  assert.equal(named.howToSucceed, '按列名映射');
  assert.ok(queryExperienceTree(dataDir, 'SQLite dump 有列名场景 列顺序', 3).length >= 1, 'dump 里的经验必须马上可查');
});

test('⑥ 混合导入：四种格式导入同一库，总数累加、脏数据丢弃、经验树立即可查', async (t) => {
  const { dataDir } = tmpDataDir(t);
  let total = 0;
  for (const [fmt, content] of Object.entries(cases)) {
    const r = importExternalToExperiences({ dataDir, content, source: `混合-${fmt}` });
    assert.equal(r.ok, true);
    assert.equal(r.formatDetected, fmt);
    total += r.imported;
    assert.equal(r.total, total, `${fmt} 导入后总数必须是累加值`);
  }
  assert.equal(total, 8, '4 种格式各 2 条，共 8 条');
  // 脏数据（空内容 / 没有场景也没有雷区）绝不能进库
  const dirty = importExternalToExperiences({ dataDir, content: JSON.stringify([{ foo: 'bar' }, { scene: '' }]), source: '脏数据' });
  assert.equal(dirty.imported, 0);
  assert.equal(readCards(dataDir).length, 8);
  assert.throws(() => importExternalToExperiences({ dataDir, content: '   ' }), /content 为空/);
  assert.throws(() => importExternalToExperiences({ content: '[]' }), /缺少 dataDir/);
  assert.equal(buildExperienceTree(dataDir).totalNodes, 8);
});

function reqJson(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = body === null ? null : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port, method, path: urlPath,
      headers: { ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}), ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(raw ?? undefined);
  });
}

test('⑦ POST /api/import-external：没口令 403 拦死且一个字节都不写，有口令 200 通过并立即可检索', async (t) => {
  const { dataDir } = tmpDataDir(t);
  const app = createCageApp({ upstream: 'http://127.0.0.1:1/v1', dataDir, port: 0 });
  const { port } = await app.start();
  t.after(() => app.stop());

  // ① 裸请求（囚犯在 bash 里 curl 不带任何凭据）一律 403，且库里不留痕迹
  const naked = await reqJson(port, 'POST', '/api/import-external', { format: 'auto', content: cases.json, source: '匿名' });
  assert.equal(naked.status, 403);
  assert.equal(JSON.parse(naked.text).error, 'warden_token_required');
  assert.equal(readCards(dataDir).length, 0, '被 403 拦下的导入绝不许写库');

  // ② 伪造口令头同样 403
  const forged = await reqJson(port, 'POST', '/api/import-external', { content: cases.csv }, { 'x-warden-token': 'i-am-inmate' });
  assert.equal(forged.status, 403);

  // ③ 真口令 200：返回 { ok, formatDetected, imported, skippedDuplicates, total }
  const ok = await reqJson(port, 'POST', '/api/import-external', { format: 'auto', content: cases.json, source: '外部库' }, { 'x-warden-token': WARDEN });
  assert.equal(ok.status, 200);
  const body = JSON.parse(ok.text);
  assert.equal(body.ok, true);
  assert.equal(body.formatDetected, 'json');
  assert.equal(body.imported, 2);
  assert.equal(body.skippedDuplicates, 0);
  assert.equal(body.total, 2);

  // ④ 显式指定 format 也要生效（不靠 auto 猜）
  const sql = await reqJson(port, 'POST', '/api/import-external', { format: 'sql', content: cases.sql, source: '外部库' }, { 'x-warden-token': WARDEN });
  assert.equal(sql.status, 200);
  assert.equal(JSON.parse(sql.text).formatDetected, 'sql');
  assert.equal(JSON.parse(sql.text).total, 4);

  // ⑤ 再导一次同样内容（同一个来源标签）：0 新增、全去重、总数不动
  const dup = await reqJson(port, 'POST', '/api/import-external', { format: 'auto', content: cases.json, source: '外部库' }, { 'x-warden-token': WARDEN });
  assert.equal(JSON.parse(dup.text).imported, 0);
  assert.equal(JSON.parse(dup.text).skippedDuplicates, 2);
  assert.equal(JSON.parse(dup.text).total, 4);

  // ⑥ 不用重启、不用重跑任务：GET /api/exp-tree 立刻查得到刚导进来的经验
  const tree = await reqJson(port, 'GET', '/api/exp-tree?q=' + encodeURIComponent('SQLite dump 有列名场景 列名映射'));
  assert.equal(tree.status, 200);
  const treeBody = JSON.parse(tree.text);
  assert.equal(treeBody.tree.totalNodes, 4);
  assert.ok(treeBody.hits.length >= 1, '经验树立即可查：导入完立刻能从 /api/exp-tree 检索到');
  assert.match(JSON.stringify(treeBody.hits), /按列名映射/);

  // ⑦ 空内容必须 400 而不是静默成功
  const empty = await reqJson(port, 'POST', '/api/import-external', { content: '  ' }, { 'x-warden-token': WARDEN });
  assert.equal(empty.status, 400);
  assert.equal(JSON.parse(empty.text).ok, false);
});
