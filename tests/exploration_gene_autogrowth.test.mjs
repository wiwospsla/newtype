// tests/exploration_gene_autogrowth.test.mjs — 探索基因 × 三态人格 × 自生长（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { REGIMES, selectBehavioralRegime, pickExploratoryAction, evaluateOrganPromotion, runExplorationStep } from '../core/exploration_gene.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const call = (port, method, p, body) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, (res) => {
    const c = []; res.on('data', (x) => c.push(x));
    res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString('utf8') }));
  });
  req.on('error', reject); if (data) req.write(data); req.end();
});

test('① 三态良基切换', () => {
  assert.deepEqual([...REGIMES], ['REPAIR', 'EXPLORE', 'COMPLETE', 'CONVERGED']);
  assert.equal(selectBehavioralRegime({ q: 2, gaps: ['a'], D: 0.9 }).regime, 'REPAIR');
  assert.equal(selectBehavioralRegime({ q: 1, D: 0 }).regime, 'REPAIR');
  assert.equal(selectBehavioralRegime({ q: 0, gaps: ['a'], D: 0.01 }).regime, 'EXPLORE', '有空缺即使 D 很小也不许 COMPLETE');
  assert.equal(selectBehavioralRegime({ q: 0, gaps: [], D: 0.5 }).regime, 'COMPLETE');
  assert.equal(selectBehavioralRegime({ q: 0, gaps: [], D: 0.02 }).regime, 'CONVERGED');
  assert.equal(selectBehavioralRegime({}).regime, 'CONVERGED');
  assert.deepEqual(selectBehavioralRegime({ q: 0, gaps: ['a', 'b'], D: 0.3 }).V, { q: 0, gapCount: 2, D: 0.3 });
});

test('② 反贪婪字典序与 BLOCKED_NEED_NEW_ACTION', () => {
  const gaps = ['g1', 'g2', 'g3'];
  const r = pickExploratoryAction({
    gaps, triedIds: ['old'],
    candidates: [
      { id: 'zero', cover: ['x'], delta: 0.99 },
      { id: 'old', cover: ['g1', 'g2', 'g3'], delta: 0.5 },
      { id: 'fresh1', cover: ['g1'], delta: 0.1 },
      { id: 'fresh2', cover: ['g1', 'g2'], delta: 0.05 },
    ],
  });
  assert.equal(r.status, 'OK'); assert.equal(r.action.id, 'fresh2', '未试过且覆盖多者胜出，零覆盖高 delta 被淘汰');
  const tie = pickExploratoryAction({ gaps: ['g1'], candidates: [{ id: 'a', cover: ['g1'], delta: 0.1 }, { id: 'b', cover: ['g1'], delta: 0.3 }] });
  assert.equal(tie.action.id, 'b');
  const blocked = pickExploratoryAction({ gaps, candidates: [{ id: 'zero', cover: ['x'], delta: 0.99 }] });
  assert.equal(blocked.status, 'BLOCKED_NEED_NEW_ACTION'); assert.deepEqual(blocked.missingGaps, gaps);
  assert.ok(blocked.growDirective.includes('自生长新行为器官'));
  assert.equal(pickExploratoryAction({ gaps, candidates: [] }).status, 'BLOCKED_NEED_NEW_ACTION');
  const step = runExplorationStep({ q: 0, gaps, D: 0.01, candidates: [] });
  assert.equal(step.regime, 'EXPLORE'); assert.equal(step.status, 'BLOCKED_NEED_NEW_ACTION'); assert.ok(step.growDirective);
  assert.deepEqual(step.V, { q: 0, gapCount: 3, D: 0.01 });
});

test('③ 精确二项晋升门禁', () => {
  const a = evaluateOrganPromotion({ m: 3, s: 3, f: 0 });
  assert.equal(a.verdict, 'PROVISIONAL_PROBATION'); assert.equal(a.smallSampleWarning, true);
  assert.ok(Math.abs(a.pSuccessTail - 0.512) < 1e-6);
  const b = evaluateOrganPromotion({ m: 30, s: 30, f: 0 });
  assert.equal(b.verdict, 'PROMOTED'); assert.ok(Math.max(b.pSuccessTail, b.pSideTail) <= 0.05);
  assert.equal(evaluateOrganPromotion({ m: 3, s: 3, f: 1 }).verdict, 'REJECTED');
  assert.equal(evaluateOrganPromotion({ m: 10, s: 5, f: 0 }).verdict, 'REJECTED');
  assert.equal(evaluateOrganPromotion({ m: 0 }).verdict, 'REJECTED');
});

test('④ 真网关：grow / status / active-probe 透出 explorationGene；红线', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'explore-gene-'));
  const facade = path.join(root, 'core', 'world_facade.mjs');
  const hash = () => crypto.createHash('sha256').update(fs.readFileSync(facade)).digest('hex');
  const before = hash();
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start();
  console.log = log;
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  const g = await call(port, 'POST', '/api/exploration/grow', { q: 0, gaps: ['g1'], D: 0.01, candidates: [{ id: 'x', cover: ['g1'], delta: 0.1 }], triedIds: [], organStats: { m: 30, s: 30, f: 0 } });
  assert.equal(g.status, 200, g.text.slice(0, 300));
  const gj = JSON.parse(g.text);
  assert.equal(gj.explorationGene.regime, 'EXPLORE'); assert.equal(gj.explorationGene.recommendedAction.id, 'x');
  assert.equal(gj.organPromotion.verdict, 'PROMOTED');

  const pr = await call(port, 'POST', '/api/cockpit/active-probe', { purpose: '探索基因', desiredEntities: ['ghost_entity'], actualEntities: [] });
  assert.equal(pr.status, 200, pr.text.slice(0, 300));
  const pj = JSON.parse(pr.text);
  assert.ok(REGIMES.includes(pj.explorationGene.regime)); assert.ok(pj.explorationGene.V);
  assert.ok(pj.explorationGene.gaps.includes('entity:ghost_entity'));

  const st = await call(port, 'GET', '/api/exploration/status');
  assert.equal(st.status, 200);
  const sj = JSON.parse(st.text);
  assert.equal(sj.explorationGene.regime, pj.explorationGene.regime);
  assert.equal(Object.values(sj.regimeDistribution).reduce((x, y) => x + y, 0), 1);

  const text = read('core/exploration_gene.mjs');
  assert.ok(text.split(/\r?\n/).length <= 180);
  assert.ok(!/^\s*import\s[^;]*from\s+['"]\.\.?\//m.test(text) && !/import\(\s*['"]\.\.?\//.test(text));
  assert.ok(!/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(text));
  assert.deepEqual(JSON.parse(read('package.json')).dependencies ?? {}, {});
  assert.equal(hash(), before, 'world_facade.mjs 不许动');
});
