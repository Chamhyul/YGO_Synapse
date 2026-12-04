'use strict';

const { Pool } = require('pg');

function createCutoverPool(options, env = process.env) {
  const schema = env.USER_CUTOVER_TARGET_SCHEMA || 'app';
  if (!['app', 'user_cutover_candidate'].includes(schema)) {
    throw Object.assign(new Error('전환 대상 스키마를 확인해 주세요.'), { code: 'USER_STORAGE_CONFIG_INVALID' });
  }
  const pool = new Pool(options);
  if (schema === 'app') return pool;
  // Only SQL identifiers in the reviewed import statements are changed. Bound user values stay intact.
  const rewrite = sql => sql.replace(/\bapp\./g, 'user_cutover_candidate.');
  return {
    query: (sql, values) => pool.query(rewrite(sql), values),
    async connect() {
      const client = await pool.connect();
      return {
        query: (sql, values) => client.query(rewrite(sql), values),
        release: () => client.release(),
      };
    },
    end: () => pool.end(),
  };
}

module.exports = { createCutoverPool };
