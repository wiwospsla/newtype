// runtime/ego_bubble_and_generalize.mjs - Generalizes Ego Topology into universal "Bubble/Depression" probing
// and Multi-Path Divergent Generalization across ANY sentence, institution, codebase module, or LLM output.
// Grounded in:
//   - Sloterdijk Spheres/Bubbles (co-isolation shell: what it protects vs what it excludes)
//   - Persistent Homology / Latent Holes (voids & tensions created when a projection depresses a semantic net)
//   - RepoGraph + MAP-Elites / FunSearch (diverse candidate paths across code topology -> prevent premature closure)
// Zero external dependencies; strict <= 280L, <= 140 cols, no raw newline split, no empty catch.

import fs from 'node:fs';
import path from 'node:path';

const BUBBLE_DOMAINS = [
  { id: 'utterance', label: '一句话的泡', shell: '表层措辞与语境边界', re: /我|你|觉得|想|因为|所以|但是|不准|必须/g },
  { id: 'state_inst', label: '国家/制度的泡', shell: '法理外壳、叙事、税收与纠偏机制', re: /国家|制度|体制|规则|法|治理|权力|门禁|账本|监督/g },
  { id: 'code_repo', label: '代码/造物的泡', shell: '模块接口、依赖拓扑、测试与不变量', re: /代码|仓库|模块|接口|函数|代理|测试|架构|依赖|数据库/g },
  { id: 'narrative', label: '叙事/角色的泡', shell: 'BDI 信念、盲区、伏笔与代价', re: /故事|角色|伏笔|剧情|世界|人物|台词|选择|命运/g },
];

const VOID_PROBES = [
  { id: 'void_hidden_premise', label: '隐含前提洞', trigger: /因为|所以|本质|就是|肯定|必然|一定/,
    ask: '这句话默认了哪个没明说的前提？换个经济基础/立场还成立吗？' },
  { id: 'void_excluded_voice', label: '被排除视角洞', trigger: /普通人|国家|体制|模型|他们|大家|所有人/,
    ask: '谁的视角被这个壳挤出去了？有没有反向受损方？' },
  { id: 'void_missing_feedback', label: '缺纠偏回路洞', trigger: /规定|禁止|应该|优化|升级|闭环|完成/,
    ask: '如果它悄悄走样或撒谎，哪条独立负反馈会把它抓出来？' },
  { id: 'void_surface_jump', label: '平面跳步洞', trigger: /直接|立刻|一下|反正|算了|差不多/,
    ask: '是不是跳过了空间铺点，直接压成线性下一步动作了？' },
];

const GENERALIZATION_LENSES = [
  { id: 'lens_structural_isomorphism', name: '结构同构迁移（Gentner）',
    template: (t) => `剥掉表面词，把「${t}」抽象成“壳/张力/反馈”骨架，再映射到：① 代码治理 ② 故事人物 ③ 现实制度，找共同失灵点。` },
  { id: 'lens_map_elites', name: '多解生态保留（MAP-Elites / 防过早闭合）',
    template: (t) => `别只留一个“最优解”！对「${t}」同时保住 3 个异质分支：最省事版 / 最稳健可纠偏版 / 最大胆发散版，按场景取用。` },
  { id: 'lens_neural_symbolic', name: '神经发散 ⊥ 符号硬壳（Neural ⊥ Symbolic）',
    template: (t) => `让神经网络/扩散模型负责对「${t}」铺开草图与联想泡，再用显式坐标、禁忌账本和单测门禁钉死不能越界的硬壳。` },
  { id: 'lens_repo_wide_read', name: '全仓立体读网（RepoGraph）',
    template: (t) => `围绕「${t}」不只看当前报错行，而是沿 import/调用/门禁/历史测试向上下游各扩 2 跳，找出真正卡死闭环的拓扑瓶颈。` },
];

const clamp01 = (v) => Number(Math.max(0, Math.min(1, v)).toFixed(2));

// Probe the "Ego Bubble" (the depression/impact cavity cast on a semantic network) of ANY text/statement/code snippet.
export function probeEgoBubble(rawText = '', { kind = 'auto', activeField = null } = {}) {
  const text = String(rawText ?? '').trim();
  if (!text) {
    return { ok: false, code: 'EMPTY_TEXT' };
  }
  const scoredDomains = BUBBLE_DOMAINS.map((d) => ({
    ...d, hits: (text.match(d.re) || []).length,
  })).sort((a, b) => b.hits - a.hits);
  const picked = (kind !== 'auto' && BUBBLE_DOMAINS.find((d) => d.id === kind))
    || (scoredDomains[0].hits > 0 ? scoredDomains[0] : BUBBLE_DOMAINS[0]);

  const fieldNodes = Array.isArray(activeField?.nodes) ? activeField.nodes : [];
  const depressedNodes = fieldNodes
    .filter((n) => text.includes(n.label.slice(0, 2)) || (n.plain && [...n.label].some((ch) => text.includes(ch) && ch.trim().length > 0)))
    .map((n) => ({
      id: n.id, label: n.label, kind: n.kind,
      pull: clamp01(0.35 + Math.min(0.65, (n.hits || 1) / 30)),
    }))
    .slice(0, 6);

  const voids = VOID_PROBES
    .filter((p) => p.trigger.test(text))
    .map(({ id, label, ask }) => ({ id, label, ask }));
  if (voids.length === 0) {
    voids.push({
      id: 'void_default_context',
      label: '语境未展开洞',
      ask: '这句话单独看太扁：它在回应谁、保护什么壳、又怕哪条旧账被掀开？',
    });
  }

  const snippet = text.replace(/\s+/g, ' ').slice(0, 28);
  const paths = GENERALIZATION_LENSES.map((l) => ({
    id: l.id,
    name: l.name,
    action: l.template(snippet),
  }));

  // Compute curvature/depression depth honestly from structural markers & voids.
  const depth = clamp01(0.22 + voids.length * 0.14 + Math.min(0.28, text.length / 260) + (depressedNodes.length * 0.04));
  const summaryZh = `这段话打出的是一只「${picked.label}」（外壳：${picked.shell}），`
    + `在概念网上压出了约 ${Math.round(depth * 100)}% 深度的凹陷，露出 ${voids.length} 个待补“拓扑洞”。`
    + `它不是孤立句子，而是能同时影响自身观测与后续判断的一枚外化 Ego 切片。`;

  return {
    ok: true,
    schema: 'newtype.ego_bubble.v1',
    domain: { id: picked.id, label: picked.label, shell: picked.shell },
    depressionDepth: depth,
    depressedNodes,
    voids,
    generalizationPaths: paths,
    summaryZh,
    selfUseRule: `【泡观测 · ${picked.label}】深度=${Math.round(depth * 100)}% | 待补洞：${voids.map((v) => v.label).join('、')}`,
  };
}

// Compute topological spread across the codebase (fan-in/out hubs & anti-premature-closure map) for LLM self-iteration.
export function scanRepoTopologySpread(repoRoot) {
  const dirs = ['kernel', 'dims', 'runtime', 'adapters'];
  const fileInfo = [];
  const edges = [];
  const modSet = new Map();

  for (const dir of dirs) {
    const abs = path.join(repoRoot, dir);
    if (!fs.existsSync(abs)) continue;
    const walk = (d) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (ent.name.endsWith('.mjs')) {
          const rel = path.relative(repoRoot, full).replace(/\\/g, '/');
          modSet.set(rel, { rel, layer: dir, fanOut: 0, fanIn: 0 });
        }
      }
    };
    walk(abs);
  }

  for (const [rel, info] of modSet.entries()) {
    const abs = path.join(repoRoot, rel);
    let src = '';
    try { src = fs.readFileSync(abs, 'utf8'); } catch { src = ''; }
    const imports = [...src.matchAll(/from\s+['"](\.[^'"]+)['"]/g)].map((m) => m[1]);
    for (const spec of imports) {
      const target = path.relative(repoRoot, path.resolve(path.dirname(abs), spec)).replace(/\\/g, '/');
      if (modSet.has(target)) {
        info.fanOut += 1;
        modSet.get(target).fanIn += 1;
        edges.push({ from: rel, to: target });
      }
    }
    fileInfo.push(info);
  }

  const byFanIn = [...fileInfo].sort((a, b) => b.fanIn - a.fanIn).slice(0, 5);
  const byFanOut = [...fileInfo].sort((a, b) => b.fanOut - a.fanOut).slice(0, 5);
  const isolated = fileInfo.filter((f) => f.fanIn === 0 && f.fanOut === 0).map((f) => f.rel);
  const bottlenecks = fileInfo.filter((f) => f.fanOut >= 7).map((f) => ({ rel: f.rel, fanOut: f.fanOut, fanIn: f.fanIn }));

  return {
    ok: true,
    schema: 'newtype.repo_topology_spread.v1',
    totalFiles: fileInfo.length,
    totalInternalEdges: edges.length,
    hubsByFanIn: byFanIn,
    hubsByFanOut: byFanOut,
    bottlenecks,
    isolatedCount: isolated.length,
    isolated: isolated.slice(0, 8),
    selfIterationAdvice: [
      `全仓共 ${fileInfo.length} 个模块 / ${edges.length} 条内部依赖边——修 bug 时别只盯单行，先看上方 fan-in 最高的中枢。`,
      bottlenecks.length
        ? `警告：${bottlenecks.map((b) => `${b.rel}(出度${b.fanOut})`).join('、')} 接近扇出红线(8)，新逻辑必须外提。`
        : '当前无扇出超线瓶颈。',
      '反过早闭合策略：每次自迭代至少保留 3 个异质改动候选（MAP-Elites），用门禁+实测筛选，绝不只押第一直觉。',
    ],
  };
}
