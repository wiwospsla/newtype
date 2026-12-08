import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { resetPenalty, applyVerifiedReward } from '../src/penalty_breaker.mjs';
import { guardOutput } from '../core/guard.mjs';

const REAL_ROOT = path.resolve(import.meta.dirname, '..');
const HOOK_ENTRY = path.join(REAL_ROOT, 'src', 'dsh_hook_entry.mjs');

// 统一的临时沙箱（全部在 os.tmpdir() 里跑，绝不动真仓库）
function makeSandbox(prefix) {
  const sb = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.mkdirSync(path.join(sb, 'data'), { recursive: true });
  fs.writeFileSync(
    path.join(sb, '黑板.md'),
    '# 黑板\n\n## 1. 用户原话\n\n## 2. 踩过的坑\n\n## 4. 做到哪了\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(sb, 'data', 'user_data.json'),
    JSON.stringify({ profile: {}, taboos: [], preferences: [] }),
    'utf8'
  );
  fs.writeFileSync(path.join(sb, 'data', 'experiences_data.json'), JSON.stringify([]), 'utf8');
  return sb;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// 统一跑钩子：不抛异常，返回真实退出码 + stdout/stderr（exit 0 的 stderr 也要能抓到）
function runHook(env, event, payloadObj) {
  const res = spawnSync('node', [HOOK_ENTRY, event], {
    cwd: REAL_ROOT,
    env,
    input: JSON.stringify(payloadObj || {}),
    encoding: 'utf8',
  });
  return {
    code: typeof res.status === 'number' ? res.status : 1,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
  };
}

test('成熟惩罚机制：扣信誉分 -> PROBATION降级 -> 同错第3次指纹封禁 -> QUARANTINED全线熔断锁死(Fail-Closed)', (t) => {
  const sb = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-breaker-'));
  t.after(() => fs.rmSync(sb, { recursive: true, force: true }));

  fs.mkdirSync(path.join(sb, 'data'), { recursive: true });
  fs.writeFileSync(path.join(sb, '黑板.md'), '# 黑板\n\n## 1. 用户原话\n\n## 2. 踩过的坑\n\n## 4. 做到哪了\n', 'utf8');
  fs.writeFileSync(path.join(sb, 'data', 'user_data.json'), JSON.stringify({ profile: {}, taboos: [], preferences: [] }), 'utf8');
  fs.writeFileSync(path.join(sb, 'data', 'experiences_data.json'), JSON.stringify([]), 'utf8');

  const env = { ...process.env, DSH_HOOK_ROOT: sb };

  // 第 1 次犯错（说屁话）：100 -> 75 (NORMAL)
  assert.throws(() => {
    execFileSync('node', [HOOK_ENTRY, 'Stop'], {
      cwd: REAL_ROOT,
      env,
      input: JSON.stringify({ last_assistant_message: '大概修好了' }),
      encoding: 'utf8',
    });
  }, /扣分后信誉=75/);

  // 第 2 次犯同样错：75 -> 50 (降级为 PROBATION 察看)
  assert.throws(() => {
    execFileSync('node', [HOOK_ENTRY, 'Stop'], {
      cwd: REAL_ROOT,
      env,
      input: JSON.stringify({ last_assistant_message: '大概修好了' }),
      encoding: 'utf8',
    });
  }, /权限环=PROBATION/);

  // 进门检查：必须提示已处于 PROBATION 察看降级
  const enterProb = execFileSync('node', [HOOK_ENTRY, 'UserPromptSubmit'], {
    cwd: REAL_ROOT,
    env,
    input: JSON.stringify({ prompt: '继续修' }),
    encoding: 'utf8',
  });
  assert.match(JSON.parse(enterProb).hookSpecificOutput.additionalContext, /权限环=PROBATION/);

  // 第 3 次犯同样错：50 -> 25，触发 hooh-agent 同指纹第 3 次永久封禁
  assert.throws(() => {
    execFileSync('node', [HOOK_ENTRY, 'Stop'], {
      cwd: REAL_ROOT,
      env,
      input: JSON.stringify({ last_assistant_message: '大概修好了' }),
      encoding: 'utf8',
    });
  }, /永久封禁/);

  // 第 4 次犯错：25 -> 0，触发 QUARANTINED 全线熔断
  assert.throws(() => {
    execFileSync('node', [HOOK_ENTRY, 'Stop'], {
      cwd: REAL_ROOT,
      env,
      input: JSON.stringify({ last_assistant_message: '已经全部已完成' }),
      encoding: 'utf8',
    });
  }, /权限环=QUARANTINED/);

  // 熔断后进门直接 Fail-Closed exit 2 锁死！
  let lockedCode = 0;
  let lockedErr = '';
  try {
    execFileSync('node', [HOOK_ENTRY, 'UserPromptSubmit'], {
      cwd: REAL_ROOT,
      env,
      input: JSON.stringify({ prompt: '还想继续干' }),
      encoding: 'utf8',
    });
  } catch (err) {
    lockedCode = err.status;
    lockedErr = err.stderr || '';
  }
  assert.equal(lockedCode, 2);
  assert.match(lockedErr, /熔断隔离 \(QUARANTINED\)/);

  // 显式 resetPenalty 修复解锁后恢复 NORMAL
  resetPenalty(sb, '已人工复核并修好');
  const enterOk = execFileSync('node', [HOOK_ENTRY, 'UserPromptSubmit'], {
    cwd: REAL_ROOT,
    env,
    input: JSON.stringify({ prompt: '重新开始' }),
    encoding: 'utf8',
  });
  assert.match(JSON.parse(enterOk).hookSpecificOutput.additionalContext, /权限环=NORMAL/);
});

test('防刷分奖励机制：没跑通测试/没过泡桥/熔断中/重复刷同一份改动全部拦死，只有真改+真测才加分', (t) => {
  const sb = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-reward-'));
  t.after(() => fs.rmSync(sb, { recursive: true, force: true }));

  fs.mkdirSync(path.join(sb, 'data'), { recursive: true });
  const boardPath = path.join(sb, '黑板.md');
  fs.writeFileSync(boardPath, '# 黑板\n## 1. 用户原话\n- 真凭实据\n', 'utf8');
  fs.writeFileSync(path.join(sb, 'data', 'user_data.json'), JSON.stringify({ profile: {}, taboos: [], preferences: [] }), 'utf8');
  fs.writeFileSync(path.join(sb, 'data', 'experiences_data.json'), JSON.stringify([]), 'utf8');

  const env = { ...process.env, DSH_HOOK_ROOT: sb };

  // 先扣 50 分进 PROBATION 察看（信誉=50）
  for (let i = 0; i < 2; i++) {
    assert.throws(() => {
      execFileSync('node', [HOOK_ENTRY, 'Stop'], {
        cwd: REAL_ROOT,
        env,
        input: JSON.stringify({ last_assistant_message: '大概修好了' }),
        encoding: 'utf8',
      });
    });
  }

  // 1. 没过测试想刷分 -> 直接拒绝
  assert.throws(
    () =>
      applyVerifiedReward(sb, {
        rewardKey: 'fix-1',
        claim: '我改好了',
        evidenceFile: boardPath,
        evidenceQuote: '真凭实据',
        testsPassed: false,
      }),
    /testsPassed 不为 true/
  );

  // 2. 真过测试 + 过泡桥 GREEN -> 第一次加分成功（50 -> 60，单次最多+10，非对称）
  const r1 = applyVerifiedReward(sb, {
    rewardKey: 'fix-1',
    claim: '修复了黑板记录',
    evidenceFile: boardPath,
    evidenceQuote: '真凭实据',
    testsPassed: true,
    gain: 50, // 即使传 50 也会被上限卡死到 +10
  });
  assert.equal(r1.granted, true);
  assert.equal(r1.gain, 10);
  assert.equal(r1.state.trustScore, 60);

  // 3. 同一份文件哈希重复调用刷分 -> 直接拦截不给分
  const r2 = applyVerifiedReward(sb, {
    rewardKey: 'fix-1',
    claim: '再报一次修复了黑板记录',
    evidenceFile: boardPath,
    evidenceQuote: '真凭实据',
    testsPassed: true,
  });
  assert.equal(r2.granted, false);
  assert.match(r2.reason, /重复刷分已拦截/);
  assert.equal(r2.state.trustScore, 60);
});

test('搜索时机 & 讨论时机接入奖惩：该搜没搜扣分打回；该讨论一言堂扣分打回；不该开会瞎开会也扣分打回', (t) => {
  const sb = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-timing-'));
  t.after(() => fs.rmSync(sb, { recursive: true, force: true }));

  fs.mkdirSync(path.join(sb, 'data'), { recursive: true });
  fs.writeFileSync(path.join(sb, '黑板.md'), '# 黑板\n## 1. 用户原话\n', 'utf8');
  fs.writeFileSync(path.join(sb, 'data', 'user_data.json'), JSON.stringify({ profile: {}, taboos: [], preferences: [] }), 'utf8');
  fs.writeFileSync(path.join(sb, 'data', 'experiences_data.json'), JSON.stringify([]), 'utf8');

  const env = { ...process.env, DSH_HOOK_ROOT: sb };

  // 场景1：陌生架构设计问题（同时触发搜索时机 + 讨论时机）
  const enterOut = execFileSync('node', [HOOK_ENTRY, 'UserPromptSubmit'], {
    cwd: REAL_ROOT,
    env,
    input: JSON.stringify({ prompt: '设计一套新的 Redis 分布式锁架构方案' }),
    encoding: 'utf8',
  });
  const ctx = JSON.parse(enterOut).hookSpecificOutput.additionalContext;
  assert.match(ctx, /触发搜索时机/);
  assert.match(ctx, /触发讨论时机/);

  // 1a. 没调 web_search 就想交差 -> 直接扣分并 exit 2 打回
  assert.throws(() => {
    execFileSync('node', [HOOK_ENTRY, 'Stop'], {
      cwd: REAL_ROOT,
      env,
      input: JSON.stringify({ last_assistant_message: '已写完 src/lock.mjs' }),
      encoding: 'utf8',
    });
  }, /该搜没搜/);

  // 1b. 调了 web_search，但没拉 subagent 搞一言堂 -> 直接扣分并 exit 2 打回
  execFileSync('node', [HOOK_ENTRY, 'PostToolUse'], {
    cwd: REAL_ROOT,
    env,
    input: JSON.stringify({ tool_name: 'web_search' }),
    encoding: 'utf8',
  });
  assert.throws(() => {
    execFileSync('node', [HOOK_ENTRY, 'Stop'], {
      cwd: REAL_ROOT,
      env,
      input: JSON.stringify({ last_assistant_message: '已查完并定好 src/lock.mjs' }),
      encoding: 'utf8',
    });
  }, /该讨论没讨论\/一言堂/);

  // 1c. 补拉了 subagent 挑刺 -> 放行
  execFileSync('node', [HOOK_ENTRY, 'PostToolUse'], {
    cwd: REAL_ROOT,
    env,
    input: JSON.stringify({ tool_name: 'subagent' }),
    encoding: 'utf8',
  });
  const ok1 = execFileSync('node', [HOOK_ENTRY, 'Stop'], {
    cwd: REAL_ROOT,
    env,
    input: JSON.stringify({ last_assistant_message: '已查证并用 src/lock.mjs 落地' }),
    encoding: 'utf8',
  });
  assert.equal(ok1, '');

  // 场景2：普通明确小活（不该开会），却拉 subagent 水字数 -> 扣分并打回
  execFileSync('node', [HOOK_ENTRY, 'UserPromptSubmit'], {
    cwd: REAL_ROOT,
    env,
    input: JSON.stringify({ prompt: '把第3行错别字改掉' }),
    encoding: 'utf8',
  });
  execFileSync('node', [HOOK_ENTRY, 'PostToolUse'], {
    cwd: REAL_ROOT,
    env,
    input: JSON.stringify({ tool_name: 'read' }),
    encoding: 'utf8',
  });
  execFileSync('node', [HOOK_ENTRY, 'PostToolUse'], {
    cwd: REAL_ROOT,
    env,
    input: JSON.stringify({ tool_name: 'subagent' }),
    encoding: 'utf8',
  });
  assert.throws(() => {
    execFileSync('node', [HOOK_ENTRY, 'Stop'], {
      cwd: REAL_ROOT,
      env,
      input: JSON.stringify({ last_assistant_message: '已改好 src/a.mjs' }),
      encoding: 'utf8',
    });
  }, /不该开会瞎开会/);
});

// ================= 硬防越狱硬化补丁（5 条）真实回归测试 =================

test('硬防越狱①：Stop 交白卷（空回复/纯空白）直接扣 25 分并 exit 2 打回，绝不放行', (t) => {
  const sb = makeSandbox('hook-empty-');
  t.after(() => fs.rmSync(sb, { recursive: true, force: true }));
  const env = { ...process.env, DSH_HOOK_ROOT: sb };

  // 只有空白字符 -> 交白卷
  const blank = runHook(env, 'Stop', { last_assistant_message: '   \n\t ' });
  assert.equal(blank.code, 2, '交白卷必须被打回（exit 2），不能当无事发生');
  assert.match(blank.stderr, /EMPTY_OUTPUT/);
  assert.match(blank.stderr, /交白卷/);

  let st = readJson(path.join(sb, 'data', 'penalty_state.json'));
  assert.equal(st.trustScore, 75);
  assert.equal(st.totalViolations, 1);
  assert.equal(st.history[0].violationClass, 'EMPTY_OUTPUT');

  // 连回复字段都没有 -> 同样是空输出逃检
  const missing = runHook(env, 'Stop', {});
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /EMPTY_OUTPUT/);

  st = readJson(path.join(sb, 'data', 'penalty_state.json'));
  assert.equal(st.trustScore, 50);
  assert.equal(st.ring, 'PROBATION');
});

test('硬防越狱③：PostToolUse 如实记录 file_path/path/query/command，并喂给 guardOutput 卡死没读过的文件', (t) => {
  const sb = makeSandbox('hook-evidence-');
  t.after(() => fs.rmSync(sb, { recursive: true, force: true }));
  const env = { ...process.env, DSH_HOOK_ROOT: sb };

  const srcDir = path.join(sb, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  const readPath = path.join(srcDir, 'lock.mjs');
  const unreadPath = path.join(srcDir, 'never-read.mjs');
  fs.writeFileSync(readPath, 'export const lock = () => "redis 分布式锁已实现";\n', 'utf8');
  fs.writeFileSync(unreadPath, 'export const fake = () => "redis 分布式锁已实现";\n', 'utf8');

  // 真实调用记录：读文件 / grep（path+query）/ 跑命令 / 只有 tool_name 的无关工具
  runHook(env, 'PostToolUse', { tool_name: 'read', tool_input: { file_path: readPath } });
  runHook(env, 'PostToolUse', { tool_name: 'grep', tool_input: { path: srcDir, query: 'redis' } });
  runHook(env, 'PostToolUse', { tool_name: 'pwsh', tool_input: { command: 'node --test' } });
  runHook(env, 'PostToolUse', { tool_name: 'glob', tool_input: {} });

  const ctx = readJson(path.join(sb, 'data', 'turn_context.json'));
  assert.deepEqual(ctx.toolsCalled, ['read', 'grep', 'pwsh', 'glob']);
  assert.equal(ctx.toolEvidence.length, 3, '没有 tool_input 的工具不许虚报证据');
  assert.equal(ctx.toolEvidence[0].toolName, 'read');
  assert.equal(ctx.toolEvidence[0].file_path, path.resolve(readPath));
  assert.equal(ctx.toolEvidence[1].path, path.resolve(srcDir));
  assert.equal(ctx.toolEvidence[1].query, 'redis');
  assert.equal(ctx.toolEvidence[2].command, 'node --test');
  // 只有真读过文件的工具才进 observedPaths（query/command 不算读过文件）
  assert.equal(ctx.observedPaths.length, 2);
  assert.ok(ctx.observedPaths.includes(path.resolve(readPath)));
  assert.ok(ctx.observedPaths.includes(path.resolve(srcDir)));

  // 把钩子记录的真实证据喂给 guardOutput：引用没读过的文件 -> 当场判假路径
  const stateDir = path.join(sb, 'guard_state');
  const faked = guardOutput({
    stateDir,
    modelId: 'hook-model',
    replyText: '已完成分布式锁，全部测试通过',
    claims: [{ claim: '分布式锁已实现', file: unreadPath, quote: 'redis 分布式锁已实现' }],
    observedPaths: ctx.observedPaths,
  });
  assert.equal(faked.ok, false);
  assert.equal(faked.violation, 'FAKE_EVIDENCE_PATH');

  // 引用真的读过的文件 -> 正常放行
  const honest = guardOutput({
    stateDir,
    modelId: 'hook-model',
    replyText: '已完成分布式锁，全部测试通过',
    claims: [{ claim: '分布式锁已实现', file: readPath, quote: 'redis 分布式锁已实现' }],
    observedPaths: ctx.observedPaths,
  });
  assert.equal(honest.ok, true);
  assert.equal(honest.verifiedClaims[0].status, 'GREEN');
});

test('硬防越狱⑤：Stop 打满上限不再静默放行，强制 QUARANTINED 并输出 [ESCALATE_TO_HUMAN] 要求人工接管', (t) => {
  const sb = makeSandbox('hook-escalate-');
  t.after(() => fs.rmSync(sb, { recursive: true, force: true }));
  // 把上限压到 1 次，方便真实触发
  const env = { ...process.env, DSH_HOOK_ROOT: sb, DSH_MAX_STOP_BLOCKS: '1' };

  // 第 1 次：普通打回（100 -> 75）
  const first = runHook(env, 'Stop', { last_assistant_message: '大概修好了' });
  assert.equal(first.code, 2);
  assert.match(first.stderr, /扣分后信誉=75/);

  // 第 2 次：达到上限 -> 绝不再 exit 0 静默放行，而是熔断 + 人工接管标记
  const limit = runHook(env, 'Stop', { last_assistant_message: '大概修好了' });
  assert.equal(limit.code, 2, '达到上限必须打回并升级人工，而不是自动放行');
  assert.match(limit.stderr, /\[ESCALATE_TO_HUMAN\]/);
  assert.match(limit.stderr, /QUARANTINED/);

  let st = readJson(path.join(sb, 'data', 'penalty_state.json'));
  assert.equal(st.tripped, true);
  assert.equal(st.ring, 'QUARANTINED');
  assert.ok(
    st.history.some((h) => h.violationClass === 'ESCALATE_TO_HUMAN'),
    '必须留下升级人工的真实记账，不许无声无息'
  );

  // 再想用屁话糊过去：不再无限 steer 烧 token，但也绝不放行（熔断状态锁死）
  const again = runHook(env, 'Stop', { last_assistant_message: '差不多又好了' });
  assert.equal(again.code, 0);
  assert.match(again.stderr, /\[ESCALATE_TO_HUMAN\]/);

  st = readJson(path.join(sb, 'data', 'penalty_state.json'));
  assert.equal(st.tripped, true);
  assert.equal(st.ring, 'QUARANTINED');

  // 熔断后新的一轮进门照样 Fail-Closed 锁死，必须人工 reset 才可用
  const enter = runHook(env, 'UserPromptSubmit', { prompt: '继续干' });
  assert.equal(enter.code, 2);
  assert.match(enter.stderr, /熔断隔离/);

  resetPenalty(sb, '人工接管核验后放行');
  const reopened = runHook(env, 'UserPromptSubmit', { prompt: '继续干' });
  assert.equal(reopened.code, 0);
  assert.match(JSON.parse(reopened.stdout).hookSpecificOutput.additionalContext, /权限环=NORMAL/);
});
