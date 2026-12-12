// cage-app/governor_taskflow_studio.mjs — 统御官「读 TXT → 分形任务分支树 → 方案 TXT → 任务流存储」（零外部依赖）
// parseTxtToFractalTree 解析+自动分配+圈重点+双语+Mode 增添；isolateSubtree 单独拆分支；exportPlanTxt 导出方案；任务流 CRUD 走 writeJsonAtomic，文件损坏 fail-closed。
import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from '../core/safe_io.mjs';
import { extractClaimsFromText, verifyClaims } from '../core/truth_grounding_gate.mjs';
import { gatherContext } from './smart_context_engine.mjs';

export const MODES = ['intent', 'consequence', 'epistemic', 'perspective', 'rectify'];
export const ROLES = ['架构统筹', '代码实现', 'UI设计', '独立审查', '人工拍板'];
const MAX_NODES = 2000; const MAX_DEPTH = 12; const MAX_TITLE = 200; const MAX_NOTE = 400; const MAX_NOTES = 50; const MAX_FLOWS = 200; const STORE = 'governor_taskflows.json';
// 项目可用功能：re 命中节点文本即自动分配；role 是最合适的执行角色；plain 是 0 门槛说法；verify 是验证命令
const CAPS = [
  { id: 'bug-engine', name: 'Bug排查引擎', route: '/bug-engine', re: /bug|报错|崩|异常|排查|修复|故障|失败|红了/i, role: '代码实现', plain: '专门找 Bug 的检查台', verify: 'node --test tests/regression' },
  { id: 'governor-translate', name: '统御官分Mode翻译', route: 'POST /api/governor/translate', re: /翻译|意图|原话|需求|确认|模式|mode|理解/i, role: '架构统筹', plain: '把原话翻成可核对的合同', verify: 'node --test tests/regression/cognitive_exoskeleton.test.mjs' },
  { id: 'go-player', name: '棋手五心手谈', route: 'POST /api/go/step', re: /棋手|五心|手谈|偷懒|滑轨|自省|反复|重复/i, role: '独立审查', plain: '盯着 AI 有没有偷懒的五心检查', verify: 'node --test tests/regression/go_player_loop.test.mjs' },
  { id: 'collector-replay', name: '数据收集与复盘', route: 'POST /api/replay/analyze', re: /复盘|数据|收集|日志|记录|回放|统计/i, role: '独立审查', plain: '把做过的事记下来再回头看', verify: 'node --test tests/regression/collector_and_replay_engines.test.mjs' },
  { id: 'multidim', name: '多维语义×形状对照', route: 'POST /api/correspondence/align', re: /对照|语义|形状|相似|对应|分桶/i, role: '架构统筹', plain: '按意思和形状找相近的东西', verify: 'node --test tests/regression/collector_and_replay_engines.test.mjs' },
  { id: 'ripple', name: '0D-3D因果涟漪', route: 'POST /api/topology/ripple', re: /影响|牵连|波及|依赖|改动|因果|后果|冻结|接口/i, role: '架构统筹', plain: '看改一处会波及哪些地方', verify: 'node gates/l1_ci.mjs' },
  { id: 'ui', name: '统御官控制台页面', route: '/governor', re: /页面|界面|按钮|字号|前端|样式|ui|展示|布局/i, role: 'UI设计', plain: '网页上看得见的部分', verify: 'node --test tests/regression/governor_taskflow_studio.test.mjs' },
  // ---- NewType 通用外接底座映射：跨领域需求（VRoid/VRM/绘图/自动化等）也能落到底座能力上，排在具体接口规则之后，角色平局时优先具体规则 ----
  { id: 'nt-limbs-mcp', name: '自由外接肢体与 MCP 总线', route: '/api/limbs/catalog + tools/mcp_server.mjs', re: /外接|接入|插件|控制|vroid|vrm|工具|驱动|mcp|接口|\bapi\b/i, role: '架构统筹', plain: '把外部软件和工具接进来一起用', verify: 'node --test tests/regression/governor_taskflow_studio.test.mjs' },
  { id: 'nt-dag-saga', name: '统御官分Mode翻译 + DAG/Saga 任务流编排', route: '/api/governor/translate + cage-app/agent_plane.mjs', re: /生成|图层|贴图|服装|画|模型|\bai\b|自动|流程|步骤|分步|编排/i, role: '架构统筹', plain: '把大目标拆成有先后的步骤并盯着执行', verify: 'node --test tests/regression/cognitive_exoskeleton.test.mjs' },
  { id: 'nt-workbench', name: '三栏透明工作台', route: '/studio + /governor', re: /预览|微调|\bui\b|界面|交互|面板|调整/i, role: 'UI设计', plain: '能看见每一步、能手动改的工作台页面', verify: 'node --test tests/regression/governor_taskflow_studio.test.mjs' },
  { id: 'nt-rollback-probe', name: '状态快照回滚 + 动态探针 Bug 引擎 + 全节点数据收集器', route: '/bug-engine + /data-replay', re: /回滚|撤回|快照|恢复|安全|校验|测试|导出/i, role: '独立审查', plain: '做错能退回去，并有探针和记录帮你查问题', verify: 'node --test tests/regression/collector_and_replay_engines.test.mjs' },
];
const BASE_CAP_IDS = ['nt-limbs-mcp', 'nt-dag-saga', 'nt-workbench', 'nt-rollback-probe'];
const FOCUS_RE =/必须|核心|安全|冻结|报错|不许|不准|禁止|先|红线|阻塞|严禁|务必/;
const CONFIRM_RE = /删除|发布|上线|付款|不可逆|覆盖|拍板|决定/;
const MODE_CHECKS = {
  intent: (t) => `意图核对：「${t}」到底要达成什么结果？用一句话复述并让用户确认`,
  consequence: (t) => `二阶牵连检查：改「${t}」会波及哪些调用方/文件？先跑 POST /api/topology/ripple 看 1 跳 2 跳`,
  epistemic: (t) => `实证验真：「${t}」是读过原文还是猜的？补一条可执行验证命令并贴出 exit code`,
  perspective: (t) => `换位对撞：从使用者和维护者各看一遍「${t}」，写下他们会反对的一点`,
  rectify: (t) => `纠偏：「${t}」做完后对照用户原话，偏离处写明并拉回`,
};
const cut = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const capOf = (c) => ({ id: c.id, name: c.name, route: c.route, plain: c.plain, verify: c.verify });
const capById = (id) => CAPS.find((c) => c.id === id);

function lineDepth(raw) {
  const h = /^(#{1,6})\s+(.*)$/.exec(raw); if (h) return { depth: h[1].length - 1, text: h[2] };
  const lead = /^[ \t]*/.exec(raw)[0].replace(/\t/g, '  ').length; const body = raw.trim();
  const n = /^(\d+(?:\.\d+)*)[.)、]?\s+(.*)$/.exec(body); if (n) return { depth: n[1].split('.').length - 1 + Math.floor(lead / 2), text: n[2] };
  const b = /^(?:[-*+•]|[一二三四五六七八九十]+[、.])\s*(.*)$/.exec(body); return { depth: Math.floor(lead / 2), text: b ? b[1] : body };
}
function fileMentions(text, rootDir) {
  if (!rootDir) return [];
  const out = [];
  for (const m of text.matchAll(/[\w./-]+\.(?:mjs|js|html|md|json|txt)\b/g)) {
    const abs = path.resolve(rootDir, m[0]); const rel = path.relative(rootDir, abs);
    if (!rel.startsWith('..') && !path.isAbsolute(rel) && fs.existsSync(abs) && !out.includes(m[0])) out.push(m[0]);
    if (out.length >= 5) break;
  }
  return out;
}
function decorate(node, rootDir) {
  const t = node.title; const caps = CAPS.filter((c) => c.re.test(t));
  node.matchedCapabilities = caps.map(capOf); node.matchedFiles = fileMentions(t, rootDir);
  const roleCount = {}; caps.forEach((c) => { roleCount[c.role] = (roleCount[c.role] ?? 0) + 1; });
  node.assignee = CONFIRM_RE.test(t) ? '人工拍板' : (Object.entries(roleCount).sort((a, b) => b[1] - a[1])[0]?.[0] ?? (/测试|实现|代码|函数|脚本/.test(t) ? '代码实现' : '架构统筹'));
  const hit = FOCUS_RE.exec(t); node.priority = hit ? 'focus' : /可选|以后|顺便|有空/.test(t) ? 'low' : 'normal';
  node.highlightReason = hit ? `含红线/核心词「${hit[0]}」，先查证再动手` : '';
  node.plainTitle = caps.length ? `${t}（可借「${caps.map((c) => c.plain).join('、')}」来做，交给${node.assignee}）` : `${t}（交给${node.assignee}）`;
  node.techTitle = `${t} ｜ ${(caps.length ? caps : [capById('nt-dag-saga')]).map((c) => `${c.name} ${c.route}`).join(' + ')}${node.matchedFiles.length ? ` ｜ 文件 ${node.matchedFiles.join(',')}` : ''} ｜ 验证 ${caps[0]?.verify ?? 'node gates/l1_ci.mjs'}`;
}
/** 给节点补 Mode 增添版：focus 节点补检查项；mode=all 补全部 5 个 Mode。返回新树，不改入参。 */
export function augmentForMode(tree, mode = 'all') {
  const ids = mode === 'all' ? MODES : MODES.includes(mode) ? [mode] : [];
  const walk = (n) => ({ ...n, augments: n.priority === 'focus' ? ids.map((m) => ({ mode: m, text: MODE_CHECKS[m](n.title) })) : [], children: (n.children ?? []).map(walk) });
  return walk(tree);
}
// ---------- TXT ↔ 分形图：导出的方案 TXT 带 [nodeId] 锚点 / ★重点 / [断点暂停] / 注释，解析时无损还原 ----------
const PLAN_HEAD = /^【统御官方案】/; const GEN_ANCHOR = /^\[(n\d+|u[a-z0-9]{6,})\]\s*/; const PLAN_ANCHOR = /^\[([\w.:-]{1,40})\]\s*/;
const RESERVED_MARK = /^(?:断点暂停|重点)$/;
/** 读行首标记（顺序任意）：[nodeId] 锚点 / ★重点 / [重点] / ·次要 / [断点暂停]；返回标记与剩余文字。 */
function readMarks(s, anchorRe) {
  let t = String(s).trim(); const m = { id: null, focus: false, low: false, breakpoint: false };
  for (let go = true; go;) {
    go = false; let h = m.id === null ? anchorRe.exec(t) : null;
    if (h && !RESERVED_MARK.test(h[1])) { m.id = h[1]; t = t.slice(h[0].length); go = true; continue; }
    if ((h = /^(?:★重点|\[重点\])\s*/.exec(t))) { m.focus = true; t = t.slice(h[0].length); go = true; }
    else if ((h = /^·次要\s*/.exec(t))) { m.low = true; t = t.slice(h[0].length); go = true; }
    else if ((h = /^\[断点暂停\]\s*/.exec(t))) { m.breakpoint = true; t = t.slice(h[0].length); go = true; }
  }
  return { m, text: t };
}
/** 去掉导出时拼上的「[执行：X]」尾标与人话/技术版修饰，还原用户可编辑的原标题。 */
function stripExportDecor(s) {
  let t = s; const ex = /\s+\[执行：([^\]]*)\]\s*$/.exec(t); if (ex) t = t.slice(0, ex.index);
  t = t.replace(/（(?:可借「.*」来做，)?交给[^）]*）$/, ''); if (/ ｜ 验证 /.test(t)) t = t.split(' ｜ ')[0];
  return { title: t.trim(), assignee: ex ? ex[1].trim() : '' };
}
/** 把 TXT 里的标记套回节点：重点/次要/断点/用户注释/执行角色（方案 TXT 里无 ★ 即取消重点，以 TXT 为准）。 */
function applyMarks(n, e, isPlan) {
  const m = e.marks;
  if (m.focus) { n.priority = 'focus'; n.highlightReason = e.subs.reason || n.highlightReason || '手动标为重点'; }
  else if (m.low) { n.priority = 'low'; n.highlightReason = ''; }
  else if (isPlan) { n.priority = 'normal'; n.highlightReason = ''; }
  n.breakpoint = m.breakpoint; n.breakpointNote = m.breakpoint ? e.subs.bp : '';
  if (!isPlan) return;
  n.notes = e.subs.notes.filter(Boolean).slice(0, MAX_NOTES);
  if (ROLES.includes(e.assignee) && e.assignee !== n.assignee) { n.plainTitle = n.plainTitle.replace(/交给[^）]*）$/, `交给${e.assignee}）`); n.assignee = e.assignee; }
}
/** 读 TXT 解析成分形任务分支树；超长/过深/过多节点如实截断并在 truncated 里报告。 */
export function parseTxtToFractalTree(rawText, { mode = 'all', rootDir } = {}) {
  if (rawText && typeof rawText === 'object') rawText = rawText.text ?? rawText.rawText ?? rawText.prompt ?? rawText.content; // 入参契约兼容：对象形态取 text/rawText/prompt/content
  const text = String(rawText ?? '').replace(/\r\n?/g, '\n');
  if (!text.trim()) return { ok: false, error: 'EMPTY_TEXT' };
  const rows = text.split(/\r?\n/); const first = rows.find((l) => l.trim()) ?? ''; const isPlan = PLAN_HEAD.test(first.trim()); const anchorRe = isPlan ? PLAN_ANCHOR : GEN_ANCHOR;
  const mk = (id, parentId, title) => ({ id, parentId, title: cut(title, MAX_TITLE), plainTitle: '', techTitle: '', assignee: '', matchedCapabilities: [], matchedFiles: [], priority: 'normal', highlightReason: '', breakpoint: false, breakpointNote: '', notes: [], augments: [], children: [] });
  const reserved = new Set([...text.matchAll(/\[(n\d+|u[a-z0-9]{6,})\]/g)].map((m) => m[1]));
  if (isPlan) for (const m of text.matchAll(/^\s*-\s*\[([\w.:-]{1,40})\]/gm)) reserved.add(m[1]);
  const used = new Set(); let seq = 1; // 锚点 id 原样还原；重复/缺失的锚点分配不与任何锚点冲突的新 id
  const claim = (want) => { if (want && !used.has(want)) { used.add(want); return want; } let id; do { id = `n${seq}`; seq += 1; } while (used.has(id) || reserved.has(id)); used.add(id); return id; };
  const entries = []; const newSubs = () => ({ notes: [], bp: '', reason: '' });
  if (isPlan) {
    for (const raw of rows) {
      const t = raw.trim(); if (!t || PLAN_HEAD.test(t) || /^视图：/.test(t)) continue; if (/^【项目功能注释】/.test(t)) break;
      const last = entries[entries.length - 1]; const indented = /^\s/.test(raw);
      const sub = last && indented ? /^(圈重点原因|注释|断点说明)：(.*)$/.exec(t) : null;
      if (sub) { if (sub[1] === '注释') last.subs.notes.push(cut(sub[2], MAX_NOTE)); else if (sub[1] === '断点说明') last.subs.bp = cut(sub[2], MAX_NOTE); else last.subs.reason = cut(sub[2], MAX_TITLE); continue; }
      if (last && indented && /^\[\w+增添\]/.test(t)) continue; // 增添版由 Mode 重新生成，不当成节点
      const lead = /^[ \t]*/.exec(raw)[0].replace(/\t/g, '  ').length; const { m, text: rest } = readMarks(t.replace(/^[-*+•]\s+/, ''), anchorRe); const d = stripExportDecor(rest);
      if (d.title) entries.push({ depth: Math.floor(lead / 2), title: d.title, marks: m, assignee: d.assignee, subs: newSubs() });
    }
  } else {
    let base = null;
    for (const raw of rows) {
      if (!raw.trim()) continue;
      const { depth: d0, text: body } = lineDepth(raw); if (base === null) base = d0;
      for (const piece of body.split(/[。；;]+/).map((s) => s.trim()).filter(Boolean)) { const { m, text: rest } = readMarks(piece, anchorRe); if (rest) entries.push({ depth: Math.max(0, d0 - base), title: rest, marks: m, assignee: '', subs: newSubs() }); }
    }
  }
  const meta = new Map(); let root; let list = entries; let baseDepth = 0;
  if (isPlan) {
    const e0 = entries[0]; const rid = e0?.marks.id ? claim(e0.marks.id) : reserved.has('n0') ? claim(null) : (used.add('n0'), 'n0');
    root = mk(rid, null, e0 ? e0.title : first.trim().replace(PLAN_HEAD, '') || '任务总览'); if (e0) { meta.set(root, e0); list = entries.slice(1); baseDepth = e0.depth; }
  } else { used.add('n0'); root = mk('n0', null, cut(first, 60)); root.title = `任务总览：${root.title}`; }
  const stack = [{ depth: -1, node: root }]; let count = 1; let truncated = false;
  for (const e of list) {
    if (count >= MAX_NODES) { truncated = true; break; }
    const depth = Math.max(0, e.depth - baseDepth);
    while (stack.length > 1 && stack[stack.length - 1].depth >= depth) stack.pop();
    const parent = stack[stack.length - 1].node;
    if (stack.length > MAX_DEPTH) { truncated = true; continue; }
    const node = mk(claim(e.marks.id), parent.id, e.title); count += 1; parent.children.push(node); stack.push({ depth, node }); meta.set(node, e);
  }
  const all = []; const collect = (n) => { all.push(n); n.children.forEach(collect); }; collect(root);
  all.forEach((n) => decorate(n, rootDir));
  { const seen = new Map(); all.forEach((n) => n.matchedCapabilities.forEach((c) => seen.set(c.id, c))); if (all.length > 1) root.matchedCapabilities = [...seen.values()]; } // 根节点聚合全树能力去重总表
  if (root.children.length === 0) { root.priority = 'normal'; }
  all.forEach((n) => { const e = meta.get(n); if (e) applyMarks(n, e, isPlan); });
  const tree = augmentForMode(root, mode);
  return { ok: true, mode, nodeCount: count, truncated, tree, autoAssigned: all.filter((n) => n.matchedCapabilities.length).length, focusCount: all.filter((n) => n.priority === 'focus').length, breakpointCount: all.filter((n) => n.breakpoint).length };
}
const findNode = (n, id) => (n.id === id ? n : (n.children ?? []).reduce((r, c) => r ?? findNode(c, id), null));
/** 单独拆出某分支及其全部子节点：返回深拷贝的独立树（根的 parentId 置空），原树不变。 */
export function isolateSubtree(tree, nodeId) {
  const hit = tree && findNode(tree, String(nodeId ?? '')); if (!hit) return { ok: false, error: 'NODE_NOT_FOUND', nodeId: String(nodeId ?? '') };
  const sub = JSON.parse(JSON.stringify(hit)); sub.parentId = null;
  const count = (n) => 1 + n.children.reduce((s, c) => s + count(c), 0);
  return { ok: true, nodeId: sub.id, nodeCount: count(sub), tree: sub };
}
const walkAll = (n, fn) => { fn(n); (n.children ?? []).forEach((c) => walkAll(c, fn)); };
/** 整棵树的断点清单（先序），便于断点续推。 */
function listBreakpoints(tree) { const out = []; walkAll(tree, (n) => { if (n.breakpoint) out.push({ id: n.id, title: n.title, note: n.breakpointNote ?? '' }); }); return out; }
/** 统计总节点/重点/断点数。 */
function treeStats(tree) { let totalNodes = 0; let focusCount = 0; let breakpointCount = 0; walkAll(tree, (n) => { totalNodes += 1; if (n.priority === 'focus') focusCount += 1; if (n.breakpoint) breakpointCount += 1; }); return { totalNodes, focusCount, breakpointCount }; }
/** 切换某节点断点（不改入参）：enabled 缺省则取反；返回更新后的整棵树与全部断点清单。 */
export function toggleBreakpoint(tree, nodeId, { enabled, note } = {}) {
  const id = String(nodeId ?? ''); const hit = tree && tree.id !== undefined && findNode(tree, id);
  if (!hit) return { ok: false, error: 'NODE_NOT_FOUND', nodeId: id };
  const on = typeof enabled === 'boolean' ? enabled : !hit.breakpoint;
  const walk = (n) => (n.id === id ? { ...n, breakpoint: on, breakpointNote: on ? cut(note !== undefined ? note : n.breakpointNote, MAX_NOTE) : '', children: n.children ?? [] } : { ...n, children: (n.children ?? []).map(walk) });
  const next = walk(tree); const breakpoints = listBreakpoints(next);
  return { ok: true, nodeId: id, enabled: on, tree: next, breakpoints, breakpointCount: breakpoints.length };
}
/** 把局部拆出并改过的子树按根 id 无损替换回完整分形图；根不在完整图里则报错，绝不静默丢改动。 */
export function mergeSubtreeIntoFull(fullTree, editedSubtree) {
  if (!fullTree || !editedSubtree || typeof editedSubtree !== 'object') return { ok: false, error: 'TREE_REQUIRED' };
  const rootId = String(editedSubtree.rootId ?? editedSubtree.id ?? '');
  const target = rootId && findNode(fullTree, rootId); if (!target) return { ok: false, error: 'SUBTREE_ROOT_NOT_FOUND', rootId };
  const sub = JSON.parse(JSON.stringify(editedSubtree)); delete sub.rootId; sub.id = rootId;
  const inside = new Set(); walkAll(target, (n) => inside.add(n.id));
  const seen = new Set(); const clash = [];
  walkAll(sub, (n) => { if (seen.has(n.id) || !n.id) clash.push(n.id); seen.add(n.id); });
  walkAll(fullTree, (n) => { if (!inside.has(n.id) && seen.has(n.id)) clash.push(n.id); });
  if (clash.length) return { ok: false, error: 'SUBTREE_ID_CONFLICT', ids: [...new Set(clash)].slice(0, 10) };
  const fix = (n, parentId) => { n.parentId = parentId; n.children = (n.children ?? []).map((c) => fix({ ...c }, n.id)); return n; };
  const rep = (n, parentId) => (n.id === rootId ? fix(sub, parentId) : { ...n, children: (n.children ?? []).map((c) => rep(c, n.id)) });
  const tree = rep(fullTree, fullTree.parentId ?? null);
  return { ok: true, rootId, tree, ...treeStats(tree), breakpoints: listBreakpoints(tree) };
}
/** 一键导出完整方案 TXT：view=plain|tech 选标题版本，附项目功能说明与用户注释。每个节点带 [nodeId] 锚点，断点标 [断点暂停] 并附断点说明。 */
export function exportPlanTxt(tree, { view = 'plain', mode = 'all', includeProjectAnnotations = true } = {}) {
  if (!tree || !tree.title) return { ok: false, error: 'TREE_REQUIRED' };
  const tech = view === 'tech'; const lines = []; const used = new Map();
  lines.push(`【统御官方案】${tree.title}`, `视图：${tech ? '技术版' : '人话版'} ｜ Mode：${mode}`, '');
  const walk = (n, d) => {
    const pad = '  '.repeat(d); const star = n.priority === 'focus' ? '★重点 ' : n.priority === 'low' ? '·次要 ' : '';
    lines.push(`${pad}- [${n.id}] ${n.breakpoint ? '[断点暂停] ' : ''}${star}${(tech ? n.techTitle : n.plainTitle) || n.title}  [执行：${n.assignee || '未分配'}]`);
    if (n.highlightReason) lines.push(`${pad}  圈重点原因：${n.highlightReason}`);
    if (n.breakpoint && n.breakpointNote) lines.push(`${pad}  断点说明：${n.breakpointNote}`);
    (n.matchedCapabilities ?? []).forEach((c) => used.set(c.id, c));
    (n.augments ?? []).filter((a) => mode === 'all' || a.mode === mode).forEach((a) => lines.push(`${pad}  [${a.mode}增添] ${a.text}`));
    (n.notes ?? []).forEach((s) => lines.push(`${pad}  注释：${s}`));
    (n.children ?? []).forEach((c) => walk(c, d + 1));
  };
  walk(tree, 0);
  if (includeProjectAnnotations) {
    lines.push('', '【项目功能注释】');
    if (!used.size) BASE_CAP_IDS.forEach((id) => used.set(id, capById(id))); // 一个都没命中时兜底列出 NewType 通用底座，绝不给空清单
    for (const c of used.values()) lines.push(`- ${c.name}（${tech ? c.route : c.plain}）  验证：${c.verify}`);
  }
  const text = lines.join('\n') + '\n';
  return { ok: true, view: tech ? 'tech' : 'plain', mode, text, planTxt: text, capabilityCount: used.size };
}
// ---------- 任务流持久化：损坏文件拒绝覆盖 ----------
const storeFile = (dataDir) => path.join(String(dataDir), STORE);
const CORRUPT = { ok: false, error: 'CORRUPT_TASKFLOW_STORE' };
function loadStore(dataDir) {
  let raw; try { raw = fs.readFileSync(storeFile(dataDir), 'utf8'); } catch (e) { return e?.code === 'ENOENT' ? { ok: true, flows: [] } : CORRUPT; }
  try { const j = JSON.parse(raw); return j && Array.isArray(j.flows) ? { ok: true, flows: j.flows } : CORRUPT; } catch { return CORRUPT; }
}
function cleanTree(n, depth, budget) {
  if (!n || typeof n !== 'object' || !String(n.title ?? '').trim() || !String(n.id ?? '').trim() || depth > MAX_DEPTH || budget.left <= 0) return null;
  budget.left -= 1; const s = (v) => cut(v, MAX_TITLE);
  return { id: cut(n.id, 40), parentId: n.parentId == null ? null : cut(n.parentId, 40), title: s(n.title), plainTitle: s(n.plainTitle), techTitle: cut(n.techTitle, 600), assignee: s(n.assignee), matchedCapabilities: (Array.isArray(n.matchedCapabilities) ? n.matchedCapabilities : []).slice(0, 10).map((c) => capById(c?.id)).filter(Boolean).map(capOf), matchedFiles: (Array.isArray(n.matchedFiles) ? n.matchedFiles : []).slice(0, 5).map(s), priority: ['focus', 'normal', 'low'].includes(n.priority) ? n.priority : 'normal', highlightReason: s(n.highlightReason), breakpoint: n.breakpoint === true, breakpointNote: n.breakpoint === true ? cut(n.breakpointNote, MAX_NOTE) : '', notes: (Array.isArray(n.notes) ? n.notes : []).slice(0, MAX_NOTES).map((x) => cut(x, MAX_NOTE)).filter(Boolean), augments: (Array.isArray(n.augments) ? n.augments : []).slice(0, 10).map((a) => ({ mode: cut(a?.mode, 20), text: cut(a?.text, MAX_NOTE) })), children: (Array.isArray(n.children) ? n.children : []).map((c) => cleanTree(c, depth + 1, budget)).filter(Boolean) };
}
export function listTaskflows(dataDir) {
  const s = loadStore(dataDir); if (!s.ok) return s;
  const count = (n) => 1 + (n.children ?? []).reduce((a, c) => a + count(c), 0);
  return { ok: true, flows: s.flows.map((f) => ({ id: f.id, name: f.name, updatedAt: f.updatedAt, nodeCount: count(f.tree) })) };
}
export function getTaskflow(dataDir, id) {
  const s = loadStore(dataDir); if (!s.ok) return s;
  const flow = s.flows.find((f) => f.id === String(id ?? '')); return flow ? { ok: true, flow } : { ok: false, error: 'TASKFLOW_NOT_FOUND' };
}
export function saveTaskflow(dataDir, flow) {
  const tree = cleanTree(flow?.tree, 0, { left: MAX_NODES }); if (!tree) return { ok: false, error: 'INVALID_TASKFLOW' };
  const s = loadStore(dataDir); if (!s.ok) return s;
  const id = cut(flow.id, 60) || `tf-${Date.now().toString(36)}-${s.flows.length}`; const idx = s.flows.findIndex((f) => f.id === id);
  if (idx < 0 && s.flows.length >= MAX_FLOWS) return { ok: false, error: 'TASKFLOW_LIMIT', max: MAX_FLOWS };
  const saved = { id, name: cut(flow.name, 80) || tree.title.slice(0, 40), mode: MODES.includes(flow.mode) || flow.mode === 'all' ? flow.mode : 'all', view: flow.view === 'tech' ? 'tech' : 'plain', updatedAt: new Date().toISOString(), tree };
  if (idx < 0) s.flows.push(saved); else s.flows[idx] = saved;
  writeJsonAtomic(storeFile(dataDir), { flows: s.flows }); return { ok: true, id, updated: idx >= 0 };
}
export function deleteTaskflow(dataDir, id) {
  const s = loadStore(dataDir); if (!s.ok) return s;
  const next = s.flows.filter((f) => f.id !== String(id ?? '')); if (next.length === s.flows.length) return { ok: false, error: 'TASKFLOW_NOT_FOUND' };
  writeJsonAtomic(storeFile(dataDir), { flows: next }); return { ok: true, deleted: String(id) };
}
// ---------- DeepSeek 经笼子一键生成：服务端解析密钥与上游（密钥绝不回给前端），失败诚实回退本地 ----------
function readCredentialKey(name) {
  try {
    const home = process.env.DSH_HOME || path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh');
    const raw = fs.readFileSync(path.join(home, '.credentials.yaml'), 'utf8');
    const m = new RegExp(`^\\s*${name}\\s*:\\s*["']?([^"'\\r\\n#]+?)["']?\\s*(?:#.*)?$`, 'm').exec(raw);
    return m ? m[1].trim() : '';
  } catch { return ''; }
}
export function resolveChatUrl(upstream) {
  const u = String(upstream || process.env.GOVERNOR_LLM_UPSTREAM || 'https://api.deepseek.com/v1/chat/completions').trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/.test(u)) return u;
  return /\/v1$/.test(u) ? `${u}/chat/completions` : `${u}/v1/chat/completions`;
}
const CAGE_SYSTEM = '你是 NewType 笼子里的方案官。只输出可落地的工程方案正文，用「1. / 1.1 」或缩进列表分阶段，每步一句话，不要寒暄，不要 Markdown 表格。';
function cagePrompt(prompt, pre) {
  const caps = [...new Map(pre.flatMap((n) => n.matchedCapabilities).map((c) => [c.id, c])).values()];
  return [`用户需求：${prompt}`, '', '请直接输出分阶段、带缩进子步骤的可落地工程方案，必须覆盖：', '1. 技术接入与数据流', '2. 核心功能拆解与实现路径', '3. 如何复用 NewType 自由外接肢体 / 状态回滚 / 自省 / 复盘', '4. 最小 MVP 先做哪 3 步', '5. 风险与验收标准', '', `本地初步匹配到的 NewType 能力：${caps.length ? caps.map((c) => `${c.name}（${c.route}）`).join('；') : '无'}`].join('\n');
}
const jstr = (v, n) => { try { return cut(JSON.stringify(v), n); } catch { return ''; } };
/** 把前 3 个器官的真实产出拼成提示词上下文；返回 { text, applied }，applied 供单测证明请求体真被改变。 */
function buildContext(b) {
  const c = b && typeof b === 'object' ? b : {}; const parts = [];
  const sp = c.activitySpace; const hasA = !!sp && typeof sp === 'object';
  if (hasA) parts.push(`【活动空间】入口类型：${sp.entryKind ?? '未知'}；节点：${sp.node ?? '全局'}；影响面/走廊：${jstr({ holon: sp.holon, ripple: sp.ripple, flow: sp.flow }, 700)}`);
  const gt = c.governorTranslation; const hasG = !!gt && typeof gt === 'object';
  if (hasG) parts.push(`【统御官契约约束】${jstr({ mode: gt.mode, contract: gt.contract, outputs: gt.outputs }, 900)}`);
  const ta = c.thinkingAudit; const hasT = !!ta && typeof ta === 'object';
  if (hasT) parts.push(`【思维自省盲区提示】${jstr(ta, 600)}`);
  const sc = c.smartContext; const hasS = !!sc && Array.isArray(sc.repoMap);
  if (hasS) parts.push(`【任务个性化 Repo Map（真实读取，方案里的文件/路由必须来自这里或明确标注为新增）】${sc.repoMap.slice(0, 10).map((r) => r.id).join('、')}${sc.gaps?.length ? '；缺口：' + sc.gaps.map((g) => g.code).join('、') : ''}`);
  const m = c.activeModel; const modelResolved = typeof m === 'string' ? m : (m?.model ?? m?.id ?? null);
  return { text: parts.length ? `\n\n以下是系统已真实算出的上下文，方案必须遵守：\n${parts.join('\n')}` : '', applied: { hasActivitySpace: hasA, hasGovernorTranslation: hasG, hasThinkingAudit: hasT, hasSmartContext: hasS, modelResolved: modelResolved ? String(modelResolved) : null } };
}
function finishPlan(tree, { view, mode }) {
  const ex = exportPlanTxt(tree, { view, mode, includeProjectAnnotations: true });
  let nodeCount = 0; let focusCount = 0; let breakpointCount = 0; walkAll(tree, (n) => { nodeCount += 1; if (n.priority === 'focus') focusCount += 1; if (n.breakpoint) breakpointCount += 1; });
  return { planTxt: ex.text, nodeCount, focusCount, breakpointCount };
}
/** 真实性接地：用宿主真读的世界快照核对 LLM 方案里的文件/路由/依赖/外部能力声明；有问题就在 planTxt 顶部插人话警示条（绝不静默放行）。 */
function truthGateOf(text, rootDir, contextBundle) {
  if (!rootDir) return null;
  try {
    const sc = contextBundle?.smartContext?.worldSnapshot ? contextBundle.smartContext : gatherContext({ task: text, rootDir, tokenBudget: 1500 });
    const world = { ...sc.worldSnapshot, nowMs: Date.now(), allowedExt: ['.mjs', '.json', '.html', '.css', '.md', '.txt', '.cmd', '.yaml'], toolReceipts: sc.toolReceipts };
    const g = verifyClaims(extractClaimsFromText(text), world, {});
    return { status: g.status, violations: g.violations, missingEvidence: g.missingEvidence, requiredProbes: g.requiredProbes, checkedCount: g.checkedCount, summary: g.summary };
  } catch (e) { return { status: 'ABSTAIN_NEED_REAL_PROBE', violations: [], missingEvidence: [{ kind: 'gate', value: 'internal', reason: String(e?.message ?? e).slice(0, 120) }], requiredProbes: [], checkedCount: 0, summary: '真实性门自身出错，方案未经核对' }; }
}
const truthBanner = (g) => (g && g.status !== 'PASS' && g.status !== 'NOT_APPLICABLE' ? `【真实性警示】${g.status === 'CONTRADICTED' ? '方案里有与真实仓库/红线矛盾的内容，不要当成既定事实：' : '方案里有未经宿主回执证实的外部能力声明，需先真实探测：'}${g.summary}\n\n` : '');
export async function generatePlanViaCage({ prompt, mode = 'all', model = 'deepseek-chat', upstream = '', apiKey = '', view = 'plain', rootDir = '', fetchImpl = globalThis.fetch, timeoutMs = 45000, contextBundle = null } = {}) {
  const ask = String(prompt ?? '').trim(); if (!ask) return { ok: false, error: 'EMPTY_PROMPT' };
  const viewOk = view === 'tech' ? 'tech' : 'plain'; const t0 = Date.now(); const ctx = buildContext(contextBundle); const contextApplied = ctx.applied;
  const pre = parseTxtToFractalTree(ask, { mode, rootDir: rootDir || undefined }); if (!pre.ok) return { ok: false, error: pre.error, contextApplied };
  const preNodes = []; walkAll(pre.tree, (n) => preNodes.push(n));
  const fallback = (llmError) => ({ ok: true, source: 'local_fallback', contextApplied, truthGate: rootDir ? { status: 'NOT_APPLICABLE', violations: [], missingEvidence: [], requiredProbes: [], checkedCount: 0, summary: '本地回退没有 LLM 文本，无需核对' } : null, llmError: String(llmError || 'UNKNOWN').slice(0, 300), model, mode, ms: Date.now() - t0, usage: null, rawPlan: '', tree: pre.tree, ...(() => { const f = finishPlan(pre.tree, { view: viewOk, mode }); return { ...f, text: f.planTxt }; })() });
  const key = String(apiKey || process.env.DEEPSEEK_API_KEY || readCredentialKey('DEEPSEEK_API_KEY') || '').trim();
  if (!key) return fallback('NO_API_KEY：未找到 DEEPSEEK_API_KEY（入参、环境变量、DSH_HOME/.credentials.yaml 都没有）');
  if (typeof fetchImpl !== 'function') return fallback('NO_FETCH_IMPL');
  let llmText = ''; let usage = null;
  try {
    const res = await fetchImpl(resolveChatUrl(upstream), { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ model, temperature: 0.3, max_tokens: 1800, messages: [{ role: 'system', content: CAGE_SYSTEM + ctx.text }, { role: 'user', content: cagePrompt(ask, preNodes) }] }), signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) { const body = await res.text().catch(() => ''); return fallback(`UPSTREAM_HTTP_${res.status}：${cut(body.replace(key, '***'), 160)}`); }
    const j = await res.json(); llmText = String(j?.choices?.[0]?.message?.content ?? '').trim(); usage = j?.usage ?? null;
  } catch (e) { return fallback(`UPSTREAM_ERROR：${String(e?.message ?? e).replace(key, '***')}`); }
  if (!llmText) return fallback('EMPTY_LLM_REPLY');
  const parsed = parseTxtToFractalTree(llmText, { mode, rootDir: rootDir || undefined }); if (!parsed.ok) return fallback(`LLM_TEXT_UNPARSABLE：${parsed.error}`);
  const fin = finishPlan(parsed.tree, { view: viewOk, mode });
  const truthGate = truthGateOf(llmText, rootDir, contextBundle); const banner = truthBanner(truthGate);
  return { ok: true, source: 'deepseek_cage', contextApplied, truthGate, model, mode, ms: Date.now() - t0, usage, rawPlan: llmText, tree: parsed.tree, planTxt: banner + fin.planTxt, text: banner + fin.planTxt, nodeCount: fin.nodeCount, focusCount: fin.focusCount, breakpointCount: fin.breakpointCount };
}
