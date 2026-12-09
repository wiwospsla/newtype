// cage-app/exp_distiller.mjs — 自动经验蒸馏与专家级合集生成器（零依赖，借鉴 Letta sleep-time / LangMem / MemForge）
// 把单次流水账去特化、按工程维度聚类、高频自动晋升为跨项目共通法则，一键吐出专家级 Markdown 手册与共享 JSON 包。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { noteFault } from '../core/safe_io.mjs';

function readJsonList(dir, name) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    return Array.isArray(d) ? d : [];
  } catch (e) { return noteFault('exp_distiller#1', e, []); }
}

function readCageChains(dir) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(dir, 'adaptive_cage.json'), 'utf8'));
    return Array.isArray(d?.chains) ? d.chains : [];
  } catch (e) { return noteFault('exp_distiller#2', e, []); }
}

/** 1. 去特化：抹掉具体盘符、本地端口、临时随机哈希，把单次流水账抽象成换项目也能用的共通经验 */
export function deSpecialize(text) {
  return String(text || '')
    .replace(/[A-Za-z]:\\[^\s"'`，。；）)]+/g, '<本地路径>')
    .replace(/http:\/\/127\.0\.0\.1:\d+/g, '<本地服务地址>')
    .replace(/\b(18801|18900|3080|3456|3888)\b/g, '<本地端口>')
    .replace(/\b[0-9a-f]{12,16}\b/g, '<哈希>')
    .replace(/\s+/g, ' ')
    .trim();
}

const DOMAINS = [
  { id: 'verify', title: '一、端到端验证与交付门禁', re: /(200|401|403|启动|URL|交付|测试|mock|端到端|验证|门禁|回包|reasoning_content|基准)/i },
  { id: 'io', title: '二、编码、边界与持久化完整性', re: /(tar|中文|编码|PowerShell|pwsh|stdin|JSON|截断|序列化|落盘|损坏|只读|mkdir|ENOENT|文件)/i },
  { id: 'arch', title: '三、架构契约、依赖与协作分工', re: /(import|契约|路径|字段|并行|分工|插件|迁移|Dify|DSL|协议|代理|SSE|流式)/i },
  { id: 'discipline', title: '四、反说谎、反滑跪与查证纪律', re: /(说谎|滑跪|屁话|搜索|查证|源码|惩罚|熔断|红队|刷题|必要性|反思|表决心|授权)/i },
];

export function classifyDomain(text) {
  for (const d of DOMAINS) if (d.re.test(text)) return d;
  return { id: 'other', title: '五、其他实战经验' };
}

/** 2. 蒸馏生成专家级共通经验合集（Markdown 手册 + 结构化 JSON） */
export function distillExpertDigest(dataDir) {
  const exps = readJsonList(dataDir, 'experiences_data.json');
  const scolds = readJsonList(dataDir, 'scold_lessons.json');
  const learned = readJsonList(dataDir, 'learned_lessons.json');
  const searchPaths = readJsonList(dataDir, 'search_paths.json');
  const chains = readCageChains(dataDir).sort((a, b) => (b.eff || 0) - (a.eff || 0));

  const buckets = new Map();
  const seenKeys = new Set();

  for (const e of exps) {
    const rawScene = String(e.scene || e.title || '').trim();
    const rawTrap = String(e.trap || '').trim();
    const rawOk = String(e.howToSucceed || '').trim();
    if (!rawScene && !rawTrap) continue;

    const scene = deSpecialize(rawScene);
    const trap = deSpecialize(rawTrap);
    const how = deSpecialize(rawOk);
    // 去重键：deSpecialize 归一化后的「场景+坑+正解」全文哈希（去标点空白大小写），不再只截前 28/36 字而漏掉后半段同义重复
    const normFull = `${scene}::${trap}::${how}`.toLowerCase().replace(/[^\u4e00-\u9fffa-z0-9:]+/g, '');
    const dedupKey = crypto.createHash('sha256').update(normFull).digest('hex').slice(0, 16);
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    const dom = classifyDomain(`${rawScene} ${rawTrap} ${rawOk}`);
    if (!buckets.has(dom.id)) buckets.set(dom.id, { title: dom.title, items: [] });

    // 统计同一雷区在用户骂句里被反复提及的频次，>=2 自动晋升为高频致命铁律
    // 多关键词集合交集：经验(场景+坑)的全部 2-4 字中文词 ∩ 骂句的中文词 >= 2（词集不足 2 个时 >= 1），一条骂句按其 freq 累计
    const kwSet = new Set(`${scene} ${trap}`.match(/[\u4e00-\u9fff]{2,4}/g) || []);
    const need = kwSet.size >= 2 ? 2 : 1;
    const relatedScolds = kwSet.size ? scolds.reduce((n, s) => {
      const words = new Set(String(s.userScold || '').match(/[\u4e00-\u9fff]{2,4}/g) || []);
      let inter = 0; for (const w of words) if (kwSet.has(w)) inter++;
      return inter >= need ? n + (Number(s.freq) || 1) : n;
    }, 0) : 0;
    const freq = (Number(e.hits) || 1) + (relatedScolds >= 2 ? 1 : 0);

    buckets.get(dom.id).items.push({
      id: e.id || e.contentHash || crypto.createHash('sha256').update(dedupKey).digest('hex').slice(0, 8),
      highFreq: freq >= 2 || /【共通写代码经验】/.test(rawScene),
      freq,
      thinkingAngle: deSpecialize(e.thinkingAngle || '先查一手事实与边界，再用真实链路验真'),
      scene,
      trap,
      howToSucceed: how,
      source: e.source || (Array.isArray(e.sources) ? e.sources[0] : '实测沉淀'),
    });
  }

  const orderedCategories = [...DOMAINS.map((d) => buckets.get(d.id)), buckets.get('other')].filter(Boolean);
  for (const cat of orderedCategories) {
    cat.items.sort((a, b) => Number(b.highFreq) - Number(a.highFreq) || b.freq - a.freq);
  }

  const now = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  const lines = [
    '# 专家级项目复盘与共通经验合集',
    '',
    `> 生成时间：${now} | 原始踩坑经验：${exps.length} 条 | 蒸馏共通法则：${seenKeys.size} 条 | 查资料思维路径：${searchPaths.length} 条 | 用户错题红线：${scolds.length} 条 | 强制学习锁教训：${learned.length} 条`,
    '> **去特化说明**：所有具体本地路径、端口与临时 ID 均已抽象剥离，换任何项目、换任何 AI 均直接可用。',
    '',
  ];

  for (const cat of orderedCategories) {
    lines.push(`## ${cat.title}（${cat.items.length} 条）`, '');
    for (const it of cat.items) {
      const badge = it.highFreq ? '🔥 **[高频致命铁律]** ' : '';
      lines.push(`### ${badge}${it.scene}`);
      lines.push(`- **思考角度**：${it.thinkingAngle}`);
      lines.push(`- **踩坑反例（绝对别做）**：${it.trap}`);
      lines.push(`- **跨项目正解**：${it.howToSucceed}`);
      lines.push(`- **出处**：\`${it.source}\``);
      lines.push('');
    }
  }

  if (searchPaths.length) {
    lines.push('## 查资料思维路径（怎么一点点缩小范围找到对口资料）', '');
    for (const sp of searchPaths.slice(-12).reverse()) {
      lines.push(`### 🔎 目标：${deSpecialize(sp.goal)}`);
      lines.push(`- **递进检索轨迹**：${deSpecialize(sp.pattern)}`);
      lines.push('');
    }
  }

  if (learned.length) {
    lines.push('## 深度强制学习锁记录（认错 + 反事实重跑通过）', '');
    for (const l of learned) {
      lines.push(`- **错信假设**：${deSpecialize(l.wrongAssumption)}`);
      lines.push(`  - **思维转换**：${deSpecialize(l.thinkingShift)}`);
      lines.push(`  - **可执行新规则**：${deSpecialize(l.newRule)}`);
    }
    lines.push('');
  }

  if (chains.length) {
    lines.push('## 一致性验证的高效短链库（按效率分排序）', '');
    for (const c of chains.slice(0, 10)) {
      lines.push(`- **[eff=${c.eff} | 复用 ${c.reuseCount} 次 | 覆盖 ${c.nets?.length || 1} 网]** 目的：${c.purpose} → 步骤：${(c.steps || []).join(' → ')}`);
    }
    lines.push('');
  }

  const topScolds = scolds.slice(-15).reverse();
  if (topScolds.length) {
    lines.push('## 高频用户红线（原话摘录）', '');
    topScolds.forEach((s, i) => lines.push(`${i + 1}. [${s.triggeredRule}] ${s.userScold}`));
    lines.push('');
  }

  const markdown = lines.join('\n');
  const digestHash = crypto.createHash('sha256').update(markdown).digest('hex').slice(0, 12);

  return {
    ok: true,
    digestHash,
    stats: {
      rawExperiences: exps.length,
      distilledRules: seenKeys.size,
      searchPaths: searchPaths.length,
      scoldLessons: scolds.length,
      learnedLessons: learned.length,
      chains: chains.length,
      categories: orderedCategories.length,
    },
    categories: orderedCategories,
    markdown,
  };
}
