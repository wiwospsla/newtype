// tests/regression/wish_amplifier_e2e.test.mjs — 许愿式编程放大器端到端：落盘/重启/去重/改界面/撤销/专属汇报/真实性门零误杀/真 HTTP
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createWishAmplifier, parseRevision, amplifyWish } from '../../cage-app/wish_amplifier_engine.mjs';
import { recordDecisionA, runReviewB } from '../../core/ab_loop.mjs';
import { loadEvolutionArchive, saveEvolutionArchive, recordSteppingStone } from '../../core/self_evolution_archive.mjs';
import { createCageApp } from '../../cage-app/proxy.mjs';
import { extractClaimsFromText, verifyClaims } from '../../core/truth_grounding_gate.mjs';
import { buildCommanderReportTxt } from '../../cage-app/commander_report_txt.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const today = () => new Date().toISOString().slice(0, 10);
const BAD_WORDS = /VRoid|外套|点缀/;
const CSV = () => `日期,商户,金额,类型\n${today()},美团外卖,32.5,支出\n${today()},滴滴出行,18,支出\n${today()},淘宝退款,10,退款`;
const savedKey = process.env.DEEPSEEK_API_KEY; const savedHome = process.env.DSH_HOME; const emptyHome = mk('wish-home-'); delete process.env.DEEPSEEK_API_KEY; process.env.DSH_HOME = emptyHome;
test.after(() => { if (savedKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = savedKey; if (savedHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = savedHome; fs.rmSync(emptyHome, { recursive: true, force: true }); });

test('全闭环：许愿→真实落盘与验收→记账→重启读盘→CSV 重复导入去重→改界面（用户数据 SHA 不变）→撤销（配置还原原 SHA）', () => {
  const d = mk('wish-loop-'); try {
    const a = createWishAmplifier({ dataDir: d }); assert.equal(a.createWish({ wish: '  ' }).error, 'EMPTY_WISH'); assert.equal(a.createWish({ wish: '' }).status, 400);
    const w = a.createWish({ wish: '帮我做一个记账的程序，看每月花了多少' }); assert.equal(w.ok, true, JSON.stringify(w)); assert.equal(w.amplifiedSpec.appType, 'ledger'); assert.equal(w.proof.passed, true); assert.equal(w.proof.checks.length, 4); assert.ok(w.proof.checks.every((c) => c.ok));
    assert.match(w.proof.configSha256, /^[0-9a-f]{64}$/); assert.equal(w.previewUrl, `/wish-preview?id=${w.wishId}`); assert.ok(w.amplifiedSpec.autoFilledSafeguards.length >= 6); assert.ok(w.amplifiedSpec.pendingFeatures.length > 0, '未实现的功能必须诚实列出');
    const dir = path.join(d, 'wishes', w.wishId); for (const f of ['meta.json', 'app_config.json', 'user_data.json', 'snapshots/undo_stack.json']) assert.ok(fs.existsSync(path.join(dir, f)), f);
    assert.deepEqual(w.config, JSON.parse(fs.readFileSync(path.join(dir, 'app_config.json'), 'utf8'))); assert.equal(w.config.monthlyBudget, 3000); assert.equal(w.config.fontSize, 15);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'app_config.json'), 'utf8')).entries, undefined, '配置文件里不能有用户数据');
    assert.equal(a.operateWishData(w.wishId, { op: 'add', entry: { amount: 'abc', merchant: 'x' } }).error, 'INVALID_AMOUNT'); assert.equal(a.operateWishData(w.wishId, { op: 'add', entry: { amount: NaN } }).ok, false);
    const added = a.operateWishData(w.wishId, { op: 'add', entry: { amount: 45, merchant: '麦当劳午餐' } }); assert.equal(added.ok, true); assert.equal(added.added.category, '餐饮');
    // 重启：全新实例读盘
    const b = createWishAmplifier({ dataDir: d }); const l1 = b.operateWishData(w.wishId, { op: 'list' }); assert.equal(l1.count, 1); assert.equal(l1.entries[0].merchant, '麦当劳午餐'); assert.equal(b.listWishes().wishes[0].wishId, w.wishId);
    const i1 = b.operateWishData(w.wishId, { op: 'import_csv', csvText: CSV() }); assert.equal(i1.imported, 3); assert.equal(i1.skippedDuplicates, 0); const i2 = b.operateWishData(w.wishId, { op: 'import_csv', csvText: CSV() });
    assert.equal(i2.imported, 0); assert.equal(i2.skippedDuplicates, 3, '第二次 100% 去重'); assert.equal(i2.count, 4);
    assert.equal(i2.monthTotal, 85.5, '45+32.5+18-10：退款抵扣支出'); assert.equal(i2.overBudget, false); assert.equal(b.operateWishData(w.wishId, { op: 'set_budget', budget: 50 }).overBudget, true); b.operateWishData(w.wishId, { op: 'set_budget', budget: 3000 });
    const userSha = sha(path.join(dir, 'user_data.json')); const cfgSha = sha(path.join(dir, 'app_config.json'));
    const rv = b.reviseWish(w.wishId, { instruction: '字大一点，换成饼图' }); assert.equal(rv.ok, true, JSON.stringify(rv)); assert.equal(rv.config.fontSize, 17); assert.equal(rv.config.chartType, 'pie'); assert.equal(rv.configSha256Before, cfgSha); assert.notEqual(rv.configSha256After, cfgSha); assert.equal(rv.userDataUntouched, true); assert.equal(rv.undoDepth, 1);
    assert.equal(sha(path.join(dir, 'user_data.json')), userSha, 'user_data.json 的 SHA-256 100% 未变'); assert.equal(sha(path.join(dir, 'app_config.json')), rv.configSha256After);
    const c = createWishAmplifier({ dataDir: d }); assert.equal(c.getWish(w.wishId).undoDepth, 1, '重启后撤销栈仍在'); const un = c.undoWish(w.wishId);
    assert.equal(un.ok, true, JSON.stringify(un)); assert.equal(un.restoredExactSha256, true); assert.equal(sha(path.join(dir, 'app_config.json')), cfgSha, '配置还原回原 SHA-256'); assert.equal(sha(path.join(dir, 'user_data.json')), userSha); assert.equal(c.operateWishData(w.wishId, { op: 'list' }).count, 4, '账本一笔不丢');
    assert.equal(c.undoWish(w.wishId).error, 'NOTHING_TO_UNDO'); const bad = c.reviseWish(w.wishId, { instruction: '给我唱首歌' }); assert.equal(bad.error, 'UNRECOGNIZED_REVISION'); assert.ok(bad.supported.length > 0); assert.equal(c.getWish(w.wishId).undoDepth, 0, '听不懂不留快照');
    const del = c.operateWishData(w.wishId, { op: 'delete', entryId: added.added.id }); assert.equal(del.count, 3); assert.equal(c.operateWishData(w.wishId, { op: 'delete', entryId: 'nope' }).status, 404);
    assert.equal(c.getWish('../../etc').status, 404, '路径穿越被拒'); assert.equal(c.reviseWish('wnotexist1', { instruction: '字大一点' }).error, 'WISH_NOT_FOUND');
    assert.equal(parseRevision('预算改成 5000，标题改成 小明的账本', { title: 't', fontSize: 15, monthlyBudget: 3000 }).next.monthlyBudget, 5000);
    // 损坏账本：拒绝写入，不静默覆盖
    fs.writeFileSync(path.join(dir, 'user_data.json'), '{坏掉了'); const broken = c.operateWishData(w.wishId, { op: 'add', entry: { amount: 1, merchant: 'x' } }); assert.equal(broken.error, 'CORRUPT_USER_DATA'); assert.equal(fs.readFileSync(path.join(dir, 'user_data.json'), 'utf8'), '{坏掉了', '损坏文件不被覆盖');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('绝不串台：愿望专属汇报不含 VRoid/外套/点缀；commander_report_txt 无 VRoid 任务时不输出角色信息，VRoid 任务仍照常输出', () => {
  const d = mk('wish-rpt-'); try {
    const a = createWishAmplifier({ dataDir: d }); const w = a.createWish({ wish: '做个记账本' }); const txt = a.buildWishReportTxt(w.wishId); assert.doesNotMatch(txt, BAD_WORDS); assert.match(txt, /验收证据/); assert.match(txt, /还没做的/); assert.ok(txt.includes(w.proof.configSha256));
    const vroid = { exists: true, imported: false, undoDepth: 2, independentSha256: 'a'.repeat(64), working: { parameters: { heightScale: 1.1 }, layers: { base_coat: { on: true, color: '#fff' }, accent_trim: { on: false } } } };
    const ledgerRun = buildCommanderReportTxt({ run: { runId: 'run-1', goal: '做一个记账本', finalDecision: 'CONTINUE' }, vroidStatus: vroid }); assert.doesNotMatch(ledgerRun, /VRoid|外套|点缀|角色文件|vroid/i);
    assert.doesNotMatch(buildCommanderReportTxt({ run: { runId: 'run-2', run: { input: { goal: '修复记账导入' } } }, vroidStatus: vroid }), BAD_WORDS);
    const vr = buildCommanderReportTxt({ run: { runId: 'run-3', goal: '给角色换外套' }, vroidStatus: vroid }); assert.match(vr, /外套/); assert.match(vr, /VRoid/); assert.match(buildCommanderReportTxt({ vroidStatus: vroid }), /角色文件已就绪/, '用户主动查角色（无任务）仍输出');
    assert.match(buildCommanderReportTxt({ run: { runId: 'run-4', goal: '做账本' }, vroidStatus: vroid, includeVroid: true }), /外套/, '明确要求附带才输出');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('truth_grounding_gate 零误杀：新建 ledger_store.mjs（含树形目录）判 PASS；zod 与 .ts 依然 CONTRADICTED；声称已有的假文件仍被抓', () => {
  const world = { files: ['core/safe_io.mjs'], routes: [], allowedDeps: [] }; const verdict = (t) => verifyClaims(extractClaimsFromText(t), world);
  for (const t of ['计划新建 ledger_store.mjs 存放账目', '准备创建的目录结构：\n├─ ledger_store.mjs\n└─ wish_store.mjs', '目录结构\n  ledger_store.mjs\n  wish_store.mjs']) { const v = verdict(t); assert.equal(v.status, 'PASS', `${t} → ${JSON.stringify(v.violations)}`); assert.ok(extractClaimsFromText(t).every((c) => c.stance === 'proposal')); }
  assert.equal(verdict('新增依赖 zod 做校验').status, 'CONTRADICTED'); assert.equal(verdict('新建 ledger_store.ts').status, 'CONTRADICTED'); assert.equal(verdict('├─ ledger_store.tsx').status, 'CONTRADICTED'); assert.equal(verdict('已有 ghost_module.mjs 负责记账').status, 'CONTRADICTED');
});

async function withApp(dir, fn) {
  const up = http.createServer((q, s) => { q.resume(); q.on('end', () => { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{}'); }); }); await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: dir, port: 0 }); const { port } = await app.start(); const base = `http://127.0.0.1:${port}`;
  const post = async (p, body) => { const r = await fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, j: await r.json() }; };
  try { return await fn({ base, post }); } finally { await app.stop(); up.close(); up.closeAllConnections?.(); }
}

test('真实 HTTP 端到端：/api/wish 全家桶 200；/wish-preview 与首页入口；页面零外链/零 innerHTML/零滑栏', async () => {
  const d = mk('wish-http-'); try { await withApp(d, async ({ base, post }) => {
    assert.equal((await post('/api/wish', { wish: '' })).status, 400); const c = await post('/api/wish', { wish: '我想要一个能记账的小程序' }); assert.equal(c.status, 200, JSON.stringify(c.j)); const id = c.j.wishId; assert.equal(c.j.proof.passed, true);
    assert.equal((await (await fetch(`${base}/api/wish/list`)).json()).wishes[0].wishId, id); const g = await fetch(`${base}/api/wish?id=${id}`); assert.equal(g.status, 200); assert.equal((await g.json()).config.chartType, 'bar'); assert.equal((await fetch(`${base}/api/wish?id=wnope1234`)).status, 404);
    const add = await post('/api/wish/data', { wishId: id, op: 'add', entry: { amount: 20, merchant: '地铁' } }); assert.equal(add.status, 200); assert.equal(add.j.added.category, '交通'); assert.equal((await post('/api/wish/data', { wishId: id, op: 'add', entry: { amount: 'x' } })).status, 400);
    const csv = `日期,商户,金额,类型\n${today()},星巴克咖啡,30,支出`; assert.equal((await post('/api/wish/data', { wishId: id, op: 'import_csv', csvText: csv })).j.imported, 1); assert.equal((await post('/api/wish/data', { wishId: id, op: 'import_csv', csvText: csv })).j.skippedDuplicates, 1);
    const rv = await post('/api/wish/revise', { wishId: id, instruction: '字大一点、换成饼图' }); assert.equal(rv.status, 200); assert.equal(rv.j.userDataUntouched, true); assert.equal((await post('/api/wish/revise', { wishId: id, instruction: '唱歌' })).status, 400);
    const un = await post('/api/wish/undo', { wishId: id }); assert.equal(un.status, 200); assert.equal(un.j.config.chartType, 'bar'); assert.equal((await post('/api/wish/data', { wishId: id, op: 'list' })).j.count, 2);
    const pr = await fetch(`${base}/api/wish/proof?id=${id}`); assert.equal(pr.status, 200); assert.equal(pr.headers.get('content-type'), 'text/plain; charset=utf-8'); assert.doesNotMatch(await pr.text(), BAD_WORDS); assert.equal((await fetch(`${base}/api/wish/proof?id=wnope1234`)).status, 404);
    const pv = await fetch(`${base}/wish-preview?id=${id}`); assert.equal(pv.status, 200); const html = await pv.text(); assert.doesNotMatch(html, /innerHTML|outerHTML|insertAdjacentHTML/); assert.doesNotMatch(html, /type=["']?range/i); assert.doesNotMatch(html, /https?:\/\//i); assert.doesNotMatch(html, /<(?:script|link|img|iframe)[^>]+(?:src|href)=["']\/\//i);
    for (const k of ['/assets/newtype_theme.css', '/assets/newtype_shell.js', 'id="nt-shell"', '撤销上次界面修改', '查看本任务专属汇报', '一句话改这个程序', 'createElementNS', '/api/wish/revise', '/api/wish/undo', '/api/wish/data']) assert.ok(html.includes(k), k); assert.doesNotMatch(html, BAD_WORDS);
    const shell = await (await fetch(`${base}/assets/newtype_shell.js`)).text(); for (const k of ['nt-beginner-hub', '一键许愿并做成可用程序', '/api/wish', '立刻打开试用我的程序', '/wish-preview']) assert.ok(shell.includes(k), k);
  }); } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('源码纪律：新增/改动文件不含 .split(\'\\n\')，引擎 <= 320 行，真实性门 <= 175 行，proxy.mjs < 1730 行，打包清单已带新文件', () => {
  const banned = ".split('\\n')"; for (const f of ['cage-app/wish_amplifier_engine.mjs', 'cage-app/wish_ledger_store.mjs', 'cage-app/wish_preview_ui.html', 'cage-app/commander_report_txt.mjs', 'cage-app/exoskeleton_routes.mjs', 'cage-app/assets/newtype_shell.js', 'core/truth_grounding_gate.mjs', 'tests/regression/wish_amplifier_e2e.test.mjs']) assert.equal(fs.readFileSync(path.join(ROOT, f), 'utf8').includes(banned), false, f);
  const lines = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').split(/\r?\n/).length - 1; assert.ok(lines('cage-app/wish_amplifier_engine.mjs') <= 320); assert.ok(lines('core/truth_grounding_gate.mjs') <= 175); assert.ok(lines('cage-app/proxy.mjs') < 1730);
  const pack = fs.readFileSync(path.join(ROOT, 'tools/pack_release.mjs'), 'utf8'); assert.ok(pack.includes('cage-app/wish_amplifier_engine.mjs') && pack.includes('cage-app/wish_preview_ui.html'));
  assert.equal(fs.readFileSync(path.join(ROOT, 'core/truth_grounding_gate.mjs'), 'utf8'), fs.readFileSync('D:/newtype_exoskeleton/truth_gate.mjs', 'utf8'), '外骨骼副本与 core 同步');
});

const DEFECT = { monthlyBudget: -1, chartType: 'donut' };
const wdir = (d, id) => path.join(d, 'wishes', id); const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const okNames = (proof) => [...proof.checks, ...proof.extraChecks].filter((c) => c.ok).map((c) => c.name);
const seedAbHistory = (shared, chainId) => { for (let i = 0; i < 5; i += 1) recordDecisionA(shared, { bucket: 'ledger', chainId, success: true, reward: 1 }); assert.equal(runReviewB(shared, { force: true }).ran, true); };

test('硬验收①：9 核真实复用 + 因果消融（rejects 改变 amplifiedSpec，taboo 经 mental_simulator 真实剪枝改变选路）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'cage-app/wish_amplifier_engine.mjs'), 'utf8');
  const imported = [...src.matchAll(/from '\.\.\/core\/([a-z_0-9]+)\.mjs'/g)].map((m) => m[1]).sort();
  assert.deepEqual(imported, ['ab_loop', 'blueprint_reconciler', 'commonsense_frame', 'mental_simulator', 'microkernel_board', 'safe_io', 'self_evolution_archive', 'verify_gate', 'vsm_channels', 'world_model_bt'], '9 个老 core + safe_io 共 10 核');
  for (const n of imported) assert.ok(fs.existsSync(path.join(ROOT, 'core', `${n}.mjs`)), `${n} 必须是原有老核`);
  const loose = fs.readdirSync(path.join(ROOT, 'core')).filter((n) => /wish|evolve_wish|amplifier/i.test(n)); assert.deepEqual(loose, [], '没有新建愿望相关 core/*.mjs');
  const layout = { signals: ['organize_not_delete'] }; const implies = { implies: ['organize_not_delete'] };
  const kept = amplifyWish('做个记账本', { userProfile: implies, projectLayout: layout }); const vetoed = amplifyWish('做个记账本', { userProfile: { ...implies, rejects: ['organize_not_delete'] }, projectLayout: layout });
  assert.ok(kept.implicatures.some((c) => c.claim === 'organize_not_delete')); assert.ok(vetoed.vetoedImplicatures.some((c) => c.claim === 'organize_not_delete'));
  assert.equal(kept.autoFilledSafeguards.length, vetoed.autoFilledSafeguards.length + 1, 'rejects 消融后少一条保护'); assert.notDeepEqual(kept.autoFilledSafeguards, vetoed.autoFilledSafeguards);
  const pick = (profile) => { const d = mk('wish-abl-'); try { const a = createWishAmplifier({ dataDir: d }); const w = a.createWish({ wish: '做个记账本', injectDefectConfig: DEFECT }); return a.evolveWish(w.wishId, { userProfile: profile }); } finally { fs.rmSync(d, { recursive: true, force: true }); } };
  const free = pick({}); const banned = pick({ taboos: ['targeted_fix'] });
  assert.equal(free.selectedPath, 'targeted_fix'); assert.equal(banned.selectedPath, 'reset_all_config', '禁忌路径被剪掉，改走另一条');
  assert.ok(banned.pruned.some((r) => r.id === 'targeted_fix' && r.verdict === 'PRUNED_TABOO_OR_IRREVERSIBLE')); assert.ok(free.pruned.every((r) => r.id !== 'targeted_fix'));
  assert.deepEqual(free.tick, ['blueprint_gap', 'defect_locator', 'repair_planner'], '黑板三个知识源按紧迫度真被调度');
});

test('硬验收②：真实 V1→V2 提升 D2 < D1、V2 SHA 不同、V1 失败项转过、原通过项零回归、蓝图哈希冻结、V1 不可变', () => {
  const d = mk('wish-evo-'); try {
    const a = createWishAmplifier({ dataDir: d }); const w = a.createWish({ wish: '做个记账本', injectDefectConfig: DEFECT });
    assert.equal(w.ok, false); assert.equal(w.error, 'ACCEPTANCE_FAILED'); assert.ok(w.D > 0, '真实测出 D1>0'); assert.equal(w.steps.at(-1).status, 'failed', '验收失败不得把第 6 步标 done');
    const dir = wdir(d, w.wishId); const v1Manifest = fs.readFileSync(path.join(dir, 'versions/v1/manifest.json'), 'utf8'); const v1Before = okNames(w.proof); const failedBefore = [...w.proof.checks, ...w.proof.extraChecks].filter((c) => !c.ok).map((c) => c.name);
    assert.ok(failedBefore.length >= 2); a.operateWishData(w.wishId, { op: 'add', entry: { amount: 12, merchant: '地铁' } }); const userSha = sha(path.join(dir, 'user_data.json'));
    const e = a.evolveWish(w.wishId); assert.equal(e.ok, true, JSON.stringify(e)); assert.equal(e.evolved, true); assert.equal(e.D1, w.D); assert.ok(e.D2 < e.D1, `D2=${e.D2} D1=${e.D1}`); assert.equal(e.D2, 0);
    assert.equal(e.treeStatus, 'SUCCESS'); assert.equal(e.probe.ok, true); assert.equal(e.learned, true); assert.notEqual(e.v2Sha256, e.v1Sha256); assert.equal(e.v2Sha256, sha(path.join(dir, 'app_config.json')));
    const after = okNames(e.proof); for (const n of failedBefore) assert.ok(after.includes(n), `V1 失败项 ${n} 在 V2 通过`); for (const n of v1Before) assert.ok(after.includes(n), `原通过项 ${n} 零回归`);
    assert.equal(e.blueprintHash, w.amplifiedSpec.blueprintHash); assert.equal(readJson(path.join(dir, 'meta.json')).amplifiedSpec.blueprintHash, w.amplifiedSpec.blueprintHash, '蓝图哈希冻结');
    assert.equal(fs.readFileSync(path.join(dir, 'versions/v1/manifest.json'), 'utf8'), v1Manifest, 'V1 不可变'); assert.equal(readJson(path.join(dir, 'versions/v2/manifest.json')).parent, 'v1');
    assert.equal(sha(path.join(dir, 'user_data.json')), userSha, '用户数据 SHA 不变'); assert.equal(a.operateWishData(w.wishId, { op: 'list' }).count, 1);
    assert.equal(a.evolveWish(w.wishId).evolved, false, '已无缺陷再跑不乱改'); assert.equal(a.evolveWish(w.wishId).reason, 'NO_DEFECT');
    const cfg = readJson(path.join(dir, 'app_config.json')); assert.ok(cfg.monthlyBudget > 0); assert.ok(['bar', 'pie'].includes(cfg.chartType));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('硬验收③：历史经验（ab_loop / self_evolution_archive）真实改变下次选路，空历史则不变', () => {
  const run = (seed) => { const d = mk('wish-hist-'); try { const a = createWishAmplifier({ dataDir: d }); const shared = path.join(d, 'wishes', '_shared_evolution'); seed?.(shared); const w = a.createWish({ wish: '做个记账本', injectDefectConfig: DEFECT }); const e = a.evolveWish(w.wishId); assert.equal(e.ok, true, JSON.stringify(e)); assert.equal(e.D2 < e.D1, true); return e; } finally { fs.rmSync(d, { recursive: true, force: true }); } };
  const empty = run(); assert.equal(empty.selectedPath, 'targeted_fix'); assert.equal(empty.historyInfluence.abRankingUsed, false); assert.equal(empty.historyInfluence.archiveStrategyUsed, false);
  const ab = run((shared) => seedAbHistory(shared, 'reset_all_config')); assert.equal(ab.historyInfluence.abRankingUsed, true); assert.equal(ab.selectedPath, 'reset_all_config', 'ab_loop 历史改变首选修复路径'); assert.equal(ab.historyInfluence.selectedStrategy, 'reset_all_config');
  const arch = run((shared) => { const a = loadEvolutionArchive(path.join(shared, 'evolution_archive.json')); recordSteppingStone(a, { score: 90, passed: true, strategy: { pathId: 'reset_all_config' } }); saveEvolutionArchive(path.join(shared, 'evolution_archive.json'), a); });
  assert.equal(arch.historyInfluence.archiveStrategyUsed, true); assert.equal(arch.selectedPath, 'reset_all_config', 'self_evolution_archive 经验改变首选修复路径');
  const d = mk('wish-learn-'); try { const a = createWishAmplifier({ dataDir: d }); const w = a.createWish({ wish: '做个记账本', injectDefectConfig: DEFECT }); a.evolveWish(w.wishId); const shared = path.join(d, 'wishes', '_shared_evolution');
    assert.ok(fs.readFileSync(path.join(shared, 'decisions.jsonl'), 'utf8').includes('targeted_fix'), '本轮决策写进 ab_loop'); assert.equal(loadEvolutionArchive(path.join(shared, 'evolution_archive.json')).entries.length, 1, '垫脚石写进档案');
    assert.equal(fs.existsSync(path.join(shared, 'user_data.json')), false, '共享目录绝不放 user_data.json'); assert.equal(a.createWish({ wish: '做个记账本' }).ok, true);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('硬验收④：反假绿（修不好就拒绝交付、不改现状）+ 可逆回滚（SHA-256 精确恢复、用户数据 SHA 不变）', () => {
  const d = mk('wish-safe-'); try {
    const a = createWishAmplifier({ dataDir: d }); const ok = a.createWish({ wish: '做个记账本' }); assert.equal(ok.ok, true); assert.equal(ok.probe.ok, true);
    const dir = wdir(d, ok.wishId); fs.writeFileSync(path.join(dir, 'app_config.json'), '{坏掉了'); const broken = fs.readFileSync(path.join(dir, 'app_config.json'), 'utf8');
    const bad = a.evolveWish(ok.wishId); assert.equal(bad.ok, false); assert.equal(bad.error, 'EVOLUTION_REJECTED'); assert.equal(bad.evolved, false); assert.equal(bad.probe.ok, false, 'probeSystem3Star 拒绝假交付'); assert.ok(bad.probe.failures.length > 0);
    assert.ok(bad.D2 >= bad.D1); assert.equal(fs.readFileSync(path.join(dir, 'app_config.json'), 'utf8'), broken, '修不好就不动现状'); assert.equal(fs.existsSync(path.join(dir, 'versions/v2')), false, '被拒的候选版本不留下');
    assert.equal(readJson(path.join(dir, 'meta.json')).published, 'v1');
    const b = a.createWish({ wish: '做个记账本', injectDefectConfig: DEFECT }); const bdir = wdir(d, b.wishId); a.operateWishData(b.wishId, { op: 'add', entry: { amount: 8, merchant: '早点' } });
    const v1Sha = readJson(path.join(bdir, 'versions/v1/manifest.json')).configSha256; const userSha = sha(path.join(bdir, 'user_data.json')); assert.equal(sha(path.join(bdir, 'app_config.json')), v1Sha);
    const e = a.evolveWish(b.wishId); assert.equal(e.evolved, true); assert.notEqual(sha(path.join(bdir, 'app_config.json')), v1Sha); assert.equal(e.undoDepth, 1);
    const un = a.undoWish(b.wishId); assert.equal(un.ok, true); assert.equal(un.restoredExactSha256, true); assert.equal(sha(path.join(bdir, 'app_config.json')), v1Sha, '回滚后配置 SHA-256 精确恢复为 V1'); assert.equal(sha(path.join(bdir, 'user_data.json')), userSha, '用户数据 SHA-256 全程不变');
    assert.equal(readJson(path.join(bdir, 'versions/v1/manifest.json')).configSha256, v1Sha, 'V1 清单始终不变');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('POST /api/wish/evolve 真 HTTP 已挂：修好缺陷返回 200 且 D2<D1；未知愿望 404', async () => {
  const d = mk('wish-evo-http-'); try { await withApp(d, async ({ post }) => {
    const c = await post('/api/wish', { wish: '做个记账本', injectDefectConfig: DEFECT }); assert.equal(c.status, 422); assert.equal(c.j.error, 'ACCEPTANCE_FAILED');
    const e = await post('/api/wish/evolve', { wishId: c.j.wishId }); assert.equal(e.status, 200, JSON.stringify(e.j)); assert.equal(e.j.evolved, true); assert.ok(e.j.D2 < e.j.D1);
    assert.equal((await post('/api/wish/evolve', { wishId: 'wnope1234' })).status, 404);
  }); } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
