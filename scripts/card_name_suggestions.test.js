const test = require('node:test');
const assert = require('node:assert/strict');
const { rankSuggestions } = require('../public/card-name-autocomplete.js');

test('카드명 추천의 완전·앞부분·중간 일치는 NFC와 입력 중인 겹모음에 적용된다', () => {
  const title = '푸른 눈';
  const prefix = '푸른 눈의 백룡';
  const middle = '진 푸른 눈의 백룡';
  const items = [middle, '파란 눈', prefix, title].map(value => ({ type: 'name', value }));

  assert.deepEqual(rankSuggestions(title.normalize('NFD'), items, 8).map(item => item.value), [title, prefix, middle]);
  assert.deepEqual(rankSuggestions('푸른 눈으', items, 8).map(item => item.value), [prefix, middle]);
});

test('추천 개수 제한은 전체 후보를 정렬한 다음 적용한다', () => {
  const items = Array.from({ length: 10 }, (_, index) => ({
    type: 'name', value: `가나다 카드 ${index}`,
  }));
  items.push({ type: 'name', value: '가나다' });
  const result = rankSuggestions('ㄱㄴㄷ', items, 8);
  assert.equal(result.length, 8);
  assert.equal(result[0].value, '가나다');
});

test('번호 추천은 수록 표기를 보존하고 같은 문자열의 식별자 순서도 고정한다', () => {
  const first = { type: 'number', value: 'KR001 (수록 · KO)', matchValue: 'KR001', cid: '2' };
  const second = { ...first, cid: '10' };
  const prefix = { type: 'number', value: 'KR0012', cid: '1' };
  const middle = { type: 'number', value: 'A-KR001', cid: '3' };
  assert.deepEqual(rankSuggestions('kr 001', [middle, second, prefix, first], 4), [first, second, prefix, middle]);
  assert.deepEqual(rankSuggestions('수록', [second, first, middle], 3), [first, second]);
});
