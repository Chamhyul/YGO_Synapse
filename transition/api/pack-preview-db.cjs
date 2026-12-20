'use strict';

const { Pool } = require('pg');
const { createPackSuggestions } = require('./pack-suggestions.cjs');

function createPackPreviewDatabase(environment, enabled) {
  if (!enabled) return null;
  if (environment !== 'preview' || enabled !== '1') throw Error('PACK_PREVIEW_ONLY');

  const user = 'pack_preview_reader';
  const pool = new Pool({
    host: '127.0.0.1', port: 5432, database: 'ygo_pack_bench', user,
    max: 2, connectionTimeoutMillis: 3000, statement_timeout: 5000,
    options: '-c default_transaction_read_only=on',
  });
  pool.on('error', () => {});

  return {
    // 이 별도 읽기 전용 벤치 DB에는 수동 수록 제외 열이 없다.
    findPackSuggestions: createPackSuggestions(pool, { legacyPreview: true }),
    async ready() {
      const { rows: [scope] } = await pool.query(`select current_user as name,
        current_setting('transaction_read_only')='on' as readonly,
        has_table_privilege(current_user,'catalog.packs','INSERT,UPDATE,DELETE,TRUNCATE') as writable,
        exists(select from catalog.packs where autocomplete_jamo<>'') as seeded`);
      if (scope.name !== user || !scope.readonly || scope.writable || !scope.seeded) throw Error('PACK_PREVIEW_DB_INVALID');
    },
    close: () => pool.end(),
  };
}

module.exports = { createPackPreviewDatabase };
