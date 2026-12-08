import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveExperience, lookupBeforeAct } from '../src/experience_lookup.mjs';

test('经验查与用：本地有经验直接命中避雷；本地没有时明确提示去外部搜索，不准瞎猜', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-lookup-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const expFile = path.join(tmpDir, 'exp.json');
  const boardPath = path.join(import.meta.dirname, '..', '黑板.md');

  // 1. 存入一条过桥验真的真实经验
  const saved = saveExperience(expFile, {
    scene: '在 Windows 解压带中文文件名的 tar.gz 压缩包',
    trap: '用系统自带 tar.exe 会静默丢文件并报错 Invalid empty pathname',
    howToSucceed: '把 Git usr/bin 加到 PATH 后调用 MSYS tar.exe 解压，并核对解压数量与列表一致',
    source: '2026-12-03 实测',
    evidenceFile: boardPath,
    evidenceQuote: 'Windows 自带 tar 解压中文文件名会丢文件',
  });
  assert.equal(saved.status, 'ADDED');
  assert.equal(saved.item.bridgeStatus, 'GREEN');

  // 2. 下次动手前先查：能直接命中这条经验
  const hit = lookupBeforeAct(expFile, '我要在 Windows 解压一个中文 tar.gz 文件');
  assert.equal(hit.found, true);
  assert.equal(hit.needWebSearch, false);
  assert.match(hit.matched[0].howToSucceed, /MSYS tar\.exe/);

  // 3. 遇到完全陌生的新任务：本地没经验 -> 明确要求去 web_search 查人类真实经验，不准瞎猜
  const miss = lookupBeforeAct(expFile, '给客户配置微信小程序支付回调验签');
  assert.equal(miss.found, false);
  assert.equal(miss.needWebSearch, true);
  assert.match(miss.hint, /web_search/);
});
