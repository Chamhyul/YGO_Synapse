'use strict';

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { Pool } = require('pg');
const { createServer } = require('./server.cjs');
const { configuration } = require('./config.cjs');
const { createDatabase } = require('./db.cjs');

const databaseHost = 'database-restore:5432/demo_synapse_transition_restore';
const receiptQuery = new URLSearchParams({
  importRequestId: 'a'.repeat(32),
  importFingerprint: 'b'.repeat(64),
  importGeneration: '2',
});
let app, admin, membership, origin;

async function request(path, { body, token = 'owner' } = {}) {
  const headers = { Authorization: 'Bearer ' + token };
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(origin + '/api/v2/' + path, {
    headers,
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

before(async () => {
  admin = new Pool({ connectionString: 'postgres://postgres:local_test_only@' + databaseHost });
  await admin.query("CREATE ROLE synapse_restore_membership_test LOGIN PASSWORD 'local_test_only' IN ROLE synapse_membership_writer");
  membership = createDatabase('postgres://synapse_restore_membership_test:local_test_only@' + databaseHost);
  const config = configuration({
    TRANSITION_ENV: 'test',
    TRANSITION_AUTH_MODE: 'firebase',
    FIREBASE_PROJECT_ID: 'demo-synapse-restore',
    DATABASE_URL: 'postgres://synapse_transition_api:local_test_only@' + databaseHost,
  });
  app = createServer({
    config,
    authentication: {
      async verify(header) {
        const uid = { 'Bearer owner': 'demo-restore-owner', 'Bearer other': 'demo-restore-other' }[header];
        assert.ok(uid);
        return uid;
      },
      async verifyAppCheck() {
        assert.fail('쓰기 차단을 통과했습니다.');
      },
      async currentAccount(uid) { return { uid, customClaims: {} }; },
    },
    membershipWriter: { database: membership },
  });
  await app.database.ready();
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + app.server.address().port;
});

after(async () => {
  if (app) {
    if (app.server.listening) await app.close();
    else await app.database.close();
  }
  await Promise.all([membership?.close(), admin?.end()]);
});

test('복원된 인벤토리의 카드와 수록 참조 및 외래 키가 유지된다', async () => {
  const { status, body } = await request('bootstrap');
  assert.equal(status, 200, body.code);
  assert.equal(body.generation, '2');
  assert.equal(body.inventoryState, 'active');
  assert.equal(body.summary.quantity, '3');
  assert.equal(body.items.length, 1);

  const { rows } = await admin.query(`
    SELECT p.cid, p.number, r.display_code
    FROM app.inventory_items i JOIN catalog.printing_variants v ON v.id = i.variant_id
    JOIN catalog.card_printings p ON p.id = v.printing_id JOIN catalog.rarities r ON r.id = v.rarity_id
  `);
  assert.deepEqual(rows.map(row => ({ ...row, cid: String(row.cid) })),
    [{ cid: '4007', number: 'QCAC-KR021', display_code: 'UR' }]);
  await assert.rejects(admin.query('UPDATE app.inventory_items SET variant_id = 9223372036854775807'),
    { code: '23503' });
});

test('완료 영수증은 같은 UID에만 복원되고 다른 지문으로 조회할 수 없다', async () => {
  const route = 'migrateFromData?' + receiptQuery;
  assert.deepEqual(await request(route), {
    status: 200,
    body: { success: true, importRequest: { status: 'completed' }, result: { success: true, imported: 3 } },
  });
  const other = await request(route, { token: 'other' });
  assert.equal(other.status, 200);
  assert.equal(other.body.importRequest.status, 'missing');

  const changed = new URLSearchParams(receiptQuery);
  changed.set('importFingerprint', 'd'.repeat(64));
  const conflict = await request('migrateFromData?' + changed);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, 'IMPORT_REQUEST_CONFLICT');
});

test('다섯 승계 표식과 영수증 대조가 복원돼도 최종 표식 전에는 쓰기가 닫힌다', async () => {
  const { rows: [evidence] } = await app.database.pool.query(
    'SELECT run_id, backend, epoch FROM app.transition_cutover_evidence');
  assert.deepEqual(evidence, { run_id: 'c'.repeat(32), backend: 'rtdb', epoch: '4' });
  assert.equal(await app.database.writesReady(), false);

  const before = await request('bootstrap');
  for (const route of ['registration', 'preferences', 'inventory/commands', 'migrateFromData?' + receiptQuery]) {
    const reply = await request(route, { body: {} });
    assert.equal(reply.status, 503, route);
    assert.equal(reply.body.code, 'CUTOVER_WRITE_UNAVAILABLE');
  }
  assert.deepEqual(await request('bootstrap'), before);
  const { rows: [receipts] } = await admin.query('SELECT count(*)::int AS count FROM app.inventory_import_receipts');
  assert.equal(receipts.count, 1);
});
