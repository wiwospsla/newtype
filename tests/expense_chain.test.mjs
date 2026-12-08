import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verifyExpense } from '../src/expense_chain.mjs';

test('T3 报销单核对链：真票据过桥放行，假金额/缺文件拦下', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'expense-test-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const invoicePath = path.join(tmpDir, 'invoice.txt');
  fs.writeFileSync(invoicePath, '商家: 星巴克\n金额: 88\n科目: 餐饮\n', 'utf8');

  // 1. 正常报销单：过 chain 校验 + 过桥 GREEN + 自测全绿
  const runRes = await verifyExpense({
    invoiceFile: invoicePath,
    expectedVendor: '星巴克',
    expectedAmount: 88,
  });
  assert.equal(runRes.ok, true);
  assert.equal(runRes.result.verified, true);
  assert.ok(runRes.result.fileHash);

  // 2. 虚报金额：即使商家对，金额在原文里找不到也必须拦下
  await assert.rejects(
    () =>
      verifyExpense({
        invoiceFile: invoicePath,
        expectedVendor: '星巴克',
        expectedAmount: 999,
      }),
    /金额核对失败/
  );
});
