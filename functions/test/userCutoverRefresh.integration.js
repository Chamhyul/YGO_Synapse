'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Pool } = require('pg');
const { createCutoverPool } = require('../config/cutoverPool');
const { inheritUserInventory } = require('../services/supabaseUserInventoryCutover');
const { inheritMembership } = require('../services/supabaseMembershipCutover');
const { inheritImportReceipts } = require('../services/supabaseImportReceiptCutover');
const { moveAdminSessions } = require('../services/adminSessionCutover');
const { createSupabaseCardApiAccess } = require('../services/supabaseCardApiAccess');
const csv = require('../services/membershipCsvWriterContract');
const { prepareSql, promoteSql, candidate, archive } = require('../../operations/user-storage/refresh.cjs');

test('최신 원본을 별도 후보로 대조하고 원자적으로 반영하며 실패·재전송·개방 후 재실행을 보호한다', async () => {
  const url = new URL(process.env.TEST_ADMIN_DATABASE_URL);
  assert.equal(url.hostname, 'database-test');
  assert.equal(url.pathname, '/demo_synapse_transition_test');
  const admin = new Pool({ connectionString: url.href });
  const definitions = { users: 'synapse_user_inventory_importer', membership: 'synapse_membership_importer',
    receipts: 'synapse_import_receipt_importer', sessions: 'synapse_admin_session_importer', keys: 'synapse_card_api_manager' };
  const opened = [];
  function pools(schema) {
    return Object.fromEntries(Object.keys(definitions).map(name => {
      const connection = new URL(url);
      connection.username = 'refresh_' + name;
      const pool = createCutoverPool({ connectionString: connection.href, max: 1 }, { USER_CUTOVER_TARGET_SCHEMA: schema });
      opened.push(pool);
      return [name, pool];
    }));
  }
  const uid = 'synthetic-refresh';
  const runId = 'f'.repeat(32), backend = 'rtdb';
  let epoch = 4, quantity = 2;
  let members = ['a','b'].map(letter => ({ channelId: 'UC' + letter.repeat(22), memberName: letter, levelName: 'synthetic' }));
  const profile = () => ({ exists: true, key: 'fs/users/' + uid,
    value: { Nickname: 'app.literal', settings: { theme: quantity === 2 ? 'light' : 'dark', membership: { type: 'none', status: 'none' } } } });
  const binding = {
    transition: { runId, inspect: async () => ({ backend, epoch, phase: 'draining', unresolved: 0, externalUnresolved: 0, copying: false }),
      cutoverCheckpoint: async () => ({ check: async () => {} }),
      collectImportReceipts: async () => ({ receipts: [{ user_id: uid, operation_id: 'c'.repeat(32),
        fingerprint: 'd'.repeat(64), status: 'completed', result: { success: true } }], archived: 1, retained: 0, check: async () => {} }) },
    adminRequests: { auditLegacyLocks: async () => {} },
    accountSources: { rtdb: { page: async () => ({ cursor: null, entries: [profile(),
      { exists: true, key: 'inventory/' + uid, revision: 1, generation: 0, active: true,
        locationState: { nextLocationId: 2, locationNames: { l1: 'synthetic' } },
        inventory: { amount: quantity, cards: { UNKNOWN: { name: 'synthetic', items: [{ qty: quantity, loc: 'synthetic', rarity: 'N', illustration: '1' }] } } } }] }) } },
    profileAdapters: { rtdb: { snapshot: async () => [profile()] } },
    csvAdapters: { rtdb: { read: async key => ({ value: key === 'csv/control'
      ? { active: { revision: 'a'.repeat(32), fingerprint: csv.digest(members), count: members.length,
        updatedAt: 0, publicUpdatedAt: null, publicRevision: csv.legacyRevision(members) }, operations: {} }
      : { members, fingerprint: csv.digest(members), legacyList: true } }) } },
    sessionAdapters: { rtdb: { snapshot: async () => [] } }, apiAdapters: { rtdb: { snapshot: async () => [] } },
    auth: { getUser: async () => ({ disabled: false }) },
  };
  async function inherit(target, complete = true) {
    const options = { binding, backend, epoch, apply: true, writersDrained: true };
    await inheritUserInventory({ ...options, pool: target.users });
    await inheritMembership({ ...options, pool: target.membership });
    await inheritImportReceipts({ ...options, transition: binding.transition, pool: target.receipts });
    if (!complete) return;
    await moveAdminSessions({ ...options, pool: target.sessions });
    await createSupabaseCardApiAccess({ pool: target.keys, management: true }).inherit(binding, backend, epoch,
      { apply: true, writersDrained: true });
  }
  try {
    for (const [name, role] of Object.entries(definitions)) {
      await admin.query(`create role refresh_${name} login password 'local_test_only' in role ${role}`);
    }
    await inherit(pools('app'));
    await admin.query(prepareSql);
    epoch = 5; quantity = 3; members = members.slice(0, 1);
    const staged = pools(candidate);
    await inherit(staged, false);
    await assert.rejects(admin.query(`select ${candidate}.review()`), /CANDIDATE_REVIEW_NOT_READY/);
    assert.equal((await admin.query('select sum(quantity)::int as n from app.inventory_items')).rows[0].n, 2);
    await inherit(staged);
    const review = (await admin.query(`select ${candidate}.review() as result`)).rows[0].result;
    assert.equal(review.tables.youtube_roster_members.oldOnly, 1);
    assert.equal(review.tables.storage_locations.oldOnly, 0);
    assert.equal(review.tables.inventory_items.oldOnly, 1);
    assert.equal((await admin.query(`select nickname from ${candidate}.user_profiles`)).rows[0].nickname, 'app.literal');
    assert.equal((await admin.query('select ready from app.transition_release_readiness')).rows[0].ready, false);
    await admin.query('update app.inventory_items set quantity=9');
    await assert.rejects(admin.query(promoteSql(review.reviewDigest)), /PROMOTION_REVIEW_CHANGED/);
    await admin.query('rollback');
    await admin.query('update app.inventory_items set quantity=2');
    await admin.query(`create function app.fail_refresh() returns trigger language plpgsql as
      $$begin raise exception 'SYNTHETIC_REFRESH_FAILURE';end;$$;
      create trigger fail_refresh before insert on app.user_profiles for each row execute function app.fail_refresh()`);
    await assert.rejects(admin.query(promoteSql(review.reviewDigest)), /SYNTHETIC_REFRESH_FAILURE/);
    await admin.query('rollback');
    assert.equal((await admin.query('select sum(quantity)::int as n from app.inventory_items')).rows[0].n, 2);
    assert.equal((await admin.query(`select to_regnamespace('${archive}') as value`)).rows[0].value, null);
    await admin.query('drop trigger fail_refresh on app.user_profiles;drop function app.fail_refresh()');
    await admin.query(promoteSql(review.reviewDigest));
    await admin.query(promoteSql(review.reviewDigest));
    assert.equal((await admin.query('select sum(quantity)::int as n from app.inventory_items')).rows[0].n, 3);
    assert.equal((await admin.query(`select sum(quantity)::int as n from ${archive}.inventory_items`)).rows[0].n, 2);
    assert.equal((await admin.query('select count(*)::int as n from app.youtube_roster_members')).rows[0].n, 1);
    assert.equal((await admin.query('select count(*)::int as n from app.inventory_import_receipts')).rows[0].n, 1);
    assert.equal((await admin.query('select ready from app.transition_release_readiness')).rows[0].ready, false);
    assert.equal((await admin.query(`select has_schema_privilege('synapse_transition_api',$1,'USAGE') as allowed`, [archive])).rows[0].allowed, false);
    await assert.rejects(staged.users.query(`select 1 from ${archive}.user_profiles`), { code: '42501' });
    await admin.query(`insert into app.transition_release(run_id,backend,epoch,review_digest) values($1,'rtdb',5,$2)`, [runId, 'a'.repeat(64)]);
    await assert.rejects(admin.query(promoteSql(review.reviewDigest)), /CUTOVER_ALREADY_RELEASED/);
    await admin.query('rollback');
    assert.equal((await admin.query('select sum(quantity)::int as n from app.inventory_items')).rows[0].n, 3);
  } finally {
    await Promise.all(opened.map(pool => pool.end()));
    await admin.end();
  }
});
