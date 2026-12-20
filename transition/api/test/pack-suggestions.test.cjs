'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRepository } = require('../repository.cjs');
const { createPackPreviewDatabase } = require('../pack-preview-db.cjs');

test('팩 검색 사본은 원격 시험 환경에서만 활성화한다', () => {
  assert.equal(createPackPreviewDatabase('production', undefined), null);
  assert.throws(() => createPackPreviewDatabase('production', '1'), /PACK_PREVIEW_ONLY/);
  assert.throws(() => createPackPreviewDatabase('preview', 'true'), /PACK_PREVIEW_ONLY/);
});

test('팩 추천은 검색어와 자모를 바인딩해 매 요청의 수록 상태를 조회한다', async () => {
  const calls = [];
  let confirmed = true;
  const repository = createRepository({ pool: { async query(sql, params) {
    assert.match(sql, /catalog\.pack_cards/);
    assert.match(sql, /m\.is_listed/);
    calls.push(params);
    return { rows: confirmed ? [{ name:'값 팩' }] : [] };
  } } });

  assert.deepEqual(await repository.findPackSuggestions(' 값 팩 '), ['값 팩']);
  confirmed = false;
  assert.deepEqual(await repository.findPackSuggestions(' 값 팩 '), []);
  assert.deepEqual(await repository.findPackSuggestions('\0'), []);
  await assert.rejects(repository.findPackSuggestions('x'.repeat(161)), /INVALID_QUERY/);
  assert.deepEqual(calls, [['값팩','ㄱㅏㅂㅅㅍㅐㄱ'],['값팩','ㄱㅏㅂㅅㅍㅐㄱ']]);
});
