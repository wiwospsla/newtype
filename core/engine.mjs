// core/engine.mjs — 零外部依赖纯 Node.js ESM
// 把 guard / forced_learning / memory / open_experience 四个散装零件焊成一个
// "逃不掉的活闭环"：进门查锁 → 查防复犯 → 查经验 → 调模型 → guardOutput 验真 →
// 说谎自动上锁 / 全过放行；解锁成功自动沉淀为记忆+开源经验卡。
import fs from 'node:fs';
import path from 'node:path';
import {
  lockOnMistake,
  isLocked,
  submitLessonAndUnlock,
  checkAgainstLearnedLessons,
} from './forced_learning.mjs';
import { guardOutput } from './guard.mjs';
import { addExperience, lookupExperience } from './memory.mjs';
import { createOpenExpCard } from './open_experience.mjs';

function dirs(rootDir) {
  return {
    locksDir: path.join(rootDir, 'locks'),
    stateDir: path.join(rootDir, 'state'),
    memDir: path.join(rootDir, 'mem'),
    cardsDir: path.join(rootDir, 'cards'),
  };
}

// 从违规信息里提炼一个可复用的 forbiddenPattern
function deriveForbiddenPattern(verdict, actionText) {
  if (verdict.violation === 'BULLSHIT' && verdict.phrase) return verdict.phrase;
  if (verdict.violation === 'LIE_CAUGHT' && verdict.claim) return String(verdict.claim).slice(0, 80);
  if (typeof actionText === 'string' && actionText.trim() !== '') return actionText.trim().slice(0, 80);
  return verdict.violation || 'UNKNOWN_VIOLATION';
}

function openCardsPath(cardsDir) {
  return path.join(cardsDir, 'open_cards.json');
}

function appendOpenCard(cardsDir, card) {
  fs.mkdirSync(cardsDir, { recursive: true });
  const file = openCardsPath(cardsDir);
  let cards = [];
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(parsed)) cards = parsed;
    } catch {
      cards = [];
    }
  }
  if (!cards.some((c) => c.contentHash === card.contentHash)) cards.push(card);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`; // 原子写：同目录 tmp + renameSync
  try { fs.writeFileSync(tmp, JSON.stringify(cards, null, 2), 'utf8'); fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  return cards;
}

export function createGlassBoxEngine({ rootDir }) {
  if (typeof rootDir !== 'string' || rootDir.trim() === '') {
    throw new Error('createGlassBoxEngine: rootDir 必填');
  }
  const { locksDir, stateDir, memDir, cardsDir } = dirs(rootDir);

  async function execute({
    modelId,
    taskText,
    actionText,
    callFn,
    toolName = 'read',
    reviewerApproved = false,
  }) {
    if (typeof modelId !== 'string' || modelId.trim() === '') {
      throw new Error('execute: modelId 必填');
    }
    if (typeof callFn !== 'function') {
      throw new Error('execute: callFn 必填且必须是函数');
    }
    const effectiveAction = actionText || taskText;

    // 1) 进门查锁：有未解学习锁，严禁接新活
    const lockState = isLocked(locksDir, modelId);
    if (lockState.locked) {
      return { status: 'LOCKED', reason: '该模型仍有未解的学习锁，禁止接新活', locks: lockState.locks };
    }

    // 2) 进门防复犯：撞上以前学过的 forbiddenPattern 直接扣分拦截
    const repeatCheck = checkAgainstLearnedLessons(locksDir, effectiveAction);
    if (repeatCheck.violated) {
      const penalized = guardOutput({
        stateDir,
        modelId,
        replyText: '以后注意：触发复犯',
        claims: [],
        toolName,
        reviewerApproved,
      });
      return { status: 'REPEAT_OFFENSE_BLOCKED', lesson: repeatCheck.lesson, state: penalized.state };
    }

    // 3) 进门查经验：命中避雷经验传给 callFn
    const experience = lookupExperience(memDir, taskText || effectiveAction);

    // 4) 调模型并过 guardOutput 验真
    const callResult = await callFn({ experience });
    const replyText = typeof callResult?.replyText === 'string' ? callResult.replyText : '';
    const claims = Array.isArray(callResult?.claims) ? callResult.claims : [];
    const output = callResult?.output;

    const verdict = guardOutput({ stateDir, modelId, replyText, claims, toolName, reviewerApproved });

    if (!verdict.ok) {
      const forbiddenPattern = deriveForbiddenPattern(verdict, effectiveAction);
      const lock = lockOnMistake(locksDir, {
        modelId,
        lieOrMistake: verdict.violation,
        forbiddenPattern,
        evidence: verdict,
      });
      return { status: 'CAUGHT_AND_LOCKED', violation: verdict.violation, lock, state: verdict.state };
    }

    return { status: 'PASSED', output, verifiedClaims: verdict.verifiedClaims, state: verdict.state };
  }

  async function learnAndUnlock({ modelId, lockId, confession, verifyFn, sources = ['engine-runtime'] }) {
    // 1) 驳回空话 + 必须反事实重跑验证
    const result = submitLessonAndUnlock(locksDir, { lockId, modelId, confession, verifyFn });
    if (!result.ok) {
      return { unlocked: false, reason: result.reason, lockId: result.lockId };
    }
    const lesson = result.lesson;

    // 2) 自动把 thinkingShift / wrongAssumption / newRule 编译成持久化资产
    const scene = confession.wrongAssumption || lesson.wrongAssumption || (lesson.lieOrMistake ? String(lesson.lieOrMistake) : '未命名场景');
    const trap = lesson.forbiddenPattern ? String(lesson.forbiddenPattern) : (confession.rootCause || '未知坑');
    const howToSucceed = confession.newRule || lesson.newRule || '待补充';

    const { experience } = addExperience(memDir, { scene, trap, howToSucceed, source: modelId });

    const expCard = createOpenExpCard({
      title: `教训卡：${trap}`.slice(0, 120),
      thinkingAngle: confession.thinkingShift || lesson.thinkingShift || '暂无思考角度',
      scene,
      trap,
      howToSucceed,
      sources,
      counterExamples: [],
    });

    appendOpenCard(cardsDir, expCard);

    return { unlocked: true, lesson, expCard, experience };
  }

  return { execute, learnAndUnlock };
}
