import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { enterHarness, exitHarness } from '../src/ai_harness.mjs';

function makeEnv(t) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-harness-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, '黑板.md'), '# 黑板\n\n## 1. 用户原话\n\n## 2. 踩过的坑\n\n## 4. 做到哪了\n', 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'data', 'user_data.json'), JSON.stringify({ profile: {}, taboos: [], preferences: [] }), 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'data', 'experiences_data.json'), JSON.stringify([]), 'utf8');
  return tmpDir;
}

test('AI 外部使用架：进门强制落黑板+提醒查资料；出门抓到说谎/说屁话/没查资料直接拦死', (t) => {
  const rootDir = makeEnv(t);

  // 1. 进门：必须落黑板，且陌生任务强制要求去查资料
  const enter = enterHarness({
    rootDir,
    userMessage: '不准说谎话，必须去查资料',
    taskText: '配置 Nginx 反向代理 WebSocket',
  });
  assert.equal(enter.entered, true);
  assert.equal(enter.needWebSearch, true);
  assert.match(enter.nextActionRule, /必须先去查资料/);
  assert.match(fs.readFileSync(path.join(rootDir, '黑板.md'), 'utf8'), /不准说谎话，必须去查资料/);

  // 2. 出门抓屁话：出现“大概/以后注意”直接拦死
  assert.throws(
    () =>
      exitHarness({
        rootDir,
        replyText: '大概已经修好了，以后注意',
        claims: [{ claim: '黑板已写', evidenceFile: path.join(rootDir, '黑板.md'), evidenceQuote: '不准说谎话' }],
      }),
    /说屁话\/空话\/靠猜/
  );

  // 3. 出门抓说谎：引用了文件里根本不存在的话，过桥变 YELLOW 直接拦死
  assert.throws(
    () =>
      exitHarness({
        rootDir,
        replyText: '已经全部上线运行',
        claims: [{ claim: '黑板写了已上线', evidenceFile: path.join(rootDir, '黑板.md'), evidenceQuote: '已经上线运行' }],
      }),
    /抓到说谎\/脑补/
  );

  // 4. 出门抓没查资料：requireSearch=true 但 sources 为空，直接拦死
  assert.throws(
    () =>
      exitHarness({
        rootDir,
        replyText: '已经查完并写进黑板',
        requireSearch: true,
        sources: [],
        claims: [{ claim: '黑板有原话', evidenceFile: path.join(rootDir, '黑板.md'), evidenceQuote: '不准说谎话' }],
      }),
    /没查资料就想交差/
  );

  // 5. 全部真凭实据过关：说人话 + 真原文证据 + 查过的资料来源 -> 放行
  const ok = exitHarness({
    rootDir,
    replyText: '已把你的原话写进黑板并查完资料确认',
    requireSearch: true,
    sources: ['https://nginx.org/en/docs/http/websocket.html'],
    claims: [{ claim: '黑板已记录原话', evidenceFile: path.join(rootDir, '黑板.md'), evidenceQuote: '不准说谎话' }],
  });
  assert.equal(ok.allowedToReply, true);
  assert.equal(ok.verifiedClaims.length, 1);
});
