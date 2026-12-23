// runtime/impact_locator.mjs - Frontline Engineer Global+Local Blast-Radius & Root-Cause Locator.
// Given a symptom, file path, symbol name, or error keyword, builds a real bidirectional dependency
// neighborhood from disk (zero guessing, zero LLM calls):
//   - Direct matches (where the symbol/file actually lives + exact line numbers)
//   - Upstream callers (who imports/calls it -> what breaks if you change its contract)
//   - Downstream callees (what it depends on -> where the root cause can hide)
//   - Coupled tests (exact test files that exercise this slice -> what MUST be re-run)
//   - Minimal surgical checklist (global guard -> local edit -> targeted verify)
// Zero external dependencies; strict <= 180L, <= 140 cols, no raw newline split, no empty catch.

import fs from 'node:fs';
import path from 'node:path';

const PROD_DIRS = ['kernel', 'dims', 'runtime', 'adapters'];
const TEST_DIRS = ['tests', 'gates'];

function walkMjs(rootDir, subDirs) {
  const out = [];
  for (const dir of subDirs) {
    const abs = path.join(rootDir, dir);
    if (!fs.existsSync(abs)) continue;
    const walk = (d) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (ent.name.endsWith('.mjs')) {
          out.push(path.relative(rootDir, full).replace(/\\/g, '/'));
        }
      }
    };
    walk(abs);
  }
  return out;
}

function buildImportGraph(repoRoot) {
  const prodFiles = walkMjs(repoRoot, PROD_DIRS);
  const testFiles = walkMjs(repoRoot, TEST_DIRS);
  const allFiles = [...prodFiles, ...testFiles];
  const fileSet = new Set(allFiles);
  const importsOf = new Map();
  const callersOf = new Map();
  const contents = new Map();

  for (const rel of allFiles) {
    importsOf.set(rel, []);
    callersOf.set(rel, []);
  }
  for (const rel of allFiles) {
    const abs = path.join(repoRoot, rel);
    let src = '';
    try { src = fs.readFileSync(abs, 'utf8'); } catch { src = ''; }
    contents.set(rel, src);
    const specs = [...src.matchAll(/from\s+['"](\.[^'"]+)['"]/g)].map((m) => m[1]);
    for (const spec of specs) {
      const target = path.relative(repoRoot, path.resolve(path.dirname(abs), spec)).replace(/\\/g, '/');
      if (fileSet.has(target)) {
        importsOf.get(rel).push(target);
        callersOf.get(target).push(rel);
      }
    }
  }
  return { prodFiles, testFiles, allFiles, importsOf, callersOf, contents };
}

function collectHops(startSet, adjMap, maxDepth = 2) {
  const visited = new Set(startSet);
  const out = [];
  let frontier = [...startSet];
  for (let depth = 1; depth <= maxDepth; depth += 1) {
    const next = [];
    for (const node of frontier) {
      for (const nb of (adjMap.get(node) || [])) {
        if (visited.has(nb)) continue;
        visited.add(nb);
        out.push({ rel: nb, hop: depth });
        next.push(nb);
      }
    }
    frontier = next;
  }
  return out;
}

function findLineHits(src, token) {
  if (!token) return [];
  const lower = token.toLowerCase();
  const lines = src.split(/\r?\n/);
  const hits = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].toLowerCase().includes(lower)) {
      hits.push({ line: i + 1, snippet: lines[i].trim().slice(0, 120) });
      if (hits.length >= 3) break;
    }
  }
  return hits;
}

// Compute an exact frontline-engineer edit plan: pinpoint target + blast radius + linked tests.
export function locateImpactAndRootCause(repoRoot, { target = '', maxHops = 2 } = {}) {
  const raw = String(target || '').trim();
  if (!raw) return { ok: false, code: 'EMPTY_TARGET' };

  const graph = buildImportGraph(repoRoot);
  const norm = raw.replace(/\\/g, '/').toLowerCase();
  const baseName = path.basename(norm);
  const isPathLike = norm.includes('/') || norm.endsWith('.mjs');

  const directMatches = [];
  for (const rel of graph.allFiles) {
    const rl = rel.toLowerCase();
    const src = graph.contents.get(rel) || '';
    if (isPathLike && (rl === norm || rl.endsWith(`/${norm}`) || path.basename(rl) === baseName)) {
      directMatches.push({ rel, kind: graph.testFiles.includes(rel) ? 'test' : 'prod', reason: 'path_match', hits: [] });
    } else if (!isPathLike) {
      const hits = findLineHits(src, raw);
      if (hits.length > 0 || rl.includes(norm)) {
        directMatches.push({
          rel,
          kind: graph.testFiles.includes(rel) ? 'test' : 'prod',
          reason: rl.includes(norm) ? 'name_match' : 'content_hit',
          hits,
        });
      }
    }
  }

  directMatches.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'prod' ? -1 : 1;
    return (b.hits.length || 0) - (a.hits.length || 0);
  });

  const prodSeeds = directMatches.filter((m) => m.kind === 'prod').slice(0, 6).map((m) => m.rel);
  const seedSet = new Set(prodSeeds.length ? prodSeeds : directMatches.slice(0, 4).map((m) => m.rel));
  const upstreamAll = collectHops(seedSet, graph.callersOf, Math.min(2, Math.max(1, Number(maxHops) || 2)));
  const downstreamAll = collectHops(seedSet, graph.importsOf, 1);

  const upstreamProd = upstreamAll.filter((x) => !graph.testFiles.includes(x.rel));
  const downstreamProd = downstreamAll.filter((x) => !graph.testFiles.includes(x.rel));
  const linkedTests = [...new Set([
    ...directMatches.filter((m) => m.kind === 'test' && m.rel.startsWith('tests/')).map((m) => m.rel),
    ...upstreamAll.filter((x) => x.rel.startsWith('tests/')).map((x) => x.rel),
  ])].slice(0, 12);

  const hubWarning = [];
  for (const rel of prodSeeds) {
    const fanOut = (graph.importsOf.get(rel) || []).length;
    const fanIn = (graph.callersOf.get(rel) || []).length;
    if (fanOut >= 8) hubWarning.push(`${rel} 出度=${fanOut}（高扇出中枢，禁止再往里塞大逻辑，先外提小模块）`);
    if (fanIn >= 5) hubWarning.push(`${rel} 入度=${fanIn}（高频被依赖，改导出签名会波及 ${fanIn} 处上游）`);
  }

  const riskLevel = hubWarning.length > 0 || upstreamProd.length >= 6
    ? 'HIGH'
    : (upstreamProd.length >= 2 || linkedTests.length >= 3 ? 'MEDIUM' : 'LOW');

  const checklist = [
    prodSeeds.length
      ? `1. 定点先读：${prodSeeds.slice(0, 3).join('、')}`
      : '1. 未命中生产模块，请换更精确的函数名/路由/文件名再定位。',
    upstreamProd.length
      ? `2. 全局防炸：改动导出契约前必查上游 ${upstreamProd.length} 处（${upstreamProd.slice(0, 4).map((x) => x.rel).join('、')}）`
      : '2. 上游无直接生产引用（低波及局部改动）。',
    linkedTests.length
      ? `3. 改后定向验真：node --test ${linkedTests.slice(0, 5).join(' ')}`
      : '3. 当前无直接挂接的单测，改动必须补 1 个最小可证伪测试。',
    '4. 收口必跑三门禁：inventory_gate + arch_fitness + institution_gate。',
  ];

  return {
    ok: true,
    schema: 'newtype.impact_locator.v1',
    target: raw,
    riskLevel,
    directMatches: directMatches.slice(0, 12),
    upstreamCallers: upstreamProd.slice(0, 16),
    downstreamDeps: downstreamProd.slice(0, 16),
    linkedTests,
    hubWarnings: hubWarning,
    checklist,
    summaryZh: `定点「${raw}」：命中生产模块 ${prodSeeds.length} 处 / `
      + `波及上游 ${upstreamProd.length} 处 / 下游依赖 ${downstreamProd.length} 处 / `
      + `挂接测试 ${linkedTests.length} 份（风险=${riskLevel}）。`,
  };
}
