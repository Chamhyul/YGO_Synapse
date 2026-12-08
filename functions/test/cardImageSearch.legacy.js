const test = require('node:test');
const assert = require('node:assert/strict');

const search = require('../services/cardImageSearchService');
const indexer = require('../../scripts/build_card_illustration_phash');

test('동기화 스크립트와 같은 64비트 pHash를 계산한다', () => {
  const pixels = Buffer.from(Array.from({ length: 1024 }, (_, index) => index % 256));
  assert.equal(search.phashFromPixels(pixels), indexer.phashFromPixels(pixels));
});

test('해밍 거리가 가까운 결과를 제한 수만큼 정렬한다', () => {
  const index = { files: {
    '2_1': { cid: '2', ciid: 1, phash: '0000000000000003' },
    '1_2': { cid: '1', ciid: 2, phash: '0000000000000001' },
    '3_1': { cid: '3', ciid: 1, phash: 'ffffffffffffffff' },
  } };
  assert.deepEqual(search.findNearest(index, '0000000000000000', 2, 4).map(item => item.key), ['1_2', '2_1']);
  assert.equal(search.findNearest(index, '0000000000000000', 5, 0).length, 0);
});
