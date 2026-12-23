// adapters/http.mjs - the single HTTP entry point: UI, health, task/world/bridge/wish/MCP APIs and the /v1/* proxy.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createGuardRails } from './proxy/guard_rails.mjs';
import { createForwarder } from './proxy/forwarder.mjs';
import { createBridgeHub, buildAdapterPresets } from './bridge.mjs';
import {
  createWishApp, reviseWishApp, undoWishApp, runWishFlywheel, listWishSnapshots, previewWishIntent,
} from './wish.mjs';
import { createMcpRegistry } from './mcp/registry.mjs';
import { createCuaBridge } from './cua_bridge.mjs';
import { createSopMachine } from '../runtime/sop_machine.mjs';
import { createHubRouter } from '../runtime/hub_router.mjs';

const INDEX_PATH = path.resolve(import.meta.dirname, '..', 'public', 'index.html');
const THINKING_PATH = path.resolve(import.meta.dirname, '..', 'public', 'thinking.html');
const JSON_HDR = { 'Content-Type': 'application/json; charset=utf-8' };

const readBody = (req, maxBytes = 1048576) => new Promise((resolve, reject) => {
  const chunks = [];
  let total = 0;
  let failed = false;
  req.on('data', (c) => {
    if (failed) return;
    total += c.length;
    if (total > maxBytes) {
      failed = true;
      chunks.length = 0;
      reject(Object.assign(new Error('PAYLOAD_TOO_LARGE'), { status: 413, code: 'PAYLOAD_TOO_LARGE' }));
      return;
    }
    chunks.push(c);
  });
  req.on('end', () => resolve(Buffer.concat(chunks)));
  req.on('error', reject);
});

const sendJson = (res, status, obj) => {
  res.writeHead(status, JSON_HDR);
  res.end(JSON.stringify(obj));
};

function parseJson(buf) {
  if (buf.length === 0) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch (err) {
    throw Object.assign(new Error(`INVALID_JSON ${err.message}`), { status: 400, code: 'INVALID_JSON' });
  }
}

export function createV3Server({ facade, upstream, dataDir, cuaDriver = null, auditIntervalMs }) {
  const guard = createGuardRails({ dataDir });
  const attentionReports = new Map();
  const isPlaceholderUpstream = (u) => /^https?:\/\/127\.0\.0\.1:1(\/|$)/.test(String(u || ''));
  const forward = createForwarder({
    upstream, guard,
    onObserve: (ev) => {
      facade.observeProxyExchange(ev);
      if (ev?.verdict === 'UPSTREAM_ERROR' || ev?.verdict === 'UPSTREAM_UNREACHABLE') {
        tExt.recordLiveFlowEvent({
          dataDir, repoRoot, kind: 'proxy_error', boundary: 'proxy_llm',
          symptom: `proxy ${ev.verdict} status=${ev.status || 0} project=${ev.projectId || 'default'}`,
        });
      }
    },
    getDirective: (pid, latestUtterance = '', reqHeaders = {}) => {
      const feed = facade.getSteerFeed(pid);
      const directive = feed?.compiledPromptDirective || '';
      const snap = facade.getProjectSnapshot(pid);
      const rootGoal = snap?.state?.rootGoal || '';
      const stack = tExt.attentionStack(dataDir).getStack(pid);
      const openDebts = stack.openDebts || [];
      const contradictions = [...new Set(openDebts.map((d) => d.contradiction).filter(Boolean))];
      const vTaboos = vault.getVault(pid)?.persona?.taboos || [];
      const taboos = [...new Set(vTaboos.map(String).filter(Boolean))].slice(0, 5);
      const hasSteerOrContext = Boolean(directive || rootGoal || openDebts.length > 0 || taboos.length > 0);
      const explicitEgo = String(reqHeaders?.['x-nt-ego'] ?? '').trim() === '1';
      // Byte-exact passthrough is ALWAYS honored when no steering/context exists unless the caller opts in with x-nt-ego: 1!
      // Named projects that explicitly use live Ego recall pass x-nt-ego: 1 OR already carry active steer/taboo/goal context.
      if (!hasSteerOrContext && !explicitEgo) return '';
      const egoDir = explicitEgo
        ? tExt.buildEgoSelfDirective({
          dataDir, repoRoot, pid, rootGoal, taboos, openDebts, contradictions, latestUtterance,
        })
        : '';
      const combinedDirective = [directive, egoDir].filter(Boolean).join('\n');
      return { directive: combinedDirective, rootGoal, taboos, contradictions, openDebts };
    },
    onReasoning: ({ projectId, mode, reasoningText }) => facade.postThought(projectId, {
      mode, summary: reasoningText.slice(0, 80), reasoningText, attitude: 'proxy_captured',
    }),
    onAttention: (pid, report) => attentionReports.set(String(pid || 'default'), report),
  });
  const bridge = createBridgeHub({ allowedRootDir: dataDir });
  const mcp = createMcpRegistry({ facade });
  const cua = createCuaBridge({ driver: cuaDriver });
  const sop = createSopMachine({ dataDir });
  const hubs = createHubRouter({ dataDir, repoRoot: path.resolve(import.meta.dirname, '..') });
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const tExt = facade.thinkingExt;
  const vault = tExt.vault(dataDir);
  const thinking = tExt.thinking(dataDir);
  const hubRoutes = new Map([
    ['/api/registrar', 'registrar'], ['/api/pulse', 'pulse'], ['/api/journal', 'journal'],
    ['/api/appeal', 'appeal'], ['/api/nine-step', 'nine-step'], ['/api/institution-scorecard', 'institution-scorecard'],
  ]);
  const wishDo = { create: createWishApp, revise: reviseWishApp, undo: undoWishApp, flywheel: runWishFlywheel };
  const bridgeWriteOps = new Set(['attach', 'execute', 'rollback', 'detach']);
  const bridgeOps = new Set(['list', 'probe', 'attach', 'execute', 'rollback', 'detach']);

  async function proxy(req, res, url) {
    if (guard.isDraining()) return sendJson(res, 503, { ok: false, code: 'DRAINING' });
    const body = await readBody(req);
    const out = await forward({ method: req.method, url: url.pathname + url.search, headers: req.headers, body, res });
    if (out.streamed) return undefined;
    res.writeHead(out.status, out.headers);
    return res.end(out.body);
  }

  async function route(req, res, url) {
    const p = url.pathname;
    if (req.method === 'GET' && p === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(INDEX_PATH));
    }
    if (req.method === 'GET' && p === '/thinking') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(THINKING_PATH));
    }
    if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
    if (p === '/health') return sendJson(res, 200, { ok: true, ready: true });
    if (p === '/api/readyz') {
      return guard.isDraining() ? sendJson(res, 503, { ok: false, code: 'DRAINING' }) : sendJson(res, 200, { ok: true, ready: true });
    }
    if (p.startsWith('/v1/')) return proxy(req, res, url);
    if (req.method === 'GET' && hubRoutes.has(p)) return sendJson(res, 200, hubs.snapshot(hubRoutes.get(p)));
    if (p === '/api/mcp/tools') return sendJson(res, 200, mcp.list());
    const input = req.method === 'GET' ? Object.fromEntries(url.searchParams) : parseJson(await readBody(req));
    if (p === '/api/self/capabilities') return sendJson(res, 200, facade.getSelfCapabilities());
    if (p === '/api/self/check-request') return sendJson(res, 200, facade.checkCapabilityRequest(input));
    if (req.method === 'GET' && p === '/api/self/growth-ledger') {
      const projectId = String(input.projectId ?? 'default');
      return sendJson(res, 200, { ok: true, projectId, ledger: facade.getGrowthLedger(projectId) });
    }
    if (req.method === 'GET' && p === '/api/self/process-stack') {
      const projectId = String(input.projectId ?? 'default');
      const scope = String(input.scope ?? 'active');
      return sendJson(res, 200, { ok: true, projectId, stack: facade.getProcessStack(projectId, { scope }) });
    }
    if (req.method === 'POST' && p === '/api/self/process-stack/archive') {
      const projectId = String(input.projectId ?? 'default');
      const stepId = String(input.stepId ?? '');
      const out = facade.archiveProcessStep(projectId, stepId);
      return sendJson(res, out.ok ? 200 : 404, out);
    }
    if (req.method === 'POST' && p === '/api/self/diagnose-intent') {
      const projectId = String(input.projectId ?? 'default');
      return sendJson(res, 200, facade.recordIntentDiagnosis(projectId, input));
    }
    if (req.method === 'GET' && p === '/api/manual/ai') {
      const mf = path.resolve(import.meta.dirname, '..', 'contracts', 'AI_MANUAL.json');
      res.writeHead(200, JSON_HDR); return res.end(fs.readFileSync(mf));
    }
    if (req.method === 'GET' && p === '/api/guide/human') {
      const gf = path.resolve(import.meta.dirname, '..', 'USER_GUIDE.md');
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' }); return res.end(fs.readFileSync(gf));
    }
    if (req.method === 'POST' && p === '/api/self/facets/split') {
      const projectId = String(input.projectId ?? 'default');
      const out = facade.splitFacets(projectId, input);
      return sendJson(res, out.ok ? 200 : 400, out);
    }
    if (req.method === 'POST' && p === '/api/self/facets/claim') {
      const projectId = String(input.projectId ?? 'default');
      const out = facade.claimFacet(projectId, input);
      return sendJson(res, out.ok ? 200 : (out.code === 'WRITESET_CONFLICT' ? 409 : 400), out);
    }
    if (req.method === 'POST' && p === '/api/self/facets/handoff') {
      const projectId = String(input.projectId ?? 'default');
      const out = facade.handoffFacet(projectId, input);
      return sendJson(res, out.ok ? 200 : (out.code === 'STALE_FENCING_TOKEN' ? 409 : 400), out);
    }
    if (req.method === 'POST' && p === '/api/self/facets/accept') {
      const projectId = String(input.projectId ?? 'default');
      const out = facade.acceptFacet(projectId, input);
      return sendJson(res, out.ok ? 200 : 400, out);
    }
    if (req.method === 'POST' && p === '/api/self/facets/verify') {
      const projectId = String(input.projectId ?? 'default');
      const out = facade.verifyFacet(projectId, input);
      return sendJson(res, out.ok ? 200 : 400, out);
    }
    if (req.method === 'POST' && p === '/api/self/facets/decide') {
      const projectId = String(input.projectId ?? 'default');
      const out = facade.decideFacet(projectId, input);
      return sendJson(res, out.ok ? 200 : 400, out);
    }
    if (req.method === 'POST' && p === '/api/self/rca-gate') {
      const out = facade.runRcaGate(input);
      return sendJson(res, out.ok ? 200 : 400, out);
    }
    if (req.method === 'GET' && p === '/api/self/maturity') {
      const out = facade.evaluateMaturitySnapshot();
      return sendJson(res, out.ok ? 200 : 400, out);
    }
    if (req.method === 'POST' && p === '/api/self/maturity') {
      const out = facade.evaluateMaturitySnapshot(input);
      return sendJson(res, out.ok ? 200 : 400, out);
    }
    if (req.method === 'GET' && p === '/api/self/mode-status') {
      return sendJson(res, 200, facade.getModeStatus());
    }
    if (req.method === 'POST' && p === '/api/self/mode-status') {
      return sendJson(res, 200, facade.evaluateModeStep(input));
    }
    if (req.method === 'GET' && p === '/api/self/lifecycle-check') {
      return sendJson(res, 200, facade.getLifecycleCheck());
    }
    if (req.method === 'GET' && p === '/api/self/dual-view') {
      const projectId = String(input.projectId ?? 'default');
      return sendJson(res, 200, facade.getDualView(projectId));
    }
    if (req.method === 'POST' && p === '/api/self/state-space/switch') {
      const out = facade.switchState(String(input.projectId ?? 'default'), input);
      return sendJson(res, out.ok ? 200 : 400, out);
    }
    if (req.method === 'POST' && p === '/api/self/state-space/update') {
      const out = facade.updateState(String(input.projectId ?? 'default'), input);
      return sendJson(res, out.ok ? 200 : (out.code === 'STALE_STATE_EPOCH' ? 409 : 400), out);
    }
    if (req.method === 'GET' && p === '/api/self/state-space/inspect') {
      const out = facade.inspectState(String(input.projectId ?? 'default'), String(input.stateId ?? ''));
      return sendJson(res, out.ok ? 200 : 404, out);
    }
    if (req.method === 'POST' && p === '/api/self/state-space/project') {
      const out = facade.projectState(String(input.projectId ?? 'default'), input);
      return sendJson(res, out.ok ? 200 : 404, out);
    }
    if (req.method === 'POST' && p === '/api/self/state-space/plan') {
      return sendJson(res, 200, facade.planSteps(input));
    }
    if (await tExt.dispatchExtendedRoute({
      method: req.method, p, req, input, facade, tExt, vault, thinking, dataDir, repoRoot, upstream,
      attentionReports, buildAdapterPresets, isPlaceholderUpstream, sendJson, res,
    })) return undefined;
    if (req.method === 'GET' && p === '/api/scorecard/board') return sendJson(res, 200, { ok: true, nodes: facade.getScorecardBoard() });
    if (req.method === 'GET' && p === '/api/treasury/summary') {
      return sendJson(res, 200, { ok: true, summary: facade.getTreasurySummary(String(input.projectId ?? '')) });
    }
    if (req.method === 'GET' && p === '/api/sop/state') return sendJson(res, 200, { ok: true, state: sop.state() });
    if (req.method === 'POST' && p === '/api/sop/veto') {
      if (hubs.crisis.isEsbLocked()) return sendJson(res, 423, { ok: false, code: 'ESB_LOCKED' });
      return sendJson(res, 200, sop.triggerVeto(input));
    }
    if (req.method === 'POST' && p === '/api/sop/clear-veto') {
      if (hubs.crisis.isEsbLocked()) return sendJson(res, 423, { ok: false, code: 'ESB_LOCKED' });
      return sendJson(res, 200, sop.clearVeto(input));
    }
    if (p === '/api/cua/audit') return sendJson(res, 200, cua.getAudit());
    if (req.method === 'POST' && ['probe', 'attach', 'execute', 'rollback'].some((op) => p === `/api/cua/${op}`)) {
      if (p !== '/api/cua/probe' && hubs.crisis.isEsbLocked()) return sendJson(res, 423, { ok: false, code: 'ESB_LOCKED' });
      return sendJson(res, 200, cua[p.slice('/api/cua/'.length)](input));
    }
    if (p === '/api/mcp/call') {
      if (!mcp.isReadOnly(input.name) && hubs.crisis.isEsbLocked()) return sendJson(res, 423, { ok: false, code: 'ESB_LOCKED' });
      return sendJson(res, 200, mcp.call(input.name, input.args));
    }
    if (req.method === 'GET' && p === '/api/sentinel/status') {
      return sendJson(res, 200, { ok: true, heartbeats: facade.getSentinelStatus() });
    }
    if (req.method === 'POST' && p === '/api/secret_memorial') return sendJson(res, 200, hubs.crisis.submitMemorial(input));
    if (req.method === 'GET' && p === '/api/secret_memorial') return sendJson(res, 200, hubs.crisis.listMemorials(input.view));
    if (req.method === 'GET' && p === '/api/institution/vitality') return sendJson(res, 200, hubs.crisis.vitality());
    if (req.method === 'GET' && p === '/api/ui/snapshot') {
      // Panoramic state in one request. Memorial bodies are deliberately never read here.
      const projectId = String(input.projectId ?? 'default');
      const sopState = sop.state();
      const governance = {
        esbLocked: hubs.crisis.isEsbLocked(), sopFrozen: sopState.frozen === true, sopState: sopState.current,
        yellowListed: facade.isYellowListed(projectId), sentinel: facade.getSentinelStatus(),
      };
      const snap = facade.getProjectSnapshot(projectId) ?? {};
      const fourChannels = { // authoritative live values; rootAnchor is honestly 'UNKNOWN' when absent, never a faked 100
        rootAnchor: snap.state?.rootGoal ?? 'UNKNOWN', revision: snap.revision ?? 0, goodCount: snap.revision ?? 0,
        badCount: snap.state?.openResiduals?.length ?? 0,
        freedom: { activeBranches: facade.listProjectBranches(projectId).length, canRefuse: true },
      };
      return sendJson(res, 200, {
        ok: true, capturedAt: Date.now(), projectId, governance,
        vitality: hubs.crisis.vitality().vitality, scorecard: facade.getScorecardBoard(),
        residual: facade.getResidualVector(projectId),
        dualEntry: facade.getDualEntrySummary(projectId), fourChannels,
        growthLedger: facade.getGrowthLedger(projectId),
        processStack: facade.getProcessStack(projectId, { scope: 'active' }),
        ir: facade.projectUi({ command: 'snapshot', projectId, governanceState: governance }).ir,
      });
    }
    if (p === '/api/task/run') {
      if (input && typeof input === 'object') delete input.authorizedWriteKeys; // HTTP clients must never self-grant a write domain
      const esb = hubs.crisis.assertNotEsbLocked();
      if (!esb.ok) return sendJson(res, 423, esb);
      if (sop.state().frozen) return sendJson(res, 423, { ok: false, code: 'DELIVERY_FROZEN_BY_VETO' });
      if (guard.isDraining()) return sendJson(res, 503, { ok: false, code: 'DRAINING' });
      return sendJson(res, 200, facade.runTask(input));
    }
    if (req.method === 'POST' && p === '/api/institution/audit-chain') {
      return sendJson(res, 200, hubs.runChainAudit(input.projectId));
    }
    if (req.method === 'POST' && p === '/api/institution/tour') {
      if (hubs.crisis.isEsbLocked()) return sendJson(res, 423, { ok: false, code: 'ESB_LOCKED' });
      return sendJson(res, 200, facade.runInstitutionTour(input));
    }
    if (req.method === 'POST' && p === '/api/institution/arbitrate-goal') {
      if (hubs.crisis.isEsbLocked()) return sendJson(res, 423, { ok: false, code: 'ESB_LOCKED' });
      return sendJson(res, 200, facade.arbitrateGoalChange(input));
    }
    if (req.method === 'POST' && p === '/api/ui/project') {
      if (input?.execute === true && hubs.crisis.isEsbLocked()) return sendJson(res, 423, { ok: false, code: 'ESB_LOCKED' });
      return sendJson(res, 200, facade.projectUi(input));
    }
    if (p === '/api/repo/ingest') {
      const r = facade.ingestRepo(typeof input.rootDir === 'string' ? input.rootDir : '', input.opts);
      return sendJson(res, r.ok === false && r.code === 'INVALID_ROOT_DIR' ? 400 : 200, r);
    }
    if (req.method === 'POST' && p === '/api/repo/shishan-scan') {
      const rootDir = typeof input.rootDir === 'string' ? input.rootDir : '';
      const r = facade.scanRepoShishan(rootDir, input);
      return sendJson(res, r.ok === false && r.code === 'INVALID_ROOT_DIR' ? 400 : 200, r);
    }
    if (p === '/api/world/snapshot') {
      return sendJson(res, 200, { ok: true, ...facade.getProjectSnapshot(String(input.projectId ?? 'default')) });
    }
    if (p.startsWith('/api/bridge/')) {
      const op = p.slice('/api/bridge/'.length);
      if (bridgeOps.has(op) && bridgeWriteOps.has(op) && hubs.crisis.isEsbLocked()) {
        return sendJson(res, 423, { ok: false, code: 'ESB_LOCKED' });
      }
      if (bridgeOps.has(op)) return sendJson(res, 200, await bridge[op](input));
    }
    if (req.method === 'POST' && p === '/api/wish/preview') return sendJson(res, 200, previewWishIntent(input));
    if (req.method === 'GET' && p === '/api/ui/report') {
      const projectId = String(input.projectId ?? 'default');
      const sopState = sop.state();
      const governance = {
        esbLocked: hubs.crisis.isEsbLocked(), sopFrozen: sopState.frozen === true, sopState: sopState.current,
        yellowListed: facade.isYellowListed(projectId), sentinel: facade.getSentinelStatus(),
      };
      const stack = tExt.attentionStack(dataDir).getStack(projectId);
      const activeContradictions = [...new Set(stack.openDebts.map((d) => d.contradiction).filter(Boolean))];
      const maturity = facade.evaluateMaturitySnapshot();
      const align = facade.getLastAlignment(projectId)?.alignment || null;
      const feed = facade.getSteerFeed(projectId);
      const brief = tExt.supervisorBrief({
        alignment: align, closure: null, openDebts: stack.openDebts, activeContradictions,
        baselineDrift: stack.baselineDrift, epistemicConfidence: stack.epistemicConfidence,
        pendingCorrections: feed?.pendingCorrections || [], maturity,
      });
      const out = facade.projectUi({
        command: 'report', projectId, governanceState: governance, vitality: hubs.crisis.vitality().vitality,
        maturity, brief, attention: stack,
      });
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(out.reportTxt ?? '');
    }
    if (req.method === 'GET' && p === '/api/wish/snapshots') {
      return sendJson(res, 200, listWishSnapshots({ dataDir, appId: input.appId }));
    }
    if (p.startsWith('/api/wish/')) {
      const fn = wishDo[p.slice('/api/wish/'.length)];
      if (fn && hubs.crisis.isEsbLocked()) return sendJson(res, 423, { ok: false, code: 'ESB_LOCKED' });
      if (fn && sop.state().frozen) return sendJson(res, 423, { ok: false, code: 'DELIVERY_FROZEN_BY_VETO' });
      if (fn) {
        const op = p.slice('/api/wish/'.length);
        // Governance gate runs BEFORE any wish file is touched; denial means zero disk writes.
        const rand = (n) => Math.random().toString(36).slice(2, 2 + n);
        const gov = facade.runTask({
          projectId: `wish:${input.appId}`, subjectId: 'wish-user', receiptId: `wish-${Date.now()}-${rand(6)}`,
          branchId: `wb-${Date.now()}-${rand(4)}`, goal: 'wish_lifecycle',
          action: { capability: 'local_write', target: input.appId, reversibility: 'R1' },
          lensPatch: { op, appId: input.appId },
        });
        if (gov.ok !== true) {
          return sendJson(res, gov.code === 'ESB_LOCKED' ? 423 : 403,
            { ok: false, code: gov.code ?? 'GOVERNANCE_DENIED', governance: { ok: false, code: gov.code } });
        }
        const out = fn({ ...input, dataDir });
        return sendJson(res, 200, out?.ok === false ? out : { ...out, governance: { ok: true, code: gov.code } });
      }
    }
    return sendJson(res, 404, { ok: false, code: 'NOT_FOUND' });
  }

  let inFlight = 0;
  let idleWaiter = null;
  const settle = () => { if (inFlight === 0 && idleWaiter) idleWaiter(); };

  const server = http.createServer((req, res) => {
    inFlight += 1;
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      inFlight -= 1;
      settle();
    };
    res.on('finish', done);
    res.on('close', done);
    res.on('error', done);
    req.on('aborted', done);
    req.on('error', done);
    const url = new URL(req.url, 'http://localhost');
    route(req, res, url).catch((err) => {
      const status = err.status ?? 400;
      const code = err.code ?? String(err.message).split(' ')[0];
      if (!res.headersSent) sendJson(res, status, { ok: false, code, message: err.message });
      else res.end();
    });
  });

  let auditLoop = null;
  return {
    start: (port) => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        auditLoop?.stop();
        auditLoop = hubs.startPeriodicAudit({ intervalMs: auditIntervalMs, projectIds: hubs.listProjectIds });
        resolve({ port: server.address().port });
      });
    }),
    stop: async ({ drainTimeoutMs = 3000 } = {}) => {
      auditLoop?.stop();
      auditLoop = null;
      guard.beginDrain();
      const drained = inFlight === 0 || await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), drainTimeoutMs);
        idleWaiter = () => { clearTimeout(timer); resolve(true); };
      });
      idleWaiter = null;
      if (!drained) {
        for (const res of forward.activeSse) {
          res.write('event: server_shutdown\ndata: {"reason":"drain_timeout"}\n\n');
          res.end();
        }
      }
      const closed = new Promise((resolve) => server.close(() => resolve()));
      if (drained) server.closeIdleConnections?.();
      else server.closeAllConnections?.();
      await closed;
      return { drainedCleanly: drained, forcedConnections: !drained };
    },
    beginDrain: () => guard.beginDrain(),
  };
}
