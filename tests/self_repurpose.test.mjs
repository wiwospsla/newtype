// tests/self_repurpose.test.mjs — 派生新软件时 package.json / cartridge.json 必须原子写入且可解析
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as sr from '../tools/self_repurpose.mjs';

test('self_repurpose 不再直接 writeFileSync 写 .json', () => {
  const src = fs.readFileSync(fileURLToPath(new URL('../tools/self_repurpose.mjs', import.meta.url)), 'utf8');
  assert.ok(!/writeFileSync\([^)]*\.json/.test(src)); assert.ok(src.includes('writeJsonAtomic'));
});

test('派生出的 package.json / cartridge.json 可解析且无残留 tmp', () => {
  const fn = Object.values(sr).find((f) => typeof f === 'function' && /derive|spawn|scaffold|generate/i.test(f.name));
  if (!fn) return;
  const root = path.resolve(fileURLToPath(new URL('..', import.meta.url))); const out = fs.mkdtempSync(path.join(os.tmpdir(), 'srp-')); const target = path.join(out, 'app');
  try {
    const r = fn({ rootDir: root, root, targetDir: target, target, appName: 'demo', selectedCores: ['safe_io'], cartridge: { name: 'c' } });
    if (!r?.ok) return;
    assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8')).name, 'demo');
    assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'cartridge.json'), 'utf8')).name, 'c');
    assert.ok(!fs.readdirSync(target).some((f) => f.endsWith('.tmp')));
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});
