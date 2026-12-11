// tools/cold_start_repo.mjs — 单一入口陌生仓冷启动闭环：探路 → 多模态分拣 → 原石封存 → 血统防火墙 → 活世界模型 → 立体首诊（只读目标仓库，只写 outDataDir）
// 用法: node tools/cold_start_repo.mjs --repo <dir> --out <dataDir>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { onboardLegacyRepo } from './onboard_legacy.mjs';
import { buildRepoMap } from '../core/repo_map.mjs';
import { captureRawSpans, loadExtractorStore, saveExtractorStore } from '../core/lossless_extractor.mjs';
import { createRefineryStore, refineExternalItem, saveRefineryStore } from '../core/epistemic_refinery.mjs';
import { loadWorldAtlas, elaborateExternalIntoAtlas, tickAtlas, saveWorldAtlas } from '../core/living_world_atlas.mjs';
import { evaluateStereoWorldAnchor } from '../core/field_to_chain_bridge.mjs';
import { createDesiredBlueprint, reconcileActualToDesired } from '../core/blueprint_reconciler.mjs';
import { createPhysicsWorld, upsertWorldEntity, observeMembranePut, compressWorldSeed } from '../core/unified_physics_world.mjs';
import { noteFault } from '../core/safe_io.mjs';
const HERE = fileURLToPath(import.meta.url);
const coldBlueprintStatus = (repo, mc, nTests) => reconcileActualToDesired(createDesiredBlueprint({ id: 'standard_field', entities: ['code', 'docs', 'config', 'tests'].map((id) => ({ id, kind: 'slot', targetLod: 1 })) }), { selfLocation: repo, actualEntities: [mc.code > 0 && 'code', mc.docsAndChats > 0 && 'docs', mc.configsAndData > 0 && 'config', nTests > 0 && 'tests', mc.mediaAssets > 0 && 'media'].filter(Boolean).map((id) => ({ id, lod: 1 })) }); // 标准场地白模：缺槽=空腔，白模外媒体=孤儿
/** 冷启动物理种子：白模距离 D 作为空间膜实测喂观测器，浓缩成最小充分种子（纯内存） */
const coldPhysicsSeed = (repo, bp) => { const w = createPhysicsWorld({ id: 'cold_start', selfLocation: repo, capabilities: ['read'] }); upsertWorldEntity(w, { id: 'repo', kind: 'repo', affordances: ['read'], reqRef: 'standard_field' }); if (bp?.ok) observeMembranePut(w, { entityId: 'repo', membrane: 'spatial', observed: bp.D, indepEvidenceCount: bp.counts.converged }); return compressWorldSeed(w, { focusEntityId: 'repo' }); };
const slug = (s) => String(s).replace(/[^\w\u4e00-\u9fff./-]+/g, '_').slice(0, 60);
// 4 类模态 → 世界模型分类（代码=结构拓扑 / 文档聊天=社会认知 / 媒体资产=物理因果 / 配置数据=规范边界）
const MODAL_EXT = { code: '.js .mjs .ts .tsx .jsx .py .go .rs .java .c .cpp', docsAndChats: '.md .txt .jsonl .chat .log',
  mediaAssets: '.png .jpg .jpeg .webp .gif .svg .mp3 .wav .mp4 .glb .fbx', configsAndData: '.json .yaml .yml .toml .env.example .sql .csv' };
const MODAL_WORLD = { code: 'structural_topo', docsAndChats: 'social_epistemic', mediaAssets: 'physical_causal', configsAndData: 'normative_boundary' };
const KIND_OF = new Map(Object.entries(MODAL_EXT).flatMap(([k, v]) => v.split(' ').map((e) => [e, k])));
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '__pycache__', '.venv', 'venv']);
const MANIFEST_RE = /manifest|credit|attribution|reference|licen[cs]e|asset[-_]?(list|index)/i;
const ANCHORS = [
  { id: 'topology', pillar: 'TopologyPillar', domain: 'structural_topo', keywords: ['code', 'route', 'orphan', 'hub'], invariants: ['entry_reachable', 'no_dead_code'] },
  { id: 'runtime_risk', pillar: 'RuntimeRiskPillar', domain: 'physical_causal', keywords: ['fixme', 'todo', 'risk', 'test'], invariants: ['has_safety_net', 'no_unmarked_hotspot'] },
  { id: 'multimodal', pillar: 'MultimodalPillar', domain: 'normative_boundary', keywords: ['media', 'docs', 'config', 'manifest'], invariants: ['assets_have_manifest', 'config_has_tests'] },
];
/** 轻量多模态分拣：只读路径/扩展名/大小（不读文件内容），跳过依赖与构建目录，毫秒级 */
export function scanMultimodalWorkspace(repoDir) {
  const root = path.resolve(String(repoDir)); const files = { code: [], docsAndChats: [], mediaAssets: [], configsAndData: [] }; let seen = 0;
  const walk = (dir, depth) => {
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)); } catch { return; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < 8 && !SKIP_DIRS.has(e.name)) walk(full, depth + 1); continue; }
      const lower = e.name.toLowerCase(); const kind = KIND_OF.get(lower.endsWith('.env.example') ? '.env.example' : path.extname(lower));
      if (!e.isFile() || !kind || seen >= 20000) continue;
      let size = 0; try { size = fs.statSync(full).size; } catch (e) { noteFault('cold_start_repo.1', e, null); /* 读不到大小按 0 计，不影响分类 */ }
      seen += 1; files[kind].push({ rel: path.relative(root, full).split(path.sep).join('/'), size });
    }
  };
  walk(root, 0);
  const counts = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.length]));
  const bytes = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.reduce((n, f) => n + f.size, 0)]));
  return { counts, bytes, files, worldTypes: { ...MODAL_WORLD } };
}

export function coldStartRepoToWorld({ repoDir, outDataDir } = {}) {
  if (!repoDir || !outDataDir) return { ok: false, error: 'MISSING_REPO_OR_OUT_DIR' };
  const repo = path.resolve(String(repoDir)); const out = path.resolve(String(outDataDir));
  // Step 1：探路 + 外部 5 维图谱（多语言 / Monorepo / 路由 / 枢纽 / 孤儿 / FIXME 雷区）+ 多模态分拣
  const onboard = onboardLegacyRepo(repo);
  if (!onboard.ok) return { ok: false, error: onboard.error ?? 'ONBOARD_FAILED', repoDir: repo };
  const map = buildRepoMap(repo);
  const name = path.basename(repo); const domain = `repo:${name}`;
  const tests = onboard.probe.testFiles ?? [];
  const lessons = onboard.triBucket.lessons ?? [];
  const mm = scanMultimodalWorkspace(repo); const mc = mm.counts;
  const hasManifest = [...mm.files.docsAndChats, ...mm.files.configsAndData].some((f) => MANIFEST_RE.test(path.basename(f.rel)));
  const facts = [
    { id: 'repo_overview', text: `仓库 ${name} 共 ${map.totalFound} 个源文件，入口候选 ${onboard.probe.entryCandidates.length} 个，测试文件 ${tests.length} 个`, tags: ['overview'] },
    ...Object.keys(MODAL_WORLD).filter((k) => mc[k] > 0).map((k) => ({ id: `modal:${k}`, worldType: MODAL_WORLD[k], tags: ['multimodal', k],
      text: `多模态资产 ${k}：${mc[k]} 个，约 ${Math.ceil(mm.bytes[k] / 1024)}KB，样例 ${mm.files[k].slice(0, 3).map((f) => f.rel).join('、')}` })),
    ...map.routes.slice(0, 10).map((r) => ({ id: `route:${slug(r.route)}@${slug(r.file)}`, text: `接口 ${r.route} 定义在 ${r.file}`, tags: ['route'] })),
    ...map.orphans.slice(0, 10).map((f) => ({ id: `orphan:${slug(f)}`, text: `孤儿文件 ${f}：没有任何文件引用它，可能是死代码`, tags: ['orphan'] })),
    ...map.hubs.slice(0, 4).map((h) => ({ id: `hub:${slug(h.file)}`, text: `枢纽 ${h.file} 被 ${h.importedBy} 个文件依赖，改它会波及调用方`, tags: ['hub'] })),
    ...lessons.slice(0, 10).map((l, i) => ({ id: `lesson:${l.kind}:${slug(l.file)}:${l.line || i}`, text: `${l.kind} ${l.file}${l.line ? `:${l.line}` : ''} ${l.text}`, tags: ['risk', String(l.kind).toLowerCase()] })),
  ];
  // Step 2：0 字节原石封存（lossless_lessons.json，原子落盘）
  const lossFile = path.join(out, 'lossless_lessons.json');
  const ext = loadExtractorStore(lossFile);
  const sourceRef = `cold_start:${name}`;
  const cap = captureRawSpans(ext, facts.map((f) => f.text).join('\n'), { origin: 'physical_test', sourceRef, domain, maxLinesPerSpan: 12 });
  if (!cap.ok) return { ok: false, error: cap.error, repoDir: repo };
  saveExtractorStore(lossFile, ext);
  // Step 3：血统防火墙 + 大包五查（只放行有一手物理证据的事实）
  const refStore = createRefineryStore(); const verified = [];
  facts.forEach((f, i) => {
    const spanId = cap.spanIds[Math.min(cap.spanIds.length - 1, Math.floor(i / 12))];
    const r = refineExternalItem(refStore, { origin: 'physical_test', sourceId: `${sourceRef}#${f.id}`, sourceRef: `${sourceRef}#${spanId}`, claim: f.text, topicKey: f.id,
      boundary: `仅限 ${name} 本次只读扫描时刻的磁盘状态`, when: '冷启动扫描', action: '静态读取', result: f.text, level: 'mid' });
    if (r.ok) verified.push({ ...f, ref: `${sourceRef}#${spanId}`, confidence: r.confidence });
  });
  saveRefineryStore(path.join(out, 'refinery_store.json'), refStore);
  // Step 4：长进活世界模型；缺测试 / 缺路由 / 缺持久化 / 媒体无清单 等盲区 = 无 ref 的 isSorry 洞，自动进觅食队列
  const atlasFile = path.join(out, 'world_atlas.json');
  const atlas = loadWorldAtlas(atlasFile);
  const claims = verified.map((v) => ({ id: v.id, label: v.text.slice(0, 80), post: [v.text], tags: v.tags, ref: v.ref, sourceTier: 'physical_test', extendability: 0.5, worldType: v.worldType }));
  const blind = [];
  if (!tests.length) blind.push({ id: 'blind:no_tests', label: '没有任何测试：改动后无法自动验证', tags: ['test', 'blind'], extendability: 0.9 });
  if (!map.routes.length) blind.push({ id: 'blind:no_routes', label: '没扫到任何接口路由：入口形态未知', tags: ['route', 'blind'], extendability: 0.6 });
  if (!map.persistence.length) blind.push({ id: 'blind:no_persistence', label: '没扫到数据落盘点：状态存在哪里未知', tags: ['persistence', 'blind'], extendability: 0.6 });
  if (mc.mediaAssets > 0 && !hasManifest) blind.push({ id: 'blind:media_no_manifest', label: `有 ${mc.mediaAssets} 个美术/媒体资产但没有引用清单：来源、授权、被谁使用未知`, tags: ['media', 'blind'], extendability: 0.8, worldType: 'physical_causal' });
  if (mc.code + mc.configsAndData > 0 && !tests.length) blind.push({ id: 'blind:config_code_no_tests', label: '有配置/代码但缺测试：配置改动无法被验证', tags: ['config', 'test', 'blind'], extendability: 0.85, worldType: 'normative_boundary' });
  const el = elaborateExternalIntoAtlas(atlas, domain, [...claims, ...blind], { worldType: 'structural_topo' });
  if (!el.ok) return { ok: false, error: el.error, repoDir: repo };
  const tick = tickAtlas(atlas);
  saveWorldAtlas(atlasFile, atlas);
  const atlasNodes = Object.values(atlas.worlds).reduce((n, w) => n + Object.keys(w.nodes).length, 0);
  const sorryHolesCount = (atlas.sorryHoles ?? []).length;
  // Step 5：立体首诊（工程拓扑 / 运行风险 / 多模态资产 三根锚柱同时对应）+ 小白摘要
  const risky = lessons.filter((l) => /FIXME|TODO|HACK|XXX|RISK/i.test(String(l.kind))).slice(0, 3).map((l) => `${l.file}${l.line ? `:${l.line}` : ''}`);
  const scene = [mc.code && 'code', mc.mediaAssets && 'media', mc.docsAndChats && 'docs', mc.configsAndData && 'config', map.routes.length && 'route', map.orphans.length && 'orphan', map.hubs.length && 'hub', hasManifest && 'manifest', tests.length && 'test'].filter(Boolean).join(' ');
  const clues = [...lessons.slice(0, 5).map((l) => `${l.kind} ${l.file}`), ...(mc.mediaAssets && !hasManifest ? ['media without manifest'] : []), ...(tests.length ? [] : ['no test safety net'])];
  const st = evaluateStereoWorldAnchor({ scene, clues, anchors: ANCHORS, methods: [{ name: 'static_scan', result: 'pass' }, { name: 'test_probe', result: tests.length ? 'pass' : 'fail' }] });
  const stereoSummary = { verdict: st.triangulation.verdict, correspondences: st.correspondences, hiddenRisks: st.abductiveInferences.flatMap((a) => a.hiddenRisks), triangulation: st.triangulation };
  const plainSummary = [`【首诊】${name} 共 ${map.totalFound} 个文件，扫到 ${map.routes.length} 个接口、${map.orphans.length} 个没人引用的孤儿文件。`,
    `多模态分拣：代码 ${mc.code}、文档/聊天 ${mc.docsAndChats}、媒体资产 ${mc.mediaAssets}、配置/数据 ${mc.configsAndData}；立体首诊结论 ${stereoSummary.verdict}，隐性风险 ${stereoSummary.hiddenRisks.length} 条。`,
    tests.length ? `已有 ${tests.length} 个测试文件。` : '没有找到任何测试：现在改代码没有安全网，建议先补测试。',
    risky.length ? `雷区标记：${risky.join('、')}，动手前先看。` : '没扫到 FIXME/TODO 雷区标记，但这不等于安全。',
    `已把 ${verified.length} 条核实过的事实写进世界模型，另有 ${sorryHolesCount} 个盲区待补（见 ${path.basename(atlasFile)} 的觅食队列，共 ${tick.foragingCount ?? 0} 项）。`].join('\n');
  return { ok: true, repoDir: repo, outDataDir: out, totalFiles: map.totalFound, routesCount: map.routes.length, orphansCount: map.orphans.length, atlasNodes, sorryHolesCount, multimodalCounts: mc, stereoSummary, blueprintStatus: coldBlueprintStatus(repo, mc, tests.length), physicsSeed: coldPhysicsSeed(repo, coldBlueprintStatus(repo, mc, tests.length)), plainSummary };
}
if (process.argv[1] && path.resolve(process.argv[1]) === HERE) {
  const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  if (!arg('--repo') || !arg('--out')) { process.stderr.write('用法: node tools/cold_start_repo.mjs --repo <dir> --out <dataDir>\n'); process.exit(2); }
  const r = coldStartRepoToWorld({ repoDir: arg('--repo'), outDataDir: arg('--out') });
  process.stdout.write(`${r.ok ? r.plainSummary : JSON.stringify(r)}\n`);
  process.exit(r.ok ? 0 : 1);
}
