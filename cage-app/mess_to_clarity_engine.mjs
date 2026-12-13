// cage-app/mess_to_clarity_engine.mjs — 烂摊子整理引擎：局部→整体分格局（partitionMessIntoSectors）+ 单块深度剖析（analyzeSingleSector）。只读、零外部依赖。
// 双源：仓库真实盘面（节点/边/视角冲突）+ 用户丢进来的混乱文本（按主题聚类）。换行一律用正则切分，不写字面量换行切分。
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { readJsonOr, writeJsonAtomic } from '../core/safe_io.mjs';
import { createLogicalMind, hypothesize, testDung } from '../core/logical_mind_kernel.mjs';
import { createDesiredBlueprint, reconcileActualToDesired } from '../core/blueprint_reconciler.mjs';
import { scanAllMovableNodes } from './topology_fiber.mjs';
import { buildMultiscalePyramid, propagateCausalRipple, computeHolonEnvelope } from './multiscale_navigator.mjs';
import { scanRepoFacts } from '../tools/shishan_scanner.mjs';
import { createExoskeletonRegistry, composeGlobalGoodView } from '../core/cognitive_exoskeleton.mjs';
import { thinkStep } from '../core/human_thinking_atlas.mjs';
import { discoverProjectFiles, takeoverScan } from './compute_space_plan.mjs';

const MAX_TEXT = 16384; const DYNAMIC = new Set(['env', 'route', 'data_stream']); const HEALTH_RANK = { CRITICAL: 3, TENSE: 2, UNKNOWN: 2, STABLE: 1 };
const clamp01 = (x) => { const n = Number(x); return Number.isFinite(n) ? Math.min(1, Math.max(0, Math.round(n * 1000) / 1000)) : 0; };
// 主题域：按顺序首个命中为准（具体域在前，宽泛的网关域在后）
const THEMES = [
  ['data', '数据/存储类', /json|损坏|丢数据|数据|存储|落盘|数据库|sqlite|jsonl|corrupt|storage|持久/i],
  ['ui', 'UI/交互类', /白屏|黑底|界面|页面|样式|按钮|前端|渲染|ui\b|css|html|布局|交互/i],
  ['model', '模型/AI 类', /模型|llm|deepseek|gpt|claude|提示词|prompt|幻觉|token|\bai\b/i],
  ['test', '测试/发布类', /测试|挂起|发布|打包|门禁|回归|\bci\b|release|test|hang|卡死/i],
  ['gateway', '网关/接口类', /502|503|504|接口|网关|超时|代理|路由|端口|timeout|proxy|gateway|http|api|请求/i]
];
const SEVERE = /502|503|504|崩|丢数据|损坏|白屏|挂起|卡死|超时|crash|corrupt|hang|timeout/i;
const FILE_RE = /[A-Za-z0-9_./\\-]+\.(?:mjs|js|json|html|css|md)\b/g;
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const norm = (p) => str(p).replace(/\\/g, '/').replace(/^\.\//, '').trim();
const strs = (v) => (Array.isArray(v) ? v.map(norm).filter(Boolean).slice(0, 200) : []);
const dirOf = (id) => { const i = id.indexOf('/'); return i > 0 ? id.slice(0, i) : 'root'; };
const bump = (m, k, n = 1) => m.set(k, (m.get(k) ?? 0) + n);

/** 把一坨混乱文本拆成问题碎片：先按行，再按句号/分号/序号切开。 */
function fragmentsOf(text) {
  return str(text).slice(0, MAX_TEXT).split(/\r?\n/).flatMap((line) => line.split(/[。；;]|(?<=[.!?])\s+|\s+(?=\d+[.)、]\s)/)).map((s) => s.replace(/^\s*(?:\d+[.)、]|[-*•])\s*/, '').trim()).filter((s) => s.length >= 2);
}
function repoSource(rootDir) {
  const out = { nodes: [], edges: [], issues: [], tensions: [], errors: [] }; if (!rootDir) return out;
  try { const g = scanAllMovableNodes(rootDir); out.nodes = g.nodes.filter((n) => !DYNAMIC.has(n.kind)); out.edges = g.edges; } catch (e) { out.errors.push(`scan:${e?.message ?? e}`); return out; }
  try {
    const view = composeGlobalGoodView(scanRepoFacts(rootDir), createExoskeletonRegistry());
    for (const [perspective, xs] of Object.entries(view.byPerspective ?? {})) for (const x of xs) out.issues.push({ file: norm(x.file), line: x.line || 0, text: str(x.issue ?? x.message ?? x.title ?? JSON.stringify(x)).slice(0, 160), perspective });
    out.tensions = [...(view.globalTensions ?? [])];
  } catch (e) { out.errors.push(`view:${e?.message ?? e}`); }
  try { buildMultiscalePyramid(rootDir); } catch (e) { out.errors.push(`pyramid:${e?.message ?? e}`); }
  return out;
}
// 扫描/视角合成失败时“0 问题”不代表稳定：只能标 UNKNOWN，绝不标 STABLE
const healthOf = (issueCount, hotTension, severe, unknown = false) => (hotTension || severe || issueCount >= 8 ? 'CRITICAL' : issueCount > 0 ? 'TENSE' : unknown ? 'UNKNOWN' : 'STABLE');

/** 烂摊子全局分格局：返回 { ok, sectors[], globalPicture }。 */
export function partitionMessIntoSectors(opts) {
  const { rootDir, messyText = '', focusFiles = [] } = opts && typeof opts === 'object' ? opts : {}; const root = rootDir ? path.resolve(str(rootDir)) : null; const focus = new Set(strs(focusFiles)); const src = repoSource(root); const disc = root ? discoverProjectFiles(root) : null; // 任意外部目录：仓内蛛网为空时退回文件枚举
  if (disc && !src.nodes.length) { src.nodes = disc.files.map((f) => ({ id: f.rel, kind: 'code' })); src.fallback = true; }
  const dirOfNode = new Map(src.nodes.map((n) => [n.id, dirOf(n.id)])); const groups = new Map();
  for (const n of src.nodes) { if (!groups.has(dirOfNode.get(n.id))) groups.set(dirOfNode.get(n.id), { nodes: [], issues: [], links: new Map(), hot: false }); groups.get(dirOfNode.get(n.id)).nodes.push(n); }
  for (const x of src.issues) { const g = groups.get(dirOfNode.get(x.file) ?? dirOf(x.file)); if (g) g.issues.push(x); }
  for (const t of src.tensions) { const g = groups.get(dirOfNode.get(t.file) ?? dirOf(t.file)); if (g && t.priority >= 3) g.hot = true; }
  const degree = new Map(); for (const e of src.edges) { const a = dirOfNode.get(e.from); const b = dirOfNode.get(e.to); bump(degree, e.from); bump(degree, e.to); if (a && b && a !== b) { bump(groups.get(a).links, b); bump(groups.get(b).links, a); } }
  const totalNodes = src.nodes.length; const sectors = []; const scanBroken = src.errors.some((e) => e.startsWith('scan:') || e.startsWith('view:'));
  if (root && src.errors.some((e) => e.startsWith('scan:'))) sectors.push({ id: 'repo:_scan_failed', name: '仓库扫描失败', kind: 'repo_sector', nodeCount: 0, issueCount: 0, healthStatus: 'UNKNOWN', globalWeight: 1, entryAnchor: null, sampleNodes: [], issues: [], crossSectorLinks: [], summary: `扫描失败，状态未知：${src.errors.join('；')}` });
  for (const [dir, g] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
    const ranked = [...g.nodes].sort((a, b) => (b.kind === 'code') - (a.kind === 'code') || (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) || a.id.localeCompare(b.id));
    const focusHit = ranked.filter((n) => focus.has(n.id)).length;
    sectors.push({ id: `repo:${dir}`, name: `${dir}/ 目录`, kind: 'repo_sector', nodeCount: g.nodes.length, issueCount: g.issues.length, healthStatus: healthOf(g.issues.length, g.hot, false, scanBroken),
      globalWeight: totalNodes ? clamp01((g.nodes.length + 5 * g.issues.length + 10 * focusHit) / (totalNodes + 5 * src.issues.length + 1)) : 0,
      entryAnchor: ranked[0]?.id ?? null, sampleNodes: ranked.slice(0, 5).map((n) => n.id), issues: g.issues.slice(0, 20),
      crossSectorLinks: [...g.links].map(([t, c]) => ({ targetSectorId: `repo:${t}`, edgeCount: c })).sort((a, b) => b.edgeCount - a.edgeCount),
      summary: `${dir}/ 含 ${g.nodes.length} 个节点，${g.issues.length} 处视角问题${g.hot ? '，存在高优先级视角冲突' : ''}` });
  }
  const buckets = new Map(); const known = new Set(src.nodes.map((n) => n.id));
  for (const frag of fragmentsOf(messyText)) { const theme = THEMES.find(([, , re]) => re.test(frag)); const key = theme ? theme[0] : 'misc'; if (!buckets.has(key)) buckets.set(key, { name: theme ? theme[1] : '未归类杂项', frags: [] }); buckets.get(key).frags.push(frag); }
  for (const [key, b] of buckets) {
    const files = [...new Set(b.frags.flatMap((f) => (f.match(FILE_RE) ?? []).map(norm)))].filter((f) => known.has(f)); const anchor = files[0] ?? null; const links = new Map();
    for (const f of files) bump(links, `repo:${dirOfNode.get(f)}`);
    sectors.push({ id: `mess:${key}`, name: b.name, kind: 'mess_sector', nodeCount: files.length, issueCount: b.frags.length, healthStatus: healthOf(b.frags.length, false, b.frags.some((f) => SEVERE.test(f))),
      globalWeight: clamp01(b.frags.length / Math.max(1, buckets.size + b.frags.length)), entryAnchor: anchor, sampleNodes: files.slice(0, 5), issues: b.frags.slice(0, 20).map((text) => ({ file: '', line: 0, text, perspective: 'user_text' })),
      crossSectorLinks: [...links].map(([t, c]) => ({ targetSectorId: t, edgeCount: c })), summary: `${b.name}：${b.frags.length} 条问题碎片${anchor ? `，涉及 ${files.length} 个仓内文件` : ''}` });
  }
  const spill = (s) => s.crossSectorLinks.reduce((n, l) => n + l.edgeCount, 0);
  const order = [...sectors].sort((a, b) => HEALTH_RANK[b.healthStatus] - HEALTH_RANK[a.healthStatus] || b.issueCount - a.issueCount || b.globalWeight - a.globalWeight || spill(a) - spill(b) || a.id.localeCompare(b.id));
  const recommendedOrder = order.map((s, i) => ({ rank: i + 1, sectorId: s.id, name: s.name, whyFirst: `${s.healthStatus}，${s.issueCount} 处问题，对外牵连 ${spill(s)} 条边${i === 0 ? '：最急，先手急所' : !src.fallback && totalNodes > 0 && spill(s) <= 3 ? '：牵连小，动它不易连锁' : ''}` }));
  const critical = sectors.filter((s) => s.healthStatus === 'CRITICAL'); const totalIssues = sectors.reduce((n, s) => n + s.issueCount, 0);
  const humanSummary = sectors.length ? `这摊子共分 ${sectors.length} 块，${totalNodes} 个仓内节点、${totalIssues} 处问题，其中 ${critical.length} 块告急。先动「${order[0].name}」（${order[0].healthStatus}），${src.fallback || !totalNodes ? '牵连未量化（仅按文件枚举或无仓内证据），动手前先圈出波及范围' : spill(order[0]) <= 3 ? '它对外牵连很少，不会引发连锁雪崩' : `它对外牵连 ${spill(order[0])} 条边，动之前先圈出波及范围`}。` : '没有读到任何仓库节点或问题文本，无从分格局。请提供 rootDir 或 messyText。';
  const evidenceStatus = disc ? disc.evidenceStatus : 'NOT_SCANNED'; // 0 个文件即证据不足，绝不当低风险
  const summary = evidenceStatus === 'INSUFFICIENT_EVIDENCE' ? `INSUFFICIENT_EVIDENCE：${root} 下没有可扫描文件，无法判断风险高低，不能当作低风险。${humanSummary}` : humanSummary;
  return { ok: true, readOnly: true, evidenceStatus, sectors, sourceErrors: src.errors, globalPicture: { totalSectors: sectors.length, totalNodes, totalIssues, criticalSectors: critical.map((s) => s.id), recommendedOrder, humanSummary: summary, evidenceStatus } };
}

/** 单独深度分析一块局势：现状根因 + 先手急所 + 对全局牵连 + 3–5 步落地清单。 */
export function analyzeSingleSector(opts) {
  const { rootDir, dataDir = null, sectorId, messyText = '', focusFiles = [] } = opts && typeof opts === 'object' ? opts : {};
  const part = partitionMessIntoSectors({ rootDir, dataDir, messyText, focusFiles }); const sector = part.sectors.find((s) => s.id === str(sectorId));
  if (!sector) return { ok: false, error: 'SECTOR_NOT_FOUND', availableSectors: part.sectors.map((s) => ({ id: s.id, name: s.name, healthStatus: s.healthStatus })) };
  const root = rootDir ? path.resolve(str(rootDir)) : null; const issueTexts = sector.issues.map((x) => (x.file ? `${x.file}:${x.line} ${x.text}` : x.text)).slice(0, 8);
  const think = thinkStep({ goal: `理清并收拾「${sector.name}」这块局势`, currentScope: sector.sampleNodes.length ? sector.sampleNodes : [sector.id], affectedTargets: sector.crossSectorLinks.map((l) => l.targetSectorId).slice(0, 5), evidence: issueTexts, risks: issueTexts.slice(0, 3), successMetric: `${sector.id} 的问题数降为 0 且相关测试全绿`, actions: [{ kind: 'read', verify: 'node --test' }] });
  let ripple = null; let holon = null; const errors = [];
  if (root && sector.entryAnchor) {
    try { const r = propagateCausalRipple(root, sector.entryAnchor, { maxHops: 2 }); if (r.ok) ripple = r; } catch (e) { errors.push(`ripple:${e?.message ?? e}`); }
    try { const h = computeHolonEnvelope(root, sector.entryAnchor); if (h.ok) holon = h; } catch (e) { errors.push(`holon:${e?.message ?? e}`); }
  }
  const leaks = (ripple?.dim3?.unshieldedLeaks ?? []).map((n) => n.id); const future = ripple?.dim2?.futureCone ?? []; const detachable = holon ? holon.detachableClosure.cleanlyDetachable : null;
  const target = sector.entryAnchor ?? sector.issues[0]?.file ?? sector.issues[0]?.text?.slice(0, 40) ?? sector.id;
  const test = `node --test ${root ? 'tests/' : ''}`.trim();
  const firstStep = leaks.length ? `先给无测试保护的 ${leaks.slice(0, 3).join(', ')} 补回归测试，再动 ${target}` : sector.issueCount ? `从「${issueTexts[0] ?? target}」入手，先复现再改` : `读 ${target}，确认这块确实无需处理`;
  const actionChecklist = [
    { step: 1, action: `圈定边界：只在 ${sector.sampleNodes.slice(0, 3).join(', ') || sector.id} 内动手`, verify: '改动文件清单不超出该格局节点与其测试' },
    { step: 2, action: `复现并写清根因：${issueTexts[0] ?? '核对这块的当前现状'}`, verify: '能用一条命令或一段日志稳定复现，再贴原文' },
    { step: 3, action: firstStep, verify: leaks.length ? '补的测试在修复前红、修复后绿' : '改前改后各跑一次相关测试对比' }
  ];
  if (sector.crossSectorLinks.length) actionChecklist.push({ step: 4, action: `回看牵连格局：${sector.crossSectorLinks.slice(0, 3).map((l) => l.targetSectorId).join(', ')}`, verify: `${test}（牵连格局的测试仍全绿）` });
  actionChecklist.push({ step: actionChecklist.length + 1, action: '跑门禁并把结果写进黑板', verify: 'node gates/l0_precommit.mjs 退出码为 0' });
  // 思维诊断未放行：不出直接施工清单，前两步强制改为补证据/扩范围，原施工步骤整体后置并标记
  const blockedByThinking = think.verdict === 'BLOCKED_NEED_EXPANSION'; let checklist = actionChecklist;
  if (blockedByThinking) { const missing = think.missing.length ? `缺项：${think.missing.join('、')}` : `未解诊断：${think.diagnosis.diagnostics.slice(0, 3).map((d) => d.code).join('、')}`; checklist = [{ step: 1, action: `先补齐缺失证据（${missing}），贴命令输出或文件原文`, verify: '每条结论都挂得上原文', blockedByThinking: true }, { step: 2, action: `扩大检查范围：${think.expandPlan.slice(0, 3).map((e) => e.expandDirection).join('；') || '覆盖受影响的上下游'}`, verify: '诊断中的未解项数量下降', blockedByThinking: true }, ...actionChecklist.slice(2).map((a, i) => ({ ...a, step: i + 3, deferredUntilThinkingResolved: true }))]; }
  return { ok: true, readOnly: true, sector, sourceErrors: [...part.sourceErrors, ...errors],
    localSituation: { nodes: sector.sampleNodes, nodeCount: sector.nodeCount, issues: sector.issues, thinkingVerdict: think.verdict, narrowedProblem: think.narrowedProblem, diagnostics: think.diagnosis.diagnostics.slice(0, 5).map((d) => ({ code: d.code, name: d.name, nextQuestion: d.nextQuestion })), rootCause: sector.issueCount ? `「${sector.name}」累计 ${sector.issueCount} 处问题，代表：${issueTexts[0]}` : '未发现问题碎片' },
    vitalMove: { target, whyVital: ripple ? `${target} 的未来光锥 ${future.length} 个节点，是这块的汇聚点` : `${target} 是这块里最先暴露问题或连接最多的入口`, firstStep },
    spilloverToGlobal: { linkedSectors: sector.crossSectorLinks, futureRippleCount: future.length, unshieldedLeaks: leaks, cleanlyDetachable: detachable, isolationAdvice: detachable === null ? '入口不在仓内蛛网里，无法量化隔离性，先确定具体文件' : detachable && !leaks.length ? '可干净拆出，单独改动不会外溢' : `需带闭包拆出；${leaks.length ? `先补 ${leaks.length} 处无测试墙的泄漏点` : '闭包较大，分步改'}` },
    blockedByThinking, actionChecklist: checklist };
}

// ── Batch 5D：逆向推意 + 持久化 BDI Residual（跨进程重启恢复）。用户明示意图永远最高优先，Residual 非空绝不 DONE ──
const WORDS = /[\p{L}\p{N}_]{2,}/gu; const FAKE_CLAIM = /done|完成|已修复|全绿|fixed|搞定/i; const STUB = /TODO|FIXME|stub|placeholder|占位|not implemented/i;
const overlap = (a, b) => { const A = new Set(str(a).match(WORDS) ?? []); const B = new Set(str(b).match(WORDS) ?? []); return A.size ? [...A].filter((w) => B.has(w)).length / A.size : 0; };
export function diagnoseMessAndContinue({ rootDir, dataDir, explicitUserIntent, artifacts = [], previousClaims = [], constraints = [], ledgerFile } = {}) {
  const ex = explicitUserIntent && typeof explicitUserIntent === 'object' ? explicitUserIntent : { text: str(explicitUserIntent) };
  const text = str(ex.text ?? ex.goals?.[0]).trim(); const goals = (Array.isArray(ex.goals) && ex.goals.length ? ex.goals : text ? [text] : []).map(str);
  const file = ledgerFile ?? (dataDir ? path.join(dataDir, 'intent_continuity_ledger.json') : null);
  if (!goals.length || !file) return { ok: false, error: !goals.length ? 'NEED_EXPLICIT_INTENT' : 'NEED_LEDGER_LOCATION', status: 'BLOCKED' };
  const prior = readJsonOr(file, null, 'diagnoseMessAndContinue.ledger'); const arts = (Array.isArray(artifacts) ? artifacts : []).filter((a) => a && typeof a === 'object');
  const body = (a) => { if (a.content != null) return str(a.content); try { const root = path.resolve(rootDir ?? '.'); const f = path.resolve(root, str(a.path)); return a.path && f.startsWith(root + path.sep) ? fs.readFileSync(f, 'utf8') : ''; } catch { return ''; } };
  const bodies = arts.map(body); const fingerprint = crypto.createHash('sha256').update(JSON.stringify(arts.map((a, i) => [a.kind, a.path ?? null, bodies[i], a.text ?? null, a.status ?? null]))).digest('hex');
  const dev = []; const add = (type, ref, why) => dev.push({ type, ref, why });
  const failing = arts.filter((a) => a.kind === 'test' && (a.passed === false || (Number.isInteger(a.exitCode) && a.exitCode !== 0))); const openPromises = arts.filter((a) => a.kind === 'promise' && a.status !== 'verified');
  arts.forEach((a, i) => {
    if (a.kind === 'intent_trace' && (a.conflicts === true || overlap(text || goals.join(' '), a.text) < 0.2)) add('DRIFTED', 'HIST:' + i, '历史推测意图与用户明示意图不符：' + str(a.text).slice(0, 60));
    if ((a.kind === 'code' || a.kind === 'diff') && STUB.test(bodies[i])) add('FLATTENED', a.path ?? 'artifact:' + i, '含占位/未实现标记');
    if (a.kind === 'promise' && a.status !== 'verified') add('ABANDONED', str(a.text), '承诺未兑现且无验证证据');
  });
  for (const t of failing) if (t.passedBefore === true) add('REGRESSED', t.name ?? t.path ?? 'test', '此前通过现失败');
  for (const c of previousClaims) { const cl = typeof c === 'string' ? { claim: c } : c ?? {}; if (FAKE_CLAIM.test(str(cl.claim)) && (failing.length || openPromises.length || !cl.evidence)) add('FAKE_DONE', str(cl.claim).slice(0, 60), '声称完成但有失败测试/未兑现承诺/无证据'); }
  const T = takeoverScan({ rootDir, constraints, text, hasFailing: failing.length > 0, base: dev }); // 5E：自动读盘取证 + 4 块接盘
  const verified = arts.filter((a) => a.kind === 'verified' && str(a.evidence).trim()); const resolved = new Set(verified.flatMap((a) => [...(a.resolves ?? []), ...(a.goal ? ['GOAL:' + a.goal] : [])]));
  arts.filter((a) => a.kind === 'promise' && a.status === 'verified').forEach((a) => resolved.add('PROMISE:' + str(a.text)));
  const viol = []; for (const c of constraints) { const k = typeof c === 'string' ? { id: c } : c ?? {}; let re = null; try { re = k.forbid ? new RegExp(k.forbid) : null; } catch { re = null; } if (arts.some((a, i) => (a.violates ?? []).includes(k.id) || (re && re.test(bodies[i])))) viol.push('CONSTRAINT:' + k.id); }
  const current = [...goals.map((g) => 'GOAL:' + g), ...viol, ...openPromises.map((a) => 'PROMISE:' + str(a.text))].filter((r) => !resolved.has(r));
  const recovered = Array.isArray(prior?.residual) ? prior.residual : []; const failedRes = failing.map((t) => 'failed_test:' + str(t.name ?? t.path ?? 'test')); // 当前仍失败的测试无条件入 Residual，不被 verified/resolves 抵消
  const residual = [...new Set([...recovered.filter((r) => !resolved.has(r) && !(rootDir && str(r).startsWith('DEVIATION:'))), ...current, ...failedRes, ...T.residual])];
  const M = createLogicalMind(); hypothesize(M, { id: 'EXPLICIT', prior: 0.95 }); const hist = dev.filter((d) => d.type === 'DRIFTED').map((d) => d.ref); hist.forEach((h) => hypothesize(M, { id: h, prior: 0.3 }));
  const dung = testDung(M, { args: ['EXPLICIT', ...hist], attacks: hist.map((h) => ['EXPLICIT', h]) });
  const rec = reconcileActualToDesired(createDesiredBlueprint({ id: 'bdi', goal: text, entities: goals }), { selfLocation: 'bdi', actualEntities: goals.filter((g) => resolved.has('GOAL:' + g)) });
  const out = { ok: true, status: residual.length || T.deviations.length || failing.length ? 'NEEDS_WORK' : 'DONE', deviations: T.deviations, inferredIntent: T.inferredIntent, recoveryPlan: T.recoveryPlan, evidenceStatus: T.evidenceStatus, residual, recovered, adoptedIntent: { text, goals, source: 'explicitUserIntent' }, rejectedInferences: dung.OUT, distance: rec.D ?? null, fingerprint, ledgerFile: file };
  writeJsonAtomic(file, { version: 1, updatedAt: new Date().toISOString(), explicitUserIntent: { text, goals }, supersededIntent: prior?.explicitUserIntent && prior.explicitUserIntent.text !== text ? prior.explicitUserIntent : prior?.supersededIntent ?? null, bdi: { beliefs: fingerprint, desires: goals, intentions: current }, residual, claims: [...(prior?.claims ?? []), ...previousClaims], deviations: T.deviations });
  return out;
}
