'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Timestamp } = require('firebase-admin/firestore');
const { encodeKey, encodeValue } = require('../services/user-storage/codec');
const { createProfilePayloadCodec } = require('../services/user-storage/profileCodec');
const { inheritUserInventory } = require('../services/supabaseUserInventoryCutover');

test('기존 범용 프로필 payload의 원형 없는 원문과 설정을 복원한다', () => {
  const codec = createProfilePayloadCodec();
  const settings = Object.assign(Object.create(null), { theme: 'dark', nullable: null });
  const value = Object.assign(Object.create(null), { settings });
  assert.deepEqual(codec.decode(encodeValue(value)), value);
});

test('원본 대조는 객체가 아닌 구형 프로필을 변환하지 않는다', async () => {
  const binding = {
    transition: {
      runId: 'a'.repeat(32),
      async cutoverCheckpoint() { return { check: async () => {} }; },
    },
    adminRequests: { async auditLegacyLocks() {} },
    accountSources: {
      rtdb: { async page() { return { cursor: null, entries: [entry] }; } },
    },
  };
  let entry = { key: 'fs/users/synthetic', exists: true, value: { Nickname: '합성' } };
  assert.equal((await inheritUserInventory({ binding, backend: 'rtdb', epoch: 1 })).profiles, 1);
  for (const value of [null, [], ['합성'], '합성', 7, false, new Date(0), new Timestamp(1, 2)]) {
    entry = { ...entry, value };
    await assert.rejects(inheritUserInventory({ binding, backend: 'rtdb', epoch: 1 }), { code: 'USER_INVENTORY_CUTOVER_INVALID_SOURCE' });
  }
});

test('미확정·손상된 서버 시각과 허용 필드 밖의 태그는 복원 전에 거부한다', () => {
  const codec = createProfilePayloadCodec();
  for (const [key, tag] of [
    ['updatedAt', { t: 'server-time', v: { '.sv': 'timestamp' } }],
    ['updatedAt', { t: 'server-time', v: 1.5 }],
    ['updatedAt', { t: 'server-time', v: 253402300800000 }],
    ['updatedAt', { t: 'server-time', v: 12, extra: true }],
    ['settings', { t: 'server-time', v: 12 }],
    ['registration.consent.acceptedAt', { t: 'server-time', v: 12 }],
  ]) {
    const payload = encodeValue({});
    payload.value[encodeKey(key)] = tag;
    assert.throws(() => codec.decode(payload), { code: 'user-storage/invalid-format' });
  }
});

test('프로필 코덱은 기존 Timestamp 나노초와 음수 서버 milliseconds를 구분한다', () => {
  const codec = createProfilePayloadCodec();
  const value = { createdAt: new Timestamp(1700000000, 123456789), old: new Date(-1), updatedAt: null };
  const encoded = encodeValue(value);
  encoded.value[encodeKey('updatedAt')] = { t: 'server-time', v: -1 };
  const result = codec.decode(encoded);
  assert.equal(result.updatedAt.toMillis(), -1);
  assert.equal(result.updatedAt.nanoseconds, 999000000);
  assert.deepEqual(result.createdAt, value.createdAt);
  assert.deepEqual(result.old, value.old);
});
