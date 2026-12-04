'use strict';

const assert = require('node:assert/strict');
const { randomBytes, createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { Pool } = require('pg');
const { FieldValue } = require('firebase-admin/firestore');
const { open } = require('../../integration/user-migration/connection.cjs');
const { createUserInventoryWriterBinding } = require('../services/userInventoryWriterRepository');
const { moveAdminSessions } = require('../services/adminSessionCutover');
const { createAdminPageHandler, ABSOLUTE_MS, IDLE_MS } = require('../services/adminPageSession');
const { createSupabaseAdminSessionStore } = require('../services/supabaseAdminSessions');
const { encodeKey } = require('../services/user-storage/codec');

const api = '/admin/api/membership-csv';
const hash = cookie => createHash('sha256').update(decodeURIComponent(cookie.slice(10))).digest('hex');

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
    request(url, cookie, body, token) {
      return fetch(origin + url, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { origin, 'content-type': 'application/json',
          ...(cookie ? { cookie } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    },
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}

test('Firestore와 RTDB의 활성 원본에서 유효한 관리자 세션만 승계한다', async t => {
  const url = new URL(process.env.TEST_ADMIN_DATABASE_URL);
  assert.equal(url.hostname, 'database-test');
  assert.equal(url.pathname, '/demo_synapse_transition_test');
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-user-migration');
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, 'emulators:9099');
  const db = new Pool({ connectionString: url.href });
  url.username = 'synapse_admin_session_api';
  const target = new Pool({ connectionString: url.href });
  url.username = 'synapse_admin_session_import_api';
  const importer = new Pool({ connectionString: url.href });
  try {
    await db.query("CREATE ROLE synapse_admin_session_api LOGIN PASSWORD 'local_test_only' IN ROLE synapse_admin_session_store");
    await db.query("CREATE ROLE synapse_admin_session_import_api LOGIN PASSWORD 'local_test_only' IN ROLE synapse_admin_session_importer");
    const store = createSupabaseAdminSessionStore({ pool: target });
    for (const backend of ['legacy', 'rtdb']) await t.test(backend, async () => {
      await db.query('TRUNCATE app.admin_web_sessions, app.admin_session_cutover');
      const runId = randomBytes(16).toString('hex');
      const connection = open(runId), { auth } = connection;
      const servers = [];
      try {
        const binding = createUserInventoryWriterBinding({
          db: connection.db, database: connection.targetDatabase, bucket: connection.bucket,
          runId, config: connection.config, FieldValue,
          migration: { prepareInventoryV2: async () => {}, inventoryMigrationStatus: () => ({ status: 'complete' }) },
        });
        binding.auth = auth;
        await binding.initialize();
        if (backend === 'rtdb') {
          const original = await binding.transition.route();
          await binding.transition.copy(original);
          await binding.transition.drain(original);
          await binding.transition.activate(original);
        }
        const route = await binding.transition.route();
        assert.equal(route.backend, backend);
        let now = Date.now();
        const options = { auth, now: () => now, membershipCsv: { summary: async () => ({ count: 1 }) },
          template: name => readFile(path.join(__dirname, '../templates/admin', name + '.html'), 'utf8') };
        const legacy = await listen(createAdminPageHandler({ ...options, store: binding.adminSessions }));
        servers.push(legacy);
        const fixture = {};
        async function issue(label, offset = 0) {
          const uid = runId + '-' + label, email = uid + '@example.invalid', password = 'synthetic-password';
          await auth.createUser({ uid, email, password });
          await auth.setCustomUserClaims(uid, { role: 'admin' });
          const signIn = await fetch('http://emulators:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ email, password, returnSecureToken: true }),
          });
          assert.equal(signIn.status, 200);
          const time = now = Date.now() - offset;
          const login = await legacy.request('/admin/session', undefined, {}, (await signIn.json()).idToken);
          assert.equal(login.status, 200);
          const cookie = login.headers.get('set-cookie').split(';')[0];
          fixture[label] = { uid, cookie, key: hash(cookie), time };
        }
        await issue('active');
        await issue('after-cutover');
        await issue('idle', IDLE_MS + 10000);
        await issue('absolute', ABSOLUTE_MS + 10000);
        await issue('role-revoked');
        await issue('token-revoked');
        await issue('logged-out');
        now = Date.now();
        assert.equal((await legacy.request(api, fixture.active.cookie)).status, 200);
        assert.equal((await legacy.request('/admin/session/logout', fixture['logged-out'].cookie, {})).status, 204);
        await auth.setCustomUserClaims(fixture['role-revoked'].uid, {});
        await delay(1100);
        await auth.revokeRefreshTokens(fixture['token-revoked'].uid);
        // 비활성 저장소에 남은 동일 쿠키의 로그아웃 전 행은 무시한다.
        const stale = fixture['logged-out'];
        const other = backend === 'legacy' ? 'rtdb' : 'legacy';
        const entry = { key: 'session/' + stale.key, exists: true, token: '0',
          value: { uid: stale.uid, lastActivity: stale.time, expiresAt: stale.time + ABSOLUTE_MS } };
        await binding.sessionAdapters[other].apply(randomBytes(16).toString('hex'), entry,
          await binding.sessionAdapters[other].read(entry.key));
        const readSource = () => backend === 'legacy'
          ? connection.db.collection('AdminWebSessions').doc(fixture.active.key).get().then(doc => doc.data())
          : connection.targetDatabase.ref('adminSessions/' + encodeKey(fixture.active.key)).get().then(snapshot => snapshot.val());
        const sourceBefore = await readSource();
        assert.ok(sourceBefore);
        const request = { binding, backend, epoch: route.epoch, pool: importer };
        const preview = await moveAdminSessions(request);
        assert.deepEqual(preview, { status: 'preview', backend, epoch: route.epoch, scanned: 7, deleted: 1, expired: 2, unauthorized: 2, eligible: 2 });
        assert.equal((await db.query('SELECT count(*)::int AS count FROM app.admin_web_sessions')).rows[0].count, 0);
        await assert.rejects(moveAdminSessions({ ...request, apply: true, writersDrained: true }), { code: 'ADMIN_SESSION_CUTOVER_SOURCE_NOT_DRAINED' });
        await binding.transition.drain(route);
        const apply = () => moveAdminSessions({ ...request, apply: true, writersDrained: true });
        const occupiedKey = 'f'.repeat(64);
        await store.set(occupiedKey, { uid: 'synthetic-target', lastActivity: now, expiresAt: now + ABSOLUTE_MS });
        await assert.rejects(apply(), { code: 'ADMIN_SESSION_CUTOVER_TARGET_NOT_EMPTY' });
        await store.remove(occupiedKey);
        const outcomes = await Promise.all([apply(), apply()]);
        assert.deepEqual(outcomes.map(result => result.status).sort(), ['already_applied', 'applied']);
        assert.ok(outcomes.every(result => result.imported === 2));
        assert.deepEqual(await readSource(), sourceBefore);
        assert.deepEqual((await db.query('SELECT session_key FROM app.admin_web_sessions ORDER BY session_key')).rows.map(row => row.session_key),
          [fixture.active.key, fixture['after-cutover'].key].sort());
        assert.deepEqual(await store.get(fixture.active.key), { uid: fixture.active.uid, lastActivity: fixture.active.time,
          expiresAt: fixture.active.time + ABSOLUTE_MS });

        const postgres = await listen(createAdminPageHandler({ ...options, store }));
        servers.push(postgres);
        const active = fixture.active.cookie;
        assert.equal((await postgres.request(api, active)).status, 200);
        assert.ok((await (await postgres.request('/admin/cards', active)).text()).includes(`data-admin-uid="${fixture.active.uid}"`));
        for (const label of ['idle', 'absolute', 'role-revoked', 'token-revoked', 'logged-out']) {
          assert.equal((await postgres.request(api, fixture[label].cookie)).status, 401);
        }
        await auth.setCustomUserClaims(fixture['after-cutover'].uid, {});
        assert.equal((await postgres.request(api, fixture['after-cutover'].cookie)).status, 401);
        assert.equal((await postgres.request('/admin/session/logout', active, {})).status, 204);
        assert.equal((await apply()).status, 'already_applied');
        await assert.rejects(moveAdminSessions({ ...request, epoch: route.epoch + 1, apply: true, writersDrained: true }),
          { code: 'ADMIN_SESSION_CUTOVER_SOURCE_MISMATCH' });
        assert.equal((await postgres.request(api, active)).status, 401);
        await assert.rejects(importer.query(`INSERT INTO app.admin_web_sessions VALUES ($1, 'synthetic-stale', $2, $3)`,
          [fixture.active.key, now, now + ABSOLUTE_MS]), { code: '42501' });
      } finally {
        await Promise.all(servers.map(server => server.close()));
        await connection.close();
      }
    });
  } finally {
    await Promise.all([db.end(), target.end(), importer.end()]);
  }
});
