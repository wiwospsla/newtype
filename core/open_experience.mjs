// core/open_experience.mjs — 零外部依赖纯 Node.js ESM
// 把专才的黑箱经验（思考角度/踩坑/反例）强制变成公开可读、带出处、带置信度、
// 内容寻址、可一键打包分享/导入的开源经验卡片，消灭知识门槛和信息差。
import crypto from 'node:crypto';

const LICENSE_DEFAULT = 'CC-BY-SA-4.0';

function hash12(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex').slice(0, 12);
}

function uniqSources(sources) {
  const seen = new Set();
  const out = [];
  for (const s of sources || []) {
    const key = typeof s === 'string' ? s : JSON.stringify(s);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

function confidenceFor(sourceCount) {
  if (sourceCount >= 3) return { confidence: 0.85, level: 'TRIANGULATED' };
  if (sourceCount === 2) return { confidence: 0.65, level: 'LIKELY' };
  return { confidence: 0.4, level: 'UNVERIFIED' };
}

// 卡片核心内容（用于内容寻址哈希，create 和 import 校验共用同一口径）
function cardCore(c) {
  return {
    title: c.title,
    thinkingAngle: c.thinkingAngle,
    scene: c.scene || '',
    trap: c.trap || '',
    howToSucceed: c.howToSucceed || '',
    sources: c.sources || [],
    counterExamples: c.counterExamples || [],
  };
}

// 把一条经验（含思考角度）封装成标准开源卡片
export function createOpenExpCard({
  title, thinkingAngle, scene, trap, howToSucceed, sources = [], counterExamples = [],
}) {
  if (!title) throw new Error('createOpenExpCard: title 必填');
  if (!thinkingAngle) throw new Error('createOpenExpCard: thinkingAngle（思考角度）必填，不能黑箱');
  const cleanSources = uniqSources(sources);
  if (cleanSources.length < 1) {
    throw new Error('createOpenExpCard: sources 至少需要 1 个独立出处，禁止无出处的经验');
  }
  const cleanCounterExamples = Array.isArray(counterExamples) ? [...counterExamples] : [];
  const { confidence, level } = confidenceFor(cleanSources.length);
  const disputed = cleanCounterExamples.length > 0;

  const core = cardCore({
    title, thinkingAngle, scene, trap, howToSucceed,
    sources: cleanSources, counterExamples: cleanCounterExamples,
  });
  return {
    ...core,
    sourceCount: cleanSources.length,
    confidence,
    confidenceLevel: disputed ? 'DISPUTED' : level,
    disputed,
    contentHash: hash12(core),
    schemaVersion: 1,
  };
}

// 把一组开源经验卡片打包成标准可分享 JSON 包
export function exportExpPack(cards, { packName, author, license = LICENSE_DEFAULT } = {}) {
  if (!packName) throw new Error('exportExpPack: packName 必填');
  if (!Array.isArray(cards) || cards.length === 0) {
    throw new Error('exportExpPack: cards 必须是非空数组');
  }
  const authorName = author || 'anonymous';
  const generatedAt = new Date().toISOString();
  const packHash = hash12({ packName, author: authorName, license, cards });
  return { packName, author: authorName, license, generatedAt, packHash, cards };
}

function describeConfidence(card) {
  if (card.disputed) return `有争议（存在反例，有 ${card.sourceCount} 个出处支持，用之前先看反例）`;
  if (card.confidenceLevel === 'TRIANGULATED') return `很可靠（${card.sourceCount} 个独立出处互相印证，0.85）`;
  if (card.confidenceLevel === 'LIKELY') return '比较可靠（2 个独立出处，0.65）';
  return '仅供参考（只有 1 个出处，还没被验证过，0.4）';
}

function renderCardSection(card) {
  const lines = [`## ${card.title}`, '', `**可信程度**：${describeConfidence(card)}`, ''];
  lines.push('**怎么想这个问题（思考角度）：**', card.thinkingAngle || '（暂无）', '');
  if (card.scene) lines.push('**什么时候会碰到：**', card.scene, '');
  if (card.trap) lines.push('**容易踩的坑：**', card.trap, '');
  if (card.howToSucceed) lines.push('**怎么做才能成功：**', card.howToSucceed, '');
  lines.push('**出处（可以自己去核实）：**');
  for (const src of card.sources || []) {
    lines.push(`- ${typeof src === 'string' ? src : (src.url || src.title || JSON.stringify(src))}`);
  }
  lines.push('');
  if (card.counterExamples && card.counterExamples.length > 0) {
    lines.push('**注意，有反例，不是所有情况都适用：**');
    for (const ce of card.counterExamples) lines.push(`- ${typeof ce === 'string' ? ce : JSON.stringify(ce)}`);
    lines.push('');
  }
  lines.push('---', '');
  return lines;
}

// 一键渲染成 0 经验新手也能看懂的大白话 Markdown 手册（不带技术黑话）
export function renderHumanMarkdown(pack) {
  if (!pack || !Array.isArray(pack.cards)) throw new Error('renderHumanMarkdown: 需要有效的经验包');
  const lines = [
    `# ${pack.packName}（开源经验手册）`, '',
    `作者：${pack.author || '匿名'} | 协议：${pack.license || LICENSE_DEFAULT} | 生成时间：${pack.generatedAt || ''}`, '',
    '> 这份手册把专家的经验全部摆在明面上，谁都能看懂、谁都能用，不藏着掖着。', '',
  ];
  for (const card of pack.cards) lines.push(...renderCardSection(card));
  return lines.join('\n');
}

// 导入外部开源经验包：校验哈希防篡改，按 contentHash 去重合并
export function importExpPack(packObj, existingCards = []) {
  if (!packObj || !Array.isArray(packObj.cards)) {
    throw new Error('importExpPack: 需要有效的经验包（含 cards 数组）');
  }
  const existingByHash = new Map();
  for (const c of existingCards) existingByHash.set(c.contentHash, c);

  const imported = [];
  const skippedDuplicates = [];
  const rejectedTampered = [];
  const mergedCards = [...existingCards];

  for (const card of packObj.cards) {
    if (!card || !card.contentHash || hash12(cardCore(card)) !== card.contentHash) {
      rejectedTampered.push(card);
      continue;
    }
    if (existingByHash.has(card.contentHash)) {
      skippedDuplicates.push(card);
      continue;
    }
    existingByHash.set(card.contentHash, card);
    mergedCards.push(card);
    imported.push(card);
  }

  return { imported, skippedDuplicates, rejectedTampered, mergedCards };
}
