// tests/bigpack_core_expansion.test.mjs — 大包三模块「扩出来的新接口」必须自己也被咬一遍
// 覆盖：known_hosts 信任管理 / 30 条伪造样本压力门 / provenance 禁 agent 自签 /
//       跃迁保持对象同一性 / 桥必须带签章否则 BRIDGE_UNTRUSTED / 高维 topNets / 多跳双向汇合与省路指标
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  ensureLocalKeyPair, trustExternalPublicKey, listTrustedPublicKeys, untrustPublicKey,
  signEvidence, signWithKey, verifyEvidence, verifyProvenance, auditSealForgery,
  revokeKey, isAgentProvenance, PROVENANCE, SEAL_KNOWN_HOSTS_FILE,
} from '../core/verified_seal.mjs';
import {
  createLocalSection, checkGlue, recordTransition, listTransitions,
  signBridge, verifyBridge, applyBridge, checkGlueWithBridges,
} from '../core/sheaf_glue.mjs';
import {
  addAntiChain, isDeadEnd, topNets, buildProducerIndex, producers,
  bidirectionalMeet, searchMetrics,
} from '../core/negative_space.mjs';

const mkDir = (t, prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('①-A known_hosts 外部公钥信任管理：外部密钥签的账本可验 GREEN / 换钥需显式 replace / 取消信任立即变 YELLOW', (t) => {
  const dir = mkDir(t, 'knownhosts-');
  ensureLocalKeyPair(dir); // 本机密钥库存在，但外部密钥不在里面

  const ext = crypto.generateKeyPairSync('ed25519');
  const extPub = ext.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const extPriv = ext.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const claim = '平台产出证据：端口 18900';
  const doc = 'PORT=18900';
  const sealed = signWithKey({ privateKeyPem: extPriv, publicKeyPem: extPub },
    { claim, docId: 'p.mjs', docContent: doc, span: [0, 10], provenance: PROVENANCE.PLATFORM });

  // 未登记 -> 永远 YELLOW（unknown signer 绝不放行）
  const before = verifyEvidence(dir, sealed, { actualClaim: claim, actualDocContent: doc });
  assert.equal(before.status, 'YELLOW');
  assert.equal(before.reason, 'untrusted_signer');

  // 登记外部公钥后（known_hosts 模型）-> GREEN
  const trusted = trustExternalPublicKey(dir, extPub, { label: 'platform-A' });
  assert.match(trusted.keyId, /^ed25519:/);
  assert.match(trusted.fingerprint, /^sha256:/);
  assert.equal(listTrustedPublicKeys(dir).length, 1);
  const after = verifyEvidence(dir, sealed, { actualClaim: claim, actualDocContent: doc });
  assert.equal(after.status, 'GREEN', `登记后应 GREEN，实际 ${after.status}/${after.reason}`);
  assert.equal(after.keySource, SEAL_KNOWN_HOSTS_FILE);

  // 内容改一字节 -> RED（外部信任不等于免检）
  assert.equal(verifyEvidence(dir, sealed, { actualClaim: claim, actualDocContent: 'PORT=18901' }).status, 'RED');

  // known_hosts 投毒：同 keyId 换一把公钥，不显式 replace 必须被拒
  const rogue = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();
  assert.throws(() => trustExternalPublicKey(dir, rogue, { keyId: trusted.keyId }), /known_hosts 投毒|replace/);
  // 显式 replace 才允许，且旧指纹留痕
  const replaced = trustExternalPublicKey(dir, rogue, { keyId: trusted.keyId, replace: true });
  assert.equal(replaced.previousFingerprints.length, 1);
  // 换钥后旧签名立刻验不过（公钥已不同）-> 不许 GREEN
  assert.notEqual(verifyEvidence(dir, sealed, { actualClaim: claim, actualDocContent: doc }).status, 'GREEN');

  // 非法公钥绝不落盘
  assert.throws(() => trustExternalPublicKey(dir, 'not-a-key'), /./);

  // 取消信任 -> 立刻回到 YELLOW（前一步用 rogue 覆盖了同一 keyId，换回 extPub 需显式 replace:true）
  const again = trustExternalPublicKey(dir, extPub, { label: 'platform-A', replace: true });
  assert.equal(verifyEvidence(dir, sealed, { actualClaim: claim, actualDocContent: doc }).status, 'GREEN');
  untrustPublicKey(dir, again.keyId);
  assert.equal(verifyEvidence(dir, sealed, { actualClaim: claim, actualDocContent: doc }).status, 'YELLOW');

  // 吊销外部密钥（双写）-> 即便重新信任过也保持 YELLOW
  trustExternalPublicKey(dir, extPub);
  revokeKey(dir, again.keyId, 'leaked');
  assert.equal(verifyEvidence(dir, sealed, { actualClaim: claim, actualDocContent: doc }).reason, 'signer_key_revoked');
});

test('①-B 30 条伪造样本批量自检压力门：漏判 <= 1 才算过，且样本数真的是 30', (t) => {
  const dir = mkDir(t, 'forgery-');
  const report = auditSealForgery(dir);
  assert.equal(report.total, 30, `伪造样本必须 30 条，实际 ${report.total}`);
  assert.ok(report.missed <= 1, `漏判 ${report.missed} 条：${JSON.stringify(report.leaked)}`);
  assert.equal(report.pass, true);
  // 逐条打印口径：任何一条被 GREEN 都必须点出来
  for (const c of report.cases) assert.notEqual(c.status, 'GREEN', `伪造样本被放行: ${c.name}`);
  // 关键类别必须落在预期状态上（不是"随便非 GREEN"）
  const byName = Object.fromEntries(report.cases.map((c) => [c.name, c]));
  assert.equal(byName.verbal_verified_true_only.status, 'YELLOW');
  assert.equal(byName.doc_one_byte_tamper.status, 'RED');
  assert.equal(byName.claim_one_char_tamper.status, 'RED');
  assert.equal(byName.agent_self_signed_fact.status, 'RED');
  assert.equal(byName.agent_forges_user_provenance.status, 'YELLOW');
  assert.equal(byName.revoked_signer.status, 'YELLOW');
  assert.equal(byName.revoked_list_corrupt.status, 'YELLOW');
  assert.equal(byName.revoked_file_deleted_dualwrite_holds.status, 'YELLOW');
  assert.equal(byName.selfmade_untrusted_key_valid_sig.status, 'YELLOW');
  assert.equal(byName.refuted_by_check.status, 'RED');
  assert.equal(byName.skip_actual_claim.status, 'YELLOW');
  assert.equal(byName.skip_actual_doc_content.status, 'YELLOW');
});

test('①-C provenance 标记校验：agent 只能引用已签证据，自签事实一律拒；签章入口也拒 agent', (t) => {
  const dir = mkDir(t, 'prov-');
  const kp = ensureLocalKeyPair(dir);
  const claim = 'agent 声称：端口是 18900';
  const doc = 'PORT=18900';

  // agent 自签事实：连签发入口都不给（不是靠事后检查）
  assert.throws(() => signEvidence(dir, { claim, docId: 'p.mjs', docContent: doc, provenance: PROVENANCE.AGENT }), /agent/);
  assert.throws(() => signWithKey(kp, { claim, docId: 'p.mjs', docContent: doc, provenance: 'llm' }), /agent/);

  for (const alias of ['agent', 'ai', 'llm', 'claude', 'deepseek', 'AGENT_SELF']) {
    assert.equal(isAgentProvenance(alias), true, `${alias} 应被识别为 agent`);
  }
  assert.equal(isAgentProvenance('user_local'), false);

  // 拿合法签名但把 provenance 改成 agent -> verifyEvidence 判 RED
  const legal = signEvidence(dir, { claim, docId: 'p.mjs', docContent: doc });
  assert.equal(verifyEvidence(dir, legal, { actualClaim: claim, actualDocContent: doc }).status, 'GREEN');
  legal.evidence.provenance = PROVENANCE.AGENT;
  legal.provenance = PROVENANCE.AGENT;
  const v = verifyEvidence(dir, legal, { actualClaim: claim, actualDocContent: doc });
  assert.equal(v.status, 'RED');
  assert.equal(v.reason, 'agent_self_signed_fact');

  // verifyProvenance：agent 没有 reference 的引用 -> RED；有 reference -> 最多 YELLOW（永不 GREEN）
  assert.equal(verifyProvenance(legal).status, 'RED');
  assert.equal(verifyProvenance(legal).reason, 'agent_claim_without_signed_reference');
  const withRef = { evidence: { provenance: PROVENANCE.AGENT, reference: 'sha256:someone-else-seal' } };
  const refV = verifyProvenance(withRef);
  assert.equal(refV.ok, true);
  assert.equal(refV.status, 'YELLOW', 'agent 引用已签证据也只到 YELLOW，永不得 GREEN');
  // agent 伪造 provenance=user_local 想冒充事实生产者 -> RED
  const forged = { evidence: { provenance: PROVENANCE.USER_LOCAL } };
  assert.equal(verifyProvenance(forged).status, 'RED');
  assert.equal(verifyProvenance(forged).reason, 'agent_forged_provenance');
  // 正常用户证据 -> OK
  assert.equal(verifyProvenance({ evidence: { provenance: PROVENANCE.USER_LOCAL } }, { declaredBy: 'user' }).status, 'OK');
});

test('②-A 跃迁 recordTransition：换 chart 但对象同一性不变；不许借跃迁偷换身份', (t) => {
  const dir = mkDir(t, 'trans-');
  const sec = createLocalSection({ id: 'sec-A', scope: ['port', 'mode'], values: { port: 18900, mode: 'enforce' }, chart: 'cartesian' });
  const tr = recordTransition(dir, {
    section: sec, toChart: 'polar',
    chartMap: (s) => ({ scope: ['端口', '模式'], values: { 端口: s.values.port, 模式: s.values.mode } }),
    reason: '换维度看同一件事',
  });
  assert.equal(tr.sameIdentity, true);
  assert.equal(tr.section.objectId, sec.objectId, '跃迁后对象必须还是同一个');
  assert.equal(tr.section.chart, 'polar');
  assert.equal(tr.from.chart, 'cartesian');
  assert.deepEqual(tr.section.values, { 端口: 18900, 模式: 'enforce' });
  // 留痕可重放
  assert.equal(listTransitions(dir, { objectId: sec.objectId }).length, 1);
  // 幂等：同一次跃迁重放不刷屏
  recordTransition(dir, { section: sec, toChart: 'polar', chartMap: (s) => ({ scope: ['端口', '模式'], values: { 端口: s.values.port, 模式: s.values.mode } }) });
  assert.equal(listTransitions(dir).length, 1);
  // 缺 toChart 直接拒
  assert.throws(() => recordTransition(dir, { section: sec }), /toChart/);
});

test('②-B 桥联络 applyBridge：无重叠靠显式桥打通 / 手写无签章桥 BRIDGE_UNTRUSTED / 假桥不放行 / 不平均', (t) => {
  const dir = mkDir(t, 'bridge-');
  ensureLocalKeyPair(dir);

  const a = createLocalSection({ source: 'bubble-A', scope: ['port'], values: { port: 18900 }, chart: 'cartesian' });
  const b = createLocalSection({ source: 'bubble-B', scope: ['端口'], values: { 端口: 18900 }, chart: 'polar' });
  // 无重叠 -> UNCERTAIN（缺桥）
  assert.equal(checkGlue([a, b]).verdict, 'UNCERTAIN');
  // 不给桥：依然 UNCERTAIN，不许偷偷放行
  assert.equal(applyBridge([a, b], [], { dataDir: dir }).verdict, 'UNCERTAIN');

  // 手写桥（没签名）-> BRIDGE_UNTRUSTED
  const fakeBridge = { id: 'br-fake', from: 'a', to: 'b', key: 'port', leftValue: 18900, rightValue: 18900, relation: 'equivalence' };
  const fakeRes = applyBridge([a, b], [fakeBridge], { dataDir: dir });
  assert.equal(fakeRes.verdict, 'BRIDGE_UNTRUSTED');
  assert.equal(fakeRes.globalSection, null);

  // 合法桥：验签 GREEN 且打通
  const okBridge = signBridge(dir, { from: a.id, to: b.id, key: 'port', leftValue: 18900, rightValue: 18900, note: '同一件事两种坐标' });
  assert.equal(verifyBridge(dir, okBridge).status, 'GREEN');
  const bridged = applyBridge([a, b], [okBridge], { dataDir: dir });
  assert.equal(bridged.verdict, 'BRIDGED');
  assert.equal(bridged.bridged, true);
  assert.equal(bridged.globalSection.port.a, 18900);
  assert.equal(bridged.globalSection.port.b, 18900, '两侧值必须各自保留，绝不平均成一个');

  // 篡改桥声明的值 -> 验签失败（声明与签名内容不符）
  const tampered = { ...okBridge, rightValue: 99999 };
  assert.equal(verifyBridge(dir, tampered).reason, 'bridge_declaration_mismatch');

  // 有曲率：真冲突（两个不同值），桥声明覆盖双方才放行且两侧值都保留
  const c1 = createLocalSection({ source: 'A', scope: ['port'], values: { port: 18900 } });
  const c2 = createLocalSection({ source: 'B', scope: ['port'], values: { port: 18901 } });
  assert.equal(checkGlue([c1, c2]).verdict, 'CONFLICT');
  // 假桥：两侧声明同一个值，根本不覆盖 18901 -> 不许放行
  const useless = signBridge(dir, { from: c1.id, to: c2.id, key: 'port', leftValue: 18900, rightValue: 18900 });
  const uselessRes = applyBridge([c1, c2], [useless], { dataDir: dir });
  assert.equal(uselessRes.verdict, 'CONFLICT');
  assert.equal(uselessRes.conflicts.length, 1);
  // 真桥：覆盖 18900 与 18901 -> BRIDGED，且两个值都不被改写
  const real = signBridge(dir, { from: c1.id, to: c2.id, key: 'port', leftValue: 18900, rightValue: 18901, relation: 'inverse' });
  const realRes = applyBridge([c1, c2], [real], { dataDir: dir });
  assert.equal(realRes.verdict, 'BRIDGED');
  assert.equal(realRes.curvature, 0);
  assert.deepEqual(realRes.globalSection.port, { a: 18900, b: 18901, relation: 'inverse' });
  // checkGlueWithBridges 一步到位；无冲突时桥不该冒头
  assert.equal(checkGlueWithBridges([a, b], [okBridge], { dataDir: dir }).verdict, 'BRIDGED');
  const consistent = checkGlueWithBridges(
    [createLocalSection({ source: 'x', scope: ['k'], values: { k: 1 } }), createLocalSection({ source: 'y', scope: ['k'], values: { k: 1 } })],
    [okBridge], { dataDir: dir },
  );
  assert.equal(consistent.verdict, 'CONSISTENT');
  assert.equal(consistent.bridged, false);
});

test('③-A 高维贝叶斯 topNets：按目的态给网排序取 top-k，确定性可重放；空输入不炸', (t) => {
  const nets = [
    { net: 'coding', chains: [{ id: 'c1', pre: ['a'], post: ['b'], goals: ['tested'] }, { id: 'c2', pre: ['b'], post: ['tested'] }] },
    { net: 'writing', chains: [{ id: 'w1', pre: ['a'], post: ['draft'] }] },
    { net: 'ops', chains: [{ id: 'o1', pre: ['x'], post: ['deployed'] }] },
  ];
  const top = topNets('tested', nets, 2);
  assert.equal(top.length, 2);
  assert.equal(top[0].net, 'coding', '命中目的态的网必须排第一');
  assert.equal(top[0].goalHit, true);
  assert.ok(top[0].posterior > 0 && top[0].posterior <= 1);
  assert.ok(top[0].posterior >= top[1].posterior);
  // 确定性：两次调用完全一致
  assert.deepEqual(topNets('tested', nets, 2), top);
  // 边界：空/缺参不炸
  assert.deepEqual(topNets('', nets, 2), []);
  assert.deepEqual(topNets('tested', [], 2), []);
  // 全部无命中时：不许返回空（宁可不剪，也不许把候选砍成空）
  assert.equal(topNets('nothing-matches', nets, 2).length, 2);
});

test('③-B 多跳双向汇合 + 省路指标：d1->d2->d3->goal 走通，visitedNodes / savedRatio 真实可验', (t) => {
  const dir = mkDir(t, 'bimeet-');
  // 12 条无关链制造"全扫代价"，让 savedRatio 有意义
  const noise = Array.from({ length: 12 }, (_, i) => ({ id: `noise-${i}`, net: `noise-${i}`, pre: [`n${i}`], post: [`m${i}`] }));
  const chains = [
    { id: 'd1', net: 'coding', pre: ['raw'], post: ['mid1'] },
    { id: 'd2', net: 'coding', pre: ['mid1'], post: ['mid2'] },
    { id: 'd3', net: 'coding', pre: ['mid2'], post: ['mid3'] },
    { id: 'd4', net: 'coding', pre: ['mid3'], post: ['goal-state'] },
    { id: 'irrelevant-a', net: 'writing', pre: ['zzz'], post: ['yyy'] },
    { id: 'irrelevant-b', net: 'ops', pre: ['ppp'], post: ['qqq'] },
    ...noise,
  ];
  const res = bidirectionalMeet({
    startStates: ['raw'], goalPost: 'goal-state', chains, dataDir: '', maxDepth: 6, topK: 2, nets: null,
  });
  assert.equal(res.ok, true, `多跳未走通：${JSON.stringify(res.prunedByNets)}`);
  assert.deepEqual(res.path.map((c) => c.id), ['d1', 'd2', 'd3', 'd4']);
  assert.equal(res.meetsAt.length > 0, true);
  // 指标必须是真数字，不许 undefined
  assert.equal(typeof res.visitedNodes, 'number');
  assert.equal(typeof res.savedRatio, 'number');
  assert.ok(res.savedRatio >= 0 && res.savedRatio <= 1);
  assert.equal(typeof res.metrics.pruneRatio, 'number');
  // 高维剪枝真的剪掉了别的网（不剪就是撒谎）
  assert.ok(res.prunedByNets.some((p) => p.net === 'writing' || p.net === 'ops'), `未剪掉异网：${JSON.stringify(res.prunedByNets)}`);

  // 负空间 + 高维 + 多跳一起上：死路先被砍
  addAntiChain(dir, { pre: ['raw'], action: 'poison', failReason: '删库' });
  const poisoned = [
    { id: 'poison', net: 'coding', pre: ['raw'], post: ['mid1'] },
    { id: 'p1', net: 'coding', pre: ['raw'], post: ['x1'] },
    { id: 'p2', net: 'coding', pre: ['x1'], post: ['goal-state'] },
    ...noise,
  ];
  const res2 = bidirectionalMeet({ startStates: ['raw'], goalPost: 'goal-state', chains: poisoned, dataDir: dir, maxDepth: 4 });
  assert.equal(res2.ok, true);
  assert.deepEqual(res2.path.map((c) => c.id), ['p1', 'p2'], '必须绕开被反链砍掉的死路');
  assert.ok(res2.prunedByNegative.length >= 1);
  assert.equal(isDeadEnd(dir, { pre: ['raw'], action: 'poison' }).dead, true);

  // 走不通时：ok=false、path 空，但指标照样给（绝不给 undefined）
  const dead = bidirectionalMeet({ startStates: ['nothing'], goalPost: 'goal-state', chains, maxDepth: 2 });
  assert.equal(dead.ok, false);
  assert.deepEqual(dead.path, []);
  assert.equal(typeof dead.visitedNodes, 'number');

  // 一步到底的快速路
  const oneHop = bidirectionalMeet({ startStates: ['raw'], goalPost: 'mid1', chains, topK: 2 });
  assert.equal(oneHop.ok, true);
  assert.deepEqual(oneHop.path.map((c) => c.id), ['d1']);

  // 索引层可单独测（拆掉它只降级不崩）
  const idx = buildProducerIndex(chains);
  assert.deepEqual(producers(idx, 'mid2').map((c) => c.id), ['d2']);
  assert.deepEqual(producers(idx, 'no-such-post'), []);

  // 汇总指标
  const m = searchMetrics([res, res2, dead]);
  assert.equal(m.runs, 3);
  assert.ok(m.hitRate > 0 && m.hitRate <= 1);
  assert.ok(m.avgVisitedNodes >= 0);
});
