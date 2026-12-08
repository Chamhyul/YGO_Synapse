'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Timestamp } = require('firebase-admin/firestore');
const { encodeValue, encodeKey } = require('../services/user-storage/codec');
const { inventoryPayloadCodec } = require('../services/user-storage/inventoryCodec');
const { manifestPayloadCodec, cardHash, cardBlobPath, splitInventory,
  hydrateInventory } = require('../services/user-storage/inventoryManifest');

const options = { uid: '합성 사용자', basePath: `inventories/${encodeKey('합성 사용자')}/payload` };
const errorCode = code => error => error.code === code;
const invalid = errorCode('user-storage/invalid-inventory-format');
const tokens = (start = 1) => { let value = start; return () => (value++).toString(16).padStart(32, '0'); };
const asMap = blobs => Object.fromEntries(blobs.map(blob => [blob.hash, blob.value]));
const empty = () => ({ version: 3, updatedAt: '2026-10-12T00:00:00Z', amount: 0, locations: {}, rarities: {}, cards: {} });
const fixture = () => ({ ...empty(), amount: 6, locations: { '상자 A': ['Z-KR001'], '상자 B': ['A-JP001'] }, rarities: { SR: 3, UR: 3 },
  cards: { 'Z-KR001': { name: '합성 카드 Z', cid: null, cidCheckedAt: 123,
    items: [{ rarity: 'SR', qty: 3, loc: '상자 A', illustration: '1' }] },
  'A-JP001': { name: '合成カード A', cid: '12',
    items: [{ rarity: 'UR', qty: 3, loc: '상자 B', illustration: '미확정 원문' }] } } });
const split = inventory => splitInventory({ inventory }, { ...options, tokenFactory: tokens() });

test('전체 인벤토리를 고정 해시 주소의 불변 카드 버전으로 나누고 순서/원문을 복원한다', () => {
  const inventory = fixture();
  const result = split(inventory);
  assert.equal(result.manifest.type, 'inventory-parts');
  assert.equal(result.manifest.version, 1);
  assert.equal(Object.hasOwn(result.manifest.header, 'cards'), false);
  assert.equal(result.manifest.cards.count, 2);
  const hash = cardHash('Z-KR001');
  assert.equal(result.manifest.cards[hash].o, 0);
  assert.deepEqual(result.manifest.cards[hash].l, { l1: true });
  assert.equal(result.blobs[0].path, cardBlobPath(options.uid, hash, result.manifest.cards[hash].v));
  assert.equal(result.blobs[0].value.number, 'Z-KR001');
  const hydrated = hydrateInventory(result.manifest, asMap(result.blobs), options);
  assert.deepEqual(hydrated.inventory, inventory);
  assert.deepEqual(Object.keys(hydrated.inventory.cards), Object.keys(inventory.cards));
});

test('임의 번호의 안정 주소는 특수문자·Unicode 정규화·단독 surrogate를 구별한다', () => {
  const values = ['', '__proto__', '번호./#$[]', 'é', 'e\u0301', '\ud800', '\ud801', '�', 'x'.repeat(2000)];
  assert.equal(new Set(values.map(cardHash)).size, values.length);
  for (const value of values) assert.match(cardHash(value), /^h[A-Za-z0-9_-]{43}$/);
  const inventory = empty();
  for (const number of values) Object.defineProperty(inventory.cards, number, { value: { items: [] }, enumerable: true });
  const result = split(inventory);
  assert.deepEqual(hydrateInventory(result.manifest, asMap(result.blobs), options).inventory, inventory);
  assert.throws(() => cardHash(12), invalid);
});

test('과거 집계와 카드 맵 부재, 미완료 버전을 전체 복원에서 보존한다', () => {
  const inventory = fixture();
  inventory.locations['상자 A'] = ['과거 정보', 'Z-KR001'];
  for (const source of [inventory, { version: 3 }, { ...empty(), version: 1 }]) {
    const result = split(source);
    assert.deepEqual(hydrateInventory(result.manifest, asMap(result.blobs), options).inventory, source);
  }
});

test('빈/희소/null/unknown/원형없는 원문과 시각을 전체 분할/복원에서 보존한다', () => {
  const inventory = Object.assign(Object.create(null), empty());
  inventory.cards = Object.create(null);
  const items = new Array(5); items[2] = null; items[4] = Object.create(null);
  inventory.cards.__proto__ = { items, custom: { date: new Date(123), stamp: new Timestamp(123, 456), empty: [], nil: null } };
  inventory.extra = { empty: {}, value: null };
  const result = split(inventory);
  const restored = hydrateInventory(result.manifest, asMap(result.blobs), options).inventory;
  assert.deepEqual(restored, inventory);
  assert.equal(0 in restored.cards.__proto__.items, false);
  assert.equal(restored.cards.__proto__.custom.stamp.nanoseconds, 456);
  assert.equal({}.custom, undefined);
});

test('payload 코덱은 기존 generic/native v1을 구분하고 참조 형식에는 엄격히 적용된다', () => {
  const inventory = fixture();
  const state = { inventory };
  const legacy = manifestPayloadCodec.decode(encodeValue(inventory, { basePath: options.basePath }), { basePath: options.basePath });
  assert.deepEqual(legacy.legacy.inventory, inventory);
  const v1 = inventoryPayloadCodec.encode(state, { basePath: options.basePath });
  assert.deepEqual(manifestPayloadCodec.decode(v1, { basePath: options.basePath }).legacy.inventory, inventory);
  assert.deepEqual(manifestPayloadCodec.encode({ legacy: state }, { basePath: options.basePath }), v1);
  const result = split(inventory);
  assert.equal(manifestPayloadCodec.decode(result.manifest, options), result.manifest);
  assert.equal(manifestPayloadCodec.encode(result.manifest, options), result.manifest);
});

test('해시/원문·위치 참조·순서·버전 손상과 누락 blob을 거부한다', () => {
  const original = split(fixture());
  const hash = original.blobs[0].hash;
  const all = asMap(original.blobs);
  for (const mutate of [
    manifest => { manifest.version = 2; },
    manifest => { manifest.cards[hash].o = 1; },
    manifest => { manifest.cards[hash].v = 'bad'; },
    manifest => { manifest.cards[hash].l = { l999: true }; },
    manifest => { manifest.header.cards = { count: 0 }; },
    manifest => { manifest.header.locationNames.l3 = '미사용'; manifest.header.nextLocationId = 4; },
  ]) {
    const bad = JSON.parse(JSON.stringify(original.manifest)); mutate(bad);
    assert.throws(() => manifestPayloadCodec.decode(bad, options), invalid);
  }
  const wrong = JSON.parse(JSON.stringify(all)); wrong[hash].number = '다른 번호';
  assert.throws(() => hydrateInventory(original.manifest, wrong, options), invalid);
  const locationMismatch = JSON.parse(JSON.stringify(original.manifest)); locationMismatch.cards[hash].l = { l2: true };
  delete locationMismatch.header.locationNames.l1;
  assert.throws(() => hydrateInventory(locationMismatch, all, options), invalid);
  const missing = { [original.blobs[1].hash]: original.blobs[1].value, [hash]: null };
  assert.throws(() => hydrateInventory(original.manifest, missing, options), errorCode('USER_STORAGE_MISSING_CARD_VERSION'));
  assert.throws(() => cardBlobPath(options.uid, cardHash('A'), '1'.repeat(32), { partsPath: 'bad//path' }), errorCode('user-storage/invalid-path'));
});
