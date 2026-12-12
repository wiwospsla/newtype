// tests/regression/governor_taskflow_studio.test.mjs — 统御官任务流工作台：解析 / 拆分 / 导出 / 存储 fail-closed / 真实 HTTP / 页面红线
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createCageApp } from '../../cage-app/proxy.mjs';
import { parseTxtToFractalTree, isolateSubtree, mergeSubtreeIntoFull, toggleBreakpoint, exportPlanTxt, augmentForMode, listTaskflows, getTaskflow, saveTaskflow, deleteTaskflow } from '../../cage-app/governor_taskflow_studio.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const TXT = ['# 统御官升级', '1. 必须先查证接口再动手', '  1.1 修复 cage-app/proxy.mjs 报错', '  1.2 补回归测试', '2. 页面字号要能调；按钮放顶部', '3. 可选：以后顺便做复盘数据收集', '4. 删除旧数据前需要拍板'].join('\n');
const flat = (n, out = []) => { out.push(n); n.children.forEach((c) => flat(c, out)); return out; };
const byTitle = (t, re) => flat(t).find((n) => re.test(n.title));

test('解析：多级嵌套、自动分配角色与功能、圈重点、双版标题、Mode 增添版', () => {
  const r = parseTxtToFractalTree(TXT, { mode: 'all', rootDir: ROOT }); assert.equal(r.ok, true);
  const all = flat(r.tree); assert.equal(r.nodeCount, all.length);
  const a = byTitle(r.tree, /必须先查证/); assert.equal(a.priority, 'focus'); assert.match(a.highlightReason, /必须/); assert.equal(a.augments.length, 5);
  assert.deepEqual(a.augments.map((x) => x.mode).sort(), ['consequence', 'epistemic', 'intent', 'perspective', 'rectify']);
  const bug = byTitle(r.tree, /修复 cage-app/); assert.equal(bug.parentId, a.id, '1.1 必须挂在 1 之下，不是平铺');
  assert.ok(bug.matchedCapabilities.some((c) => c.id === 'bug-engine')); assert.equal(bug.assignee, '代码实现'); assert.deepEqual(bug.matchedFiles, ['cage-app/proxy.mjs']);
  assert.match(bug.techTitle, /\/bug-engine/); assert.match(bug.techTitle, /验证/); assert.doesNotMatch(bug.plainTitle, /\/bug-engine/); assert.match(bug.plainTitle, /交给代码实现/);
  const ui = byTitle(r.tree, /字号/); assert.equal(ui.assignee, 'UI设计'); assert.ok(byTitle(r.tree, /按钮放顶部'?/), '分号拆成独立分支');
  assert.equal(byTitle(r.tree, /可选/).priority, 'low'); assert.equal(byTitle(r.tree, /删除旧数据/).assignee, '人工拍板');
  assert.ok(r.focusCount >= 2 && r.autoAssigned >= 3);
  const only = parseTxtToFractalTree(TXT, { mode: 'consequence' }); assert.deepEqual(byTitle(only.tree, /必须先查证/).augments.map((x) => x.mode), ['consequence']);
  assert.match(byTitle(only.tree, /必须先查证/).augments[0].text, /ripple/);
  const aug = flat(augmentForMode(r.tree, 'epistemic')).find((n) => /必须先查证/.test(n.title)); assert.deepEqual(aug.augments.map((x) => x.mode), ['epistemic']); assert.match(aug.augments[0].text, /exit code/);
  assert.equal(parseTxtToFractalTree('  \n').error, 'EMPTY_TEXT');
  const other = parseTxtToFractalTree('必须先做A\n页面按钮'); assert.notEqual(other.tree.children[0].techTitle, a.techTitle, '改输入文本输出必须变');
});

test('拆出：子树完整、独立副本、不改原树；找不到节点如实报错', () => {
  const r = parseTxtToFractalTree(TXT); const a = byTitle(r.tree, /必须先查证/);
  const s = isolateSubtree(r.tree, a.id); assert.equal(s.ok, true); assert.equal(s.tree.parentId, null); assert.equal(s.nodeCount, flat(a).length); assert.equal(s.tree.children.length, a.children.length);
  s.tree.title = '改过'; assert.match(a.title, /必须先查证/); assert.equal(a.parentId, 'n0');
  assert.equal(isolateSubtree(r.tree, 'nope').error, 'NODE_NOT_FOUND');
});

test('导出：人话/技术两版、含项目功能注释与用户注释、按 Mode 过滤增添', () => {
  const r = parseTxtToFractalTree(TXT); const a = byTitle(r.tree, /必须先查证/); a.notes.push('[需人工确认]');
  const plain = exportPlanTxt(r.tree, { view: 'plain', mode: 'all' }); assert.equal(plain.ok, true);
  assert.match(plain.text, /【项目功能注释】/); assert.match(plain.text, /Bug排查引擎/); assert.match(plain.text, /注释：\[需人工确认\]/); assert.match(plain.text, /★重点/); assert.doesNotMatch(plain.text, /POST \/api\/governor/);
  const tech = exportPlanTxt(r.tree, { view: 'tech', mode: 'epistemic' }); assert.match(tech.text, /\/bug-engine/); assert.match(tech.text, /\[epistemic增添\]/); assert.doesNotMatch(tech.text, /\[consequence增添\]/);
  assert.doesNotMatch(exportPlanTxt(r.tree, { includeProjectAnnotations: false }).text, /【项目功能注释】/);
  assert.equal(exportPlanTxt(null).error, 'TREE_REQUIRED');
});

test('任务流存取：增删改查落盘；损坏文件 fail-closed 且不被覆盖', () => {
  const d = mk('tfs-'); const tree = parseTxtToFractalTree(TXT).tree;
  assert.deepEqual(listTaskflows(d), { ok: true, flows: [] });
  const s1 = saveTaskflow(d, { name: '流一', mode: 'consequence', view: 'tech', tree }); assert.equal(s1.ok, true);
  const got = getTaskflow(d, s1.id); assert.equal(got.flow.name, '流一'); assert.equal(got.flow.view, 'tech'); assert.deepEqual(got.flow.tree.children.length, tree.children.length);
  assert.equal(saveTaskflow(d, { id: s1.id, name: '流一改', tree }).updated, true); assert.equal(listTaskflows(d).flows.length, 1); assert.equal(listTaskflows(d).flows[0].name, '流一改');
  assert.equal(saveTaskflow(d, { name: '空', tree: { id: 'x' } }).error, 'INVALID_TASKFLOW', '缺必填字段拒绝落盘');
  assert.equal(getTaskflow(d, 'zzz').error, 'TASKFLOW_NOT_FOUND'); assert.equal(deleteTaskflow(d, 'zzz').error, 'TASKFLOW_NOT_FOUND');
  assert.equal(deleteTaskflow(d, s1.id).ok, true); assert.equal(listTaskflows(d).flows.length, 0);
  const file = path.join(d, 'governor_taskflows.json'); fs.writeFileSync(file, '{"flows": [broken');
  for (const r of [listTaskflows(d), getTaskflow(d, 'a'), saveTaskflow(d, { name: 'n', tree }), deleteTaskflow(d, 'a')]) assert.equal(r.error, 'CORRUPT_TASKFLOW_STORE');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"flows": [broken', '损坏的原文件不得被覆盖');
  fs.writeFileSync(file, '{"flows":"notarray"}'); assert.equal(listTaskflows(d).error, 'CORRUPT_TASKFLOW_STORE');
  fs.rmSync(d, { recursive: true, force: true });
});

const postJson = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
test('真实 HTTP：6 个接口 200，错误输入非 200，记入收集器；页面无外链/innerHTML/range', async () => {
  const d = mk('tfh-'); const up = http.createServer((q, s) => { q.resume(); q.on('end', () => { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{}'); }); }); await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 }); const { port } = await app.start();
  const base = `http://127.0.0.1:${port}`;
  try {
    const p = await postJson(`${base}/api/governor/taskflow/parse`, { text: TXT, mode: 'all' }); assert.equal(p.status, 200); const pj = await p.json(); assert.equal(pj.ok, true); assert.ok(pj.tree.children.length >= 3);
    const sub = flat(pj.tree).find((n) => /必须先查证/.test(n.title));
    const iso = await postJson(`${base}/api/governor/taskflow/isolate`, { tree: pj.tree, nodeId: sub.id }); assert.equal(iso.status, 200); assert.equal((await iso.json()).nodeCount, flat(sub).length);
    const ex = await postJson(`${base}/api/governor/taskflow/export`, { tree: pj.tree, view: 'tech', mode: 'all' }); assert.equal(ex.status, 200); assert.match((await ex.json()).text, /项目功能注释/);
    const sv = await postJson(`${base}/api/governor/taskflow/save`, { flow: { name: 'http流', tree: pj.tree } }); assert.equal(sv.status, 200); const svj = await sv.json(); assert.equal(svj.readOnly, false);
    const ls = await fetch(`${base}/api/governor/taskflow/list`); assert.equal(ls.status, 200); assert.equal((await ls.json()).flows.length, 1);
    assert.equal((await fetch(`${base}/api/governor/taskflow/list?id=${svj.id}`)).status, 200); assert.equal((await fetch(`${base}/api/governor/taskflow/list?id=nope`)).status, 404);
    const del = await postJson(`${base}/api/governor/taskflow/delete`, { id: svj.id }); assert.equal(del.status, 200);
    assert.equal((await postJson(`${base}/api/governor/taskflow/parse`, { text: '' })).status, 400);
    assert.equal((await postJson(`${base}/api/governor/taskflow/parse`, { text: 'x'.repeat(20000) })).status, 413);
    const h = await (await fetch(`${base}/api/collector/health`)).json(); assert.ok(h.coveredKinds.includes('governor'), '新接口必须被收集器记录');
    fs.writeFileSync(path.join(d, 'governor_taskflows.json'), 'garbage');
    assert.equal((await fetch(`${base}/api/governor/taskflow/list`)).status, 500); assert.equal((await postJson(`${base}/api/governor/taskflow/save`, { flow: { name: 'x', tree: pj.tree } })).status, 400);
    assert.equal(fs.readFileSync(path.join(d, 'governor_taskflows.json'), 'utf8'), 'garbage');
    const page = await (await fetch(`${base}/governor`)).text();
    assert.ok(page.includes('tfStudio') && page.includes('方案 TXT 与分形任务图') && page.includes('特大'));
  } finally { await app.stop(); up.close(); up.closeAllConnections?.(); fs.rmSync(d, { recursive: true, force: true }); }
});

test('governor_ui.html 红线：无外链、无 innerHTML、无 range，含字号四档/快捷注释/储存', () => {
  const html = fs.readFileSync(path.join(ROOT, 'cage-app', 'governor_ui.html'), 'utf8');
  assert.doesNotMatch(html, /innerHTML|outerHTML|insertAdjacentHTML/); assert.doesNotMatch(html, /type\s*=\s*["']?range/i);
  for (const m of html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)=["']([^"']*)["']/gi)) assert.match(m[1], /^\/assets\//, `外链：${m[1]}`);
  assert.doesNotMatch(html, /https?:\/\//i);
  for (const k of ['[必须先查证]', '[不许删工具]', '[优先处理]', '[需人工确认]', '[补回归测试]', '[人话解释]', '小', '标准', '大', '特大', 'localStorage', '单独拆出此任务', '恢复全图', '标为重点', '增添子分支', '保存当前任务流']) assert.ok(html.includes(k), `缺 ${k}`);
});

test('新手 10 秒上手：shell 含三档 nt_tier、#nt-beginner-hub、三个一键动作、? 帮助浮层与黑话人话表；零 innerHTML、零外链、不露端口', () => {
  const js = fs.readFileSync(path.join(ROOT, 'cage-app', 'assets', 'newtype_shell.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'cage-app', 'assets', 'newtype_theme.css'), 'utf8');
  for (const k of ['nt_tier', 'beginner', 'advanced', 'expert', 'ntTier', 'nt-beginner-hub', 'nt-help', '/api/governor/taskflow/parse', '/api/exoskeleton/global-view', '/api/replay/analyze', 'readLocalProject: true', '帮我理清任务 / 出方案', '帮我查项目有没有问题', '看看刚才发生了什么 / 怎么优化', '✅ 已就绪，可以直接开始', '⚠️ 检测到异常，点此查看']) assert.ok(js.includes(k), `shell 缺 ${k}`);
  for (const [bj, rh] of [['泡壁流速', '系统忙不忙'], ['罗生门张力', '模块之间有没有打架'], ['0D-3D 涟漪', '改这里会波及到哪些地方'], ['收集器覆盖', '过程记录全不全']]) assert.ok(js.includes(bj) && js.includes(rh), `缺对照 ${bj}`);
  for (const n of ['工作台', '运行健不健康', '查问题找Bug', '排计划统御官', '看过程与优化', '三栏透视']) assert.ok(js.includes(n), `缺进阶导航名 ${n}`);
  assert.doesNotMatch(js, /\.innerHTML\s*=|insertAdjacentHTML|document\.write|outerHTML\s*=/); assert.doesNotMatch(js, /https?:\/\/(?!www\.w3\.org\/2000\/svg)/i);
  assert.doesNotMatch(js, /1890\d|1891\d/, '新手可见文案不得出现端口号');
  assert.match(js, /localStorage\.getItem\(TIER_KEY\)/); assert.match(js, /\? t : 'beginner'/, '默认档必须是 beginner');
  for (const sel of ['#nt-beginner-hub', '#nt-help', 'html[data-nt-tier="beginner"]', '.nt-status']) assert.ok(css.includes(sel), `theme 缺 ${sel}`);
  assert.doesNotMatch(css, /@import|url\(\s*["']?https?:/i);
  for (const n of ['user_ui', 'workspace_ui', 'studio_ui', 'metrics_ui', 'panel', 'bug_engine_ui', 'governor_ui', 'data_replay_ui']) assert.ok(fs.readFileSync(path.join(ROOT, 'cage-app', `${n}.html`), 'utf8').includes('/assets/newtype_shell.js'), `${n} 未接入 shell，三档无法全站统一`);
});

test('pack_release 必带清单含 governor_taskflow_studio.mjs，且该文件真实存在', () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'pack_release.mjs'), 'utf8');
  assert.match(src, /'cage-app\/governor_taskflow_studio\.mjs'/);
  assert.ok(fs.existsSync(path.join(ROOT, 'cage-app', 'governor_taskflow_studio.mjs')));
});

test('局部回写：拆出分支改标题/加子节点/设断点 → mergeSubtreeIntoFull 无损回完整图，兄弟与祖先毫发无损；根不在完整图则报错', () => {
  const r = parseTxtToFractalTree(TXT); const full = r.tree; const a = byTitle(full, /必须先查证/);
  const before = JSON.stringify(full); const sub = isolateSubtree(full, a.id).tree;
  sub.title = '必须先查证（局部改过）'; sub.children.push({ ...JSON.parse(JSON.stringify(sub.children[0])), id: 'u-new1', parentId: sub.id, title: '新加子节点', children: [] });
  const bp = toggleBreakpoint(sub, sub.children[0].id, { enabled: true, note: '先停这里' }); assert.equal(bp.ok, true); assert.equal(bp.breakpointCount, 1);
  const m = mergeSubtreeIntoFull(full, bp.tree); assert.equal(m.ok, true); assert.equal(JSON.stringify(full), before, '入参完整图不得被改');
  const na = flat(m.tree).find((n) => n.id === a.id); assert.equal(na.title, '必须先查证（局部改过）'); assert.equal(na.parentId, 'n0'); assert.equal(na.children.length, a.children.length + 1);
  assert.ok(na.children.every((c) => c.parentId === a.id)); assert.ok(flat(m.tree).some((n) => n.id === 'u-new1'));
  assert.deepEqual(m.tree.children.filter((c) => c.id !== a.id), full.children.filter((c) => c.id !== a.id), '其他兄弟节点毫发无损');
  assert.ok(m.breakpointCount >= 1 && m.breakpoints[0].note === '先停这里'); assert.equal(m.totalNodes, flat(m.tree).length);
  assert.equal(mergeSubtreeIntoFull(full, { ...sub, id: 'ghost' }).error, 'SUBTREE_ROOT_NOT_FOUND');
  assert.equal(mergeSubtreeIntoFull(full, { ...sub, children: [{ ...sub.children[0], id: full.children[1].id }] }).error, 'SUBTREE_ID_CONFLICT');
  assert.equal(toggleBreakpoint(full, 'nope').error, 'NODE_NOT_FOUND');
});

test('TXT 双向同步：导出带 [nodeId]/[重点]/[断点暂停] → 改 TXT 文字 → 解析还原，id/断点/重点不丢、改动生效', () => {
  const r = parseTxtToFractalTree(TXT); const a = byTitle(r.tree, /必须先查证/); const b = byTitle(r.tree, /补回归测试/);
  const tg = toggleBreakpoint(r.tree, b.id, { enabled: true, note: '这里要人看' }); assert.equal(tg.ok, true);
  const ex = exportPlanTxt(tg.tree, { view: 'plain', mode: 'all' }); assert.equal(ex.ok, true);
  assert.ok(ex.text.includes(`[${a.id}]`) && ex.text.includes(`[${b.id}] [断点暂停]`)); assert.match(ex.text, /断点说明：这里要人看/); assert.match(ex.text, /★重点/);
  const edited = ex.text.replace('补回归测试', '补两条回归测试');
  const back = parseTxtToFractalTree(edited); assert.equal(back.ok, true);
  const nb = flat(back.tree).find((n) => n.id === b.id); assert.ok(nb, '原 id 必须还原'); assert.match(nb.title, /补两条回归测试/); assert.equal(nb.breakpoint, true); assert.equal(nb.breakpointNote, '这里要人看');
  const na = flat(back.tree).find((n) => n.id === a.id); assert.equal(na.priority, 'focus'); assert.equal(back.nodeCount, r.nodeCount); assert.ok(back.breakpointCount >= 1);
  const off = parseTxtToFractalTree(edited.replace(`[${b.id}] [断点暂停]`, `[${b.id}]`)); assert.equal(flat(off.tree).find((n) => n.id === b.id).breakpoint, false, 'TXT 去掉断点标记即取消断点');
});

test('真实 HTTP：POST taskflow/merge 与 taskflow/breakpoint 返回 200，坏输入非 200，页面含断点/同步按钮', async () => {
  const d = mk('tfm-'); const up = http.createServer((q, s) => { q.resume(); q.on('end', () => { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{}'); }); }); await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 }); const { port } = await app.start(); const base = `http://127.0.0.1:${port}`;
  try {
    const pj = await (await postJson(`${base}/api/governor/taskflow/parse`, { text: TXT })).json(); const a = flat(pj.tree).find((n) => /必须先查证/.test(n.title));
    const bpr = await postJson(`${base}/api/governor/taskflow/breakpoint`, { tree: pj.tree, nodeId: a.id, enabled: true, note: '停' }); assert.equal(bpr.status, 200);
    const bj = await bpr.json(); assert.equal(bj.ok, true); assert.equal(bj.breakpoints.length, 1); assert.equal(bj.breakpoints[0].id, a.id);
    const sub = (await (await postJson(`${base}/api/governor/taskflow/isolate`, { tree: bj.tree, nodeId: a.id })).json()).tree; sub.title = sub.plainTitle = sub.techTitle = 'HTTP 改过的标题';
    const mr = await postJson(`${base}/api/governor/taskflow/merge`, { fullTree: bj.tree, editedSubtree: sub }); assert.equal(mr.status, 200);
    const mj = await mr.json(); assert.equal(mj.ok, true); assert.ok(mj.breakpointCount >= 1); assert.match(mj.planTxt, /HTTP 改过的标题/); assert.match(mj.planTxt, /\[断点暂停\]/);
    assert.equal((await postJson(`${base}/api/governor/taskflow/merge`, { fullTree: bj.tree, editedSubtree: { ...sub, id: 'ghost' } })).status, 400);
    assert.equal((await postJson(`${base}/api/governor/taskflow/breakpoint`, { tree: bj.tree, nodeId: 'nope' })).status, 400);
    const page = await (await fetch(`${base}/governor`)).text();
    for (const k of ['设断点', '取消断点', '同步回完整分形图', '从 TXT 同步回分形图']) assert.ok(page.includes(k), `页面缺 ${k}`);
  } finally { await app.stop(); up.close(); up.closeAllConnections?.(); fs.rmSync(d, { recursive: true, force: true }); }
});
