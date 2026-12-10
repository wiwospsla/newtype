// cage-app/cartridge_crystallizer.mjs — 产出结晶卡带（零外部依赖）
// 任意产出（报告/方案/修复记录/对话结论）→ 可迁移的「专家好视图卡带」：规则 + 步骤 + 好视图轴 + 向上抽象的 elevationLinks。
// 落盘复用 artifactStore（kind=knowledge_cartridge；兼容读取旧 experience_card+cartridge tag）；buildWeakAiBoostPrompt 把卡带拼成低智 AI 一键开智挂载包。
import { createHash } from 'node:crypto';
import { noteFault } from '../core/safe_io.mjs';

const TAG = 'cartridge';
const RULE_RE = /(因为|所以|导致|必须|不要|不能|禁止|务必|先.{1,20}再|如果|否则|一旦|避免|优先)/;
const STEP_RE = /^\s*(?:\d+[.、)）]|[-*•]|第[一二三四五六七八九十]+步)\s*(.+)$/;
// 向上抽象：命中词 → 更高一层的通用原则（elevationLinks 的稳定词表，保证同输入同输出）
const ELEVATE = [
  [/测试|验证|断言|通过/, '验证先于结论', '任何完成声明都要有可复现的真实输出'],
  [/文件|读取|原文|日志/, '取证先于改动', '动手前先读原始证据，不凭记忆'],
  [/失败|报错|异常|错误/, '错误是信号', '失败里藏着视图越界或假设错误的位置'],
  [/并发|锁|竞争|争用/, '争用是结构问题', '并发问题要从资源边界而不是症状下手'],
  [/缓存|一致|过期|同步/, '一致性有时效', '任何副本都有保质期，用前确认新鲜度'],
  [/依赖|导入|引用|接口/, '边界先于实现', '先固定模块边界，再动内部实现'],
  [/回滚|备份|撤销|恢复/, '可逆优先', '不可逆动作前先留退路'],
];
const str = (v) => String(v ?? '').trim();
const toText = (o) => { if (typeof o === 'string') return o; try { return JSON.stringify(o, null, 1) ?? ''; } catch (e) { return noteFault('cartridge.toText', e, ''); } };
const sentences = (t) => t.split(/\r?\n|(?<=[。！？!?；;])/).map((s) => s.trim()).filter((s) => s.length >= 6 && s.length <= 200);

export function createCartridgeCrystallizer({ artifactStore } = {}) {
  if (!artifactStore || typeof artifactStore.saveArtifact !== 'function') throw new Error('createCartridgeCrystallizer: 缺少 artifactStore');

  function crystallize({ title = '', output, tags = [], source = '' } = {}) {
    const text = toText(output).slice(0, 20000);
    if (text.trim().length < 12) return { ok: false, error: 'OUTPUT_TOO_SHORT' };
    const lines = text.split(/\r?\n/);
    const steps = lines.map((l) => l.match(STEP_RE)?.[1]).filter(Boolean).map((s) => s.trim().slice(0, 160)).slice(0, 12);
    const rules = sentences(text).filter((s) => RULE_RE.test(s)).slice(0, 8);
    const links = ELEVATE.filter(([re]) => re.test(text)).map(([, principle, why]) => ({ principle, why, evidence: (sentences(text).find((s) => ELEVATE.find((e) => e[1] === principle)[0].test(s)) ?? '').slice(0, 120) })).slice(0, 5);
    const terms = new Map();
    for (const w of text.match(/[A-Za-z_][A-Za-z0-9_]{3,}|[一-龥]{2,4}/g) ?? []) terms.set(w, (terms.get(w) ?? 0) + 1);
    const axes = [...terms].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 5).map(([w]) => w);
    const name = str(title).slice(0, 60) || sentences(text)[0]?.slice(0, 40) || '未命名卡带';
    const digest = createHash('sha256').update(text).digest('hex').slice(0, 16);
    const payload = { schema: 'cartridge/v1', title: name, goodViews: [{ axes, invariants: rules.slice(0, 3) }], rules, steps, elevationLinks: links, source: str(source).slice(0, 120), digest, portable: true };
    const saved = artifactStore.saveArtifact({ kind: 'knowledge_cartridge', name: `cartridge:${name}`, payload, tags: [TAG, ...(Array.isArray(tags) ? tags : [])] });
    if (!saved.ok) return { ok: false, error: saved.error, detail: saved };
    return { ok: true, id: saved.id, cartridge: payload, actionSignal: { whatToDo: `把「${name}」当可迁移卡带复用：遇到同类任务先套它的规则与步骤`, whichTool: 'buildWeakAiBoostPrompt', expectedBehavior: '下次同类任务先挂载该卡带再动手，而不是从零摸索', injectPrompt: `[产出卡带·${name}] 已结晶 ${rules.length} 条规则、${steps.length} 步流程、${links.length} 条向上抽象，同类任务先挂载此卡带。` } };
  }

  function listCartridges({ q = '' } = {}) {
    const items = [];
    const seen = new Set();
    const pool = [...(artifactStore.listArtifacts({ kind: 'knowledge_cartridge', q: String(q || '') }).items ?? []), ...(artifactStore.listArtifacts({ kind: 'experience_card', q: String(q || '') }).items ?? [])];
    for (const it of pool) {
      if (seen.has(it.id)) continue;
      if (it.kind === 'experience_card' && !it.tags?.includes(TAG)) continue;
      seen.add(it.id);
      const a = artifactStore.getArtifact(it.id);
      if (a.ok) items.push({ id: it.id, name: a.artifact.payload?.title ?? it.name, savedAt: it.savedAt, rules: a.artifact.payload?.rules?.length ?? 0, steps: a.artifact.payload?.steps?.length ?? 0, payload: a.artifact.payload });
    }
    return { ok: true, total: items.length, items };
  }

  /** 低智 AI 一键开智挂载包：按任务词挑卡带，拼成「照做清单」；没有匹配也给通用三步，绝不空手 */
  function buildWeakAiBoostPrompt({ goal = '', ids = [], limit = 3 } = {}) {
    const all = listCartridges().items; const want = new Set(Array.isArray(ids) ? ids.map(String) : []);
    const g = str(goal); const toks = (g.match(/[A-Za-z_][A-Za-z0-9_]{2,}|[一-龥]{2,}/g) ?? []).flatMap((w) => (/^[一-龥]+$/.test(w) ? Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2)) : [w])); // 中文按二字词切，整句不会命中
    const score = (c) => (want.has(c.id) ? 100 : 0) + toks.filter((t) => JSON.stringify(c.payload).includes(t)).length;
    const picked = all.map((c) => ({ c, s: score(c) })).filter((x) => x.s > 0 || (!g && !want.size)).sort((a, b) => b.s - a.s || (a.c.id < b.c.id ? -1 : 1)).slice(0, Math.max(1, Math.floor(Number(limit)) || 3)).map((x) => x.c);
    const body = picked.map((c, i) => `【卡带${i + 1}：${c.name}】\n规则：${c.payload.rules.slice(0, 5).join('；') || '（无）'}\n步骤：${c.payload.steps.slice(0, 6).map((s, j) => `${j + 1}.${s}`).join(' ') || '（无）'}\n抽象原则：${c.payload.elevationLinks.map((l) => l.principle).join('、') || '（无）'}`).join('\n');
    const prompt = `你是执行者，不要自己发挥。任务：${g || '（未指定）'}\n${picked.length ? `下面是专家卡带，逐条照做，每做完一步用真实输出验证：\n${body}` : '没有匹配的卡带，按通用三步：①先读原始文件取证 ②只改最小范围 ③跑测试看真实输出再宣布完成。'}`;
    return { ok: true, cartridgeIds: picked.map((c) => c.id), prompt, actionSignal: { whatToDo: '把本挂载包整段放进弱模型的系统提示里', whichTool: 'inject_prompt', expectedBehavior: '弱模型按卡带规则与步骤执行，并逐步验证', injectPrompt: prompt } };
  }

  return { crystallize, listCartridges, buildWeakAiBoostPrompt };
}
