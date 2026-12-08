// tests/stereoscopic_self_and_triage.test.mjs — 立体自认知（能获/盲区/补盲）+ 空降屎山三态分拣（现状/教训/经验）；全部夹具跑在 os.tmpdir()
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildStereoscopicSelfModel, evaluateToolCognition } from '../core/self_calibration.mjs';
import { onboardLegacyRepo } from '../tools/onboard_legacy.mjs';
import { assembleBriefViaEffectBus } from '../tools/coder_brief_plugins.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const lines = (rel) => src(rel).split('\n').length;
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `stereo-${n}-`));
const mk = (dir, files) => { for (const [rel, c] of Object.entries(files)) { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, c); } return dir; };
const ALL_TOOLS = ['read_file', 'grep_code', 'run_node_test', 'lookup_experience', 'query_world_graph', 'pre_act_check', 'checkpoint_workspace'];

test('① 行数与边界：self_calibration <= 190 且零 import；onboard_legacy <= 145；world_facade 未被塞入新能力', () => {
  assert.ok(lines('core/self_calibration.mjs') <= 190, `${lines('core/self_calibration.mjs')} 行`);
  assert.ok(!/(?:^|\n)\s*import\b|\bimport\s*\(|\brequire\s*\(/.test(src('core/self_calibration.mjs')), '核心零 import');
  assert.ok(lines('tools/onboard_legacy.mjs') <= 145, `${lines('tools/onboard_legacy.mjs')} 行`);
  const f = src('core/world_facade.mjs');
  assert.ok(lines('core/world_facade.mjs') <= 220 && !/stereoscopic|triBucket|triage/i.test(f), 'world_facade 未被改动');
});

test('② buildStereoscopicSelfModel：通道清单准确；缺什么盲什么、补盲动作一一对应；全就绪时盲区为空', () => {
  const ready = buildStereoscopicSelfModel({ availableTools: [...ALL_TOOLS, 'my_custom_tool'], hasTests: true, hasSpatialTool: true, hasNetwork: true, userSpecClear: true });
  const ch = Object.fromEntries(ready.observableChannels.map((c) => [c.tool, c.channel]));
  assert.deepEqual([ch.read_file, ch.grep_code, ch.run_node_test, ch.lookup_experience, ch.query_world_graph, ch.pre_act_check, ch.checkpoint_workspace, ch.my_custom_tool],
    ['文件原文(只读)', '全仓正则检索', '0/1物理测试裁判', '历史经验库', '场景依赖图', '动作前风险预演', '多文件事务快照', 'my_custom_tool']);
  assert.deepEqual([ready.ok, ready.blindSpots, ready.acquisitionPlaybook], [true, [], []]);
  assert.deepEqual([ready.confidence.calibrated, ready.confidence.controlAction], [0.85, 'PROCEED']);
  assert.match(ready.briefLine, /能获:.*read_file=文件原文\(只读\).*盲区:无/);
  const blind = buildStereoscopicSelfModel({ availableTools: ['read_file'], hasTests: false, hasSpatialTool: false, userSpecClear: false });
  assert.deepEqual(blind.blindSpots.map((b) => b.code), ['BLIND_RUNTIME_BEHAVIOR', 'BLIND_SPATIAL_GEOMETRY', 'BLIND_EXTERNAL_LIVE_STATE', 'BLIND_USER_INTENT']);
  assert.deepEqual(blind.acquisitionPlaybook.map((p) => p.action), ['先写最小冒烟测试再改业务代码', '用脚本做数学/碰撞/边界自检，严禁靠文字盲猜坐标', '只基于本地磁盘事实与已有测试下结论', '先问1句反例确认再动手']);
  const noRead = buildStereoscopicSelfModel({ availableTools: ['grep_code'], hasTests: true, hasSpatialTool: true, hasNetwork: true });
  assert.deepEqual(noRead.blindSpots.map((b) => b.code), ['BLIND_SOURCE_CODE']);
  assert.equal(noRead.acquisitionPlaybook[0].action, '停止盲写，先申请读权限');
  assert.equal(noRead.confidence.calibrated, 0.45, '没有读权限 = 无原文证据，被物理封顶');
  const hist = buildStereoscopicSelfModel({ availableTools: ['read_file'], domainHistory: { n: 4, wins: 1 } });
  assert.deepEqual([hist.confidence.calibrated, hist.confidence.capsApplied], [0.55, ['HISTORY_WEIGHTED']]);
  assert.deepEqual(buildStereoscopicSelfModel().blindSpots.map((b) => b.code).includes('BLIND_SOURCE_CODE'), true, '空入参不抛错');
});

test('③ onboardLegacyRepo 三态分拣：现状 / 教训（FIXME+行号）/ 经验（被复用 >=2 次的公共模块）互相分开', () => {
  const dir = mk(tmp('shit'), {
    'package.json': JSON.stringify({ name: 'shit-mountain', main: 'index.mjs', dependencies: { left: '^1.0.0' } }),
    'index.mjs': "import './a.mjs';\nimport './b.mjs';\n",
    'a.mjs': "import { util } from './lib/util.mjs';\n// FIXME: 别改这里并发会炸\nexport const a = util();\n",
    'b.mjs': "import { util } from './lib/util.mjs';\nexport const b = util();\n",
    'lib/util.mjs': 'export const util = () => 1;\n',
    'tests/smoke.test.mjs': "import test from 'node:test';\ntest('x', () => {});\n",
  });
  const r = onboardLegacyRepo(dir);
  assert.equal(r.ok, true);
  const { currentState, lessons, experiences } = r.triBucket;
  assert.deepEqual([currentState.entries, currentState.tests, currentState.depCount], [['index.mjs'], ['tests/smoke.test.mjs'], 1]);
  assert.ok(Array.isArray(currentState.topDirs) && currentState.topDirs.includes('lib'));
  const fix = lessons.find((x) => x.kind === 'FIXME');
  assert.deepEqual([fix.file, fix.line], ['a.mjs', 2]);
  assert.match(fix.text, /别改这里并发会炸/);
  assert.ok(lessons.every((x) => x.kind !== 'PUBLIC_MODULE') && experiences.every((x) => x.kind !== 'FIXME'), '教训与经验不串桶');
  const pub = experiences.find((x) => x.kind === 'PUBLIC_MODULE');
  assert.deepEqual([pub.file, pub.reuseCount], ['lib/util.mjs', 2]);
  assert.ok(!experiences.some((x) => x.kind === 'PUBLIC_MODULE' && x.file === 'a.mjs'), '只被 index 引用 1 次的不算公共模块');
  assert.ok(experiences.some((x) => x.kind === 'TEST_TEMPLATE' && x.file === 'tests/smoke.test.mjs'));
  assert.deepEqual(r.briefing.triBucket.currentState, currentState, '摘要同步进 briefing');
  assert.ok(lessons.length <= 12 && experiences.length <= 10);
  const bare = onboardLegacyRepo(mk(tmp('bare'), { 'readme.txt': 'x' }));
  assert.deepEqual([bare.triBucket.experiences, bare.triBucket.lessons.some((x) => x.kind === 'RISK')], [[], true], '空仓：没有经验，只有风险教训');
});

test('④ coder_brief_plugins 经 effect_bus 真注入立体自认知；总线无未路由；架构体检全空', () => {
  const ws = tmp('ws'); const dd = tmp('dd');
  const toolForm = { toolIds: ['read_file', 'grep_code'], modes: ['builder'], pruned: { selected: 2, registry: 5 }, missingCaps: [] };
  const args = { workspace: ws, dataDir: dd, task: '读一下 core', brief0: '聚焦窗正文', toolForm, boundaryCheck: { action: 'PROCEED', reason: 'ok' }, calibLine: '' };
  const on = assembleBriefViaEffectBus(args);
  assert.ok(on.injectedBriefSections.includes('自认知校准'), on.injectedBriefSections.join(','));
  assert.match(on.brief, /\[立体自认知\] 能获:read_file=文件原文\(只读\)、grep_code=全仓正则检索｜盲区:BLIND_RUNTIME_BEHAVIOR,BLIND_SPATIAL_GEOMETRY,BLIND_EXTERNAL_LIVE_STATE｜补盲:先写最小冒烟测试再改业务代码/);
  assert.equal(on.busAudit.unroutedCount, 0, JSON.stringify(on.busAudit.unrouted));
  fs.mkdirSync(path.join(ws, 'tests'));
  assert.ok(!/BLIND_RUNTIME_BEHAVIOR/.test(assembleBriefViaEffectBus(args).brief), '工作区真有 tests/ 就不再报运行时盲区');
  const off = assembleBriefViaEffectBus(args, { disabledPlugins: ['calibration'] });
  assert.ok(!off.brief.includes('[立体自认知]'), '插件可热拔');
  assert.equal(off.busAudit.unroutedCount, 0);
  assert.deepEqual(checkArchitectureHealth(root), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  for (const d of [ws, dd]) fs.rmSync(d, { recursive: true, force: true });
});

test('⑤ evaluateToolCognition：盲区桥接 Affordance、正增益升格 L2、连败/负增益提重构、未覆盖盲区发造新工具信号', () => {
  const self = buildStereoscopicSelfModel({ availableTools: ALL_TOOLS, hasTests: false });
  const codes = self.blindSpots.map((b) => b.code);
  assert.deepEqual(codes, ['BLIND_RUNTIME_BEHAVIOR', 'BLIND_SPATIAL_GEOMETRY', 'BLIND_EXTERNAL_LIVE_STATE']);
  const toolSpecs = [
    { id: 'smoke', bridgesBlindSpot: 'BLIND_RUNTIME_BEHAVIOR', targetsEnv: 'repo', cost: 2 },
    { id: 'geom', bridgesBlindSpot: ['BLIND_SPATIAL_GEOMETRY'], targetsEnv: 'canvas', cost: 1 },
    { id: 'noise', targetsEnv: 'repo' },
    { id: 'neg', bridgesBlindSpot: 'NOT_A_BLIND_SPOT', targetsEnv: 'repo' },
    { id: 'once', bridgesBlindSpot: 'BLIND_RUNTIME_BEHAVIOR', targetsEnv: 'repo' },
    { id: 'fail1', targetsEnv: 'repo' },
  ];
  const usageHistory = [
    { toolId: 'smoke', ok: true, lift: 0.5 }, { toolId: 'smoke', ok: true, lift: 0.3 },
    { toolId: 'geom', ok: false, lift: 0, errorSig: 'E_AAA' }, { toolId: 'geom', ok: false, lift: 0, errorSig: 'E_BBB' }, { toolId: 'geom', ok: false, lift: 0, errorSig: 'E_BBB' },
    { toolId: 'neg', ok: true, lift: -0.2 }, { toolId: 'neg', ok: true, lift: -0.4 },
    { toolId: 'once', ok: true, lift: 0.9 },
    { toolId: 'fail1', ok: false, lift: 0, errorSig: 'E_ONE' },
  ];
  const r = evaluateToolCognition({ toolSpecs, worldContext: { repo: {} }, selfModel: self, usageHistory });
  assert.equal(r.ok, true);
  const by = Object.fromEntries(r.toolAffordances.map((a) => [a.id, a]));
  assert.deepEqual(by.smoke.bridgesBlindSpot, ['BLIND_RUNTIME_BEHAVIOR']);
  assert.equal(by.smoke.envBound, true); assert.equal(by.smoke.intersection, true);
  assert.equal(by.smoke.status, 'PROMOTE_TO_L2_EXPERIENCE'); assert.equal(by.smoke.meanLift, 0.4);
  assert.deepEqual(r.promoteToExperience, [{ toolId: 'smoke', uses: 2, meanLift: 0.4 }]);
  assert.equal(by.geom.envBound, false); assert.equal(by.geom.intersection, false, '目标对象不在 worldContext 里就不算交集');
  assert.equal(by.geom.status, 'REFINE_OR_RETIRE_TOOL'); assert.equal(by.geom.topError, 'E_BBB');
  assert.equal(by.neg.status, 'REFINE_OR_RETIRE_TOOL'); assert.deepEqual(by.neg.bridgesBlindSpot, []);
  assert.deepEqual(r.refineToolProposals.map((p) => p.toolId).sort(), ['geom', 'neg']);
  assert.equal(by.noise.status, 'IDLE_NOISE_CANDIDATE');
  assert.equal(by.once.status, 'KEEP_OBSERVING', '只用 1 次不够升格');
  assert.equal(by.fail1.status, 'KEEP_OBSERVING', '只败 1 次不触发重构');
  assert.deepEqual(r.uncoveredBlindSpots.map((b) => [b.code, b.signal]), [['BLIND_EXTERNAL_LIVE_STATE', 'NEED_NEW_TOOL']]);
  const empty = evaluateToolCognition();
  assert.deepEqual(empty, { ok: true, toolAffordances: [], promoteToExperience: [], refineToolProposals: [], uncoveredBlindSpots: [] });
});
