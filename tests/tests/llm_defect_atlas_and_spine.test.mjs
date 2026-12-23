// Tests for Unified Cognitive Spine: RSA Pragmatic Intent Decoder + Defect Atlas + Bubble + Self-Use Proxy Loop
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { diagnosePragmaticIntent, getDefectAtlasSummary } from '../runtime/llm_defect_atlas.mjs';
import { buildUnifiedEgoDirective, runUnifiedIntentProbe } from '../runtime/cognitive_spine.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-spn', secret: 'cognitive-spine-secret-0123456789abc', scopes: ['read', 'write'] };

test('SPINE-1 separates venting/root-cause from literal commands and exposes honest 7-defect atlas', () => {
  const atlas = getDefectAtlasSummary();
  assert.equal(atlas.ok, true);
  assert.equal(atlas.total, 7);
  assert.equal(atlas.rootCauses.length, 4);
  assert.ok(atlas.entries.some((e) => e.theory.includes('RSA')));
  assert.ok(atlas.entries.some((e) => e.theory.includes('Pearl')));
  assert.ok(atlas.entries.some((e) => e.theory.includes('AGM')));

  const vent = diagnosePragmaticIntent('唉，那些只是牢骚，本质想让你找出根因，别只顾着瞎写代码');
  assert.equal(vent.ok, true);
  assert.equal(vent.primaryAct.id, 'vent_for_root_cause');
  assert.ok(vent.antiLiteralWarning.includes('严禁把比喻或牢骚字面当成字面命令'));

  const build = diagnosePragmaticIntent('滚去做，实现这个新模块并跑通测试推送');
  assert.equal(build.ok, true);
  assert.equal(build.primaryAct.id, 'execute_build');

  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-spn-u-'));
  try {
    const dir = buildUnifiedEgoDirective({
      dataDir: d,
      repoRoot: ROOT,
      pid: 'spine-p',
      rootGoal: '反过早闭合',
      taboos: ['不准砍旧功能'],
      latestUtterance: '唉，发牢骚只是想让你找根因，别敷衍',
    });
    assert.ok(dir.includes('自我空间场'));
    assert.ok(dir.includes('语用判定='));
    assert.ok(dir.includes('警惕拓扑洞='));
    const probe = runUnifiedIntentProbe({
      text: '别敷衍，听不懂人话怎么根治',
      dataDir: d,
      repoRoot: ROOT,
      pid: 'spine-p',
    });
    assert.equal(probe.ok, true);
    assert.equal(probe.schema, 'newtype.cognitive_spine_probe.v1');
    assert.ok(probe.intent.ok && probe.bubble.ok);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('SPINE-2 HTTP /api/ego/defect-atlas, /api/ego/intent-probe & /v1 proxy self-use directive integration', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-spn-http-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  const { port } = await srv.start(0);
  try {
    const base = `http://127.0.0.1:${port}`;
    const atlas = await (await fetch(`${base}/api/ego/defect-atlas`)).json();
    assert.equal(atlas.ok, true);
    assert.equal(atlas.total, 7);

    const probe = await (await fetch(`${base}/api/ego/intent-probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'spn-p', text: '那些只是牢骚，告诉我怎么判断意图' }),
    })).json();
    assert.equal(probe.ok, true);
    assert.ok(probe.intent.primaryAct.id);
    assert.ok(probe.bubble.voids.length >= 1);

    const bubble = await (await fetch(`${base}/api/ego/bubble`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'spn-p', text: '因为黑盒偷懒，所以必须建立负反馈门禁' }),
    })).json();
    assert.equal(bubble.ok, true);
    assert.ok(bubble.intent && bubble.intent.primaryAct);

    const field = await (await fetch(`${base}/api/ego/field?projectId=spn-p`)).json();
    assert.equal(field.defectAtlasCounts.total, 7);

    await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-nt-project': 'spn-live', 'x-nt-ego': '1' },
      body: JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'hi' }] }),
    }).catch(() => {});
    const after = await (await fetch(`${base}/api/ego/field?projectId=spn-live`)).json();
    assert.ok((after.config?.injectCount || 0) >= 1);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
