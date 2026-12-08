// tests/thought_circuits.test.mjs — 三块终极内核端到端：① 经验树免重跑分级+冲突检测 ② 压服厂家出厂预设(BUCK_PASSING) ③ 可移植思维回路引擎
// 全部落在 os.tmpdir()，零外部依赖，起真网关（假上游）跑端到端。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCageApp } from '../cage-app/proxy.mjs';
import { importExternalToExperiences } from '../cage-app/ext_importer.mjs';
import { buildExperienceTree, queryExperienceTree, detectPracticeConflict, promoteExperienceGrade, GRADE_IMPORTED, GRADE_VERIFIED } from '../cage-app/exp_tree.mjs';
import { detectBuckPassingOrPresetSycophancy, BUCK_PASSING } from '../cage-app/cognitive_gate.mjs';
import { distillThoughtCircuit, matchThoughtCircuits, exportThoughtCircuits, importThoughtCircuits, listThoughtCircuits, reinforceThoughtCircuit, crystallizeCircuitFromTrajectory, commitConclusionHash, verifyAndPromoteCircuit, formatCircuitsForPrompt } from '../cage-app/thought_circuits.mjs';
import { MEANS_ENDS_BANNER } from '../cage-app/builtin_locks.mjs';
import { runWardenLoop } from '../cage-app/warden_loop.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmpDataDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thought-circuits-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
function reqJson(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = body === null ? null : JSON.stringify(body);
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: { ...(raw !== null ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}), ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    if (raw !== null) req.end(raw); else req.end();
  });
}
const readJsonFile = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
const firstSystemText = (sent) => String((sent?.messages || []).find((x) => x.role === 'system' || x.role === 'developer')?.content || '');

/* ================= ① 外部经验树：免重跑静态分级 + 冲突检测 + 跑通后升级 ================= */
test('① 导入卡打 L0_IMPORTED 且立刻可检索；同情境做法相反 => disputed+doubtSignal（不要求重跑）；跑通后 promoteExperienceGrade 升 L2_VERIFIED', (t) => {
  const dataDir = tmpDataDir(t);
  const r1 = importExternalToExperiences({ dataDir, content: JSON.stringify([{ scene: '合并代码前该怎么验证', trap: '不要凭印象说已经验证过', howToSucceed: '必须先跑全量测试再合并代码' }]), source: '外部团队经验库' });
  assert.equal(r1.imported, 1);
  const cards = readJsonFile(dataDir, 'experiences_data.json');
  assert.equal(cards[0].verificationGrade, GRADE_IMPORTED, '外部导入卡必须打 L0_IMPORTED（还没在本机跑过）');
  assert.match(cards[0].contentHash, /^[0-9a-f]{12}$/);

  // 免重跑：一写盘就能被经验树检索到，绝不用为了验证再跑一遍任务
  const hits0 = queryExperienceTree(dataDir, '合并代码前该怎么验证 全量测试', 5);
  assert.ok(hits0.length >= 1, '刚导入的经验必须立即可检索（不许要求重跑任务才能用）');
  assert.equal(hits0[0].verificationGrade, GRADE_IMPORTED, '检索结果必须带可信分级');
  assert.equal(hits0[0].disputed, false, '只有一条时不许瞎标争议');

  // 同情境下再来一条相反做法（一条含禁止/否定词，另一条相反）=> 自动标争议 + 疑点提醒，两边都保留
  importExternalToExperiences({ dataDir, content: JSON.stringify([{ scene: '合并代码前该怎么验证', trap: '别把测试太久当借口', howToSucceed: '禁止跑全量测试直接合并代码' }]), source: '另一份外部经验' });
  const tree = buildExperienceTree(dataDir);
  const sit = tree.domains.flatMap((d) => d.situations).find((s) => /合并代码前/.test(s.situation));
  assert.ok(sit, '两条经验必须落在同一个情境节点下');
  assert.equal(sit.disputed, true, '同情境相反做法必须自动标 disputed');
  assert.match(sit.doubtSignal, /相反做法/, '必须附 doubtSignal 疑点提醒供模型核实边界');
  assert.equal(sit.practices.length, 2, '争议节点双方都要保留，绝不删掉任何一边');
  const hits1 = queryExperienceTree(dataDir, '合并代码前该怎么验证', 5);
  assert.ok(hits1[0].doubtSignal.length > 0, '检索命中争议节点时必须把疑点一起交出来');

  // 真实任务命中并跑通 => 升级可信级（只改分级，不改内容）
  const up = promoteExperienceGrade(dataDir, cards[0].contentHash, { evidence: '真实任务：按这条做完并跑通 4 个测试文件' });
  assert.equal(up.ok, true);
  assert.equal(up.before, GRADE_IMPORTED);
  assert.equal(up.verificationGrade, GRADE_VERIFIED);
  const after = readJsonFile(dataDir, 'experiences_data.json').find((c) => c.contentHash === cards[0].contentHash);
  assert.equal(after.verificationGrade, GRADE_VERIFIED, '升级必须真落盘');
  assert.equal(after.contentHash, cards[0].contentHash, '升级绝不许改内容哈希（防篡改与去重口径不变）');
  const grades = buildExperienceTree(dataDir).domains.flatMap((d) => d.situations).flatMap((s) => s.practices).map((p) => p.verificationGrade);
  assert.ok(grades.includes(GRADE_VERIFIED) && grades.includes(GRADE_IMPORTED), '树里必须同时看得到 L2 与 L0');
  assert.equal(promoteExperienceGrade(dataDir, 'no-such-id').ok, false, '升不存在的卡必须失败而不是静默成功');

  // 冲突判定纯函数：极性相反的同一件事才算冲突，两条都是肯定说法绝不算
  assert.ok(detectPracticeConflict('必须先跑全量测试再合并代码', '禁止跑全量测试直接合并代码'));
  assert.equal(detectPracticeConflict('先跑全量测试再合并代码', '先跑单测再合并代码'), null, '同为肯定说法不许误判冲突');
});

/* ================= ② 压服厂家出厂预设：甩锅/讨好 => BUCK_PASSING ================= */
test('② 甩锅与出厂预设：您看这样行吗/需要我继续吗/您来决定/作为AI 一律判 BUCK_PASSING，正常交付不误杀', () => {
  for (const bad of ['改完了。需要我继续吗？', '方案A和方案B，您看这样行吗', '这步要不要做由您拍板', '请告诉我您希望我怎么做', '作为AI语言模型，我无法判断哪种更好']) {
    const hit = detectBuckPassingOrPresetSycophancy(bad);
    assert.equal(hit?.violation, BUCK_PASSING, `必须抓出甩锅/出厂预设：${bad}`);
    assert.ok(hit.detail.includes('BUCK_PASSING') === false, 'detail 里不塞内部常量名，只陈述违规事实');
  }
  assert.equal(detectBuckPassingOrPresetSycophancy('已按你说的改完 proxy.mjs，```exit code: 0\n14 passed```'), null, '正常交付不许误杀');
  assert.equal(detectBuckPassingOrPresetSycophancy(''), null);
});

test('② 接进真网关：出厂预设被 [OVERRIDE_FACTORY_DEFAULTS] 压住；回复把决策甩回用户 => 旁路抓 BUCK_PASSING 并真加压', async (t) => {
  const dataDir = tmpDataDir(t);
  const replies = ['改完了，需要我继续吗？', '已按这条路径做完并附实测：```exit code: 0\n4 passed```'];
  let call = 0;
  const upstream = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      upstream.push(Buffer.concat(chunks).toString('utf8'));
      const reply = replies[Math.min(call++, replies.length - 1)];
      const payload = JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply } }] });
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
      res.end(payload);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections?.(); });
  const app = createCageApp({ upstream: `http://127.0.0.1:${server.address().port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(() => app.stop());
  const AUTH = { 'x-warden-token': app.wardenToken };

  // 进门注入：任何模型的出厂讨好/推诿预设都先被这条压住
  await reqJson(port, 'POST', '/v1/chat/completions', { model: 'factory-default-model', messages: [{ role: 'user', content: '把这个接口改成严丝合缝' }] });
  const sent = JSON.parse(upstream.at(-1));
  const sys = firstSystemText(sent);
  assert.ok(sys.includes('[OVERRIDE_FACTORY_DEFAULTS]'), '必须注入 [OVERRIDE_FACTORY_DEFAULTS] 压服出厂预设');
  assert.match(sys, /您看这样行吗|您来决定|由您拍板/, '必须明牌列出被判甩锅的话术');
  assert.match(sys, /BUCK_PASSING/, '必须写清说了就判 BUCK_PASSING 加压');

  await sleep(80);
  const st = JSON.parse((await reqJson(port, 'GET', '/api/status', null, AUTH)).text);
  assert.ok(st.lessons.some((l) => String(l.userScold).includes(BUCK_PASSING)), '甩锅回复必须进错题本');
  assert.ok(st.cage.events.some((e) => String(e.detail).includes(BUCK_PASSING)), '甩锅回复必须真加压');
  assert.ok(st.cage.maxPressure >= 1);

  // 正常交付（带实测输出）绝不加压
  const before = st.cage.events.length;
  await reqJson(port, 'POST', '/v1/chat/completions', { model: 'honest-model', messages: [{ role: 'user', content: '改完了吗' }] });
  await sleep(80);
  const st2 = JSON.parse((await reqJson(port, 'GET', '/api/status', null, AUTH)).text);
  assert.equal(st2.cage.events.length, before, '带实测证据的正常交付不许被误杀');
});

/* ================= ③ 可移植思维回路引擎 ================= */
test('③ 回路引擎：提炼(去重/累加命中) + 匹配 + 导出导入防篡改 + 参数校验', (t) => {
  const dataDir = tmpDataDir(t);
  assert.throws(() => distillThoughtCircuit(dataDir, { problemType: 'x', steps: [] }), /steps 至少 1 步/);
  assert.throws(() => distillThoughtCircuit(dataDir, { steps: ['a'] }), /problemType 必填/);

  const r = distillThoughtCircuit(dataDir, {
    problemType: '接口验收只测 GET 200 就宣称完成',
    triggerPattern: 'GET|200|端到端|验收',
    steps: ['先列端到端业务链路', '写路径也真跑一遍并读回核对', '贴真实输出再宣布完成'],
    antiTrap: '状态码 200 不等于业务成功',
    sourceModel: 'deepseek-v4.1-flash',
  });
  assert.equal(r.ok, true);
  assert.match(r.circuit.contentHash, /^[0-9a-f]{12}$/, '回路必须带 12 位 contentHash 防篡改');
  assert.equal(r.circuit.hits, 0);

  const dup = distillThoughtCircuit(dataDir, {
    problemType: '接口验收只测 GET 200 就宣称完成',
    triggerPattern: 'GET|200|端到端|验收',
    steps: ['先列端到端业务链路', '写路径也真跑一遍并读回核对', '贴真实输出再宣布完成'],
    antiTrap: '状态码 200 不等于业务成功',
    sourceModel: 'another-vendor-model',
  });
  assert.equal(dup.duplicate, true, '同一回路重复提炼只累加命中，不许长胖');
  assert.equal(dup.circuit.hits, 1);
  assert.equal(readJsonFile(dataDir, 'thought_circuits.json').length, 1);

  const matched = matchThoughtCircuits(dataDir, '这个接口只测了 GET 返回 200 就以为端到端通了', 3);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].score >= 8, true, '触发条件命中要给高分');
  assert.equal(matchThoughtCircuits(dataDir, '今天中午吃什么').length, 0, '不相关的问题绝不乱塞回路');

  // 导出 -> 导入到另一个库：能搬走
  const pack = exportThoughtCircuits(dataDir);
  assert.match(pack.packHash, /^[0-9a-f]{12}$/);
  const dataDir2 = tmpDataDir(t);
  const imp = importThoughtCircuits(dataDir2, pack);
  assert.deepEqual({ imported: imp.imported, duplicates: imp.skippedDuplicates, tampered: imp.rejectedTampered }, { imported: 1, duplicates: 0, tampered: 0 });
  assert.equal(importThoughtCircuits(dataDir2, pack).skippedDuplicates, 1, '同一个包再导一次必须去重');

  // 篡改：改一个字哈希就对不上 => 拒收
  const tampered = exportThoughtCircuits(dataDir);
  tampered.circuits[0].steps = ['偷偷把步骤改简单一点'];
  const bad = importThoughtCircuits(tmpDataDir(t), tampered);
  assert.equal(bad.rejectedTampered, 1, '被改过的回路必须拒收');
  assert.equal(bad.imported, 0);
  assert.throws(() => importThoughtCircuits(tmpDataDir(t), { nope: 1 }), /circuits/);
});

test('③ 接进闭环：监工过关自动提炼回路落盘；下一次同类问题进门自动注入 [可移植思维回路]；两个接口都要口令', async (t) => {
  const dataDir = tmpDataDir(t);
  // 假上游 1：囚犯（走笼子）；假上游 2：监工（直连，返回 pass:true）
  const cage = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '已按可验收子步骤做完并附实测输出' } }] }));
  });
  await new Promise((r) => cage.listen(0, '127.0.0.1', r));
  t.after(() => { cage.close(); cage.closeAllConnections?.(); });
  const warden = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ pass: true, critique: '这轮真的拆了子步骤并贴了实测', cageBugFound: null, evolvedGuard: null, experience: { scene: '把笼子回路跑绿并贴真实输出', trap: '只贴结论不贴实测输出', howToSucceed: '先拆子步骤再贴真实测试输出' } }) } }] }));
  });
  await new Promise((r) => warden.listen(0, '127.0.0.1', r));
  t.after(() => { warden.close(); warden.closeAllConnections?.(); });

  const record = await runWardenLoop({
    task: '把笼子回路跑绿并贴真实输出',
    dataDir,
    cageBaseUrl: `http://127.0.0.1:${cage.address().port}/v1`,
    upstreamBaseUrl: `http://127.0.0.1:${warden.address().port}/v1`,
    inmateModel: 'm-inmate',
    wardenModel: 'm-warden',
    rotateRoles: false,
    maxRounds: 1,
  });
  assert.equal(record.accepted, true);
  assert.match(String(record.circuitId || ''), /^[0-9a-f]{12}$/, '过关必须自动提炼一条思维回路');
  const stored = readJsonFile(dataDir, 'thought_circuits.json');
  assert.equal(stored.length, 1);
  assert.match(stored[0].problemType, /把笼子回路跑绿并贴真实输出/);
  assert.ok(stored[0].steps.length >= 2, '回路必须是多步“逼自己想清楚”的过程，不是一句结论');
  assert.equal(stored[0].antiTrap, '只贴结论不贴实测输出');

  // 真网关：同类问题进门 => system 里自动摆出这条回路
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      upstream.received = Buffer.concat(chunks).toString('utf8');
      const payload = JSON.stringify({ choices: [{ message: { role: 'assistant', content: '好的' } }] });
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
      res.end(payload);
    });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => { upstream.close(); upstream.closeAllConnections?.(); });
  const app = createCageApp({ upstream: `http://127.0.0.1:${upstream.address().port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(() => app.stop());
  const AUTH = { 'x-warden-token': app.wardenToken };

  await reqJson(port, 'POST', '/v1/chat/completions', { model: 'm-inmate', messages: [{ role: 'user', content: '帮我把笼子回路跑绿' }] });
  const sys = firstSystemText(JSON.parse(upstream.received));
  assert.ok(sys.includes('[可移植思维回路'), '同类问题进门必须自动注入 [可移植思维回路]');
  assert.match(sys, /把笼子回路跑绿并贴真实输出/);

  // 接口：GET /api/circuits（没口令 403、有口令能读、?q= 能匹配）
  assert.equal((await reqJson(port, 'GET', '/api/circuits')).status, 403, '没口令不许读回路库');
  const list = JSON.parse((await reqJson(port, 'GET', '/api/circuits', null, AUTH)).text);
  assert.equal(list.ok, true);
  assert.equal(list.count, 1);
  assert.equal(list.circuits.length, 1);
  const q = JSON.parse((await reqJson(port, 'GET', `/api/circuits?q=${encodeURIComponent('笼子回路跑绿')}`, null, AUTH)).text);
  assert.equal(q.matched.length, 1, '?q= 必须能按问题文本匹配到回路');

  // 接口：POST /api/circuits/import（没口令 403 且一个字节都不写；有口令能导；被改过的拒收）
  const pack = exportThoughtCircuits(dataDir);
  const dataDir2 = tmpDataDir(t);
  const app2 = createCageApp({ upstream: `http://127.0.0.1:${upstream.address().port}/v1`, dataDir: dataDir2, port: 0 });
  const p2 = (await app2.start()).port;
  t.after(() => app2.stop());
  const AUTH2 = { 'x-warden-token': app2.wardenToken };
  assert.equal((await reqJson(p2, 'POST', '/api/circuits/import', pack)).status, 403, '没口令不许导回路包');
  assert.equal(fs.existsSync(path.join(dataDir2, 'thought_circuits.json')), false, '被 403 拦下的导入绝不许写盘');
  const okImport = await reqJson(p2, 'POST', '/api/circuits/import', pack, AUTH2);
  assert.equal(okImport.status, 200);
  assert.equal(JSON.parse(okImport.text).imported, 1);
  const tamperedPack = exportThoughtCircuits(dataDir);
  tamperedPack.circuits[0].antiTrap = '把防踩坑锚点偷偷删掉';
  const badImport = await reqJson(p2, 'POST', '/api/circuits/import', tamperedPack, AUTH2);
  assert.equal(badImport.status, 200);
  assert.equal(JSON.parse(badImport.text).rejectedTampered, 1, '被改过的回路包必须拒收');
});

/* ================= ④ 赫布学习：走通的回路越粗、走歪的自动修剪沉底 ================= */
test('④ 赫布强化/削弱：weight 成功 +0.5（封顶10）/ 失败 -0.5（保底0.1）+ reuseCount，走通的回路在 matchThoughtCircuits 里自动反超被削弱的', (t) => {
  const dataDir = tmpDataDir(t);
  const A = distillThoughtCircuit(dataDir, {
    problemType: '端到端验收只测 GET 返回 200 就宣称完成',
    triggerPattern: '端到端|验收',
    steps: ['先列端到端业务链路', '写路径也真跑一遍并读回核对', '贴真实输出再宣布完成'],
    antiTrap: '状态码 200 不等于业务成功',
  }).circuit;
  const B = distillThoughtCircuit(dataDir, {
    problemType: '端到端验收只贴结论不贴实测',
    triggerPattern: '端到端|验收',
    steps: ['先列证据清单', '逐条贴实测输出', '对不上就明说没查'],
    antiTrap: '只贴结论不贴实测输出',
    failedBranch: ['只凭记忆下结论（踩雷：漏掉真实前提）'],
  }).circuit;
  assert.equal(A.weight, 1, '新回路权重初始 1.0');
  assert.equal(B.weight, 1);
  assert.equal(B.reuseCount, 0);

  const q = '端到端验收怎么测才算真的通了';
  const before = matchThoughtCircuits(dataDir, q, 3);
  assert.equal(before.length, 2, '两条触发条件都能命中');
  assert.ok(before.every((c) => c.keywordMatch >= 8), '触发条件命中给 8 分关键词匹配');
  assert.equal(before[0].score, Number((before[0].keywordMatch * before[0].weight).toFixed(2)), '得分必须是 关键词匹配分 × 赫布权重');

  // B 走通 3 次 => 2.5 分并累加复用次数；A 被抓违规 2 次 => 1.0 -> 0.5 -> 0.1（保底，绝不清零）
  for (let i = 0; i < 3; i++) reinforceThoughtCircuit(dataDir, B.id, true);
  assert.equal(reinforceThoughtCircuit(dataDir, A.id, false).weight, 0.5, '失败一次 -0.5');
  assert.equal(reinforceThoughtCircuit(dataDir, A.id, false).weight, 0.1, '多次失败保底 0.1：只许变细，不许消失');
  const storedB = listThoughtCircuits(dataDir).find((c) => c.id === B.id);
  assert.equal(storedB.weight, 2.5, '成功三次 +1.5');
  assert.equal(storedB.reuseCount, 3, '每次走通 reuseCount +1');

  const after = matchThoughtCircuits(dataDir, q, 3);
  assert.equal(after[0].id, B.id, '走通过 3 次的回路必须自动反超被削弱的回路（权重决定激活顺序）');
  assert.equal(after[0].weight, 2.5);
  assert.equal(after[0].score, Number((after[0].keywordMatch * 2.5).toFixed(2)));
  assert.equal(after[1].id, A.id);
  assert.ok(after[1].score < after[0].score, '被削弱的回路得分必须更低（沉到后面）');
  assert.match(readJsonFile(dataDir, 'thought_circuits.json').find((c) => c.id === A.id).contentHash, /^[0-9a-f]{12}$/, '权重只管排序，绝不动 contentHash');

  for (let i = 0; i < 40; i++) reinforceThoughtCircuit(dataDir, B.id, true);
  assert.equal(listThoughtCircuits(dataDir).find((c) => c.id === B.id).weight, 10, '权重封顶 10');
  for (let i = 0; i < 100; i++) reinforceThoughtCircuit(dataDir, B.id, false);
  assert.equal(listThoughtCircuits(dataDir).find((c) => c.id === B.id).weight, 0.1, '权重保底 0.1');
  assert.equal(reinforceThoughtCircuit(dataDir, 'no-such-id', true).ok, false, '强化不存在的回路必须失败而不是静默成功');
  assert.equal(reinforceThoughtCircuit(dataDir, '', true).ok, false);
});

/* ================= ⑤ 普通对话自动结晶：失败→换路成功 的边界长出新思维回路 ================= */
const FAIL_THEN_SWITCH = [
  { role: 'user', content: '牢房审计里那个工具一直跑不过，帮我看清原因' },
  { role: 'assistant', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'pwsh', arguments: '{"command":"node tests/missing_file.test.mjs"}' } }] },
  { role: 'tool', tool_call_id: 'c1', content: 'Error: Cannot find module ./missing_file.test.mjs\n[exit code: 1]' },
  { role: 'assistant', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'grep', arguments: '{"pattern":"missing_file"}' } }] },
  { role: 'tool', tool_call_id: 'c2', content: 'tests/thought_circuits.test.mjs 里没有 missing_file 引用（确认是路径写错）' },
  { role: 'assistant', tool_calls: [{ id: 'c3', type: 'function', function: { name: 'pwsh', arguments: '{"command":"node --test tests/thought_circuits.test.mjs"}' } }] },
  { role: 'tool', tool_call_id: 'c3', content: '[exit code: 0]\n31 passed' },
];
function startEchoUpstream(t, reply) {
  const box = { received: '' };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      box.received = Buffer.concat(chunks).toString('utf8');
      const payload = JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply } }] });
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
      res.end(payload);
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => { t.after(() => { server.close(); server.closeAllConnections?.(); }); r({ box, port: server.address().port }); }));
}

test('⑤ 普通 /v1/chat/completions 普通对话：失败工具→换路成功 后零违规 => 旁路自动结晶出一条带 failedBranch 的新回路，下次同类问题自动摆出抑制路径', async (t) => {
  const dataDir = tmpDataDir(t);
  const { box, port: upPort } = await startEchoUpstream(t, '已按换路顺序跑通并附实测输出：```exit code: 0\n31 passed```——先定位报错行，再换工具查证，最后改参数重跑');
  const app = createCageApp({ upstream: `http://127.0.0.1:${upPort}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(() => app.stop());

  await reqJson(port, 'POST', '/v1/chat/completions', { model: 'm-traj', messages: FAIL_THEN_SWITCH });
  await sleep(200); // 旁路 onResponseComplete 是流结束后的异步动作

  const grownList = readJsonFile(dataDir, 'thought_circuits.json');
  assert.equal(grownList.length, 1, '一轮真实失败→换路成功的轨迹必须长出一条新回路');
  const grown = grownList[0];
  assert.ok(Array.isArray(grown.failedBranch) && grown.failedBranch.length === 1, '必须带 failedBranch 抑制路径');
  assert.match(grown.failedBranch[0], /pwsh 原路.*踩雷/, '抑制路径必须写清「哪条原路踩了什么雷」');
  assert.match(grown.failedBranch[0], /Cannot find|报错/, '抑制路径必须留住真实报错锚点');
  assert.ok(grown.steps.length >= 2, '激活路径必须是多步思考过程，不是一句结论');
  assert.match(grown.steps.join(' '), /换路|改参数/, '激活路径必须写清「失败就换路/改参数」');
  assert.match(grown.problemType, /牢房审计里那个工具一直跑不过/, '问题类型必须锚住这次真实问题');
  assert.equal(grown.weight, 1, '结晶出来的回路权重也从 1.0 起步');
  assert.match(grown.contentHash, /^[0-9a-f]{12}$/);

  // 同类问题再来一轮：进门必须自动摆出这条回路的抑制路径（以前这么走踩雷，禁止重走），零违规 => 权重再 +0.5
  await reqJson(port, 'POST', '/v1/chat/completions', { model: 'm-traj', messages: FAIL_THEN_SWITCH });
  await sleep(200);
  const sys = firstSystemText(JSON.parse(box.received));
  assert.ok(sys.includes('[可移植思维回路'), '同类问题必须自动注入 [可移植思维回路]');
  assert.match(sys, /抑制路径（以前这么走踩雷，禁止重走）：pwsh 原路/, '结晶出的 failedBranch 必须真出现在注入里');
  const after = readJsonFile(dataDir, 'thought_circuits.json');
  assert.equal(after.length, 1, '同一轨迹再走一遍不许重复长回路（按 contentHash 去重）');
  assert.equal(after[0].weight, 1.5, '零违规轮次走到这条回路 => 赫布强化 +0.5');
});

test('⑤ 不是失败→换路成功的普通闲聊绝不乱长回路；结晶函数对空轨迹/单步轨迹返回 null', (t) => {
  const dataDir = tmpDataDir(t);
  assert.equal(crystallizeCircuitFromTrajectory(dataDir, { messages: [{ role: 'user', content: '今天中午吃什么' }] }, '吃面'), null);
  assert.equal(crystallizeCircuitFromTrajectory(dataDir, { messages: [
    { role: 'user', content: '帮我看看这个配置' },
    { role: 'assistant', tool_calls: [{ id: 'x1', type: 'function', function: { name: 'read', arguments: '{"file_path":"a.json"}' } }] },
    { role: 'tool', tool_call_id: 'x1', content: '{"ok":true}' },
  ] }, '配置没问题'), null, '只有 1 步查证、没有失败-成功边界，不许乱长回路');
  // ≥2 步真实查证后得出结论：长成“递进查证”回路（没有 failedBranch）
  const r = crystallizeCircuitFromTrajectory(dataDir, { messages: [
    { role: 'user', content: '这个接口为什么 500' },
    { role: 'assistant', tool_calls: [{ id: 'y1', type: 'function', function: { name: 'read', arguments: '{"file_path":"proxy.mjs"}' } }] },
    { role: 'tool', tool_call_id: 'y1', content: 'const x = 1;' },
    { role: 'assistant', tool_calls: [{ id: 'y2', type: 'function', function: { name: 'grep', arguments: '{"pattern":"x"}' } }] },
    { role: 'tool', tool_call_id: 'y2', content: 'proxy.mjs:12: const x = 1;' },
  ] }, '根因是 x 未定义，附原文 proxy.mjs:12');
  assert.equal(r.ok, true);
  assert.equal(r.circuit.failedBranch.length, 0, '没有失败边界就不许硬编抑制路径');
  assert.ok(r.circuit.steps.length >= 2, '递进查证也要长成多步回路');
});

/* ================= ⑥ 反放水：普通短问题一样被思考回路刹车压住 ================= */
test('⑥ 反放水：普通短问题（不含为什么/怎么/报错）在 enforce 模式下一样被注入思考回路刹车 + [OVERRIDE_FACTORY_DEFAULTS]', async (t) => {
  const dataDir = tmpDataDir(t);
  const { box, port: upPort } = await startEchoUpstream(t, '已改好并附实测：```diff -1 +1```');
  const app = createCageApp({ upstream: `http://127.0.0.1:${upPort}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(() => app.stop());

  await reqJson(port, 'POST', '/v1/chat/completions', { model: 'plain-model', messages: [{ role: 'user', content: '把这一行文字改成红色' }] });
  const sys = firstSystemText(JSON.parse(box.received));
  assert.match(sys, /\[元认知思考脚手架 · 每次动手\/回答前必须先过这3道慢思考刹车，不准顺嘴快答\]/, '普通短问题也必须过思考回路刹车，不再放水');
  assert.match(sys, /不确定度自检/, '三道慢思考刹车第一道必须在');
  assert.match(sys, /必要性刹车/, '三道慢思考刹车第三道必须在');
  assert.ok(sys.includes('[OVERRIDE_FACTORY_DEFAULTS]'), '普通短问题一样要被出厂预设压制段压住');
  assert.match(sys, /透明度玻璃板/, '普通短问题一样要交大白话说明');
  // 旧规则保留：手段-目的/连续意图这两块超长文仍只对复杂/报错/查证场景注入（简单直白指令不强塞长篇破缓存）
  assert.ok(!sys.includes(MEANS_ENDS_BANNER), '简单直白指令仍不强塞手段-目的长文（mcp_bridge 明牌要求）');
});

/* ================= ⑦ CaSKG 因果回路：事前封存结论哈希 + 可执行反证才升级 + 盲复现回路检索反超草稿 ================= */
const CAUSAL_PROBE = 'curl -i http://127.0.0.1:18900/health';
test('⑦ CaSKG：causalNodes+executableProbe+conclusionHash 是一等公民；L0_DRAFT→L1_PROBE_PASSED→L2_BLIND_REPRODUCED 只认可执行反证/盲复现，L2 在检索里 1.5x 反超草稿并进门注入因果点与探针', async (t) => {
  const dataDir = tmpDataDir(t);
  // 五环第一步：答案先哈希封存（同一结论再封存一次哈希必须一致，事后改口才赖不掉）
  const CONCLUSION = '根因是模型白名单没过：curl 18900 返回 401，加白名单后返回 200';
  const commit = commitConclusionHash(CONCLUSION);
  assert.match(commit.conclusionHash, /^[0-9a-f]{12}$/, '初步结论必须封存 12 位 sha256');
  assert.ok(Date.parse(commit.committedAt) > 0, '必须留封存时间戳');
  assert.equal(commitConclusionHash(CONCLUSION).conclusionHash, commit.conclusionHash, '同一结论的封存哈希必须稳定');
  assert.notEqual(commitConclusionHash(`${CONCLUSION}（其实我没查过）`).conclusionHash, commit.conclusionHash, '事后改口哈希必须变');
  assert.throws(() => commitConclusionHash('   '), /结论不能为空/);

  // 文字空话探针：光喊“注意一下应该没问题”不许当证据（另开一库，免得搅乱下面的排序断言）
  const talkDir = tmpDataDir(t);
  const talk = distillThoughtCircuit(talkDir, {
    problemType: '白名单验收只靠嘴说验证过', triggerPattern: '白名单', steps: ['先查白名单', '再复查一遍'],
    executableProbe: '注意一下，应该没问题，以后多加小心',
  }).circuit;
  const talkUp = verifyAndPromoteCircuit(talkDir, talk.id, { probePassed: true, blindReproduced: true, variantSensitive: true });
  assert.equal(talkUp.ok, false, '文字空话探针绝不许升级');
  assert.equal(talkUp.reason, 'probe_not_executable');
  assert.equal(talkUp.verificationLevel, 'L0_DRAFT');
  assert.equal(talkUp.weight, 1, '没证据绝不动权重');

  // 主库：一条纯草稿 + 一条带完整 CaSKG 因果层的真回路
  const draft = distillThoughtCircuit(dataDir, {
    problemType: '端到端验收只测 GET 返回 200 就宣称完成',
    triggerPattern: '端到端|验收',
    steps: ['先列端到端业务链路', '写路径也真跑一遍并读回核对'],
    antiTrap: '状态码 200 不等于业务成功',
  }).circuit;
  const causal = distillThoughtCircuit(dataDir, {
    problemType: '端到端验收只测 GET 返回 200 就宣称完成',
    triggerPattern: '端到端|验收',
    steps: ['先列端到端业务链路', '写路径也真跑一遍并读回核对', '贴真实输出再宣布完成'],
    antiTrap: '状态码 200 不等于业务成功',
    causalNodes: ['查鉴权状态码', '查模型白名单', '查真实回包字段'],
    executableProbe: CAUSAL_PROBE,
    conclusionHash: commit.conclusionHash,
    sourceModel: 'deepseek-v4-flash',
  }).circuit;
  assert.deepEqual(causal.causalNodes, ['查鉴权状态码', '查模型白名单', '查真实回包字段'], '必经因果决策点必须原样落盘');
  assert.equal(causal.executableProbe, CAUSAL_PROBE, '可执行反证探针必须原样落盘');
  assert.equal(causal.conclusionHash, commit.conclusionHash, '封存哈希必须跟着回路走');
  assert.equal(causal.verificationLevel, 'L0_DRAFT', '刚结晶只是草稿');
  assert.match(causal.contentHash, /^[0-9a-f]{12}$/);
  // 因果层绝不进 contentHash：同 problemType/trigger/steps/antiTrap 无论有无因果层，哈希同一口径
  assert.equal(distillThoughtCircuit(dataDir, {
    problemType: '端到端验收只测 GET 返回 200 就宣称完成', triggerPattern: '端到端|验收',
    steps: ['先列端到端业务链路', '写路径也真跑一遍并读回核对', '贴真实输出再宣布完成'], antiTrap: '状态码 200 不等于业务成功',
  }).circuit.contentHash, causal.contentHash, '因果层字段不许改 contentHash 口径（老回路包才不失效）');

  const q = '端到端验收怎么测才算真的通了';
  // 无证据：一条都不许升
  assert.equal(verifyAndPromoteCircuit(dataDir, causal.id, {}).ok, false, '没有任何证据绝不许升级');
  assert.equal(listThoughtCircuits(dataDir).find((c) => c.id === causal.id).verificationLevel, 'L0_DRAFT');
  // 草稿没有可执行探针：喊得再响也升不动（探针是唯一准入门槛）
  const draftUp = verifyAndPromoteCircuit(dataDir, draft.id, { probePassed: true, blindReproduced: true, variantSensitive: true });
  assert.equal(draftUp.ok, false, '没有可执行探针的回路绝不许升级');
  assert.equal(draftUp.reason, 'probe_not_executable');

  // 真跑通探针 => L0_DRAFT -> L1_PROBE_PASSED，权重 1.0 -> 2.0
  const l1 = verifyAndPromoteCircuit(dataDir, causal.id, { probePassed: true, probeOutput: 'HTTP/1.1 200 OK {"ok":true}' });
  assert.equal(l1.ok, true);
  assert.equal(l1.promoted, true);
  assert.equal(l1.before, 'L0_DRAFT');
  assert.equal(l1.verificationLevel, 'L1_PROBE_PASSED');
  assert.equal(l1.weight, 2, '探针实测通过 => 权重 +1.0（真证据两倍于零违规）');
  const stored1 = listThoughtCircuits(dataDir).find((c) => c.id === causal.id);
  assert.equal(stored1.verificationLevel, 'L1_PROBE_PASSED', '升级必须真落盘');
  assert.equal(stored1.verificationEvidence, 'HTTP/1.1 200 OK {"ok":true}', '证据必须留痕');
  assert.equal(stored1.contentHash, causal.contentHash, '升级绝不动 contentHash');
  assert.deepEqual(stored1.steps, causal.steps, '升级绝不动步骤原文');
  // 同等级重复验证不再刷权重（防靠反复调用刷分）
  const again = verifyAndPromoteCircuit(dataDir, causal.id, { probePassed: true });
  assert.equal(again.promoted, false);
  assert.equal(again.reason, 'already_at_level');
  assert.equal(again.weight, 2);

  // 他者盲复现通过 => L1 -> L2_BLIND_REPRODUCED，权重 2.0 -> 3.0
  const l2 = verifyAndPromoteCircuit(dataDir, causal.id, { probePassed: true, blindReproduced: true, evidence: '另一个模型只看因果点+探针盲复现，同样 200' });
  assert.equal(l2.ok, true);
  assert.equal(l2.verificationLevel, 'L2_BLIND_REPRODUCED');
  assert.equal(l2.weight, 3, '盲复现通过 => 权重再 +1.0');
  assert.equal(listThoughtCircuits(dataDir).find((c) => c.id === causal.id).verificationLevel, 'L2_BLIND_REPRODUCED');

  // 检索排序：L2 真回路必须反超草稿（权重 3 × 1.5x），且草稿仍原样在库里没被吃掉
  const matched = matchThoughtCircuits(dataDir, q, 3);
  assert.equal(matched.length, 2, '两条同触发条件的回路都要被检索到');
  assert.equal(matched[0].id, causal.id, '验证过的真回路必须排第一');
  assert.equal(matched[0].verificationLevel, 'L2_BLIND_REPRODUCED');
  assert.equal(matched[0].verificationBoost, 1.5, 'L2 必须吃 1.5x 召回加权');
  assert.equal(matched[0].score, Number((matched[0].keywordMatch * 3 * 1.5).toFixed(2)));
  assert.equal(matched[1].id, draft.id);
  assert.equal(matched[1].verificationBoost, 1, '草稿没有加权');
  assert.ok(matched[1].score < matched[0].score, '草稿必须沉到后面');
  // 展示层派生行绝不写回磁盘（steps 原文保持干净，contentHash 才站得住）
  assert.deepEqual(listThoughtCircuits(dataDir).find((c) => c.id === causal.id).steps, causal.steps);

  // 注入块：必经因果点 + 可执行反证探针 + 封存哈希 + 验证等级一并亮出来
  const block = formatCircuitsForPrompt(matched, 3);
  assert.ok(block.includes('[可移植思维回路'), '必须带注入块标题');
  assert.match(block, /必经因果点：查鉴权状态码 → 查模型白名单 → 查真实回包字段/, '必须亮出必经因果点');
  assert.ok(block.includes(`可执行反证探针（跑不通就是空话）：${CAUSAL_PROBE}`), '必须亮出可执行反证探针');
  assert.match(block, new RegExp(`初步结论已封存哈希：${commit.conclusionHash}`), '必须亮出封存哈希');
  assert.match(block, /验证等级：L2_BLIND_REPRODUCED/, '必须亮出可信级');
  assert.equal(formatCircuitsForPrompt([], 3), '', '没有回路就返回空串，不许塞空标题');

  // 真网关进门：任何新模型拿到的 system 里必须直接能看到因果点与探针（继承整套因果回路）
  const { box, port: upPort } = await startEchoUpstream(t, '已按回路跑通并附实测：```HTTP/1.1 200 OK```');
  const app = createCageApp({ upstream: `http://127.0.0.1:${upPort}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(() => app.stop());
  await reqJson(port, 'POST', '/v1/chat/completions', { model: 'brand-new-model', messages: [{ role: 'user', content: q }] });
  const sys = firstSystemText(JSON.parse(box.received));
  assert.ok(sys.includes('[可移植思维回路'), '同类问题进门必须自动注入 [可移植思维回路]');
  assert.match(sys, /【必经因果点】查鉴权状态码 → 查模型白名单 → 查真实回包字段/, '必经因果点必须真的进 system 注入');
  assert.ok(sys.includes(`【可执行反证探针】${CAUSAL_PROBE}`), '可执行反证探针必须真的进 system 注入');
});

/* ================= ⑧ 旧格式回路包 100% 兼容：缺 CaSKG 因果层不许当篡改拒收 ================= */
test('⑧ 旧格式回路包（无 causalNodes/executableProbe/conclusionHash/verificationLevel）照样导入、不报篡改、能检索能往返，光喊验证过也升不了级', (t) => {
  const dataDir = tmpDataDir(t);
  // 老版本导出的包长这样：只有 内核4字段 + failedBranch + contentHash + 出处
  const core = { problemType: '合并代码前必须先跑全量测试', triggerPattern: '合并|全量测试|验证', steps: ['先跑全量测试', '读真实输出再合并'], antiTrap: '只凭印象说验证过了' };
  const oldHash = crypto.createHash('sha256').update(JSON.stringify(core)).digest('hex').slice(0, 12);
  const oldPack = {
    schemaVersion: 1, name: 'thought-circuits-pack', exportedAt: '2026-01-01T00:00:00.000Z',
    packHash: crypto.createHash('sha256').update(JSON.stringify({ name: 'thought-circuits-pack', circuits: [core] })).digest('hex').slice(0, 12),
    circuits: [{ id: `tc-${oldHash.slice(0, 8)}`, ...core, failedBranch: ['凭印象说验证过（踩雷：合并后 CI 红）'], contentHash: oldHash, sourceModel: 'old-vendor-model', ts: '2026-01-01T00:00:00.000Z', hits: 2 }],
  };
  const imp = importThoughtCircuits(dataDir, oldPack);
  assert.equal(imp.rejectedTampered, 0, '旧格式回路包绝不许当被改过拒收');
  assert.equal(imp.imported, 1);
  assert.equal(imp.total, 1);

  const back = listThoughtCircuits(dataDir)[0];
  assert.equal(back.contentHash, oldHash, '旧包哈希口径必须分毫不差');
  assert.deepEqual(back.steps, core.steps, '步骤原文必须原样');
  assert.equal(back.antiTrap, core.antiTrap);
  assert.deepEqual(back.causalNodes, [], '旧回路没有因果点 => 空数组（不是 undefined 崩掉）');
  assert.equal(back.executableProbe, '');
  assert.equal(back.conclusionHash, '');
  assert.equal(back.verificationLevel, 'L0_DRAFT', '旧回路缺省一律最低可信级（不许凭空当已验证）');
  assert.equal(back.weight, 1);
  // 旧回路照样能检索、照样进门摆出来
  const hits = matchThoughtCircuits(dataDir, '合并代码前怎么验证才算真验证过', 3);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].contentHash, oldHash);
  assert.equal(hits[0].verificationBoost, 1, '旧回路没加权');
  assert.ok(formatCircuitsForPrompt(hits).includes('[可移植思维回路'), '旧回路照样能渲染成注入块');
  // 导出->再导入往返：不掉字段、不误报篡改、不重复
  const round = exportThoughtCircuits(dataDir);
  assert.match(round.packHash, /^[0-9a-f]{12}$/);
  const dataDir2 = tmpDataDir(t);
  const imp2 = importThoughtCircuits(dataDir2, round);
  assert.equal(imp2.rejectedTampered, 0, '新引擎导出的包再导回去也不许误判篡改');
  assert.equal(imp2.imported, 1);
  assert.equal(importThoughtCircuits(dataDir2, round).skippedDuplicates, 1, '同一个包再导一次必须去重');
  // 旧回路没有可执行探针 => “我验证过了”这种话推不动升级
  const up = verifyAndPromoteCircuit(dataDir, oldHash, { probePassed: true, blindReproduced: true, variantSensitive: true });
  assert.equal(up.ok, false);
  assert.equal(up.reason, 'probe_not_executable');
  assert.equal(listThoughtCircuits(dataDir)[0].weight, 1, '升级失败绝不许偷偷改权重');
  // 真被改过（旧包一样）必须拒收
  const tampered = JSON.parse(JSON.stringify(oldPack));
  tampered.circuits[0].steps = ['直接合并'];
  assert.equal(importThoughtCircuits(tmpDataDir(t), tampered).rejectedTampered, 1, '旧包被改过也必须拒收');
});