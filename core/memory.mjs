// core/memory.mjs — 极度轻量化的记忆存取层，零外部依赖，纯 Node.js ESM。
import fs from 'node:fs';
import path from 'node:path';

const TABOO_PATTERN = /不准|不要|别|禁止|不能|不许|必须|第二遍|形式主义/;

function emptyMemory() {
  return { quotes: [], taboos: [], rules: [], experiences: [] };
}

function memoryFilePath(dir) {
  return path.join(dir, 'memory.json');
}

export function loadMemory(dir) {
  const file = memoryFilePath(dir);
  if (!fs.existsSync(file)) return emptyMemory();
  const raw = fs.readFileSync(file, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return emptyMemory();
  }
  return {
    quotes: Array.isArray(parsed.quotes) ? parsed.quotes : [],
    taboos: Array.isArray(parsed.taboos) ? parsed.taboos : [],
    rules: Array.isArray(parsed.rules) ? parsed.rules : [],
    experiences: Array.isArray(parsed.experiences) ? parsed.experiences : [],
  };
}

function saveMemory(dir, memory) {
  fs.mkdirSync(dir, { recursive: true });
  const file = memoryFilePath(dir); const tmp = `${file}.${process.pid}.${Date.now()}.tmp`; // 原子写：同目录 tmp + renameSync
  try { fs.writeFileSync(tmp, JSON.stringify(memory, null, 2), 'utf8'); fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

function nextId(list, prefix) {
  let max = 0;
  for (const item of list) {
    const m = typeof item.id === 'string' && item.id.match(/^.*-(\d+)$/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > max) max = n;
    }
  }
  const width = 3;
  return `${prefix}-${String(max + 1).padStart(width, '0')}`;
}

export function addQuote(dir, text) {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new Error('addQuote: text 不能为空');
  }
  const memory = loadMemory(dir);
  const quote = text.trim();

  if (!memory.quotes.includes(quote)) {
    memory.quotes.push(quote);
  }

  const isTaboo = TABOO_PATTERN.test(quote);
  if (isTaboo && !memory.taboos.includes(quote)) {
    memory.taboos.push(quote);
  }

  saveMemory(dir, memory);
  return { quote, isTaboo, memory };
}

export function addRule(dir, raw) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error('addRule: raw 不能为空');
  }
  const memory = loadMemory(dir);
  const id = nextId(memory.rules, 'R');
  const rule = {
    id,
    raw,
    enabled: true,
    createdAt: new Date().toISOString(),
  };
  memory.rules.push(rule);
  saveMemory(dir, memory);
  return { rule, memory };
}

export function toggleRule(dir, id, enabled) {
  const memory = loadMemory(dir);
  const rule = memory.rules.find((r) => r.id === id);
  if (!rule) {
    throw new Error(`toggleRule: 找不到规则 ${id}`);
  }
  rule.enabled = Boolean(enabled);
  saveMemory(dir, memory);
  return { rule, memory };
}

export function addExperience(dir, { scene, trap, howToSucceed, source } = {}) {
  if (typeof scene !== 'string' || scene.trim() === '') {
    throw new Error('addExperience: scene 不能为空');
  }
  if (typeof trap !== 'string' || trap.trim() === '') {
    throw new Error('addExperience: trap 不能为空');
  }
  if (typeof howToSucceed !== 'string' || howToSucceed.trim() === '') {
    throw new Error('addExperience: howToSucceed 不能为空');
  }

  const memory = loadMemory(dir);

  const duplicate = memory.experiences.find(
    (e) => e.scene === scene && e.trap === trap && e.howToSucceed === howToSucceed
  );
  if (duplicate) {
    return { experience: duplicate, memory, duplicated: true };
  }

  const id = nextId(memory.experiences, 'EXP');
  const experience = {
    id,
    scene,
    trap,
    howToSucceed,
    source: typeof source === 'string' ? source : '',
    createdAt: new Date().toISOString(),
  };
  memory.experiences.push(experience);
  saveMemory(dir, memory);
  return { experience, memory, duplicated: false };
}

// 中英文双字切分：中文按单字 2-gram，英文/数字按单词切分，统一转小写。
function tokenize(text) {
  if (typeof text !== 'string') return [];
  const tokens = new Set();
  const cjk = text.match(/[\u4e00-\u9fff]/g) || [];
  for (let i = 0; i < cjk.length - 1; i += 1) {
    tokens.add(cjk[i] + cjk[i + 1]);
  }
  if (cjk.length === 1) tokens.add(cjk[0]);

  const words = text.toLowerCase().match(/[a-z0-9]+/g) || [];
  for (const w of words) tokens.add(w);

  return [...tokens];
}

export function lookupExperience(dir, query) {
  const memory = loadMemory(dir);
  const queryTokens = tokenize(query);

  if (queryTokens.length === 0) {
    return { found: false, needSearch: true, matched: [] };
  }

  const matched = memory.experiences.filter((exp) => {
    const sceneTokens = tokenize(exp.scene);
    const trapTokens = tokenize(exp.trap);
    return queryTokens.some(
      (t) => sceneTokens.includes(t) || trapTokens.includes(t)
    );
  });

  if (matched.length > 0) {
    return { found: true, needSearch: false, matched };
  }
  return { found: false, needSearch: true, matched: [] };
}
