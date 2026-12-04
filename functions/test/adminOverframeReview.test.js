'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { collectCases, createOverframeReview } = require('../services/adminOverframeReview');

const row = (ciid, overrides = {}) => ({ cid: '9999', locale: 'ja', name: '검수 카드', ciid,
  pid: '12', pack: '같은 팩', number: 'AA-JP001', rarity: 'Ultra Rare', image: '/image/' + ciid, ...overrides });
const rows = [row(8, { rarity: 'プリズマティックシークレットレア（オーバーフレーム）' }),
  row(8, { rarity: 'Ultra Rare Overframe' }), row(8), row(10), row(2), row(1, { pid: '13' }),
  row(1, { locale: 'en' }), row(3, { rarity: '' })];

test('오버프레임 수록행을 그림별로 묶고 같은 언어·팩의 일반 일러스트 번호를 숫자로 비교한다', () => {
  const cases = collectCases(rows);
  assert.equal(cases.length, 1);
  const [item] = cases;
  assert.equal(item.recommended, '9999:ja:2');
  assert.deepEqual(item.packs[0].numbers, ['AA-JP001']);
  assert.equal(item.packs[0].rarities.length, 2);
  assert.deepEqual(item.candidates.map(p => p.id), ['9999:ja:1', '9999:ja:2', '9999:ja:10', '9999:en:1']);
  assert.equal(collectCases([rows[0], row(1, { pid: '13' })])[0].recommended, null);
});

test('확정 선택은 추천과 독립적으로 저장되고 버전 충돌과 유효하지 않은 이미지는 차단한다', async () => {
  const state = { decisions: {}, history: [] };
  const store = { read: async () => state, update: async change => change(state) };
  const service = createOverframeReview({ rows, store });
  const id = '9999:ja:8', actor = { uid: 'tester', role: 'admin' };
  let authorized = 0;
  const authorize = async () => { ++authorized; };
  const input = { id, revision: 0, status: 'confirmed', target: '9999:ja:10' };
  await assert.rejects(service.save({ ...input, target: id }, actor, authorize), { status: 400 });
  await service.save(input, actor, authorize);
  await assert.rejects(service.save(input, actor, authorize), { status: 409 });
  assert.equal(authorized, 1);
  const [item] = (await service.list()).cases;
  assert.equal(item.decision.target, '9999:ja:10');
  assert.equal(item.recommended, '9999:ja:2');
  assert.equal(state.history.length, 1);
  assert.equal(state.history[0].actor, 'tester');
});
