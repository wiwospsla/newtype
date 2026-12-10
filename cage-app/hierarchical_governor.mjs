// cage-app/hierarchical_governor.mjs — 递归分层统御官：把整个项目按真实目录与运行态组织成 5 层树，风险向上冒泡（零依赖）
import fs from 'node:fs';
import path from 'node:path';
import { noteFault } from '../core/safe_io.mjs';

const RANK = { green: 0, yellow: 1, red: 2 };
const worst = (list) => list.reduce((a, s) => (RANK[s] > RANK[a] ? s : a), 'green');
const LAMP = { green: '🟢', yellow: '🟡', red: '🔴' };

const LAYER_DEFS = [
  { id: 'gateway_dataflow', name: '网关与生产数据流层', files: ['cage-app/proxy.mjs', 'cage-app/production_governor.mjs', 'cage-app/idempotency.mjs', 'cage-app/drain.mjs', 'tools/batch.mjs'] },
  { id: 'control_planes', name: '四大控制平面层', files: ['cage-app/plane_bus.mjs', 'cage-app/policy_plane.mjs', 'cage-app/eval_plane.mjs', 'cage-app/state_plane.mjs', 'cage-app/agent_plane.mjs', 'cage-app/artifact_store.mjs'] },
  { id: 'views_and_cognition', name: '好视图神经拓扑与开放自定位层', files: ['cage-app/view_sense_engine.mjs', 'cage-app/active_view_loop.mjs', 'cage-app/capability_radar.mjs', 'core/mediator_governor.mjs', 'core/self_calibration.mjs'] },
  { id: 'core_library', name: '零依赖核心库与测试层', files: [] },
  { id: 'human_surfaces', name: '人类透明工作台层', files: ['cage-app/workspace_ui.html', 'cage-app/workspace_engine.mjs', 'cage-app/studio_ui.html', 'cage-app/studio_catalog.mjs', 'cage-app/metrics_ui.html', 'cage-app/user_ui.html', 'cage-app/panel.html'] },
];
const SURFACE_ROUTE = { 'workspace_ui.html': '/workspace', 'studio_ui.html': '/studio', 'metrics_ui.html': '/metrics', 'panel.html': '/warden' };
export const LAYER_IDS = Object.freeze(LAYER_DEFS.map((l) => l.id));

export function createHierarchicalGovernor({ rootDir, dataDir, prodGov = null, policyPlane = null, statePlane = null, activeViewLoop = null, artifactStore = null } = {}) {
  if (!rootDir) throw new Error('createHierarchicalGovernor: 缺少 rootDir');
  const countLines = (f) => { try { return fs.readFileSync(f, 'utf8').split(/\r?\n/).length; } catch (e) { return noteFault(`hierarchical_governor.lines:${f}`, e, 0); } };
  const listDir = (d, re) => { try { return fs.readdirSync(path.join(rootDir, d)).filter((n) => re.test(n)); } catch (e) { return noteFault(`hierarchical_governor.ls:${d}`, e, []); } };
  const probe = (name, fn, fallback) => { try { return fn(); } catch (e) { return noteFault(`hierarchical_governor.${name}`, e, fallback); } };

  const fileNode = (rel, extra = {}) => {
    const abs = path.join(rootDir, rel); const exists = fs.existsSync(abs);
    const id = path.basename(rel).replace(/\.(mjs|html)$/, '');
    return { id, name: path.basename(rel), file: rel, exists, lines: exists ? countLines(abs) : 0, status: exists ? 'green' : 'red', note: exists ? '文件在位' : '文件缺失：该模块无法加载', ...extra };
  };
  const runtimeNode = (id, name, status, note) => ({ id, name, file: '(runtime)', exists: true, lines: 0, status, note });
  const patch = (nodes, id, status, note) => { const n = nodes.find((x) => x.id === id); if (n && RANK[status] > RANK[n.status]) { n.status = status; n.note = note; } };

  function childrenOf(layerId) {
    const def = LAYER_DEFS.find((l) => l.id === layerId);
    const nodes = def.files.map((f) => fileNode(f));
    if (layerId === 'gateway_dataflow') {
      const snap = prodGov ? probe('prodGov', () => prodGov.snapshot(), null) : null;
      if (!prodGov) nodes.push(runtimeNode('prod_runtime', '生产治理运行态', 'yellow', '未接入 production_governor 运行态'));
      else if (!snap) nodes.push(runtimeNode('prod_runtime', '生产治理运行态', 'red', 'production_governor.snapshot() 抛错，查 stderr 的 [safe_io] 提示'));
      else if (snap.canary?.rolledBack) { nodes.push(runtimeNode('prod_runtime', '生产治理运行态', 'red', `灰度已自动回滚：${snap.canary.rollbackReason}`)); patch(nodes, 'production_governor', 'red', '灰度熔断已触发'); }
      else if (Number(snap.bulkhead?.rejectedTotal) > 0) { nodes.push(runtimeNode('prod_runtime', '生产治理运行态', 'yellow', `并发舱壁已拒绝 ${snap.bulkhead.rejectedTotal} 次请求：调高 maxConcurrentPerUpstream 或排查上游慢`)); patch(nodes, 'production_governor', 'yellow', '舱壁有拒绝'); }
      else nodes.push(runtimeNode('prod_runtime', '生产治理运行态', 'green', '灰度未回滚，舱壁无拒绝'));
    } else if (layerId === 'control_planes') {
      const al = statePlane ? probe('alignCheck', () => statePlane.alignCheck(), null) : null;
      const real = al ? al.issues.filter((i) => i.issue !== 'missing') : [];
      if (statePlane && !al) patch(nodes, 'state_plane', 'red', 'alignCheck() 抛错');
      else if (real.length) patch(nodes, 'state_plane', 'yellow', `三本账不一致：${real.map((i) => `${i.ledger}:${i.issue}`).join('、')}`);
      const pol = policyPlane ? probe('policy', () => policyPlane.loadPolicy(), null) : null;
      if (policyPlane && !pol) patch(nodes, 'policy_plane', 'red', 'loadPolicy() 抛错');
      else if (pol) { const n = nodes.find((x) => x.id === 'policy_plane'); if (n && n.status === 'green') n.note = `当前模式 ${pol.mode ?? '未知'}`; }
    } else if (layerId === 'views_and_cognition') {
      const st = activeViewLoop ? probe('viewLoop', () => activeViewLoop.getStatus(), null) : null;
      if (activeViewLoop && !st) patch(nodes, 'active_view_loop', 'red', 'getStatus() 抛错');
      else if (st && st.stallCount >= 3) patch(nodes, 'active_view_loop', 'yellow', `主动试探已停滞 ${st.stallCount} 轮：该换工具或跨刻度`);
      else if (st) { const n = nodes.find((x) => x.id === 'active_view_loop'); if (n) n.note = `已试探 ${st.rounds} 轮，置信 ${st.confidence}`; }
      if (artifactStore) { const n = probe('profiles', () => artifactStore.listArtifacts({ kind: 'model_capability_radar' }).total, -1); patch(nodes, 'capability_radar', n === 0 ? 'yellow' : 'green', n === 0 ? '还没有任何模型雷达档案：先 POST /api/radar/probe 自测一次' : `已保存 ${n} 份雷达档案`); const r = nodes.find((x) => x.id === 'capability_radar'); if (r && r.status === 'green' && n > 0) r.note = `已保存 ${n} 份雷达档案`; }
    } else if (layerId === 'core_library') {
      const coreFiles = listDir('core', /\.mjs$/); const testFiles = listDir('tests', /\.test\.mjs$/);
      nodes.push({ id: 'core_modules', name: 'core/ 核心模块', file: 'core/', exists: coreFiles.length > 0, lines: 0, status: coreFiles.length ? 'green' : 'red', note: `真实模块数 ${coreFiles.length}`, count: coreFiles.length });
      nodes.push({ id: 'test_suites', name: 'tests/ 测试文件', file: 'tests/', exists: testFiles.length > 0, lines: 0, status: testFiles.length ? 'green' : 'red', note: `真实测试数 ${testFiles.length}`, count: testFiles.length });
      nodes.push(fileNode('core/safe_io.mjs'));
      const wf = fileNode('core/world_facade.mjs'); wf.note = wf.exists ? '红线文件：只读，绝不修改' : wf.note; nodes.push(wf);
      let pkgOk = false; const pkg = probe('pkg', () => JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')), null);
      pkgOk = !!pkg && Object.keys(pkg.dependencies || {}).length === 0;
      nodes.push({ id: 'zero_deps', name: 'package.json 零依赖', file: 'package.json', exists: !!pkg, lines: 0, status: pkgOk ? 'green' : 'red', note: pkgOk ? 'dependencies 为 {}' : '红线：dependencies 不为空或 package.json 不可读' });
    } else if (layerId === 'human_surfaces') {
      for (const n of nodes) { n.route = SURFACE_ROUTE[n.name] || ''; if (n.exists) n.note = `页面 ${n.route}`; }
      const ws = nodes.find((n) => n.id === 'workspace_ui');
      if (ws?.exists) { const html = probe('wsHtml', () => fs.readFileSync(path.join(rootDir, ws.file), 'utf8'), ''); if (!html.includes('<script')) patch(nodes, 'workspace_ui', 'yellow', '页面没有 <script>：按钮不会动'); }
    }
    return nodes;
  }

  function summarize(def) {
    const children = childrenOf(def.id);
    const bad = children.filter((c) => c.status !== 'green');
    const status = worst(children.map((c) => c.status));
    const summary = bad.length ? `${def.name}：${children.length} 个子模块里有 ${bad.length} 个需要留意（${bad.map((c) => c.id).join('、')}）` : `${def.name}：${children.length} 个子模块全部正常`;
    return { id: def.id, name: def.name, status, issueCount: bad.length, summary, children };
  }

  function buildProjectTree() {
    const layers = LAYER_DEFS.map(summarize);
    const overallStatus = worst(layers.map((l) => l.status));
    const issues = layers.reduce((a, l) => a + l.issueCount, 0);
    const bad = layers.filter((l) => l.status !== 'green');
    return { ok: true, generatedAt: new Date().toISOString(), overallStatus, summary: bad.length ? `${LAMP[overallStatus]} 全项目 ${layers.length} 层中 ${bad.length} 层有风险，共 ${issues} 个子项需处理：${bad.map((l) => l.name).join('、')}` : `🟢 全项目 ${layers.length} 层全部正常`, layers };
  }

  function inspectLayer(layerId) {
    const def = LAYER_DEFS.find((l) => l.id === String(layerId || ''));
    if (!def) return { ok: false, error: 'UNKNOWN_LAYER', knownLayers: [...LAYER_IDS] };
    const layer = summarize(def);
    const faulty = layer.children.filter((c) => c.status !== 'green').map((c) => ({ id: c.id, file: c.file, status: c.status, note: c.note }));
    const actions = faulty.map((f) => (!fs.existsSync(path.join(rootDir, f.file)) && f.file !== '(runtime)' ? `恢复缺失文件 ${f.file}` : `排查 ${f.id}：${f.note}`));
    return {
      ok: true, layer: { id: layer.id, name: layer.name, status: layer.status, issueCount: layer.issueCount, summary: layer.summary, children: layer.children }, faultyChildren: faulty,
      levels: {
        L0: `${LAMP[layer.status]} ${layer.summary}`,
        L1: faulty.length ? faulty.map((f) => `${f.id}：${f.note}`).join('；') : '没有发现异常子项',
        L2: layer.children.map((c) => `${LAMP[c.status]} ${c.file} ${c.exists ? (c.lines ? `${c.lines} 行` : '运行态/目录') : '缺失'} — ${c.note}`),
      },
      suggestedActions: actions.length ? actions : ['无需处理，保持观察'],
    };
  }

  return { buildProjectTree, inspectLayer };
}
