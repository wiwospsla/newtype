// End-to-end test for IRONPILE scripts/run_and_feed.mjs -> /api/ego/metabolic-intake -> /api/ego/engineer-brief
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-ip', secret: 'ironpile-feed-test-secret-0123456', scopes: ['read', 'write'] };

test('IRONPILE-1 run_and_feed feeds failing command into metabolic-intake & engineer-brief surfaces it', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-ironpile-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const script = path.join(ROOT, 'scripts', 'run_and_feed.mjs');
    let failed = false;
    try {
      await execFileAsync(process.execPath, [
        script, '--', process.execPath, '-e', "console.error('ASSERT_FAIL learning_spine.mjs broken'); process.exit(3);",
      ], {
        encoding: 'utf8',
        env: { ...process.env, NT_BASE_URL: base, NT_BOUNDARY: 'arch_gates' },
      });
    } catch (err) {
      failed = err.code === 3;
    }
    assert.equal(failed, true, 'run_and_feed must preserve child non-zero exit code');

    const eb = await (await fetch(`${base}/api/ego/engineer-brief?target=learning_spine.mjs`)).json();
    assert.equal(eb.ok, true);
    assert.ok(Array.isArray(eb.recentFriction) && eb.recentFriction.length >= 1, 'recentFriction must surface fed failure');
    assert.ok(eb.recentFriction[0].symptom.includes('ASSERT_FAIL'));
    assert.ok(eb.recentFriction[0].evidenceRef.includes('#exit=3'));
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
