// scripts/ironpile_check.mjs - One-shot IRONPILE Protocol CLI check (pre-flight & post-flight).
// Combines live static gates + action-topology (anti-Ada 4 checks) + optional engineer-brief
// into a single deterministic exit-code receipt for both humans and coding agents.
// Usage:
//   node scripts/ironpile_check.mjs [--target <fileOrSymbol>] [--project <pid>] [--base <url>] [--strict-anti-ada]
// Zero external dependencies; strict <= 100L, <= 140 cols, no raw newline split, no empty catch.

import path from 'node:path';
import { probeLiveGates } from '../runtime/live_gate_probe.mjs';
import { buildWorkspaceActionTopology } from '../runtime/workspace_action_bridge.mjs';
import { buildEngineerBrief } from '../runtime/engineer_brief.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const readFlag = (name, fallback = '') => {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? String(args[idx + 1]).trim() : fallback;
};
const hasFlag = (name) => args.includes(name);

const target = readFlag('--target', '');
const projectId = readFlag('--project', 'demo');
const baseUrl = readFlag('--base', process.env.NT_BASE_URL || 'http://127.0.0.1:18911').replace(/\/$/, '');
const dataDir = readFlag('--data-dir', path.join(REPO_ROOT, 'data', 'live_18911'));
const strictAntiAda = hasFlag('--strict-anti-ada');

const gates = probeLiveGates(REPO_ROOT);
let topo = null;
let brief = null;
let mode = 'live_http';

try {
  const tResp = await fetch(`${baseUrl}/api/ego/action-topology?projectId=${encodeURIComponent(projectId)}`, {
    signal: AbortSignal.timeout(3000),
  });
  if (tResp.ok) topo = await tResp.json();
  if (target) {
    const bUrl = `${baseUrl}/api/ego/engineer-brief?projectId=${encodeURIComponent(projectId)}&target=${encodeURIComponent(target)}`;
    const bResp = await fetch(bUrl, { signal: AbortSignal.timeout(3000) });
    if (bResp.ok) brief = await bResp.json();
  }
} catch {
  mode = 'offline_local';
}

if (!topo) {
  mode = 'offline_local';
  topo = buildWorkspaceActionTopology({ dataDir, repoRoot: REPO_ROOT, pid: projectId, liveGatesOverride: gates });
}
if (target && !brief) {
  brief = buildEngineerBrief({ repoRoot: REPO_ROOT, dataDir, target });
}

const antiAda = topo?.antiAda || { passed: false, passedCount: 0, totalCount: 4, verdict: 'UNKNOWN' };
const gateOk = Boolean(gates.ok);
const overallOk = gateOk && (!strictAntiAda || Boolean(antiAda.passed));

console.log(`IRONPILE_CHECK mode=${mode} project=${projectId}`);
console.log(`  GATES      : ${gateOk ? 'PASS' : 'FAIL'} (${gates.fileCount} files / ${gates.violationCount} violations)`);
console.log(`  ANTI_ADA   : ${antiAda.passedCount}/${antiAda.totalCount} (${antiAda.verdict})`);
if (Array.isArray(topo?.topActions) && topo.topActions.length > 0) {
  console.log(`  TOP_ACTIONS: ${topo.topActions.map((a) => `[${a.priority}] ${a.id}`).join(' | ')}`);
}
if (brief?.ok) {
  console.log(`  BRIEF      : target=${brief.target} risk=${brief.riskLevel} boundary=${brief.targetBoundary}`
    + ` friction=${(brief.recentFriction || []).length} tests=${(brief.impact?.linkedTests || []).length}`);
  if (Array.isArray(brief.impact?.hubWarnings) && brief.impact.hubWarnings.length > 0) {
    console.log(`  HUB_WARN   : ${brief.impact.hubWarnings.join(' ; ')}`);
  }
}
if (!gateOk && Array.isArray(gates.violations) && gates.violations.length > 0) {
  console.error(`  VIOLATIONS : ${gates.violations.slice(0, 6).join(' | ')}`);
}
console.log(`IRONPILE_VERDICT=${overallOk ? 'PASS' : 'FAIL'}`);
process.exit(overallOk ? 0 : 1);
