'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { eraseDeletedAccount } = require('./erase.js');

test('Firebase에서 삭제가 확인된 UID만 지우고 전환 잠금은 재시도한다', async () => {
  const deleted = { async getUser() { throw Object.assign(Error(), { code: 'auth/user-not-found' }); } };
  const present = { async getUser() { return { uid: 'existing' }; } };
  let calls = 0;
  const query = async (sql, values) => {
    calls++;
    assert.equal(sql, 'SELECT app.erase_deleted_account($1) AS completed');
    assert.deepEqual(values, ['synthetic']);
    return { rows: [{ completed: calls > 1 }] };
  };
  await assert.rejects(eraseDeletedAccount('existing', { auth: present, query }), /ACCOUNT_DELETE_NOT_VISIBLE/);
  assert.equal(calls, 0);
  await assert.rejects(eraseDeletedAccount('synthetic', { auth: deleted, query }), /ACCOUNT_ERASURE_LOCKED/);
  await eraseDeletedAccount('synthetic', { auth: deleted, query });
  assert.equal(calls, 2);
});
