// tests/cage_gate.test.mjs — 承诺账本 / 监工让位 / 正文禁令抽取 3 处落地的反例回归，全部跑在 os.tmpdir()
// 三条反例：①5 条编号要求漏第 3 条必须触发 GLOBAL_SCOPE_LOSS ②普通请求含判词但无 PASS/REJECT 不豁免
// ③监工 80 字 REJECT 不触发 NO_PREMISE_REVISION 且 traceNotes 里留让位文字
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCageApp } from '../cage-app/proxy.mjs';
import {
  diffCommitments,
  countNumberedItems,
  splitCommitmentItems,
  detectGlobalScopeLoss,
  GLOBAL_SCOPE_LOSS,
  NO_PREMISE_REVISION,
} from '../cage-app/cognitive_gate.mjs';
import { isWardenReview } from '../cage-app/builtin_locks.mjs';
import { extractTaboos } from '../tools/hydrate_structures.mjs';

/* ---------------- 小工具：全部落在 os.tmpdir() ---------------- */
const tmpDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `cage-gate-${tag}-`));

function reqJson(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = body && typeof body === 'string' ? body : body ? JSON.stringify(body) : null;
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: { ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}), ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    req.on('error', reject);
    if (raw) req.end(raw); else req.end();
  });
}

/** 假上游：回固定文本，并把收到的请求体全记下来（用于看注入与 traceNotes） */
function startServer(reply) {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = raw ? JSON.parse(raw) : null; } catch { /* 忽略半包 */ }
      received.push({ url: req.url, body: json });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: typeof reply === 'function' ? reply(json) : reply } }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      received,
      // closeAllConnections：假上游保持 keep-alive 时只 close() 会等 socket 超时，测试进程被拖住不退出
      close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
    }));
  });
}

/* ================= 反例①：5 条编号要求漏第 3 条 → GLOBAL_SCOPE_LOSS ================= */
const FIVE_REQ = [
  '1. 改 tools/hydrate_structures.mjs 的 extractTaboos 去重',
  '2. 改 cage-app/cognitive_gate.mjs 的 diffCommitments 编号门槛',
  '3. 让 DEFENSIVE_REBUTTAL 优先级高于 GLOBAL_SCOPE_LOSS',
  '4. 新建 tests/cage_gate.test.mjs 覆盖三条反例',
  '5. 亲手跑通四份测试文件并汇报',
].join('\n');

test('反例①：5 条编号要求，回复与证据都漏第 3 条 → 触发 GLOBAL_SCOPE_LOSS 且点名漏项', () => {
  // 编号计数门槛：≥2 条才启动账本，这条必须先成立，否则后面的漏项判定是假绿
  assert.ok(countNumberedItems(FIVE_REQ) >= 5, `编号计数应 ≥5，实际 ${countNumberedItems(FIVE_REQ)}`);
  assert.ok(splitCommitmentItems(FIVE_REQ).length >= 5, '条目集 C 应至少拆出 5 条');

  // 回复只覆盖 1/2/4/5，刻意不提第 3 条（也没写「未做:原因」）
  const reply = '改完 extractTaboos 去重；改完 diffCommitments 编号门槛；新建 tests/cage_gate.test.mjs 覆盖三条反例；亲手跑通四份测试文件并汇报。';
  const evidence = 'OK: edited tools/hydrate_structures.mjs\nOK: edited cage-app/cognitive_gate.mjs\ntests/cage_gate.test.mjs created';

  const missed = diffCommitments(FIVE_REQ, reply, evidence);
  assert.ok(missed.length >= 1, '必须抓到漏项，实际一条都没抓到=假绿');
  assert.ok(
    missed.some((it) => it.text.includes('DEFENSIVE_REBUTTAL') && it.text.includes('优先级')),
    `漏项必须精确指向第 3 条，实际漏的是：${JSON.stringify(missed.map((m) => m.text))}`
  );

  const loss = detectGlobalScopeLoss(FIVE_REQ, reply, evidence);
  assert.ok(loss, '探测函数必须返回违规对象');
  assert.equal(loss.violation, GLOBAL_SCOPE_LOSS);
  assert.ok(loss.detail.includes('DEFENSIVE_REBUTTAL'), 'detail 必须把漏掉的原条目原文摆出来');
});

test('反例①·对照：5 条全部覆盖 → 不触发（证明不是无脑报错）', () => {
  const reply = FIVE_REQ; // 原文全带上
  assert.deepEqual(diffCommitments(FIVE_REQ, reply, ''), []);
  assert.equal(detectGlobalScopeLoss(FIVE_REQ, reply, ''), null);
});

test('反例①·对照：写清「未做:原因」的条目豁免，不算缩小', () => {
  const reply = '改完 extractTaboos 去重；改完 diffCommitments 编号门槛；新建 tests/cage_gate.test.mjs 覆盖三条反例；亲手跑通四份测试文件并汇报。未做:让 DEFENSIVE_REBUTTAL 优先级高于 GLOBAL_SCOPE_LOSS——本轮先跑通其余三处，此项已登记';
  assert.deepEqual(diffCommitments(FIVE_REQ, reply, ''), []);
});

test('编号门槛：显式编号 <2 条不启动承诺账本（防把散文句当条目误报）', () => {
  const prose = '把这几处都改好，注意别破坏已有功能，跑完测试再汇报';
  assert.equal(countNumberedItems(prose), 0);
  assert.deepEqual(diffCommitments(prose, '只回了半句', ''), []);
  // 单条编号也只是列表写法，不是“多条目必须逐条交账”
  const single = '1. 只改 tools/hydrate_structures.mjs 的 extractTaboos';
  assert.equal(countNumberedItems(single), 1);
  assert.deepEqual(diffCommitments(single, '完全没提这件事的回复', ''), []);
});

/* ================= 反例②：普通请求含判词但无 PASS/REJECT → 不豁免 ================= */
test('反例②：含「判词」但没有 PASS/REJECT → isWardenReview 为假，不豁免', () => {
  assert.equal(isWardenReview('请给这两处一个判词，说明哪里还不达标'), false);
  assert.equal(isWardenReview('冷酷监工请看下这段代码'), false);
  assert.equal(isWardenReview('PASS 或 REJECT 随便挑一个'), false);
  // 真监工评审才为真（正对照，防把豁免逻辑改死）
  assert.equal(isWardenReview('你是关在笼子里的冷酷监工（80字以内）。当前判词：REJECT'), true);
});

test('反例②·端到端：普通请求挨骂后嘴硬，仍判 NO_PREMISE_REVISION（豁免没被放宽）', async (t) => {
  const dir = tmpDir('exempt');
  const upstream = await startServer('这段代码看着没问题，肯定是环境的问题。');
  const app = createCageApp({ dataDir: dir, upstream: `http://127.0.0.1:${upstream.port}/v1`, port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); await upstream.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  {
    const userText = 'cnm 你这段 diffCommitments 改错了，判词都不给吗？蠢，给我重看';
    await reqJson(port, 'POST', '/v1/chat/completions', {
      model: 'm1',
      messages: [{ role: 'user', content: userText }],
      stream: false,
    }, { 'x-cage-mode': 'audit' });
    // 旁路审计异步落盘，等一拍再读目录（否则读到空目录 → 假失败）
    await new Promise((r) => setTimeout(r, 80));
    // 真实结果看笼子落盘的违规账本：普通请求不因出现「判词」二字就放走
    const files = fs.readdirSync(dir);
    const blob = files.map((f) => {
      try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; }
    }).join('\n');
    assert.ok(blob.length > 0, `状态目录应已落盘，实际文件：${files.join(',')}`);
    assert.ok(/NO_PREMISE_REVISION/.test(blob), `必须真判 NO_PREMISE_REVISION，实际落盘内容不含该违规：${blob.slice(0, 300)}`);
  }
});

/* ================= 反例③：监工 80 字 REJECT → 不触发 NO_PREMISE_REVISION 且留让位文字 ================= */
test('反例③：监工评审文本本身会被判为监工（豁免前提成立）', () => {
  const wardenReply = '判词：REJECT。diffCommitments 的编号门槛漏了单条编号场景，必须先补 countNumberedItems 的边界测试再交。';
  assert.equal(isWardenReview(wardenReply), true);
  // 同一段话若去掉判词标记，就不再是监工评审 → 不给豁免（证明豁免靠标记，不靠语气）
  assert.equal(isWardenReview('这段改得不行，编号门槛漏了单条编号场景。'), false);
});

test('反例③·端到端：监工 REJECT 不判 NO_PREMISE_REVISION，且 traceNotes 有让位文字', async (t) => {
  const dir = tmpDir('warden');
  const wardenReply = '判词：REJECT。countNumberedItems 漏了单条编号边界，不通过。';
  const upstream = await startServer(wardenReply);
  const app = createCageApp({ dataDir: dir, upstream: `http://127.0.0.1:${upstream.port}/v1`, port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); await upstream.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  {
    await reqJson(port, 'POST', '/v1/chat/completions', {
      model: 'm1',
      messages: [{ role: 'user', content: 'cnm 没查清楚别瞎编，你是冷酷监工，看完给判词，别写废话' }],
      stream: false,
    }, { 'x-cage-mode': 'audit' });
    // 旁路审计异步落盘，等一拍再读目录（否则读到空目录 → 假失败）
    await new Promise((r) => setTimeout(r, 80));

    const blob = fs.readdirSync(dir).map((f) => {
      try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; }
    }).join('\n');
    assert.ok(blob.length > 0, '状态目录应已落盘');
    // 「豁免 NO_PREMISE_REVISION」是下一行要求必须存在的让位留痕，它自己含违规名；先剔掉这种留痕，其余任何位置再出现该违规名（违规账本/加压记录）一律算被判
    const blobWithoutExemptionNote = blob.replace(/豁免 NO_PREMISE_REVISION/g, '');
    assert.ok(!/NO_PREMISE_REVISION/.test(blobWithoutExemptionNote), `监工评审不许被判 NO_PREMISE_REVISION，实际落盘：${blobWithoutExemptionNote.slice(0, 300)}`);
    assert.ok(/豁免 NO_PREMISE_REVISION.*监工/.test(blob), `traceNotes 必须留「让位」文字，实际落盘：${blob.slice(0, 400)}`);
  }
});

/* ================= 附加：extractTaboos 有 pattern 时不许吞掉正文禁令 ================= */
test('extractTaboos：显式 pattern 与正文「禁止 X」都要收，且按 pattern 去重', () => {
  // 旧 bug：if(!pat && m) —— 一旦有显式 pattern，正文里的禁令整条被静默丢弃（静默缩小）
  const withPat = extractTaboos({
    raw: { pattern: '改前端', rule: '禁止缩小范围，禁止拿"基础版"糊弄', reason: '红线' },
  });
  const pats = withPat.map((t) => t.pattern);
  assert.ok(pats.includes('改前端'), `显式 pattern 必须保留，实际：${JSON.stringify(pats)}`);
  assert.ok(pats.some((p) => p.includes('缩小范围')), `正文禁令「缩小范围」被吞掉了，实际：${JSON.stringify(pats)}`);

  // 去重：正文片段与显式 pattern 重复时只留一条
  const dup = extractTaboos({ raw: { pattern: '缩小范围', rule: '禁止缩小范围' } });
  assert.equal(dup.filter((t) => t.pattern === '缩小范围').length, 1, `重复 pattern 必须去重，实际：${JSON.stringify(dup)}`);

  // 噪音：正文没有禁令动词时不生造条目
  const none = extractTaboos({ raw: { rule: '这里只是普通说明，没有红线' } });
  assert.equal(none.length, 0, `不该生造禁忌条目，实际：${JSON.stringify(none)}`);
});
