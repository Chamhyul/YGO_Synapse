'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { encodeKey, encodeValue } = require('../services/user-storage/codec');
const { createRecordStore } = require('../services/user-storage/recordStore');

function reader(get, { timeoutMs } = {}) {
  const reads = [];
  const database = {
    ref(path) {
      reads.push(path);
      return { async get() { return { val: () => get(path) }; } };
    },
  };
  return { database, reads, store: createRecordStore({ database, path: 'records', timeoutMs }) };
}

test('구형 레코드는 특수 문자 키의 단일 파일에서 null과 빈 값을 복원한다', async () => {
  const id = '사용자.#[/]', value = { nullValue: null, empty: {}, items: [], nested: { '번호/#': '원문' } };
  const saved = { format: 1, revision: 1, generation: 0, tombstone: false, payload: encodeValue(value) };
  const { reads, store } = reader(() => saved);
  assert.deepEqual(await store.read(id), { exists: true, value, revision: 1, generation: 0 });
  assert.deepEqual(reads, [`records/${encodeKey(id)}`]);
});

test('잘못된 경로·미래 형식·손상된 원본 레코드는 거부한다', async () => {
  let saved = { format: 2, revision: 1 };
  const { database, reads, store } = reader(() => saved);
  for (const path of ['', '/', '/users', 'users/', 'users//nested', 'users/.hidden']) {
    assert.throws(() => createRecordStore({ database, path }), { code: 'USER_STORAGE_INVALID_PATH' });
  }
  assert.deepEqual(reads, []);
  await assert.rejects(store.read('id'), { code: 'USER_STORAGE_UNSUPPORTED_FORMAT' });
  assert.deepEqual(saved, { format: 2, revision: 1 });
  saved = { format: 1, revision: 1, generation: 0, tombstone: true };
  await assert.rejects(store.read('id'), { code: 'USER_STORAGE_INVALID_RECORD' });
});

test('보관 레코드 조회 시간초과는 쓰기 없이 종료되고 다음 조회가 가능하다', async () => {
  let blocked = true;
  const lookup = new Promise(() => {});
  const database = {
    ref() {
      return {
        async get() {
          if (blocked) await lookup;
          return { val: () => null };
        },
      };
    },
  };
  const store = createRecordStore({ database, path: 'records', timeoutMs: 15 });
  await assert.rejects(store.read('id'), { code: 'USER_STORAGE_READ_TIMEOUT' });
  blocked = false;
  assert.equal((await store.read('id')).exists, false);
});
