// cage-app/neural_conduit_router.mjs — 内部神经电流路由器（Procedural Routing Memory）：什么态势下该先导通哪个部件/最小动作
// 真调用 core/morphable_conduit_net（connectPipe / propagateLiquidPulse / adaptConduitFromOutcome）+ artifactStore(kind=routing_conduit) + core/safe_io
// 态势节点 sit:<situation> → 动作节点 act:<actionId>，一根管 = 一条突触；成功赫布加强，失败反赫布抑制（连败 2 次翻成抑制极性）并进不应期。
import path from 'node:path';
import { createConduitNet, loadConduitNet, connectPipe, propagateLiquidPulse, adaptConduitFromOutcome } from '../core/morphable_conduit_net.mjs';
import { writeJsonAtomic, noteFault } from '../core/safe_io.mjs';

const PRIOR_WEIGHT = 0.5;
const MAX_CANDIDATES = 50;
const REFRACTORY_BASE_MS = 30000;
const REFRACTORY_MAX_MS = 600000;
const str = (v, n = 120) => String(v ?? '').trim().slice(0, n);
const sitOf = (s) => str(s) || 'default';
const sitNode = (s) => `sit:${s}`;
const actNode = (a) => `act:${a}`;
const pipeId = (s, a) => `${sitNode(s)}->${actNode(a)}`;
const r6 = (v) => Number(v.toFixed(6));

function normCandidates(candidates) {
  const out = []; const seen = new Set();
  for (const c of Array.isArray(candidates) ? candidates : []) {
    const o = typeof c === 'string' ? { actionId: c } : (c && typeof c === 'object' ? c : null);
    const actionId = str(o?.actionId ?? o?.id);
    if (!actionId || seen.has(actionId)) continue;
    seen.add(actionId);
    out.push({ actionId, tool: str(o.tool ?? o.whichTool ?? actionId), tags: (Array.isArray(o.tags) ? o.tags : []).map((t) => str(t, 40)).filter(Boolean) });
    if (out.length >= MAX_CANDIDATES) break;
  }
  return out;
}

export function createNeuralConduitRouter({ dataDir, artifactStore = null } = {}) {
  if (!dataDir) throw new Error('createNeuralConduitRouter: 缺少 dataDir');
  const file = path.join(dataDir, 'neural_conduit_net.json');
  let net;
  try { net = loadConduitNet(file); } catch (e) { net = noteFault('neural_conduit_router.load', e, createConduitNet()); }

  const hasStore = artifactStore && typeof artifactStore.saveArtifact === 'function';
  const persistNet = () => { try { writeJsonAtomic(file, net); } catch (e) { noteFault('neural_conduit_router.persistNet', e, null); } };

  // 从已持久化的 routing_conduit 突触经验恢复缺失的管（神经网文件丢失 / 换机器时仍保留学到的路由）
  function hydrate() {
    if (!hasStore) return;
    const listed = artifactStore.listArtifacts({ kind: 'routing_conduit' });
    for (const it of listed.items ?? []) {
      const got = artifactStore.getArtifact(it.id);
      const p = got.ok && got.artifact ? got.artifact.payload : null;
      if (!p || !str(p.actionId) || net.pipes[pipeId(sitOf(p.situation), p.actionId)]) continue;
      const r = connectPipe(net, { id: pipeId(sitOf(p.situation), p.actionId), from: sitNode(sitOf(p.situation)), to: actNode(str(p.actionId)), fiber: 'routing', weight: p.weight, polarity: p.polarity === -1 ? -1 : 1 });
      if (r.ok) Object.assign(r.pipe, { uses: Number(p.uses) || 0, failStreak: Number(p.failStreak) || 0, refractoryUntil: Number(p.refractoryUntil) || 0 });
    }
  }
  hydrate();

  function persistSynapse(situation, actionId, pipe, note) {
    if (!hasStore) return { persisted: false, artifactId: null };
    const name = `route:${situation}|${actionId}`.slice(0, 80);
    const payload = { situation, actionId, weight: r6(pipe.weight), polarity: pipe.polarity, uses: pipe.uses ?? 0, failStreak: pipe.failStreak ?? 0, refractoryUntil: pipe.refractoryUntil ?? 0, note: str(note, 200) };
    const prev = artifactStore.listArtifacts({ kind: 'routing_conduit', q: name }).items ?? [];
    for (const old of prev) if (old.name === name) artifactStore.deleteArtifact(old.id);
    const saved = artifactStore.saveArtifact({ kind: 'routing_conduit', name, payload, tags: ['routing_conduit', `sit:${situation.slice(0, 30)}`, `act:${actionId.slice(0, 30)}`] });
    if (!saved.ok) return { persisted: false, artifactId: null, persistError: saved.error };
    return { persisted: true, artifactId: saved.id };
  }

  function routeAction({ situation = '', tags = [], candidates = [] } = {}) {
    const sit = sitOf(situation); const cands = normCandidates(candidates); const now = Date.now();
    const want = new Set((Array.isArray(tags) ? tags : []).map((t) => str(t, 40)).filter(Boolean));
    // 在只读副本上补先验管，route 本身不改持久网
    const view = { ...net, nodes: { ...net.nodes }, pipes: { ...net.pipes } };
    for (const c of cands) if (!view.pipes[pipeId(sit, c.actionId)]) connectPipe(view, { id: pipeId(sit, c.actionId), from: sitNode(sit), to: actNode(c.actionId), fiber: 'routing', weight: PRIOR_WEIGHT });
    const pulse = propagateLiquidPulse(view, { seeds: { [sitNode(sit)]: 1 }, steps: 1, inhibition: 0 });
    const routes = cands.map((c) => {
      const p = view.pipes[pipeId(sit, c.actionId)];
      const learned = (p.uses ?? 0) > 0;
      const refractory = (p.refractoryUntil ?? 0) > now;
      const activation = pulse.activations[actNode(c.actionId)] ?? 0;
      const tagBonus = Math.min(0.1, 0.03 * c.tags.filter((t) => want.has(t)).length);
      const score = activation + tagBonus - (refractory ? 0.5 : 0);
      return { actionId: c.actionId, weight: r6(p.weight), activation: r6(activation), polarity: p.polarity, source: refractory ? 'refractory' : learned ? 'learned' : 'prior', score: r6(score), tool: c.tool };
    }).sort((a, b) => b.score - a.score || (a.actionId < b.actionId ? -1 : 1));
    const orderedRoutes = routes.map(({ tool, ...r }) => r);
    const top = routes[0] ?? null;
    const topBlocked = top && (top.polarity === -1 || top.source === 'refractory');
    const actionSignal = !top
      ? { whatToDo: '没有候选动作可路由，先补充 candidates', whichTool: 'none', expectedBehavior: '提供至少一个候选部件/最小动作', injectPrompt: `[神经电流路由·${sit}] 无候选动作。` }
      : topBlocked
        ? { whatToDo: `「${sit}」全部候选动作均已被抑制或处于不应期，暂停重复并切换新候选/自生长新动作`, whichTool: 'exploration_gene', expectedBehavior: '避免在已抑制通路上反复撞墙，待冷却或引入新候选再试', injectPrompt: `[神经电流路由·${sit}] 全部候选（含 ${top.actionId}）处于抑制/不应期，请换新方案或等待冷却。` }
        : { whatToDo: `在「${sit}」态势下先导通最小动作 ${top.actionId}`, whichTool: top.tool, expectedBehavior: `${top.actionId} 执行后用 /api/conduit/feedback 回写成败，成功加强该通路，失败抑制并进入不应期`, injectPrompt: `[神经电流路由·${sit}] 先走「${top.actionId}」（权重 ${top.weight}，${top.source}）；被抑制/不应期的通路：${routes.filter((r) => r.polarity === -1 || r.source === 'refractory').map((r) => r.actionId).join('、') || '无'}。` };
    return { ok: true, situation: sit, orderedRoutes, topRoute: orderedRoutes[0] ?? null, actionSignal };
  }

  function recordFeedback({ situation = '', actionId = '', success = true, latencyMs = 0, note = '' } = {}) {
    const sit = sitOf(situation); const act = str(actionId);
    if (!act) return { ok: false, error: 'MISSING_ACTION' };
    const pid = pipeId(sit, act);
    if (!net.pipes[pid]) connectPipe(net, { id: pid, from: sitNode(sit), to: actNode(act), fiber: 'routing', weight: PRIOR_WEIGHT });
    const pipe = net.pipes[pid]; const ok = success === true || success === 'true';
    const fast = ok && Number(latencyMs) > 0 && Number(latencyMs) < 1000;
    const adapt = adaptConduitFromOutcome(net, { activePipes: [pid], passed: ok, lr: fast ? 0.2 : 0.15 });
    pipe.uses = (pipe.uses ?? 0) + 1;
    if (ok) { pipe.failStreak = 0; pipe.refractoryUntil = 0; if (pipe.polarity === -1) { pipe.polarity = 1; pipe.weight = Math.max(pipe.weight, 0.3); } } else {
      pipe.failStreak = (pipe.failStreak ?? 0) + 1;
      if (pipe.failStreak >= 2 && pipe.polarity === 1) { pipe.polarity = -1; pipe.weight = 0.3; } // 连败：翻成抑制极性
      pipe.refractoryUntil = Date.now() + Math.min(REFRACTORY_MAX_MS, REFRACTORY_BASE_MS * pipe.failStreak);
    }
    persistNet();
    const saved = persistSynapse(sit, act, pipe, note);
    return { ok: true, situation: sit, actionId: act, success: ok, weight: r6(pipe.weight), polarity: pipe.polarity, failStreak: pipe.failStreak, refractoryUntil: pipe.refractoryUntil, flipped: adapt.flipped, ...saved };
  }

  function getStatus() {
    const now = Date.now();
    const used = Object.values(net.pipes).filter((p) => (p.uses ?? 0) > 0);
    const brief = (p) => ({ pipeId: p.id, situation: p.from.slice(4), actionId: p.to.slice(4), weight: r6(p.weight), polarity: p.polarity, uses: p.uses ?? 0 });
    const strongest = used.filter((p) => p.polarity === 1).sort((a, b) => b.weight - a.weight || (a.id < b.id ? -1 : 1)).slice(0, 5).map(brief);
    const inhibited = used.filter((p) => p.polarity === -1 || (p.refractoryUntil ?? 0) > now).map((p) => ({ ...brief(p), refractory: (p.refractoryUntil ?? 0) > now }));
    const stored = hasStore ? (artifactStore.listArtifacts({ kind: 'routing_conduit' }).total ?? 0) : 0;
    return { ok: true, activeSynapses: used.length, strongestExcitatory: strongest, inhibitory: inhibited, routingConduitStored: stored, ticks: net.ticks };
  }

  return { routeAction, recordFeedback, getStatus };
}
