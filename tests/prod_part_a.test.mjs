// tests/prod_part_a.test.mjs — 生产级排雷 Part A：剥注释变异 / 幂等键 / 多 Mode 叠加 / 真通电（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateMutants, maskComments, runMutationCheck } from '../core/verify_gate.mjs';
import { createEngineerAgent } from '../core/engineer_agent.mjs';
import { composeModes, MODE_IDS } from '../core/mode_stack.mjs';
import { createWorldFacade, checkArchitectureHealth } from '../core/world_facade.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `parta-${n}-`));
const lines = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').split('\n').length;
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));

test('① 行数上限：verify_gate<=155 / engineer_agent<=195 / mode_stack<=135 / world_facade<=220；mode_stack 零相对 import', () => {
  assert.ok(lines('core/verify_gate.mjs') <= 155, `verify_gate ${lines('core/verify_gate.mjs')}`);
  assert.ok(lines('core/engineer_agent.mjs') <= 195, `engineer_agent ${lines('core/engineer_agent.mjs')}`);
  assert.ok(lines('core/mode_stack.mjs') <= 135, `mode_stack ${lines('core/mode_stack.mjs')}`);
  assert.ok(lines('core/world_facade.mjs') <= 220, `world_facade ${lines('core/world_facade.mjs')}`);
  const src = fs.readFileSync(path.join(root, 'core/mode_stack.mjs'), 'utf8');
  assert.deepEqual([...src.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"]([^'"]+)['"]/g)], [], 'mode_stack 不许 import 任何东西');
});

test('② 剥注释变异：maskComments 等长保位；注释里的 > / === / if 绝不被当代码变异；字符串里的 // 不当注释', () => {
  const src = "/* a > b === c if (z) */\n// if (q > 1) w === e\nexport const f = (a, b) => { if (a === b) return 'http://x'; return 0; }; // tail > === if (k)\n";
  const m = maskComments(src);
  assert.equal(m.length, src.length, '等长');
  assert.equal(m.split('\n').length, src.split('\n').length, '换行位置不变');
  assert.ok(!/[<>]|===|if \(z\)|if \(q/.test(m.split('\n')[0] + m.split('\n')[1]), '两行注释已被抹成空格');
  assert.ok(m.includes("'http://x'"), '字符串里的 // 原样保留');
  const muts = generateMutants(src);
  const commentEnd = src.indexOf('export');
  assert.deepEqual(muts.map((x) => x.kind).sort(), ['drop_first_if_guard', 'eq_to_neq']); // => 不算 >；注释里的 > 全被忽略
  for (const x of muts) {
    assert.equal(x.code.slice(0, commentEnd), src.slice(0, commentEnd), `${x.kind}: 开头两行注释必须原样不动`);
    assert.ok(x.code.endsWith('// tail > === if (k)\n'), `${x.kind}: 行尾注释必须原样不动`);
  }
  assert.ok(muts.find((x) => x.kind === 'eq_to_neq').code.includes('a !== b'), '变异落在真代码的 ===');
  assert.ok(muts.find((x) => x.kind === 'drop_first_if_guard').code.includes('if (false && (a === b))'), '变异落在真代码的 if，不是注释里的');
});

test('③ 只有注释含符号的源码 => 零变异体（NO_MUTANTS），不会拿注释假装变异；正则字面量里的 / 不乱剥', () => {
  const onlyComments = '// if (a > 1 && b === 2) {}\n/* x > y === z */\nexport const f = (x) => x + 1;\n';
  assert.deepEqual(generateMutants(onlyComments), []);
  assert.equal(runMutationCheck(onlyComments, () => true).verdict, 'NO_MUTANTS');
  const re = 'const r = /a\\/\\/b/; const g = (a, b) => a > b; // c > d\n';
  assert.equal(maskComments(re).includes('/a\\/\\/b/'), true, '正则字面量原样保留');
  const gt = generateMutants(re).find((x) => x.kind === 'gt_to_gte');
  assert.ok(gt && gt.code.includes('a >= b') && gt.code.endsWith('// c > d\n'), gt?.code);
});

test('④ 真变异闭环：测试够强 => ALL_KILLED；测试太弱 => FAKE_GREEN（注释不会给弱测试送"假杀"）', () => {
  const src = "// 注释里的 a > 5、a === 0、if (x) 都不是代码\nexport const f = (a) => { if (a === 0) return 'zero'; return a > 5 ? 'big' : 'small'; };\n";
  const load = (code) => new Function(`${code.replace('export const', 'const')}; return f;`)();
  const strong = (code) => { const f = load(code); return f(0) === 'zero' && f(5) === 'small' && f(6) === 'big'; };
  const weak = (code) => load(code)(6) === 'big';
  const ok = runMutationCheck(src, strong);
  assert.equal(ok.verdict, 'ALL_KILLED', JSON.stringify(ok)); assert.equal(ok.total, 3);
  const bad = runMutationCheck(src, weak);
  assert.equal(bad.verdict, 'FAKE_GREEN'); assert.ok(bad.survivedMutants.some((x) => x.kind === 'gt_to_gte'), '弱测试放过了边界 a=5 的 > → >=');
});

test('⑤ 幂等键：同 key 不重复副作用；新实例（模拟重启）也跳过；fn 抛错不记账；并发同 key 只跑一次', async () => {
  const dir = tmp('idem'); const effect = path.join(dir, 'effect.log');
  const bump = (tag) => () => { fs.appendFileSync(effect, `${tag}\n`); return { wrote: tag }; };
  const a = createEngineerAgent({ dataDir: dir });
  const r1 = await a.runIdempotentStep('step:write-report', bump('A'));
  assert.equal(r1.skipped, false); assert.deepEqual(r1.result, { wrote: 'A' }); assert.equal(r1.persisted, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'working_memory.json'), 'utf8')).completedKeys['step:write-report'].result.wrote, 'A', '账已原子落盘');
  const r2 = await a.runIdempotentStep('step:write-report', bump('B'));
  assert.deepEqual({ skipped: r2.skipped, cached: r2.cached }, { skipped: true, cached: { wrote: 'A' } });
  const b = createEngineerAgent({ dataDir: dir }); // 进程重启
  const r3 = await b.runIdempotentStep('step:write-report', bump('C'));
  assert.equal(r3.skipped, true); assert.deepEqual(r3.cached, { wrote: 'A' });
  assert.equal(fs.readFileSync(effect, 'utf8'), 'A\n', '副作用全程只发生 1 次');

  await assert.rejects(() => b.runIdempotentStep('step:boom', () => { throw new Error('炸'); }), /炸/);
  assert.equal(Object.hasOwn(b.loadWorkingMemory().completedKeys, 'step:boom'), false, '失败的步不记账，重试能真跑');
  assert.equal((await b.runIdempotentStep('step:boom', bump('D'))).skipped, false);

  const [x, y] = await Promise.all([b.runIdempotentStep('step:par', async () => { await new Promise((r) => setTimeout(r, 20)); return bump('E')(); }), b.runIdempotentStep('step:par', bump('F'))]);
  assert.equal(x, y, '并发同 key 共用同一次执行');
  assert.equal(fs.readFileSync(effect, 'utf8').split('\n').filter((l) => l === 'E' || l === 'F').length, 1);
  await assert.rejects(() => b.runIdempotentStep('', () => 1), /key/);
  assert.equal(b.setGoal('换了目标').completedKeys['step:write-report'], undefined, '换目标 = 账清空');
});

test('⑥ composeModes：builder 自动叠 qa+cicd；touchedUi 叠 sim_user；工具并集、门禁取并集、strict 取最大；与入参顺序无关', () => {
  assert.equal(MODE_IDS.length, 8);
  assert.deepEqual([...MODE_IDS].sort(), ['architect', 'builder', 'cicd', 'librarian', 'postmortem', 'product', 'qa', 'sim_user']);
  const b = composeModes(['builder']);
  assert.equal(b.ok, true); assert.deepEqual(b.modes, ['builder', 'qa', 'cicd']); assert.deepEqual(b.autoAdded, ['qa', 'cicd']);
  assert.ok(b.tools.includes('write_file') && b.tools.includes('run_mutation_verify') && b.tools.includes('check_real_wiring'));
  assert.ok(b.gates.includes('MUTATION_ALL_KILLED') && b.gates.includes('WIRING_EMPTY') && b.gates.includes('DELIVERY_GATE'));
  assert.equal(b.strict, 3, '最严者说了算'); assert.equal(b.writable, true);
  const ui = composeModes(['builder'], { touchedUi: true });
  assert.ok(ui.modes.includes('sim_user') && ui.autoAdded.includes('sim_user'));
  assert.deepEqual(composeModes(['cicd', 'builder', 'qa'], { touchedUi: true }).modes, composeModes(['qa', 'builder', 'cicd'], { touchedUi: true }).modes);
  assert.deepEqual(composeModes('builder,qa').modes, ['builder', 'qa', 'cicd'], '字符串逗号入参同样可用');
  const q = composeModes(['qa']);
  assert.equal(q.writable, false); assert.equal(q.tools.includes('write_file'), false, '只叠只读 Mode 不会凭空得到写权限');
  assert.equal(composeModes(['qa', 'nope']).ok, false); assert.deepEqual(composeModes(['qa', 'nope']).unknown, ['nope']);
  assert.equal(composeModes([]).ok, false, '空 Mode = 没有门禁 = 不放行');
  assert.equal(composeModes(['__proto__', 'constructor']).ok, false, '原型链名字不算 Mode');
});

test('⑦ GET /api/world/modes 免口令只读：叠加结果真从网关出来；非法 id 返 400；不往 dataDir 写文件；facade 同口径', async (t) => {
  const dir = tmp('api');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const before = fs.readdirSync(dir).sort().join(',');
  const ok = await getJson(port, '/api/world/modes?ids=builder&ui=1');
  assert.equal(ok.status, 200); assert.equal(ok.json.ok, true);
  assert.deepEqual(ok.json.modes, ['builder', 'qa', 'cicd', 'sim_user']);
  assert.deepEqual(ok.json.autoAdded, ['qa', 'cicd', 'sim_user']);
  assert.equal(ok.json.available.length, 8);
  assert.deepEqual(ok.json.gates, createWorldFacade(tmp('facade')).modeStack.composeModes(['builder'], { touchedUi: true }).gates, '端点与 facade 端口是同一份实现');
  const noUi = await getJson(port, '/api/world/modes?ids=builder');
  assert.equal(noUi.json.modes.includes('sim_user'), false);
  const bad = await getJson(port, '/api/world/modes?ids=builder,zzz');
  assert.equal(bad.status, 400); assert.deepEqual(bad.json.unknown, ['zzz']);
  assert.equal((await getJson(port, '/api/world/modes')).status, 400, '不给 ids = 没有 Mode = 400');
  assert.equal(fs.readdirSync(dir).sort().join(','), before, '只读：不新增任何文件');
});

test('⑧ check_real_wiring：reverseDeps / orphans / fakeWired 全空（mode_stack 经 proxy→admin_api→facade 真通电）', () => {
  assert.deepEqual(checkArchitectureHealth(root), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
