// core/belief_digest.mjs — 双时态 ATMS 知识消化核（零外部依赖 · 零相对 import（只用 node: 内置）· 可序列化可原子落盘 · <=175 行）
// Graphiti 双时态：每条信念带 validFrom / validTo（null = 仍有效）；新旧冲突由代码确定性判定，不靠 LLM 猜新鲜度。
// Tortoise 原文并存：信念必须带 verbatimRef（原文物证指针），没有物证的“知识”一律拒收。
// ATMS 级联：撤销前提后，只有“再也没有任何有效前提支撑”的下游结论才失效，还有别的有效前提撑着的不误伤。
import fs from 'node:fs';
import path from 'node:path';
const str = (v) => String(v ?? '').trim();
const isActive = (b) => b && b.validTo === null;
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const shaped = (s) => isRec(s) && isRec(s.beliefs) && isRec(s.active) && Array.isArray(s.quarantine) && Array.isArray(s.rejected);

/** 空信念库：beliefs 全量（含已失效的历史）、active 当前有效、quarantine 待审、rejected 被拒。可 JSON 序列化。 */
export function createBeliefStore() {
  return { beliefs: {}, active: {}, quarantine: [], rejected: [] };
}

/** 登记一条信念。缺 verbatimRef 拒收；同 scope 已有不同 claim 的有效信念时，旧的 validTo=now（确定性取代）。 */
export function assertBelief(store, { id, claim, scope, validFrom, verbatimRef, derivedFrom = [], supportGroups, now } = {}) {
  if (!str(verbatimRef)) return { ok: false, error: 'MISSING_VERBATIM_REF' };
  if (!str(id) || !str(claim) || !str(scope)) return { ok: false, error: 'MISSING_FIELDS' };
  if (Object.hasOwn(store.beliefs, id)) return { ok: false, error: 'DUPLICATE_ID' };
  if (isActive(store.active[scope]) && store.active[scope].claim === claim) return { ok: false, error: 'SAME_CLAIM_ACTIVE' };
  const t = now ?? validFrom ?? 0;
  const superseded = [];
  for (const [sc, old] of Object.entries(store.active)) {
    if (sc === scope && isActive(old) && old.claim !== claim) {
      old.validTo = t;
      delete store.active[sc];
      superseded.push(old.id);
    }
  }
  const groups = Array.isArray(supportGroups) ? supportGroups.filter(Array.isArray).map((g) => g.map(str).filter(Boolean)).filter((g) => g.length) : [];
  const belief = {
    id, claim, scope, validFrom: validFrom ?? t, validTo: null, recordedAt: t,
    verbatimRef: str(verbatimRef), derivedFrom: [...derivedFrom],
    ...(groups.length ? { supportGroups: groups } : {}),
  };
  store.beliefs[id] = belief;
  store.active[scope] = belief;
  return { ok: true, belief, superseded };
}

/** 一条信念依赖的全部前提 id（derivedFrom ∪ supportGroups 展平），用来沿反向边找下游 */
const premisesOf = (b) => [...b.derivedFrom, ...(Array.isArray(b.supportGroups) ? b.supportGroups.flat() : [])];
/** 是否仍被撑着：derivedFrom 任一前提有效（旧语义 some），或 supportGroups 中至少一整组前提全部有效（(A∧B)∨(C∧D)：组内 every，组间 some）。
 *  没有任何前提的根信念不属于“被推出来的”，不参与级联 */
function stillSupported(store, b) {
  const on = (pid) => isActive(store.beliefs[pid]);
  return b.derivedFrom.some(on) || (Array.isArray(b.supportGroups) && b.supportGroups.some((g) => g.length > 0 && g.every(on)));
}

/**
 * ATMS 级联信念修正：premiseId 标 validTo=now，然后沿 derivedFrom 反向 BFS。
 * 下游结论只有在“所有前提都已失效”时才跟着失效；还剩一个有效前提就保留（preservedIds）。
 */
export function retractPremise(store, premiseId, now) {
  if (!shaped(store)) return { ok: false, error: 'INVALID_STORE', retractedIds: [], preservedIds: [] };
  const root = store.beliefs[premiseId];
  if (!isActive(root)) return { ok: false, error: 'NOT_ACTIVE', retractedIds: [], preservedIds: [] };
  const kill = (b) => { b.validTo = now; if (store.active[b.scope] === b) delete store.active[b.scope]; };
  kill(root);
  const retractedIds = [premiseId];
  const preserved = new Set();
  const queue = [premiseId];
  while (queue.length) {
    const cur = queue.shift();
    for (const b of Object.values(store.beliefs)) {
      if (!isActive(b) || !premisesOf(b).includes(cur)) continue;
      if (stillSupported(store, b)) { preserved.add(b.id); continue; }
      kill(b);
      preserved.delete(b.id);
      retractedIds.push(b.id);
      queue.push(b.id);
    }
  }
  return { ok: true, retractedIds, preservedIds: [...preserved].filter((id) => isActive(store.beliefs[id])) };
}

/**
 * 外部资料隔离区：先进 quarantine，必须有 verbatimRef 且 counterfactualFn(item) 返回 { passed: true } 才转正。
 * 反事实考官抛错一律按不通过处理；不通过留在 rejected，绝不污染 active。
 */
export function quarantineAndDigest(store, item, counterfactualFn, now) {
  if (!shaped(store)) return { ok: false, error: 'INVALID_STORE' };
  store.quarantine.push(item);
  const leave = () => { const i = store.quarantine.indexOf(item); if (i >= 0) store.quarantine.splice(i, 1); };
  if (!str(item?.verbatimRef)) {
    leave(); store.rejected.push({ item, stage: 'verbatim' });
    return { ok: false, stage: 'verbatim', error: 'MISSING_VERBATIM_REF' };
  }
  let verdict = null;
  try { verdict = typeof counterfactualFn === 'function' ? counterfactualFn(item) : null; } catch { verdict = null; }
  if (verdict?.passed !== true) {
    leave(); store.rejected.push({ item, stage: 'counterfactual', reason: verdict?.reason ?? 'not_passed' });
    return { ok: false, stage: 'counterfactual' };
  }
  const r = assertBelief(store, { ...item, now });
  leave();
  if (!r.ok) { store.rejected.push({ item, stage: 'assert', reason: r.error }); return { ok: false, stage: 'assert', error: r.error }; }
  return { ok: true, stage: 'digested', belief: r.belief, superseded: r.superseded };
}

/** 只读快照：当前有效信念 + 全部历史 + 隔离/拒收计数 */
export function snapshotBeliefs(store) {
  if (!shaped(store)) return { ok: false, error: 'INVALID_STORE' };
  return {
    active: Object.values(store.active),
    history: Object.values(store.beliefs),
    quarantined: store.quarantine.length,
    rejected: store.rejected.length,
  };
}

/** 原子落盘：先写同目录临时文件再 rename，中途崩溃也不会留下半截 beliefs.json；形状不对直接抛错不落盘。 */
export function saveBeliefStore(filePath, store) {
  if (!shaped(store)) throw new Error('BELIEF_STORE_BAD_SHAPE');
  const file = path.resolve(String(filePath));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  return { ok: true, file, active: Object.keys(store.active).length, history: Object.keys(store.beliefs).length };
}

/**
 * 读盘：文件不存在 => 空库；坏 JSON / 形状不对 => 抛错（不静默吞成空库，否则下次保存会覆盖丢历史）。
 * JSON 往返会把 active[scope] 与 beliefs[id] 拆成两份拷贝，这里重新指回同一对象，撤销/取代才不会只改一份。
 */
export function loadBeliefStore(filePath) {
  let text;
  try { text = fs.readFileSync(path.resolve(String(filePath)), 'utf8'); } catch (e) {
    if (e?.code === 'ENOENT') return createBeliefStore();
    throw e;
  }
  let s;
  try { s = JSON.parse(text); } catch (e) { throw new Error(`BELIEF_STORE_CORRUPT: ${e.message}`); }
  if (!shaped(s)) throw new Error('BELIEF_STORE_BAD_SHAPE');
  for (const [scope, b] of Object.entries(s.active)) {
    if (!isRec(b) || !str(b.id) || b.scope !== scope) throw new Error('BELIEF_STORE_BAD_SHAPE');
    if (isRec(s.beliefs[b.id])) s.active[scope] = s.beliefs[b.id]; else s.beliefs[b.id] = b;
  }
  return s;
}
