// T1/T3/T4 聊天路径 system 注入对抗测试：全部在 os.tmpdir() 全新 dataDir 里跑，绝不碰 D:/newtype/data 的样例。
// T1 注入闭环 + 优先级预算（dropped 审计）；T3 冷启动去重 + 非空「正解/应做」；T4 冷热分层抗遗忘（高频铁律不被 FIFO 挤掉）。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCageApp } from '../cage-app/proxy.mjs';
import { addLesson, pickLessons, packByPriority, deriveFix } from '../cage-app/builtin_locks.mjs';

process.env.CAGE_WARDEN_TOKEN = 'cage-t1t4-test-warden-token';

function reqJson(port, method, urlPath, body = null) {
  return new Promise((resolve, reject) => {
    const raw = body ? JSON.stringify(body) : null;
    const headers = { 'x-warden-token': process.env.CAGE_WARDEN_TOKEN, ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}) };
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (raw) req.end(raw); else req.end();
  });
}

/** 假上游：收下转发后的请求体（含被笼子注入后的 system），返回一条最简 JSON 回复 */
async function startUpstream(t) {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try { received.push(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { received.push(null); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: '已查证 cage-app/builtin_locks.mjs' }, finish_reason: 'stop' }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections?.(); });
  return { port: server.address().port, received };
}

const freshDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 't1t4-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const readJ = (dir, f, d = []) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return d; } };
const sysText = (body) => [typeof body?.system === 'string' ? body.system : '', ...(body?.messages || []).filter((m) => m?.role === 'system').map((m) => String(m.content))].join('\n');
async function boot(t, dir) {
  const up = await startUpstream(t);
  const app = createCageApp({ dataDir: dir, upstream: `http://127.0.0.1:${up.port}/v1`, port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(() => app.stop());
  return { up, port };
}
const chat = (port, text = '帮我看看这个问题') => reqJson(port, 'POST', '/v1/chat/completions', { model: 'ds-v4', messages: [{ role: 'user', content: text }] });
/** 取出 system 里 [错题本 块的编号行（遇到下一个 [ 块头就停） */
const lessonLines = (system) => {
  const ls = system.split(/\r?\n/); const i = ls.findIndex((l) => l.startsWith('[错题本'));
  if (i < 0) return [];
  const out = []; for (let k = i + 1; k < ls.length && /^\d+\. /.test(ls[k]); k++) out.push(ls[k]);
  return out;
};
/** 从 live_traces.json 里捞出所有 `dropped:[...]` 审计记录里的块名 */
const droppedFromTraces = (dir) => {
  const names = [];
  for (const r of readJ(dir, 'live_traces.json')) {
    for (const rec of [...(r.request || []), ...(r.response || [])]) {
      for (const c of rec.changes || []) {
        if (c.field !== 'traceNoteFull') continue;
        const m = /dropped:(\[[^\]]*\])/.exec(String(c.after || '').replace(/\\"/g, '"'));
        if (m) names.push(...JSON.parse(m[1]));
      }
    }
  }
  return names;
};

test('纯函数：20 块超预算压力场景，低优块排在前面也挤不掉 错题本/护栏/AUDIT，被丢的块名必进 dropped', () => {
  const blk = (head, n) => [head, `${'填充'.repeat(n / 2)}`];
  const out = [];
  for (let i = 0; i < 16; i++) out.push(...blk(`[低优上下文摘要${i}]`, 400)); // 16 块低优，排在最前面
  out.push(...blk('[开源经验库 · 不准重踩]', 400), ...blk('[用户自定义规则 · 必须遵守]', 400));
  out.push(...blk('[自学习进化护栏 · 硬规则]', 300), ...blk('[错题本 · 用户曾为此骂过你]', 300), ...blk('[AUDIT 全量审查模式]', 200));
  assert.ok(out.join('\n').length > 4800 * 1.5, '压力场景必须真超预算');
  const { text, dropped } = packByPriority(out, 4800);
  for (const must of ['[错题本', '[自学习进化护栏', '[AUDIT']) assert.ok(text.includes(must), `${must} 必须被优先保住`);
  assert.ok(dropped.length >= 5, `超预算必须有块被丢/被截，实际 dropped=${JSON.stringify(dropped)}`);
  assert.ok(dropped.some((n) => n.startsWith('低优上下文摘要')), '被挤掉的低优块必须点名');
  assert.ok(!dropped.some((n) => /^(错题本|自学习进化护栏|AUDIT)/.test(n)), '高优块绝不能出现在 dropped');
  assert.ok(text.length <= 4800, `装入结果不得超预算，实际 ${text.length}`);
  const kept = packByPriority(out.slice(-6), 4800);
  assert.deepEqual(kept.dropped, [], '没超预算时 dropped 必须为空，不能谎报');
});

test('纯函数：冷热分层取数 + 应做推导 + 同主题合并累加 freq', (t) => {
  const dir = freshDir(t);
  assert.equal(addLesson(dir, 'tmd 你又跳过测试，不准再这样！', '不准'), true);
  assert.equal(addLesson(dir, '1. tmd，你又跳过测试 不准再这样', '不准'), null, '标点/编号不同的同一句必须合并');
  assert.equal(addLesson(dir, '“TMD 你又跳过测试，不准再这样…”', '不准'), null);
  const list = readJ(dir, 'scold_lessons.json');
  assert.equal(list.length, 1); assert.equal(list[0].freq, 3);
  const mk = (i) => ({ userScold: `不准${String.fromCharCode(0x4e00 + i * 40, 0x4e01 + i * 40, 0x4e02 + i * 40, 0x4e03 + i * 40, 0x4e04 + i * 40, 0x4e05 + i * 40)}`, freq: 1 });
  const all = [{ userScold: '最早的高频铁律', freq: 4 }, ...Array.from({ length: 25 }, (_, i) => mk(i))];
  const picked = pickLessons(all, 12);
  assert.equal(picked.length, 12);
  assert.equal(picked[0].userScold, '最早的高频铁律', '高频铁律必须排第一且入选');
  assert.deepEqual(picked.slice(1).map((l) => l.userScold), all.slice(-11).map((l) => l.userScold), '其余名额用最近的补足');
  assert.match(deriveFix({ userScold: '你又说测试通过了' }), /真跑测试/);
  assert.match(deriveFix({ userScold: '把数据库的表删了' }), /请用户确认/);
  assert.match(deriveFix({ userScold: '说人话，别堆代码' }), /大白话/);
  assert.match(deriveFix({ userScold: '烦死了' }), /先查证事实与红线/);
  assert.equal(deriveFix({ userScold: '烦', fix: '自带正解' }), '自带正解');
  assert.equal(deriveFix({ userScold: '烦', howToSucceed: '用 howToSucceed' }), '用 howToSucceed');
});

test('T1 端到端：5 条爆粗骂句导入 → 真实请求注入 [错题本；超预算时高优保住、低优进 dropped 审计', async (t) => {
  const dir = freshDir(t);
  const { up, port } = await boot(t, dir);
  const scolds = [
    '你个废物又跳过测试还说通过了，不准再这样',
    'tmd 改完代码没重启服务，垃圾操作',
    '滑跪道歉一堆屁话，一点用没有，长记性行不行',
    '不许擅自把数据库的表删掉，蠢货',
    '说人话别堆黑话，弱智一样的回复，不准再犯',
  ];
  const imp = await reqJson(port, 'POST', '/api/import-dialog', { text: scolds.map((s, i) => `${i + 1}. ${s}`).join('\n') });
  assert.equal(imp.status, 200);
  assert.equal(JSON.parse(imp.text).added, 5, '5 条互不相同的骂句必须全部入账');
  // 压力：30 条自定义规则(每条 200 字，优先级 70) + 护栏(优先级 100)，把 system 顶过 4800 预算
  fs.writeFileSync(path.join(dir, 'custom_rules.json'), JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ id: `r${i}`, enabled: true, text: `规则${i}：${'必须遵守的压力填充文字'.repeat(20)}` }))));
  fs.writeFileSync(path.join(dir, 'evolved_guards.json'), JSON.stringify([{ enabled: true, role: 'ALL', rule: '护栏哨兵：禁止未经验证宣称完成' }]));
  const r = await chat(port);
  assert.equal(r.status, 200);
  const sys = sysText(up.received.at(-1));
  assert.ok(sys.includes('[错题本'), '上游收到的 system 必须含 [错题本');
  assert.ok(sys.includes('[自学习进化护栏'), '超预算时护栏必须被优先保住');
  assert.ok(sys.includes('护栏哨兵'), '护栏正文不能被截');
  assert.equal(lessonLines(sys).length, 5, '5 条错题必须全部在注入里');
  const trace = readJ(dir, 'live_traces.json');
  assert.ok(trace.length >= 1, 'live_traces.json 必须落盘');
  const injected = JSON.stringify(trace);
  assert.ok(injected.includes('错题本'), 'live_traces.json 的 system 注入里必须有 [错题本');
  assert.match(injected, /指令遵从天花板预算裁剪/);
  const dropped = droppedFromTraces(dir);
  assert.ok(dropped.length >= 1, `超预算必须有 dropped 审计记录，实际 ${JSON.stringify(dropped)}`);
  assert.ok(!dropped.some((n) => /^(错题本|自学习进化护栏|AUDIT)/.test(n)), `高优块不得被丢：${JSON.stringify(dropped)}`);
});

test('T3 冷启动去重：脏聊天记录重复 5 次同一件事只占 1 位且 freq 累加；注入无空「正解」且每条错题带 → 应做：', async (t) => {
  const dir = freshDir(t);
  const { up, port } = await boot(t, dir);
  fs.writeFileSync(path.join(dir, 'experiences_data.json'), JSON.stringify([
    { scene: '改完代码要验证', trap: '没跑测试就汇报完成', howToSucceed: '' },
    { scene: '设计架构', trap: '把世界模型缩成死查表', howToSucceed: '   ', thinkingAngle: '让世界模型自主运转' },
    { title: '空字段经验', trap: '随手改' },
  ]));
  const dirty = [
    '你好，今天天气不错', '帮我看看这个报错', '谢谢',
    ...Array.from({ length: 5 }, (_, i) => `${i + 1}. 你又跳过测试就说通过了，不准再这样！！${'！'.repeat(i)}`),
    '- “改数据库之前不许不问我，tmd”', '正常的一句话，没有情绪', '再说一遍，说人话别堆代码，蠢',
  ].join('\r\n');
  const imp = JSON.parse((await reqJson(port, 'POST', '/api/import-dialog', { text: dirty })).text);
  assert.equal(imp.added, 3, `5 次同一件事 + 2 条不同骂句 = 3 个位，实际 added=${imp.added}`);
  assert.equal(imp.merged, 4, '其余 4 次重复必须合并而不是新增');
  const list = readJ(dir, 'scold_lessons.json');
  assert.equal(list.length, 3);
  assert.equal(list.find((l) => /跳过测试/.test(l.userScold)).freq, 5, '同一件事骂 5 次 freq 必须累加到 5');
  await chat(port);
  const sys = sysText(up.received.at(-1));
  const lines = lessonLines(sys);
  assert.equal(lines.length, 3, '注入里同一件事只能占 1 位');
  assert.equal(lines.filter((l) => /跳过测试/.test(l)).length, 1);
  assert.ok(lines.every((l) => l.includes('→ 应做：') && !/→ 应做：\s*$/.test(l)), `每条错题都必须带非空 → 应做：${lines.join('|')}`);
  assert.match(lines.find((l) => /跳过测试/.test(l)), /🔥×5/);
  assert.match(lines.find((l) => /跳过测试/.test(l)), /先真跑测试拿实际输出再汇报/);
  assert.match(lines.find((l) => /数据库/.test(l)), /改数据前先停下请用户确认/);
  assert.ok(!sys.includes('正解「」'), '注入文本绝不允许空的 正解「」');
  assert.ok(sys.includes('正解「让世界模型自主运转」'), 'howToSucceed 为空回退 thinkingAngle');
  assert.ok(sys.includes('正解「先读源码与真跑测试再动」'), 'thinkingAngle 也没有时回退默认正解');
});

test('T4 冷热分层抗遗忘：最早入库的 freq:4 铁律，被 25 条新骂句追加后仍稳留在 system 注入里', async (t) => {
  const dir = freshDir(t);
  const { up, port } = await boot(t, dir);
  const hot = { id: 'sc-hot', ts: '2020-01-01T00:00:00.000Z', userScold: '不准说没测过的东西通过了，铁律哨兵', triggeredRule: '不准', freq: 4 };
  fs.writeFileSync(path.join(dir, 'scold_lessons.json'), JSON.stringify([hot]));
  const topics = ['缓存', '路由', '日志', '权限', '备份', '迁移', '索引', '队列', '签名', '限流', '回滚', '压缩', '分页', '加密', '监控', '告警', '部署', '配置', '证书', '网关', '调度', '事务', '锁表', '连接池', '序列化'];
  const text = topics.map((x, i) => `${i + 1}. 你个垃圾，${x}那块又漏掉了${String.fromCharCode(0x4e00 + i * 7)}${String.fromCharCode(0x5000 + i * 11)}，不准再犯`).join('\n');
  const imp = JSON.parse((await reqJson(port, 'POST', '/api/import-dialog', { text })).text);
  assert.equal(imp.added, 25, `25 条各不相同的骂句必须全部新增，实际 ${imp.added}`);
  const all = readJ(dir, 'scold_lessons.json');
  assert.equal(all.length, 26);
  assert.equal(all[0].userScold, hot.userScold, '高频铁律是库里最早一条（旧 FIFO slice(-12) 必掉）');
  await chat(port);
  const sys = sysText(up.received.at(-1));
  const lines = lessonLines(sys);
  // Lean 式情境触发：库 >6 条时只注入「≤3 条高频铁律 + 与当前问题真相关的错题」，总数 ≤6；与当前问题无关的 25 条旧骂句不再硬塞满 12 位
  assert.ok(lines.length >= 1 && lines.length <= 6, `错题本按情境精挑，最多 6 位，实际 ${lines.length}`);
  assert.ok(lines[0].includes('铁律哨兵') && lines[0].includes('🔥×4'), `高频铁律必须稳稳留在第 1 位：${lines[0]}`);
  assert.ok(sys.includes('铁律哨兵'));
  assert.ok(lines.length < 12, '不再把与当前问题无关的新骂句一股脑灌满 12 位');
});
