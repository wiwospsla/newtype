// tests/ingest_to_logic.test.mjs — 任意格式导入 → 自动拆链 → 显性逻辑落盘 → HTTP/MCP/开场窗接入（夹具全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { extractChainsFromAny, ingestAndDistillLogic, buildLogicBrief } from '../tools/ingest_to_logic.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { handleMcpMessage, MCP_TOOLS } from '../tools/mcp_server.mjs';
import { runCagedCodingTask } from '../tools/caged_coder.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const nlines = (rel) => src(rel).split('\n').length;
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `itl-${n}-`));
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const call = (id, name, args, dir) => handleMcpMessage({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }, { dataDir: dir, rootDir: root });
const payload = (r) => JSON.parse(r.result.content[0].text);
const NL = ['# 重启手册', '- 遇到服务卡死时，先读日志再重启服务，结果服务恢复；禁止直接 kill -9', '1. 遇到端口占用时，先读日志再重启服务，结果服务恢复', '- 不要在高峰期操作', '你好', '今天天气不错呀', ''].join('\n');
const RECS = [{ cue: '磁盘满', action: '清理日志', outcome: '磁盘恢复', verbatimRef: 'exp#1' }, { cue: '磁盘满', action: '清理日志', outcome: '磁盘恢复', antiPattern: '删除数据库文件', verbatimRef: 'exp#2' }, { note: '随便记记' }];
const LOGIC_AT = (d) => path.join(d, 'explicit_logic.json');

test('① 引擎 <=180 行、零 npm 依赖；world_facade 未被改动；三入口静态 import；MCP 不超 315 行', () => {
  const s = src('tools/ingest_to_logic.mjs');
  assert.ok(nlines('tools/ingest_to_logic.mjs') <= 180, `${nlines('tools/ingest_to_logic.mjs')} 行`);
  const specs = [...s.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  assert.ok(specs.length >= 4 && specs.every((x) => x.startsWith('node:') || x.startsWith('../core/')), specs.join(','));
  const f = src('core/world_facade.mjs');
  assert.ok(nlines('core/world_facade.mjs') <= 220 && !/ingest_to_logic|explicit_logic|logic_redescription/.test(f), 'world_facade 不许膨胀、不许塞新核');
  assert.ok(nlines('tools/mcp_server.mjs') <= 315, `${nlines('tools/mcp_server.mjs')} 行`);
  assert.match(src('tools/caged_coder.mjs'), /^import \{[^}]*\} from '\.\/coder_brief_plugins\.mjs';$/m, 'caged_coder 缺 coder_brief_plugins 静态 import');
  for (const rel of ['tools/coder_brief_plugins.mjs', 'tools/mcp_server.mjs']) assert.match(src(rel), /^import \{[^}]*\} from '\.\/ingest_to_logic\.mjs';$/m, `${rel} 缺静态 import`);
  assert.match(src('cage-app/admin_api.mjs'), /^import \{[^}]*\} from '\.\.\/tools\/ingest_to_logic\.mjs';$/m);
});

test('② 自然语言/Markdown SOP：自动抽链、行号 verbatimRef、禁止条款进反例、寒暄与无动作行记入 skippedNoise', () => {
  const ex = extractChainsFromAny(NL, { sourceRef: 'sop.md' });
  assert.equal(ex.ok, true);
  assert.deepEqual(ex.chains.map((c) => [c.verbatimRef, c.failed === true]), [['sop.md:L2', false], ['sop.md:L2', true], ['sop.md:L3', false], ['sop.md:L4', true]]);
  assert.deepEqual([ex.chains[0].action, ex.chains[0].pre, ex.chains[0].post], ['重启服务', ['服务卡死', '读日志'], ['服务恢复']]);
  assert.deepEqual([ex.chains[1].counterExample, ex.chains[3].action, ex.chains[3].counterExample], ['直接 kill -9', '重启服务', '在高峰期操作'], '纯禁止行挂到上一条动作');
  assert.deepEqual(ex.skippedNoise.map((n) => [n.ref, n.reason]), [['sop.md:L5', 'SMALLTALK'], ['sop.md:L6', 'NO_ACTION_OR_TABOO']]);
  const r = ingestAndDistillLogic({ input: NL, sourceRef: 'sop.md' });
  assert.deepEqual([r.ok, r.extractedChainsCount, r.rulesCount, r.pendingCount, r.skippedNoiseCount, r.savedTo], [true, 4, 1, 0, 2, null]);
  const rule = r.rules[0];
  assert.deepEqual([rule.action, rule.invariants, rule.effects, rule.counterBounds, rule.rawRefs], ['重启服务', ['读日志'], ['服务恢复'], ['直接 kill -9', '在高峰期操作'], ['sop.md:L2', 'sop.md:L3', 'sop.md:L4']]);
  assert.match(rule.rulePlain, /读日志.*服务恢复.*直接 kill -9/);
  assert.deepEqual(ingestAndDistillLogic({ input: '  ' }), { ok: false, error: 'EMPTY_INPUT' });
  const p = ingestAndDistillLogic({ input: '遇到发布前时，先备份再部署服务，结果上线成功', minSupport: 2 });
  assert.deepEqual([p.pendingCount, p.rulesCount], [1, 0], '样本不足进观察区不下规则');
});

test('③ JSON 数组 / JSON 文本 / JSONL / 单条对象 / 包装对象 + 字段别名；缺出处的记录补 sourceRef#下标', () => {
  for (const input of [RECS, JSON.stringify(RECS), RECS.map((x) => JSON.stringify(x)).join('\n'), { experiences: RECS }]) {
    const r = ingestAndDistillLogic({ input, sourceRef: 'exp.json' });
    assert.deepEqual([r.extractedChainsCount, r.rulesCount, r.skippedNoiseCount], [3, 1, 1]);
    assert.deepEqual([r.rules[0].invariants, r.rules[0].effects, r.rules[0].counterBounds], [['磁盘满'], ['磁盘恢复'], ['删除数据库文件']]);
  }
  const one = ingestAndDistillLogic({ input: { action: '备份', pre: ['停写'], post: ['已备份'], verbatimRef: 'one#1' } });
  assert.deepEqual([one.rulesCount, one.rules[0].invariants], [1, ['停写']]);
  assert.equal(extractChainsFromAny([{ action: 'x动作', post: ['y'] }], { sourceRef: 'lib.json' }).chains[0].verbatimRef, 'lib.json#0');
});

test('④ 原子落盘 explicit_logic.json + 反例冒泡 attention_bank.json；同源重导不翻倍；新来源 rawRefs 累加；坏盘不覆盖', () => {
  const dir = tmp('persist');
  const a = ingestAndDistillLogic({ input: NL, sourceRef: 'sop.md', dataDir: dir });
  assert.equal(a.savedTo, LOGIC_AT(dir));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['attention_bank.json', 'explicit_logic.json'], '无 .tmp 残留');
  assert.equal(JSON.parse(fs.readFileSync(LOGIC_AT(dir), 'utf8')).rules.length, 1);
  const it = JSON.parse(fs.readFileSync(path.join(dir, 'attention_bank.json'), 'utf8')).items['logic-avoid:重启服务'];
  assert.deepEqual([it.kind, it.sti >= 3, /直接 kill -9/.test(it.text)], ['avoid', true, true]);
  const b = ingestAndDistillLogic({ input: NL, sourceRef: 'sop.md', dataDir: dir });
  assert.deepEqual([b.rules[0].rawRefs, b.rules[0].support, b.rulesCount], [a.rules[0].rawRefs, 2, 1], '同出处重导：rawRefs 与 support 都不翻倍');
  const c = ingestAndDistillLogic({ input: '遇到进程僵死时，先读日志再重启服务，结果服务恢复；禁止清空 /tmp', sourceRef: 'sop2.md', dataDir: dir });
  const mr = c.rules.find((r) => r.action === '重启服务');
  assert.deepEqual([c.rulesCount, mr.support, mr.rawRefs.length, a.rules[0].rawRefs.every((x) => mr.rawRefs.includes(x)), mr.counterBounds.includes('清空 /tmp'), mr.counterBounds.includes('直接 kill -9')], [1, 3, 4, true, true, true]);
  assert.match(JSON.parse(fs.readFileSync(path.join(dir, 'attention_bank.json'), 'utf8')).items['logic-avoid:重启服务'].text, /清空 \/tmp/);
  assert.equal(ingestAndDistillLogic({ input: RECS, sourceRef: 'exp.json', dataDir: dir }).rulesCount, 2, '新动作并存，旧规则不丢');
  fs.writeFileSync(LOGIC_AT(dir), '{ bad');
  assert.equal(ingestAndDistillLogic({ input: NL, dataDir: dir }).error, 'CORRUPT_EXPLICIT_LOGIC');
  assert.equal(fs.readFileSync(LOGIC_AT(dir), 'utf8'), '{ bad', '坏文件不许被当空账覆盖');
});

test('⑤ GET /api/world/logic 盘上有规则读 persisted:true/source:production，没有退演示；MCP ingest_to_logic 可调且默认不写盘、不读任意路径', async () => {
  const dir = tmp('api');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9', port: 0 });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  try {
    const port = app.server.address().port;
    const demo = await getJson(port, '/api/world/logic');
    assert.deepEqual([demo.status, demo.json.persisted, demo.json.source, demo.json.rules.length], [200, false, 'demo', 1]);
    const names = MCP_TOOLS.map((t) => t.name); assert.ok(names.includes('ingest_to_logic'));
    const via = payload(call(1, 'ingest_to_logic', { text: NL, sourceRef: 'sop.md', persist: true }, dir));
    assert.deepEqual([via.ok, via.rulesCount, via.savedTo], [true, 1, LOGIC_AT(dir)]);
    const snap = () => [LOGIC_AT(dir), path.join(dir, 'attention_bank.json')].map((f) => fs.readFileSync(f, 'utf8'));
    const before = snap();
    const real = await getJson(port, `/api/world/logic?facts=${encodeURIComponent('读日志')}`);
    assert.deepEqual([real.status, real.json.persisted, real.json.source, real.json.readOnly, real.json.rules.map((r) => r.action), real.json.location.matchedReady, real.json.projection.ai.target], [200, true, 'production', true, ['重启服务'], ['重启服务'], 'ai']);
    assert.deepEqual(snap(), before, 'GET 只读，盘上两份文件一个字节不动');
  } finally { app.server.closeAllConnections?.(); await new Promise((r) => app.server.close(r)); }
  const d2 = tmp('mcp');
  const dry = payload(call(2, 'ingest_to_logic', { records: RECS }, d2));
  assert.deepEqual([dry.ok, dry.rulesCount, dry.savedTo, fs.readdirSync(d2)], [true, 1, null, []], '缺省 persist 不写盘');
  const f = path.join(d2, 'secret.md'); fs.writeFileSync(f, NL);
  assert.equal(payload(call(3, 'ingest_to_logic', { text: f }, d2)).extractedChainsCount, 0, 'MCP 传路径只当文本，不读盘');
});

test('⑥ 开场窗接入（<=3 条护栏）+ CLI 真跑目录 + 缺 --in 退出码 2 + check_real_wiring 全空', async () => {
  const dd = tmp('cc');
  assert.equal(buildLogicBrief(dd, '重启服务').lines.length, 0, '没有 explicit_logic.json 就是空，不拦任务');
  ingestAndDistillLogic({ input: NL, sourceRef: 'sop.md', dataDir: dd });
  assert.ok(buildLogicBrief(dd, '重启服务', { max: 1 }).lines.length <= 1);
  const seen = [];
  const fetchImpl = async (_u, init) => { seen.push(JSON.parse(init.body)); return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { role: 'assistant', content: '好了' } }] }) }; };
  await runCagedCodingTask({ task: '请处理服务卡死，需要重启服务', dataDir: dd, workspace: tmp('ws'), fetchImpl, maxSteps: 2 });
  assert.match(seen[0].messages[0].content, /\[显性逻辑护栏·导入\].*先补：读日志/);
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const script = path.join(root, 'tools/ingest_to_logic.mjs'); const inDir = tmp('in'); const out = tmp('out');
  fs.writeFileSync(path.join(inDir, 'sop.md'), NL); fs.writeFileSync(path.join(inDir, 'exp.json'), JSON.stringify(RECS)); fs.writeFileSync(path.join(inDir, 'skip.png'), 'x');
  const cli = JSON.parse(execFileSync(process.execPath, [script, '--in', inDir, '--data-dir', out], { encoding: 'utf8', env }));
  assert.deepEqual([cli.ok, cli.extractedChainsCount, cli.rulesCount, cli.skippedNoiseCount, fs.existsSync(LOGIC_AT(out))], [true, 7, 2, 3, true]);
  assert.throws(() => execFileSync(process.execPath, [script, '--in', path.join(inDir, 'nope.md')], { stdio: 'pipe', env }), (e) => e.status === 2);
  const h = checkArchitectureHealth(root);
  assert.deepEqual([h.reverseDeps, h.orphans, h.fakeWired], [[], [], []]);
});

test('⑦ buildLogicBrief 整句经验遇到换了说法的任务也能命中；无关任务不误拦；整句原样仍命中', () => {
  const dd = tmp('fz');
  const rule = { action: '给多文件大工程接入新认知器官', invariants: ['先用repo_map确认依赖方向'], effects: [], counterBounds: ['在Windows代码里调用cmd或系统路径'], domainBounds: {}, slots: {}, constants: {}, support: 2, rawRefs: ['t#1', 't#2'] };
  fs.writeFileSync(LOGIC_AT(dd), JSON.stringify({ version: 1, rules: [rule] }));
  const paraphrase = buildLogicBrief(dd, '给大工程的多个文件接入新的认知器官');
  assert.equal(paraphrase.relevantCount, 1, '换说法的任务必须命中整句经验');
  assert.match(paraphrase.lines.join('\n'), /先用repo_map确认依赖方向/);
  assert.equal(buildLogicBrief(dd, '写一份天气日报').relevantCount, 0, '无关任务不误命中');
  assert.equal(buildLogicBrief(dd, '给多文件大工程接入新认知器官').relevantCount, 1, '整句原样仍命中');
  const hit = buildLogicBrief(dd, '给多文件大工程接入新认知器官，且在Windows代码里调用cmd或系统路径');
  assert.match(hit.lines.join('\n'), /禁区「给多文件大工程接入新认知器官」/, '反例整句出现在任务里要升成禁区');
});
