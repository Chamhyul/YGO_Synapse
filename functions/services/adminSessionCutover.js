'use strict';

const { checkSessionKey } = require('./adminSessionWriterAdapters');
const { sessionValue } = require('./user-storage/adminSessionStore');
const { roleOf } = require('./adminSessionIdentity');
const { ABSOLUTE_MS, IDLE_MS } = require('./adminPageSession');

const fail = code => Object.assign(new Error(code), { code });
const receiptSql = 'SELECT source_run_id, source, source_epoch, imported FROM app.admin_session_cutover';
const expired = (session, at) => session.expiresAt <= at || session.lastActivity <= at - IDLE_MS;

function openAdminSessionImportPool(connectionString) {
  const { createCutoverPool } = require('../config/cutoverPool');
  return createCutoverPool({ connectionString, max: 1, connectionTimeoutMillis: 5000, statement_timeout: 15000 });
}

function canInherit(user, session) {
  if (!user || user.disabled || !roleOf(user)) return false;
  if (!user.tokensValidAfterTime) return true;
  // 원본에는 auth_time이 없다. 발급 초 이후의 철회는 제외하고 실제 쿠키의 auth_time은 요청에서 검증한다.
  const after = Date.parse(user.tokensValidAfterTime);
  const issuedSecond = Math.floor((session.expiresAt - ABSOLUTE_MS) / 1000) * 1000;
  return Number.isFinite(after) && after <= issuedSecond;
}

async function moveAdminSessions({ binding, backend, epoch, pool, apply = false, writersDrained = false }) {
  if (!['legacy', 'rtdb'].includes(backend) || !Number.isSafeInteger(epoch) || epoch < 1
      || apply && (!writersDrained || !pool)) throw fail('ADMIN_SESSION_CUTOVER_INVALID');
  const { transition, sessionAdapters, auth } = binding;
  const runId = transition.runId;
  if (!/^[a-f0-9]{32}$/.test(runId || '')) throw fail('ADMIN_SESSION_CUTOVER_INVALID');
  async function checkSource() {
    const state = await transition.inspect();
    if (state.backend !== backend || state.epoch !== epoch || apply
        && (state.phase !== 'draining' || state.unresolved !== 0 || state.externalUnresolved !== 0 || state.copying)) {
      throw fail('ADMIN_SESSION_CUTOVER_SOURCE_NOT_DRAINED');
    }
  }
  const existing = async client => {
    const { rows: [row] } = await client.query(receiptSql);
    if (!row) return undefined;
    if (row.source_run_id !== runId || row.source !== backend || Number(row.source_epoch) !== epoch) {
      throw fail('ADMIN_SESSION_CUTOVER_SOURCE_MISMATCH');
    }
    return { status: 'already_applied', backend, epoch, imported: row.imported };
  };
  if (apply) {
    const { rows: [role] } = await pool.query(`SELECT pg_has_role(current_user, 'synapse_admin_session_importer', 'USAGE')
      AND NOT rolsuper AND NOT rolbypassrls AS allowed FROM pg_roles WHERE rolname = current_user`);
    if (role?.allowed !== true) throw fail('ADMIN_SESSION_CUTOVER_DATABASE_ROLE_INVALID');
    const previous = await existing(pool);
    if (previous) return previous;
  }

  await checkSource();
  const source = await sessionAdapters[backend].snapshot();
  const report = { status: 'preview', backend, epoch, scanned: source.length, deleted: 0, expired: 0, unauthorized: 0, eligible: 0 };
  const accounts = new Map(), seen = new Set(), candidates = [];
  async function account(uid) {
    if (!accounts.has(uid)) {
      let user;
      try { user = await auth.getUser(uid); }
      catch (error) { if (error.code !== 'auth/user-not-found') throw error; }
      accounts.set(uid, user);
    }
    return accounts.get(uid);
  }
  for (const entry of source) {
    const key = checkSessionKey(entry.key);
    if (seen.has(key)) throw fail('ADMIN_SESSION_CUTOVER_DUPLICATE');
    seen.add(key);
    if (!entry.exists) { report.deleted++; continue; }
    const session = sessionValue(entry.value);
    const at = Date.now();
    if (session.lastActivity > at || session.expiresAt > at + ABSOLUTE_MS) throw fail('ADMIN_SESSION_CUTOVER_INVALID_TIME');
    if (expired(session, at)) { report.expired++; continue; }
    if (!canInherit(await account(session.uid), session)) { report.unauthorized++; continue; }
    candidates.push({ session_key: key, user_id: session.uid, last_activity: session.lastActivity, expires_at: session.expiresAt });
  }
  report.eligible = candidates.length;
  await checkSource();
  if (!apply) return report;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '5s'");
    // 신규 세션이 한 건이라도 쓰였다면 전환을 중단한다. 승계와 완료 표시는 함께 커밋한다.
    await client.query('LOCK TABLE app.admin_web_sessions IN SHARE ROW EXCLUSIVE MODE');
    const previous = await existing(client);
    if (previous) { await client.query('ROLLBACK'); return previous; }
    const { rows: [state] } = await client.query('SELECT EXISTS (SELECT 1 FROM app.admin_web_sessions) AS occupied');
    if (state.occupied) throw fail('ADMIN_SESSION_CUTOVER_TARGET_NOT_EMPTY');
    await checkSource();
    accounts.clear();
    const confirmed = [];
    for (const candidate of candidates) {
      if (canInherit(await account(candidate.user_id), { expiresAt: candidate.expires_at })) confirmed.push(candidate);
    }
    await checkSource();
    const { rowCount } = await client.query(`WITH cutoff AS MATERIALIZED (
        SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS ms
      )
      INSERT INTO app.admin_web_sessions (session_key, user_id, last_activity, expires_at)
      SELECT session_key, user_id, last_activity, expires_at
      FROM jsonb_to_recordset($1::jsonb) AS input(session_key text, user_id text, last_activity bigint, expires_at bigint)
      CROSS JOIN cutoff WHERE expires_at > ms AND last_activity > ms - $2::bigint`,
    [JSON.stringify(confirmed), IDLE_MS]);
    await client.query('INSERT INTO app.admin_session_cutover (source_run_id, source, source_epoch, imported) VALUES ($1, $2, $3, $4)',
      [runId, backend, epoch, rowCount]);
    await client.query('COMMIT');
    return { ...report, status: 'applied', imported: rowCount,
      unauthorizedDuringCopy: candidates.length - confirmed.length, expiredDuringCopy: confirmed.length - rowCount };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { moveAdminSessions, openAdminSessionImportPool };
