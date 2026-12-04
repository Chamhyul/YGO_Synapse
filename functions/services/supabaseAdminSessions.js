'use strict';

const { Pool } = require('pg');
const { IDLE_MS } = require('./adminPageSession');

function createSupabaseAdminSessionStore({ databaseUrl, pool } = {}) {
  if (!pool) {
    pool = new Pool({ connectionString: databaseUrl, max: 4, connectionTimeoutMillis: 5000, query_timeout: 8000 });
    pool.on('error', () => {}); // 유휴 연결 실패 시 pg가 연결을 폐기한다.
  }
  let ready;
  async function query(sql, parameters) {
    ready ||= pool.query(`SELECT pg_has_role(current_user, 'synapse_admin_session_store', 'USAGE')
        AND NOT rolsuper AND NOT rolbypassrls AS allowed
        FROM pg_roles WHERE rolname = current_user`).then(result => {
      if (result.rows[0]?.allowed !== true) throw new Error('ADMIN_SESSION_DATABASE_ROLE_INVALID');
    }).catch(error => { ready = undefined; throw error; });
    await ready;
    return pool.query(sql, parameters);
  }
  async function replace(oldKey, key, value) {
    // 이전 쿠키 폐기와 새 쿠키 등록은 한 문장으로 확정한다.
    await query(`WITH removed AS (
        DELETE FROM app.admin_web_sessions WHERE session_key = $1 AND session_key <> $2
      )
      INSERT INTO app.admin_web_sessions (session_key, user_id, last_activity, expires_at)
      VALUES ($2, $3, $4, $5)
      ON CONFLICT (session_key) DO UPDATE SET
        user_id = EXCLUDED.user_id, last_activity = EXCLUDED.last_activity, expires_at = EXCLUDED.expires_at`,
    [oldKey || null, key, value.uid, value.lastActivity, value.expiresAt]);
  }
  return {
    requireRoleOnActivity: true,
    async get(key) {
      const { rows: [row] } = await query(`SELECT user_id, last_activity, expires_at
        FROM app.admin_web_sessions WHERE session_key = $1`, [key]);
      if (row) return { uid: row.user_id, lastActivity: Number(row.last_activity), expiresAt: Number(row.expires_at) };
    },
    replace,
    set: (key, value) => replace(null, key, value),
    async remove(key, observed) {
      if (!observed) await query('DELETE FROM app.admin_web_sessions WHERE session_key = $1', [key]);
      else await query(`DELETE FROM app.admin_web_sessions
        WHERE session_key = $1 AND user_id = $2 AND last_activity = $3 AND expires_at = $4`,
      [key, observed.uid, observed.lastActivity, observed.expiresAt]);
    },
    async touch(key, uid, now) {
      if (typeof uid !== 'string' || !uid) return false;
      const { rowCount } = await query(`UPDATE app.admin_web_sessions
        SET last_activity = greatest(last_activity, $3::bigint)
        WHERE session_key = $1 AND user_id = $2 AND expires_at > $3::bigint AND last_activity > $4`,
      [key, uid, now, now - IDLE_MS]);
      return rowCount === 1;
    },
  };
}

module.exports = { createSupabaseAdminSessionStore };
