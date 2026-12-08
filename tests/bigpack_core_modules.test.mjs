import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureLocalKeyPair, rotateLocalKeyPair, revokeKey, signEvidence, verifyEvidence } from '../core/verified_seal.mjs';
import { createLocalSection, restrictSection, checkGlue, recordSection, querySectionsByScope } from '../core/sheaf_glue.mjs';
import { addAntiChain, addTaboo, isDeadEnd, bidirectionalMeet } from '../core/negative_space.mjs';
import { saveUserProfile, upsertUserLink, resolveLinksForContext } from '../core/user_links.mjs';
import { exportAgentSim, importExternalAgentToSim } from '../tools/agent_portability.mjs';

const mkDir = (t, prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('① Ed25519 verified 签章：无签章/伪造/吊销绝不得 GREEN；改1字节内容判 RED；密钥轮换后旧账本仍可验', (t) => {
  const dir = mkDir(t, 'seal-');
  const doc = 'export const PORT = 18900;';
  const claim = '默认端口是 18900';
  const signed = signEvidence(dir, { claim, docId: 'proxy.mjs', docContent: doc, span: [0, 26] });
  assert.equal(verifyEvidence(dir, signed, { actualClaim: claim, actualDocContent: doc }).status, 'GREEN');

  // 伪造口头 verified:true 无签章 -> YELLOW（绝不得 GREEN）
  assert.equal(verifyEvidence(dir, { claim_hash: 'sha256:fake', evidence: { verified: true } }).status, 'YELLOW');
  // 篡改文档 1 字节 -> RED
  assert.equal(verifyEvidence(dir, signed, { actualClaim: claim, actualDocContent: 'export const PORT = 18901;' }).status, 'RED');
  // 五查反驳 -> RED
  assert.equal(verifyEvidence(dir, signed, { actualClaim: claim, actualDocContent: doc, refuted: true }).status, 'RED');

  // 密钥轮换后，旧密钥签过的证据依然可验证为 GREEN
  const oldKeyId = ensureLocalKeyPair(dir).keyId;
  const rotated = rotateLocalKeyPair(dir);
  assert.notEqual(rotated.keyId, oldKeyId);
  assert.equal(verifyEvidence(dir, signed, { actualClaim: claim, actualDocContent: doc }).status, 'GREEN');

  // 吊销旧密钥后，旧证据降级为 YELLOW；即使删掉 seal_revoked.json 依然维持吊销（YELLOW）
  revokeKey(dir, oldKeyId, 'compromised');
  assert.equal(verifyEvidence(dir, signed, { actualClaim: claim, actualDocContent: doc }).status, 'YELLOW');
  fs.unlinkSync(path.join(dir, 'seal_revoked.json'));
  assert.equal(verifyEvidence(dir, signed, { actualClaim: claim, actualDocContent: doc }).status, 'YELLOW', '删吊销文件不能解除已吊销密钥');
  // 吊销文件损坏时 Fail-Closed 判 YELLOW
  fs.writeFileSync(path.join(dir, 'seal_revoked.json'), '{broken json', 'utf8');
  assert.equal(verifyEvidence(dir, signed, { actualClaim: claim, actualDocContent: doc }).reason, 'revoked_list_corrupt');
  // 新密钥签发后：不传 actualDocContent 或 actualClaim 不得 GREEN，篡改主张原文判 RED
  fs.unlinkSync(path.join(dir, 'seal_revoked.json'));
  const signed2 = signEvidence(dir, { claim: '新主张', docId: 'a.mjs', docContent: doc });
  assert.equal(verifyEvidence(dir, signed2, { actualDocContent: doc }).status, 'YELLOW', '不传 actualClaim 不得 GREEN');
  assert.equal(verifyEvidence(dir, signed2, { actualClaim: '新主张' }).status, 'YELLOW', '不传 actualDocContent 不得 GREEN');
  assert.equal(verifyEvidence(dir, signed2, { actualClaim: '被篡改的主张', actualDocContent: doc }).status, 'RED');
});

test('② L1 胶合层（层论 Sheaf）：重叠处一致则胶合出全局截面；重叠处冲突绝不平均直接上抛；无重叠判 UNCERTAIN', (t) => {
  const dir = mkDir(t, 'sheaf-');
  const s1 = createLocalSection({ source: 'inmate', scope: ['port', 'mode'], values: { port: 18900, mode: 'enforce' } });
  const s2 = createLocalSection({ source: 'warden', scope: ['mode', 'backup'], values: { mode: 'enforce', backup: true } });
  const ok = checkGlue([s1, s2]);
  assert.equal(ok.verdict, 'CONSISTENT');
  assert.equal(ok.curvature, 0);
  assert.deepEqual(ok.globalSection, { port: 18900, mode: 'enforce', backup: true });

  // 限制映射只投重叠片，不泄露全局态
  const restricted = restrictSection(s1, ['mode']);
  assert.deepEqual(restricted.values, { mode: 'enforce' });

  // 重叠处冲突：绝不平均，必须 CONFLICT + 上抛双方主张 + curvature > 0
  const sConflict = createLocalSection({ source: 'rogue', scope: ['mode'], values: { mode: 'shadow' } });
  const bad = checkGlue([s1, sConflict]);
  assert.equal(bad.verdict, 'CONFLICT');
  assert.equal(bad.conflicts.length, 1);
  assert.equal(bad.conflicts[0].key, 'mode');
  assert.ok(bad.curvature > 0);

  // 无重叠判 UNCERTAIN
  const sDisjoint = createLocalSection({ source: 'other', scope: ['unrelated'], values: { unrelated: 1 } });
  assert.equal(checkGlue([s1, sDisjoint]).verdict, 'UNCERTAIN');

  // 截面账本按开集查
  recordSection(dir, s1);
  assert.equal(querySectionsByScope(dir, ['port']).length, 1);
});

test('③ 负空间独立层 + 布隆 O(1) 预筛 + 双向汇合检索：砍掉已知死路反链并走通中间态汇合', (t) => {
  const dir = mkDir(t, 'neg-');
  addAntiChain(dir, { pre: ['raw_code'], action: 'bad-chain', failReason: '会删库' });
  addTaboo(dir, { pattern: 'wuying|18801', reason: '禁止付费通道' });

  assert.equal(isDeadEnd(dir, { pre: ['raw_code'], action: 'bad-chain' }).dead, true);
  assert.equal(isDeadEnd(dir, { pre: [], action: 'call-wuying-api' }).dead, true);
  assert.equal(isDeadEnd(dir, { pre: ['raw_code'], action: 'good-chain' }).dead, false);

  const chains = [
    { id: 'bad-chain', pre: ['raw_code'], post: ['tested'] },
    { id: 'step-lint', pre: ['raw_code'], post: ['linted'] },
    { id: 'step-test', pre: ['linted'], post: ['tested'] },
  ];
  const res = bidirectionalMeet({ startStates: ['raw_code'], goalPost: 'tested', chains, dataDir: dir });
  assert.equal(res.ok, true);
  assert.equal(res.prunedByNegative.length, 1);
  assert.deepEqual(res.path.map((c) => c.id), ['step-lint', 'step-test']);
});

test('④ 用户层 me/preferences + 三种链接（经验/情境/偏好）+ ⑤ Agent 携号转网 SIM 卡与搬家损耗报告', (t) => {
  const dir = mkDir(t, 'user-port-');
  saveUserProfile(dir, { me: { role: 'owner', domains: ['coding'] }, preferences: { tone: '极简直白', noSycophancy: true } });
  upsertUserLink(dir, { type: 'context', context: { task: 'debug', env: 'windows' }, chainId: 'chain-win-utf8', params: { tool: 'node' }, confirmed: 3, cost: 1 });
  const hits = resolveLinksForContext(dir, { task: 'debug', env: 'windows' });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].chainId, 'chain-win-utf8');
  assert.equal(hits[0].mergedParams.tone, '极简直白');

  // 导出 SIM 卡自动脱敏密钥
  const sim = exportAgentSim(dir, { name: 'my-agent', persona: '不许滑跪 sk-secret1234567890abcd', chainIds: ['chain-win-utf8'] });
  assert.equal(sim.persona.includes('sk-secret'), false);
  assert.match(sim.persona, /\[REDACTED_SECRET\]/);

  // Dify DSL 搬家导入 + 损耗报告
  const dify = {
    app: { name: 'Dify客服' },
    model_config: { pre_prompt: '你负责查账', model: { name: 'deepseek-chat' }, speech_to_text: { enabled: true }, agent_mode: { tools: [{ tool_name: 'query_db' }] } },
  };
  const imported = importExternalAgentToSim(dify, dir);
  assert.equal(imported.ok, true);
  assert.equal(imported.lossReport.sourceFormat, 'dify_dsl');
  assert.ok(imported.lossReport.lostFields.includes('model_config.speech_to_text'));
  assert.equal(imported.lossReport.passTarget, true);
});

// ─────────────────────────────────────────────────────────────────────────────
// ⑥ 硬反例 A：Dify 导入时 name / model / tools 里塞了真密钥，必须全部脱敏成 [REDACTED_SECRET]
//    咬住的真实缺陷：导入侧任何一处漏洗，密钥就会随 sim 卡搬到新平台、写进 data 目录。
// ─────────────────────────────────────────────────────────────────────────────
test('⑥ Dify 导入硬反例：name/model/tools 携带 sk-secret999999999999 必须全部脱敏为 [REDACTED_SECRET]，输出对象里零明文密钥', (t) => {
  const dir = mkDir(t, 'redact-dify-');
  const SECRET = 'sk-secret999999999999';
  const dify = {
    app: { name: `Dify客服-${SECRET}` }, // 故意把密钥塞进 app.name
    model_config: {
      pre_prompt: `你负责查账，上游密钥 ${SECRET}`, // persona 也要洗
      model: { name: `deepseek-chat-${SECRET}` }, // model 也要洗
      agent_mode: {
        // tools 数组里每一个候选字段都塞一次，任何一条映射路径漏洗都会被抓
        tools: [
          { tool_name: `query_db-${SECRET}` },
          { name: `send_mail-${SECRET}` },
          SECRET, // 连字符串裸值形态也覆盖
        ],
      },
    },
  };
  const imported = importExternalAgentToSim(dify, dir);
  assert.equal(imported.ok, true);
  assert.equal(imported.lossReport.sourceFormat, 'dify_dsl');

  // —— 逐字段点名断言：name / persona / model 三处必须换成 [REDACTED_SECRET]
  assert.match(imported.sim.name, /\[REDACTED_SECRET\]/, 'name 未脱敏');
  assert.match(imported.sim.persona, /\[REDACTED_SECRET\]/, 'persona(pre_prompt) 未脱敏');
  assert.match(imported.sim.model, /\[REDACTED_SECRET\]/, 'model 未脱敏');

  // —— tools -> chainIds 每一个元素都必须脱敏（这里是"漏洗"最容易发生的位置）
  assert.equal(imported.sim.chainIds.length, 3, 'tools 必须全部映射进 chainIds，不许静默丢件');
  for (const c of imported.sim.chainIds) {
    assert.match(String(c), /\[REDACTED_SECRET\]/, `chainId 未脱敏: ${c}`);
  }

  // —— 全局兜底：整张 SIM 卡序列化后一个明文密钥字节都不许剩
  const dump = JSON.stringify(imported.sim);
  assert.equal(dump.includes('sk-secret999999999999'), false, 'SIM 卡里仍残留明文密钥');
  assert.equal(dump.includes('secret999999999999'), false, 'SIM 卡里仍残留密钥主体');
  // —— 搬家损耗报告也不许泄露
  assert.equal(JSON.stringify(imported.lossReport).includes('secret999999999999'), false, 'lossReport 里残留密钥');
});

// ─────────────────────────────────────────────────────────────────────────────
// ⑦ 硬反例 B：negative_space 遇超长重复字符串禁忌不得发生 ReDoS，且必须正确拦截
//    架构约束：禁忌匹配只准走「split('|') + includes」的安全子串路径，
//    一旦有人改回 new RegExp(用户可控 pattern)，这条断言会当场超时/挂掉。
// ─────────────────────────────────────────────────────────────────────────────
test('⑦ 负空间 ReDoS 硬反例：超长重复串撞禁忌必须 O(1) 级秒回并正确拦截，绝不准回退到 RegExp 引擎', (t) => {
  const dir = mkDir(t, 'redos-neg-');
  // 故意用经典灾难回溯形状作为禁忌模式：若实现走 new RegExp，'a'.repeat(N) 会指数爆炸
  addTaboo(dir, { pattern: '(a+)+$', reason: 'ReDoS 诱饵禁忌' });
  addTaboo(dir, { pattern: 'wuying|18801', reason: '禁止付费通道' });

  const bomb = 'a'.repeat(20000); // 20k 字符超长重复串，RegExp 灾难回溯足以卡死数秒甚至更久

  // ① 计时闸：必须极快返回，且期间不允许抛出（回溯爆栈会抛 RangeError）
  const t0 = process.hrtime.bigint();
  let normal = null;
  let adversarial = null;
  assert.doesNotThrow(() => {
    normal = isDeadEnd(dir, { pre: [], action: 'read-config' }); // 正常动作：不该命中
    adversarial = isDeadEnd(dir, { pre: [], action: `call-${bomb}-end` }); // 超长串：同样不许炸
  }, '超长重复串不得抛出（抛错说明回退到了 RegExp 回溯）');
  const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;

  // ② 正确性：正常动作放行；超长串里含 'a' 但禁忌 token 是字面 '(a+)+$'，不构成命中 -> 放行，
  //    但真正含禁忌 token 的超长串必须被拦下（证明超长不影响拦截能力）
  assert.equal(normal.dead, false, '正常动作被误杀');
  assert.equal(adversarial.dead, false, '字面禁忌未出现在串中，不该误报');

  // ③ 超长串里塞进真禁忌 token：必须依然被正确拦截
  const longWithTaboo = `${'a'.repeat(20000)}-wuying-api-${'a'.repeat(20000)}`;
  const hit = isDeadEnd(dir, { pre: [], action: longWithTaboo });
  assert.equal(hit.dead, true, '超长串中的真禁忌必须被拦截，长文本不得成为绕过后门');
  assert.equal(hit.kind, 'taboo');
  assert.equal(hit.reason, '禁止付费通道');

  // ④ 秒表验收：三组调用合计必须远低于 1000ms（实测个位数毫秒，留足 CI 抖动余量）
  assert.ok(elapsedMs < 1000, `禁忌匹配疑似发生 ReDoS 回溯，耗时 ${elapsedMs.toFixed(1)}ms`);

  // ⑤ 反链路径同样不许被超长 action 拖垮：布隆 + 精确比对必须秒回
  addAntiChain(dir, { pre: ['raw_code'], action: 'bad-chain', failReason: '会删库' });
  const t1 = process.hrtime.bigint();
  const bloomHit = isDeadEnd(dir, { pre: ['raw_code'], action: 'bad-chain' });
  const bloomMiss = isDeadEnd(dir, { pre: ['raw_code'], action: bomb });
  const elapsed2 = Number(process.hrtime.bigint() - t1) / 1e6;
  assert.equal(bloomHit.dead, true, '反链命中在超长串压力下失效了');
  assert.equal(bloomHit.kind, 'anti_chain');
  assert.equal(bloomMiss.dead, false);
  assert.ok(elapsed2 < 500, `反链布隆预筛疑似被超长串拖慢，耗时 ${elapsed2.toFixed(1)}ms`);
});
