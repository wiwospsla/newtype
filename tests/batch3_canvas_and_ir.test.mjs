// tests/batch3_canvas_and_ir.test.mjs — 批次 3：外部异构原石接入口 + 第五方面思维显影画布
// 全部落盘都在 os.tmpdir()；真实仓库只读。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ingestExternalIR } from '../tools/ingest_external_ir.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `b3-${n}-`));
const json = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));

/** Docling / SCIP 风格异构原石：1 合法高惊奇 · 1 缺物证 · 1 同 cue 冗余噪音 · 1 合法干预 · 1 非对象垃圾 */
const IR = { items: [
  { id: 'doc:1', cue: 'pdf 表格识别', action: '改用 TableFormer', outcome: '表格还原率提升', contextKey: 'docling', verbatimRef: 'docling.json#/tables/0', surprisal: 0.9, scope: 'parse:table', claim: 'TableFormer 优于启发式切表', nodeId: 'scene:table', label: '表格解析' },
  { id: 'doc:2', cue: '页眉页脚', action: '丢弃', outcome: '无变化', contextKey: 'docling', surprisal: 0.9 }, // 缺 verbatimRef
  { id: 'doc:3', cue: 'pdf 表格识别', action: '再跑一遍', outcome: '一样', contextKey: 'docling', verbatimRef: 'docling.json#/tables/1', surprisal: 0.1 }, // 冗余噪音
  { id: 'scip:1', cue: '符号引用断链', action: '重建 SCIP 索引', outcome: '引用恢复', contextKey: 'scip', verbatimRef: 'index.scip#sym/42', interventional: true, scope: 'index:scip', claim: '断链先重建索引', nodeId: 'scene:scip', label: 'SCIP 索引' },
  'garbage',
] };

test('① 工具 <=145 行、零外部 npm 依赖；world_facade.mjs 未被改动', () => {
  const src = read('tools/ingest_external_ir.mjs');
  assert.ok(src.split('\n').length <= 146, `行数 ${src.split('\n').length}`);
  const specs = [...src.matchAll(/(?:from\s*|import\s*\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);
  for (const s of specs) assert.ok(s.startsWith('.') || s.startsWith('node:'), `外部依赖 ${s}`);
  const facade = read('core/world_facade.mjs');
  assert.ok(!facade.includes('ingest_external_ir'), 'facade 不许认识这个工具');
  assert.ok(facade.split('\n').length <= 216, 'world_facade.mjs 行数不许膨胀（BUG-006 修复后 213 行）');
  assert.ok(facade.includes('facade.flowBus = createFlowBus('));
});

test('② ingestExternalIR：缺物证/冗余噪音被过滤，合法原石真实落盘三份账', () => {
  const dir = tmp('ir');
  const r = ingestExternalIR(IR, { dataDir: dir, sourceType: 'docling' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.sourceType, 'docling');
  assert.equal(r.ingestedCount, 2, JSON.stringify(r));
  assert.equal(r.filteredCount, 3, JSON.stringify(r));
  const why = Object.fromEntries(r.rejected.map((x) => [x.index, x.reason]));
  assert.equal(why[1], 'MISSING_VERBATIM_REF');
  assert.equal(why[2], 'REDUNDANT_NOISE');
  assert.equal(why[4], 'MISSING_VERBATIM_REF');
  const ledger = json(dir, 'state_ledger.json');
  assert.deepEqual(ledger.events.map((e) => e.id), ['doc:1', 'scip:1']);
  assert.ok(ledger.events.every((e) => e.verbatimRef));
  assert.ok(JSON.stringify(json(dir, 'beliefs.json')).includes('TableFormer 优于启发式切表'), 'beliefs.json 必须带上信念');
  const scene = JSON.stringify(json(dir, 'scene_world.json'));
  assert.ok(scene.includes('scene:table') && scene.includes('scene:scip'), 'scene_world.json 必须长出两个节点');
});

test('② 边界：坏形状/缺 dataDir 不抛错不写盘；裸数组同样可吃；CLI 真能跑', () => {
  const dir = tmp('bad');
  assert.deepEqual(ingestExternalIR({ nope: 1 }, { dataDir: dir }), { ok: false, error: 'BAD_IR_PAYLOAD' });
  assert.deepEqual(ingestExternalIR(IR, {}), { ok: false, error: 'MISSING_DATA_DIR' });
  assert.equal(fs.existsSync(path.join(dir, 'state_ledger.json')), false);
  const arr = ingestExternalIR(IR.items, { dataDir: tmp('arr'), sourceType: 'scip' });
  assert.equal(arr.ingestedCount, 2); assert.equal(arr.sourceType, 'scip');
  const work = tmp('cli'); const out = path.join(work, 'data'); fs.mkdirSync(out, { recursive: true });
  const irFile = path.join(work, 'ir.json'); fs.writeFileSync(irFile, JSON.stringify(IR));
  const stdout = execFileSync(process.execPath, [path.join(REPO, 'tools/ingest_external_ir.mjs'), '--file', irFile, '--data-dir', out], { cwd: work, encoding: 'utf8' });
  const cli = JSON.parse(stdout);
  assert.equal(cli.ingestedCount, 2); assert.ok(fs.existsSync(path.join(out, 'state_ledger.json')));
});

test('③ user_ui.html：L0–L3 + 4 条显影接线 + Hard 5 个核心元素健在', () => {
  const html = read('cage-app/user_ui.html');
  for (const lv of ['L0', 'L1', 'L2', 'L3']) assert.ok(html.includes(`data-lv="${lv}"`) && html.includes(`setLevel('${lv}')`), `缺 ${lv} 切换`);
  for (const ep of ['/api/world/translate', '/api/world/niche', '/api/world/self-diagnosis', '/api/world/compile-view']) assert.ok(html.includes(ep), `缺接线 ${ep}`);
  for (const id of ['cardNiche', 'cardDiag', 'cardPareto']) assert.ok(html.includes(`id="${id}"`), `缺卡片 ${id}`);
  assert.ok(html.includes('ASK_HUMAN') && html.includes('paretoFront') && html.includes('needConfirm') && html.includes('j.source'));
  for (const id of ['glass', 'dossierDrawer', 'omniDrawer', 'chatBox', 'rulesDrawer']) assert.ok(html.includes(`id="${id}"`), `Hard 面板被误删：${id}`);
  const open = (html.match(/<div\b/g) || []).length; const close = (html.match(/<\/div>/g) || []).length;
  assert.ok(open >= close - 0 && open - close <= 0 || open === close, `div 不配平 open=${open} close=${close}`);
});

test('④ 真通电体检：ok:true 且 reverseDeps / orphans / fakeWired 全空', () => {
  const h = checkArchitectureHealth(REPO);
  assert.equal(h.ok, true, JSON.stringify(h));
  assert.deepEqual([h.reverseDeps, h.orphans, h.fakeWired], [[], [], []]);
});
