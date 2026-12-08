import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runGlassBoxStep } from '../src/glassbox.mjs';
import { applyPenalty } from '../src/penalty_breaker.mjs';

test('玻璃盒拍平框架：缺3栏卡拦、标[已实测]没证据拦、PROBATION降级剥夺写权限、机器直出真实exitCode', (t) => {
  const sb = fs.mkdtempSync(path.join(os.tmpdir(), 'glassbox-'));
  t.after(() => fs.rmSync(sb, { recursive: true, force: true }));

  fs.mkdirSync(path.join(sb, 'data'), { recursive: true });
  const board = path.join(sb, '黑板.md');
  fs.writeFileSync(board, '# 黑板\n- 真凭实据原文\n', 'utf8');

  // 1. 不交 3 栏动作卡（想黑箱瞎干） -> 拦死
  assert.throws(
    () => runGlassBoxStep(sb, { actionCard: { basis: '我猜的' } }),
    /拒绝黑箱思考/
  );

  // 2. 标了 [已实测] 但没给文件+原文证据 -> 拦死
  assert.throws(
    () =>
      runGlassBoxStep(sb, {
        actionCard: { basis: '读了黑板', risk: '可能漏项', stopIf: '找不到原文就停' },
        replySegments: [{ tag: '已实测', text: '全修好了' }],
        claims: [],
      }),
    /防假实测/
  );

  // 3. 降级到 PROBATION 后：直接调 write 工具不带异构审校 -> 直接剥权拦截并再扣分
  applyPenalty(sb, { violationClass: 'BULLSHIT', fingerprint: 'p1', reason: '1', cost: 30 }); // 70 -> PROBATION
  assert.throws(
    () =>
      runGlassBoxStep(sb, {
        toolName: 'write',
        actionCard: { basis: '读了黑板', risk: '改错文件', stopIf: '报错就停' },
      }),
    /权限环剥权拦截 \(PROBATION/
  );

  // 4. 带上异构审校员放行 + 真实证据 + 机器直出结果 -> 放行并吐出不可篡改的机器事实
  const ok = runGlassBoxStep(sb, {
    toolName: 'write',
    reviewerApprove: () => true,
    actionCard: { basis: '读了黑板.md', risk: '覆盖原文', stopIf: '泡桥不是GREEN就停' },
    claims: [{ claim: '黑板里有真凭实据', evidenceFile: board, evidenceQuote: '真凭实据原文' }],
    replySegments: [
      { tag: '已实测', text: '黑板原文核验命中' },
      { tag: '仅推断', text: '预计后续不会再漏' },
    ],
    execCommand: { cmd: 'node', args: ['-e', 'console.log("REAL_EXIT_0")'] },
  });

  assert.equal(ok.ok, true);
  assert.equal(ok.machineFact.exitCode, 0);
  assert.match(ok.machineFact.rawTail, /REAL_EXIT_0/);
  assert.equal(ok.verifiedClaims.length, 1);
});
