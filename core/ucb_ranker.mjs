// core/ucb_ranker.mjs — 大包 anker 槽《Contextual UCB1 排序器 + 工具示能用法卡》（零依赖 · 独立可拆卸）
//
// 核心铁律：
//   1. 排序分 = meanReward + alpha*sqrt(ln(Ns+1)/(ncs+1)) - lambda*cost + beta*pref；没怎么试过的链自动得探索加权。
//   2. 排序器只排序，不执行；拆掉它，原检索照跑，只是没有"试得少就加分"。
//   3. 示能用法卡只改"怎么用"，绝不改工具源码；首轮失败样本只记不改，二阶独立样本确认后才 version+1。
//   4. 契约：{ id:'ucb1', slot:'ranker', run, update, snapshot, restore }，状态可整体快照/恢复。
const asArray = (v) => (Array.isArray(v) ? v : []);
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);

export const UCB_DEFAULTS = Object.freeze({ alpha: 1.0, lambda: 0.1, beta: 0.2 });

/** 创建 anker 槽排序器。bucket = 场景桶（ctx.bucket），每个桶独立统计 Ns。 */
export function createUcbRanker(opts = {}) {
  const cfg = { ...UCB_DEFAULTS, ...opts };
  /** buckets: { [bucket]: { [chainId]: { n, sum } } } */
  let buckets = {};
  const cell = (b, id) => ((buckets[b] ??= {})[id] ??= { n: 0, sum: 0 });

  function score(c, ctx = {}) {
    const b = String(ctx.bucket ?? 'default');
    const { n, sum } = cell(b, c.id);
    const Ns = Object.values(buckets[b]).reduce((s, x) => s + x.n, 0);
    const mean = n ? sum / n : num(c.prior, 0.5);
    const explore = cfg.alpha * Math.sqrt(Math.log(Ns + 1) / (n + 1));
    const pref = num(ctx.pref?.[c.id], 0);
    const total = mean + explore - cfg.lambda * num(c.cost, 0) + cfg.beta * pref;
    return { id: c.id, score: total, mean, explore, n, Ns };
  }

  return {
    id: 'ucb1', slot: 'ranker',
    run(candidates = [], ctx = {}) {
      return asArray(candidates).map((c) => ({ ...c, ...score(c, ctx) })).sort((a, b) => b.score - a.score || String(a.id).localeCompare(String(b.id)));
    },
    update(chainId, reward, ctx = {}) {
      const x = cell(String(ctx.bucket ?? 'default'), String(chainId));
      const clamped = Math.min(1, Math.max(0, num(reward)));
      x.n += 1; x.sum += clamped;
      return { n: x.n, mean: x.sum / x.n };
    },
    snapshot() { return JSON.parse(JSON.stringify({ cfg, buckets })); },
    restore(s) {
      buckets = s && typeof s.buckets === 'object' && s.buckets ? JSON.parse(JSON.stringify(s.buckets)) : {};
      if (s?.cfg && typeof s.cfg === 'object') {
        for (const k of Object.keys(UCB_DEFAULTS)) {
          const v = Number(s.cfg[k]);
          if (Number.isFinite(v) && v >= 0 && v <= 10) cfg[k] = v;
        }
      }
      return true;
    },
  };
}

/**
 * 工具示能用法卡：{ toolId, situation, pre, effect, cost, failSamples, conf, version }
 * 改写用法卡需要 >=2 条来自不同独立来源（sampleId 不同）的失败样本同指向一种改写，否则只记录、不动卡。
 */
export class AffordanceRegistry {
  constructor(cards = []) {
    this.cards = new Map();
    for (const c of asArray(cards)) this.register(c);
  }
  register({ toolId, situation = '', pre = [], effect = [], cost = 0, conf = 0.5 } = {}) {
    if (!toolId) throw new Error('toolId required');
    const card = { toolId: String(toolId), situation, pre: asArray(pre), effect: asArray(effect), cost: num(cost), failSamples: [], conf: num(conf, 0.5), version: 1 };
    this.cards.set(card.toolId, card);
    return card;
  }
  get(toolId) { return this.cards.get(String(toolId)) ?? null; }

  /** 记一次失败样本；返回 { rewritten, version, pending }。patch = { situation?, pre?, effect?, cost? } */
  recordFailure(toolId, { sampleId, reason = '', patch = {} } = {}) {
    const card = this.get(toolId);
    if (!card) return { rewritten: false, version: 0, pending: 0, error: 'NO_CARD' };
    const sid = String(sampleId ?? '');
    if (!sid) return { rewritten: false, version: card.version, pending: 0, error: 'SAMPLE_ID_REQUIRED' };
    const pObj = patch && typeof patch === 'object' ? patch : {};
    const key = JSON.stringify(Object.fromEntries(Object.keys(pObj).sort().map((k) => [k, pObj[k]])));
    if (!card.failSamples.some((s) => s.sampleId === sid)) card.failSamples.push({ sampleId: sid, reason: String(reason), patchKey: key, patch });
    const independent = new Set(card.failSamples.filter((s) => s.patchKey === key).map((s) => s.sampleId));
    if (independent.size < 2) return { rewritten: false, version: card.version, pending: independent.size };
    Object.assign(card, Object.fromEntries(Object.entries(patch).filter(([k]) => ['situation', 'pre', 'effect', 'cost'].includes(k))));
    card.failSamples = card.failSamples.filter((s) => s.patchKey !== key);
    card.version += 1;
    card.conf = Math.max(0, card.conf - 0.1);
    return { rewritten: true, version: card.version, pending: 0 };
  }
  snapshot() { return [...this.cards.values()].map((c) => JSON.parse(JSON.stringify(c))); }
  restore(list) { this.cards = new Map(asArray(list).map((c) => [c.toolId, c])); return true; }
}
