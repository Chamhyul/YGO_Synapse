'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { encodeKey } = require('../services/user-storage/codec');
const { readApiSummary } = require('../services/user-storage/inventoryApiSummary');
const { hydrateInventory, splitInventory } = require('../services/user-storage/inventoryManifest');

function backup() {
  const inventory = {
    version: 3, updatedAt: 'old', amount: 5, locations: { 선반: ['A', 'B'] }, rarities: { SR: 2, UR: 3 },
    cards: {
      A: { name: '합성 A', cid: '1', items: [{ qty: 2, rarity: 'SR', loc: '선반', illustration: '1' }] },
      B: { name: '합성 B', cid: '2', items: [{ qty: 3, rarity: 'UR', loc: '선반', illustration: '1' }] },
    },
  };
  const options = { uid: 'synthetic', basePath: 'inventory/synthetic/payload' };
  const { manifest, blobs } = splitInventory({ inventory }, options);
  const parts = Object.fromEntries(blobs.map(({ hash, value }) => [hash, value]));
  return { inventory, manifest, parts, options };
}

test('보관 인벤토리는 요약과 참조 헤더 및 수량이 일치할 때 전체 원문을 복원한다', () => {
  const { inventory, manifest, parts, options } = backup();
  assert.deepEqual(hydrateInventory(manifest, parts, options).inventory, inventory);
  const changedHeader = structuredClone(manifest);
  changedHeader.header.updatedAt = '다른 시각';
  assert.throws(() => readApiSummary(changedHeader, options), { code: 'USER_STORAGE_INVALID_API_SUMMARY' });
  assert.throws(() => hydrateInventory(changedHeader, parts, options), { code: 'user-storage/invalid-inventory-format' });
  manifest.apiSummary.value.value[encodeKey('amount')] = 999;
  assert.throws(() => hydrateInventory(manifest, parts, options), { code: 'user-storage/invalid-inventory-format' });
});
