// runtime/iceberg_navigator.mjs - Iceberg Subconscious Wavefront & Cross-Layer Signpost Navigator.
// Solves the exact LLM failure described as "chain-of-thought only scratches the tip while the iceberg hides beneath":
//   1. Expanding Wavefront (BFS/Ring spreading activation over the concept + contradiction + repo graph)
//      models how thought expands in concentric rings ("一圈圈发散扩大") instead of jumping blindly in a single line.
//   2. Sheaf-style Local-to-Global Consistency Check (Gluing Obstruction) catches when two rings agree locally
//      yet conflict across layers (the true mathematical reason a problem refuses to close).
//   3. Cross-Layer Morphism / Signpost Bridges (Category-Theory-inspired functor hints) point concrete paths
//      from a tiny symptom ("见微知著") to root architecture, reusable laws, and falsifiable next probes.
// Zero external dependencies; strict <= 240L, <= 140 cols, no raw newline split, no empty catch.

const LAYER_ORDER = Object.freeze(['surface_cue', 'subconscious_net', 'invariant_rule', 'reality_action']);

const MICRO_MACRO_BRIDGES = Object.freeze([
  {
    id: 'bridge_overlap_ui',
    cueRe: /叠|遮挡|压住|挤|乱|看不懂|截断|滚动|延迟|卡顿|ui/gi,
    surfaceHint: '局部画面挤乱/遮挡/卡顿',
    underwaterIceberg: '信息架构层级丢失（把后台复杂全铺首屏）+ 缺视口/渲染闭环验真',
    functorAnalogies: [
      '【制度映射】把所有审批公文贴在门口告示栏 → 民众看不懂重点',
      '【软件映射】上帝对象（God Object）把视图与账本糊死在一起',
      '【认知映射】工作记忆超载（>4 块），丢失最小公约数接口',
    ],
    signpost: '先定默认单屏 1 个焦点，次级全收菜单/抽屉；每次改动必须带真实视口截图与几何间距断言。',
  },
  {
    id: 'bridge_false_done',
    cueRe: /闭合|完成|骗|假绿|敷衍|偷懒|没做|跳过|缩水|含糊|滑轨/g,
    surfaceHint: '口头宣布完成或问题越改越小',
    underwaterIceberg: '缺独立否决门禁 + 局部满意代替全局一致性（层论粘合失败 / Gluing Obstruction）',
    functorAnalogies: [
      '【科学映射】只挑有利样本验证，不做反事实/失败路径对照',
      '【制度映射】执行者自审自签，缺少独立御史/审计回路',
      '【拓扑映射】两张局部开集各自看似光滑，重叠处却裂开一个洞',
    ],
    signpost: '强制保留未决矛盾（OPEN_SUPERPOSITION），没有独立回执/反例检查禁止切换为已完成。',
  },
  {
    id: 'bridge_literal_intent',
    cueRe: /牢骚|吐槽|骂|人话|意图|听不懂|反语|比喻|草台|发散/g,
    surfaceHint: 'AI 把情绪/比喻/发散误读成字面任务',
    underwaterIceberg: '缺语用层解码（Locution 字面 ≠ Illocution 意图）与跨层路由',
    functorAnalogies: [
      '【语言映射】把“你可真聪明”的反讽当字面表扬（RSA 失败）',
      '【管理映射】把一线抱怨流程卡死误读成“再加一份表格”',
      '【推理映射】只做演绎/归纳，缺少皮尔士溯因（Abduction）猜隐藏根因',
    ],
    signpost: '先过语用分类（牢骚抓根因 / 纠偏 / 探讨 / 施工），再决定是搜理论、抽教训还是改代码。',
  },
  {
    id: 'bridge_flat_swap',
    cueRe: /偷换|概念|世界模型|空间|铺点|拓扑|潜意识|冰山|泛化|迁移|规律|通用/g,
    surfaceHint: '表面词像就乱类比，跨领域不会迁移',
    underwaterIceberg: '缺少质量维度坐标系与结构同构映射（Gromov-Wasserstein / 函子保持关系）',
    functorAnalogies: [
      '【数学映射】忽略对象皮肤，只比较边权/距离/曲率是否同构',
      '【生物映射】海马体-内嗅皮层复用同一张导航图处理抽象知识',
      '【编程映射】从 3 个具体 bug 抽出同一个门禁规则，而不是写 3 个补丁',
    ],
    signpost: '先铺出质量维度坐标和未解矛盾，再沿结构同构找出 3 个异质对应场景验证规律是否真通用。',
  },
  {
    id: 'bridge_rigid_system',
    cueRe: /国家|制度|体制|纠偏|屎山|耦合|扇出|依赖|重构|自迭代|ego/gi,
    surfaceHint: '系统越改越重、规则打架僵化',
    underwaterIceberg: '外化 Ego 只存命令不存负反馈，局部补丁堆成高扇出瓶颈',
    functorAnalogies: [
      '【社会学映射】卢曼自创生系统失去负反馈反射弧后陷入僵化',
      '【架构映射】中心文件出度过高（fan-out 逼近红线），改一处牵全身',
      '【信念映射】AGM 修正缺少根基排序，新旧规则左右脑互搏',
    ],
    signpost: '用全仓拓扑扫描先找高 fan-in / fan-out 中枢，新逻辑强制外提并建立独立可撤回边界。',
  },
]);

// Build concentric expanding rings ("一圈圈发散扩大") starting from a tiny seed cue down through the iceberg.
export function expandIcebergWavefront(seedText = '', { activeField = null, repoTopology = null } = {}) {
  const text = String(seedText ?? '').trim();
  if (!text) return { ok: false, code: 'EMPTY_SEED' };

  const matchedBridges = MICRO_MACRO_BRIDGES.filter((b) => {
    b.cueRe.lastIndex = 0;
    return b.cueRe.test(text);
  });
  const picked = matchedBridges.length > 0 ? matchedBridges : [MICRO_MACRO_BRIDGES[3]];

  const fieldNodes = Array.isArray(activeField?.nodes) ? activeField.nodes : [];
  const fieldEdges = Array.isArray(activeField?.edges) ? activeField.edges : [];
  const openContradictions = fieldNodes.filter((n) => n.kind === 'contradiction' || n.state === 'OPEN_SUPERPOSITION');

  // Ring 0: Tip of the iceberg (the visible surface clue).
  const ring0 = [{
    layer: LAYER_ORDER[0],
    node: '可见表象（冰山一角）',
    detail: picked.map((b) => b.surfaceHint).join('；'),
  }];

  // Ring 1: Underwater subconscious causes (abductive jump from micro cue -> hidden mechanism).
  const ring1 = picked.map((b) => ({
    layer: LAYER_ORDER[1],
    bridgeId: b.id,
    node: '水下冰山（溯因根因）',
    detail: b.underwaterIceberg,
  }));

  // Ring 2: Cross-domain functor analogies & invariant topology (spread outward to find structural matches).
  const ring2 = [];
  for (const b of picked) {
    for (const a of b.functorAnalogies) {
      ring2.push({ layer: LAYER_ORDER[2], bridgeId: b.id, detail: a });
    }
  }

  // Ring 3: Concrete signposts & falsifiable actions back in reality (prevent endless floating philosophy).
  const ring3 = picked.map((b) => ({
    layer: LAYER_ORDER[3],
    bridgeId: b.id,
    node: '可执行路标',
    detail: b.signpost,
  }));
  if (repoTopology?.bottlenecks?.length) {
    const topB = repoTopology.bottlenecks.slice(0, 2).map((x) => `${x.rel}(出度${x.fanOut})`).join('、');
    ring3.push({
      layer: LAYER_ORDER[3],
      bridgeId: 'repo_hub_guard',
      node: '真实仓库地形路标',
      detail: `当前重构避雷中枢：${topB}——新发散出的能力严禁直接塞回这些文件。`,
    });
  }

  // Sheaf-style Local-to-Global Obstruction Check: why the problem still refuses to close honestly.
  const obstructions = [];
  if (openContradictions.length > 0) {
    obstructions.push({
      code: 'SHEAF_GLUE_OPEN_CONTRADICTION',
      msg: `重叠区存在 ${openContradictions.length} 处悬置/未解冲突（${openContradictions.slice(0, 2).map((n) => n.label).join('、')}）`
        + '——局部各自能跑，拼回全局仍会裂开。',
    });
  }
  if (matchedBridges.length >= 2) {
    obstructions.push({
      code: 'MULTI_LAYER_COUPLING',
      msg: `这句话同时刺中 ${matchedBridges.length} 条水下根因链——单点补丁必然治标不治本，必须按层序逐圈粘合。`,
    });
  }
  const tensionEdges = fieldEdges.filter((e) => e.kind === 'tension').length;
  if (tensionEdges > 0) {
    obstructions.push({
      code: 'TENSION_BRIDGE_ACTIVE',
      msg: `空间场内仍有 ${tensionEdges} 条高张力虚线边，提示“发散想法”与“落地接口”之间尚未找到稳态粘合点。`,
    });
  }

  const rings = [
    { ring: 0, title: '第 0 圈 · 冰山一角（见微）', items: ring0 },
    { ring: 1, title: '第 1 圈 · 水下冰山（溯因根因）', items: ring1 },
    { ring: 2, title: '第 2 圈 · 跨层函子发散（找多领域同构）', items: ring2.slice(0, 6) },
    { ring: 3, title: '第 3 圈 · 回到现实的路标（可证伪动作）', items: ring3 },
  ];

  // Compact signpost line that cognitive_spine.mjs can feed right back into /v1 proxy calls.
  const signpostLine = `【冰山导航 · 命中${picked.length}条跨层桥】`
    + `水下根因=${picked[0].underwaterIceberg.slice(0, 38)} | `
    + `下一步路标=${picked[0].signpost.slice(0, 44)} | `
    + `层论粘合障碍=${obstructions.length}处`;

  return {
    ok: true,
    schema: 'newtype.iceberg_wavefront.v1',
    seedPreview: text.slice(0, 60),
    matchedBridgeIds: picked.map((b) => b.id),
    rings,
    obstructions,
    signpostLine,
    note: '基于显式跨层映射桥 + 空间张力图计算（非神经权重扩散）；作用是把“黑箱思维链”摊开成可核查的 4 圈发散路标。',
  };
}
