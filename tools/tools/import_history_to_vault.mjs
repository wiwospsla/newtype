// One-click real history importer into live NewType v3 (18911) portable memory vault.
// Reads ONLY local curated JSON/TXT/MD files (no secrets/keys) and posts deduplicated payloads via HTTP.
import fs from 'node:fs';

const BASE = 'http://127.0.0.1:18911';
const PROJECT_ID = process.argv[2] || 'demo';

const safeReadJson = (fp, fallback) => {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); }
  catch (_e) { return fallback; }
};

async function post(p, body) {
  const res = await fetch(`${BASE}${p}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) throw new Error(`${p} failed: ${res.status} ${JSON.stringify(data)}`);
  return data;
}

const ud = safeReadJson('D:/DeepSeekHarness/data/user_data.json', {});
const expArr = safeReadJson('D:/DeepSeekHarness/data/experiences_data.json', []);
const scoldDsh = safeReadJson('D:/DeepSeekHarness/data/scold_lessons.json', []);
const scoldNt = safeReadJson('D:/newtype/data_review/scold_lessons.json', []);
const learnedDsh = safeReadJson('D:/DeepSeekHarness/data/learned_lessons.json', []);

const taboos = [...new Set((Array.isArray(ud.taboos) ? ud.taboos : []).map((x) => (typeof x === 'string' ? x : x?.text || x?.rule || '')).filter(Boolean))];
const preferences = [...new Set((Array.isArray(ud.preferences) ? ud.preferences : []).map((x) => (typeof x === 'string' ? x : x?.text || '')).filter(Boolean))];

// Save persona
const personaRes = await post('/api/memory/persona', {
  projectId: PROJECT_ID,
  persona: {
    name: 'User-Main',
    language: 'zh',
    style: 'direct_no_fluff',
    priorities: ['以人为本', '反黑箱透明', '先找根因再动手', '可迁移记忆', '不删旧能力不截肢', '真实指针与CUA验真'],
    taboos: taboos.slice(0, 200),
    preferences: preferences.slice(0, 200),
  },
});

const normExp = (Array.isArray(expArr) ? expArr : []).map((e, i) => ({
  id: e.id || `dsh_exp_${i}`,
  scene: e.scene || e.category || e.domain || 'general',
  trap: e.trap || e.problem || e.symptom || e.title || '',
  fix: e.howToSucceed || e.fix || e.solution || e.lesson || e.summary || '',
  source: e.source || 'DSH/experiences_data.json',
}));

const normLessons = [
  ...(Array.isArray(scoldDsh) ? scoldDsh : []).map((l, i) => ({
    id: l.id || `dsh_scold_${i}`,
    category: l.category || l.triggeredRule || 'scold_lesson',
    text: typeof l === 'string' ? l : (l.userScold || l.text || l.lesson || l.rule || l.summary || JSON.stringify(l).slice(0, 240)),
    severity: l.severity || 'high',
    source: 'DSH/scold_lessons.json',
  })),
  ...(Array.isArray(scoldNt) ? scoldNt : []).map((l, i) => ({
    id: l.id || `nt_scold_${i}`,
    category: l.category || l.triggeredRule || 'scold_lesson_nt',
    text: typeof l === 'string' ? l : (l.userScold || l.text || l.lesson || l.rule || l.summary || JSON.stringify(l).slice(0, 240)),
    severity: l.severity || 'high',
    source: 'newtype/scold_lessons.json',
  })),
  ...(Array.isArray(learnedDsh) ? learnedDsh : []).map((l, i) => ({
    id: l.id || `dsh_learned_${i}`,
    category: 'learned_rule',
    text: typeof l === 'string' ? l : (l.newRule || l.thinkingShift || l.text || l.rule || l.summary || JSON.stringify(l).slice(0, 240)),
    severity: 'medium',
    source: 'DSH/learned_lessons.json',
  })),
];

const impRes = await post('/api/memory/import', {
  projectId: PROJECT_ID,
  experiences: normExp,
  lessons: normLessons,
});

// Also seed a real curated StatePackage 'self_review' linking our real root causes!
const sw = await post('/api/self/state-space/switch', { projectId: PROJECT_ID, stateId: 'self_review' });
await post('/api/self/state-space/update', {
  projectId: PROJECT_ID,
  handle: { stateId: sw.stateId, epoch: sw.epoch },
  factPatch: { role: 'anti_goodhart_self_audit', loadedFrom: 'DSH+newtype', tabooCount: taboos.length },
  learnedEntry: { rule: '交付前必查：所有窗口真实点击、四段论2必须直指本轮真BUG与省略前提、零自证零空话', at: Date.now() },
  loopEntry: { steps: ['落黑板', '查根因与代码', '先红后绿', 'CUA+Edge真点', '反Goodhart复盘', '推送'], outcome: 'ok' },
});

console.log(JSON.stringify({
  projectId: PROJECT_ID,
  personaName: personaRes.persona.name,
  imported: impRes,
  sourceCounts: {
    rawTaboos: taboos.length,
    rawPreferences: preferences.length,
    expArr: expArr.length,
    scoldDsh: scoldDsh.length,
    scoldNt: scoldNt.length,
    learnedDsh: learnedDsh.length,
  },
}, null, 2));
