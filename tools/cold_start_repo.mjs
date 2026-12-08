// tools/cold_start_repo.mjs — 单一入口陌生仓冷启动闭环：探路 → 原石封存 → 血统防火墙 → 活世界模型 → 小白首诊摘要（只读目标仓库，只写 outDataDir）
// 用法: node tools/cold_start_repo.mjs --repo <dir> --out <dataDir>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { onboardLegacyRepo } from './onboard_legacy.mjs';
import { buildRepoMap } from '../core/repo_map.mjs';
import { captureRawSpans, loadExtractorStore, saveExtractorStore } from '../core/lossless_extractor.mjs';
import { createRefineryStore, refineExternalItem, saveRefineryStore } from '../core/epistemic_refinery.mjs';
import { loadWorldAtlas, elaborateExternalIntoAtlas, tickAtlas, saveWorldAtlas } from '../core/living_world_atlas.mjs';

const HERE = fileURLToPath(import.meta.url);
const slug = (s) => String(s).replace(/[^\w\u4e00-\u9fff./-]+/g, '_').slice(0, 60);

export function coldStartRepoToWorld({ repoDir, outDataDir } = {}) {
  if (!repoDir || !outDataDir) return { ok: false, error: 'MISSING_REPO_OR_OUT_DIR' };
  const repo = path.resolve(String(repoDir)); const out = path.resolve(String(outDataDir));
  // Step 1：探路 + 外部 5 维图谱（多语言 / Monorepo / 路由 / 枢纽 / 孤儿 / FIXME 雷区）
  const onboard = onboardLegacyRepo(repo);
  if (!onboard.ok) return { ok: false, error: onboard.error ?? 'ONBOARD_FAILED', repoDir: repo };
  const map = buildRepoMap(repo);
  const name = path.basename(repo); const domain = `repo:${name}`;
  const tests = onboard.probe.testFiles ?? [];
  const lessons = onboard.triBucket.lessons ?? [];
  const facts = [
    { id: 'repo_overview', text: `仓库 ${name} 共 ${map.totalFound} 个源文件，入口候选 ${onboard.probe.entryCandidates.length} 个，测试文件 ${tests.length} 个`, tags: ['overview'] },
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
  // Step 4：长进活世界模型；缺测试 / 缺路由 / 缺持久化等盲区 = 无 ref 的 isSorry 洞，自动进觅食队列
  const atlasFile = path.join(out, 'world_atlas.json');
  const atlas = loadWorldAtlas(atlasFile);
  const claims = verified.map((v) => ({ id: v.id, label: v.text.slice(0, 80), post: [v.text], tags: v.tags, ref: v.ref, sourceTier: 'physical_test', extendability: 0.5 }));
  const blind = [];
  if (!tests.length) blind.push({ id: 'blind:no_tests', label: '没有任何测试：改动后无法自动验证', tags: ['test', 'blind'], extendability: 0.9 });
  if (!map.routes.length) blind.push({ id: 'blind:no_routes', label: '没扫到任何接口路由：入口形态未知', tags: ['route', 'blind'], extendability: 0.6 });
  if (!map.persistence.length) blind.push({ id: 'blind:no_persistence', label: '没扫到数据落盘点：状态存在哪里未知', tags: ['persistence', 'blind'], extendability: 0.6 });
  const el = elaborateExternalIntoAtlas(atlas, domain, [...claims, ...blind], { worldType: 'structural_topo' });
  if (!el.ok) return { ok: false, error: el.error, repoDir: repo };
  const tick = tickAtlas(atlas);
  saveWorldAtlas(atlasFile, atlas);
  const atlasNodes = Object.values(atlas.worlds).reduce((n, w) => n + Object.keys(w.nodes).length, 0);
  const sorryHolesCount = (atlas.sorryHoles ?? []).length;
  // Step 5：小白一眼看懂的首诊摘要
  const risky = lessons.filter((l) => /FIXME|TODO|HACK|XXX|RISK/i.test(String(l.kind))).slice(0, 3).map((l) => `${l.file}${l.line ? `:${l.line}` : ''}`);
  const plainSummary = [`【首诊】${name} 共 ${map.totalFound} 个文件，扫到 ${map.routes.length} 个接口、${map.orphans.length} 个没人引用的孤儿文件。`,
    tests.length ? `已有 ${tests.length} 个测试文件。` : '没有找到任何测试：现在改代码没有安全网，建议先补测试。',
    risky.length ? `雷区标记：${risky.join('、')}，动手前先看。` : '没扫到 FIXME/TODO 雷区标记，但这不等于安全。',
    `已把 ${verified.length} 条核实过的事实写进世界模型，另有 ${sorryHolesCount} 个盲区待补（见 ${path.basename(atlasFile)} 的觅食队列，共 ${tick.foragingCount ?? 0} 项）。`].join('\n');
  return { ok: true, repoDir: repo, outDataDir: out, totalFiles: map.totalFound, routesCount: map.routes.length, orphansCount: map.orphans.length, atlasNodes, sorryHolesCount, plainSummary };
}

if (process.argv[1] && path.resolve(process.argv[1]) === HERE) {
  const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  if (!arg('--repo') || !arg('--out')) { process.stderr.write('用法: node tools/cold_start_repo.mjs --repo <dir> --out <dataDir>\n'); process.exit(2); }
  const r = coldStartRepoToWorld({ repoDir: arg('--repo'), outDataDir: arg('--out') });
  process.stdout.write(`${r.ok ? r.plainSummary : JSON.stringify(r)}\n`);
  process.exit(r.ok ? 0 : 1);
}
