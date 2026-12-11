// core/commonsense_frame.mjs — 常识框：话外之意提炼（带符号多好视图重叠）+ 强制上升思维门禁
// 零相对 import、零外部依赖、纯函数、无 try/catch（因此也没有吞异常）。
// 闭式（逐字）：按独立证据源 sourceGroup 分组（同源不重复计票），组内取最高支持分；
//   n = 组内最高分 >= 0.5 的独立非字面组数；r = 1 当且仅当任意视图（含字面视图）w === -1，否则 0（沉默/未知记 0）
//   S = (1 - r) * (n >= 2 ? 1 : 0) - r      S=1 CONFIRMED_IMPLICATURE / S=0 INSUFFICIENT / S=-1 VETOED

export const COMMONSENSE_AXIOMS = Object.freeze([
  { id: 'full_global_layout', label: '完整全局布局常识', rule: '人说“界面/布局”时要的是整张图完整可见，不是只改一个角落。', trigger: /布局|界面|页面|面板|排版|全局|整体/ },
  { id: 'free_entry_exit', label: '进出自由与安全退路常识', rule: '任何动作都要能随时进、随时出，并保留撤回退路。', trigger: /退出|撤回|回滚|退路|撤销|进入|出口|undo/i },
  { id: 'organize_not_delete', label: '整理≠删减零阉割常识', rule: '说“整理/归类/精简”时，内容一个字都不能丢，只改组织方式。', trigger: /整理|归类|精简|收拾|梳理|合并|去重/ },
  { id: 'point_to_global', label: '点状抱怨→全局升维常识', rule: '用户抱怨一个点，背后是一类问题：要全仓搜同类坑一起改。', trigger: /又|还是|怎么还|总是|老是|再次|还在|又出|同样的/ },
  { id: 'dynamic_metabolism', label: '多条数据动态代谢常识', rule: '数据一多就要分热温冷、有界读取、增量同步，不能整文件全读。', trigger: /很多|越来越多|大文件|日志|堆积|变慢|卡|海量|几千|几万|存储/ },
  { id: 'no_black_box', label: '反黑箱人话常识', rule: '结论必须用人话讲清依据与来源，不给看不懂的黑箱输出。', trigger: /看不懂|黑箱|人话|大白话|解释|为什么|依据|来源/ },
]);

const SUPPORT_MIN = 0.5;
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const list = (v) => (Array.isArray(v) ? v : []);
const text = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const filled = (v) => (Array.isArray(v) ? v.some((x) => text(x).trim()) : Boolean(text(v).trim()));
const axiomById = (id) => COMMONSENSE_AXIOMS.find((a) => a.id === id) || null;

/** 带符号闭式：views 须同属一个 claim；返回 { S, n, r, verdict } */
export function signedOverlap(views = []) {
  const groups = new Map();
  let r = 0;
  list(views).forEach((v, i) => {
    if (!v || typeof v !== 'object') return;
    if (num(v.w, 0) === -1) r = 1; // 含字面视图：任意明确反对即否决
    if (v.literal === true) return; // 字面视图不参与“话外之意”支持计票
    const g = text(v.sourceGroup) || `__anon_${text(v.id) || i}`;
    const sc = num(v.score, 0);
    groups.set(g, Math.max(groups.has(g) ? groups.get(g) : -Infinity, sc));
  });
  let n = 0;
  for (const sc of groups.values()) if (sc >= SUPPORT_MIN) n += 1;
  const S = (1 - r) * (n >= 2 ? 1 : 0) - r;
  const verdict = S === 1 ? 'CONFIRMED_IMPLICATURE' : S === -1 ? 'VETOED' : 'INSUFFICIENT';
  return { S, n, r, verdict };
}

/** 把内置常识框、用户画像、项目布局也折成“视图”，与调用方传入的 views 一起按 claim 汇总 */
function gatherViews(utterance, views, userProfile, projectLayout) {
  const all = list(views).filter((v) => v && typeof v === 'object').map((v) => ({ ...v, claim: text(v.claim) }));
  for (const a of COMMONSENSE_AXIOMS) {
    if (a.trigger.test(utterance)) all.push({ id: `axiom:${a.id}`, claim: a.id, sourceGroup: 'commonsense_axiom', score: 0.8, w: 1 });
  }
  for (const id of list(userProfile?.implies)) all.push({ id: `profile:${text(id)}`, claim: text(id), sourceGroup: 'user_profile', score: 0.75, w: 1 });
  for (const id of list(userProfile?.rejects)) all.push({ id: `profile_no:${text(id)}`, claim: text(id), sourceGroup: 'user_profile', score: 0, w: -1 });
  for (const id of list(projectLayout?.signals)) all.push({ id: `layout:${text(id)}`, claim: text(id), sourceGroup: 'project_layout', score: 0.7, w: 1 });
  return all.filter((v) => v.claim);
}

export function inferImplicature(o) { const { utterance = '', views = [], userProfile = {}, projectLayout = {} } = o && typeof o === 'object' ? o : {};
  const u = text(utterance);
  const byClaim = new Map();
  for (const v of gatherViews(u, views, userProfile, projectLayout)) {
    if (!byClaim.has(v.claim)) byClaim.set(v.claim, []);
    byClaim.get(v.claim).push(v);
  }
  const confirmed = []; const vetoed = []; const insufficient = [];
  for (const [claim, vs] of byClaim) {
    const ax = axiomById(claim);
    const o = signedOverlap(vs);
    const item = { claim, label: ax ? ax.label : claim, rule: ax ? ax.rule : '', S: o.S, n: o.n, r: o.r, verdict: o.verdict, sources: [...new Set(vs.map((v) => text(v.sourceGroup) || text(v.id)))] };
    (o.verdict === 'CONFIRMED_IMPLICATURE' ? confirmed : o.verdict === 'VETOED' ? vetoed : insufficient).push(item);
  }
  const parts = [];
  if (confirmed.length) parts.push(`我听出了话外之意：${confirmed.map((c) => c.rule || c.label).join('；')}`);
  if (vetoed.length) parts.push(`这些推断被明确否决，不会照做：${vetoed.map((c) => c.label).join('、')}`);
  if (insufficient.length) parts.push(`这些只有一路证据，先不当真：${insufficient.map((c) => c.label).join('、')}`);
  const humanAdvice = parts.length ? `${parts.join('。')}。` : '没有发现需要额外推断的话外之意，按字面办即可。';
  return { ok: true, utterance: u, implicatures: confirmed, vetoed, insufficient, humanAdvice };
}

export const ELEVATION_SLOTS = Object.freeze(['rootPattern', 'dynamicUpgrade', 'crossRepoScope', 'revisitAntiPatterns']);

/** 强制上升思维门禁：4 个必答槽位缺任意一项就拦回 NEEDS_ELEVATION */
export function enforceElevationGate(proposal = {}) {
  const p = proposal && typeof proposal === 'object' ? proposal : {};
  const missing = ELEVATION_SLOTS.filter((k) => !filled(p[k]));
  if (missing.length) return { ok: false, verdict: 'NEEDS_ELEVATION', missing };
  return { ok: true, verdict: 'ELEVATED' };
}
