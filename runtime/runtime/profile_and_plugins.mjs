// runtime/profile_and_plugins.mjs - NewType v3 User/Decision Profiler (strategy inference from experience)
// + lightweight RPG-Maker-inspired Plugin Slot Registry (zero external deps, fail-open hooks, atomic persistence).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const atomicWrite = (target, data) => {
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, target);
};

// Infer likely user expectation & recommended AI strategy at a given decision facet from real vault + feedback.
// Strictly honest: when experience samples are sparse, returns CAUTIOUS/LOW confidence instead of guessing!
export function inferDecisionProfile({
  facet = 'general', vault = null, feedbackEvents = [], activeTaboos = [],
} = {}) {
  const fKey = String(facet || 'general').trim().toLowerCase();
  const terms = fKey.split(/[\s_/,-]+/).filter((t) => t.length >= 2);
  const hit = (obj) => {
    const s = JSON.stringify(obj || '').toLowerCase();
    return fKey === 'general' || s.includes(fKey) || terms.some((t) => s.includes(t));
  };
  const lessons = (vault?.lessons || []).filter(hit);
  const experiences = (vault?.experiences || []).filter(hit);
  const feedbacks = (Array.isArray(feedbackEvents) ? feedbackEvents : []).filter(hit);
  const taboos = [...new Set([
    ...((vault?.persona?.taboos || []).map(String)),
    ...((activeTaboos || []).map(String)),
  ])].filter(Boolean);
  const prefs = (vault?.persona?.preferences || []).map(String).filter(Boolean);
  const matchedTaboos = taboos.filter((t) => hit(t)).slice(0, 8);
  const conflictCount = feedbacks.filter((e) => e.kind === 'scold' || e.kind === 'reject_plan').length;
  const praiseCount = feedbacks.filter((e) => e.kind === 'praise').length;

  const expectedRequirements = [];
  if (matchedTaboos.some((t) => /rewrite|删旧|blind/i.test(t))) expectedRequirements.push('保留既有骨架做最小外科融合，禁盲目重写');
  if (matchedTaboos.some((t) => /fake|假绿|糊弄/i.test(t))) expectedRequirements.push('必须附真实测试/实机截图证据，禁报假绿');
  if (lessons.length > 0) expectedRequirements.push(`先回避历史高发教训 (${lessons.length} 条命中)`);
  if (prefs.some((p) => /双语|en|bilingual/i.test(p))) expectedRequirements.push('保持中英双语可切换');
  if (expectedRequirements.length === 0) expectedRequirements.push('先读源码核对真实边界，显式声明假设与未验证项');

  const recommendedStrategy = conflictCount >= 2 ? 'SURGICAL_VERIFY_FIRST'
    : (matchedTaboos.length > 0 ? 'CONSTRAINED_MINIMAL_PATCH'
      : (praiseCount >= 2 ? 'REUSE_PROVEN_PATTERN' : 'EXPLORE_AND_CONFIRM'));
  const sampleCount = lessons.length + experiences.length + feedbacks.length;
  const confidence = Number(Math.min(0.92, 0.25 + sampleCount * 0.08).toFixed(2));
  const confidenceLevel = confidence < 0.4 ? 'LOW_SAMPLE' : (confidence < 0.7 ? 'MODERATE' : 'GROUNDED');
  return {
    ok: true, facet: fKey, recommendedStrategy,
    confidence, confidenceLevel, sampleCount,
    expectedRequirements,
    matchedTaboos,
    matchedLessonCount: lessons.length,
    matchedExperienceCount: experiences.length,
    conflictSignalCount: conflictCount,
    praiseSignalCount: praiseCount,
    experienceDraft: {
      whenFacet: fKey,
      likelyUserWants: expectedRequirements,
      avoid: matchedTaboos.slice(0, 5),
      suggestedApproach: recommendedStrategy,
    },
  };
}

// Persistent lightweight Plugin Slot Registry (persists declarative plugin manifests & enable/disable state).
// Inspired by RPG Maker MZ PluginManager: pluggable hooks, parameters, zero core rewrites.
export function createPluginRegistryStore(dataDir) {
  const file = path.join(dataDir, 'plugins_registry.json');
  const read = () => {
    if (!fs.existsSync(file)) return { plugins: [] };
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (err) { throw new Error('PLUGIN_REGISTRY_CORRUPT: ' + err.message); }
  };
  const write = (doc) => {
    fs.mkdirSync(dataDir, { recursive: true });
    atomicWrite(file, Buffer.from(JSON.stringify(doc), 'utf8'));
  };
  const ALLOWED_HOOKS = new Set(['onFeedback', 'onCollapse', 'onBrief', 'onProxyPre', 'onContextCompress']);
  return {
    list() {
      const doc = read();
      return { ok: true, plugins: doc.plugins, allowedHooks: [...ALLOWED_HOOKS] };
    },
    register(input = {}) {
      const id = String(input.id || '').trim();
      if (!/^[a-zA-Z0-9._-]{2,64}$/.test(id)) return { ok: false, code: 'INVALID_PLUGIN_ID' };
      const hooks = [...new Set((Array.isArray(input.hooks) ? input.hooks : []).map(String))]
        .filter((h) => ALLOWED_HOOKS.has(h));
      const doc = read();
      const now = Date.now();
      const entry = {
        id,
        name: String(input.name || id).trim().slice(0, 80),
        version: String(input.version || '1.0.0').trim().slice(0, 24),
        enabled: input.enabled !== false,
        hooks,
        params: input.params && typeof input.params === 'object' ? input.params : {},
        summary: String(input.summary || '').trim().slice(0, 200),
        updatedAt: now,
      };
      const idx = doc.plugins.findIndex((p) => p.id === id);
      if (idx >= 0) doc.plugins[idx] = { ...doc.plugins[idx], ...entry };
      else doc.plugins.push(entry);
      doc.plugins = doc.plugins.slice(-64);
      write(doc);
      return { ok: true, plugin: entry, total: doc.plugins.length };
    },
    toggle(id, enabled) {
      const key = String(id || '').trim();
      const doc = read();
      const p = doc.plugins.find((x) => x.id === key);
      if (!p) return { ok: false, code: 'UNKNOWN_PLUGIN' };
      p.enabled = Boolean(enabled);
      p.updatedAt = Date.now();
      write(doc);
      return { ok: true, plugin: p };
    },
  };
}
