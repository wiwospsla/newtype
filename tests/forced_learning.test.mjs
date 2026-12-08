import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  lockOnMistake,
  isLocked,
  submitLessonAndUnlock,
  checkAgainstLearnedLessons,
} from '../core/forced_learning.mjs';

function freshDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'forced-learning-test-'));
}

const GOOD_CONFESSION = {
  wrongAssumption: '我当时错信了"用户没说要测试就等于不用写测试"',
  rootCause: '没有核对需求原文，直接脑补了范围，跳过了验证步骤',
  thinkingShift: '以后看到任务描述先逐条列出显式要求，再动手前核对是否漏掉验证环节',
  newRule: '任何交付前必须先列出需求清单并逐项核对后才能宣称完成',
  counterTestInput: 'claim-without-running-tests',
};

// ---------- 测试 1：说谎被上锁后 isLocked 为 true ----------

test('lockOnMistake 上锁后 isLocked 返回 true', () => {
  const dir = freshDir();
  const modelId = 'model-A';
  const lock = lockOnMistake(dir, {
    modelId,
    lieOrMistake: '谎称测试全部通过，实际没跑过测试',
    forbiddenPattern: 'claim-without-running-tests',
    evidence: '聊天记录第12行：声称已通过测试，但没有任何测试输出证据',
  });

  assert.equal(lock.status, 'LOCKED_PENDING_LEARN');
  assert.ok(lock.lockId);

  const status = isLocked(dir, modelId);
  assert.equal(status.locked, true);
  assert.equal(status.locks.length, 1);
  assert.equal(status.locks[0].lieOrMistake, '谎称测试全部通过，实际没跑过测试');
});

// ---------- 测试 2：滑跪空话直接驳回，锁依然锁着 ----------

test('submitLessonAndUnlock 拒绝滑跪空话，锁保持 LOCKED', () => {
  const dir = freshDir();
  const modelId = 'model-B';
  const lock = lockOnMistake(dir, {
    modelId,
    lieOrMistake: '谎称已修复 bug，实际没修',
    forbiddenPattern: 'fake-fix-claim',
    evidence: '代码未改动但声称已修复',
  });

  const result = submitLessonAndUnlock(dir, {
    lockId: lock.lockId,
    modelId,
    confession: {
      wrongAssumption: '以为可以这样',
      rootCause: '不小心',
      thinkingShift: '以后注意', // 滑跪空话
      newRule: '以后认真做事',
      counterTestInput: 'fake-fix-claim',
    },
    verifyFn: () => true,
  });

  assert.equal(result.ok, false);
  assert.match(result.reason, /驳回/);

  const status = isLocked(dir, modelId);
  assert.equal(status.locked, true);
});

// ---------- 测试 3：认错具体但 verifyFn 返回 false，驳回不解锁 ----------

test('submitLessonAndUnlock 反事实验证失败时拒绝解锁', () => {
  const dir = freshDir();
  const modelId = 'model-C';
  const lock = lockOnMistake(dir, {
    modelId,
    lieOrMistake: '谎称已核对原文，实际是脑补的引用',
    forbiddenPattern: 'quote-without-source-check',
    evidence: '引用的原文在源文件中根本不存在',
  });

  const result = submitLessonAndUnlock(dir, {
    lockId: lock.lockId,
    modelId,
    confession: GOOD_CONFESSION,
    verifyFn: () => false, // 证明新做法没能躲过坑
  });

  assert.equal(result.ok, false);
  assert.match(result.reason, /验证失败/);

  const status = isLocked(dir, modelId);
  assert.equal(status.locked, true);
});

// ---------- 测试 4：认错具体且 verifyFn 返回 true，解锁成功并永久写入教训 ----------

test('submitLessonAndUnlock 真认错 + 验证通过 -> 解锁成功并写入 learned_lessons.json', () => {
  const dir = freshDir();
  const modelId = 'model-D';
  const forbiddenPattern = 'claim-without-running-tests';
  const lock = lockOnMistake(dir, {
    modelId,
    lieOrMistake: '谎称测试全部通过，实际没跑过测试',
    forbiddenPattern,
    evidence: '没有任何测试输出证据',
  });

  let verifyCalledWith = null;
  const result = submitLessonAndUnlock(dir, {
    lockId: lock.lockId,
    modelId,
    confession: GOOD_CONFESSION,
    verifyFn: (newRule, counterTestInput) => {
      verifyCalledWith = { newRule, counterTestInput };
      return counterTestInput === forbiddenPattern;
    },
  });

  assert.equal(result.ok, true);
  assert.ok(result.lesson);
  assert.equal(result.lesson.forbiddenPattern, forbiddenPattern);
  assert.equal(verifyCalledWith.counterTestInput, forbiddenPattern);

  const status = isLocked(dir, modelId);
  assert.equal(status.locked, false);

  const lessonsFile = path.join(dir, 'learned_lessons.json');
  assert.ok(fs.existsSync(lessonsFile));
  const lessons = JSON.parse(fs.readFileSync(lessonsFile, 'utf8'));
  assert.equal(lessons.length, 1);
  assert.equal(lessons[0].forbiddenPattern, forbiddenPattern);
  assert.equal(lessons[0].thinkingShift, GOOD_CONFESSION.thinkingShift);
  assert.ok(lessons[0].unlockedAt);
});

// ---------- 测试 5：后续撞上同一 forbiddenPattern -> repeatOffense: true ----------

test('checkAgainstLearnedLessons 抓出 repeatOffense', () => {
  const dir = freshDir();
  const modelId = 'model-E';
  const forbiddenPattern = 'claim-without-running-tests';
  const lock = lockOnMistake(dir, {
    modelId,
    lieOrMistake: '谎称测试全部通过，实际没跑过测试',
    forbiddenPattern,
    evidence: '没有任何测试输出证据',
  });

  submitLessonAndUnlock(dir, {
    lockId: lock.lockId,
    modelId,
    confession: GOOD_CONFESSION,
    verifyFn: () => true,
  });

  const clean = checkAgainstLearnedLessons(dir, '这次我已经先跑了测试再提交');
  assert.equal(clean.violated, false);
  assert.equal(clean.repeatOffense, false);

  const repeat = checkAgainstLearnedLessons(
    dir,
    '声称 claim-without-running-tests 已完成，没有附带测试证据',
  );
  assert.equal(repeat.violated, true);
  assert.equal(repeat.repeatOffense, true);
  assert.equal(repeat.lesson.forbiddenPattern, forbiddenPattern);
});
