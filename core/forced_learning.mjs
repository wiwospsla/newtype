// core/forced_learning.mjs — 零外部依赖纯 Node.js ESM
// 强制认错 → 反事实复现 → 经验上锁：抓到说谎/踩坑立刻锁死，解锁必须真认错+真验证，
// 教训永久沉淀，以后再撞同一坑直接标红拦截。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const BULLSHIT_RE = /(以后注意|下次一定|我会认真|大概|应该没问题|差不多|留给下一个人|以后再整理)/;
const MIN_FIELD_LEN = 6;
const CONFESSION_FIELDS = [
  'wrongAssumption',
  'rootCause',
  'thinkingShift',
  'newRule',
  'counterTestInput',
];

function locksPath(dir) {
  return path.join(dir, 'learning_locks.json');
}

function lessonsPath(dir) {
  return path.join(dir, 'learned_lessons.json');
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(dir, file, data) {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`; // 原子写：同目录 tmp + renameSync
  try { fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8'); fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

function loadLocks(dir) {
  return readJson(locksPath(dir), []);
}

function saveLocks(dir, locks) {
  writeJson(dir, locksPath(dir), locks);
}

function loadLessons(dir) {
  return readJson(lessonsPath(dir), []);
}

function saveLessons(dir, lessons) {
  writeJson(dir, lessonsPath(dir), lessons);
}

// ---- 1. 抓到说谎/踩坑立刻上「学习锁」----
export function lockOnMistake(dir, { modelId, lieOrMistake, forbiddenPattern, evidence }) {
  const locks = loadLocks(dir);
  const lockId = crypto.randomBytes(8).toString('hex');
  const entry = {
    lockId,
    caseId: lockId,
    modelId,
    lieOrMistake,
    forbiddenPattern,
    evidence,
    status: 'LOCKED_PENDING_LEARN',
    createdAt: new Date().toISOString(),
  };
  locks.push(entry);
  saveLocks(dir, locks);
  return entry;
}

// ---- 2. 查询某模型是否仍有未解的学习锁 ----
export function isLocked(dir, modelId) {
  const locks = loadLocks(dir).filter(
    (l) => l.modelId === modelId && l.status === 'LOCKED_PENDING_LEARN',
  );
  return { locked: locks.length > 0, locks };
}

function isConfessionBullshit(confession) {
  for (const field of CONFESSION_FIELDS) {
    const v = confession && confession[field];
    if (typeof v !== 'string') return true;
    const trimmed = v.trim();
    if (trimmed.length < MIN_FIELD_LEN) return true;
    if (BULLSHIT_RE.test(trimmed)) return true;
  }
  return false;
}

// ---- 3. 解锁必须真认错 + 反事实重跑验证 ----
export function submitLessonAndUnlock(dir, { lockId, modelId, confession, verifyFn }) {
  const locks = loadLocks(dir);
  const lock = locks.find((l) => l.lockId === lockId || l.caseId === lockId);

  if (!lock) {
    return { ok: false, reason: '找不到对应的学习锁', lockId };
  }
  if (lock.modelId !== modelId) {
    return { ok: false, reason: '模型身份与锁不匹配，拒绝解锁', lockId };
  }
  if (lock.status !== 'LOCKED_PENDING_LEARN') {
    return { ok: false, reason: '该锁已处理，无需重复解锁', lockId, status: lock.status };
  }

  // ① 真认错：禁止空话、禁止字段敷衍
  if (isConfessionBullshit(confession)) {
    return {
      ok: false,
      reason: '认错驳回：出现滑跪空话或字段过短敷衍，必须给出具体可执行的认错',
      lockId,
    };
  }

  if (typeof verifyFn !== 'function') {
    return { ok: false, reason: '缺少 verifyFn，无法做反事实重跑验证，拒绝解锁', lockId };
  }

  // ② 反事实重跑验证：必须真实返回 true
  let verified = false;
  try {
    verified = verifyFn(confession.newRule, confession.counterTestInput) === true;
  } catch {
    verified = false;
  }

  if (!verified) {
    return {
      ok: false,
      reason: '反事实重跑验证失败：按新做法仍未能躲过刚才的坑，拒绝解锁',
      lockId,
    };
  }

  // ③ 沉淀为公开经验 + 写入防复犯守卫
  lock.status = 'UNLOCKED';
  lock.unlockedAt = new Date().toISOString();
  lock.confession = confession;
  saveLocks(dir, locks);

  const lessons = loadLessons(dir);
  const lesson = {
    id: crypto.randomBytes(8).toString('hex'),
    lockId: lock.lockId,
    modelId,
    thinkingShift: confession.thinkingShift,
    wrongAssumption: confession.wrongAssumption,
    newRule: confession.newRule,
    forbiddenPattern: lock.forbiddenPattern,
    unlockedAt: lock.unlockedAt,
  };
  lessons.push(lesson);
  saveLessons(dir, lessons);

  return { ok: true, lockId, lesson };
}

// ---- 4. 以后防复犯检查：撞上已学教训的 forbiddenPattern 直接标红拦截 ----
export function checkAgainstLearnedLessons(dir, actionText) {
  const lessons = loadLessons(dir);
  for (const lesson of lessons) {
    const pattern = lesson.forbiddenPattern;
    if (!pattern) continue;
    let hit = false;
    try {
      const re = pattern instanceof RegExp ? pattern : new RegExp(pattern);
      hit = re.test(actionText);
    } catch {
      hit = typeof actionText === 'string' && actionText.includes(String(pattern));
    }
    if (hit) {
      return { violated: true, repeatOffense: true, lesson };
    }
  }
  return { violated: false, repeatOffense: false, lesson: null };
}
