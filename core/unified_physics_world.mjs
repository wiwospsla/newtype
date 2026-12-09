// core/unified_physics_world.mjs — 统一物理世界引擎核（纯计算，零 import，不写盘）
// ① CPU 256-bit HDC：hdcEncode / hdcBind / hdcUnbind(=XOR，比特级可逆) / hdcDistance(popcount/256) / hdcBundle(多数投票，偶数平局用 tieSeed 的对应比特确定性破平局)
// ② 5 层世界：horizon(视界/能力) · entities(多膜实体) · membranes(观测权重 h_k，先归一化 Σh=1) · edges(跨膜因果边) · blindHoles(显式 sorry 洞) + 单调 version
//    观测器：yHat = h·x，r = y - yHat，M = 1 + e/(1+e) + l/(2(1+l)) ∈ [1,2.5)；惯性 x_j' = clamp(x_j + r·h_j/M)；exactPutGet：x' = x + ((y-yHat)/(b-yHat))·(b·1 - x)，写完 get 精确读回 y
// ③ 平衡传播：w' = w + η(0.9Δ - |Δ|w)，Δ = s_u^n·s_v^n - s_u^f·s_v^f；|w'| <= max(|w|, 0.9)，Δ=0 精确零更新
// ④ compressWorldSeed（get 方向最小充分种子）+ computeGlobalIntegrity

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const nonNegInt = (v) => Math.max(0, Math.floor(num(v, 0)));
const list = (v) => (Array.isArray(v) ? v : []);
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const WORDS = 8; // 8 × 32 = 256 bit
const USABLE_LIFECYCLE = new Set(['active', 'ready']);
export const MEMBRANE_NAMES = ['spatial', 'mass', 'lod', 'affordance', 'requirement', 'preference']; // 空间 / 物理质量 / LOD 白模 / 可供性 / 规范需求 / 主观偏好

// ───────────────────────── ① HDC 256-bit ─────────────────────────
const hash32 = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; };
const popcount = (x) => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); x = (x + (x >>> 4)) & 0x0f0f0f0f; return Math.imul(x, 0x01010101) >>> 24; };
const hex = (v) => Array.from(v, (x) => x.toString(16).padStart(8, '0')).join('');

/** 任意字符串/坐标/膜名 → 稳定的 Uint32Array(8)：FNV-1a 取种子，再按 golden-ratio 步进过 murmur3 终混（确定性、位间近似独立） */
export function hdcEncode(seed) {
  const s = typeof seed === 'string' ? seed : (JSON.stringify(seed) ?? String(seed));
  let st = hash32(s); const out = new Uint32Array(WORDS);
  for (let i = 0; i < WORDS; i++) {
    st = (st + 0x9e3779b9) >>> 0; let z = st;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b); z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35); out[i] = z ^ (z >>> 16);
  }
  return out;
}
export function hdcBind(a, b) { const o = new Uint32Array(WORDS); for (let i = 0; i < WORDS; i++) o[i] = a[i] ^ b[i]; return o; }
export const hdcUnbind = (c, b) => hdcBind(c, b); // XOR 自逆：unbind(bind(a,b), b) === a（比特级）
export function hdcDistance(a, b) { let d = 0; for (let i = 0; i < WORDS; i++) d += popcount((a[i] ^ b[i]) >>> 0); return d / (WORDS * 32); }
/** 多数投票叠加；票数恰好平局（偶数票）时该位取破平局向量的对应比特：无偏、纯函数可复现。
 *  破平局种子 = tieSeed + round + 票数 + 规范化输入摘要（各向量 hex 排序后哈希，与输入顺序无关）⇒ 不同输入/不同轮次的平局位互不相关；第二参数兼容直接传字符串 tieSeed */
export function hdcBundle(vectors = [], opts = {}) {
  const { tieSeed = 'tie', round = 0 } = typeof opts === 'string' ? { tieSeed: opts } : (opts ?? {});
  const vs = list(vectors); const n = vs.length; const out = new Uint32Array(WORDS);
  const tie = hdcEncode(`${tieSeed}|r${Math.trunc(num(round, 0))}|n${n}|${hash32(vs.map((v) => hex(v)).sort().join(',')).toString(16)}`);
  for (let i = 0; i < WORDS; i++) {
    let w = 0;
    for (let b = 0; b < 32; b++) {
      let c = 0; for (const v of vs) c += (v[i] >>> b) & 1;
      const bit = 2 * c > n ? 1 : 2 * c < n ? 0 : (tie[i] >>> b) & 1;
      w |= bit << b;
    }
    out[i] = w >>> 0;
  }
  return out;
}

// ───────────────────────── ② 5 层世界 + 多膜观测器 ─────────────────────────
/** 权重归一化 Σh = 1（负权截 0；全 0 退化为均匀）：防未归一化时 Σh² > 1 导致残差反转 */
const normW = (w, n) => {
  const a = Array.from({ length: n }, (_, i) => Math.max(0, num(list(w)[i], 0))); const s = a.reduce((p, c) => p + c, 0);
  return s > 0 ? a.map((v) => v / s) : a.map(() => 1 / n);
};
const dot = (h, x) => h.reduce((p, c, i) => p + c * x[i], 0);
const defaultMembranes = (n) => {
  const one = (i) => Array.from({ length: n }, (_, j) => (j === i % n ? 1 : 0));
  return { spatial: one(0), mass: one(1), lod: one(2), affordance: one(3), requirement: one(0).map((v, j) => (j < 2 ? 1 : 0)), preference: one(2).map((v, j) => (j >= 2 ? 1 : 0)) };
};

export function createPhysicsWorld({ id = 'world', selfLocation = null, humanGoal = '', capabilities = [] } = {}) {
  return { id: String(id), horizon: { selfLocation, humanGoal: String(humanGoal), capabilities: list(capabilities).map(String) }, entities: new Map(), membranes: new Map(), edges: [], blindHoles: [], version: 0 };
}

/** 登记实体 + 自动挂 6 膜（可用 membranes:{name:权重} 追加/覆盖，如 vision/taste/mechanics）；Gibson 可供性 = affordances ∩ capabilities ∩ permitted ∩ lifecycleUsable */
export function upsertWorldEntity(world, { id, kind = 'object', latent = [0.5, 0.5, 0.5, 0.5], affordances = [], permitted = true, lifecycle = 'active', lod = 100, reqRef = '', membranes = {} } = {}) {
  const eid = String(id ?? '').trim();
  if (!eid) return { ok: false, error: 'ENTITY_ID_REQUIRED' };
  const x = (list(latent).length ? list(latent) : [0.5, 0.5, 0.5, 0.5]).map((v) => clamp(num(v, 0.5), 0, 1)); const n = x.length;
  const hs = {}; for (const [k, w] of Object.entries({ ...defaultMembranes(n), ...(membranes ?? {}) })) hs[k] = normW(w, n);
  const aff = [...new Set(list(affordances).map(String))];
  const usable = permitted === true && USABLE_LIFECYCLE.has(String(lifecycle));
  const gibson = usable ? aff.filter((a) => world.horizon.capabilities.includes(a)) : [];
  const ent = { id: eid, kind: String(kind), latent: x, affordances: aff, permitted: permitted === true, lifecycle: String(lifecycle), lod: num(lod, 100), reqRef: String(reqRef ?? ''), usable, gibson, mass: 1, observed: 0, sig: hdcEncode(`${kind}:${eid}`) };
  world.entities.set(eid, ent); world.membranes.set(eid, hs);
  const holeId = `${eid}:NO_REQ_REF`; world.blindHoles = world.blindHoles.filter((h) => h.id !== holeId);
  if (!ent.reqRef) world.blindHoles.push({ id: holeId, entityId: eid, sorry: 'NO_REQ_REF' }); // 无规范出处 = 显式 sorry 盲区洞，不假装知道
  world.version++;
  return { ok: true, entity: ent, membranes: Object.keys(hs) };
}

/** 登记跨膜因果边（u→v，权重 w ∈ [-1,1]）；去重（同 u|v 覆盖） */
export function linkWorldEdge(world, { from, to, w = 0 } = {}) {
  const u = String(from ?? ''); const v = String(to ?? '');
  if (!u || !v) return { ok: false, error: 'EDGE_ENDPOINT_REQUIRED' };
  const e = world.edges.find((x) => x.u === u && x.v === v); const ww = clamp(num(w, 0), -1, 1);
  if (e) e.w = ww; else world.edges.push({ u, v, w: ww });
  world.version++;
  return { ok: true, edges: world.edges.length };
}

/** 读某实体某膜的预测读数（双向透镜 get） */
export function readMembrane(world, entityId, membrane) {
  const ent = world.entities.get(String(entityId)); const h = world.membranes.get(String(entityId))?.[membrane];
  return ent && h ? dot(h, ent.latent) : null;
}

/** 双向透镜 put：向某膜写入实测 y，更新共享潜态 x，并联动重算该实体其余全部膜的预测（见微知著） */
export function observeMembranePut(world, { entityId, membrane = null, membraneWeights = null, observed = 0.5, indepEvidenceCount = 0, verifiedLockCount = 0, exactPutGet = false } = {}) {
  const eid = String(entityId ?? ''); const ent = world.entities.get(eid);
  if (!ent) { world.blindHoles.push({ id: `${eid}:UNKNOWN_ENTITY`, entityId: eid, sorry: 'UNKNOWN_ENTITY' }); world.version++; return { ok: false, error: 'UNKNOWN_ENTITY' }; }
  const n = ent.latent.length; const reg = world.membranes.get(eid) ?? {};
  const h = normW(membraneWeights ?? (membrane ? reg[membrane] : null) ?? [1, 0, 0, 0], n);
  const y = clamp(num(observed, 0.5), 0, 1); const yHat = dot(h, ent.latent); const r = y - yHat;
  const e = nonNegInt(indepEvidenceCount); const l = nonNegInt(verifiedLockCount);
  const M = 1 + e / (1 + e) + l / (2 * (1 + l)); // 有界结合能质量 ∈ [1, 2.5)
  const before = ent.latent.slice();
  if (r !== 0) {
    if (exactPutGet === true) { const b = y > yHat ? 1 : 0; const t = r / (b - yHat); ent.latent = ent.latent.map((xj, j) => (h[j] > 0 ? clamp(xj + t * (b - xj), 0, 1) : xj)); } // 仅支撑集 h_j>0 的维度更新，正交维度(h_j=0)原值不动
    else ent.latent = ent.latent.map((xj, j) => clamp(xj + (r * h[j]) / M, 0, 1));
  }
  const yAfter = dot(h, ent.latent);
  ent.mass = M; ent.observed++; world.version++;
  const linkedPredictions = {}; for (const k of Object.keys(reg)) linkedPredictions[k] = r6(readMembrane(world, eid, k));
  return { ok: true, entityId: eid, membrane, mode: exactPutGet === true ? 'EXACT_PUTGET' : 'INERTIAL', yHat, residual: r, mass: M, yAfter, errBefore: r * r, errAfter: (y - yAfter) ** 2, latentBefore: before, latent: ent.latent.slice(), linkedPredictions, version: world.version };
}

// ───────────────────────── ②b 共享活世界注册表（纯内存 Map 单例，零写盘） ─────────────────────────
const SHARED_WORLDS = new Map();
/** 同 key 永远返回同一个活世界实例：coder 微内核 / 网关 / 管理端共用，绝不各 new 各的。已存在时只并入 capabilities、补空 selfLocation，绝不覆盖实体与 version */
export function getSharedPhysicsWorld(key = 'default', opts = {}) {
  const k = String(key ?? 'default') || 'default'; const o = opts ?? {}; let w = SHARED_WORLDS.get(k);
  if (!w) { w = createPhysicsWorld({ id: k, ...o }); SHARED_WORLDS.set(k, w); return w; }
  for (const c of list(o.capabilities).map(String)) if (!w.horizon.capabilities.includes(c)) w.horizon.capabilities.push(c);
  if (w.horizon.selfLocation == null && o.selfLocation != null) w.horizon.selfLocation = o.selfLocation;
  return w;
}
/** 丢弃某 key 的共享世界（下次 get 重新创建）；返回是否真的删掉了 */
export function resetSharedPhysicsWorld(key = 'default') { return SHARED_WORLDS.delete(String(key ?? 'default') || 'default'); }

// ───────────────────────── ③ 无显卡平衡传播（Free vs Nudged） ─────────────────────────
/** 每条边 Δ = s_u^n·s_v^n - s_u^f·s_v^f（状态夹到 [0,1] ⇒ Δ ∈ [-1,1]）；w' = w + η(0.9Δ - |Δ|w)；η 夹到 [0,1] ⇒ |w'| <= max(|w|, 0.9) 永不饱和爆炸 */
export function applyEquilibriumProp(world, { freeStates = {}, nudgedStates = {}, eta = 0.2, mode = 'cumulative' } = {}) {
  const lr = clamp(num(eta, 0.2), 0, 1); const s = (m, k) => clamp(num(m?.[k], 0), 0, 1); const updated = []; const cumulative = mode !== 'incremental';
  for (const ed of world.edges) {
    const delta = s(nudgedStates, ed.u) * s(nudgedStates, ed.v) - s(freeStates, ed.u) * s(freeStates, ed.v);
    const before = ed.w;
    if (cumulative) { // 默认累计模式（无二周期振荡闭式，忽略 eta）：w_t = (w0 + 0.9ΣΔ)/(1 + Σ|Δ|)；|w_t| <= max(|w0|,0.9)；Δ=0 精确零更新；边权被外部改写则以新值重开累计
      if (delta !== 0) {
        if (!ed.acc || ed.acc.w !== before) ed.acc = { w0: before, sumDelta: 0, sumAbsDelta: 0, w: before };
        const a = ed.acc; a.sumDelta += delta; a.sumAbsDelta += Math.abs(delta); const bound = Math.max(Math.abs(a.w0), 0.9);
        ed.w = clamp((a.w0 + 0.9 * a.sumDelta) / (1 + a.sumAbsDelta), -bound, bound); a.w = ed.w;
      }
      updated.push({ u: ed.u, v: ed.v, delta, before, after: ed.w, step: ed.w - before, sumDelta: ed.acc?.sumDelta ?? 0, sumAbsDelta: ed.acc?.sumAbsDelta ?? 0 }); continue;
    }
    const bound = Math.max(Math.abs(ed.w), 0.9);
    ed.w = clamp(before + lr * (0.9 * delta - Math.abs(delta) * before), -bound, bound);
    updated.push({ u: ed.u, v: ed.v, delta, before, after: ed.w, step: ed.w - before });
  }
  if (updated.some((x) => x.step !== 0)) world.version++;
  return { ok: true, eta: lr, updated, maxAbsW: world.edges.reduce((p, c) => Math.max(p, Math.abs(c.w)), 0) };
}

// ───────────────────────── ④ 全局总览 + 浓缩种子 ─────────────────────────
export function computeGlobalIntegrity(world) {
  const n = world.entities.size; const holes = world.blindHoles.length;
  const dangling = world.edges.filter((e) => !world.entities.has(e.u) || !world.entities.has(e.v)).length;
  const integrity = n === 0 ? 0 : r6(n / (n + holes + dangling));
  return { ok: holes === 0 && dangling === 0 && n > 0, integrity, entityCount: n, blindHoleCount: holes, danglingEdges: dangling, version: world.version };
}

/** get 方向最小充分种子：视界定位 + 实体数 + 平均质量 + 盲区洞 + 焦点实体可供性/联动预测 + 全体实体 HDC 叠加签名（只读，不改世界） */
export function compressWorldSeed(world, { focusEntityId = null } = {}) {
  const ents = [...world.entities.values()]; const sel = world.horizon.selfLocation;
  const located = (typeof sel === 'string' && sel.trim() !== '') || (sel !== null && typeof sel === 'object' && Object.keys(sel).length > 0);
  const f = focusEntityId == null ? null : world.entities.get(String(focusEntityId));
  const focus = f ? { id: f.id, affordances: f.gibson.slice(), blocked: f.affordances.filter((a) => !f.gibson.includes(a)), predictions: Object.fromEntries(Object.keys(world.membranes.get(f.id) ?? {}).map((k) => [k, r6(readMembrane(world, f.id, k))])) } : null;
  return { id: world.id, version: world.version, located, selfLocation: sel, humanGoal: world.horizon.humanGoal, entityCount: ents.length, avgMass: ents.length ? r6(ents.reduce((p, c) => p + c.mass, 0) / ents.length) : 1, blindHoles: world.blindHoles.map((h) => h.id), edgeCount: world.edges.length, integrity: computeGlobalIntegrity(world).integrity, focus, signature: hex(hdcBundle(ents.map((x) => x.sig), `seed:${world.id}`)) };
}
