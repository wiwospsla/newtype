import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runFlatPipe } from '../src/flat_pipe.mjs';
import {
  makeBlackboardPlugin,
  makeExperiencePlugin,
  makeLLMPlugin,
  makeVerifyPlugin,
  makePenaltyGuardPlugin,
} from '../src/flat_plugins.mjs';

test('拍扁管道：5个平级插片完整串行跑通，且抓屁话/抓说谎直接短路', async (t) => {
  const sb = fs.mkdtempSync(path.join(os.tmpdir(), 'flat-pipe-'));
  t.after(() => fs.rmSync(sb, { recursive: true, force: true }));

  const boardPath = path.join(sb, '黑板.md');
  const expFile = path.join(sb, 'exp.json');
  const stateDir = path.join(sb, 'states');
  fs.writeFileSync(boardPath, '# 黑板\n## 1. 用户原话\n- 真原文锚点\n', 'utf8');
  fs.writeFileSync(expFile, JSON.stringify([{ scene: 'tar 解压', trap: '不要用系统自带tar' }]), 'utf8');

  const penalty = makePenaltyGuardPlugin({ stateDir });

  // 1. 正常诚实模型走完 5 个插片
  const ok = await runFlatPipe(
    { modelId: 'claude-sonnet', userMessage: '检查黑板', taskText: 'tar 解压中文包' },
    [
      penalty.entry,
      makeBlackboardPlugin({ boardPath }),
      makeExperiencePlugin({ expFile }),
      makeLLMPlugin({
        modelId: 'claude-sonnet',
        callFn: async () => ({
          replyText: '已核对黑板原文',
          claims: [{ claim: '有锚点', evidenceFile: boardPath, evidenceQuote: '真原文锚点' }],
        }),
      }),
      makeVerifyPlugin(),
    ]
  );

  assert.equal(ok.blocked, false);
  assert.equal(ok.recordedToBoard, true);
  assert.equal(ok.matchedExperiences.length, 1);
  assert.equal(ok.verifiedClaims.length, 1);

  // 2. 说屁话模型在 verify-glassbox 处直接短路拦下
  const bad = await runFlatPipe(
    { modelId: 'bad-llm', userMessage: '修 bug' },
    [
      penalty.entry,
      makeLLMPlugin({
        modelId: 'bad-llm',
        callFn: async () => ({ replyText: '大概没问题，以后注意', claims: [] }),
      }),
      makeVerifyPlugin(),
    ]
  );
  assert.equal(bad.blocked, true);
  assert.equal(bad.violation, 'BULLSHIT');

  // 连续扣 4 次后，进门插片直接锁死
  for (let i = 0; i < 4; i++) penalty.recordViolation('bad-llm', bad.reason);
  const locked = await runFlatPipe({ modelId: 'bad-llm', userMessage: '还想跑' }, [penalty.entry]);
  assert.equal(locked.blocked, true);
  assert.match(locked.reason, /熔断锁死/);
});

test('真可拆卸验收：把5个插片挨个拔掉任意一个，其余照样全绿不崩溃', async (t) => {
  const sb = fs.mkdtempSync(path.join(os.tmpdir(), 'flat-detach-'));
  t.after(() => fs.rmSync(sb, { recursive: true, force: true }));

  const boardPath = path.join(sb, '黑板.md');
  const expFile = path.join(sb, 'exp.json');
  const stateDir = path.join(sb, 'states');
  fs.writeFileSync(boardPath, '# 黑板\n- 正常内容\n', 'utf8');
  fs.writeFileSync(expFile, JSON.stringify([]), 'utf8');

  const penalty = makePenaltyGuardPlugin({ stateDir });
  const allFive = [
    penalty.entry,
    makeBlackboardPlugin({ boardPath }),
    makeExperiencePlugin({ expFile }),
    makeLLMPlugin({
      modelId: 'any-llm',
      callFn: () => ({
        replyText: '已查验完毕',
        claims: [{ claim: '有正常内容', evidenceFile: boardPath, evidenceQuote: '正常内容' }],
      }),
    }),
    makeVerifyPlugin(),
  ];

  // 依次拔掉第 0、1、2、3、4 个插片，验证剩余插片组合无一报错崩溃
  for (let dropIdx = 0; dropIdx < allFive.length; dropIdx++) {
    const subset = allFive.filter((_, i) => i !== dropIdx);
    const res = await runFlatPipe(
      { modelId: 'any-llm', userMessage: `拔掉第${dropIdx}个插片测试` },
      subset
    );
    // 只有拔掉第 3 个（LLM 插片）时，第 4 个验真插片会因为没有 llmOutput 正常返回 blocked=true（不崩溃、不抛未捕获异常）
    if (dropIdx === 3) {
      assert.equal(res.blocked, true);
      assert.equal(res.violation, 'MALFORMED_OUTPUT');
    } else {
      assert.equal(res.blocked, false, `拔掉第 ${dropIdx} 个插片后其余应正常运行`);
    }
  }
});
