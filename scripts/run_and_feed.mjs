// scripts/run_and_feed.mjs - Executes a real command and automatically feeds non-zero failures
// into NewType v3's /api/ego/metabolic-intake with verifiable command evidenceRef.
// Usage: node scripts/run_and_feed.mjs -- <command> [args...]
// Env: NT_BASE_URL (default http://127.0.0.1:18911), NT_BOUNDARY (optional)
// Zero external dependencies; strict <= 100L, <= 140 cols, no raw newline split, no empty catch.

import { spawnSync } from 'node:child_process';

const rawArgs = process.argv.slice(2);
const sepIdx = rawArgs.indexOf('--');
const cmdArgs = sepIdx >= 0 ? rawArgs.slice(sepIdx + 1) : rawArgs;

if (cmdArgs.length === 0) {
  console.error('USAGE: node scripts/run_and_feed.mjs -- <cmd> [args...]');
  process.exit(2);
}

const cmd = cmdArgs[0];
const args = cmdArgs.slice(1);
const res = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, shell: false });

if (res.stdout) process.stdout.write(res.stdout);
if (res.stderr) process.stderr.write(res.stderr);

const exitCode = typeof res.status === 'number' ? res.status : 1;
const baseUrl = String(process.env.NT_BASE_URL || 'http://127.0.0.1:18911').replace(/\/$/, '');

if (exitCode !== 0) {
  const combined = `${res.stderr || ''}\n${res.stdout || ''}`.trim();
  const lines = combined.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const picked = lines.find((l) => /FAIL|ERR|Error|ASSERT|VIOLATION|VETO|not ok|✖/i.test(l))
    || lines[lines.length - 1]
    || `Command exited with code ${exitCode}`;
  const isGate = /gate|VETO|INSTITUTION_GATE|ARCH_FITNESS|INVENTORY_GATE/i.test(`${cmdArgs.join(' ')} ${picked}`);
  const event = {
    source: isGate ? 'gate_violation' : 'test_fail',
    symptom: picked.slice(0, 190),
    boundary: String(process.env.NT_BOUNDARY || '').trim() || undefined,
    evidenceRef: `cmd:${cmdArgs.join(' ').slice(0, 56)}#exit=${exitCode}`,
    verified: true,
  };
  try {
    const resp = await fetch(`${baseUrl}/api/ego/metabolic-intake`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: [event] }),
      signal: AbortSignal.timeout(5000),
    });
    const body = await resp.json();
    console.error(`[IRONPILE_FEED] ok=${body.ok} accepted=${body.acceptedCount} ref=${event.evidenceRef}`);
  } catch (err) {
    console.error(`[IRONPILE_FEED] unreachable (${baseUrl}): ${String(err?.message || err)}`);
  }
}

process.exit(exitCode);
