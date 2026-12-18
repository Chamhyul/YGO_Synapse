'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const path = require('node:path');
const { test } = require('node:test');
const { Pool } = require('pg');
const { authEmulatorOrigin, openAuthEmulator } = require('../../transition/test/auth-emulator.cjs');
const { createAdminRouteHandlers } = require('../services/adminPageRuntime');
const { createSupabaseAdminSessionStore } = require('../services/supabaseAdminSessions');
const { IDLE_MS, ABSOLUTE_MS } = require('../services/adminPageSession');
const { BACKEND_URL } = require('../services/adminTransport');
const { readAuthenticationResponse } = require('../services/authenticationResult');

const api = '/admin/api/membership-csv';
const digest = cookie => createHash('sha256').update(decodeURIComponent(cookie.slice(10))).digest('hex');

async function listen(handler) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (chunks.length) req.body = JSON.parse(Buffer.concat(chunks).toString());
    res.status = code => { res.statusCode = code; return res; };
    res.set = (name, value) => { res.setHeader(name, value); return res; };
    res.type = () => res.set('Content-Type', 'text/html');
    res.send = body => res.end(body);
    res.json = body => res.set('Content-Type', 'application/json').end(JSON.stringify(body));
    await handler(req, res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    async request(url, { cookie, body, token, requestOrigin = origin } = {}) {
      return fetch(origin + url, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { origin: requestOrigin, 'content-type': 'application/json',
          ...(cookie ? { cookie } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    },
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}

test('Supabase 관리자 세션은 같은 Firebase 쿠키의 권한 회수, 만료, 로그아웃을 HTTP에서 차단한다', async () => {
  const dbUrl = new URL(process.env.TEST_ADMIN_DATABASE_URL);
  assert.equal(dbUrl.hostname, 'database-test');
  assert.equal(dbUrl.pathname, '/demo_synapse_transition_test');
  const authEmulator = openAuthEmulator();
  const { auth } = authEmulator;
  const db = new Pool({ connectionString: dbUrl.href });
  dbUrl.username = 'synapse_admin_session_api';
  const pool = new Pool({ connectionString: dbUrl.href });
  const servers = [];
  try {
    await db.query("CREATE ROLE synapse_admin_session_api LOGIN PASSWORD 'local_test_only' IN ROLE synapse_admin_session_store");
    await assert.rejects(createSupabaseAdminSessionStore({ pool: db }).get('f'.repeat(64)), /ADMIN_SESSION_DATABASE_ROLE_INVALID/);
    assert.equal((await db.query(`SELECT has_table_privilege('synapse_transition_api', 'app.admin_web_sessions', 'SELECT') AS allowed`)).rows[0].allowed, false);
    await assert.rejects(pool.query('SELECT * FROM app.user_subjects'), { code: '42501' });

    const ref = 'a'.repeat(20);
    const env = { ADMIN_SESSION_BACKEND: 'supabase', SUPABASE_PROJECT_REF: ref, K_SERVICE: 'synthetic', K_REVISION: 'synthetic',
      ADMIN_SESSION_SUPABASE_URL: `postgresql://synapse_admin_session_api@db.${ref}.supabase.co/postgres?sslmode=verify-full` };
    const password = 'synthetic-test-password';
    const uids = ['session-revoked', 'session-idle', 'session-absolute', 'session-rotate', 'session-regular'];
    for (const uid of uids) {
      await auth.createUser({ uid, email: uid + '@example.invalid', password });
      if (uid !== 'session-regular') await auth.setCustomUserClaims(uid, { role: 'admin' });
    }
    let now = Date.now(), calls = 0, afterSummary;
    const makeRoute = config => createAdminRouteHandlers({ env: config, productionDependencies: () => ({
      auth, now: () => now,
      createSupabaseSessionStore: ({ databaseUrl }) => {
        assert.equal(databaseUrl, env.ADMIN_SESSION_SUPABASE_URL);
        return createSupabaseAdminSessionStore({ pool });
      },
      membershipCsv: { async summary() { calls++; await afterSummary?.(); return { count: 1 }; } },
      template: name => readFile(path.join(__dirname, '../templates/admin', name + '.html'), 'utf8'),
    }) });
    for (const config of [env, { ...env }]) servers.push(await listen(makeRoute(config).adminPages));
    const [writer, reader] = servers;
    const backend = await listen(makeRoute({ ...env }).adminBackend);
    servers.push(backend);
    const viaBackend = (url, options) => backend.request('/?route=' + encodeURIComponent(url), {
      ...options, requestOrigin: new URL(BACKEND_URL).origin,
    });
    const signIn = async (uid, cookie, stream) => {
      const response = await fetch(authEmulatorOrigin + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: uid + '@example.invalid', password, returnSecureToken: true }),
      });
      assert.equal(response.status, 200);
      const options = { cookie, token: (await response.json()).idToken, body: {} };
      return stream ? viaBackend('/admin/session', { ...options, body: { authenticationResultStream: true } })
        : writer.request('/admin/session', options);
    };
    const issue = async (uid, oldCookie, stream = false) => {
      const login = await signIn(uid, oldCookie, stream);
      assert.equal(login.status, 200);
      if (stream) assert.match(login.headers.get('content-type'), /^application\/x-ndjson/);
      assert.equal((await readAuthenticationResponse(login)).role, 'admin');
      const cookie = login.headers.get('set-cookie').split(';')[0];
      const { rows } = await db.query('SELECT * FROM app.admin_web_sessions WHERE session_key = $1', [digest(cookie)]);
      assert.deepEqual(rows, [{ session_key: digest(cookie), user_id: uid, last_activity: String(now), expires_at: String(now + ABSOLUTE_MS) }]);
      return cookie;
    };
    const activity = (cookie, uid) => reader.request('/admin/session/activity', { cookie, body: { uid } });
    const blocked = async (cookie, uid) => {
      const before = calls;
      assert.equal((await reader.request(api, { cookie })).status, 401);
      assert.equal((await viaBackend(api, { cookie })).status, 401);
      assert.equal((await activity(cookie, uid)).status, 401);
      assert.equal(calls, before);
      const document = await reader.request('/admin', { cookie });
      assert.equal(document.status, 200);
      assert.match(document.headers.get('set-cookie'), /Max-Age=0/);
      const html = await document.text();
      assert.match(html, /id="admin-login"/);
      assert.doesNotMatch(html, /id="admin-content"/);
    };

    assert.equal((await signIn('session-regular')).status, 403);
    assert.equal((await reader.request(api)).status, 401);
    const revoked = await issue(uids[0]);
    const valid = await reader.request(api, { cookie: revoked });
    assert.equal(valid.status, 200);
    assert.equal((await valid.json()).count, 1);
    assert.match(await (await reader.request('/admin', { cookie: revoked })).text(), /data-admin-uid="session-revoked"/);
    assert.equal((await reader.request('/admin/settings', { cookie: revoked })).status, 403);

    // 이미 승인된 읽기는 마치되 다음 요청은 두 진입점에서 모두 거부한다.
    afterSummary = () => auth.setCustomUserClaims(uids[0], {});
    const interrupted = await reader.request(api, { cookie: revoked });
    assert.equal(interrupted.status, 200);
    assert.equal((await interrupted.json()).count, 1);
    afterSummary = undefined;
    await blocked(revoked, uids[0]);

    const idle = await issue(uids[1]);
    now += IDLE_MS - 1;
    assert.equal((await activity(idle, 'wrong-uid')).status, 401);
    assert.equal((await activity(idle, uids[1])).status, 204);
    now += IDLE_MS;
    const store = createSupabaseAdminSessionStore({ pool });
    assert.equal(await store.touch(digest(idle), uids[1], now), false);
    await blocked(idle, uids[1]);

    const absolute = await issue(uids[2]);
    const expiry = now + ABSOLUTE_MS;
    for (let at = now + IDLE_MS - 1; at < expiry; at += IDLE_MS - 1) {
      now = at;
      assert.equal((await activity(absolute, uids[2])).status, 204);
    }
    now = expiry;
    assert.equal(await store.touch(digest(absolute), uids[2], now), false);
    await blocked(absolute, uids[2]);

    const previous = await issue(uids[2]);
    const rotated = await issue(uids[3], previous, true);
    await blocked(previous, uids[2]);
    assert.equal((await reader.request(api, { cookie: rotated })).status, 200);
    assert.equal((await viaBackend(api, { cookie: rotated })).status, 200);
    // 다른 인스턴스에서 조회 중 로그아웃하면 최종 SQL 세션 조회가 결과를 차단한다.
    afterSummary = async () => {
      assert.equal((await reader.request('/admin/session/logout', { cookie: rotated, body: {} })).status, 204);
    };
    const loggedOut = await viaBackend(api, { cookie: rotated });
    assert.equal(loggedOut.status, 401);
    assert.deepEqual(await loggedOut.json(), { success: false });
    afterSummary = undefined;
    await blocked(rotated, uids[3]);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM app.admin_web_sessions')).rows[0].count, 0);

    env.ADMIN_SESSION_BACKEND = 'legacy';
    assert.equal((await writer.request(api, { cookie: rotated })).status, 503);
  } finally {
    await Promise.all(servers.map(server => server.close()));
    await pool.end();
    await db.end();
    await authEmulator.close();
  }
});
