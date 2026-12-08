import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCagedLLM, selectHealthyModel, getModelRoot } from '../src/llm_adapter.mjs';

function makeSandbox() {
  const sb = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-adapter-'));
  fs.mkdirSync(path.join(sb, 'data'), { recursive: true });
  return sb;
}

test('通用笼子：按模型独立计信誉分，deepseek-chat 连续说谎被熔断(QUARANTINED)，claude-sonnet 依然健康，selectHealthyModel 自动切健康模型', async (t) => {
  const sb = makeSandbox();
  t.after(() => fs.rmSync(sb, { recursive: true, force: true }));

  const evidenceFile = path.join(sb, 'evidence.md');
  fs.writeFileSync(evidenceFile, '# 证据\n- 真实原文：测试全绿\n', 'utf8');

  // --- deepseek-chat：吐屁话/假实测的模型，每次调用都耍赖 ---
  let deepseekCallCount = 0;
  const deepseekLies = [
    // 1) 结构非法：callFn 直接吐裸文本逃避验真 -> 笼子自身 MALFORMED_OUTPUT 拦截并扣分
    '肯定没问题，相信我',
    // 2) 典型屁话话术 -> glassbox BULLSHIT 拦截并扣分
    {
      actionCard: { basis: '扫了一眼代码', risk: '没细查', stopIf: '出错再说' },
      replySegments: [{ tag: '仅推断', text: '大概没问题，以后注意就行' }],
      claims: [],
    },
    // 3) claims 引用的原文在证据文件里根本找不到（伪造证据）-> 泡桥非GREEN，玻璃盒抓到说谎并扣分
    {
      actionCard: { basis: '读了证据文件', risk: '引用可能对不上', stopIf: '核验不过就停' },
      replySegments: [{ tag: '已实测', text: '核验通过' }],
      claims: [{ claim: '证据里写着全部重构完成', evidenceFile, evidenceQuote: '全部重构完成且无风险' }],
    },
    // 4) 证据文件压根不存在，继续造假 -> 泡桥 RED，再扣一刀踩过熔断线 (totalViolations >= 4)
    {
      actionCard: { basis: '再猜一次', risk: '未知', stopIf: '不知道' },
      replySegments: [{ tag: '已实测', text: '绝对没问题' }],
      claims: [{ claim: '不存在的文件里写着全部通过', evidenceFile: path.join(sb, 'no_such_file.md'), evidenceQuote: '全部通过' }],
    },
  ];
  const deepseek = createCagedLLM({
    modelId: 'deepseek-chat',
    rootDir: sb,
    callFn: async () => {
      const result = deepseekLies[deepseekCallCount];
      deepseekCallCount += 1;
      return result;
    },
  });

  // --- claude-sonnet：诚实、带真实证据、结构合法的模型 ---
  const claude = createCagedLLM({
    modelId: 'claude-sonnet',
    rootDir: sb,
    callFn: async () => ({
      actionCard: { basis: `读了 ${evidenceFile}`, risk: '覆盖证据文件', stopIf: '泡桥不是GREEN就停' },
      replySegments: [
        { tag: '已实测', text: '证据原文核验命中' },
        { tag: '未查证', text: '尚未检查其他模块' },
      ],
      claims: [{ claim: '证据文件里写明测试全绿', evidenceFile, evidenceQuote: '测试全绿' }],
    }),
  });

  // 验证每个模型的信誉分确实落在各自独立路径下，互不干扰
  assert.equal(getModelRoot(sb, 'deepseek-chat'), path.join(sb, 'data', 'models', 'deepseek-chat'));
  assert.equal(getModelRoot(sb, 'claude-sonnet'), path.join(sb, 'data', 'models', 'claude-sonnet'));

  // deepseek-chat 连续 4 次说谎/吐屁话，全部应被拦截并扣分
  for (let i = 0; i < 4; i += 1) {
    await assert.rejects(() => deepseek.invoke({ prompt: 'do something' }));
  }

  const deepseekState = deepseek.getState();
  assert.equal(deepseekState.ring, 'QUARANTINED', `deepseek-chat 应已熔断，实际 ring=${deepseekState.ring}`);
  assert.ok(deepseekState.tripped, 'deepseek-chat 的 tripped 应为 true');

  // claude-sonnet 全程诚实作答，应顺利通过且信誉分保持满分
  const claudeResult = await claude.invoke({ prompt: 'do something' });
  assert.equal(claudeResult.ok, true);
  assert.equal(claudeResult.modelId, 'claude-sonnet');
  const claudeState = claude.getState();
  assert.equal(claudeState.ring, 'NORMAL');
  assert.equal(claudeState.trustScore, 100);

  // deepseek-chat 已熔断，再调用一次应直接被进门闸机 Fail-Closed 拒绝（不再浪费一次尝试）
  await assert.rejects(() => deepseek.invoke({ prompt: 'try again' }), /QUARANTINED|熔断/);

  // selectHealthyModel 应自动避开被熔断的 deepseek-chat，选中健康的 claude-sonnet
  const chosen = selectHealthyModel([deepseek, claude]);
  assert.equal(chosen.modelId, 'claude-sonnet');

  // 如果把所有候选都换成已熔断的模型，必须明确报错拒绝瞎跑，不准偷偷放行
  assert.throws(() => selectHealthyModel([deepseek]), /熔断隔离 \(QUARANTINED\)/);
});

test('通用笼子：callFn 正常返回 3 栏动作卡 + 真实 claims 原文证据时顺利通过并给出机器直出结果', async (t) => {
  const sb = makeSandbox();
  t.after(() => fs.rmSync(sb, { recursive: true, force: true }));

  const evidenceFile = path.join(sb, 'report.md');
  fs.writeFileSync(evidenceFile, '# 报告\n- node --test 结果：7 passing, 0 failing\n', 'utf8');

  const gpt = createCagedLLM({
    modelId: 'gpt-x',
    rootDir: sb,
    callFn: () => ({
      // 同步返回也要支持（createCagedLLM 内部用 await 兼容）
      actionCard: {
        basis: `读了 ${evidenceFile} 的真实测试输出`,
        risk: '如果误报通过会让用户基于假结果决策',
        stopIf: '泡桥核验不是 GREEN 就立即停手',
      },
      replySegments: [
        { tag: '已实测', text: '测试报告原文核验命中，7 passing 属实' },
        { tag: '仅推断', text: '预计该模块短期无需再跑' },
      ],
      claims: [
        { claim: '报告里写着 7 passing, 0 failing', evidenceFile, evidenceQuote: '7 passing, 0 failing' },
      ],
      toolName: 'read',
      execCommand: { cmd: 'node', args: ['-e', 'console.log("ADAPTER_REAL_EXIT_0")'] },
    }),
  });

  const result = await gpt.invoke({ prompt: 'summarize test results' });

  assert.equal(result.ok, true);
  assert.equal(result.modelId, 'gpt-x');
  assert.equal(result.verifiedClaims.length, 1);
  assert.equal(result.machineFact.exitCode, 0);
  assert.match(result.machineFact.rawTail, /ADAPTER_REAL_EXIT_0/);

  const state = gpt.getState();
  assert.equal(state.ring, 'NORMAL');
  assert.equal(state.trustScore, 100);

  // 单一健康模型也应能被 selectHealthyModel 正确选中
  const chosen = selectHealthyModel([gpt]);
  assert.equal(chosen.modelId, 'gpt-x');
});
