// cage-app/spiderweb_host.mjs — IVMU 零残留插件宿主 + “动的趋势→下一步延伸”潜在对象趋势引擎（零外部依赖 · 只读扫描）
// A. createSpiderwebHost：槽名开放（6 标准槽 + 任意自定义），按 provides/requires 自动织边，unmount 清掉 cleanup/监听/边/信息素。
// B. detectMotionTrends：不只看已改文件；邻域传播、跨视角张力、泡壁外侧冲击都算“动势能”，列出还没动但将被波及的潜在对象。
import fs from 'node:fs';
import path from 'node:path';
import { scanAllMovableNodes, measureBoundaryFlow, membraneLayerOf } from './topology_fiber.mjs';
import { scanRepoFacts } from '../tools/shishan_scanner.mjs';
import { composeGlobalGoodView } from '../core/cognitive_exoskeleton.mjs';
import { noteFault } from '../core/safe_io.mjs';

export const STD_SLOTS = ['retriever', 'ranker', 'planner', 'checker', 'learner', 'distiller'];
const PH_MIN = 0.05; const PH_MAX = 5.0;
const clampPh = (x) => Math.min(PH_MAX, Math.max(PH_MIN, x));
const r3 = (x) => Math.round(x * 1000) / 1000;
const arr = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);

export function createSpiderwebHost() {
  const plugins = new Map(); const edges = new Map(); const ph = new Map(); const listeners = new Map(); // listeners: evt -> Map(pluginId -> Set(fn))
  const key = (a, b) => `${a}->${b}`;
  const weave = (from, to, via) => { const k = key(from, to); if (!edges.has(k)) { edges.set(k, { from, to, via }); ph.set(k, 1); } };
  function unmount(id) {
    const p = plugins.get(id); if (!p) return false;
    try { if (typeof p.cleanup === 'function') p.cleanup(); } catch (e) { noteFault(`spiderweb_host.cleanup:${id}`, e, null); }
    for (const m of listeners.values()) m.delete(id);
    for (const [k, e] of [...edges]) if (e.from === id || e.to === id) { edges.delete(k); ph.delete(k); }
    plugins.delete(id); return true;
  }
  function mount(plugin) {
    const id = String(plugin?.id ?? '').trim(); const slot = String(plugin?.slot ?? '').trim();
    if (!id || !slot || typeof plugin.setup !== 'function') throw new Error('plugin 需要 id / slot / setup(api)');
    unmount(id); // 同 id 重挂：先拆干净
    const rec = { id, slot, provides: arr(plugin.provides), requires: arr(plugin.requires), cleanup: null };
    plugins.set(id, rec);
    for (const [oid, o] of plugins) {
      if (oid === id) continue;
      for (const c of rec.requires) if (o.provides.includes(c)) weave(oid, id, c);
      for (const c of rec.provides) if (o.requires.includes(c)) weave(id, oid, c);
    }
    const api = { id, slot,
      on(evt, fn) { if (typeof fn !== 'function') return; const m = listeners.get(evt) ?? new Map(); const s = m.get(id) ?? new Set(); s.add(fn); m.set(id, s); listeners.set(evt, m); },
      emit: (evt, payload) => host.emit(evt, payload),
      plugins: (s) => [...plugins.values()].filter((x) => !s || x.slot === s).map((x) => x.id) };
    try { const c = plugin.setup(api); if (typeof c === 'function') rec.cleanup = c; } catch (e) { unmount(id); throw e; }
    return { id, slot, edges: [...edges.values()].filter((e) => e.from === id || e.to === id) };
  }
  const host = {
    mount, unmount,
    emit(evt, payload) { let n = 0; for (const [pid, set] of listeners.get(evt) ?? []) for (const fn of set) { try { fn(payload); n++; } catch (e) { noteFault(`spiderweb_host.listener:${pid}:${evt}`, e, null); } } return n; },
    reinforceEdge(from, to, delta = 0.2) { const k = key(from, to); const w = clampPh((ph.get(k) ?? 1) + Number(delta)); ph.set(k, w); return r3(w); },
    decayEdges(factor = 0.9) { for (const [k, w] of ph) ph.set(k, clampPh(w * Number(factor))); return ph.size; },
    snapshot() {
      const slots = Object.fromEntries(STD_SLOTS.map((s) => [s, []])); for (const p of plugins.values()) (slots[p.slot] ??= []).push(p.id);
      return { plugins: [...plugins.values()].map(({ cleanup, ...p }) => p), slots, pluginEdges: [...edges.values()], pheromones: Object.fromEntries([...ph].map(([k, w]) => [k, r3(w)])) };
    } };
  return host;
}

const tensionCache = { root: '', at: 0, files: new Set() };
function tensionFilesOf(root) { // 跨视角冲突涉及的文件（30s 缓存，扫描失败只登记故障不拦趋势）
  if (tensionCache.root === root && Date.now() - tensionCache.at < 30000) return tensionCache.files;
  let files = new Set(); try { files = new Set(composeGlobalGoodView(scanRepoFacts(root)).globalTensions.map((t) => String(t.file ?? '').replace(/\\/g, '/'))); } catch (e) { noteFault('spiderweb_host.tensions', e, null); }
  tensionCache.root = root; tensionCache.at = Date.now(); tensionCache.files = files; return files;
}

/** 动的趋势：返回 { activeMovers, latentTargets, trendVectors, narrowVisionWarning, ... }；只读不写盘。 */
export function detectMotionTrends(rootDir, { dataDir = null, windowMs = 3600000, now = Date.now(), tensionFiles = null } = {}) {
  const root = path.resolve(rootDir ?? '.'); const win = Number(windowMs) > 0 ? Number(windowMs) : 3600000;
  const g = scanAllMovableNodes(root); const flow = measureBoundaryFlow(root, { dataDir, windowMs: win });
  const kindOf = new Map(g.nodes.map((n) => [n.id, n.kind])); const adj = new Map(g.nodes.map((n) => [n.id, new Set()]));
  for (const e of g.edges) { adj.get(e.from)?.add(e.to); adj.get(e.to)?.add(e.from); }
  const rec = new Map(); // ① 近期变更动量：越新越高
  for (const n of g.nodes) { let m = 0; try { m = fs.statSync(path.join(root, n.id)).mtimeMs; } catch (e) { noteFault('spiderweb_host.stat', e, null); continue; } const age = now - m; if (age >= 0 && age <= win) rec.set(n.id, r3(1 - age / win)); }
  const tension = tensionFiles ? new Set(tensionFiles) : tensionFilesOf(root);
  const ev = flow.runtimeFlux; const pressure = ev.recentEvents > 0 ? 0.3 * (0.5 + ev.errorRate) : 0;
  const rows = g.nodes.map(({ id, kind }) => {
    const layer = membraneLayerOf(id, kind); const own = rec.get(id) ?? 0;
    const activeNeighbors = [...adj.get(id)].filter((x) => rec.has(x)).sort(); // ② 演进耦合：1 跳邻居在动
    const prop = Math.min(1, activeNeighbors.reduce((s, x) => s + rec.get(x), 0) / 2) * 0.6;
    const ten = tension.has(id) ? 0.4 : 0; // ③ 多视角张力
    const wall = layer === 'wall' ? pressure : 0; // ④ 泡壁外侧冲击
    const why = []; if (activeNeighbors.length) why.push(`邻居在动：${activeNeighbors.slice(0, 3).join(', ')}`); if (ten) why.push('命中跨视角张力待修'); if (wall) why.push(`泡壁受外侧冲击（事件 ${ev.recentEvents}，错误率 ${ev.errorRate}）`);
    return { id, kind, layer, momentum: r3(Math.min(1, own + prop + ten + wall)), own, activeNeighbors, whyLatent: why.join('；') };
  });
  const byM = (a, b) => b.momentum - a.momentum || a.id.localeCompare(b.id);
  const activeMovers = rows.filter((r) => r.own > 0).sort(byM).slice(0, 10).map(({ id, kind, layer, momentum }) => ({ id, kind, layer, momentum }));
  const latentAll = rows.filter((r) => r.own === 0 && r.momentum > 0).sort(byM);
  const boundTest = (id) => [...adj.get(id)].find((x) => kindOf.get(x) === 'test');
  const latentTargets = latentAll.slice(0, 12).map((r) => ({ id: r.id, kind: r.kind, layer: r.layer, momentum: r.momentum, activeNeighbors: r.activeNeighbors, whyLatent: r.whyLatent,
    nextExtension: `${boundTest(r.id) ? `先跑绑定测试 ${boundTest(r.id)}，再` : ''}读 ${r.id}${r.activeNeighbors.length ? ` 并核对与 ${r.activeNeighbors[0]} 的口径是否同步` : ' 并处理其张力/冲击'}` }));
  const latentSet = new Set(latentAll.map((r) => r.id)); const mom = new Map(rows.map((r) => [r.id, r.momentum]));
  const vec = new Map(); // fromCluster -> { toward: Map(kind -> weight), strength, first }
  for (const e of g.edges) for (const [a, b] of [[e.from, e.to], [e.to, e.from]]) if (rec.has(a) && latentSet.has(b)) {
    const k = kindOf.get(a); const v = vec.get(k) ?? { toward: new Map(), strength: 0, first: new Map() };
    v.toward.set(kindOf.get(b), (v.toward.get(kindOf.get(b)) ?? 0) + mom.get(b)); v.strength += rec.get(a); if (!v.first.has(kindOf.get(b))) v.first.set(kindOf.get(b), b); vec.set(k, v);
  }
  const trendVectors = [...vec].map(([from, v]) => { const toward = [...v.toward].sort((x, y) => y[1] - x[1]); return { fromCluster: from, towardKinds: toward.map(([k]) => k), strength: r3(Math.min(1, v.strength / 3)), nextExtensionStep: `从 ${from} 簇沿 ${toward[0][0]} 延伸：先看 ${v.first.get(toward[0][0])}` }; }).sort((a, b) => b.strength - a.strength);
  const kinds = [...new Set(rec.size ? [...rec.keys()].map((id) => kindOf.get(id)) : [])];
  const narrowVisionWarning = kinds.length === 1 ? `狭隘视野：动量集中在单一类 ${kinds[0]}，注意潜在跨类延伸对象！（test/rule_doc/ui 等零动）` : null;
  return { ok: true, readOnly: true, rootDir: root, windowMs: win, totalMovableNodes: g.totalMovableNodes, activeKinds: kinds, flowRegime: flow.worldLocalization.flowRegime, activeMovers, latentTargets, trendVectors, narrowVisionWarning };
}
