'use strict';

const { createDatabase } = require('./db.cjs');

const databaseName = 'demo_synapse_transition_preview';
const role = 'synapse_transition_api';

function createPreviewInventoryDatabase(config, enabled) {
  if (!enabled) return null;
  if (enabled !== '1' || config.environment !== 'preview' || !['demo', 'firebase'].includes(config.mode)) {
    throw Error('PREVIEW_INVENTORY_DB_ONLY');
  }

  // 시험 컨테이너의 루프백에서 시험 사용자 전용 DB에 연결한다.
  const database = createDatabase(`postgres://${role}:local_test_only@127.0.0.1:5432/${databaseName}`, 2, role);
  return {
    bind(catalog) {
      return { ...catalog, withUser: database.withUser, readUser: database.readUser, withUserRead: database.withUserRead };
    },
    async ensureUser(uid) {
      await database.withUser(uid, async client => {
        // 운영에서 가입을 확인한 UID의 시험 저장 공간만 만든다.
        await client.query('insert into app.user_subjects (user_id) values ($1) on conflict do nothing', [uid]);
        await client.query('insert into app.user_profiles (user_id) values ($1) on conflict do nothing', [uid]);
        await client.query("insert into app.inventory_heads (user_id,state) values ($1,'active') on conflict do nothing", [uid]);
      });
    },
    async ready() {
      await database.ready();
      const { rows: [scope] } = await database.pool.query(`
        select current_database() as name, inet_server_addr() = '127.0.0.1'::inet as loopback,
          current_setting('transaction_read_only') = 'off' as writable,
          has_table_privilege(current_user, 'app.storage_locations', 'DELETE') as can_delete_locations,
          has_table_privilege(current_user, 'app.inventory_items', 'DELETE') as can_delete_items,
          exists(select from catalog.printing_variants) as seeded`);
      if (scope.name !== databaseName || !scope.loopback || !scope.writable || !scope.can_delete_locations
          || !scope.can_delete_items || !scope.seeded) throw Error('PREVIEW_INVENTORY_DB_INVALID');
    },
    close: database.close,
  };
}

module.exports = { createPreviewInventoryDatabase };
