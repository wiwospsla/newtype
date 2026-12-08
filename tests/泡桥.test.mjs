import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { runBubble, checkBridge } from '../src/泡桥.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const BOARD = path.join(ROOT, '黑板.md');

test('泡+桥：有真实原文证据时放行(GREEN)，瞎编时拦下(RED/YELLOW)', () => {
  const good = runBubble('核对黑板', { board: BOARD }, ({ board }) => ({
    claim: '黑板里明确写了不准总开会',
    evidenceFile: board,
    evidenceQuote: '不许总开会',
  }));
  const resGood = checkBridge(good);
  assert.equal(resGood.status, 'GREEN');

  const fakeQuote = runBubble('瞎编引用', { board: BOARD }, ({ board }) => ({
    claim: '黑板里写了明天放假',
    evidenceFile: board,
    evidenceQuote: '明天全部放假',
  }));
  assert.equal(checkBridge(fakeQuote).status, 'YELLOW');

  const missingFile = runBubble('假文件', {}, () => ({
    claim: '某文件说没问题',
    evidenceFile: path.join(ROOT, '不存在的文件.md'),
    evidenceQuote: '没问题',
  }));
  assert.equal(checkBridge(missingFile).status, 'RED');
});
