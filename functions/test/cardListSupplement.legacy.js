'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./cardListSupplementFixture.cjs');

test('개별 크롤링·팩 다국어 응답을 기록하고 실패·대기·스탯을 제외한다', async () => {
  const f = fixture();
  f.cache.rememberResponse('searchCard', { success: true, isPendingCrawl: true, names: ['대기'] });
  f.cache.rememberResponse('searchCardByNo', { success: false, name: '실패' });
  f.cache.rememberResponse('crawlCardMetaByName', { success: true,
    mergedInfo: { 0: ['한국어', 1, { 'A-KR1': [] }], 10: ['스탯'] } });
  f.cache.rememberResponse('crawlPackCardsBatch', { success: true, results: [
    { info: { 1: ['日本語', 1, { 'A-JP1': [] }] } }, { isError: true, name: '실패' },
  ] });
  await f.cache.pendingWrite;
  assert.deepEqual([...f.context.CardDataStore.allCardNames], ['한국어', '日本語']);
  assert.deepEqual([...f.context.CardDataStore.allCardNumbers], ['A-KR1', 'A-JP1']);
});
