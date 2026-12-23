// tools/start_newtype.mjs - One-click launcher for NewType v3 (zero jargon, safe HMAC bootstrap, auto-heartbeat).
// Keeps runtime/server alive, checks if 18911 is already listening, creates local journal_hmac.key if missing,
// seeds Experience Schema v1 lessons on cold boot, runs an initial L2 self-check tick, and opens the browser.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';
import { seedDefaultExperiencesIfEmpty } from '../runtime/experience_ingest.mjs';
import { createEngineerBrainStore } from '../runtime/engineer_brain.mjs';
import { createRuminationStore } from '../runtime/rumination_and_grounding.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA_DIR = path.join(ROOT, 'data', 'live_18911');
const PORT = Number(process.env.NT_PORT || 18911);
const UPSTREAM = process.env.NT_V3_UPSTREAM || 'https://api.codekey.ai';
const URL_HOME = `http://127.0.0.1:${PORT}/`;

fs.mkdirSync(DATA_DIR, { recursive: true });
const keyPath = path.join(ROOT, 'data', 'journal_hmac.key');
if (!fs.existsSync(keyPath)) {
  const gen = {
    activeKeyId: 'local-k1',
    keys: { 'local-k1': crypto.randomBytes(24).toString('hex') },
    revokedKeyIds: [],
  };
  fs.writeFileSync(keyPath, JSON.stringify(gen, null, 2), 'utf8');
  console.log('[NewType] 已为你自动生成本地签名钥匙（仅存本机 data/，绝不上传 GitHub）。');
}
const KEY_CFG = JSON.parse(fs.readFileSync(keyPath, 'utf8'));

// Seed standard Experience Schema v1 lessons if this instance is starting fresh.
const seedOut = seedDefaultExperiencesIfEmpty({ dataDir: DATA_DIR, repoRoot: ROOT });
console.log(`[NewType] 经验库初始化：${seedOut.skipped ? `已有 ${seedOut.totalRules} 条` : `已注入 ${seedOut.acceptedCount} 条标准经验`}`);

const alreadyUp = await fetch(`${URL_HOME}api/readyz`, { signal: AbortSignal.timeout(1200) })
  .then((r) => r.ok)
  .catch(() => false);
if (alreadyUp) {
  console.log(`[NewType] 服务已在运行：${URL_HOME}（直接帮你打开浏览器）`);
  if (process.platform === 'win32' && !process.env.NT_NO_OPEN) {
    spawn('cmd', ['/c', 'start', '', URL_HOME], { detached: true, stdio: 'ignore' }).unref();
  }
  process.exit(0);
}

const facade = createRuntimeFacade({ dataDir: DATA_DIR, keyConfig: KEY_CFG, repoRoot: ROOT });
const srv = createV3Server({ facade, upstream: UPSTREAM, dataDir: DATA_DIR, auditIntervalMs: 60_000 });
const { port } = await srv.start(PORT);

// Optional bounded self-check heartbeat so the engineer brain stays awake without manual clicks.
const runHeartbeat = () => {
  try {
    const stack = facade.thinkingExt.attentionStack(DATA_DIR).getStack('demo');
    const contradictions = [...new Set((stack.openDebts || []).map((d) => d.contradiction).filter(Boolean))];
    const maturity = facade.evaluateMaturitySnapshot();
    const out = createEngineerBrainStore(DATA_DIR).tick({
      repoRoot: ROOT,
      openDebts: stack.openDebts || [],
      contradictions,
      maturity,
      baselineDrift: stack.baselineDrift || null,
    });
    const rum = createRuminationStore(DATA_DIR).ruminate({ repoRoot: ROOT, maxCards: 3 });
    console.log(`[NewType 心跳#${out.heartbeatCount}] ${out.readiness.level} (${out.readiness.passed}/${out.readiness.total}) `
      + `规则=${out.learningSummary.ruleCount} 待办=${out.autoBacklog.length} 反刍待审=${rum.pendingCards.length}`);
  } catch (err) {
    console.error('[NewType 心跳异常]', err?.message || err);
  }
};
runHeartbeat();
const beatTimer = setInterval(runHeartbeat, Math.max(60_000, Number(process.env.NT_HEARTBEAT_MS || 300_000)));
beatTimer.unref?.();

console.log(`NEWTYPE_V3_LIVE_READY http://127.0.0.1:${port}/ dataDir=${DATA_DIR}`);
if (process.platform === 'win32' && !process.env.NT_NO_OPEN) {
  spawn('cmd', ['/c', 'start', '', `http://127.0.0.1:${port}/`], { detached: true, stdio: 'ignore' }).unref();
}

const shutdown = async () => {
  clearInterval(beatTimer);
  await srv.stop({ drainTimeoutMs: 500 });
  facade.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
