'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeIllustrationId } = require('../services/inventoryMigrationService');

test('보관 인벤토리의 일러스트 값은 기존 CIID와 미확정 원문으로 변환한다', () => {
  for (const [stored, expected] of [
    [undefined, '1'], ['기본', '1'], ['0', '1'], ['1st', '1'], ['2nd', '2'], [' 003 ', '3'], ['알 수 없는 원문', '알 수 없는 원문'],
  ]) {
    assert.equal(normalizeIllustrationId(stored), expected);
  }
});
