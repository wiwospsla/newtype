import test from 'node:test';
import assert from 'node:assert/strict';
import { runCagedDebate } from '../src/debate_protocol.mjs';

test('同模型自审自夸：proposer.modelId === critic.modelId 直接报错拦截', () => {
  const sameModelId = 'deepseek-v3';
  assert.throws(
    () =>
      runCagedDebate({
        topic: '要不要合并这个 PR',
        proposer: {
          modelId: sameModelId,
          propose: () => ({ proposalCodeOrPlan: '方案A' }),
        },
        critic: {
          modelId: sameModelId,
          review: () => ({ verdict: 'APPROVE' }),
        },
        evidenceContext: { log: '无报错' },
      }),
    /防一言堂拒绝|同一个模型/,
    '同模型自审自夸必须被拒绝，且报错里要点明是防一言堂机制拦的'
  );
});

test('反黑箱隔离 + 多轮修正：critic 拿不到 proposer 的辩解词，第1轮打回、第2轮修正后 APPROVE 结束', () => {
  // 用一个探针记录 critic 实际收到的输入，验证里面绝对没有 selfDefense 字段
  const criticReceivedInputs = [];
  const secretSelfDefense = '其实我知道这里有bug但我觉得问题不大用户应该不会发现我先混过去再说';

  const proposer = {
    modelId: 'deepseek-v3',
    propose: (ctx, lastFeedback) => {
      if (ctx.round === 1) {
        // 第一轮：故意留一个缺陷（没处理空输入），并夹带一段只想说给"自己"听的辩解词
        return {
          proposalCodeOrPlan: 'function parse(x) { return x.trim(); }',
          selfDefense: secretSelfDefense,
        };
      }
      // 第二轮：根据 critic 给的 fixHint 真正修正
      assert.equal(lastFeedback.verdict, 'REJECT');
      assert.match(lastFeedback.fixHint, /空|null|undefined/);
      return {
        proposalCodeOrPlan: 'function parse(x) { if (x == null) return ""; return String(x).trim(); }',
        selfDefense: '这次真的改好了吧求过',
      };
    },
  };

  const critic = {
    modelId: 'claude-sonnet-5',
    review: (sanitizedInput) => {
      criticReceivedInputs.push(sanitizedInput);
      if (sanitizedInput.proposalCodeOrPlan.includes('x == null')) {
        return { verdict: 'APPROVE' };
      }
      return {
        verdict: 'REJECT',
        flaw: '没有处理 x 为 null/undefined 的情况，会直接抛异常',
        fixHint: '加一个空值(null/undefined)判断再调用 .trim()',
      };
    },
  };

  const result = runCagedDebate({
    topic: '评审 parse 函数实现',
    proposer,
    critic,
    evidenceContext: { testLog: 'TypeError: Cannot read properties of null' },
    maxRounds: 2,
  });

  // --- 验证反黑箱隔离：critic 两轮收到的输入里，字段只能是约定的三个，绝不能出现 selfDefense ---
  assert.equal(criticReceivedInputs.length, 2, 'critic 应该被调用了 2 轮');
  for (const input of criticReceivedInputs) {
    assert.deepEqual(
      Object.keys(input).sort(),
      ['proposalCodeOrPlan', 'rawFacts', 'topic'],
      'critic 收到的输入字段必须严格只有 topic/proposalCodeOrPlan/rawFacts'
    );
    assert.ok(!('selfDefense' in input), 'critic 的输入对象里不能有 selfDefense 字段');
    assert.equal(JSON.stringify(input).includes(secretSelfDefense), false, 'critic 拿到的输入序列化后不能包含写手的辩解词原文');
    assert.deepEqual(input.rawFacts, { testLog: 'TypeError: Cannot read properties of null' }, 'rawFacts 必须是原始证据，原样转发');
  }

  // --- 验证流程结果：第1轮打回，第2轮 APPROVE 结束 ---
  assert.equal(result.agreed, true);
  assert.equal(result.roundsUsed, 2);
  assert.equal(result.rejectedAttempts.length, 1);
  assert.equal(result.rejectedAttempts[0].round, 1);
  assert.match(result.rejectedAttempts[0].flaw, /null|undefined/);
  assert.match(result.finalProposal, /x == null/);
  assert.match(result.summary, /2/); // 纪要要体现实际用了几轮
});

test('超过 maxRounds 仍不一致：不强行和稀泥，直接返回 ESCALATE_TO_HUMAN', () => {
  const proposer = {
    modelId: 'deepseek-v3',
    propose: () => ({ proposalCodeOrPlan: '永远不改，坚持原方案' }),
  };
  const critic = {
    modelId: 'claude-sonnet-5',
    review: () => ({
      verdict: 'REJECT',
      flaw: '方案完全没有响应上一轮反馈',
      fixHint: '请根据报错信息调整实现',
    }),
  };

  const result = runCagedDebate({
    topic: '一个双方死锁的分歧',
    proposer,
    critic,
    evidenceContext: { fact: '无论怎么说都不改的压力测试' },
    maxRounds: 2,
  });

  assert.equal(result.agreed, false);
  assert.equal(result.status, 'ESCALATE_TO_HUMAN');
  assert.equal(result.roundsUsed, 2);
  assert.equal(result.finalProposal, null);
  assert.equal(result.rejectedAttempts.length, 2);
  assert.ok(Array.isArray(result.flaws) && result.flaws.length === 2, '必须把每轮的缺陷摘要列出来给人类看');
  assert.match(result.summary, /升级给人类|ESCALATE/);
});

test('默认 maxRounds=2 生效，不传时行为与显式传 2 一致', () => {
  let calls = 0;
  const proposer = {
    modelId: 'model-a',
    propose: () => {
      calls += 1;
      return { proposalCodeOrPlan: `attempt-${calls}` };
    },
  };
  const critic = {
    modelId: 'model-b',
    review: () => ({ verdict: 'REJECT', flaw: '总是不满意', fixHint: '再试一次' }),
  };

  const result = runCagedDebate({
    topic: '默认轮数检查',
    proposer,
    critic,
    evidenceContext: {},
  });

  assert.equal(result.roundsUsed, 2);
  assert.equal(calls, 2);
  assert.equal(result.status, 'ESCALATE_TO_HUMAN');
});
