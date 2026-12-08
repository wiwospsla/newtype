import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMiniFramework } from '../src/mini_framework.mjs';

test('最小框架：新手自然语言原样定制(不乱解析) + 自动广播给所有Agent + 一键关闭规则 + 违规自动扣分广播', async (t) => {
  const sb = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-fw-'));
  t.after(() => fs.rmSync(sb, { recursive: true, force: true }));

  const boardPath = path.join(sb, '黑板.md');
  fs.writeFileSync(boardPath, '# 黑板\n## 1. 用户原话\n- 锚点原文\n', 'utf8');

  const fw = createMiniFramework({ rootDir: sb });

  // 1. 注册两个异构 Agent 订阅广播
  const inboxDS = [];
  const inboxCL = [];
  fw.registerAgent('deepseek', (ev) => inboxDS.push(ev));
  fw.registerAgent('claude', (ev) => inboxCL.push(ev));

  // 2. 新手用自然语言随心定制（带例外条件，验证框架原样保存不靠死正则破坏原意）
  const c1 = fw.customize('平时别用表格，除了对比优缺点时可以用表格');
  assert.equal(c1.rule.id, 'R-001');
  assert.deepEqual(c1.broadcast.deliveredTo.sort(), ['claude', 'deepseek']);
  assert.equal(inboxDS.length, 1);
  assert.equal(inboxCL.length, 1);

  // 3. 跑自动流程：LLM 收到的 systemDirective 原样包含新手定制规则
  let seenDirective = '';
  const ok = await fw.run({
    modelId: 'claude',
    userMessage: '帮我对比两个方案',
    callFn: async (ctx) => {
      seenDirective = ctx.systemDirective;
      return {
        replyText: '已按你的定制规则核对黑板原文',
        claims: [{ claim: '有锚点', evidenceFile: boardPath, evidenceQuote: '锚点原文' }],
      };
    },
  });
  assert.equal(ok.blocked, false);
  assert.match(seenDirective, /平时别用表格，除了对比优缺点时可以用表格/);

  // 4. 新手一键关闭 R-001 -> 自动广播并从下次运行中消失
  fw.setRuleEnabled('R-001', false);
  assert.equal(inboxDS[inboxDS.length - 1].type, 'RULE_DISABLED');

  // 5. 模型违规说屁话 -> 自动扣分并向全体 Agent 广播违规通告
  const bad = await fw.run({
    modelId: 'deepseek',
    userMessage: '检查一下',
    callFn: async () => ({ replyText: '大概没问题，以后注意', claims: [] }),
  });
  assert.equal(bad.blocked, true);
  assert.equal(bad.penaltyState.trustScore, 75);
  assert.equal(inboxCL[inboxCL.length - 1].type, 'VIOLATION_PENALTY');
  assert.equal(inboxCL[inboxCL.length - 1].modelId, 'deepseek');

  // 6. 验证广播历史确实落盘在 data/broadcast.jsonl
  const logLines = fs.readFileSync(path.join(sb, 'data', 'broadcast.jsonl'), 'utf8').trim().split('\n');
  assert.ok(logLines.length >= 3);
});
