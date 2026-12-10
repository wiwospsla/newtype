// tests/universal_behavior_autogrowth.test.mjs — 通用现实行为编排与自生长（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createUniversalBehaviorComposer, decomposeBehaviorNeeds, BRICKS } from '../cage-app/universal_behavior_composer.mjs';
import { createArtifactStore } from '../cage-app/artifact_store.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(path.join(root, p))).digest('hex');
const call = (port, method, p, body) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, (res) => {
    const c = []; res.on('data', (x) => c.push(x));
    res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString('utf8') }));
  });
  req.on('error', reject); if (data) req.write(data); req.end();
});
const mk = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'behavior-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const artifactStore = createArtifactStore(dir);
  return { dir, artifactStore, composer: createUniversalBehaviorComposer({ rootDir: root, dataDir: dir, artifactStore }) };
};
const ids = (r) => [...r.recruitedBricks].sort();
const allReal = (r) => r.recruitedResults.every((x) => x.ok === true && x.summary && x.output !== undefined && x.module);

test('0 注册表恰为 9 块，分解器按语义/显式/未知能力工作', () => {
  assert.equal(BRICKS.length, 9);
  assert.ok(BRICKS.every((b) => b.id && b.label && b.provides.length && b.module && typeof b.run === 'function'));
  assert.deepEqual(decomposeBehaviorNeeds('今天要吃饭喝水').capabilities, ['homeostasis', 'commonsense', 'memory_lookup']);
  assert.deepEqual(decomposeBehaviorNeeds('随便', ['quantum_cryo_calibration']).capabilities, ['quantum_cryo_calibration']);
});

test('① 吃饭喝水：稳态 + 常识 + 记忆全部真实执行', (t) => {
  const { composer } = mk(t);
  const r = composer.composeAndRun({ behavior: '我要吃饭喝水', context: { actual: ['rest'] } });
  assert.deepEqual(ids(r), ['commonsense_implicature', 'homeostasis_reconcile', 'memory_recall']);
  assert.ok(allReal(r)); assert.equal(r.ok, true); assert.deepEqual(r.gaps, []);
  const h = r.recruitedResults.find((x) => x.brickId === 'homeostasis_reconcile');
  assert.deepEqual(h.output.missingIds.sort(), ['hydration', 'nutrition']);
});

test('② 厨师设计菜谱：创意 + 常识 + 守门 + 记忆', (t) => {
  const { composer } = mk(t);
  const r = composer.composeAndRun({ behavior: '厨师研发一道新菜谱', context: { hardRedlines: ['花生'], blockedBy: ['固定食材', '花生'], assumptions: ['固定食材', '花生'] } });
  assert.deepEqual(ids(r), ['commonsense_implicature', 'creative_synthesis', 'memory_recall', 'safety_guard']);
  assert.ok(allReal(r));
  const c = r.recruitedResults.find((x) => x.brickId === 'creative_synthesis').output;
  assert.equal(c.redlinesIntact, true); assert.ok(c.locked.includes('花生')); assert.ok(c.recruits.length >= 1);
});

test('③ 医生开方：角色隔离 + 守门 + 签章回执 + 常识', (t) => {
  const { composer } = mk(t);
  const r = composer.composeAndRun({ behavior: '医生为患者开具处方', context: { dosage: { value: 500, max: 1000 } } });
  for (const id of ['multi_subject_boundary', 'safety_guard', 'verified_receipt', 'commonsense_implicature']) assert.ok(r.recruitedBricks.includes(id), id);
  assert.ok(allReal(r));
  assert.equal(r.recruitedBricks.at(-1), 'verified_receipt', '签章最后执行');
  assert.equal(r.receipt.status, 'GREEN'); assert.match(r.receipt.claimHash, /^sha256:[0-9a-f]{64}$/);
  const over = composer.composeAndRun({ behavior: '医生为患者开具处方', context: { dosage: { value: 5000, max: 1000 } } });
  assert.equal(over.recruitedResults.find((x) => x.brickId === 'safety_guard').ok, false, '超剂量被守门拦下');
  assert.equal(over.ok, false);
});

test('④ 未知新行为：空缺自生长并持久化，二次命中复用不再生长', (t) => {
  const { composer, artifactStore, dir } = mk(t);
  const a = composer.composeAndRun({ behavior: '调整太阳帆', requiredCapabilities: ['solar_sail_trim'] });
  assert.deepEqual(a.gaps, ['solar_sail_trim']);
  assert.equal(a.autogrownSkills.length, 1);
  const s = a.autogrownSkills[0];
  assert.equal(s.persisted, true); assert.ok(['PROVISIONAL_PROBATION', 'PROMOTED'].includes(s.promotion.verdict));
  assert.deepEqual(s.covers, ['solar_sail_trim']); assert.equal(s.verification.ok, true);
  assert.deepEqual(a.remainingGaps, []); assert.equal(a.ok, true);
  const saved = artifactStore.listArtifacts({ kind: 'workflow_preset', q: 'autogrown_skill' });
  assert.equal(saved.total, 1); assert.ok(saved.items[0].tags.includes('autogrown_skill'));

  // 全新实例（模拟重启）从 artifactStore 恢复
  const again = createUniversalBehaviorComposer({ rootDir: root, dataDir: dir, artifactStore });
  const b = again.composeAndRun({ behavior: '再次调整太阳帆', requiredCapabilities: ['solar_sail_trim'] });
  assert.deepEqual(b.reusedGrownSkills, [s.skillId]);
  assert.equal(b.autogrownSkills.length, 0); assert.deepEqual(b.gaps, []); assert.ok(allReal(b));
  assert.equal(artifactStore.listArtifacts({ kind: 'workflow_preset', q: 'autogrown_skill' }).total, 1);
  assert.equal(again.listSkills().grown.length, 1);

  const off = again.composeAndRun({ behavior: 'x', requiredCapabilities: ['never_seen_cap'], allowAutogrow: false });
  assert.deepEqual(off.remainingGaps, ['never_seen_cap']); assert.equal(off.autogrownSkills.length, 0); assert.equal(off.ok, false);
  assert.equal(off.regime, 'EXPLORE');
});

test('④b 失败吸收：错题进入记忆，下次记忆积木命中', (t) => {
  const { composer } = mk(t);
  const f = composer.composeAndRun({ behavior: '排雷上线部署', context: { failure: { lieOrMistake: '部署前没备份', forbiddenPattern: '直接覆盖', howToSucceed: '先备份再部署' } } });
  assert.ok(f.recruitedBricks.includes('failure_learning'));
  assert.ok(f.recruitedResults.find((x) => x.brickId === 'failure_learning').output.absorbedExperienceId);
  const m = composer.composeAndRun({ behavior: '排雷上线部署' });
  assert.equal(m.recruitedResults.find((x) => x.brickId === 'memory_recall').output.found, true);
});

test('⑤ 0 孤岛铁证 + 真网关两端点 + world_facade 哈希未变', async (t) => {
  const before = sha('core/world_facade.mjs');
  const coreFiles = fs.readdirSync(path.join(root, 'core')).filter((f) => f.endsWith('.mjs'));
  assert.ok(coreFiles.length >= 79, `core 模块数 ${coreFiles.length} 不得少于 79`);
  const srcs = [];
  for (const d of ['cage-app', 'tools']) for (const f of fs.readdirSync(path.join(root, d)).filter((x) => x.endsWith('.mjs'))) srcs.push(fs.readFileSync(path.join(root, d, f), 'utf8'));
  srcs.push(fs.readFileSync(path.join(root, 'core/world_facade.mjs'), 'utf8'));
  const orphans = coreFiles.filter((f) => !srcs.some((s) => s.includes(`/${f}'`) || s.includes(`/${f}"`)));
  assert.deepEqual(orphans, [], `零生产调用轻核：${orphans.join(',')}`);
  for (const m of ['guard', 'memory', 'forced_learning', 'verified_seal']) assert.ok(fs.readFileSync(path.join(root, 'cage-app/universal_behavior_composer.mjs'), 'utf8').includes(`../core/${m}.mjs`));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'behavior-gw-'));
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start();
  console.log = log;
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  const c = await call(port, 'POST', '/api/behavior/compose', { behavior: '医生开方', requiredCapabilities: [] });
  assert.equal(c.status, 200, c.text.slice(0, 300));
  const cj = JSON.parse(c.text); assert.equal(cj.ok, true); assert.equal(cj.receipt.status, 'GREEN');
  const g = await call(port, 'POST', '/api/behavior/compose', { behavior: '太阳帆', requiredCapabilities: ['solar_sail_trim'] });
  assert.equal(JSON.parse(g.text).autogrownSkills.length, 1);
  const s = await call(port, 'GET', '/api/behavior/skills');
  assert.equal(s.status, 200, s.text.slice(0, 300));
  const sj = JSON.parse(s.text);
  assert.equal(sj.builtin.length, 9); assert.equal(sj.grown.length, 1);
  assert.ok(sj.coreCoverage.totalCoreModules >= 79); assert.equal(sj.coreCoverage.zeroProdCallers, 0);
  assert.equal(sha('core/world_facade.mjs'), before);
});

test('⑥ 红线：零依赖、切行写法、无吞异常', () => {
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).dependencies, {});
  const src = fs.readFileSync(path.join(root, 'cage-app/universal_behavior_composer.mjs'), 'utf8');
  assert.ok(!/split\(['"]\\n['"]\)/.test(src)); assert.ok(!/mtimeMs/.test(src));
  assert.ok(!/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(src));
});
