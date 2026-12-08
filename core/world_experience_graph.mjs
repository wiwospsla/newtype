// core/world_experience_graph.mjs — 大包《立体三维世界思维图谱》（零依赖 · 独立可拆卸）
// 对应 GAAMA / CausalAgent / KeySG 思路：经验不是一维列表，是有层级+因果边+时间演化的图。
//
// 核心铁律：
//   1. 纵向层级：Domain(领域) → Scenario(情景) → CausalRule(因果规则) → GroundEvidence(实测物证)，四层不许压扁。
//   2. 横向因果拓扑：节点带 preStates/action/postStates/failureModes/counters，边分 causes|blocks|requires|refutes|belongs_to。
//   3. 时间演化：每条节点记 confidenceHistory（每次实测后 push 一条），version 随新证据递增，archived 标记淘汰态。
//   4. ingestToWorldGraph 绝不把扁平记录直接塞成一维数组：必须拆成层级节点+自动织边。
//   5. Batch2：AbstractSchema 抽象层(instance_of) + inferFromCue 见微知著 + world_graph.json 持久化（只依赖 node: 内置）。
import fs from 'node:fs';
import path from 'node:path';
const LAYER = Object.freeze({ DOMAIN: 'Domain', SCENARIO: 'Scenario', RULE: 'CausalRule', EVIDENCE: 'GroundEvidence' });
const uniq = (arr) => [...new Set(arr)];
const asArray = (v) => (Array.isArray(v) ? v : v ? [v] : []);

/** 创建空的立体世界图：nodes 按 id 索引，edges 独立存，方便双向查询。 */
export function createWorldGraph() {
  return { nodes: new Map(), edges: [] };
}

function upsertNode(graph, node) {
  const existed = graph.nodes.get(node.id);
  if (existed) {
    existed.confidenceHistory.push({ at: Date.now(), confidence: node.confidence ?? existed.confidence });
    existed.version += 1;
    Object.assign(existed, { ...node, confidenceHistory: existed.confidenceHistory, version: existed.version });
    return existed;
  }
  const rec = {
    ...node,
    version: 1,
    archived: false,
    confidenceHistory: [{ at: Date.now(), confidence: node.confidence ?? 0.5 }],
  };
  graph.nodes.set(node.id, rec);
  return rec;
}

function addEdge(graph, from, to, relation) {
  if (!from || !to) return;
  const key = `${from}>${relation}>${to}`;
  if (graph.edges.some((e) => `${e.from}>${e.relation}>${e.to}` === key)) return;
  graph.edges.push({ from, to, relation });
}

/** 立体导入：扁平记录 -> 四层节点 + 自动织 requires/blocks/belongs_to/causes 因果边。 */
export function ingestToWorldGraph(graph, flatRecords = []) {
  for (const r of flatRecords) {
    const domain = String(r.domain ?? 'general');
    const scenario = String(r.scenario ?? r.situation ?? r.id ?? 'unknown-scenario');
    const ruleId = String(r.id ?? `${domain}:${scenario}:rule`);
    const domainId = `Domain:${domain}`;
    const scenarioId = `Scenario:${domain}:${scenario}`;
    const evidenceId = `Evidence:${ruleId}`;

    upsertNode(graph, { id: domainId, layer: LAYER.DOMAIN, domain });
    upsertNode(graph, { id: scenarioId, layer: LAYER.SCENARIO, domain, scenario });
    addEdge(graph, scenarioId, domainId, 'belongs_to');

    const rule = upsertNode(graph, {
      id: ruleId, layer: LAYER.RULE, domain, scenario,
      preStates: uniq(asArray(r.preStates ?? r.requires)),
      action: String(r.action ?? r.做法 ?? r.fix ?? ''),
      postStates: uniq(asArray(r.postStates ?? r.goalState)),
      failureModes: uniq(asArray(r.failureModes ?? r.踩雷 ?? r.pitfall)),
      counters: uniq(asArray(r.counters ?? r.blocks)),
      confidence: Number.isFinite(r.confidence) ? r.confidence : 0.6,
    });
    addEdge(graph, ruleId, scenarioId, 'belongs_to');

    if (r.evidence || r.newEvidence || r.actualOutcome) {
      upsertNode(graph, {
        id: evidenceId, layer: LAYER.EVIDENCE, domain,
        actualOutcome: r.actualOutcome ?? r.evidence ?? r.newEvidence ?? null,
      });
      addEdge(graph, evidenceId, ruleId, 'belongs_to');
    }

    for (const pre of rule.preStates) addEdge(graph, pre, ruleId, 'requires');
    for (const post of rule.postStates) addEdge(graph, ruleId, post, 'causes');
    for (const block of rule.counters) addEdge(graph, block, ruleId, 'blocks');
    for (const fail of rule.failureModes) addEdge(graph, ruleId, fail, 'refutes');
  }
  return graph;
}

/** 立体查询：先沿 blocks 排除死路，再沿 requires/causes 多跳从 currentStates 找到 goalState。 */
export function queryWorldGraph(graph, { domain = null, currentStates = [], goalState = '' } = {}) {
  const active = new Set(asArray(currentStates));
  // 只有阻断条件在当前状态里真实出现，被阻断的规则才是死路
  const blocked = new Set(
    graph.edges.filter((e) => e.relation === 'blocks' && active.has(e.from)).map((e) => e.to)
  );
  const byFrom = new Map();
  for (const e of graph.edges) {
    if (!byFrom.has(e.from)) byFrom.set(e.from, []);
    byFrom.get(e.from).push(e);
  }

  const inDomain = (id) => {
    if (!domain) return true;
    const n = graph.nodes.get(id);
    return !n || n.domain === domain || n.layer === LAYER.DOMAIN;
  };

  const start = uniq(asArray(currentStates));
  const visited = new Set(start);
  const queue = start.map((s) => ({ node: s, path: [s] }));
  const paths = [];
  while (queue.length) {
    const { node, path } = queue.shift();
    if (node === goalState && path.length > 1) { paths.push(path); continue; }
    for (const e of byFrom.get(node) ?? []) {
      if (e.relation !== 'requires' && e.relation !== 'causes') continue;
      if (blocked.has(e.to) || visited.has(e.to) || !inDomain(e.to)) continue;
      visited.add(e.to);
      queue.push({ node: e.to, path: [...path, e.to] });
    }
  }

  return {
    blockedDeadEnds: [...blocked],
    reachable: [...visited],
    causalPaths: paths,
    bestPath: paths.sort((a, b) => a.length - b.length)[0] ?? null,
  };
}

const SLOT_RE = /[A-Za-z]:[\\/][^\s,;]+|(?:\.{0,2}\/)[\w.\-/]+|0x[0-9a-f]+|\b\d+(?:\.\d+)?\b|"[^"]*"|'[^']*'/gi;
const h32 = (s) => { let h = 5381; for (const c of s) h = ((h * 33) ^ c.codePointAt(0)) >>> 0; return h.toString(36); };
const abstractText = (t, slots) => String(t).replace(SLOT_RE, (m) => { let i = slots.indexOf(m); if (i < 0) i = slots.push(m) - 1; return `<S${i}>`; });
/** 把具体记录/规则节点抽成 AbstractSchema：路径/数字/引号串变量槽 <Sn>；给 graph 时落 Schema 节点并连 rule --instance_of--> schema。 */
export function liftToSchema(record, graph = null) {
  const r = record ?? {}; const slots = [];
  const lift = (v) => uniq(asArray(v)).map((s) => abstractText(s, slots)).sort();
  const action = abstractText(r.action ?? r.做法 ?? r.fix ?? '', slots);
  const pre = lift(r.preStates ?? r.requires); const post = lift(r.postStates ?? r.goalState);
  const signature = `${action}|${pre.join(',')}|${post.join(',')}`;
  const schemaId = `Schema:${h32(signature)}`;
  if (graph) {
    if (!graph.nodes.has(schemaId)) upsertNode(graph, { id: schemaId, layer: 'AbstractSchema', signature, pattern: { action, pre, post }, confidence: 0.5 });
    addEdge(graph, String(r.id ?? `${r.domain ?? 'general'}:${r.scenario ?? r.situation ?? 'unknown-scenario'}:rule`), schemaId, 'instance_of');
  }
  return { schemaId, signature, slots, pattern: { action, pre, post } };
}
/** 见微知著：观察到的症状 cue → 沿 causes⁻¹ 逆推隐藏根因信念；沿 instance_of 预警同结构、尚未出事的兄弟规则。 */
export function inferFromCue(graph, observedCues = [], { maxDepth = 3 } = {}) {
  const cues = uniq(asArray(observedCues).map(String)); const rules = [...graph.nodes.values()].filter((n) => n.layer === LAYER.RULE && !n.archived);
  for (const r of rules) liftToSchema(r, graph);
  const causedBy = (s) => rules.filter((r) => r.postStates.includes(s));
  const hyp = new Map();
  for (const cue of cues) {
    const seeds = uniq([...causedBy(cue), ...rules.filter((r) => r.failureModes.includes(cue))]);
    const seen = new Set(seeds.map((r) => r.id)); const queue = seeds.map((r) => ({ r, via: [r.id], depth: 1 }));
    for (let q = 0; q < queue.length; q++) {
      const { r, via, depth } = queue[q];
      for (const p of r.preStates.filter((s) => !cues.includes(s))) {
        const h = hyp.get(p) ?? { belief: p, supportedCues: new Set(), via, depth, score: 0, root: !causedBy(p).length };
        h.supportedCues.add(cue); h.score += r.confidence / depth;
        if (depth < h.depth) Object.assign(h, { depth, via });
        hyp.set(p, h);
        for (const up of depth < maxDepth ? causedBy(p) : []) if (!seen.has(up.id)) { seen.add(up.id); queue.push({ r: up, via: [...via, up.id], depth: depth + 1 }); }
      }
    }
  }
  const hypotheses = [...hyp.values()].map((h) => ({ ...h, supportedCues: [...h.supportedCues], score: Number(h.score.toFixed(4)) }))
    .sort((a, b) => b.supportedCues.length - a.supportedCues.length || b.score - a.score || Number(b.root) - Number(a.root));
  const implicated = new Set(hypotheses.flatMap((h) => h.via)); const inst = graph.edges.filter((e) => e.relation === 'instance_of');
  const warnings = [...implicated].map((id) => {
    const schemaId = inst.find((e) => e.from === id)?.to;
    return { schemaId, implicatedRule: id, siblings: inst.filter((e) => e.to === schemaId && !implicated.has(e.from)).map((e) => e.from) };
  }).filter((w) => w.schemaId && w.siblings.length);
  return { cues, hypotheses, warnings };
}
/** 持久化 world_graph.json（先写 .tmp 再 rename，崩溃不留半截文件）。 */
export function saveWorldGraph(filePath, graph) {
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.writeFileSync(`${filePath}.tmp`, JSON.stringify({ ver: 1, nodes: [...graph.nodes.values()], edges: graph.edges }));
  fs.renameSync(`${filePath}.tmp`, filePath);
  return { ok: true, nodes: graph.nodes.size, edges: graph.edges.length };
} // 读回图：缺文件 => 空图；JSON 损坏直接抛错。
export function loadWorldGraph(filePath) {
  const g = createWorldGraph(); const d = fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : {};
  for (const n of d.nodes ?? []) g.nodes.set(n.id, n);
  return Object.assign(g, { edges: d.edges ?? [] });
}
export const LAYERS = LAYER;
