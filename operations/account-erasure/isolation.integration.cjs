'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Pool } = require('pg');
const { eraseDeletedAccount } = require('./erase');
const { schema, caller, owner, installSql, controlsSql, releaseSql, seedSql, stateSql, cleanupSql } = require('./isolation.cjs');

test('시험 삭제 계정은 운영 권한 없이 동일 삭제 함수를 실행하고 대상 UID만 정리한다', async () => {
  const admin = new Pool({ connectionString: process.env.TEST_ADMIN_DATABASE_URL, max: 1 });
  const apiUrl = new URL(process.env.TEST_ADMIN_DATABASE_URL);
  apiUrl.username = caller;
  apiUrl.password = 'local_test_only';
  const api = new Pool({ connectionString: apiUrl.href });
  const uid = 'synapse-erasure-check-delete';
  const survivor = 'synapse-erasure-check-preserve';
  const deletedAuth = { getUser: async () => { throw Object.assign(Error(), { code: 'auth/user-not-found' }); } };
  const query = (sql, values) => api.query(sql.replace('app.', `${schema}.`), values);
  try {
    await admin.query(`CREATE ROLE anon NOLOGIN;
      CREATE ROLE test_migration_admin NOLOGIN CREATEROLE CREATEDB NOSUPERUSER NOBYPASSRLS;
      GRANT CREATE ON DATABASE demo_synapse_transition_test TO test_migration_admin;
      GRANT USAGE ON SCHEMA app,catalog TO test_migration_admin;
      GRANT SELECT,REFERENCES ON ALL TABLES IN SCHEMA app,catalog TO test_migration_admin;
      SET ROLE test_migration_admin;
      ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO anon;
      ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO anon;`);
    await admin.query(installSql);
    await admin.query(`ALTER ROLE ${caller} LOGIN PASSWORD 'local_test_only'`);
    await admin.query(controlsSql);
    await admin.query(seedSql(uid));
    await admin.query(seedSql(survivor));
    const expected = { production_ready: false, test_ready: false, identical_erase: true,
      caller_denied: true, owner_denied: true, production_erase_denied: true };
    assert.deepEqual((await admin.query(stateSql)).rows[0], expected);
    assert.equal((await admin.query(`select has_schema_privilege('anon',$1,'USAGE') as allowed`, [schema])).rows[0].allowed, false);
    const tables = (await admin.query(`select tablename from pg_tables where schemaname=$1`, [schema])).rows;
    for (const { tablename } of tables) {
      assert.equal((await admin.query(`select has_table_privilege('anon',$1,'SELECT') as allowed`,
        [`${schema}.${tablename}`])).rows[0].allowed, false);
      await assert.rejects(api.query(`select 1 from ${schema}."${tablename}" limit 0`), { code: '42501' });
      await assert.rejects(api.query(`select 1 from app."${tablename}" limit 0`), { code: '42501' });
    }
    await assert.rejects(api.query(`set role ${owner}`), { code: '42501' });
    await assert.rejects(api.query('select app.erase_deleted_account($1)', [uid]), { code: '42501' });
    await assert.rejects(api.query('delete from app.user_subjects where false'), { code: '42501' });
    await assert.rejects(admin.query(`insert into ${schema}.user_subjects(user_id) values('real-user')`), { code: '23514' });

    const dataTables = (await admin.query(`select table_name from information_schema.columns
      where table_schema=$1 and column_name='user_id' order by table_name`, [schema])).rows;
    async function userRows(id) {
      const rows = {};
      for (const { table_name } of dataTables) {
        rows[table_name] = (await admin.query(`select to_jsonb(t) as value from ${schema}."${table_name}" t
          where user_id=$1 order by to_jsonb(t)::text`, [id])).rows;
      }
      return rows;
    }
    const before = await userRows(uid);
    const untouched = await userRows(survivor);
    await assert.rejects(eraseDeletedAccount(uid, { auth: deletedAuth, query }), /ACCOUNT_ERASURE_LOCKED/);
    assert.deepEqual(await userRows(uid), before);
    await admin.query(releaseSql);
    await assert.rejects(eraseDeletedAccount(uid, { auth: { getUser: async () => ({ uid }) }, query }),
      /ACCOUNT_DELETE_NOT_VISIBLE/);
    assert.deepEqual(await userRows(uid), before);
    await eraseDeletedAccount(uid, { auth: deletedAuth, query });
    assert(Object.values(await userRows(uid)).every(rows => rows.length === 0));
    assert.deepEqual(await userRows(survivor), untouched);
    assert.equal((await admin.query(`select count(*)::int as n from ${schema}.erased_account_receipts`)).rows[0].n, 1);
    await eraseDeletedAccount(uid, { auth: deletedAuth, query });
    assert.deepEqual(await userRows(survivor), untouched);
    await assert.rejects(admin.query(`insert into ${schema}.user_subjects(user_id) values($1)`, [uid]),
      { code: '23514', message: 'ACCOUNT_DELETED' });
    assert.deepEqual((await admin.query(stateSql)).rows[0], { ...expected, test_ready: true });
  } finally {
    await api.end();
    await admin.end();
  }
  const cleanup = new Pool({ connectionString: process.env.TEST_ADMIN_DATABASE_URL, max: 1 });
  try {
    await cleanup.query('set role test_migration_admin');
    await cleanup.query(cleanupSql);
    const { rows: [state] } = await cleanup.query(`select
      (select count(*)::int from pg_namespace where nspname=$1) as schemas,
      (select count(*)::int from pg_roles where rolname in ($2,$3)) as roles,
      (select ready from app.transition_release_readiness) as production_ready`, [schema, caller, owner]);
    assert.deepEqual(state, { schemas: 0, roles: 0, production_ready: false });
  } finally {
    await cleanup.end();
  }
});
