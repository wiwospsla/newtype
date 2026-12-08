// core/user_projection.mjs — Easy/Hard 双档声明式用户端投影（零依赖 · 零相对 import · 纯函数，绝不改底盘数据）
// easy：1 个大白话输入槽 + <=3 句结果卡 + 1 句验收口，不出现代码/JSON/术语。
// hard：完整白盒（goalTree、rawTrace、5 级变焦指针、回放入口），可无损退回 easy。
const str = (v) => String(v ?? '').trim();
const LEVELS = ['目的', '守恒红线', '功能环节', '模块与接口健康', '文件行号与报错'];
const ACCEPT = '这样对吗？不对就直接告诉我哪里不对。';
const EMOTION_RE = /(他妈|妈的|cnm|nmsl|tmd|傻[逼比]|\bsb\b|脑残|废物|垃圾|滚蛋|滚开|滚去|去死|烦死|气死|草泥马|操你)/i;
const FIXES = [
  { kind: 'too_verbose', re: /(太啰嗦|太长了|别废话|说重点|简短点)/ },
  { kind: 'wrong_result', re: /(算错了|结果不对|做错了|搞错了|不对啊)/ },
  { kind: 'dont_do_that', re: /(别这样|不要这样|别再这样|不许这样)/ },
];

/** 去掉会让人看到代码/JSON 味的符号，并截短。 */
const plain = (s, max = 30) => str(s).replace(/[`{}[\]<>$\\|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

function leaves(tree) {
  const kids = Array.isArray(tree?.children) ? tree.children : [];
  return kids.length ? kids.flatMap(leaves) : tree && typeof tree === 'object' ? [tree] : [];
}

/** 结果卡：完成了什么 / 验真是否通过 / 有无影响，共 3 句。 */
function resultCard(goalTree, rawTrace) {
  const items = (Array.isArray(goalTree?.children) && goalTree.children.length ? leaves(goalTree) : []);
  const done = items.filter((x) => x?.status === 'done').length;
  const goal = plain(goalTree?.goal ?? goalTree?.title) || '你交代的事';
  const what = items.length ? `「${goal}」已完成 ${done} 项，共 ${items.length} 项。` : `「${goal}」还没有拆出具体步骤。`;
  const trace = Array.isArray(rawTrace) ? rawTrace : [];
  const bad = trace.filter((t) => t?.passed !== true).length;
  const check = !trace.length ? '还没有验证记录，暂时不能算数。' : bad ? `验证没有全部通过，有 ${bad} 步没过。` : '验证通过，每一步都用实际结果核对过。';
  const touched = new Set(trace.flatMap((t) => (Array.isArray(t?.touched) ? t.touched.map(str) : [])).filter(Boolean)).size;
  const effect = touched ? `这次改动了 ${touched} 处内容。` : '没有动到你原有的东西。';
  return [what, check, effect];
}

/** 声明式投影：同一份 goalTree + rawTrace 永远投出同一个结果，easy <-> hard 互转不丢信息。 */
export function buildUserProjection({ mode = 'easy', goalTree = null, rawTrace = [], userPrefs = {} } = {}) {
  const card = resultCard(goalTree, rawTrace);
  const easy = {
    mode: 'easy',
    inputSlot: { label: '想做什么，直接说就行', value: '' },
    resultCard: card,
    acceptance: ACCEPT,
  };
  if (mode !== 'hard') return easy;
  const trace = structuredClone(Array.isArray(rawTrace) ? rawTrace : []);
  return {
    mode: 'hard',
    easy,
    goalTree: structuredClone(goalTree),
    rawTrace: trace,
    zoomPointers: LEVELS.map((name, i) => ({ level: i + 1, name, pointer: `zoom:${i + 1}` })),
    replay: { entry: 'replay:rawTrace', steps: trace.length },
    userPrefs: structuredClone(userPrefs ?? {}),
    switchTo: 'easy',
  };
}

/**
 * 自然语言反馈解析（情绪气话隔离）：
 * 命中明确纠错 -> 转成追加式纠错事件；只有骂人/发泄 -> emotionOnly:true，不产生任何事件，不碰硬规则。
 */
export function parseNaturalFeedback(text) {
  const t = str(text);
  const corrections = FIXES.filter((f) => f.re.test(t))
    .map((f) => ({ type: 'user_correction', kind: f.kind, quote: t.match(f.re)[0], appendOnly: true }));
  const hasEmotion = EMOTION_RE.test(t);
  return {
    emotionOnly: corrections.length === 0 && hasEmotion,
    hadEmotion: hasEmotion,
    corrections,
    hardRulesChanged: false,
  };
}
