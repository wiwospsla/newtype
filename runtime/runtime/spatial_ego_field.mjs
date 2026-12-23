// runtime/spatial_ego_field.mjs - Spatial Concept Field & Self-Using Ego Topology Engine.
// Addresses two foundational LLM world-model failures:
//   1. Concept substitution & flat next-token collapse -> anchors entities/tensions as coordinates
//      in a Conceptual Space (Gardenfors quality dimensions) with explicit distance & perspective shift.
//   2. Premature closure -> separates open/unsettled tensions ("OPEN_SUPERPOSITION") from settled facts,
//      refusing to collapse unresolved contradictions into fake certainty.
//   3. Self-using Ego (strange loop) -> builds a structured, plain-Chinese Ego field from real inputs
//      (blackboard utterances / taboos / open debts / contradictions / rootGoal) and compiles an
//      egocentric self-directive that the proxy ACTUALLY reads and feeds back into subsequent turns.
// Zero external dependencies; strict <= 300 lines, <= 140 cols, no empty catch, no raw newline split.

import fs from 'node:fs';
import path from 'node:path';

const AXES = [
  { id: 'x', neg: '字面/表层', pos: '结构/底层', rePos: /本质|底层|拓扑|结构|网|空间|逻辑|哲学|机制|生态|根因|框架/g, reNeg: /改字|报错|按钮|颜色|字号|排版/g },
  { id: 'y', neg: '局部/当下', pos: '长程/全局', rePos: /长程|以后|闭环|全局|整个|总论|系统|持续|架构|长期/g, reNeg: /先改|临时|单点|眼前|立刻/g },
  { id: 'z', neg: '策略推进', pos: '发散铺点', rePos: /发散|立体|空间|铺点|视角|认知|体|网|ego|自我|侧写|联想/gi, reNeg: /步骤|清单|执行|顺序|下一步/g },
];

const ANCHOR_THEMES = [
  { id: 'node_spatial', label: '空间铺点与世界理解', kind: 'core', re: /空间|铺点|世界模型|立体|概念|偷换|拓扑|坐标/g, plain: '要求把概念摆成带距离和关系的空间场，不许平面偷换概念' },
  { id: 'node_ego', label: '自我（Ego）自用闭环', kind: 'core', re: /ego|自我|侧写|自己|使用|用到|反作用|怪圈/gi, plain: '让“你是谁、你在意什么”被系统自己读回并驱动下一步' },
  { id: 'node_perspective', label: '视角切换与盲区', kind: 'lens', re: /视角|认知|盲区|立场|他人|不同|对比/g, plain: '同一个事实从不同角色/用户视角看，位置和优先级不同' },
  { id: 'node_anti_close', label: '反过早闭合（保未定态）', kind: 'guard', re: /过早闭合|别急|未定|悬置|不要那么早|诚实|留白/g, plain: '矛盾没解开时必须标成“悬置/未定”，严禁提前报假完成' },
  { id: 'node_human', label: '普通人说人话', kind: 'interface', re: /人话|大白话|翻译|看不懂|小白|人性化|自然语言/g, plain: '用零门槛中文把黑话和卡点讲透，共享最小公约数做接口' },
  { id: 'node_craft', label: '美观体验与社区精华', kind: 'interface', re: /美观|66rpg|rpg|窗口|皮肤|拖拽|数据库|导入|延迟/gi, plain: '学成熟优秀作品的审美和顺手操作，不做机器人硬框' },
  { id: 'node_grounding', label: '现实哲学与制度接地', kind: 'world', re: /哲学|康德|尼采|制度|国家|体制|现实|故事|伏笔|bdi/gi, plain: '用真实哲学立场和制度摩擦撑住故事和判断，拒绝空转' },
  { id: 'node_integrity', label: '禁删旧功能与防缩水', kind: 'guard', re: /不许砍|别砍|不准|不要删|原封|没做|偷懒|含糊/g, plain: '加新能力不许砍旧功能，缺口必须摆上台面不许缩水' },
];

const scoreAxis = (text, axis) => {
  const pos = (text.match(axis.rePos) || []).length;
  const neg = (text.match(axis.reNeg) || []).length;
  const total = pos + neg;
  if (!total) return 0;
  return Number(Math.max(-1, Math.min(1, (pos - neg) / Math.max(2, total))).toFixed(2));
};

const safeReadJson = (file, fallback) => {
  try {
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;
  } catch {
    return fallback;
  }
};

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const PERSPECTIVES = Object.freeze({
  self: {
    id: 'self', label: '本我视角（Ego 自身）', weights: { x: 1.0, y: 1.0, z: 1.0 }, shift: [0, 0, 0],
    note: '以你自己的长程底线与发散网为中心，优先保住核心命题不被压扁。',
  },
  human: {
    id: 'human', label: '普通人视角（最小公约数接口）', weights: { x: -0.6, y: 0.3, z: -0.5 }, shift: [-0.28, -0.1, -0.2],
    note: '先看普通用户一眼能不能懂、好不好点，复杂关系藏在背后。',
  },
  critic: {
    id: 'critic', label: '严审视角（反偷换概念 / 反过早闭合）', weights: { x: 1.1, y: 0.8, z: -0.2 }, shift: [0.18, 0.22, -0.12],
    note: '专门放大概念偷换、悬置欠账与未验证断言，严拒假绿。',
  },
  world: {
    id: 'world', label: '世界视角（多主体/制度拓扑）', weights: { x: 0.7, y: 1.1, z: 0.9 }, shift: [0.1, 0.28, 0.24],
    note: '退后一步把人、事件、制度都看成平等节点，观测力场与反噬。',
  },
});

export function listPerspectives() {
  return Object.values(PERSPECTIVES).map(({ id, label, note }) => ({ id, label, note }));
}

// Compute a spatial concept field + self-using Ego topology from raw utterances & live governance state.
export function buildSpatialEgoField({
  utterances = [],
  rootGoal = '',
  taboos = [],
  openDebts = [],
  contradictions = [],
  perspective = 'self',
} = {}) {
  const persp = PERSPECTIVES[perspective] || PERSPECTIVES.self;
  const cleanTexts = utterances
    .map((u) => (typeof u === 'string' ? u : String(u?.text ?? u?.content ?? '')))
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(-60);
  const corpus = [rootGoal, ...taboos, ...cleanTexts].join(' ');
  const nodes = [];

  for (const theme of ANCHOR_THEMES) {
    const hits = (corpus.match(theme.re) || []).length;
    if (hits === 0 && !['node_spatial', 'node_ego', 'node_anti_close'].includes(theme.id)) continue;
    const matchedLines = cleanTexts.filter((ln) => { theme.re.lastIndex = 0; return theme.re.test(ln); });
    const sample = matchedLines.join(' ') || rootGoal || theme.plain;
    const rawX = scoreAxis(sample, AXES[0]);
    const rawY = scoreAxis(sample, AXES[1]);
    const rawZ = scoreAxis(sample, AXES[2]);
    // Shift coordinates by current perspective so the SAME fact projects differently per lens.
    const x = Number(clamp(rawX + persp.shift[0], -1, 1).toFixed(2));
    const y = Number(clamp(rawY + persp.shift[1], -1, 1).toFixed(2));
    const z = Number(clamp(rawZ + persp.shift[2], -1, 1).toFixed(2));
    const weight = clamp(hits, 0, 20);
    const settled = theme.kind === 'guard' && openDebts.length === 0 && contradictions.length === 0;
    nodes.push({
      id: theme.id,
      label: theme.label,
      kind: theme.kind,
      hits,
      weight,
      state: settled ? 'ANCHORED' : (hits >= 2 ? 'ACTIVE_ATTRACTOR' : 'OPEN_SUPERPOSITION'),
      x,
      y,
      z,
      plain: theme.plain,
      // 2D SVG projection coordinates (100..540 x 50..270)
      px: Math.round(320 + x * 195),
      py: Math.round(160 - y * 98),
    });
  }

  // Inject live open contradictions and debts as explicit unsettled spatial nodes (prevents premature closure).
  contradictions.slice(0, 4).forEach((c, i) => {
    const angle = (i * 1.45) + 0.5;
    const x = Number(clamp(Math.cos(angle) * 0.58 + persp.shift[0], -1, 1).toFixed(2));
    const y = Number(clamp(Math.sin(angle) * 0.52 + persp.shift[1], -1, 1).toFixed(2));
    nodes.push({
      id: `contra_${i + 1}`,
      label: `矛盾${i + 1}: ${String(c).slice(0, 12)}`,
      fullLabel: `未解矛盾：${String(c)}`,
      kind: 'contradiction',
      hits: 1,
      weight: 8,
      state: 'OPEN_SUPERPOSITION',
      x,
      y,
      z: 0.45,
      plain: '两边冲突尚未拍板，强制保持悬置态，禁止 AI 擅自糊弄抹平。',
      px: Math.round(320 + x * 195),
      py: Math.round(160 - y * 98),
    });
  });

  // Deterministic repulsion with wider vertical spacing so top labels clear the axis title & neighbors.
  for (let pass = 0; pass < 32; pass += 1) {
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const a = nodes[i], b = nodes[j];
        const minX = (a.kind === 'contradiction' || b.kind === 'contradiction') ? 162 : 148;
        const minY = 66;
        const dx = b.px - a.px || ((j - i) % 2 ? -20 : 20), dy = b.py - a.py || ((i + j) % 2 ? -16 : 16);
        if (Math.abs(dx) < minX && Math.abs(dy) < minY) {
          const sx = (minX - Math.abs(dx)) * 0.4 * (dx >= 0 ? 1 : -1);
          const sy = (minY - Math.abs(dy)) * 0.36 * (dy >= 0 ? 1 : -1);
          a.px = clamp(Math.round(a.px - sx), 86, 554); a.py = clamp(Math.round(a.py - sy), 64, 282);
          b.px = clamp(Math.round(b.px + sx), 86, 554); b.py = clamp(Math.round(b.py + sy), 64, 282);
        }
      }
    }
  }

  const edges = [];
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = nodes[i], b = nodes[j];
      const dist = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      const isCoreBridge = a.kind === 'core' && b.kind === 'core';
      const isContra = a.kind === 'contradiction' || b.kind === 'contradiction';
      if (isCoreBridge || (isContra && dist < 1.35) || (dist < 0.72 && a.hits > 0 && b.hits > 0)) {
        edges.push({ from: a.id, to: b.id, kind: isContra ? 'tension' : (isCoreBridge ? 'strange_loop' : 'resonance'),
          distance: Number(dist.toFixed(2)) });
      }
    }
  }

  // Detect concept-substitution risk: high spatial gap between core intent and human/interface layer.
  const spatialNode = nodes.find((n) => n.id === 'node_spatial');
  const humanNode = nodes.find((n) => n.id === 'node_human');
  const openCount = nodes.filter((n) => n.state === 'OPEN_SUPERPOSITION').length;
  const driftWarnings = [];
  if (spatialNode && humanNode) {
    const gap = Math.sqrt((spatialNode.x - humanNode.x) ** 2 + (spatialNode.y - humanNode.y) ** 2);
    if (gap > 0.75) {
      driftWarnings.push('空间深度与“普通人接口”距离过大，注意用大白话做桥，别直接丢术语。');
    }
  }
  if (openCount >= 3) {
    driftWarnings.push(`当前有 ${openCount} 个未定态节点处于悬置（OPEN_SUPERPOSITION），严禁提前宣布闭环。`);
  }
  if (contradictions.length > 0) {
    driftWarnings.push(`检测到 ${contradictions.length} 条显式矛盾 A⊥B，已钉入空间场阻断静默抹平。`);
  }

  const attractors = [...nodes]
    .filter((n) => n.kind !== 'contradiction')
    .sort((a, b) => b.hits - a.hits)
    .slice(0, 3)
    .map((n) => ({ id: n.id, label: n.label, hits: n.hits, plain: n.plain }));

  const baseState = openDebts.length > 0 || contradictions.length > 0
    ? 'OPEN_TENSION（保持悬置，带着矛盾推进）'
    : 'READY_EXPLORE（可继续发散铺点）';

  // Self-using Ego directive: compact structured topology injected BACK into NewType's own proxy.
  const selfDirective = [
    `【自我空间场 · 视角=${persp.label} · 基本态=${baseState}】`,
    `核心吸引子：${attractors.map((a) => `${a.label}(${a.hits})`).join(' / ') || '尚未积累'}`,
    `悬置未定态：${nodes.filter((n) => n.state === 'OPEN_SUPERPOSITION').map((n) => n.label).slice(0, 4).join('；') || '无'}`,
    `反偷换概念守则：先把“体与体”的关系坐标站稳，再落线性步骤；未解矛盾绝不提前闭合。`,
    taboos.length ? `绝不触碰：${taboos.slice(0, 4).join('；')}` : '',
  ].filter(Boolean).join(' | ');

  return {
    ok: true,
    schema: 'newtype.spatial_ego_field.v1',
    perspective: persp,
    availablePerspectives: listPerspectives(),
    utteranceCount: cleanTexts.length,
    baseState,
    openSuperpositionCount: openCount,
    attractors,
    driftWarnings,
    selfDirective,
    axes: AXES.map(({ id, neg, pos }) => ({ id, neg, pos })),
    nodes,
    edges: edges.slice(0, 18),
  };
}

// Persist self-use config (whether the proxy automatically injects Ego's spatial field back into itself).
export function createSpatialEgoStore(dataDir) {
  const file = path.join(dataDir, 'spatial_ego_state.json');
  const read = () => safeReadJson(file, {
    selfUseEnabled: true,
    perspective: 'self',
    customNotes: [],
    lastInjectedAt: null,
    injectCount: 0,
  });
  const write = (next) => {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
    return next;
  };
  return {
    getConfig: read,
    updateConfig(patch = {}) {
      const cur = read();
      const persp = PERSPECTIVES[patch.perspective] ? patch.perspective : cur.perspective;
      const notes = Array.isArray(patch.customNotes)
        ? patch.customNotes.map((s) => String(s || '').trim()).filter(Boolean).slice(-20)
        : cur.customNotes;
      const next = {
        ...cur,
        perspective: persp,
        selfUseEnabled: typeof patch.selfUseEnabled === 'boolean' ? patch.selfUseEnabled : cur.selfUseEnabled,
        customNotes: notes,
      };
      return write(next);
    },
    addNote(note = '') {
      const txt = String(note || '').trim().slice(0, 220);
      if (!txt) return { ok: false, code: 'EMPTY_NOTE' };
      const cur = read();
      const next = { ...cur, customNotes: [...cur.customNotes.filter((n) => n !== txt), txt].slice(-20) };
      write(next);
      return { ok: true, config: next };
    },
    markInjected() {
      const cur = read();
      const next = { ...cur, lastInjectedAt: Date.now(), injectCount: (cur.injectCount || 0) + 1 };
      return write(next);
    },
  };
}

// Read real local utterances from the user's blackboard (safe read-only; falls back cleanly if absent).
export function collectLocalUtterances(repoRoot, customNotes = []) {
  const out = [...customNotes];
  const candidates = [
    path.resolve(repoRoot, '..', 'DeepSeekHarness', 'data', 'user_data.json'),
    path.join(repoRoot, 'data', 'user_data.json'),
  ];
  for (const file of candidates) {
    const doc = safeReadJson(file, null);
    if (!doc) continue;
    const rows = Array.isArray(doc.prompts) ? doc.prompts
      : (Array.isArray(doc.entries) ? doc.entries
        : (Array.isArray(doc.messages) ? doc.messages
          : [...(Array.isArray(doc.taboos) ? doc.taboos.slice(-25) : []),
            ...(Array.isArray(doc.preferences) ? doc.preferences.slice(-25) : [])]));
    for (const r of rows.slice(-40)) {
      const txt = typeof r === 'string' ? r : String(r?.text ?? r?.raw ?? r?.content ?? '').trim();
      if (txt) out.push(txt.slice(0, 260));
    }
    if (rows.length > 0) break;
  }
  return out.slice(-50);
}
