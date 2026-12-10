// tests/open_self_positioning.test.mjs — 开放式自定位（算力 × 模态 × 生态）破界动作 + 探针/统御官接线 + 红线（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { assessOpenSelfPosition } from '../core/self_calibration.mjs';
import { readToolHelp } from '../cage-app/active_view_loop.mjs';
import { explainExpansions } from '../cage-app/workspace_engine.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const call = (port, method, p, body) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, (res) => {
    const c = []; res.on('data', (x) => c.push(x));
    res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString('utf8') }));
  });
  req.on('error', reject); if (data) req.write(data); req.end();
});
const actions = (r) => r.expansions.map((e) => e.action);

test('① assessOpenSelfPosition 四种场景精确裁决', () => {
  const easy = assessOpenSelfPosition({ taskComplexity: 0.2, confidence: 0.9, hostTools: ['node', 'git'], modalities: ['text'] });
  assert.equal(easy.ok, true); assert.equal(easy.withinBoundary, true); assert.deepEqual(easy.expansions, []); assert.equal(easy.primaryAction, 'PROCEED');
  assert.deepEqual(Object.keys(easy.selfPosition), ['compute', 'modality', 'ecosystem']);

  const unk = assessOpenSelfPosition({ unknownTools: ['ffmpeg'], hostTools: ['git'] });
  assert.equal(unk.withinBoundary, false); assert.equal(unk.primaryAction, 'INSPECT_TOOL_MANUAL');
  const ins = unk.expansions[0];
  assert.deepEqual(ins.tools, ['ffmpeg']); assert.equal(ins.commandHint, '<tool> --help');
  assert.ok(!actions(unk).includes('SYNTHESIZE_CUSTOM_SCRIPT'), '没有 node/python 就不能建议手搓脚本');

  const mod = assessOpenSelfPosition({ modalities: ['text'], missingModalities: ['vision', 'load_test'] });
  assert.deepEqual(actions(mod), ['INVOKE_MULTIMODAL_OR_SCRIPT']);
  assert.deepEqual(mod.expansions[0].missingModalities, ['vision', 'load_test']);
  assert.deepEqual(mod.selfPosition.modality.missing, ['vision', 'load_test']);

  const hard = assessOpenSelfPosition({ taskComplexity: 0.9, confidence: 0.4, hostTools: ['node', 'python'] });
  assert.deepEqual(actions(hard), ['ESCALATE_FRONTIER_MODEL', 'SYNTHESIZE_CUSTOM_SCRIPT']);
  const esc = hard.expansions[0].suggestedModels.join(' ');
  for (const m of ['gemini', 'claude', 'gpt']) assert.ok(esc.includes(m), m);
  assert.deepEqual(hard.expansions[1].runtimes, ['node', 'python']);
  assert.equal(hard.selfPosition.compute.weakerThanTask, true);
  assert.deepEqual(assessOpenSelfPosition({ taskComplexity: 0.9, confidence: 0.4, availableModels: ['my-big'] }).expansions[0].suggestedModels, ['my-big']);
  assert.equal(assessOpenSelfPosition({ taskComplexity: 0.9, confidence: 0.9 }).withinBoundary, true, '高复杂度但高置信不算超界');
  assert.doesNotThrow(() => assessOpenSelfPosition({ hostTools: null, unknownTools: 'x', computeBudget: null, taskComplexity: 'abc' }));
});

test('② 红线：self_calibration <=195 行零相对 import；--help 只读白名单；explainExpansions 人话', () => {
  const text = read('core/self_calibration.mjs');
  assert.ok(text.split(/\r?\n/).length <= 195);
  assert.ok(!/^\s*import\s[^;]*from\s+['"]\.\.?\//m.test(text) && !/import\(\s*['"]\.\.?\//.test(text));
  assert.deepEqual(JSON.parse(read('package.json')).dependencies ?? {}, {});
  assert.equal(readToolHelp('rm -rf /').ok, false);
  assert.equal(readToolHelp('rm -rf /').reason, 'NOT_WHITELISTED');
  assert.equal(readToolHelp('node').ok, true);
  const say = explainExpansions(assessOpenSelfPosition({ taskComplexity: 0.9, confidence: 0.3, hostTools: ['node'], unknownTools: ['gh'] }));
  assert.match(say, /超出本机单模型边界/); assert.match(say, /gh --help/); assert.match(say, /node/); assert.match(say, /gemini/);
  assert.equal(explainExpansions(assessOpenSelfPosition({ confidence: 0.9 })), '');
});

test('③ 真网关：active-probe 与 governor/reply 透出 openSelfPosition 与破界建议；DSH_STYLE_INTRO 在包里；world_facade 未动', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-self-'));
  const facade = path.join(root, 'core', 'world_facade.mjs');
  const hash = () => crypto.createHash('sha256').update(fs.readFileSync(facade)).digest('hex');
  const before = hash();
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start();
  console.log = log;
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  const pr = await call(port, 'POST', '/api/cockpit/active-probe', { purpose: '重构整个多模态渲染管线并压测', taskComplexity: 0.95, unknownTools: ['node', 'definitely-not-a-tool'], missingModalities: ['vision'], hostProbes: [{ id: 'node', cmd: 'node', args: ['-v'], capabilities: [] }] });
  assert.equal(pr.status, 200, pr.text.slice(0, 300));
  const p = JSON.parse(pr.text);
  assert.equal(p.ok, true); assert.ok(p.openSelfPosition, 'openSelfPosition 必须透出');
  assert.equal(p.openSelfPosition.withinBoundary, false);
  const acts = actions(p.openSelfPosition);
  for (const a of ['INSPECT_TOOL_MANUAL', 'INVOKE_MULTIMODAL_OR_SCRIPT', 'ESCALATE_FRONTIER_MODEL', 'SYNTHESIZE_CUSTOM_SCRIPT']) assert.ok(acts.includes(a), a);
  assert.deepEqual(p.openSelfPosition.selfPosition.ecosystem.hostTools, ['node']);
  assert.equal(p.toolHelp.find((h) => h.tool === 'node').ok, true);
  assert.equal(p.toolHelp.find((h) => h.tool === 'definitely-not-a-tool').reason, 'NOT_WHITELISTED');

  const rr = await call(port, 'POST', '/api/governor/reply', { text: '帮我把整个系统重构成多模态架构并核对 gh 参数', level: 'L0' });
  assert.equal(rr.status, 200, rr.text.slice(0, 300));
  const j = JSON.parse(rr.text);
  assert.ok(j.openSelfPosition && Array.isArray(j.openSelfPosition.expansions));
  assert.ok(j.waterfall.some((s) => s.name === 'open_self_position'));
  if (!j.openSelfPosition.withinBoundary) {
    assert.ok(j.breakoutAdvice.includes('建议') && j.headline.includes(j.breakoutAdvice));
    for (const lv of ['L0', 'L1']) assert.ok(JSON.stringify(j.levels[lv]).includes('建议'), `${lv} 要带破界建议`);
  }

  assert.ok(fs.existsSync(path.join(root, 'DSH_STYLE_INTRO.md')));
  assert.ok(/'DSH_STYLE_INTRO\.md'/.test(read('tools/pack_release.mjs')));
  assert.equal(hash(), before, 'world_facade.mjs 不许动');
});
