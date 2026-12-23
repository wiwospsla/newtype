// Host-level L4 extension_seams subprocess verification + Zero-barrier Experience Pack export/import tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { seedDefaultExperiencesIfEmpty, exportExperiencePack, importExperiencePack } from '../runtime/experience_ingest.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-l4', secret: 'l4-disk-seam-secret-0123456789abc', scopes: ['read', 'write', 'admin'] };

test('L4-DISK-SEAM-1 swaps two independent disk plugin .mjs files in subprocess with rollback & throw isolation', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-disk-seam-'));
  try {
    const plugA = path.join(d, 'plugin_a.mjs');
    const plugB = path.join(d, 'plugin_b.mjs');
    const plugBad = path.join(d, 'plugin_bad.mjs');
    fs.writeFileSync(plugA, "export const id = 'disk_a'; export const hooks = { onBrief: (p) => ({ ...p, tag: 'DISK_A' }) };\n");
    fs.writeFileSync(plugB, "export const id = 'disk_b'; export const hooks = { onBrief: (p) => ({ ...p, tag: 'DISK_B' }) };\n");
    fs.writeFileSync(plugBad, "export const id = 'disk_bad'; export const hooks = { onBrief: () => { throw new Error('BOOM'); } };\n");

    const runnerUrl = pathToFileURL(path.join(ROOT, 'runtime', 'plugin_runner.mjs')).href;
    const hostScript = [
      `import { createPluginRunner } from ${JSON.stringify(runnerUrl)};`,
      "const runner = createPluginRunner();",
      "const modA = await import(process.env.PLUG_A);",
      "const modB = await import(process.env.PLUG_B);",
      "const modBad = await import(process.env.PLUG_BAD);",
      "runner.registerImpl(modA.id, modA.hooks);",
      "runner.registerImpl(modB.id, modB.hooks);",
      "runner.registerImpl(modBad.id, modBad.hooks);",
      "const r1 = runner.runHook('onBrief', { n: 1 });",
      "const sw = runner.swapActiveImpl('onBrief', modB.id);",
      "const r2 = runner.runHook('onBrief', { n: 1 });",
      "const rb = runner.rollbackHook('onBrief');",
      "const r3 = runner.runHook('onBrief', { n: 1 });",
      "runner.swapActiveImpl('onBrief', modBad.id);",
      "const rBad = runner.runHook('onBrief', { n: 1 });",
      "console.log(JSON.stringify({ r1, sw, r2, rb, r3, rBad }));",
    ].join(' ');

    const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', hostScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PLUG_A: pathToFileURL(plugA).href,
        PLUG_B: pathToFileURL(plugB).href,
        PLUG_BAD: pathToFileURL(plugBad).href,
      },
    }));
    assert.equal(out.r1.output.tag, 'DISK_A');
    assert.equal(out.sw.ok, true);
    assert.equal(out.r2.output.tag, 'DISK_B');
    assert.equal(out.rb.ok, true);
    assert.equal(out.r3.output.tag, 'DISK_A');
    assert.equal(out.rBad.ok, false);
    assert.equal(out.rBad.code, 'PLUGIN_THROW');
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('EXP-PACK-1 exports/imports experience packs with polarity/role separation & rejects vague venting', async () => {
  const d1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-pack-src-'));
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-pack-dst-'));
  const facade = createRuntimeFacade({ dataDir: d1, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d1 });
  try {
    seedDefaultExperiencesIfEmpty({ dataDir: d1, repoRoot: ROOT });
    const full = exportExperiencePack({ dataDir: d1 });
    assert.equal(full.ok, true);
    assert.equal(full.schema, 'newtype.experience_pack.v1');
    assert.equal(full.totalCount, 26);
    assert.ok(full.lessonCount > 0 && full.experienceCount > 0);
    assert.equal(full.lessonCount + full.experienceCount, full.totalCount);

    const imp = importExperiencePack({ dataDir: d2, pack: { entries: [...full.entries, { rule: '好烦啊' }] } });
    assert.equal(imp.acceptedCount, 26);
    assert.equal(imp.rejectedCount, 1);

    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const lessonsOnly = await (await fetch(`${base}/api/ego/learning-loop?polarity=lesson`)).json();
    assert.equal(lessonsOnly.ok, true);
    assert.ok(lessonsOnly.rules.length > 0);
    assert.ok(lessonsOnly.rules.every((r) => r.polarity === 'lesson'));

    const expHttp = await (await fetch(`${base}/api/ego/learning-export?role=operator`)).json();
    assert.equal(expHttp.ok, true);
    assert.ok(expHttp.entries.every((e) => e.role === 'operator'));
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d1, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    fs.rmSync(d2, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
