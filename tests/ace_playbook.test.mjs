// tests/ace_playbook.test.mjs — 「功能 + 透明面板 + 0经验说明」三件套同轮齐备的硬回归（零外部依赖 · 纯 node:test · 全跑在 os.tmpdir()）
// ① ACE 增量原子账本：缺诱人错路/空泛口号一律 missing_contrastive_trap 拒收；合格对比分叉增量入库；同分叉只合并计数不覆盖原边界细节；
//    harmfulCount 超标自动 archived:true 降级归档（绝不删除）
// ② POST /api/playbook/cheatsheet（只读、免写口令）按问题导出 Top-K 外部纯提示词活作弊单（含自检钩子、不含任何代理代码）
// ③ openaiToAnthropicBody 对 claude-sonnet-5-5 自动剥离非默认 temperature（真机 400 坑），其他模型原样保留
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCageApp } from '../cage-app/proxy.mjs';
import { upsertDeltaEntry, feedbackEntry, buildExternalCheatsheet, readPlaybook, PLAYBOOK_FILE } from '../cage-app/ace_playbook.mjs';
import { openaiToAnthropicBody } from '../cage-app/model_router.mjs';

process.env.CAGE_WARDEN_TOKEN = 'ace-playbook-test-warden-token';

const tmpDataDir = (t, tag) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cage-${tag}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const readBook = (dataDir) => JSON.parse(fs.readFileSync(path.join(dataDir, PLAYBOOK_FILE), 'utf8'));

function reqJson(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = body ? JSON.stringify(body) : null;
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: { ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}), ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    if (raw) req.end(raw); else req.end();
  });
}
function startFakeUpstream(t) {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"choices":[{"message":{"role":"assistant","content":"好"}}]}'); });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      t.after(() => { server.close(); server.closeAllConnections?.(); });
      resolve({ port: server.address().port });
    });
  });
}
const TOKEN = process.env.CAGE_WARDEN_TOKEN;
const AUTH = { 'x-warden-token': TOKEN };

/* ==================== ① ACE 增量原子账本：空泛口号拒收 / 增量入库 / 同分叉合并 / 超标归档不删除 ==================== */
test('① ACE 账本：缺诱人错路或空泛口号一律 missing_contrastive_trap 拒收；合格对比分叉增量入库、同分叉只合并计数不覆盖；带偏超标自动归档不删除', (t) => {
  const dataDir = tmpDataDir(t, 'ace-book');

  // --- 空泛口号/缺诱人错路：一条都不许进账本（绝不靠「注意/小心」占位） ---
  const slogan = upsertDeltaEntry(dataDir, { trigger: '写代码前', temptingTrap: '注意', action: '小心一点' });
  assert.equal(slogan.ok, false);
  assert.equal(slogan.reason, 'missing_contrastive_trap', '空泛口号必须被 missing_contrastive_trap 拒收');
  const noTrap = upsertDeltaEntry(dataDir, { trigger: '发布线上', action: '先跑一遍全量测试再发布' });
  assert.equal(noTrap.ok, false);
  assert.equal(noTrap.reason, 'missing_contrastive_trap', '缺「诱人错路/失效机制」必须拒收，只给做法不算对比分叉');
  const noAction = upsertDeltaEntry(dataDir, { trigger: '改上游转发', temptingTrap: '把自定义 temperature 透传给上游会 400' });
  assert.equal(noAction.ok, false);
  assert.equal(noAction.reason, 'missing_contrastive_trap', '缺「正解动作」必须拒收（只描述坑不给做法等于没账本）');
  assert.ok(!fs.existsSync(path.join(dataDir, PLAYBOOK_FILE)), '被拒收的条目绝不许落盘出一个半截账本');

  // --- 合格对比分叉：诱人错路 + 分叉决策点 + 正解动作 → 增量入库 ---
  const good = upsertDeltaEntry(dataDir, {
    trigger: '问上游为什么返回 400', temptingTrap: '把非默认 temperature 也透传给 claude-sonnet-5-5', pivotPoint: '报错里出现 does not support non-default temperature',
    action: '转包时对 claude-sonnet-5-5 直接剥离非默认 temperature，其他模型一个字节都不改', anchor: '真机实测 api.lmuai.ai', quoteRef: 'user原话全集#12', helpfulCount: 2, harmfulCount: 0,
  });
  assert.equal(good.ok, true);
  assert.equal(good.action, 'inserted');
  assert.equal(good.entry.archived, false);
  const rec = readBook(dataDir)[0];
  for (const k of ['id', 'trigger', 'temptingTrap', 'pivotPoint', 'action', 'anchor', 'helpfulCount', 'harmfulCount', 'archived', 'quoteRef', 'updatedAt', 'contentHash']) {
    assert.ok(Object.prototype.hasOwnProperty.call(rec, k), `原子条目必须带字段 ${k}`);
  }
  assert.match(rec.id, /^ace-/, '条目必须有稳定 id');
  assert.match(rec.contentHash, /^[0-9a-f]{12}$/, '条目必须有 12 位 contentHash');
  assert.equal(rec.helpfulCount, 2);

  // --- 同分叉点：只合并计数、只补空字段，原 temptingTrap/action/anchor 原文分毫不动（绝不整篇重写覆盖） ---
  const merged = upsertDeltaEntry(dataDir, {
    trigger: '换个说法问同一件事', temptingTrap: '这条更含糊的说法绝不许覆盖原错路原文', pivotPoint: '报错里出现 does not support non-default temperature',
    action: '新版本写法也绝不许覆盖原来的正解动作', anchor: '另一次实测', helpfulCount: 1, harmfulCount: 1,
  });
  assert.equal(merged.ok, true);
  assert.equal(merged.action, 'merged', '同分叉点必须走合并分支，绝不新插一条');
  assert.equal(readBook(dataDir).length, 1, '同分叉点只合并计数，绝不重复入库');
  const after = readBook(dataDir)[0];
  assert.equal(after.helpfulCount, 3, '合并要加计数（2 + 1）');
  assert.equal(after.harmfulCount, 1, '合并要加带偏计数（0 + 1）');
  assert.equal(after.temptingTrap, rec.temptingTrap, '合并绝不覆盖原诱人错路原文');
  assert.equal(after.action, rec.action, '合并绝不覆盖原正解动作原文');
  assert.equal(after.anchor, rec.anchor, '合并绝不覆盖原锚点原文');
  assert.equal(after.contentHash, rec.contentHash, '合并绝不改 contentHash');

  // --- 带偏超标：harmfulCount >= 3 且 > helpfulCount → 自动 archived:true 降级归档，绝不删除 ---
  assert.equal(feedbackEntry(dataDir, after.id, false).harmfulCount, 2);
  const third = feedbackEntry(dataDir, after.id, false);
  assert.equal(third.ok, true);
  assert.equal(third.archived, false, '2 有用 3 带偏还不够：带偏必须多于有用才归档');
  assert.equal(after.helpfulCount, 3);
  const boosted = feedbackEntry(dataDir, after.id, true); // 有用追到 4 条：带偏 3 条不再多于有用 → 别急着归档
  assert.equal(boosted.helpfulCount, 4);
  assert.equal(boosted.harmfulCount, 3);
  assert.equal(boosted.archived, false, '带偏 3 条但有 4 条有用时绝不归档（少数服从证据）');
  // 同分叉点再来一条：只合并计数，原文照样分毫不动（增量演进绝不整篇重写）
  const again = upsertDeltaEntry(dataDir, { ...after, pivotPoint: after.pivotPoint, helpfulCount: 0, harmfulCount: 0 });
  assert.equal(again.action, 'merged');
  assert.equal(again.entry.temptingTrap, rec.temptingTrap, '再合并一次也绝不覆盖原诱人错路原文');
  assert.equal(again.entry.helpfulCount, 4);

  // 再来一条纯净的条目专测归档：3 次带偏 + 0 次有用 → 自动归档
  const target = upsertDeltaEntry(dataDir, {
    trigger: '合并代码前该怎么验证', temptingTrap: '凭印象就说已经验证过，直接合并上线', pivotPoint: '准备点合并按钮之前',
    action: '必须先跑全量测试并贴出真实输出再合并',
  });
  assert.equal(target.action, 'inserted');
  const id = target.entry.id;
  assert.equal(feedbackEntry(dataDir, id, false).archived, false);
  assert.equal(feedbackEntry(dataDir, id, false).archived, false);
  const flipped = feedbackEntry(dataDir, id, false);
  assert.equal(flipped.ok, true);
  assert.equal(flipped.archived, true, 'harmfulCount=3 且 > helpfulCount(0) 必须自动归档');
  assert.equal(flipped.archivedNow, true, '本次必须是「刚被归档」，面板能据此提示');
  const kept = readBook(dataDir).find((x) => x.id === id);
  assert.ok(kept, '归档绝不删除：条目必须还在文件里');
  assert.equal(kept.archived, true);
  assert.ok(kept.action.length > 0 && kept.temptingTrap.length > 0, '归档条目的原文必须原样保留（可随时复议）');

  // 归档后再点有用：只加计数，绝不把已归档的条目偷偷复活成「在役」
  const revive = feedbackEntry(dataDir, id, true);
  assert.equal(revive.helpfulCount, 1);
  assert.equal(revive.archived, true, '归档只降级不删除，也不因为一次点赞就私自复活');
  assert.equal(feedbackEntry(dataDir, 'ace-does-not-exist', true).reason, 'not_found', '找不到的条目如实报 not_found，绝不假装记上了');
  const view = readPlaybook(dataDir);
  assert.equal(view.count, 2, '两条都在账本里（一条在役、一条归档）');
  assert.equal(view.active, 1);
  assert.equal(view.archived, 1);
});

/* ==================== ② 外部纯提示词活作弊单：接口免写口令、按问题导出 Top-K ==================== */
test('② POST /api/playbook/cheatsheet 免写口令按问题导出 Top-K 外部纯提示词活作弊单；账本写入口仍要口令；页面真有「📋 外部活作弊单」抽屉且零明文口令', async (t) => {
  const dataDir = tmpDataDir(t, 'ace-cheat');
  // 账本里两条互不相干的坑：一条讲上游 400，一条讲发布迁移（归档那条不许再被塞进活作弊单）
  const upstreamEntry = upsertDeltaEntry(dataDir, {
    trigger: '问上游为什么返回 400', temptingTrap: '把非默认 temperature 也透传给 claude-sonnet-5-5', pivotPoint: '报错里出现 does not support non-default temperature',
    action: '转包时对 claude-sonnet-5-5 剥离非默认 temperature，其他模型原样保留', anchor: '真机实测', helpfulCount: 5,
  });
  upsertDeltaEntry(dataDir, {
    trigger: '线上发布数据库迁移', temptingTrap: '先迁移再备份，出事无法回滚', pivotPoint: '点发布按钮之前',
    action: '先备份并演练回滚，再按顺序迁移并校验行数', helpfulCount: 3,
  });
  const dead = upsertDeltaEntry(dataDir, {
    trigger: '写周报', temptingTrap: '把没验证的推断写成结论', pivotPoint: '动笔之前', action: '先跑一遍数据再写结论',
  });
  for (let i = 0; i < 3; i++) feedbackEntry(dataDir, dead.entry.id, false); // 带偏 3 次 → 自动归档，不该再出现在活作弊单里
  // 经验库里的老条目（带 trap + howToSucceed）也必须能被检索到
  fs.writeFileSync(path.join(dataDir, 'experiences_data.json'), JSON.stringify([
    { id: 'exp-temp', title: '上游 400 报错排障', scene: '上游 400 报错排障', trap: '带着非默认 temperature 打上游，被上游判定不支持', howToSucceed: '按模型能力开关 temperature，出 400 先看错误体关键词', thinkingAngle: '报错先看错误体再改参数', hits: 4 },
  ], null, 2), 'utf8');

  const up = await startFakeUpstream(t);
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(() => app.stop());

  // 1) 免口令只读生成：0 经验用户一键复制，不该被口令挡在门外
  const r = await reqJson(port, 'POST', '/api/playbook/cheatsheet', { q: 'claude-sonnet-5-5 temperature 400 报错', limit: 2 });
  assert.equal(r.status, 200, '活作弊单接口必须免写口令（只读生成）');
  const d = JSON.parse(r.text);
  assert.equal(d.ok, true);
  assert.equal(d.limit, 2);
  assert.ok(d.count >= 1 && d.count <= 2, `Top-K 必须生效（count=${d.count}）`);
  assert.equal(d.items[0].temptingTrap, upstreamEntry.entry.temptingTrap, '按问题检索时最对口的那条必须排第一');
  assert.match(d.prompt, /诱人错路/, '活作弊单必须是「诱人错路 → 分叉决策点 → 正解动作」结构');
  assert.match(d.prompt, /分叉决策点/);
  assert.match(d.prompt, /正解动作/);
  assert.match(d.prompt, /\[暗设前提X \/ 证伪点 \/ 未查证\]/, '必须带开口前自检钩子');
  assert.ok(!/\.mjs|cage-app|dataDir|127\.0\.0\.1|ace_playbook\.json/.test(d.prompt), '活作弊单必须脱离代理代码：绝不含任何本代理代码/路径/端口');
  assert.ok(!d.items.some((x) => x.id === dead.entry.id), '已归档的条目绝不许再塞进活作弊单（只降级不删除，但不再出战）');

  // 2) limit 真的截断，K 越小给得越少
  const narrow = JSON.parse((await reqJson(port, 'POST', '/api/playbook/cheatsheet', { q: 'claude-sonnet-5-5 temperature 400 报错', limit: 1 })).text);
  assert.equal(narrow.count, 1, 'limit=1 时只给 1 条');
  assert.ok(d.count >= narrow.count);

  // 3) 只读账本视图：免口令，且如实标出在役/归档
  const book = JSON.parse((await reqJson(port, 'GET', '/api/playbook')).text);
  assert.equal(book.ok, true);
  assert.equal(book.count, 3);
  assert.equal(book.archived, 1, '归档条目照样列出来（绝不删除、绝不隐藏）');

  // 4) 写入口照旧要口令：匿名加账本 / 匿名反馈一律 403
  assert.equal((await reqJson(port, 'POST', '/api/playbook/delta', { trigger: '匿名偷加', temptingTrap: '想绕过口令把垃圾塞进账本', action: '这条必须被口令挡住' })).status, 403, '匿名加账本必须 403');
  assert.equal((await reqJson(port, 'POST', '/api/playbook/feedback', { id: upstreamEntry.entry.id, helpful: false })).status, 403, '匿名反馈必须 403');
  // 5) 带口令的加条：空泛口号 422 拒收，合格条目 200 入库
  const badDelta = await reqJson(port, 'POST', '/api/playbook/delta', { trigger: '写代码', temptingTrap: '注意', action: '小心' }, AUTH);
  assert.equal(badDelta.status, 422);
  assert.equal(JSON.parse(badDelta.text).reason, 'missing_contrastive_trap');
  const okDelta = await reqJson(port, 'POST', '/api/playbook/delta', { trigger: '联调接口', temptingTrap: '只看 200 就当联调通过，不看响应体字段', pivotPoint: '拿到响应之后', action: '必须逐字段核对响应体并贴出真实原文' }, AUTH);
  assert.equal(okDelta.status, 200);
  assert.equal(JSON.parse(okDelta.text).action, 'inserted');
  // 6) 带口令的反馈：有用 +1
  const fb = JSON.parse((await reqJson(port, 'POST', '/api/playbook/feedback', { id: upstreamEntry.entry.id, helpful: true }, AUTH)).text);
  assert.equal(fb.ok, true);
  assert.equal(fb.helpfulCount, 6);

  // 7) 页面：顶部真有「📋 外部活作弊单」按钮与抽屉，且零明文口令
  const page = await reqJson(port, 'GET', '/');
  const html = page.text;
  assert.match(html, /📋 外部活作弊单/, '顶部必须有「📋 外部活作弊单」按钮');
  assert.match(html, /id="playbookDrawer"/, '必须有对应抽屉 playbookDrawer');
  assert.match(html, /id="cheatQ"/, '抽屉里必须能输入要问外部 AI 的问题');
  assert.match(html, /\/api\/playbook\/cheatsheet/, '抽屉必须调 POST /api/playbook/cheatsheet 生成');
  assert.match(html, /\/api\/playbook\/feedback/, '挑中条目必须能点 👍有用 / 👎带偏');
  assert.match(html, /navigator\.clipboard/, '必须有一键复制（0 经验不用手抄）');
  assert.ok(!html.includes(app.wardenToken), '页面 HTML 绝不许出现管理口令');
  assert.ok(!html.includes('/api/warden-token'), '页面绝不引用已删除的取口令接口');

  // 8) 纯函数层也能独立生成（脱离代理可用）：没命中时如实给「自己去列诱人错路」的兜底，绝不编
  const empty = buildExternalCheatsheet(tmpDataDir(t, 'ace-empty'), '完全对不上的问题', 6);
  assert.equal(empty.count, 0);
  assert.match(empty.prompt, /诱人错路/, '一条都没命中时也必须给出「先列诱人错路」的兜底动作');
  assert.match(empty.prompt, /暗设前提X/);
});

/* ==================== ③ 真机 400 坑：claude-sonnet-5-5 剥离非默认 temperature ==================== */
test('③ openaiToAnthropicBody 对 claude-sonnet-5-5 自动剥离非默认 temperature（真机 400 坑），其他模型与默认值原样保留', (t) => {
  const base = { messages: [{ role: 'user', content: '为什么偶发 400' }], max_tokens: 64 };
  const claude = openaiToAnthropicBody({ ...base, model: 'claude-sonnet-5-5', temperature: 0.3 });
  assert.equal(claude.temperature, undefined, 'claude-sonnet-5-5 必须剥离非默认 temperature: 0.3（否则上游 400 does not support non-default temperature）');
  assert.ok(!('temperature' in claude), '剥离就是彻底不发这个字段，绝不留 undefined 空位');
  assert.equal(claude.model, 'claude-sonnet-5-5');
  assert.ok(Number(claude.max_tokens) >= 1, 'Anthropic 必填 max_tokens 绝不被顺手删掉');
  assert.equal(openaiToAnthropicBody({ ...base, model: 'Claude-Sonnet-5-5', temperature: 0 }).temperature, undefined, '大小写无关精确匹配 claude-sonnet-5-5（0 也是非默认）');
  assert.equal(openaiToAnthropicBody({ ...base, model: 'claude-sonnet-5-5-mini', temperature: 0.2 }).temperature, 0.2, '精确匹配不误伤 mini 等变体');
  assert.equal(openaiToAnthropicBody({ ...base, model: 'claude-sonnet-5-5', temperature: 1 }).temperature, 1, '等于默认值 1 的照常透传（不动一个字节）');
  assert.equal(openaiToAnthropicBody({ ...base, model: 'claude-sonnet-5-5' }).temperature, undefined, '没给 temperature 就绝不凭空塞一个');
  const other = openaiToAnthropicBody({ ...base, model: 'claude-opus-4-1', temperature: 0.3 });
  assert.equal(other.temperature, 0.3, '别的 Claude 模型必须原样保留 temperature');
  const deepseek = openaiToAnthropicBody({ ...base, model: 'deepseek-chat', temperature: 0.3 });
  assert.equal(deepseek.temperature, 0.3, 'OpenAI 协议模型必须原样保留 temperature');
  const zero = openaiToAnthropicBody({ ...base, model: 'claude-sonnet-5-5', temperature: 0, top_p: 0.9 });
  assert.equal(zero.temperature, undefined, 'temperature:0 也是非默认，必须剥离');
  assert.equal(zero.top_p, 0.9, '只剥离 temperature，top_p 等其他参数一个都不碰');
});
