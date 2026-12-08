// tests/portable_sync.test.mjs — probeUnknownRepo 子包探测 + 红线（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { probeUnknownRepo, computeMerkleRoot } from '../core/portable_sync.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function repo(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psync-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, body] of Object.entries(files)) { const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body, 'utf8'); }
  return dir;
}

test('红线：<=135 行、零相对 import', () => {
  const s = fs.readFileSync(path.join(root, 'core/portable_sync.mjs'), 'utf8');
  assert.ok(s.split(/\r?\n/).length <= 135, `行数 ${s.split(/\r?\n/).length}`);
  assert.equal(/^\s*import\s[^;]*from\s+['"]\.{1,2}\//m.test(s), false);
});

test('根有 package.json：原行为不变，subPackages 为空', (t) => {
  const p = probeUnknownRepo(repo(t, { 'package.json': JSON.stringify({ main: './lib/a.js', scripts: { start: 'node server/run.js' }, dependencies: { x: '1' } }), 'index.js': '', 'test/a.js': '' }));
  assert.equal(p.hasPackageJson, true); assert.deepEqual(p.subPackages, []);
  assert.deepEqual(p.entryCandidates, ['index.js', 'lib/a.js', 'server/run.js']); assert.equal(p.missingNodeModules, true); assert.deepEqual(p.testFiles, ['test/a.js']);
});

test('根无 package.json：合并 Server/Client 子包，入口带前缀；损坏的子包 package.json 被忽略不抛错', (t) => {
  const p = probeUnknownRepo(repo(t, { 'Server/package.json': '{"main":"index.js","dependencies":{"express":"4"}}', 'Server/index.js': '', 'Client/package.json': '{坏', 'backend/package.json': '{"scripts":{"start":"node app.js"}}' }));
  assert.deepEqual(p.subPackages, ['Server', 'backend']); assert.deepEqual(p.entryCandidates, ['Server/index.js', 'backend/app.js']);
  assert.deepEqual(p.runtimeDependencies, ['express']);
  const none = probeUnknownRepo(repo(t, { 'x.txt': '' }));
  assert.equal(none.hasPackageJson, false); assert.deepEqual(none.subPackages, []); assert.deepEqual(none.entryCandidates, []);
});

test('computeMerkleRoot 与顺序无关', () => {
  const a = [{ id: 'a', content: 1 }, { id: 'b', content: 2 }];
  assert.equal(computeMerkleRoot(a), computeMerkleRoot([...a].reverse()));
});
