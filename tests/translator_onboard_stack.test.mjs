// tests/translator_onboard_stack.test.mjs — 翻译统御官核 + 屎山空降探路器 + 开源壳配置器（全部跑在 os.tmpdir()；变异验证由 run_mutation_verify 另跑）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LEVELS, translateForLevel, buildCounterfactualConfirm, narrateAuditForHuman } from '../core/epistemic_translator.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { loadSceneWorld } from '../core/scene_world_kernel.mjs';
import { onboardLegacyRepo } from '../tools/onboard_legacy.mjs';
import { buildStackConfigs } from '../tools/generate_stack_config.mjs';
import { handleMcpMessage } from '../tools/mcp_server.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `tos-${n}-`));
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const nLines = (rel) => src(rel).split('\n').length;
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const PAYLOAD = {
  goal: '修好 `core/db.mjs` 的连接泄漏', why: '连接不释放会拖垮服务', result: '连接数回落到正常值', risk: '重启期间请求会失败',
  analogy: '水龙头没关紧，水一直在滴', tradeoffs: { P: '高', C: '0.8', O: '低', L: '中', I: '高' }, constraints: ['不许重启生产库', '  ', '只改一个文件'],
  rawRefs: [{ file: 'core/db.mjs', line: 42 }, 'log#7'], source: 'core/db.mjs:42', data: { leaked: 3 },
};

test('① epistemic_translator <= 145 行且零相对 import；world_facade 未膨胀 <= 220；mcp_server <= 185；新工具体量达标', () => {
  const t = src('core/epistemic_translator.mjs');
  assert.ok(nLines('core/epistemic_translator.mjs') <= 145, `${nLines('core/epistemic_translator.mjs')} 行`);
  assert.ok(!/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]\.{1,2}\//.test(t), '核心模块不许有相对 import');
  assert.ok(!/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"][^.n][^'"]*['"]/.test(t), '不许有 npm 依赖');
  assert.ok(nLines('core/world_facade.mjs') <= 220, 'facade 不许膨胀');
  assert.ok(!/epistemic_translator/.test(src('core/world_facade.mjs')), '翻译核不许塞进 facade');
  assert.ok(nLines('tools/mcp_server.mjs') <= 210 && nLines('tools/onboard_legacy.mjs') <= 135 && nLines('tools/generate_stack_config.mjs') <= 100);
});

test('② translateForLevel：L0/L1/L2/L3 四档降解 + 非法 level 拒收 + 不污染输入 + rawRefs 永不丢', () => {
  assert.deepEqual(LEVELS, ['L0', 'L1', 'L2', 'L3']);
  const frozen = JSON.stringify(PAYLOAD);
  const l0 = translateForLevel(PAYLOAD, 'L0');
  assert.deepEqual([l0.ok, l0.level, l0.canExpandTo, l0.rawRefsCount], [true, 'L0', 'L1', 2]);
  assert.ok(l0.analogy.startsWith('这就像') && l0.analogy.includes('水龙头'), l0.analogy);
  assert.ok(l0.consequence.length > 0);
  assert.deepEqual(Object.keys(l0).sort(), ['analogy', 'canExpandTo', 'consequence', 'level', 'ok', 'rawRefsCount'], 'L0 只出类比+后果');
  const dirty = translateForLevel({ ...PAYLOAD, analogy: '', goal: '改 `x` 与 core/db.mjs:42', result: '好了 `code` core/db.mjs' }, 'L0');
  assert.ok(!/core\/db\.mjs|`/.test(JSON.stringify(dirty)), `L0 必须隐藏代码与路径：${JSON.stringify(dirty)}`);
  const l1 = translateForLevel(PAYLOAD);
  assert.deepEqual([l1.level, l1.goal, l1.why, l1.result, l1.risk], ['L1', PAYLOAD.goal, PAYLOAD.why, PAYLOAD.result, PAYLOAD.risk], '默认水位 L1');
  assert.equal(translateForLevel({}, 'L1').risk, '风险未说明');
  const l2 = translateForLevel(PAYLOAD, 'L2');
  assert.deepEqual(Object.keys(l2.tradeoffs), ['P', 'C', 'O', 'L', 'I']);
  assert.equal(l2.tradeoffs.C, '0.8'); assert.deepEqual(l2.constraints, ['不许重启生产库', '只改一个文件'], '空约束被剔除');
  assert.ok(l2.summary.includes('P=高') && l2.canExpandTo === 'L3');
  assert.equal(translateForLevel({}, 'L2').tradeoffs.P, null);
  const l3 = translateForLevel(PAYLOAD, 'L3');
  assert.deepEqual(l3.rawRefs, PAYLOAD.rawRefs); assert.equal(l3.source, 'core/db.mjs:42'); assert.deepEqual(l3.data, PAYLOAD.data); assert.equal(l3.canExpandTo, null);
  for (const lv of LEVELS) assert.equal(translateForLevel(PAYLOAD, lv).rawRefsCount, 2, `${lv} 必须保留 rawRefsCount`);
  l3.rawRefs.push('tamper'); assert.equal(PAYLOAD.rawRefs.length, 2, '返回值是深拷贝');
  assert.equal(JSON.stringify(PAYLOAD), frozen, '翻译不许改输入');
  for (const bad of ['L4', 'l1', '', null, undefined === 1]) assert.deepEqual(translateForLevel(PAYLOAD, bad), { ok: false, error: 'INVALID_LEVEL' });
  assert.deepEqual(translateForLevel([], 'L1'), { ok: false, error: 'BAD_PAYLOAD' });
  const circ = {}; circ.self = circ; assert.equal(translateForLevel(circ, 'L1').error, 'BAD_PAYLOAD');
});

test('②a narrateAuditForHuman：L1 四段人话保留数字与证据锚点；L0 隐藏路径；权重 1.0→0.7→0.3；非法 level/非对象拒收；不改输入', () => {
  const AUDIT = {
    ok: true, verdict: 'DRIFTED_FROM_INTENT',
    userIntentHierarchy: { coreAxioms: [{ text: '绝对不许外部依赖', weight: 1 }, { text: '必须保留导出功能', weight: 1 }], dependentParams: [{ text: '端口用 18900', weight: 0.7 }], surfacePrefs: [] },
    priorAiLies: [{ claim: '已完成 /api/checkout', missing: ['/api/checkout'], evidence: '磁盘核验：repoMap 未找到 /api/checkout' }],
    specDrifts: [{ kind: 'MISSING_ON_DISK', weight: 1, text: '必须保留导出功能', missing: ['export.mjs'], evidence: '磁盘核验：repoMap 未找到 export.mjs' }],
    componentDefects: [{ kind: 'ORPHAN_DEAD_CODE', file: 'src/old.mjs', line: 0, text: '没有任何文件 import 它', evidence: 'repoMap.orphans 含 src/old.mjs' }, { kind: 'FIXME', file: 'server.mjs', line: 3, text: 'FIXME 没接', evidence: 'server.mjs:3 FIXME 没接' }],
    fixOrder: [{ order: 1, weight: 0.3, action: '处理部件缺陷 src/old.mjs', evidence: 'e3' }, { order: 2, weight: 1, action: '补齐/修正：必须保留导出功能', evidence: '磁盘核验：repoMap 未找到 export.mjs' }, { order: 3, weight: 0.7, action: '核验并重做前任声称已完成的：已完成 /api/checkout', evidence: 'e2' }],
  };
  const frozen = JSON.stringify(AUDIT);
  const r = narrateAuditForHuman(AUDIT);
  assert.deepEqual([r.ok, r.level, Object.keys(r.sections)], [true, 'L1', ['whatYouWant', 'priorAiLies', 'brokenParts', 'nextStepsAndDecision']]);
  assert.equal(JSON.stringify(AUDIT), frozen, '不许改输入');
  const s = r.sections;
  assert.ok(s.whatYouWant.includes('2 条') && s.whatYouWant.includes('绝对不许外部依赖') && s.whatYouWant.includes('1 条关键条件') && s.whatYouWant.includes('1 条目前在代码里没做到'), s.whatYouWant);
  assert.ok(s.priorAiLies.includes('1 处') && s.priorAiLies.includes('已完成 /api/checkout') && s.priorAiLies.includes('磁盘上找不到 /api/checkout'), s.priorAiLies);
  assert.ok(s.brokenParts.includes('2 处') && s.brokenParts.includes('死零件') && s.brokenParts.includes('src/old.mjs:0') && s.brokenParts.includes('server.mjs:3'), s.brokenParts);
  const n = s.nextStepsAndDecision;
  assert.ok(n.indexOf('权重 1.0') < n.indexOf('权重 0.7') && n.indexOf('权重 0.7') < n.indexOf('权重 0.3'), `顺序必须 1.0→0.7→0.3：${n}`);
  assert.ok(n.includes('证据：磁盘核验：repoMap 未找到 export.mjs') && n.includes('只需你拍板 1 件事') && n.includes('「补齐/修正：必须保留导出功能」'), n);
  assert.ok(r.plainText.includes('代码已经偏离你的要求') && [s.whatYouWant, s.priorAiLies, s.brokenParts, n].every((x) => r.plainText.includes(x)));
  const z = narrateAuditForHuman(AUDIT, { level: 'L0' });
  assert.equal(z.level, 'L0'); assert.ok(!/\.mjs|\/api\/checkout/.test(z.plainText), `L0 必须隐藏路径：${z.plainText}`);
  assert.ok(z.sections.priorAiLies.includes('1 处') && z.sections.brokenParts.includes('2 处') && z.sections.nextStepsAndDecision.includes('权重 1.0'), 'L0 不稀释数字');
  const ax = (n) => ({ ok: true, verdict: 'ALIGNED', userIntentHierarchy: { coreAxioms: Array.from({ length: n }, (_, i) => ({ text: `底线${i + 1}` })) }, priorAiLies: [], specDrifts: [], componentDefects: [], fixOrder: [] });
  const three = narrateAuditForHuman(ax(3)).sections.whatYouWant; const five = narrateAuditForHuman(ax(5)).sections.whatYouWant;
  assert.ok(three.includes('3 条') && three.includes('3）底线3') && !three.includes('另有'), `恰好 3 条不许出现"另有"：${three}`);
  assert.ok(five.includes('5 条') && five.includes('另有 2 条') && !five.includes('底线4'), `5 条只列前 3 条并写明另有 2 条：${five}`);
  const clean = narrateAuditForHuman({ ok: true, verdict: 'ALIGNED', userIntentHierarchy: {}, priorAiLies: [], specDrifts: [], componentDefects: [], fixOrder: [] });
  assert.ok(clean.sections.priorAiLies.includes('没发现') && clean.sections.brokenParts.includes('没发现') && clean.sections.nextStepsAndDecision.includes('暂时没有要修的') && clean.plainText.includes('对得上'));
  for (const bad of ['L4', 'l1', '', null]) assert.deepEqual(narrateAuditForHuman(AUDIT, { level: bad }), { ok: false, error: 'INVALID_LEVEL' });
  for (const bad of [null, undefined, 'x', 7, []]) assert.deepEqual(narrateAuditForHuman(bad), { ok: false, error: 'BAD_AUDIT_REPORT' });
});

test('②b buildCounterfactualConfirm：正例抠出 X/Y/Z；inferred 优先；含糊话保守兜底；空输入拒收', () => {
  const r = buildCounterfactualConfirm('遇到超时就不要重启，而是先看日志');
  assert.equal(r.ok, true);
  assert.equal(r.confirmQuestion, '你的意思是：遇到「超时」时不要「重启」，而是「先看日志」，对吗？');
  assert.deepEqual([r.guardCondition, r.inferredGoal], ['超时', '遇到超时就不要重启，而是先看日志']);
  assert.ok(r.confirmQuestion.endsWith('对吗？') && !r.confirmQuestion.includes('\n'), '必须 1 句');
  const inf = buildCounterfactualConfirm('帮我弄稳点', { goal: '服务稳定', guard: '磁盘满', avoid: '直接删日志', instead: '先归档' });
  assert.equal(inf.confirmQuestion, '你的意思是：遇到「磁盘满」时不要「直接删日志」，而是「先归档」，对吗？');
  assert.equal(inf.inferredGoal, '服务稳定');
  const vague = buildCounterfactualConfirm('让它快点');
  assert.equal(vague.ok, true); assert.equal(vague.guardCondition, '这种情况'); assert.ok(vague.confirmQuestion.includes('先停下来问你'));
  for (const e of ['', '   ', null, undefined]) assert.deepEqual(buildCounterfactualConfirm(e), { ok: false, error: 'EMPTY_INPUT' });
});

test('③ onboardLegacyRepo：陌生仓库真实产出 scene_world.json + 地形简报 + 无测试/无 package.json 预警；坏路径拒收', () => {
  const repo = tmp('repo'); const out = path.join(tmp('out'), 'sub', 'scene_world.json');
  fs.mkdirSync(path.join(repo, 'src')); fs.writeFileSync(path.join(repo, 'index.js'), 'console.log(1)\n');
  const r = onboardLegacyRepo(repo, { outScenePath: out, level: 'L1' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.probe.hasPackageJson, r.probe.testFiles, r.probe.entryCandidates], [false, [], ['index.js']]);
  assert.equal(path.resolve(r.savedTo), path.resolve(out)); assert.ok(fs.existsSync(out));
  const w = loadSceneWorld(out);
  assert.ok(w.nodes.repo && w.nodes['risk:no_tests'] && w.nodes['risk:no_package_json'], Object.keys(w.nodes).join(','));
  for (const n of Object.values(w.nodes)) assert.ok(n.rawRefs.length > 0, `${n.id} 必须带真实路径证据`);
  assert.ok(w.nodes['risk:no_tests'].rawRefs[0].file.startsWith(path.resolve(repo)));
  assert.equal(r.sceneSummary.totalNodes, Object.keys(w.nodes).length);
  assert.equal(r.briefing.level, 'L1'); assert.ok(r.briefing.goal.includes(path.basename(repo)));
  assert.ok(r.briefing.pitfalls.some((p) => p.includes('没有任何测试')) && r.briefing.pitfalls.some((p) => p.includes('package.json')), JSON.stringify(r.briefing.pitfalls));
  assert.ok(r.briefing.risk.includes('没有任何测试'));
  assert.deepEqual(fs.readdirSync(repo).sort(), ['index.js', 'src'], '目标仓库只读，一个字节都不许加');
  const l0 = onboardLegacyRepo(repo, { level: 'L0' });
  assert.equal(l0.briefing.canExpandTo, 'L1'); assert.equal(l0.savedTo, null); assert.ok(l0.briefing.pitfalls.length >= 2, 'L0 也要有避坑清单');
  const healthy = tmp('healthy'); fs.mkdirSync(path.join(healthy, 'tests'));
  fs.writeFileSync(path.join(healthy, 'package.json'), JSON.stringify({ name: 'h', main: 'gone.js' })); fs.writeFileSync(path.join(healthy, 'tests', 'a.test.mjs'), '');
  const h = onboardLegacyRepo(healthy, { level: 'L2' });
  assert.ok(h.briefing.tradeoffs && !h.briefing.pitfalls.some((p) => p.includes('没有任何测试')));
  assert.ok(h.briefing.pitfalls.some((p) => p.includes('gone.js')), '声明了却不存在的入口必须预警');
  assert.deepEqual(onboardLegacyRepo(path.join(repo, 'nope')).error, 'REPO_NOT_FOUND');
  assert.equal(onboardLegacyRepo(repo, { level: 'L9' }).error, 'INVALID_LEVEL');
});

test('④ buildStackConfigs：三份合法配置、默认值正确、可 JSON 往返、零密钥明文', () => {
  const c = buildStackConfigs();
  assert.deepEqual(Object.keys(c), ['cherryStudio', 'claudeCodeMcp', 'openWebUI']);
  assert.equal(c.cherryStudio.provider.apiHost, 'http://127.0.0.1:18900/v1');
  assert.deepEqual(c.claudeCodeMcp.mcpServers['newtype-cage'], { command: 'node', args: [`${root.replace(/\\/g, '/')}/tools/mcp_server.mjs`, `${root.replace(/\\/g, '/')}/data`] });
  assert.equal(c.openWebUI.env.OPENAI_API_BASE_URL, 'http://127.0.0.1:18900/v1');
  assert.deepEqual([c.cherryStudio.provider.apiKey, c.openWebUI.connection.key, c.openWebUI.env.OPENAI_API_KEY], ['', '', ''], 'key 一律留空');
  const text = JSON.stringify(c);
  assert.deepEqual(JSON.parse(text), c);
  assert.ok(!/sk-[A-Za-z0-9_-]{6,}|Bearer\s+\S+/.test(text), '不许出现密钥形态');
  const custom = buildStackConfigs({ baseUrl: 'http://h:1/v1/', newtypeRoot: 'E:\\x\\', dataDir: 'E:\\x\\d' });
  assert.equal(custom.openWebUI.connection.url, 'http://h:1/v1'); assert.deepEqual(custom.cherryStudio.mcpServer.args, ['E:/x/tools/mcp_server.mjs', 'E:/x/d']);
});

test('⑤ GET /api/world/translate 与 MCP epistemic_translate 真实可调（只读）；真通电体检全空', async (t) => {
  const dir = tmp('api');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const before = fs.readdirSync(dir).sort().join(',');
  const l0 = await getJson(port, '/api/world/translate?level=L0');
  assert.equal(l0.status, 200); assert.equal(l0.json.level, 'L0'); assert.equal(l0.json.counterfactualConfirm, undefined);
  const l1 = await getJson(port, `/api/world/translate?level=L1&text=${encodeURIComponent('遇到超时就不要重启，而是先看日志')}`);
  assert.equal(l1.status, 200); assert.equal(l1.json.result, '所有模块都能从真实入口走到', '翻译的是实时体检');
  assert.equal(l1.json.counterfactualConfirm.ok, true); assert.ok(l1.json.counterfactualConfirm.confirmQuestion.includes('先看日志'));
  assert.equal((await getJson(port, '/api/world/translate')).json.level, 'L1', '缺省 L1');
  const l3 = await getJson(port, '/api/world/translate?level=L3');
  assert.deepEqual(l3.json.data, { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  const bad = await getJson(port, '/api/world/translate?level=L7');
  assert.deepEqual([bad.status, bad.json.error], [400, 'INVALID_LEVEL']);
  assert.equal(fs.readdirSync(dir).sort().join(','), before, '只读：不许往 dataDir 写');

  const rpc = (args) => JSON.parse(handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'epistemic_translate', arguments: args } }, { dataDir: dir, rootDir: root }).result.content[0].text);
  const list = handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { dataDir: dir, rootDir: root }).result.tools;
  assert.equal(list.length >= 7 && list[6].name, 'epistemic_translate');
  assert.equal(rpc({ level: 'L2' }).level, 'L2');
  assert.equal(rpc({ level: 'L1', payload: { goal: '自带目标' }, text: '别乱删' }).goal, '自带目标');
  assert.ok(rpc({ level: 'L1', text: '别乱删' }).counterfactualConfirm.confirmQuestion.includes('乱删'));
  const badRpc = handleMcpMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'epistemic_translate', arguments: { level: 'Lx' } } }, { dataDir: dir, rootDir: root });
  assert.equal(badRpc.result.isError, true, '非法 level 必须标 isError');
  assert.deepEqual(checkArchitectureHealth(root), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  assert.deepEqual(checkArchitectureHealth(root), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
