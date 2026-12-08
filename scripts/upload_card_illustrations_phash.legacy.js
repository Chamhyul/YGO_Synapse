const test = require('node:test');
const assert = require('node:assert/strict');

const upload = require('./upload_card_illustrations');

test('pHash 검색 인덱스가 표시 인덱스와 완전히 대응해야 한다', () => {
  const source = { files: {
    '1_1': { cid: '1', ciid: 1, contentSha256: 'sha-a' },
    '2_1': { cid: '2', ciid: 1, contentSha256: 'sha-b' },
  } };
  const valid = {
    schemaVersion: 1,
    algorithmVersion: 'test',
    files: {
      '1_1': { cid: '1', ciid: 1, phash: '0000000000000000', contentSha256: 'sha-a' },
      '2_1': { cid: '2', ciid: 1, phash: 'ffffffffffffffff', contentSha256: 'sha-b' },
    },
  };
  assert.doesNotThrow(() => upload.validateSearchIndex(source, valid));
  assert.throws(() => upload.validateSearchIndex(source, {
    ...valid, files: { '1_1': valid.files['1_1'] },
  }), /누락 1개/);
  assert.throws(() => upload.validateSearchIndex(source, {
    ...valid, files: { ...valid.files, '2_1': { ...valid.files['2_1'], contentSha256: 'old' } },
  }), /원본 해시 불일치/);
});
