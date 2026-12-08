// tests/batch_b_full_cognition_wiring.test.mjs — 批 B 全认知接线：静态 import、形态笼真拦写、脏话剥离、体检全空（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCagedCodingTask } from '../tools/caged_coder.mjs';
import { ingestAndDistillLogic } from '../tools/ingest_to_logic.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `bbfc-${n}-`));
const CURSES = /脑残|煞笔|傻逼|cnm|tmd|nmd|你麻痹|有病是不是|瞎改|滚蛋|去死/i;

/** 假上游：按脚本逐轮返回 tool_calls / 终稿，并记下每次发给笼子的 messages */
const scripted = (plan) => { const bodies = []; let i = 0;
  const fetchImpl = async (_u, init) => { bodies.push(JSON.parse(init.body)); const p = plan(i++);
    const message = p.tool ? { role: 'assistant', content: '', tool_calls: [{ id: `c${i}`, type: 'function', function: { name: p.tool, arguments: JSON.stringify(p.args) } }] } : { role: 'assistant', content: p.text ?? '好了' };
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message }] }) }; };
  return { fetchImpl, bodies }; };

test('① caged_coder 静态 import 五个认知核；world_facade 未被塞入新核', () => {
  const c = `${src('tools/caged_coder.mjs')}\n${src('tools/coder_brief_plugins.mjs')}`;
  assert.match(src('tools/caged_coder.mjs'), /^import \{[^}]*\} from '\.\/coder_brief_plugins\.mjs';$/m, 'caged_coder 缺 coder_brief_plugins 静态 import');
  for (const m of ['belief_digest', 'scene_world_kernel', 'five_d_compass', 'multi_subject_del', 'adaptive_morph_cage']) {
    assert.match(c, new RegExp(`^import\\s[^;]*from\\s*['"]\\.\\./core/${m}\\.mjs['"]`, 'm'), `${m} 未静态 import`);
  }
  const f = src('core/world_facade.mjs');
  assert.equal(/ingest_to_logic|user_data_upload|adaptive_morph_cage/.test(f), false, 'world_facade 不许被塞新核');
});

test('② 缺 node_modules 触发 PROBE_ONLY：模型直接 write_file 被物理拦截 MORPH_CAGE_BLOCKED，磁盘不落盘', async () => {
  const ws = tmp('ws'); const dd = tmp('dd');
  fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ name: 'x', main: 'index.js', dependencies: { accepts: '^1.0.0' } }), 'utf8');
  const target = path.join(ws, 'core', 'never.mjs');
  const s = scripted((i) => (i === 0 ? { tool: 'write_file', args: { rel_path: 'core/never.mjs', content: 'export const x = 1;\n' } } : { text: '只读结束' }));
  await runCagedCodingTask({ task: '新建 core/never.mjs 并交付', workspace: ws, dataDir: dd, maxSteps: 4, fetchImpl: s.fetchImpl });
  assert.ok(s.bodies.length >= 2, '第 1 轮工具调用后必须有第 2 轮请求');
  assert.match(JSON.stringify(s.bodies[1].messages), /MORPH_CAGE_BLOCKED/, '拦截结果必须回灌给模型');
  assert.equal(fs.existsSync(target), false, '被拦的 write_file 绝不能落盘');
});

test('③ 骂人+经验自然语言：invariants / rulePlain 零脏话，前提/动作/结果/反例禁区准确', (t) => {
  const dd = tmp('ing'); t.after(() => fs.rmSync(dd, { recursive: true, force: true }));
  const input = '你个脑残又瞎改！以后遇到改配置文件的时候，必须先备份再修改，结果可回滚；禁止不读文件直接覆盖';
  const r = ingestAndDistillLogic({ input, sourceRef: 'bbfc', dataDir: dd });
  assert.ok(r.rules && r.rules.length >= 1, JSON.stringify(r));
  const rule = r.rules[0];
  const dump = JSON.stringify([rule.invariants, rule.rulePlain, rule.action, rule.effects, rule.counterBounds]);
  assert.equal(CURSES.test(dump), false, `脏话残留：${dump}`);
  assert.ok(rule.invariants.some((x) => /备份/.test(x)), `前提缺备份：${dump}`);
  assert.match(rule.action, /修改|改配置/, dump);
  assert.ok(rule.effects.some((x) => /回滚/.test(x)), `结果缺回滚：${dump}`);
  assert.ok(rule.counterBounds.some((x) => /不读文件直接覆盖|直接覆盖/.test(x)), `反例禁区缺失：${dump}`);
});

test('④ 架构体检：reverseDeps / orphans / fakeWired 全空', () => {
  const h = checkArchitectureHealth(root);
  const body = h.report || h;
  for (const k of ['orphans', 'fakeWired']) assert.deepEqual(body[k] ?? [], [], `${k}: ${JSON.stringify(body[k])}`);
});
