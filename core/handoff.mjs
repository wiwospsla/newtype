// core/handoff.mjs —— P3 独立交接包生成器（零外部依赖，不 import core/memory.mjs，直接按契约读 JSON）
// 契约：优先读 memory.json { quotes, taboos, rules:[{id,raw,enabled}], experiences:[{id,scene,trap,howToSucceed}] }；
// 不存在则兼容读 data/user_data.json（taboos/preferences）+ data/experiences_data.json（数组）；
// 可选读 黑板.md 第0节活儿清单 + 第4节最新2条记录。任意文件缺失都优雅跳过，绝不报错。

import { readFile } from 'node:fs/promises';
import path from 'node:path';

async function readJsonSafe(p) {
  try { return JSON.parse(await readFile(p, 'utf-8')); } catch { return null; }
}
async function readTextSafe(p) {
  try { return await readFile(p, 'utf-8'); } catch { return null; }
}

function parseBlackboard(md) {
  if (!md) return { tasks: [], latestRecords: [] };
  md = String(md).replace(/\r\n/g, '\n'); // Windows CRLF 黑板：下面的 /\n---\n/ 等正则按 LF 写，先归一
  const tasks = [];
  const taskSection = md.match(/## 0\. 活儿清单[\s\S]*?(?=\n## 1\.)/);
  if (taskSection) {
    for (const line of taskSection[0].split(/\r?\n/).filter((l) => l.trim().startsWith('|'))) {
      const cells = line.split('|').map((c) => c.trim()).filter(Boolean);
      if (cells.length < 5 || /^[-:]+$/.test(cells[0]) || cells[0] === '编号') continue;
      tasks.push({ id: cells[0], what: cells[1], status: cells[3] });
    }
  }
  const latestRecords = [];
  const sec4 = md.match(/## 4\. [^\n]*\n([\s\S]*)$/);
  if (sec4) {
    const blocks = sec4[1].split(/\n---\n/).map((b) => b.trim()).filter(Boolean);
    latestRecords.push(...blocks.slice(-2));
  }
  return { tasks, latestRecords };
}

async function loadMemory(dir) {
  const unified = await readJsonSafe(path.join(dir, 'memory.json'));
  if (unified) {
    return {
      quotes: Array.isArray(unified.quotes) ? unified.quotes : [],
      taboos: Array.isArray(unified.taboos) ? unified.taboos : [],
      rules: Array.isArray(unified.rules) ? unified.rules : [],
      experiences: Array.isArray(unified.experiences) ? unified.experiences : [],
    };
  }
  const userData = await readJsonSafe(path.join(dir, 'data', 'user_data.json'));
  const experiencesData = await readJsonSafe(path.join(dir, 'data', 'experiences_data.json'));
  return {
    quotes: Array.isArray(userData?.preferences) ? userData.preferences : [],
    taboos: Array.isArray(userData?.taboos) ? userData.taboos : [],
    rules: [],
    experiences: Array.isArray(experiencesData) ? experiencesData : [],
  };
}

/**
 * 拼交接文本。
 * @param {string} dir 要读取的目录
 * @returns {Promise<{ text: string, stats: object }>}
 */
export async function buildHandoff(dir) {
  const [{ quotes, taboos, rules, experiences }, mdText] = await Promise.all([
    loadMemory(dir),
    readTextSafe(path.join(dir, '黑板.md')),
  ]);
  const { tasks, latestRecords } = parseBlackboard(mdText);
  const enabledRules = rules.filter((r) => r && r.enabled !== false);

  const L = [];
  L.push('========== 交接包（新接手 1 秒看懂） ==========', '');
  L.push(`【绝对禁忌】共 ${taboos.length} 条，不准再踩`);
  L.push(...(taboos.length ? taboos.map((t) => `  - ${t}`) : ['  （暂无记录）']));
  L.push('', `【启用中的定制规则】共 ${enabledRules.length} 条`);
  L.push(...(enabledRules.length
    ? enabledRules.map((r) => `  - ${typeof r === 'string' ? r : r.raw ?? JSON.stringify(r)}`)
    : ['  （暂无记录）']));
  L.push('', `【历史避雷经验】共 ${experiences.length} 条`);
  L.push(...(experiences.length
    ? experiences.map((e) => `  - 场景：${e?.scene ?? '（未知场景）'} | 雷区：${e?.trap ?? '（未知雷区）'} | 怎么成功：${e?.howToSucceed ?? '（未知做法）'}`)
    : ['  （暂无记录）']));
  if (tasks.length) {
    L.push('', `【活儿清单】共 ${tasks.length} 条（来自 黑板.md 第 0 节）`);
    L.push(...tasks.map((t) => `  - [${t.id}] ${t.what} —— 状态：${t.status}`));
  }
  if (latestRecords.length) {
    L.push('', `【最新任务进度】最近 ${latestRecords.length} 条交接记录（来自 黑板.md 第 4 节）`);
    for (const rec of latestRecords) {
      L.push('  ----');
      L.push(...rec.split(/\r?\n/).map((l) => `  ${l}`));
    }
  }
  if (quotes.length) {
    L.push('', `【用户原话/偏好】共 ${quotes.length} 条`);
    L.push(...quotes.map((q) => `  - ${q}`));
  }
  L.push('', '========== 交接包结束 ==========');

  const stats = {
    taboosCount: taboos.length,
    enabledRulesCount: enabledRules.length,
    totalRulesCount: rules.length,
    experiencesCount: experiences.length,
    quotesCount: quotes.length,
    tasksCount: tasks.length,
    latestRecordsCount: latestRecords.length,
  };

  return { text: L.join('\n'), stats };
}
