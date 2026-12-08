'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkProfileKey } = require('../services/userProfileWriterAdapters');

test('보관 프로필의 원본 키는 사용자 문서만 허용한다', () => {
  assert.equal(checkProfileKey('fs/users/synthetic'), 'synthetic');
  for (const key of ['inventory/synthetic', 'fs/cards/a', 'fs/users/a/nested', 'fs/users/', 'fs/users/' + 'x'.repeat(129)]) {
    assert.throws(() => checkProfileKey(key));
  }
});
