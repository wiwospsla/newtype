// Reverse-feed hardening tests discovered while driving D:\project1 through NewType v3 (18911):
//   RF-1: ingestLocalRepo & POST /api/repo/ingest reject missing/blank rootDir (never silently ingest process.cwd())
//   RF-2: facade_institution afterRunCommit reports honest freedomProof (no Math.max(1, ...) fake freedom)
//   RF-3: gates/arch_fitness.mjs enforces runtime/facade.mjs <= 220L and runs cold-boot smoke verification
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ingestLocalRepo } from '../runtime/ingest.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-rf', secret: 'rf-secret-0123456789abcdef', scopes: ['read', 'write'] };
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-rf-'));

test('RF-1 ingestLocalRepo & POST /api/repo/ingest reject missing/blank rootDir instead of ingesting cwd', async () => {
  const rEmpty = ingestLocalRepo('');
  assert.equal(rEmpty.ok, false);
  assert.equal(rEmpty.code, 'INVALID_ROOT_DIR');
  const rBlank = ingestLocalRepo('   ');
  assert.equal(rBlank.ok, false);
  assert.equal(rBlank.code, 'INVALID_ROOT_DIR');
  const rUndef = ingestLocalRepo(undefined);
  assert.equal(rUndef.ok, false);
  assert.equal(rUndef.code, 'INVALID_ROOT_DIR');

  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, dataDir: d });
  try {
    const { port } = await srv.start(0);
    const resp = await fetch(`http://127.0.0.1:${port}/api/repo/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dir: 'D:/project1' }),
    });
    assert.equal(resp.status, 400, 'missing rootDir must return HTTP 400, not 200 ingesting cwd');
    const body = await resp.json();
    assert.equal(body.ok, false);
    assert.equal(body.code, 'INVALID_ROOT_DIR');
  } finally {
    await srv.stop();
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('RF-2 facade_institution honest freedomProof: zero active branches => availableOptions=0 & freedom.ok=false', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const r1 = facade.runTask({
      projectId: 'p-rf2', subjectId: 'u1', receiptId: 'rf2-1', branchId: 'b-rf2-1',
      goal: 'rf2_goal', action: { capability: 'read', target: 'a', reversibility: 'R0' },
      lensPatch: { v: 1 },
    });
    assert.equal(r1.ok, true);
    assert.ok(r1.fourChannels.freedom.proof.availableOptions >= 1, 'with 1 active branch, availableOptions >= 1');

    // Revoke the only branch so active branches drop to 0
    const rev = facade.revokeProjectBranch('p-rf2', 'b-rf2-1', { reason: 'exhausted' });
    assert.equal(rev.ok, true);
    assert.equal(facade.listProjectBranches('p-rf2').length, 0);

    // Run a task that does NOT create a new branch (fails gate or uses root) -> must NOT fabricate availableOptions=1!
    const r2 = facade.runTask({
      projectId: 'p-rf2', subjectId: 'u1', receiptId: 'rf2-2', branchId: 'root',
      goal: 'rf2_goal', action: { capability: 'rm_rf', target: 'a', reversibility: 'R0' },
      lensPatch: { v: 2 },
    });
    assert.equal(r2.ok, false);
    if (r2.fourChannels) {
      assert.equal(r2.fourChannels.freedom.proof.availableOptions, 0);
      assert.equal(r2.fourChannels.freedom.ok, false);
    }
    // Also verify source code no longer has Math.max(1, listProjectBranches
    const src = fs.readFileSync(path.join(ROOT, 'runtime', 'facade_institution.mjs'), 'utf8');
    assert.equal(/Math\.max\(\s*1\s*,\s*listProjectBranches/.test(src), false, 'must not fabricate >=1 options');
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('RF-3 gates/arch_fitness.mjs enforces runtime/facade.mjs <= 220L and runs cold-boot smoke check', () => {
  const gateSrc = fs.readFileSync(path.join(ROOT, 'gates', 'arch_fitness.mjs'), 'utf8');
  assert.ok(gateSrc.includes('runtime/facade.mjs') && gateSrc.includes('220'), 'arch_fitness must lock facade <= 220L');
  assert.ok(gateSrc.includes('createRuntimeFacade'), 'arch_fitness must perform cold-boot smoke instantiation');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'gates', 'arch_fitness.mjs')], {
    cwd: ROOT, encoding: 'utf8', timeout: 30000,
  });
  assert.equal(r.status, 0, `arch_fitness failed: ${r.stderr || r.stdout}`);
  assert.match(r.stdout, /ARCH_FITNESS_PASS/);
  assert.match(r.stdout, /coldBoot=ok/);
});
