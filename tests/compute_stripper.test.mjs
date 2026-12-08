// tests/compute_stripper.test.mjs — 反黑箱剥皮核：剥皮正反例 / 能力分流 / 3 个真实入口通电（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMPUTE_OPS, stripAndParse, buildOperatorPrompt, routeCapability } from '../core/compute_stripper.mjs';
import { createWorldFacade, checkArchitectureHealth } from '../core/world_facade.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { createToolExecutor, TOOLS } from '../tools/caged_coder.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `strip-${n}-`));
const lines = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').split('\n').length;
const IDS = ['parse_intent', 'locate_cause', 'emit_patch', 'extract_rule', 'check_contradiction', 'render_plain'];

test('① 零相对 import / 零外部依赖，core/compute_stripper <= 155 行，world_facade <= 220 行', () => {
  const src = fs.readFileSync(path.join(root, 'core', 'compute_stripper.mjs'), 'utf8');
  assert.deepEqual([...src.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]), [], '不许任何 import');
  assert.ok(lines('core/compute_stripper.mjs') <= 155, `行数 ${lines('core/compute_stripper.mjs')}`);
  assert.ok(lines('core/world_facade.mjs') <= 220, `行数 ${lines('core/world_facade.mjs')}`);
  assert.deepEqual(Object.keys(COMPUTE_OPS), IDS);
  for (const id of IDS) {
    const s = COMPUTE_OPS[id];
    assert.equal(s.id, id); assert.ok(s.maxInputChars > 0);
    assert.ok(s.requiredFields.length > 0 && s.requiredFields.every((k) => k in s.fieldTypes));
    assert.ok(Object.values(s.fieldTypes).every((t) => ['string', 'number', 'boolean', 'array'].includes(t)));
  }
  assert.ok(Object.isFrozen(COMPUTE_OPS));
});

test('② CRANE+BAML 剥皮：scratch 推演 + 道歉滑跪 + 围栏 + 尾逗号 → 只剩干净强类型 data', () => {
  const dirty = '抱歉，我错了，对不起！<scratch>先想想……{"file":"decoy.mjs","cause":"假的","evidence":"假的"} 这里有 } 括号</scratch>\n好的，这是结果：\n```json\n{"file":"a.mjs","cause":"空指针","evidence":"line 3",}\n```\n以后注意。';
  const r = stripAndParse(dirty, 'locate_cause');
  assert.equal(r.ok, true); assert.equal(r.opId, 'locate_cause');
  assert.deepEqual(r.data, { file: 'a.mjs', cause: '空指针', evidence: 'line 3' });
  assert.ok(r.strippedChars > 0);
  assert.equal(stripAndParse('OK:{"summary":"s","nextStep":"n"}', 'render_plain').strippedChars, 3, '被剥掉的字数精确');
  assert.equal(stripAndParse('{"summary":"s","nextStep":"n"}', 'render_plain').strippedChars, 0, '干净输出不剥');
  // _think 槽整槽丢弃，字数计入 strippedChars
  const t = stripAndParse('{"_think":"abcdef","goal":"修bug","constraints":[],"ambiguities":["x"]}', 'parse_intent');
  assert.equal(t.ok, true); assert.deepEqual(Object.keys(t.data), ['goal', 'constraints', 'ambiguities']); assert.equal(t.strippedChars, 8);
  // 宽进修复：智能引号 / 无引号键 / 单引号串；字符串里的括号与转义不误切；多个对象取最后一个；未闭合 scratch 标签
  assert.equal(stripAndParse("{file:'a.mjs', cause:'c', evidence:'e'}", 'locate_cause').data.file, 'a.mjs');
  assert.equal(stripAndParse('{“file”:“b.mjs”,“cause”:“c”,“evidence”:“e”}', 'locate_cause').data.file, 'b.mjs');
  assert.equal(stripAndParse('{"file":"a}b.mjs","cause":"say \\"hi\\" }","evidence":"e"}', 'locate_cause').data.cause, 'say "hi" }');
  assert.equal(stripAndParse('{"file":"old","cause":"c","evidence":"e"} 改了：{"file":"new","cause":"c","evidence":"e"}', 'locate_cause').data.file, 'new');
  assert.equal(stripAndParse('<scratch>想想\n{"file":"x","cause":"c","evidence":"e"}', 'locate_cause').data.file, 'x');
  assert.equal(stripAndParse('{"file":"a","cause":"c","evidence":"e","line":7}', 'locate_cause').data.line, 7, '可选字段合法');
  assert.equal(stripAndParse('{"contradicts":false,"conflictWith":[],"reason":"无"}', 'check_contradiction').data.contradicts, false);
});

test('②b 反例：缺字段/错类型/编造字段/无 JSON/未知算子 → ok:false + 1 行 retryHint', () => {
  const bad = (raw, op, re) => {
    const r = stripAndParse(raw, op);
    assert.equal(r.ok, false, raw); assert.equal(r.opId, op); assert.match(r.error, re);
    assert.ok(r.retryHint.length > 0 && !r.retryHint.includes('\n'), '1 行'); assert.ok(r.retryHint.length < 200);
    assert.equal('data' in r, false);
    return r;
  };
  const m = bad('{"file":"a","cause":"c"}', 'locate_cause', /^missing:evidence$/);
  assert.match(m.retryHint, /^locate_cause missing:evidence; 只输出 \{file:string,cause:string,evidence:string,line\?:number\}$/);
  bad('{"file":"a","cause":"c","evidence":"e","line":"3"}', 'locate_cause', /^type:line expect number got string$/);
  bad('{"file":"a","cause":"c","evidence":"e","extra":1}', 'locate_cause', /^undeclared:extra$/);
  bad('{"file":"a","cause":["x"],"evidence":"e"}', 'locate_cause', /^type:cause expect string got array$/);
  bad('{"file":null,"cause":"c","evidence":"e"}', 'locate_cause', /got null$/);
  bad('{"goal":"g","constraints":"x","ambiguities":[]}', 'parse_intent', /^type:constraints expect array got string$/);
  bad('{"goal":"g","constraints":{},"ambiguities":[]}', 'parse_intent', /got object$/);
  bad('{"contradicts":"no","conflictWith":[],"reason":"r"}', 'check_contradiction', /expect boolean got string/);
  bad('<scratch>{"file":"a","cause":"c","evidence":"e"}</scratch>只有道歉', 'locate_cause', /^no_json_object$/);
  bad('["a"]', 'locate_cause', /^no_json_object$/);
  bad('{"_think":"只剩推演"}', 'locate_cause', /^missing:file$/);
  bad('{"file":"a","cause":"c","evidence":"e"}', 'nope', /^unknown_op:nope$/);
  bad('{"file":"a"}', 'toString', /^unknown_op:toString$/);
  bad('{}', '__proto__', /^unknown_op:__proto__$/);
  assert.match(stripAndParse('{}', undefined).error, /^unknown_op:undefined$/);
  assert.equal(stripAndParse(null, 'locate_cause').ok, false);
});

test('②c buildOperatorPrompt：极简纯算力指令头 <= 500 字，无人格，输入按 maxInputChars 截断', () => {
  for (const id of IDS) {
    const p = buildOperatorPrompt(id, {});
    const [head, tail] = p.split('\n---\n');
    assert.ok(head.length <= 500, `${id} 指令头 ${head.length}`);
    assert.ok(head.startsWith(`[${id}]`) && head.includes('<scratch>'));
    assert.doesNotMatch(head, /你是|助手|assistant|请问/);
    assert.deepEqual(Object.keys(JSON.parse(tail)), COMPUTE_OPS[id].inputs);
    for (const k of COMPUTE_OPS[id].requiredFields) assert.ok(head.includes(k), `${id} 应声明输出字段 ${k}`);
  }
  const big = buildOperatorPrompt('parse_intent', { text: 'x'.repeat(5000) });
  assert.equal(JSON.parse(big.split('\n---\n')[1]).text.length, COMPUTE_OPS.parse_intent.maxInputChars);
  const mix = JSON.parse(buildOperatorPrompt('emit_patch', { file: 'a.mjs', cause: { x: 1 }, code: undefined }).split('\n---\n')[1]);
  assert.deepEqual(mix, { file: 'a.mjs', cause: '{"x":1}', code: '' });
  assert.throws(() => buildOperatorPrompt('nope', {}), /unknown_op:nope/);
  assert.throws(() => buildOperatorPrompt(undefined), /unknown_op/);
  assert.equal(JSON.parse(buildOperatorPrompt('render_plain').split('\n---\n')[1]).facts, '', '缺 payload 不抛');
});

test('③ routeCapability 自动分流 + 按实测胜率降级', () => {
  const ops = (f, s) => routeCapability(f, s).ops;
  assert.deepEqual(ops({ isVagueText: true }), ['parse_intent']);
  assert.deepEqual(ops({ hasError: true, hasCode: true }), ['locate_cause', 'emit_patch']);
  assert.deepEqual(ops({ hasError: true }), ['locate_cause']);
  assert.deepEqual(ops({ hasCode: true }), ['parse_intent'], '只有代码没报错：不瞎补丁，退回先问清意图');
  assert.deepEqual(ops({ isNewRule: true }), ['check_contradiction', 'extract_rule']);
  assert.deepEqual(ops({ needUserSummary: true }), ['render_plain']);
  assert.deepEqual(ops({}), ['parse_intent']); assert.deepEqual(ops(), ['parse_intent']); assert.deepEqual(ops(null), ['parse_intent']);
  assert.deepEqual(ops({ isVagueText: true, hasError: true, hasCode: true, needUserSummary: true }), ['parse_intent', 'locate_cause', 'emit_patch', 'render_plain']);
  const base = routeCapability({ hasError: true, hasCode: true });
  assert.deepEqual(base.fallback, { locate_cause: 'parse_intent', emit_patch: 'render_plain' }); assert.deepEqual(base.degraded, []);
  // 降级：样本够且胜率 < 0.4 才降；刚好 0.4 / 样本不足 / 无记录都不降
  const low = routeCapability({ hasError: true, hasCode: true }, { locate_cause: { pass: 1, total: 5 } });
  assert.deepEqual(low.ops, ['parse_intent', 'emit_patch']); assert.deepEqual(low.degraded, [{ op: 'locate_cause', rate: 0.2, use: 'parse_intent' }]);
  assert.deepEqual(ops({ hasError: true }, { locate_cause: { pass: 2, total: 5 } }), ['locate_cause'], '0.4 不降');
  assert.deepEqual(ops({ hasError: true }, { locate_cause: { pass: 0, total: 2 } }), ['locate_cause'], '样本不足不降');
  assert.deepEqual(ops({ hasError: true }, { locate_cause: { pass: 0, total: 3 } }), ['parse_intent'], '3 个样本就算数');
  assert.deepEqual(ops({ hasError: true }, { locate_cause: 0.1 }), ['parse_intent']);
  assert.deepEqual(ops({ hasError: true }, { locate_cause: 0.9 }), ['locate_cause']);
  assert.deepEqual(ops({ hasError: true }, { locate_cause: null }), ['locate_cause']);
  assert.deepEqual(ops({ hasError: true }, null), ['locate_cause']);
  assert.deepEqual(ops({ isVagueText: true, hasError: true }, { locate_cause: 0 }), ['parse_intent'], '降级后去重');
  assert.deepEqual(ops({ needUserSummary: true }, { render_plain: 0 }), ['render_plain'], '无备选就留原算子');
  assert.deepEqual(ops({ isNewRule: true }, { check_contradiction: 0.1 }), ['render_plain', 'extract_rule']);
});

test('④a facade.stripper 薄端口 + caged_coder route_compute_op 真通电', () => {
  const f = createWorldFacade(tmp('facade'));
  assert.deepEqual(Object.keys(f.stripper).sort(), ['COMPUTE_OPS', 'buildOperatorPrompt', 'routeCapability', 'stripAndParse']);
  assert.equal(f.stripper.stripAndParse, stripAndParse);
  assert.ok(TOOLS.some((t) => t.function.name === 'route_compute_op'));
  const ex = createToolExecutor({ workspace: tmp('ws'), dataDir: tmp('data') });
  const out = JSON.parse(ex.execTool('route_compute_op', { frame: { hasError: true, hasCode: true }, payload: { error: 'E!', code: 'C!' } }));
  assert.deepEqual(out.ops, ['locate_cause', 'emit_patch']);
  assert.ok(out.prompt.startsWith('[locate_cause]') && out.prompt.includes('E!') && out.prompt.includes('C!'));
  const low = JSON.parse(ex.execTool('route_compute_op', { frame: { hasError: true }, stats: { locate_cause: 0.1 } }));
  assert.deepEqual(low.ops, ['parse_intent']); assert.ok(low.prompt.startsWith('[parse_intent]'));
});

test('④b GET /api/world/stripper 免口令只读；真实仓库体检 ok:true 且全空', async (t) => {
  const dir = tmp('api');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const before = fs.readdirSync(dir).sort().join(',');
  const j = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: '/api/world/stripper' }, (res) => {
    const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
  }).on('error', reject));
  assert.equal(j.status, 200); assert.equal(j.json.ok, true);
  assert.deepEqual(j.json.ops, IDS);
  assert.deepEqual(j.json.sampleRoute.ops, ['locate_cause', 'emit_patch']);
  assert.equal(fs.readdirSync(dir).sort().join(','), before, '只读：不新增任何文件');
  assert.deepEqual(checkArchitectureHealth('D:/newtype'), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
