// tools/onboard_legacy.mjs — 陌生屎山一键空降自主探路器（零外部依赖 · <=160 行；融合 repo_map 外部 5 维立体认知（枢纽/路由/持久化/Git 热点与共改）；新增三态分拣 triBucket：现状 / 教训 / 经验）
// 流程：probeUnknownRepo 物理探针 → 入口/测试/高风险项长成初始 scene_world（每节点 rawRefs 是真实文件路径）→ 按认知水位出人话地形简报。
// 只读扫描目标仓库；只有给了 outScenePath 才写一个文件（原子落盘），且从不写进目标仓库以外的任何地方。
// CLI：node tools/onboard_legacy.mjs --repo <dir> [--level L0|L1|L2|L3] [--out <scene_world.json>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { probeUnknownRepo } from '../core/portable_sync.mjs';
import { createSceneWorld, growSceneNode, compressSceneNode, observeSelf, saveSceneWorld } from '../core/scene_world_kernel.mjs';
import { translateForLevel } from '../core/epistemic_translator.mjs';
import { buildRepoMap } from '../core/repo_map.mjs';
import { noteFault } from '../core/safe_io.mjs';

const HERE = fileURLToPath(import.meta.url);
const safeId = (s) => String(s).replace(/[^\w.:/-]/g, '_');

/** 由探针结果列出高风险项：每条 { id, text, evidence }，evidence 指向真实路径 */
function findRisks(probe) {
  const risks = [];
  if (!probe.hasPackageJson) risks.push({ id: 'risk:no_package_json', text: '没有 package.json：依赖和启动方式无从核对，先别猜着跑。', evidence: path.join(probe.rootDir, 'package.json') });
  if (probe.missingNodeModules === true) risks.push({ id: 'risk:missing_node_modules', text: '存在依赖但未安装 node_modules，直接运行可能报 MODULE_NOT_FOUND：先补环境（npm install）再动手。', evidence: path.join(probe.rootDir, 'node_modules') });
  if (!probe.testFiles.length) risks.push({ id: 'risk:no_tests', text: '没有任何测试：改动没有安全网，动手前先补一个冒烟测试。', evidence: probe.rootDir });
  if (!probe.entryCandidates.length) risks.push({ id: 'risk:no_entry', text: '找不到入口脚本：不知道程序从哪里启动。', evidence: probe.rootDir });
  const ghost = probe.entryCandidates.filter((e) => !fs.existsSync(path.join(probe.rootDir, e)));
  for (const e of ghost) risks.push({ id: `risk:ghost_entry:${safeId(e)}`, text: `声明的入口 ${e} 在磁盘上不存在：配置和代码已经脱节。`, evidence: path.join(probe.rootDir, e) });
  return risks;
}

/** 把探针结果长成场景树：repo(3) → 入口 / 测试 / 风险（2），rawRefs 全是真实路径 */
function growWorld(probe, risks) {
  const w = createSceneWorld();
  const must = (r) => { if (!r.ok) throw new Error(`ONBOARD_GROW_${r.error}`); };
  must(growSceneNode(w, { id: 'repo', scale: 3, label: path.basename(probe.rootDir), rawRefs: [{ file: probe.rootDir, topDirs: probe.topDirs, dependencies: probe.dependencies }] }));
  probe.entryCandidates.forEach((e, i) => must(growSceneNode(w, { id: `entry:${i}:${safeId(e)}`, parentId: 'repo', scale: 2, label: `入口 ${e}`, rawRefs: [{ file: path.join(probe.rootDir, e), exists: fs.existsSync(path.join(probe.rootDir, e)) }], blanket: { outputs: ['ext:process'] } })));
  probe.testFiles.forEach((t, i) => must(growSceneNode(w, { id: `test:${i}:${safeId(t)}`, parentId: 'repo', scale: 2, label: `测试 ${t}`, rawRefs: [{ file: path.join(probe.rootDir, t) }] })));
  for (const r of risks) must(growSceneNode(w, { id: r.id, parentId: 'repo', scale: 2, label: r.text, rawRefs: [{ file: r.evidence, why: r.text }] }));
  compressSceneNode(w, 'repo', `${probe.entryCandidates.length} 入口 / ${probe.testFiles.length} 测试 / ${risks.length} 风险`); // 摘要不比原文小会被拒收，拒收不影响结果
  return w;
}

const SRC_RE = /\.(mjs|cjs|js|jsx|ts|tsx)$/;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage']);
const MARK_RE = /\b(FIXME|HACK|XXX|WORKAROUND)\b/;
const IMPORT_RE = /(?:from\s*|import\s*\(?\s*|require\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;

/** 只读收集前 limit 个源码文件（字典序深度优先，跳过依赖/构建目录）；读不了的目录记进 unreadable，不吞 */
function collectSources(root, limit, unreadable) {
  const out = [];
  const walk = (d, depth) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)); } catch (e) { unreadable.push({ file: d, why: String(e?.code ?? e?.message ?? e) }); return; }
    for (const e of ents) {
      if (out.length >= limit) return;
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && depth < 6) walk(f, depth + 1); } else if (e.isFile() && SRC_RE.test(e.name)) out.push(f);
    }
  };
  walk(root, 0);
  return out;
}

/** 三态分拣：现状（客观盘点）/ 教训（风险 + 源码里真实的 FIXME 类标记）/ 经验（被 >=2 个文件相对 import 的公共模块 + 现成测试样板） */
function triageThreeBuckets(probe, risks, dir) {
  const rel = (f) => path.relative(dir, f).split(path.sep).join('/');
  const unreadable = [];
  const files = collectSources(dir, 40, unreadable);
  const fileSet = new Set(files);
  const marks = [];
  const importers = new Map();
  for (const f of files) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch (e) { unreadable.push({ file: f, why: String(e?.code ?? e?.message ?? e) }); continue; }
    text.split(/\r?\n/).forEach((ln, i) => { const m = MARK_RE.exec(ln); if (m) marks.push({ kind: m[1], file: rel(f), line: i + 1, text: ln.trim().slice(0, 160) }); });
    for (const m of text.matchAll(IMPORT_RE)) {
      const base = path.resolve(path.dirname(f), m[1]);
      const hit = [base, ...['.mjs', '.js', '.cjs', '.ts', '/index.mjs', '/index.js'].map((x) => base + x)].find((c) => fileSet.has(c) && c !== f);
      if (hit) { if (!importers.has(hit)) importers.set(hit, new Set()); importers.get(hit).add(f); }
    }
  }
  const lessons = [
    ...risks.slice(0, 6).map((r) => ({ kind: 'RISK', file: rel(r.evidence) || '.', line: 0, text: r.text })),
    ...marks,
    ...unreadable.map((u) => ({ kind: 'UNREADABLE', file: rel(u.file) || '.', line: 0, text: `读不了：${u.why}` })),
  ].slice(0, 12);
  const shared = [...importers].filter(([, s]) => s.size >= 2).sort((a, b) => b[1].size - a[1].size || (a[0] < b[0] ? -1 : 1)).slice(0, 7)
    .map(([f, s]) => ({ kind: 'PUBLIC_MODULE', file: rel(f), reuseCount: s.size, note: `被 ${s.size} 个文件 import，改它会波及所有调用方` }));
  const tpl = probe.testFiles.slice(0, 3).map((t) => ({ kind: 'TEST_TEMPLATE', file: t, reuseCount: 0, note: '现成测试样板：新测试照抄它的写法' }));
  return { currentState: { entries: probe.entryCandidates, tests: probe.testFiles, topDirs: probe.topDirs, depCount: probe.dependencies.length }, lessons, experiences: [...shared, ...tpl].slice(0, 10) };
}

export function onboardLegacyRepo(repoDir, { outScenePath, level = 'L1' } = {}) {
  const dir = path.resolve(String(repoDir ?? ''));
  let st = null;
  try { st = fs.statSync(dir); } catch (e) { noteFault('onboard_legacy.1', e, null); /* 下面统一报 REPO_NOT_FOUND */ }
  if (!st?.isDirectory()) return { ok: false, error: 'REPO_NOT_FOUND', repoDir: dir };
  const probe = probeUnknownRepo(dir);
  const risks = findRisks(probe);
  const world = growWorld(probe, risks);
  const self = observeSelf(world);
  const pitfalls = risks.map((r) => r.text);
  const rawRefs = Object.values(world.nodes).flatMap((n) => n.rawRefs);
  const briefing = translateForLevel({
    goal: `摸清陌生仓库 ${path.basename(dir)} 的地形`,
    why: '没人交接的老代码，先找到入口、测试和雷区，再动手才不会越改越乱',
    result: `找到 ${probe.entryCandidates.length} 个入口、${probe.testFiles.length} 个测试文件、${probe.topDirs.length} 个顶层目录`,
    risk: pitfalls.length ? pitfalls.join(' ') : '探针没发现明显雷区，但这不等于安全',
    analogy: '刚搬进一间没人交接的老房子：先找总闸和大门，再看有没有消防检查记录',
    tradeoffs: { P: '只读扫描', C: '只看文件名与 package.json', O: '不执行目标代码', L: '最多 3 层测试目录', I: pitfalls.length ? '高' : '中' },
    constraints: ['只读目标仓库', '不执行任何脚本', '扫描上限 300 个测试文件'],
    rawRefs, source: probe.rootDir, data: { probe, risks },
  }, level);
  if (!briefing.ok) return { ok: false, error: briefing.error };
  const tb = triageThreeBuckets(probe, risks, dir);
  const map = buildRepoMap(dir); // 外部 5 维立体认知：枢纽/路由/持久化/Git 信号/功能地图
  const g = map.gitSignals;
  const gitLessons = [...g.hotspots.slice(0, 2).map((h) => ({ kind: 'GIT_HOTSPOT', file: h.file, line: 0, text: `高频返工热点：最近 ${h.changes} 次提交都改过它，动之前先看清上下文` })),
    ...g.coChangePairs.slice(0, 2).map((p) => ({ kind: 'CO_CHANGE', file: p.files[0], line: 0, text: `隐性共改：${p.pair} 一起改了 ${p.count} 次，改一个要同步查另一个` }))];
  const hubExp = map.hubs.filter((h) => h.importedBy >= 2).slice(0, 4).map((h) => ({ kind: 'HUB_MODULE', file: h.file, reuseCount: h.importedBy, note: `核心枢纽（枢纽分 ${h.centrality}）：${h.importedBy} 个文件依赖它` }));
  const triBucket = { currentState: tb.currentState, lessons: [...tb.lessons.slice(0, 9), ...gitLessons].slice(0, 12), experiences: [...tb.experiences, ...hubExp].slice(0, 10) };
  const externalCognition = { hubs: map.hubs, routes: map.routes, persistence: map.persistence, gitSignals: g, featureMap: map.featureMap };
  briefing.pitfalls = pitfalls; // 避坑清单与水位无关：L0 也要看到，不能被降解吞掉
  briefing.triBucket = { currentState: triBucket.currentState, lessonCount: triBucket.lessons.length, experienceCount: triBucket.experiences.length, topLesson: triBucket.lessons[0]?.text ?? '' };
  const savedTo = outScenePath ? saveSceneWorld(outScenePath, world).file : null;
  return { ok: true, probe, sceneSummary: { totalNodes: self.totalNodes, maxDepth: self.maxDepth, observeOk: self.ok, nodeIds: Object.keys(world.nodes), rootSummary: world.nodes.repo.summary }, briefing, triBucket, externalCognition, savedTo };
}

if (process.argv[1] && path.resolve(process.argv[1]) === HERE) {
  const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  const repo = arg('--repo');
  if (!repo) { process.stderr.write('用法: node tools/onboard_legacy.mjs --repo <dir> [--level L0|L1|L2|L3] [--out <scene_world.json>]\n'); process.exit(2); }
  const r = onboardLegacyRepo(repo, { outScenePath: arg('--out'), level: arg('--level') ?? 'L1' });
  process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  process.exit(r.ok ? 0 : 1);
}
