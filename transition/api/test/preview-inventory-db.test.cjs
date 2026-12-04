'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPreviewInventoryDatabase } = require('../preview-inventory-db.cjs');

test('시험 사용자 저장소는 시험 환경에서만 켜지고 공개 카탈로그 연결을 바꾸지 않는다', async () => {
  assert.equal(createPreviewInventoryDatabase({ environment: 'production', mode: 'firebase' }), null);
  assert.throws(() => createPreviewInventoryDatabase({ environment: 'production', mode: 'firebase' }, '1'), /PREVIEW_INVENTORY_DB_ONLY/);
  assert.throws(() => createPreviewInventoryDatabase({ environment: 'local', mode: 'firebase' }, '1'), /PREVIEW_INVENTORY_DB_ONLY/);
  assert.throws(() => createPreviewInventoryDatabase({ environment: 'preview', mode: 'demo' }, 'true'), /PREVIEW_INVENTORY_DB_ONLY/);

  for (const mode of ['demo', 'firebase']) {
    const database = createPreviewInventoryDatabase({ environment: 'preview', mode }, '1');
    try {
      const sharedUserRequest = () => { throw Error('공유 DB에서 시험 사용자를 처리할 수 없습니다.'); };
      const shared = { pool: {}, queryCatalog() {}, withUser: sharedUserRequest,
        readUser: sharedUserRequest, withUserRead: sharedUserRequest };
      const bound = database.bind(shared);
      assert.equal(bound.pool, shared.pool);
      assert.equal(bound.queryCatalog, shared.queryCatalog);
      for (const key of ['withUser', 'readUser', 'withUserRead']) assert.notEqual(bound[key], sharedUserRequest);
    } finally {
      await database.close();
    }
  }
});
