// core/living_world_atlas.mjs — 多世界模型联邦：自主运转（因果信念传播 / 重叠涌现新领域 / 盲区觅食）+ 按态读出使用世界（只读）
// 零相对 import（仅 node:fs / node:path）。主观逻辑三元信念 {b,d,u}（b+d+u=1）；独立 ref 累积融合；跨界涌现强制 CALICO 打折防过自信。
import fs from 'node:fs';
import path from 'node:path';

export const SOURCE_RELIABILITY = Object.freeze({ physical_test: 0.95, rfc_spec: 0.90, wiki_doc: 0.75, experience: 0.50, guess: 0.15 });
export const CALICO_OVERLAP_DISCOUNT = 0.7;
/** 5 大世界模型分类：物理因果 / 结构拓扑 / 社会认知 / 时间事件 / 规范边界（非法值一律回落 physical_causal） */
export const WORLD_MODEL_TYPES = Object.freeze(['physical_causal', 'structural_topo', 'social_epistemic', 'temporal_event', 'normative_boundary']);
const U_FLOOR = 0.45; // 涌现节点的最低不确定度：新规律在外部验证前不许装熟
const U_CONFLICT = 0.6;
const EMERGENT = 'emergent:';

const r6 = (x) => Math.round(x * 1e6) / 1e6;
const clamp01 = (x) => { const n = Number(x); return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0; };
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const strs = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const uniq = (a) => [...new Set(a)];
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const allNodes = (atlas) => Object.values(atlas.worlds).flatMap((w) => Object.values(w.nodes));
const concepts = (n) => uniq([...n.tags, ...n.pre, ...n.post].map((c) => c.toLowerCase()));
const validAtlas = (a) => isRec(a) && isRec(a.worlds);
const normType = (t) => (WORLD_MODEL_TYPES.includes(t) ? t : 'physical_causal');
const T_MODES = ['reducible', 'instances', 'default', 'all'];
const cons = (n) => (Array.isArray(n.constraints) ? n.constraints : []);
const getNode = (atlas, dom, id) => (Object.hasOwn(atlas.worlds, dom) && Object.hasOwn(atlas.worlds[dom].nodes, id) ? atlas.worlds[dom].nodes[id] : undefined);
const opposes = (x, y) => y === `!${x}` || x === `!${y}` || (x.startsWith('forbid:') && y === `require:${x.slice(7)}`) || (x.startsWith('require:') && y === `forbid:${x.slice(8)}`);
/** 两节点约束里直接互斥的条目（'x' vs '!x'、'forbid:x' vs 'require:x'） */
const constraintClash = (a, b) => uniq(cons(a).flatMap((x) => cons(b).filter((y) => opposes(x, y)).map((y) => `${x}≠${y}`)));
const pruneHoles = (atlas) => { if (Array.isArray(atlas.sorryHoles)) atlas.sorryHoles = atlas.sorryHoles.filter((h) => getNode(atlas, h.domain, h.id)?.isSorry === true); };

export function createWorldAtlas() { return { version: 1, worlds: {}, overlaps: [], foragingQueue: [], ticks: 0 }; }

/** 读盘：缺文件 / 坏 JSON / 形状不对 => 安全空联邦（这是契约里的显式降级，不是吞错：调用方可凭 worlds 为空识别） */
export function loadWorldAtlas(file) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return createWorldAtlas(); }
  if (!validAtlas(raw)) return createWorldAtlas();
  const worlds = {};
  for (const [d, w] of Object.entries(raw.worlds)) if (isRec(w) && isRec(w.nodes)) worlds[d] = { nodes: w.nodes };
  return { ...createWorldAtlas(), ...raw, worlds, overlaps: Array.isArray(raw.overlaps) ? raw.overlaps : [], foragingQueue: Array.isArray(raw.foragingQueue) ? raw.foragingQueue : [], ticks: Number(raw.ticks) || 0 };
}

/** 原子写盘：tmp + renameSync，半截文件永不出现 */
export function saveWorldAtlas(file, atlas) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(atlas, null, 1), 'utf8');
  fs.renameSync(tmp, file);
  return { ok: true, file };
}

// ---- 主观逻辑：opinion(b,d) 归一出 u；cumulative fusion 对独立证据累积 ----
function opinion(b, d) {
  let bb = clamp01(b); let dd = clamp01(d);
  const s = Math.max(1, bb + dd); bb /= s; dd /= s; // b+d 超 1 时按比例压回，u 不会为负
  bb = r6(bb); dd = r6(dd);
  return { b: bb, d: dd, u: r6(1 - bb - dd) };
}
function fuse(a, w) {
  const k = a.u + w.u - a.u * w.u;
  if (k < 1e-12) return opinion((a.b + w.b) / 2, (a.d + w.d) / 2);
  return opinion((a.b * w.u + w.b * a.u) / k, (a.d * w.u + w.d * a.u) / k);
}
const setReliability = (n) => { n.reliability = r6(Math.max(0, n.epistemic.b - n.epistemic.d) * (n.upstreamRefuted ? 0.5 : 1)); };
const refuted = (n) => n.epistemic.d > n.epistemic.b;
const hasTag = (n, c) => n.tags.some((t) => t.toLowerCase() === c);

/** 写入/融合一个世界节点：缺 domain/id/ref 拒收；不同 ref 才算独立证据（同 ref 重复提交不重复计票） */
export function upsertWorldNode(atlas, domain, { id, label, pre = [], action = '', post = [], tags = [], constraints = [], sourceTier = 'experience', ref = '', supports = true, extendability = 0.5, worldType } = {}) {
  const dom = str(domain); const nid = str(id); const rf = str(ref);
  if (!validAtlas(atlas) || !dom || !nid || !rf || dom === '__proto__' || nid === '__proto__') return { ok: false, error: 'INVALID_WORLD_NODE' };
  const rel = SOURCE_RELIABILITY[sourceTier] ?? 0.15;
  const world = (atlas.worlds[dom] ??= { nodes: {} });
  const old = world.nodes[nid];
  const wt = worldType === undefined ? normType(old?.worldType) : normType(worldType); // 未传 = 沿用旧分类；传了非法值 = 回落 physical_causal
  const ev = supports === false ? { b: 0, d: rel, u: r6(1 - rel) } : { b: rel, d: 0, u: r6(1 - rel) };
  const epistemic = !old ? ev : old.refs.includes(rf) ? old.epistemic : fuse(old.epistemic, ev);
  const edges = [...strs(pre).map((p) => ({ type: 'causes', from: p, to: nid })), ...(supports === false ? [{ type: 'refutes', from: rf, to: nid }] : [])];
  const n = { id: nid, domain: dom, label: str(label) || old?.label || nid, pre: strs(pre), action: str(action), post: strs(post), tags: strs(tags),
    sourceTier: SOURCE_RELIABILITY[sourceTier] === undefined ? 'guess' : sourceTier, epistemic, extendability: r6(clamp01(extendability)),
    refs: [...(old?.refs ?? []).filter((x) => x !== rf), rf].slice(-10), edges: uniq([...(old?.edges ?? []), ...edges].map((e) => JSON.stringify(e))).map((s) => JSON.parse(s)), upstreamRefuted: false,
    constraints: strs(constraints).length ? strs(constraints) : [...(old?.constraints ?? [])], isSorry: false, worldType: wt }; // 有真 ref 的写入 = 占坑被证实
  setReliability(n);
  world.nodes[nid] = n;
  return { ok: true, node: n };
}

/** 自主运转脉搏：① 因果信念传播 ② 重叠涌现新领域（CALICO 打折）③ 盲区觅食队列。每次整体重算，幂等。 */
export function tickAtlas(atlas, { now = Date.now(), uncertaintyThreshold = 0.45 } = {}) {
  if (!validAtlas(atlas)) return { ok: false, error: 'INVALID_ATLAS' };
  for (const w of Object.values(atlas.worlds)) { // ① 上游被证伪 => 下游级联降权（不动点迭代，环上无证伪源则不会自激）
    const ns = Object.values(w.nodes);
    for (const n of ns) n.upstreamRefuted = false;
    for (let pass = 0; pass <= ns.length; pass += 1) {
      let changed = false;
      const refutedSrc = new Map(); // 概念名/节点 id -> 被证伪的来源节点 id 集合
      for (const m of ns) if (refuted(m) || m.upstreamRefuted) for (const c of [m.id, ...(Array.isArray(m.post) ? m.post : [])]) { if (!refutedSrc.has(c)) refutedSrc.set(c, new Set()); refutedSrc.get(c).add(m.id); }
      for (const n of ns) {
        const up = n.pre.some((p) => p !== n.id && refutedSrc.has(p) && [...refutedSrc.get(p)].some((s) => s !== n.id));
        if (up !== n.upstreamRefuted) { n.upstreamRefuted = up; changed = true; }
      }
      if (!changed) break;
    }
    for (const n of ns) setReliability(n);
  }
  const doms = Object.keys(atlas.worlds).filter((d) => !d.startsWith(EMERGENT)).sort();
  const overlaps = []; const conflicts = []; const emergent = new Set();
  for (const n of allNodes(atlas)) n.gluingConflict = false;
  for (let i = 0; i < doms.length; i += 1) for (let j = i + 1; j < doms.length; j += 1) {
    const [A, B] = [doms[i], doms[j]];
    for (const nA of Object.values(atlas.worlds[A].nodes)) for (const nB of Object.values(atlas.worlds[B].nodes)) {
      const cb = new Set(concepts(nB));
      const shared = concepts(nA).filter((c) => cb.has(c));
      if (!shared.length || nA.isSorry || nB.isSorry) continue; // ② 无共享骨架 = 无重叠；未证实的 sorry 占坑不参与涌现
      const dE = `${EMERGENT}${A}+${B}`; const eid = `${nA.id}~${nB.id}`;
      const clash = constraintClash(nA, nB);
      if (clash.length) { // Typed 局部保真胶合：约束直接互斥 => 阻断伪涌现，撤掉旧涌现节点，双方标冲突
        nA.gluingConflict = true; nB.gluingConflict = true;
        if (atlas.worlds[dE]) { delete atlas.worlds[dE].nodes[eid]; if (!Object.keys(atlas.worlds[dE].nodes).length) delete atlas.worlds[dE]; }
        conflicts.push({ domains: [A, B], nodes: [nA.id, nB.id], shared, kind: 'constraint_clash', clashes: clash, proposal: `类型化胶合失败：区分 ${clash.join(' / ')} 在 ${A} 与 ${B} 中的适用条件，禁止直接涌现` });
        continue;
      }
      const conflict = refuted(nA) !== refuted(nB) && ((nA.action !== '' && nA.action === nB.action) || shared.some((c) => hasTag(nA, c) && hasTag(nB, c)));
      const w = (atlas.worlds[dE] ??= { nodes: {} });
      const d = Math.min(w.nodes[eid]?.epistemic?.d ?? 0, r6(1 - U_FLOOR)); // 夹住旧 d，保证新涌现节点 u >= U_FLOOR
      const b = Math.min(Math.floor(Math.min(nA.reliability, nB.reliability) * CALICO_OVERLAP_DISCOUNT * 1e6) / 1e6, r6(1 - U_FLOOR - d)); // 向下取整：绝不因舍入越过打折线
      const e = { id: eid, domain: dE, label: `${nA.label}×${nB.label}`, pre: shared, action: nA.action || nB.action, post: uniq([...nA.post, ...nB.post]), tags: uniq([...shared, 'emergent']),
        sourceTier: 'guess', provenance: 'emergent_overlap', epistemic: opinion(b, d), extendability: r6((nA.extendability + nB.extendability) / 2),
        refs: [`overlap:${A}/${nA.id}`, `overlap:${B}/${nB.id}`], edges: [], upstreamRefuted: false, gluingConflict: conflict };
      setReliability(e);
      w.nodes[eid] = e; emergent.add(dE);
      overlaps.push({ domains: [A, B], nodes: [nA.id, nB.id], shared, emergent: `${dE}/${eid}`, conflict });
      if (conflict) {
        nA.gluingConflict = true; nB.gluingConflict = true;
        conflicts.push({ domains: [A, B], nodes: [nA.id, nB.id], shared, proposal: `发明新区分谓词：区分 ${shared.join('/')} 在 ${A} 与 ${B} 中后果相反的适用条件` });
      }
    }
  }
  // ③ 盲区觅食队列：高 u / 上游被证伪 / 胶合冲突，按优先级排队（每次重算，幂等）
  const queue = allNodes(atlas).filter((n) => n.epistemic.u >= uncertaintyThreshold || n.upstreamRefuted || n.gluingConflict || n.isSorry === true).map((n) => ({
    domain: n.domain, id: n.id, u: n.epistemic.u, upstreamRefuted: n.upstreamRefuted, gluingConflict: Boolean(n.gluingConflict), isSorry: n.isSorry === true,
    reason: n.gluingConflict ? 'GLUING_CONFLICT' : n.upstreamRefuted ? 'UPSTREAM_REFUTED' : n.isSorry === true ? 'SORRY_HOLE' : 'HIGH_UNCERTAINTY',
    priority: r6(n.epistemic.u + (n.upstreamRefuted ? 0.3 : 0) + (n.gluingConflict ? 0.3 : 0) + (n.isSorry === true ? 0.5 : 0) + n.extendability * 0.1),
  })).sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id)).slice(0, 50);
  pruneHoles(atlas); // 已被真 ref 证实的占坑自动出洞清单
  atlas.overlaps = overlaps; atlas.gluingConflicts = conflicts; atlas.foragingQueue = queue; atlas.lastTickAt = Number(now);
  atlas.ticks += 1;
  return { ok: true, ticks: atlas.ticks, worldCount: Object.keys(atlas.worlds).length, emergentDomains: [...emergent].sort(), conflictsCount: conflicts.length, foragingCount: queue.length };
}

/** 外部条目精化进世界模型：有 ref => upsertWorldNode；无 ref 但有 id => isSorry 占坑（b=0,d=0,u=1,reliability=0），记入 sorryHoles，绝不冒充已证实 */
export function elaborateExternalIntoAtlas(atlas, domain, claims, { scope = domain, worldType } = {}) {
  const dom = str(domain);
  if (!validAtlas(atlas)) return { ok: false, error: 'INVALID_ATLAS' };
  if (!dom || dom === '__proto__' || !Array.isArray(claims)) return { ok: false, error: 'INVALID_ELABORATION_INPUT' };
  const sc = str(scope) || dom; let committed = 0; let sorryAdded = 0; const rejected = [];
  if (!Array.isArray(atlas.sorryHoles)) atlas.sorryHoles = [];
  claims.forEach((c, index) => {
    const id = isRec(c) ? str(c.id) : '';
    if (!id || id === '__proto__') { rejected.push({ index, error: 'INVALID_CLAIM' }); return; }
    if (str(c.ref)) {
      const r = upsertWorldNode(atlas, dom, { ...c, worldType: c.worldType ?? worldType });
      if (!r.ok) { rejected.push({ index, error: r.error }); return; }
      r.node.scope = sc; committed += 1; return;
    }
    const old = getNode(atlas, dom, id);
    if (old && old.isSorry !== true) { rejected.push({ index, id, error: 'ALREADY_ESTABLISHED' }); return; }
    const w = (atlas.worlds[dom] ??= { nodes: {} });
    w.nodes[id] = { id, domain: dom, label: str(c.label) || id, pre: strs(c.pre), action: str(c.action), post: strs(c.post), tags: strs(c.tags), constraints: strs(c.constraints), sourceTier: 'guess',
      epistemic: { b: 0, d: 0, u: 1 }, reliability: 0, extendability: r6(clamp01(c.extendability ?? 0.5)), refs: [], edges: [], upstreamRefuted: false, isSorry: true, scope: sc, worldType: normType(c.worldType ?? worldType) };
    if (!old) sorryAdded += 1;
    if (!atlas.sorryHoles.some((h) => h.domain === dom && h.id === id)) atlas.sorryHoles.push({ domain: dom, id, scope: sc });
  });
  pruneHoles(atlas);
  return { ok: true, committed, sorryAdded, rejected };
}

const tokens = (text) => {
  const s = String(text ?? '').toLowerCase(); const out = new Set();
  for (const w of s.match(/[a-z0-9]+(?:_[a-z0-9]+)*/g) ?? []) { out.add(w); for (const p of w.split('_')) if (p.length > 1) out.add(p); }
  for (const run of s.match(/[\u4e00-\u9fff]+/g) ?? []) for (let i = 0; i + 1 < run.length; i += 1) out.add(run.slice(i, i + 2));
  return out;
};

/** 按态读出使用世界：纯只读（绝不改 atlas），含刚涌现的新领域；affordances 只收高可靠且未被证伪的 */
export function readUmweltFromAtlas(atlas, { cues = [], intent = '', minReliability = 0.35, maxItems = 6, transparency = 'default' } = {}) {
  if (!validAtlas(atlas)) return { ok: false, readOnly: true, error: 'INVALID_ATLAS' };
  if (!T_MODES.includes(transparency)) return { ok: false, readOnly: true, error: 'INVALID_TRANSPARENCY' };
  const q = tokens([...(Array.isArray(cues) ? cues : [cues]), intent].join(' '));
  const cap = Math.max(1, Math.floor(Number(maxItems) || 6));
  const hits = [];
  for (const n of allNodes(atlas)) {
    const nt = tokens([n.id, n.label, n.action, ...n.pre, ...n.post, ...n.tags].join(' '));
    let score = 0; for (const t of q) if (nt.has(t)) score += 1;
    if (score > 0) hits.push({ n, score });
  }
  hits.sort((a, b) => b.score * (b.n.reliability + 0.01) - a.score * (a.n.reliability + 0.01) || a.n.id.localeCompare(b.n.id));
  const brief = ({ n, score }) => { // 透明度分级：reducible < instances < default < all（只读副本，绝不回写 atlas）
    const base = { domain: n.domain, id: n.id, label: n.label, isSorry: n.isSorry === true };
    if (transparency === 'reducible') return base;
    const inst = { ...base, pre: [...n.pre], post: [...n.post], constraints: [...cons(n)] };
    if (transparency === 'instances') return inst;
    const def = { ...inst, action: n.action, reliability: n.reliability, u: n.epistemic.u, extendability: n.extendability, score };
    return transparency === 'all' ? { ...def, ...structuredClone({ tags: n.tags, refs: n.refs, edges: n.edges, epistemic: n.epistemic }) } : def;
  };
  const emergent = (h) => h.n.provenance === 'emergent_overlap';
  const matched = new Set(hits.map((h) => h.n.domain));
  return {
    ok: true, readOnly: true, matchedDomains: uniq(hits.map((h) => h.n.domain)).sort(),
    affordances: hits.filter((h) => !emergent(h) && h.n.reliability >= minReliability && !h.n.upstreamRefuted && !refuted(h.n)).slice(0, cap).map(brief),
    emergentHints: hits.filter(emergent).slice(0, cap).map((h) => ({ ...brief(h), status: '待验证跨界规律' })),
    epistemicGaps: hits.filter((h) => h.n.epistemic.u >= 0.45 || h.n.upstreamRefuted || h.n.gluingConflict).slice(0, cap).map((h) => ({ ...brief(h), probe: `先外部验证：${h.n.label}（u=${h.n.epistemic.u}）` })),
    activeSorryHoles: allNodes(atlas).filter((n) => n.isSorry === true && matched.has(n.domain)).sort((a, b) => a.id.localeCompare(b.id)).slice(0, cap).map((n) => ({ ...brief({ n, score: hits.find((h) => h.n === n)?.score ?? 0 }), probe: `先求证（sorry 占坑，不可当已证实）：${n.label}` })),
  };
}

/** 纯只读摘要（供 API / MCP / UI） */
export function atlasSnapshot(atlas) {
  if (!validAtlas(atlas)) return { ok: false, readOnly: true, error: 'INVALID_ATLAS' };
  const domains = Object.entries(atlas.worlds).map(([domain, w]) => ({ domain, nodeCount: Object.keys(w.nodes).length, emergent: domain.startsWith(EMERGENT) })).sort((a, b) => a.domain.localeCompare(b.domain));
  const byWorldType = Object.fromEntries(WORLD_MODEL_TYPES.map((t) => [t, 0])); // 涌现节点是推导物，不算“已建起”的世界模型
  for (const [d, w] of Object.entries(atlas.worlds)) if (!d.startsWith(EMERGENT)) for (const n of Object.values(w.nodes)) byWorldType[normType(n.worldType)] += 1;
  return { ok: true, readOnly: true, version: atlas.version, ticks: atlas.ticks, worldCount: domains.length, nodeCount: allNodes(atlas).length, domains,
    byWorldType, missingWorldTypes: WORLD_MODEL_TYPES.filter((t) => byWorldType[t] === 0),
    emergentDomains: domains.filter((d) => d.emergent).map((d) => d.domain), overlapsCount: (atlas.overlaps ?? []).length, conflictsCount: (atlas.gluingConflicts ?? []).length,
    foragingCount: (atlas.foragingQueue ?? []).length, foragingTop: (atlas.foragingQueue ?? []).slice(0, 5) };
}

/** 后台空闲自转任务（R1）：只在 dataDir/world_atlas.json 已存在且读得出世界时 tick + 原子写回；缺文件不新建，坏盘/空联邦不覆盖原文件 */
export function atlasIdleTask(dataDir) {
  const file = path.join(dataDir, 'world_atlas.json');
  return { id: 'atlas_tick', riskLevel: 'R1', run: ({ now = Date.now() } = {}) => {
    if (!fs.existsSync(file)) return { skipped: 'NO_FILE' };
    const atlas = loadWorldAtlas(file);
    if (!Object.keys(atlas.worlds).length) return { skipped: 'EMPTY_OR_BAD' };
    const r = tickAtlas(atlas, { now }); saveWorldAtlas(file, atlas); return r;
  } };
}
