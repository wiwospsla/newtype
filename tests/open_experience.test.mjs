// tests/open_experience.test.mjs — 零外部依赖，node:test 原生跑
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createOpenExpCard,
  exportExpPack,
  renderHumanMarkdown,
  importExpPack,
} from '../core/open_experience.mjs';

test('单源(0.4) vs 三源三角验证(0.85)，thinkingAngle 和 counterExamples 不丢失', () => {
  const singleSourceCard = createOpenExpCard({
    title: '数据库连接池耗尽',
    thinkingAngle: '先问“这个资源是不是被谁一直占着没放”，而不是立刻加配额',
    scene: '高并发接口偶发超时',
    trap: '以为是数据库慢，实际是连接没 release',
    howToSucceed: '每次拿连接后用 finally 释放，加连接池监控',
    sources: ['https://example.com/post-1'],
  });

  assert.equal(singleSourceCard.sourceCount, 1);
  assert.equal(singleSourceCard.confidence, 0.4);
  assert.equal(singleSourceCard.confidenceLevel, 'UNVERIFIED');
  assert.equal(singleSourceCard.thinkingAngle, '先问“这个资源是不是被谁一直占着没放”，而不是立刻加配额');

  const triangulatedCard = createOpenExpCard({
    title: '数据库连接池耗尽',
    thinkingAngle: '先问“这个资源是不是被谁一直占着没放”，而不是立刻加配额',
    scene: '高并发接口偶发超时',
    trap: '以为是数据库慢，实际是连接没 release',
    howToSucceed: '每次拿连接后用 finally 释放，加连接池监控',
    sources: [
      'https://example.com/post-1',
      'https://example.com/post-2',
      'https://example.com/post-3',
    ],
    counterExamples: ['如果是短连接模式（每次新建连接不复用），这条经验不适用'],
  });

  assert.equal(triangulatedCard.sourceCount, 3);
  assert.equal(triangulatedCard.confidence, 0.85);
  // 存在反例时，等级标记为 DISPUTED，但原始三角验证来源数仍保留在 sourceCount 上
  assert.equal(triangulatedCard.confidenceLevel, 'DISPUTED');
  assert.equal(triangulatedCard.disputed, true);
  assert.equal(triangulatedCard.counterExamples.length, 1);
  assert.equal(
    triangulatedCard.counterExamples[0],
    '如果是短连接模式（每次新建连接不复用），这条经验不适用'
  );
  assert.equal(
    triangulatedCard.thinkingAngle,
    '先问“这个资源是不是被谁一直占着没放”，而不是立刻加配额'
  );

  // 不带反例的纯三源卡片，确认是纯 TRIANGULATED 而不是 DISPUTED
  const cleanTriangulated = createOpenExpCard({
    title: '无反例三源经验',
    thinkingAngle: '思考角度 X',
    sources: ['s1', 's2', 's3'],
  });
  assert.equal(cleanTriangulated.confidenceLevel, 'TRIANGULATED');
  assert.equal(cleanTriangulated.disputed, false);

  // 必须有出处，否则拒绝创建（不允许黑箱无出处经验）
  assert.throws(() => createOpenExpCard({ title: 'x', thinkingAngle: 'y', sources: [] }));
  // 必须有 thinkingAngle，否则拒绝创建（不能只给结论不给思考过程）
  assert.throws(() => createOpenExpCard({ title: 'x', sources: ['s1'] }));
});

test('打包->渲染大白话Markdown(含思考角度/雷区/出处/反例)->正常导入合并去重', () => {
  const card1 = createOpenExpCard({
    title: '前端请求重复提交',
    thinkingAngle: '先想“用户有没有可能在没反应的时候多点了几次”，而不是先怀疑后端幂等',
    scene: '表单提交按钮没禁用',
    trap: '只在前端加 loading，没做后端幂等，网络抖动时仍会重复下单',
    howToSucceed: '前端禁用按钮 + 后端幂等 key 双保险',
    sources: ['https://a.example.com', 'https://b.example.com'],
    counterExamples: ['纯只读的 GET 请求不需要幂等 key'],
  });

  const card2 = createOpenExpCard({
    title: '缓存雪崩',
    thinkingAngle: '先问“这些 key 是不是同一时间过期的”',
    scene: '大量 key 同时失效，数据库瞬间被打满',
    trap: '所有缓存设置了相同的固定 TTL',
    howToSucceed: 'TTL 加随机抖动，热点 key 永不过期+后台刷新',
    sources: ['https://c.example.com'],
  });

  const pack = exportExpPack([card1, card2], {
    packName: '后端常见坑三件套',
    author: 'O1',
  });

  assert.ok(pack.packHash);
  assert.equal(pack.cards.length, 2);
  assert.equal(pack.license, 'CC-BY-SA-4.0');
  assert.ok(pack.generatedAt);

  const md = renderHumanMarkdown(pack);
  assert.match(md, /思考角度/);
  assert.match(md, /怎么想这个问题/);
  assert.match(md, /容易踩的坑/);
  assert.match(md, /出处/);
  assert.match(md, /https:\/\/a\.example\.com/);
  assert.match(md, /有反例/);
  assert.match(md, /纯只读的 GET 请求不需要幂等 key/);
  assert.doesNotMatch(md, /contentHash/); // 不带技术黑话字段名

  // 正常导入：全新包，existingCards 为空 -> 全部导入，无重复无篡改
  const result1 = importExpPack(pack, []);
  assert.equal(result1.imported.length, 2);
  assert.equal(result1.skippedDuplicates.length, 0);
  assert.equal(result1.rejectedTampered.length, 0);
  assert.equal(result1.mergedCards.length, 2);

  // 再次导入同一个包到已有结果上 -> 应该全部被判定为重复
  const result2 = importExpPack(pack, result1.mergedCards);
  assert.equal(result2.imported.length, 0);
  assert.equal(result2.skippedDuplicates.length, 2);
  assert.equal(result2.rejectedTampered.length, 0);
  assert.equal(result2.mergedCards.length, 2);

  // 导入一个只有部分重叠的新包 -> 新卡片导入，旧卡片跳过重复
  const card3 = createOpenExpCard({
    title: '全新经验',
    thinkingAngle: '思考角度 Z',
    sources: ['https://z.example.com'],
  });
  const pack2 = exportExpPack([card1, card3], { packName: '混合包' });
  const result3 = importExpPack(pack2, result1.mergedCards);
  assert.equal(result3.imported.length, 1);
  assert.equal(result3.imported[0].title, '全新经验');
  assert.equal(result3.skippedDuplicates.length, 1);
  assert.equal(result3.mergedCards.length, 3);
});

test('内容被篡改导致哈希对不上时，importExpPack 拒收并记入 rejectedTampered', () => {
  const card = createOpenExpCard({
    title: '接口超时',
    thinkingAngle: '先看是不是下游服务慢，而不是先加超时时间',
    sources: ['https://x.example.com'],
  });
  const pack = exportExpPack([card], { packName: '防篡改测试包' });

  // 篡改卡片内容但不更新 contentHash（模拟恶意或传输损坏）
  const tamperedPack = JSON.parse(JSON.stringify(pack));
  tamperedPack.cards[0].howToSucceed = '被恶意篡改的解决方案：把超时时间调到 9999 秒';
  tamperedPack.cards[0].trap = '被篡改的雷区描述';

  const result = importExpPack(tamperedPack, []);
  assert.equal(result.imported.length, 0);
  assert.equal(result.rejectedTampered.length, 1);
  assert.equal(
    result.rejectedTampered[0].howToSucceed,
    '被恶意篡改的解决方案：把超时时间调到 9999 秒'
  );
  assert.equal(result.mergedCards.length, 0);

  // 篡改思考角度本身，同样必须被拒收，不能让黑箱思路悄悄替换掉公开思考角度
  const tamperedPack2 = JSON.parse(JSON.stringify(pack));
  tamperedPack2.cards[0].thinkingAngle = '被篡改的思考角度';
  const result2 = importExpPack(tamperedPack2, []);
  assert.equal(result2.imported.length, 0);
  assert.equal(result2.rejectedTampered.length, 1);

  // 缺失 contentHash 字段的卡片也要拒收
  const noHashPack = JSON.parse(JSON.stringify(pack));
  delete noHashPack.cards[0].contentHash;
  const result3 = importExpPack(noHashPack, []);
  assert.equal(result3.rejectedTampered.length, 1);
  assert.equal(result3.imported.length, 0);

  // 未被篡改的原始包依然能正常通过校验导入
  const resultOk = importExpPack(pack, []);
  assert.equal(resultOk.imported.length, 1);
  assert.equal(resultOk.rejectedTampered.length, 0);
});
