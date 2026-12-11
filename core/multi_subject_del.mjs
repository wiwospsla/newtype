// core/multi_subject_del.mjs — 通用多主体动态认知逻辑（DEL 精简版 · 领域无关 · 零 import · <=170 行）
// 同一套函数驱动任意行业，只换"主体包"和"事实文本"：
//   小说：角色 / 剧本     医院：医生 / 化验单     工程：agent / 文件     商家：店员 / 价目表与红线
// 三个动作：createDelWorld 建主体 → applyDelEvent 广播事件并记录信息差 → checkSubjectCoherence 物理拦越界。
export const DEL_CONTRACT = Object.freeze({
  version: 1,
  subject: ['id', 'role', 'knows', 'blindSpots', 'goals', 'redlines'],
  event: { required: ['fact', 'verbatimRef'], optional: ['observers', 'secretFrom'] },
  visibility: 'observers 非空只给 observers（再扣掉 secretFrom）；observers 为空且 secretFrom 非空则给"不在 secretFrom 里"的主体；两者都空则无人知晓',
  violations: ['KNOWLEDGE_LEAK', 'REDLINE_BREACH'],
  rule: 'reliesOn 里出现主体 knows 没有的事实 = 偷看上帝视角；action/touches 命中 redlines = 撞红线',
});

const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const strs = (v) => (Array.isArray(v) ? v : []).map((x) => String(x ?? '').trim()).filter(Boolean);
const uniq = (a) => [...new Set(a)];
const subjectsOf = (world) => (isRec(world) && Array.isArray(world.subjects) ? world.subjects : null);

/** 建世界：subjects 按 id 去重（先到先得），缺 id 的丢弃；返回纯 JSON 结构，可直接落盘 */
export function createDelWorld(domain, subjects = []) {
  const seen = new Set();
  const list = [];
  for (const s of Array.isArray(subjects) ? subjects : []) {
    const id = isRec(s) ? String(s.id ?? '').trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    list.push({ id, role: String(s.role ?? ''), knows: uniq(strs(s.knows)), blindSpots: uniq(strs(s.blindSpots)), goals: strs(s.goals), redlines: strs(s.redlines) });
  }
  return { domain: String(domain ?? ''), subjects: list, events: [] };
}

/** 广播一条事实：知情者写进 knows，其余人在 blindSpots 记信息差；缺 fact 或缺 verbatimRef 一律拒收 */
export function applyDelEvent(world, { fact, observers = [], secretFrom = [], verbatimRef } = {}) {
  const f = String(fact ?? '').trim();
  const ref = String(verbatimRef ?? '').trim();
  const list = subjectsOf(world);
  if (!list || !f || !ref) return { ok: false, error: 'INVALID_EVENT' };
  const obs = strs(observers);
  const secret = strs(secretFrom);
  const sees = (id) => (obs.length ? obs.includes(id) && !secret.includes(id) : secret.length ? !secret.includes(id) : false);
  const informed = [];
  const uninformed = [];
  for (const s of list) {
    if (sees(s.id)) {
      informed.push(s.id);
      if (!s.knows.includes(f)) s.knows.push(f);
      s.blindSpots = s.blindSpots.filter((x) => x !== f);
    } else {
      uninformed.push(s.id);
      if (!s.knows.includes(f) && !s.blindSpots.includes(f)) s.blindSpots.push(f);
    }
  }
  if (Array.isArray(world.events)) world.events.push({ fact: f, verbatimRef: ref, informed, uninformed });
  return { ok: true, fact: f, informed, uninformed, infoGapCount: uninformed.length };
}

/** 主体动手前自检：依赖的事实必须在 knows 里；动作/触碰对象不许碰红线 */
export function checkSubjectCoherence(world, subjectId, { action = '', reliesOn = [], touches = [] } = {}) {
  const id = String(subjectId ?? '').trim();
  const s = (subjectsOf(world) ?? []).find((x) => x.id === id);
  if (!s) return { ok: false, error: 'UNKNOWN_SUBJECT' };
  const violations = [];
  for (const fact of uniq(strs(reliesOn))) {
    if (!s.knows.includes(fact)) violations.push({ type: 'KNOWLEDGE_LEAK', fact, knownGap: s.blindSpots.includes(fact) });
  }
  const act = String(action ?? '');
  const touched = strs(touches);
  for (const redline of s.redlines) {
    if (act.includes(redline)) violations.push({ type: 'REDLINE_BREACH', redline, via: 'action' });
    const hit = touched.find((t) => t.includes(redline));
    if (hit) violations.push({ type: 'REDLINE_BREACH', redline, via: 'touches', touched: hit });
  }
  return { ok: violations.length === 0, subjectId: s.id, violations };
}

// 严格一致：类型必须相同；undefined 不可序列化，只与 undefined 相等，绝不与 {} / null 混同
const sameValue = (a, b) => {
  if (typeof a !== typeof b) return false;
  if (a === undefined || b === undefined) return a === b;
  return JSON.stringify(a) === JSON.stringify(b);
};

/** 多模型并行抽取合并：缺非空 verbatimRef 的值拒入（rejectedNoEvidence）；同 slot 值一致 = AGREED；值不一致 = CONFLICT 并保留全部候选与原文指针，绝不多数票静默选一个 */
export function mergeVerifiedExtractions(claims = []) {
  const rejectedNoEvidence = [];
  const bySlot = new Map();
  for (const c of Array.isArray(claims) ? claims : []) {
    if (!isRec(c)) continue;
    const slot = String(c.slot ?? '').trim();
    const verbatimRef = String(c.verbatimRef ?? '').trim();
    if (!slot || !verbatimRef) { rejectedNoEvidence.push(c); continue; }
    if (!bySlot.has(slot)) bySlot.set(slot, []);
    bySlot.get(slot).push({ agentId: c.agentId, value: c.value, verbatimRef });
  }
  const merged = [];
  for (const [slot, list] of bySlot) {
    const same = list.every((x) => sameValue(x.value, list[0].value));
    merged.push(same
      ? { slot, status: 'AGREED', value: list[0].value, evidence: list.map((x) => ({ agentId: x.agentId, verbatimRef: x.verbatimRef })) }
      : { slot, status: 'CONFLICT', candidates: list });
  }
  return { merged, rejectedNoEvidence };
}

/** 跨行业内存演示（不写盘）：同一套函数跑医疗 / 小说 / 商家 / 合法放行 四个场景，供只读端点与 MCP 展示 */
export function delSelfCheck() {
  const med = createDelWorld('医疗', [{ id: '医生', role: 'doctor' }, { id: '检验科', role: 'lab' }]);
  const medEvent = applyDelEvent(med, { fact: '化验单:白细胞偏高', observers: ['检验科'], verbatimRef: 'lab#1' });
  const nov = createDelWorld('小说', [{ id: '主角', role: 'hero' }, { id: '反派', role: 'villain' }]);
  const novEvent = applyDelEvent(nov, { fact: '剧本:反派是主角的兄长', secretFrom: ['主角'], verbatimRef: 'outline#7' });
  const shop = createDelWorld('商家', [{ id: '店员', role: 'clerk', redlines: ['擅自打折'] }]);
  return {
    contract: DEL_CONTRACT,
    medical: { event: medEvent, check: checkSubjectCoherence(med, '医生', { action: '开抗生素', reliesOn: ['化验单:白细胞偏高'] }) },
    novel: { event: novEvent, check: checkSubjectCoherence(nov, '主角', { action: '当面质问', reliesOn: ['剧本:反派是主角的兄长'] }) },
    merchant: { check: checkSubjectCoherence(shop, '店员', { action: '给熟客擅自打折 50%' }) },
    allowed: { check: checkSubjectCoherence(med, '检验科', { action: '出具报告', reliesOn: ['化验单:白细胞偏高'] }) },
  };
}
