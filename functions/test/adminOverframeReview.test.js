'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { collectCases, createOverframeReview } = require('../services/adminOverframeReview');

const row = (ciid, overrides = {}) => ({ cid: '9999', locale: 'ja', name: '검수 카드', ciid,
  pid: '12', pack: '같은 팩', number: 'AA-JP001', rarity: 'Ultra Rare', image: '/image/' + ciid, ...overrides });
const rows = [row(8, { rarity: 'プリズマティックシークレットレア（オーバーフレーム）' }),
  row(8, { rarity: 'Ultra Rare Overframe' }), row(8), row(10), row(2), row(1, { pid: '13' }),
  row(1, { locale: 'en' }), row(3, { rarity: '' })];

const good = { inliers: 70, total: 80, tiles: 8, median: .95, lower: .7 };
const low = { inliers: 5, total: 12, tiles: 3 };
const scores = { '/image/8': { '/image/1': low, '/image/2': low, '/image/10': good, '/current': good } };

test('같은 팩의 일반판 중 CIID보다 그림 비교를 우선하고 미비교 시 추천하지 않는다', () => {
  const cases = collectCases(rows, scores);
  assert.equal(cases.length, 1);
  const [item] = cases;
  assert.equal(item.recommended, '9999:ja:10');
  assert.equal(item.packs[0].recommendation, item.recommended);
  assert.deepEqual(item.packs[0].numbers, ['AA-JP001']);
  assert.equal(item.packs[0].rarities.length, 2);
  assert.deepEqual(item.candidates.map(p => p.id), ['9999:ja:10', '9999:ja:2', '9999:ja:1', '9999:en:1']);
  assert.equal(collectCases(rows)[0].recommended, null);
  assert.equal(collectCases([rows[0], row(10, { pid: '13' })], scores)[0].recommended, '9999:ja:10');
});

test('일반판 없음, 외국판만 있음, OF 전용 추정, 낮은 일치도와 유사 후보 중복을 구분한다', () => {
  const original = rows[0], current = { ...original, currentImage: '/current' };
  for (const [group, reason] of [
    [[original], 'noCandidate'], [[original, row(10, { locale: 'en' })], 'otherRegion'],
    [[original, row(2)], 'weak'], [[current, row(2)], 'dedicated'], [[current, row(10)], 'differentFile'],
    [[original, row(10), row(1, { image: '/current' })], 'ambiguous'], [[original, row(99)], 'unscored'],
  ]) {
    const [item] = collectCases(group, scores);
    assert.equal(item.reason, reason);
    assert.equal(item.recommended, null);
  }
  for (const change of [{ tiles: 2 }, { median: .6 }, { total: 300 }]) {
    assert.equal(collectCases([original, row(10)], { '/image/8': { '/image/10': { ...good, ...change } } })[0].reason, 'weak');
  }
});

test('기존 확정을 유지하고 미연결 판본에는 이미지 없이도 전용 이미지 필요를 기록한다', async () => {
  const state = { decisions: {}, history: [] };
  const store = { read: async () => state, update: async change => change(state) };
  const service = createOverframeReview({ rows: [{ ...rows[0], currentImage: '/current' },
    row(9, { verifiedOverframe: true })], store, scores });
  const [existing, fresh] = (await service.list()).cases;
  assert.deepEqual(existing.decision, { status: 'confirmed', target: existing.id, revision: 0 });
  assert.equal(fresh.decision.status, 'pending');
  assert.deepEqual(state.decisions, {});
  const input = { id: fresh.id, status: 'needsArtwork', revision: 0, target: existing.id };
  const { item } = await service.save(input, { uid: 'test' }, async () => {});
  assert.equal(item.decision.status, 'needsArtwork');
  assert.equal(item.decision.target, null);
  assert.equal(state.history.length, 1);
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
  assert.equal(item.recommended, null);
  assert.equal(state.history.length, 1);
  assert.equal(state.history[0].actor, 'tester');
});
