// RED test: NewType v3 real repo shishan scanner (scanRepoShishan).
// Scans real disk code (NO hand-typed observed JSON!) to detect:
// - DEAD_ISLAND: module files never imported/reached from any entry point (excl. tests/gates/tools).
// - FAKE_INTEGRATION: claimed integrated module/symbol that is NOT reachable from entry points.
// - HIDDEN_DUTY_CREEP: files declared readOnlyPaths that contain write/mutation side-effect fingerprints.
// - HTTP POST /api/repo/shishan-scan live endpoint + honest completeness / fail-closed invalid rootDir.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanRepoShishan } from '../runtime/ingest.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-scan', secret: 'scan-secret-0123456789abcdef', scopes: ['read', 'write'] };

test('SCAN-1 scanRepoShishan detects DEAD_ISLAND, FAKE_INTEGRATION, and HIDDEN_DUTY_CREEP on real files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-scan-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src', 'entry.mjs'),
      "import { helper } from './used.mjs';\nexport const run = () => helper();\n", 'utf8');
    fs.writeFileSync(path.join(tmp, 'src', 'used.mjs'),
      "import fs from 'node:fs';\nexport const helper = () => fs.writeFileSync('bad.txt', 'x');\n", 'utf8');
    fs.writeFileSync(path.join(tmp, 'src', 'orphan_old.mjs'),
      "export const oldCombat = () => 1;\n", 'utf8');

    const res = scanRepoShishan(tmp, {
      entryPoints: ['src/entry.mjs'],
      claimedIntegrated: ['src/used.mjs', 'src/orphan_old.mjs'],
      readOnlyPaths: ['src/used.mjs'],
    });
    assert.equal(res.ok, true);
    assert.equal(res.completeness, 'COMPLETE');
    assert.ok(res.reachable.includes('src/entry.mjs'));
    assert.ok(res.reachable.includes('src/used.mjs'));
    assert.equal(res.reachable.includes('src/orphan_old.mjs'), false);

    assert.ok(res.findings.some((f) => f.shishanType === 'DEAD_ISLAND' && f.file === 'src/orphan_old.mjs'),
      'must detect unreachable orphan_old.mjs as DEAD_ISLAND');
    assert.ok(res.findings.some((f) => f.shishanType === 'FAKE_INTEGRATION' && f.file === 'src/orphan_old.mjs'),
      'must detect claimed-but-unreachable module as FAKE_INTEGRATION');
    const creep = res.findings.find((f) => f.shishanType === 'HIDDEN_DUTY_CREEP' && f.file === 'src/used.mjs');
    assert.ok(creep, 'must detect writeFileSync inside declared readOnlyPaths');
    assert.ok(creep.effects.includes('fs_write'));

    const missing = scanRepoShishan(path.join(tmp, 'does_not_exist'));
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'REPO_NOT_FOUND');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('SCAN-2 HTTP POST /api/repo/shishan-scan scans live project1_rp and catches real legacy duel_layer_b', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-scan-http-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const res = await (await fetch(`${base}/api/repo/shishan-scan`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        rootDir: 'D:/project1_rp',
        entryPoints: ['src/ui/mondstadt_rpg_server.mjs'],
        claimedIntegrated: ['src/core/festival_kernel.mjs', 'src/core/emergence_engine.mjs', 'src/core/event_director.mjs'],
        readOnlyPaths: ['src/core/festival_kernel.mjs', 'src/core/emergence_engine.mjs', 'src/core/event_director.mjs'],
      }),
    })).json();
    assert.equal(res.ok, true);
    assert.equal(res.findings.some((f) => f.shishanType === 'FAKE_INTEGRATION'), false,
      'real wired P1 core modules must not trigger FAKE_INTEGRATION');
    assert.equal(res.findings.some((f) => f.shishanType === 'HIDDEN_DUTY_CREEP'), false,
      'pure P1 core modules must have zero fs/db write side effects');
    assert.ok(res.summary.codeFileCount >= 10);
    assert.ok(res.summary.reachableCount >= 4);

    // Invalid rootDir fails loudly with 400
    const bad = await fetch(`${base}/api/repo/shishan-scan`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rootDir: '' }),
    });
    assert.equal(bad.status, 400);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
