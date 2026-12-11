// tests/plugin_bus.test.mjs — 插件文件被删除后自动注销，加载失败的文件被删也不留僵尸 mtime
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBus } from '../cage-app/plugin_bus.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('scan：删除插件文件后注销插件；坏插件文件删除后不抛错', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbus-')); const plug = path.join(dir, 'plugins'); fs.mkdirSync(plug);
  try {
    fs.writeFileSync(path.join(plug, 'good.mjs'), "export default { name: 'good_p', onRequest() {} };\n");
    fs.writeFileSync(path.join(plug, 'bad.mjs'), 'throw new Error("boom");\n');
    const bus = createBus(dir);
    await bus.scan(plug);
    assert.ok(bus.list().includes('good_p'));
    fs.rmSync(path.join(plug, 'good.mjs')); fs.rmSync(path.join(plug, 'bad.mjs'));
    await sleep(1100);
    await bus.scan(plug);
    assert.ok(!bus.list().includes('good_p'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
