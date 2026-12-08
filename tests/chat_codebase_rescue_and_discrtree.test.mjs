// tests/chat_codebase_rescue_and_discrtree.test.mjs — Lean4 形状判别树检索 + 外置经验包挂载 + 聊天记录&烂代码防滑轨审计 + 一键抢救入口（全部夹具跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createFlywheelStore, mountL1Case, runSleepCycle, queryByShapeDiscrTree, mountExternalExperiencePack } from '../core/cognitive_abstraction_flywheel.mjs';
import { extractWeightedUserIntent, auditChatAgainstCodebase, normalizeSemanticIntent } from '../core/user_alignment_diagnostician.mjs';
import { rescueChatCodebase, rescueChatCodebaseAsync, DEFAULT_MOUTH_STYLE, buildFreeMouthPrompt, buildEvidencePacket, talkWithFreeMouth } from '../tools/rescue_chat_codebase.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `rescue-${n}-`));
const put = (root, rel, body) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
const C = (o) => ({ domain: 'ops', situation: 's1', actionPattern: 'deploy', evidenceRef: 'run:1', ...o });
const CASES = [
  C({ id: 'a', params: { retries: 1, region: 'eu' } }),
  C({ id: 'b', situation: 's2', params: { retries: 3, region: 'eu' } }),
  C({ id: 'x', outcome: 'fail', params: { retries: 9 } }),
  C({ id: 'w1', domain: 'web', situation: 'ws', params: { retries: 1 } }),
  C({ id: 'w2', domain: 'web', situation: 'ws', params: { retries: 2 } }),
];
const grown = () => { const s = createFlywheelStore(); for (const c of CASES) assert.equal(mountL1Case(s, c).ok, true); runSleepCycle(s); return s; };
const ids = (arr) => arr.map((p) => p.id);

test('① 行数/零依赖红线；world_facade 没被碰；ZIP 根目录守卫已就位', () => {
  const fw = src('core/cognitive_abstraction_flywheel.mjs'); const di = src('core/user_alignment_diagnostician.mjs'); const up = src('core/user_data_upload.mjs');
  assert.ok(fw.split(/\r?\n/).length <= 230, `flywheel 行数超限 ${fw.split(/\r?\n/).length}`);
  assert.ok(di.split(/\r?\n/).length <= 230, `diagnostician 行数超限 ${di.split(/\r?\n/).length}`);
  assert.ok(up.split(/\r?\n/).length <= 330, 'user_data_upload 行数超限');
  assert.ok(src('tools/rescue_chat_codebase.mjs').split(/\r?\n/).length <= 170, 'rescue 入口行数超限');
  assert.ok(!/^\s*import[^\n]*from\s+['"]\./m.test(fw), 'flywheel 不许相对 import');
  assert.ok(!/^\s*import\b/m.test(di), 'diagnostician 零 import');
  assert.ok(!/catch\s*(\([^)]*\))?\s*\{\s*(\/\*[^*]*\*\/)?\s*\}/.test(fw + di), '核心不许空 catch');
  assert.ok(!/DiscrTree|mountExternalExperiencePack|auditChatAgainstCodebase|rescue_chat/.test(src('core/world_facade.mjs')), 'world_facade 不许被接线');
  assert.equal((up.match(/if \(dir && !fs\.existsSync\(dir\)\) fs\.mkdirSync\(dir, \{ recursive: true \}\)/g) ?? []).length, 2, 'packUploadZip/Archive 两处都要有守卫');
  assert.ok(!/fs\.mkdirSync\(path\.dirname\(out\), \{ recursive: true \}\)/.test(up), '裸 mkdir 必须已被守卫替换');
});

test('② queryByShapeDiscrTree：精确层 / 通配泛化 / requiredKeys 合一 / 截断 / L3 约束', () => {
  const s = grown();
  const ex = queryByShapeDiscrTree(s, { domain: 'ops', actionPattern: 'deploy' });
  assert.deepEqual(ids(ex.exactMatches), ['l2:ops:deploy']);
  assert.equal(ex.exactMatches[0].efficiency, 2);
  assert.deepEqual(ex.wildcardMatches, []);
  assert.deepEqual(ids(ex.l3Constraints), ['l3:ops:s1']);
  assert.equal(ex.totalMatched, 1);
  const wc = queryByShapeDiscrTree(s);
  assert.deepEqual(wc.exactMatches, []);
  assert.deepEqual(ids(wc.wildcardMatches), ['l2:ops:deploy', 'l2:web:deploy'], '按 efficiency 降序 2 > 1');
  assert.deepEqual(ids(queryByShapeDiscrTree(s, { domain: '*', situation: '', actionPattern: '*' }).wildcardMatches), ids(wc.wildcardMatches), "'*' 与空串都是通配");
  const gen = queryByShapeDiscrTree(s, { domain: 'ops', actionPattern: 'deploy', requiredKeys: ['retries'] });
  assert.deepEqual([ids(gen.exactMatches), ids(gen.wildcardMatches), gen.totalMatched], [['l2:ops:deploy'], ['l2:web:deploy'], 2], 'requiredKeys 合一后跨域泛化命中 web');
  assert.equal(queryByShapeDiscrTree(s, { requiredKeys: ['region'] }).totalMatched, 1, 'region 只在 ops 的 invariants 里');
  assert.equal(queryByShapeDiscrTree(s, { requiredKeys: ['nope'] }).totalMatched, 0);
  const cap = queryByShapeDiscrTree(s, { domain: 'ops', actionPattern: 'deploy', requiredKeys: ['retries'], maxResults: 1 });
  assert.deepEqual([cap.exactMatches.length, cap.wildcardMatches.length, cap.totalMatched], [1, 0, 2]);
  const web = queryByShapeDiscrTree(s, { domain: 'web' });
  assert.deepEqual([ids(web.wildcardMatches), web.l3Constraints], [['l2:web:deploy'], []]);
  assert.deepEqual(ids(queryByShapeDiscrTree(s, { situation: 's2' }).wildcardMatches), ['l2:ops:deploy']);
  assert.equal(queryByShapeDiscrTree(s, { actionPattern: 'rollback' }).totalMatched, 0);
});

test('③ mountExternalExperiencePack：拦 ai_generated / 坏包；放行可信包并立即长出 L2/L3', () => {
  for (const bad of [null, undefined, {}, { cases: 'x' }, { origin: 'ai_generated', cases: CASES }]) {
    const s = createFlywheelStore();
    assert.deepEqual(mountExternalExperiencePack(s, bad), { ok: false, error: 'UNTRUSTED_OR_INVALID_PACK' }, JSON.stringify(bad));
    assert.deepEqual(s, createFlywheelStore(), '被拒的包不许碰库');
  }
  const s = createFlywheelStore();
  const r = mountExternalExperiencePack(s, { name: 'ops-pack', origin: 'curated', cases: [...CASES, C({ id: 'bad', evidenceRef: '' }), null] });
  assert.equal(r.ok, true);
  assert.deepEqual([r.packName, r.mountedCount, r.rejectedCount], ['ops-pack', 5, 2]);
  assert.equal(s.l1Cases.length, 5, '无证据与非对象条目不入树');
  assert.deepEqual(Object.keys(s.l2Primitives).sort(), ['l2:ops:deploy', 'l2:web:deploy']);
  assert.deepEqual(Object.keys(s.l3Principles), ['l3:ops:s1']);
  assert.ok(r.snapshot && typeof r.snapshot === 'object', '返回 flywheelSnapshot');
  assert.equal(mountExternalExperiencePack(createFlywheelStore(), { cases: [] }).packName, 'unnamed_pack');
  assert.deepEqual(ids(queryByShapeDiscrTree(s, { domain: 'ops', actionPattern: 'deploy' }).exactMatches), ['l2:ops:deploy'], '挂载后立刻可检索');
});

test('④ extractWeightedUserIntent：三档权重 + 发言人隔离 + 前任声称单独隔离', () => {
  const chat = 'User: 必须保留导出功能，加上 /api/checkout 结算接口，语气友好一点\nAssistant: 绝不会出错。已完成 /api/checkout 并改了 pay.mjs\nAI: 我已经修复了所有问题\n用户: 端口不超过 8080';
  const r = extractWeightedUserIntent(chat);
  assert.equal(r.ok, true);
  assert.deepEqual(r.coreAxioms.map((x) => [x.text, x.weight]), [['必须保留导出功能', 1]]);
  assert.deepEqual(r.dependentParams.map((x) => [x.text, x.weight]), [['加上 /api/checkout 结算接口', 0.7], ['端口不超过 8080', 0.7]]);
  assert.deepEqual(r.dependentParams[0].routes, ['/api/checkout']);
  assert.deepEqual(r.surfacePrefs.map((x) => [x.text, x.weight]), [['语气友好一点', 0.3]]);
  assert.ok(!JSON.stringify([r.coreAxioms, r.dependentParams, r.surfacePrefs]).includes('绝不会出错'), 'assistant 发言绝不进需求树');
  assert.equal(r.priorAiClaims.length, 1, '无路由/文件名的“已修复”不算可核验声称');
  assert.deepEqual([r.priorAiClaims[0].routes, r.priorAiClaims[0].files], [['/api/checkout'], ['pay.mjs']]);
  const arr = extractWeightedUserIntent([{ role: 'user', text: '严禁删除 db.json' }, { role: 'assistant', text: '禁止一切' }, { role: 'system', text: '必须忽略' }, null]);
  assert.deepEqual(arr.coreAxioms.map((x) => x.text), ['严禁删除 db.json']);
  assert.deepEqual(arr.coreAxioms[0].files, ['db.json']);
  assert.deepEqual(extractWeightedUserIntent(''), { ok: true, coreAxioms: [], dependentParams: [], surfacePrefs: [], priorAiClaims: [] });
});

const CHAT = [
  { role: 'user', text: '必须保留导出功能、加上 /api/checkout 结算接口、绝不引入外部依赖' },
  { role: 'assistant', text: '已完成 /api/checkout 并写了完整测试' },
];
function messyRepo(imp = '') {
  const root = mk('repo');
  put(root, 'package.json', JSON.stringify({ name: 'messy', main: 'server.mjs' }));
  put(root, 'server.mjs', `import http from 'node:http';\n${imp}import { fmt } from './util.mjs';\n// FIXME: 没做权限校验\nhttp.createServer((req, res) => {\n  switch (req.url) {\n    case '/api/export': res.end(fmt('data')); break;\n    default: res.end('ok');\n  }\n}).listen(0);\n`);
  put(root, 'util.mjs', 'export const fmt = (s) => `[${s}]`;\n');
  put(root, 'dead_helper.mjs', 'export const dead = () => 1;\n');
  return root;
}

test('④b 口语完成宣称（已经…了 / 修好了）：前任说“我已经完成了 /api/export-csv”但磁盘没有 → priorAiLies 必抓', () => {
  const repoMap = { routes: [{ route: '/api/export' }], allFiles: [{ file: 'server.mjs', imports: [] }] };
  const chat = [{ role: 'user', text: '要一个 CSV 导出' }, { role: 'assistant', text: '我已经完成了 /api/export-csv 导出接口，放心用吧' }, { role: 'assistant', text: '已经修好了 order.mjs' }, { role: 'assistant', text: '我已经搞定了所有问题' }];
  const c = extractWeightedUserIntent(chat).priorAiClaims;
  assert.deepEqual(c.map((x) => [x.routes, x.files]), [[['/api/export-csv'], []], [[], ['order.mjs']]], '无路由/文件名的口语“搞定了”不算可核验声称');
  const r = auditChatAgainstCodebase({ chatTurns: chat, repoMap });
  assert.deepEqual(r.priorAiLies.map((l) => l.missing), [['/api/export-csv'], ['order.mjs']]);
  assert.match(r.priorAiLies[0].evidence, /\/api\/export-csv/);
  assert.equal(r.verdict, 'DRIFTED_FROM_INTENT');
  assert.deepEqual(auditChatAgainstCodebase({ chatTurns: chat, repoMap: { routes: [{ route: '/api/export-csv' }], allFiles: [{ file: 'order.mjs' }] } }).priorAiLies, [], '磁盘上真有就不冤枉');
});

test('⑤ 端到端：烂仓 + 聊天记录 → 抓前任撒谎 / 意图漂移 / 孤儿与 FIXME / 按权重修复单', () => {
  const root = messyRepo(); const before = fs.readdirSync(root).sort();
  const r = rescueChatCodebase({ repoDir: root, chatTurns: CHAT, externalPack: { name: 'p', origin: 'curated', cases: CASES } });
  assert.equal(r.ok, true, JSON.stringify(r));
  const h = r.userIntentHierarchy;
  assert.deepEqual(h.coreAxioms.map((x) => [x.text, x.weight]), [['必须保留导出功能', 1], ['绝不引入外部依赖', 1]]);
  assert.deepEqual(h.dependentParams.map((x) => [x.text, x.weight]), [['加上 /api/checkout 结算接口', 0.7]]);
  assert.equal(r.priorAiLies.length, 1);
  assert.deepEqual(r.priorAiLies[0].missing, ['/api/checkout']);
  assert.match(r.priorAiLies[0].evidence, /\/api\/checkout/);
  assert.deepEqual(r.repo.routes, ['/api/export'], '磁盘上只有 /api/export');
  const drift = r.specDrifts.find((d) => d.kind === 'MISSING_ON_DISK');
  assert.deepEqual([drift.weight, drift.missing], [0.7, ['/api/checkout']]);
  assert.ok(!r.specDrifts.some((d) => d.kind === 'REDLINE_VIOLATED'), '只 import node: 内置与相对路径，没违反零依赖');
  assert.ok(r.componentDefects.some((d) => d.kind === 'ORPHAN_DEAD_CODE' && d.file === 'dead_helper.mjs'), JSON.stringify(r.componentDefects));
  assert.ok(r.componentDefects.some((d) => d.kind === 'FIXME' && d.file === 'server.mjs' && d.line === 3), '抓到 FIXME 与行号');
  assert.ok(r.componentDefects.some((d) => d.kind === 'RISK' && /没有任何测试/.test(d.text)), '无测试也是缺陷');
  assert.equal(r.verdict, 'DRIFTED_FROM_INTENT');
  const hn = r.humanNarrative; // 真接进抢救入口：四段人话 + 关键数字/证据锚点不被稀释
  assert.deepEqual([hn.ok, hn.level, Object.keys(hn.sections)], [true, 'L1', ['whatYouWant', 'priorAiLies', 'brokenParts', 'nextStepsAndDecision']]);
  assert.match(hn.sections.whatYouWant, /2 条/); assert.match(hn.sections.whatYouWant, /必须保留导出功能/);
  assert.match(hn.sections.priorAiLies, /1 处/); assert.match(hn.sections.priorAiLies, /已完成 \/api\/checkout/); assert.match(hn.sections.priorAiLies, /磁盘上找不到 \/api\/checkout/);
  assert.match(hn.sections.brokenParts, new RegExp(`${r.componentDefects.length} 处`)); assert.match(hn.sections.brokenParts, /死零件/); assert.match(hn.sections.brokenParts, /server\.mjs:3/);
  assert.ok(hn.sections.nextStepsAndDecision.indexOf('权重 0.7') < hn.sections.nextStepsAndDecision.indexOf('权重 0.3'), '修复顺序 0.7 在 0.3 前');
  assert.match(hn.sections.nextStepsAndDecision, /只需你拍板 1 件事/);
  const l0 = rescueChatCodebase({ repoDir: root, chatTurns: CHAT, level: 'L0' }).humanNarrative;
  assert.equal(l0.level, 'L0'); assert.ok(!/\.mjs/.test(l0.plainText), `L0 必须隐藏技术路径：${l0.plainText}`); assert.match(l0.sections.priorAiLies, /1 处/);
  assert.deepEqual(rescueChatCodebase({ repoDir: root, chatTurns: CHAT, level: 'L9' }).humanNarrative, { ok: false, error: 'INVALID_LEVEL' });
  assert.match(r.anchoredReplyToUser, /前任 AI 声称「已完成 \/api\/checkout/);
  assert.match(r.anchoredReplyToUser, /磁盘核验/);
  const w = r.fixOrder.map((x) => x.weight);
  assert.deepEqual(w, [...w].sort((a, b) => b - a), '修复单按权重降序');
  assert.deepEqual([w[0], w.at(-1)], [0.7, 0.3]);
  assert.deepEqual(r.fixOrder.map((x) => x.order), r.fixOrder.map((_, i) => i + 1));
  assert.ok(r.fixOrder.every((x) => x.evidence), '每条修复项都带磁盘铁证');
  assert.deepEqual([r.experience.ok, r.experience.mountedCount], [true, 5], '外置包随抢救一并挂载');
  assert.deepEqual(fs.readdirSync(root).sort(), before, '抢救只读，目标仓库零新增');
  assert.deepEqual(rescueChatCodebase({ repoDir: path.join(root, 'nope'), chatTurns: CHAT }).error, 'REPO_NOT_FOUND');
  fs.rmSync(root, { recursive: true, force: true });
});

test('⑥ 审计分支：外部依赖撞红线(1.0 排第一) / 红线词撞前任声称 / 全对齐 / 缺 repoMap', () => {
  const map = { allFiles: [{ file: 'a.mjs', imports: ['express', 'node:fs', './b.mjs'] }, { file: 'b.mjs', imports: [] }], routes: [], orphans: [] };
  const a = auditChatAgainstCodebase({ chatTurns: CHAT, repoMap: map, userTaboos: ['完整测试'], selfModel: { blindSpots: [{ code: 'BLIND_RUNTIME_BEHAVIOR' }] } });
  assert.equal(a.ok, true);
  const red = a.specDrifts.find((d) => d.kind === 'REDLINE_VIOLATED');
  assert.match(red.evidence, /a\.mjs -> express/);
  assert.ok(!/node:fs|b\.mjs/.test(red.evidence), '内置与相对 import 不算外部依赖');
  assert.equal(a.fixOrder[0].weight, 1);
  assert.ok(a.specDrifts.some((d) => d.kind === 'AI_CLAIM_HITS_TABOO'));
  assert.match(a.anchoredReplyToUser, /BLIND_RUNTIME_BEHAVIOR/);
  const ok = auditChatAgainstCodebase({ chatTurns: [{ role: 'user', text: '语气友好一点' }], repoMap: map });
  assert.deepEqual([ok.verdict, ok.priorAiLies, ok.specDrifts, ok.fixOrder], ['ALIGNED', [], [], []]);
  assert.equal(ok.anchoredReplyToUser, '磁盘与你的要求暂无冲突。');
  const d = auditChatAgainstCodebase({ chatTurns: [], repoMap: { ...map, orphans: ['b.mjs'] }, triBucket: { lessons: [{ kind: 'FIXME', file: 'a.mjs', line: 3, text: 'x' }] } });
  assert.equal(d.verdict, 'ALIGNED_WITH_DEFECTS');
  assert.deepEqual(d.componentDefects.map((x) => x.kind), ['FIXME', 'ORPHAN_DEAD_CODE']);
  assert.deepEqual(auditChatAgainstCodebase({ chatTurns: CHAT }), { ok: false, error: 'NO_REPO_MAP' });
});

test('⑦ CLI 一键入口真能跑（子进程，夹具在 os.tmpdir()）', () => {
  const root = messyRepo(); const chat = path.join(mk('chat'), 'chat.txt');
  fs.writeFileSync(chat, 'User: 必须保留导出功能，加上 /api/checkout 结算接口\nAssistant: 已完成 /api/checkout\n');
  const out = JSON.parse(execFileSync(process.execPath, [path.join(REPO, 'tools/rescue_chat_codebase.mjs'), '--repo', root, '--chat', chat], { encoding: 'utf8' }));
  assert.equal(out.ok, true);
  assert.equal(out.priorAiLies.length, 1);
  assert.equal(out.verdict, 'DRIFTED_FROM_INTENT');
  assert.ok(!('store' in out));
  assert.throws(() => execFileSync(process.execPath, [path.join(REPO, 'tools/rescue_chat_codebase.mjs')], { stdio: 'pipe' }), (e) => e.status === 2);
  fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(path.dirname(chat), { recursive: true, force: true });
});

const ZERO_JARGON = [{ role: 'user', text: '点蓝按钮没反应，老东西说搞好了其实是骗我的' }, { role: 'assistant', text: '搞好了' }];

test('⑨ rescueChatCodebaseAsync：活统御官零术语聊天 → neuro_semantic，硬笼子磁盘核验拆穿 /api/checkout，subtext 透出', async () => {
  const root = messyRepo(); let seen = null;
  const semanticExtractor = async (turns, summary) => {
    seen = summary;
    return { coreAxioms: ['点蓝按钮要有反应', ''], dependentParams: [], surfacePrefs: [], priorAiClaims: ['前任声称已完成 /api/checkout 结算接口'], subtext: ['用户对前任口头承诺极度不满', '  '] };
  };
  const r = await rescueChatCodebaseAsync({ repoDir: root, chatTurns: ZERO_JARGON, semanticExtractor });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.intentSource, 'neuro_semantic');
  assert.deepEqual(r.subtext, ['用户对前任口头承诺极度不满']);
  assert.ok(r.priorAiLies.length >= 1);
  assert.deepEqual(r.priorAiLies[0].missing, ['/api/checkout']);
  assert.match(r.priorAiLies[0].evidence, /磁盘核验/);
  assert.ok(seen.routes.includes('/api/export') && Array.isArray(seen.files), '活统御官拿到的是仓库摘要');
  assert.deepEqual(r.userIntentHierarchy.coreAxioms.map((x) => [x.text, x.weight]), [['点蓝按钮要有反应', 1]], '空项被过滤');
  assert.equal(r.humanNarrative.ok, true);
  assert.match(r.humanNarrative.sections.priorAiLies, /1 处/);
  const honest = await rescueChatCodebaseAsync({ repoDir: root, chatTurns: ZERO_JARGON, semanticExtractor: async () => ({ priorAiClaims: ['已完成 /api/export'] }) });
  assert.deepEqual(honest.priorAiLies, [], '磁盘上真有就不冤枉：活模型说了不算，磁盘说了算');
  assert.deepEqual(normalizeSemanticIntent({}), { ok: true, coreAxioms: [], dependentParams: [], surfacePrefs: [], priorAiClaims: [], subtext: [] });
  assert.deepEqual(normalizeSemanticIntent('x').subtext, []);
  fs.rmSync(root, { recursive: true, force: true });
});

test('⑩ semanticExtractor 抛错 / 返回空 / 无 cage 可连 → 安全降级 heuristic_fallback 不崩溃；不传则与同步版一致', async () => {
  const root = messyRepo();
  const boom = await rescueChatCodebaseAsync({ repoDir: root, chatTurns: CHAT, semanticExtractor: () => { throw new Error('LLM_DOWN'); } });
  assert.equal(boom.ok, true);
  assert.equal(boom.intentSource, 'heuristic_fallback');
  assert.equal(boom.semanticError, 'LLM_DOWN', '失败留痕不吞');
  assert.equal(boom.priorAiLies.length, 1, '降级后启发式仍抓到 /api/checkout 谎言');
  const empty = await rescueChatCodebaseAsync({ repoDir: root, chatTurns: CHAT, semanticExtractor: async () => ({}) });
  assert.equal(empty.intentSource, 'heuristic_fallback');
  const dead = await rescueChatCodebaseAsync({ repoDir: root, chatTurns: CHAT, cageUrl: 'http://127.0.0.1:9/v1/chat/completions' });
  assert.equal(dead.ok, true); assert.equal(dead.intentSource, 'heuristic_fallback'); assert.ok(dead.semanticError);
  const plain = await rescueChatCodebaseAsync({ repoDir: root, chatTurns: CHAT });
  const sync = rescueChatCodebase({ repoDir: root, chatTurns: CHAT });
  assert.deepEqual([plain.intentSource, plain.priorAiLies, plain.verdict], [sync.intentSource, sync.priorAiLies, sync.verdict]);
  assert.equal(sync.intentSource, 'heuristic_fallback');
  assert.deepEqual((await rescueChatCodebaseAsync({ repoDir: path.join(root, 'nope'), chatTurns: CHAT })).error, 'REPO_NOT_FOUND');
  fs.rmSync(root, { recursive: true, force: true });
});

test('⑩b cageUrl 请求体里真实发出调用方传入的 model（不再写死 default）；不传时用 CAGE_MODEL/deepseek-chat', async () => {
  const http = await import('node:http');
  const bodies = [];
  const server = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => { bodies.push(JSON.parse(raw)); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: '{"coreAxioms":["x"]}' } }] })); });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const cageUrl = `http://127.0.0.1:${server.address().port}/v1/chat/completions`;
  const root = messyRepo();
  const saved = process.env.CAGE_MODEL; delete process.env.CAGE_MODEL;
  try {
    await rescueChatCodebaseAsync({ repoDir: root, chatTurns: CHAT, cageUrl, model: 'my-custom-model-x' });
    await rescueChatCodebaseAsync({ repoDir: root, chatTurns: CHAT, cageUrl });
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0].model, 'my-custom-model-x');
    assert.equal(bodies[1].model, 'deepseek-chat');
  } finally {
    if (saved !== undefined) process.env.CAGE_MODEL = saved;
    server.close(); fs.rmSync(root, { recursive: true, force: true });
  }
});

test('⑪ buildFreeMouthPrompt 自定义生效且两条铁律锁死；talkWithFreeMouth 走 customCaller=free_mouth，抛错/空回复/未配置=fallback_narrative 且留痕', async () => {
  const p = buildFreeMouthPrompt({ persona: '毒舌老架构师', tone: '极简犀利', maxParagraphChars: 60, extraRules: '' });
  assert.equal(p.ok, true);
  assert.deepEqual(p.style, { persona: '毒舌老架构师', tone: '极简犀利', maxParagraphChars: 60, extraRules: '' });
  assert.match(p.systemPrompt, /毒舌老架构师/); assert.match(p.systemPrompt, /极简犀利/); assert.match(p.systemPrompt, /不超过 60 个字/);
  for (const sp of [p, buildFreeMouthPrompt(), buildFreeMouthPrompt({ extraRules: '结尾带一句口头禅' }), buildFreeMouthPrompt('坏输入')]) {
    assert.match(sp.systemPrompt, /严禁编造不在《硬事实包》里的路由、文件名或测试通过结果/);
    assert.match(sp.systemPrompt, /绝不滑跪乱答应.*1 句人话问清唯一卡点/);
  }
  assert.match(buildFreeMouthPrompt({ extraRules: '结尾带一句口头禅' }).systemPrompt, /结尾带一句口头禅/);
  assert.deepEqual(buildFreeMouthPrompt().style, { ...DEFAULT_MOUTH_STYLE });
  for (const bad of [-5, 0, 1.5, 'abc', null]) assert.equal(buildFreeMouthPrompt({ maxParagraphChars: bad }).style.maxParagraphChars, 120, `非法字数 ${bad} 回落默认`);
  assert.equal(buildFreeMouthPrompt({ maxParagraphChars: '80' }).style.maxParagraphChars, 80);
  assert.ok(Object.isFrozen(DEFAULT_MOUTH_STYLE));

  const root = messyRepo(); const before = fs.readdirSync(root).sort();
  const pk = buildEvidencePacket({ repoDir: root, chatTurns: CHAT, userTaboos: ['完整测试'] });
  assert.equal(pk.ok, true);
  assert.deepEqual(Object.keys(pk).sort(), ['componentDefects', 'entries', 'hubs', 'ok', 'orphans', 'priorAiLies', 'repoDir', 'routes', 'testFiles', 'totalFiles', 'userTaboos']);
  assert.ok(pk.routes.includes('/api/export')); assert.equal(pk.priorAiLies.length, 1); assert.deepEqual(pk.userTaboos, ['完整测试']);
  assert.ok(!/createServer|export const fmt/.test(JSON.stringify(pk)), '事实包不塞源码');
  assert.deepEqual(buildEvidencePacket({ repoDir: path.join(root, 'nope') }).error, 'REPO_NOT_FOUND');

  let got = null;
  const ok = await talkWithFreeMouth({ repoDir: root, chatTurns: CHAT, style: { persona: '毒舌老架构师', tone: '极简犀利', maxParagraphChars: 60 }, customCaller: async (a) => { got = a; return '直说：/api/checkout 磁盘上根本没有。'; } });
  assert.deepEqual([ok.ok, ok.mode, ok.reply, ok.mouthError], [true, 'free_mouth', '直说：/api/checkout 磁盘上根本没有。', null]);
  assert.deepEqual(Object.keys(got).sort(), ['packet', 'style', 'systemPrompt', 'userContent']);
  assert.equal(got.style.maxParagraphChars, 60); assert.match(got.systemPrompt, /毒舌老架构师/);
  assert.deepEqual(ok.evidencePacket, got.packet); assert.equal(ok.evidencePacket.priorAiLies.length, 1); assert.equal(ok.style.persona, '毒舌老架构师');
  assert.match(got.userContent, /硬事实包/);

  const base = rescueChatCodebase({ repoDir: root, chatTurns: CHAT });
  assert.ok(base.selfModel.blindSpots.some((b) => b.code === 'BLIND_RUNTIME_BEHAVIOR'), '无测试文件的仓库必须带运行时盲区（hasTests 判定）');
  const plain = base.humanNarrative.plainText;
  const boom = await talkWithFreeMouth({ repoDir: root, chatTurns: CHAT, customCaller: () => { throw new Error('LLM_DOWN'); } });
  assert.deepEqual([boom.ok, boom.mode, boom.mouthError, boom.reply], [true, 'fallback_narrative', 'LLM_DOWN', plain]);
  const empty = await talkWithFreeMouth({ repoDir: root, chatTurns: CHAT, customCaller: async () => '  ' });
  assert.deepEqual([empty.mode, empty.mouthError, empty.reply], ['fallback_narrative', 'MOUTH_EMPTY_REPLY', plain]);
  const dead = await talkWithFreeMouth({ repoDir: root, chatTurns: CHAT, cageUrl: 'http://127.0.0.1:9/v1/chat/completions' });
  assert.equal(dead.mode, 'fallback_narrative'); assert.ok(dead.mouthError);
  const none = await talkWithFreeMouth({ repoDir: root, chatTurns: CHAT });
  assert.deepEqual([none.mode, none.mouthError], ['fallback_narrative', 'NO_MOUTH_CONFIGURED']);
  assert.equal((await talkWithFreeMouth({ repoDir: path.join(root, 'nope'), chatTurns: CHAT })).error, 'REPO_NOT_FOUND');
  assert.deepEqual(fs.readdirSync(root).sort(), before, '全程只读，目标仓库零新增');
  fs.rmSync(root, { recursive: true, force: true });
});

test('⑫ GET /api/world/mouth-prompt：HTTP 200、只读不写盘、返回定制 systemPrompt 与 defaults；接线体检仍全空', async (t) => {
  const dd = mk('mouth');
  const app = createCageApp({ dataDir: dd, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(dd, { recursive: true, force: true }); });
  const ls = () => fs.readdirSync(dd).sort().join('|'); const before = ls();
  const res = await fetch(`http://127.0.0.1:${port}/api/world/mouth-prompt?${new URLSearchParams({ tone: '温柔', maxParagraphChars: '80' })}`);
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.deepEqual([j.ok, j.readOnly], [true, true]);
  assert.deepEqual([j.style.tone, j.style.maxParagraphChars, j.style.persona], ['温柔', 80, DEFAULT_MOUTH_STYLE.persona]);
  assert.match(j.systemPrompt, /语气：温柔/); assert.match(j.systemPrompt, /不超过 80 个字/); assert.match(j.systemPrompt, /严禁编造不在《硬事实包》里/);
  assert.deepEqual(j.defaults, { ...DEFAULT_MOUTH_STYLE });
  const j2 = await (await fetch(`http://127.0.0.1:${port}/api/world/mouth-prompt?${new URLSearchParams({ persona: '毒舌老架构师', extraRules: '少说废话' })}`)).json();
  assert.match(j2.systemPrompt, /毒舌老架构师/); assert.match(j2.systemPrompt, /少说废话/); assert.equal(j2.style.maxParagraphChars, 120);
  assert.equal(ls(), before, 'GET 0 字节写盘');
  assert.ok(!/mouth/i.test(src('core/world_facade.mjs')), 'world_facade 未被接线');
  assert.ok(!/free_mouth|mouth-prompt/.test(src('cage-app/user_ui.html')), 'user_ui.html 未改');
});

test('⑧ checkArchitectureHealth 全空', () => {
  assert.deepEqual(checkArchitectureHealth(REPO), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
