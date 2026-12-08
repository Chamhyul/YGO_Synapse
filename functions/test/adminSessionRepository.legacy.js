'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sessionModule = require('../services/adminPageSession');
const transportModule = require('../services/adminTransport');
const storageConfig = require('../config/userStorage');
const { resolveRtdbConfig } = storageConfig;
const { load, loadRoutes, request, response } = require('./adminSessionRepositoryFixture.cjs');

function firestoreFixture() {
  const rows = new Map(), operations = [];
  const reference = key => ({ key,
    async get() { operations.push(['get', key]); return { exists: rows.has(key), data: () => rows.get(key) }; },
    async set(value) { operations.push(['set', key, value]); rows.set(key, value); },
    async delete() { operations.push(['delete', key]); rows.delete(key); },
  });
  const db = {
    collection(name) { assert.equal(name, 'AdminWebSessions'); return { doc: reference }; },
    async runTransaction(callback) {
      operations.push(['transaction']);
      return callback({ get: ref => ref.get(), update(ref, value) { rows.set(ref.key, { ...rows.get(ref.key), ...value }); } });
    },
  };
  return { db, rows, operations };
}

const demoEnvironment = () => ({ USER_STORAGE_BACKEND: 'rtdb', NODE_ENV: 'test', GCLOUD_PROJECT: 'demo-admin-sessions',
  FIREBASE_DATABASE_EMULATOR_HOST: 'emulators:9000',
  USER_DATABASE_URL: 'http://emulators:9000/?ns=demo-admin-sessions-default-rtdb' });
function repository(env, runtime, firebase) {
  return load('services/adminSessionRepository.js', {
    './adminPageSession': sessionModule,
    '../config/membershipDriveSync': require('../config/membershipDriveSync'),
    '../config/userStorage': { ...storageConfig, resolveUserStorageConfig: input => storageConfig.resolveUserStorageConfig(input || env) },
    ...(runtime ? { './userStorageRuntime': runtime } : {}),
    ...(firebase ? { '../config/firebase': firebase } : {}),
  }, env);
}

test('기본·명시적 storage 관리자 세션은 기존 Firestore 문서와 트랜잭션 계약을 유지한다', async () => {
  for (const backend of [undefined, '', 'storage']) {
    const data = firestoreFixture();
    const store = repository({ USER_STORAGE_BACKEND: backend }, undefined, { db: data.db }).getAdminSessionStore();
    const value = { uid: 'synthetic-owner', lastActivity: 1000, expiresAt: 99999999 };
    assert.equal(await store.get('synthetic-hash'), undefined);
    await store.set('synthetic-hash', value);
    assert.deepEqual(await store.get('synthetic-hash'), value);
    assert.equal(await store.touch('synthetic-hash', 'another-user', 1200), false);
    assert.equal(await store.touch('synthetic-hash', value.uid, 1200), true);
    assert.equal((await store.get('synthetic-hash')).lastActivity, 1200);
    assert.equal(await store.touch('synthetic-hash', value.uid, 1200 + sessionModule.IDLE_MS), false);
    await store.remove('synthetic-hash');
    assert.equal(await store.touch('synthetic-hash', value.uid, 1300), false);
    assert.equal(await store.get('synthetic-hash'), undefined);
    assert.equal(data.rows.size, 0);
    assert.ok(data.operations.some(operation => operation[0] === 'transaction'));
  }
});

test('잘못된 관리자 backend와 RTDB 설정은 기존 Firebase 또는 메모리로 대체하지 않는다', () => {
  assert.throws(() => repository({ USER_STORAGE_BACKEND: 'unknown' }).getAdminSessionStore(), {
    code: 'USER_STORAGE_CONFIG_INVALID',
  });
  for (const change of [{ NODE_ENV: 'production' }, { GCLOUD_PROJECT: 'real-project' },
    { FIREBASE_DATABASE_EMULATOR_HOST: undefined }, { USER_DATABASE_URL: 'https://real-project.firebaseio.com' }]) {
    const env = { ...demoEnvironment(), ...change };
    const api = repository(env, { getRtdbUserStorage() { resolveRtdbConfig(env); throw Error('설정 거부 전에 저장소를 만들 수 없습니다.'); } });
    assert.throws(api.getAdminSessionStore, { code: 'USER_STORAGE_CONFIG_INVALID' });
  }
  const unavailable = repository(demoEnvironment(), { getRtdbUserStorage: () => ({}) });
  assert.throws(unavailable.getAdminSessionStore, { code: 'USER_STORAGE_CONFIG_INVALID' });
});

test('RTDB 세션 메서드는 매번 설정을 검사하고 조건부 삭제 관측값을 그대로 전달한다', async () => {
  let checks = 0;
  const calls = [], observation = { uid: 'synthetic-owner', lastActivity: 1, expiresAt: 99 };
  const adminSessions = Object.fromEntries(['get', 'set', 'remove', 'touch'].map(method => [method, async (...args) => {
    calls.push([method, ...args]); return method === 'get' ? observation : true;
  }]));
  const env = demoEnvironment();
  const store = repository(env, { getRtdbUserStorage() { checks++; resolveRtdbConfig(env); return { adminSessions }; } }).getAdminSessionStore();
  assert.equal(checks, 1);
  assert.equal(await store.get('hash'), observation);
  await store.set('hash', observation);
  await store.remove('hash', observation);
  await store.touch('hash', 'synthetic-owner', 2);
  assert.equal(checks, 5);
  assert.deepEqual(calls, [['get', 'hash'], ['set', 'hash', observation], ['remove', 'hash', observation], ['touch', 'hash', 'synthetic-owner', 2]]);
  env.NODE_ENV = 'production';
  await assert.rejects(store.get('hash'), { code: 'USER_STORAGE_CONFIG_INVALID' });
  assert.equal(calls.length, 4);
});

test('캐시된 세션 저장소는 backend 변경과 연결 종료 뒤 다른 저장소로 넘어가지 않는다', async () => {
  const env = demoEnvironment(), calls = [];
  let failure;
  const store = repository(env, { getRtdbUserStorage() {
    if (failure) throw failure;
    return { adminSessions: { get: async key => { calls.push(key); return undefined; } } };
  } }).getAdminSessionStore();
  await store.get('hash');
  for (const code of ['USER_STORAGE_CONNECTION_CLOSED', 'USER_STORAGE_WRITE_AMBIGUOUS']) {
    failure = Object.assign(Error('합성 연결 오류'), { code });
    await assert.rejects(store.get('hash'), { code });
  }
  failure = undefined;
  env.USER_STORAGE_BACKEND = 'storage';
  for (const method of ['get', 'set', 'remove', 'touch']) {
    await assert.rejects(store[method]('hash'), { code: 'USER_STORAGE_CONFIG_INVALID' });
  }
  assert.deepEqual(calls, ['hash']);
});

test('별도로 주입한 관리자 env도 실제 공유 저장소와 backend·RTDB 대상이 같아야 한다', () => {
  const env = demoEnvironment(), calls = [];
  const api = repository(env, { getRtdbUserStorage() {
    calls.push('runtime'); return { adminSessions: {} };
  } });
  api.getAdminSessionStore({ env: { ...env } });
  assert.deepEqual(calls, ['runtime']);
  const other = { ...env, GCLOUD_PROJECT: 'demo-another-admin',
    USER_DATABASE_URL: 'http://emulators:9000/?ns=demo-another-admin-default-rtdb' };
  for (const input of [other, { USER_STORAGE_BACKEND: 'storage' }]) {
    assert.throws(() => api.getAdminSessionStore({ env: input }), { code: 'USER_STORAGE_CONFIG_INVALID' });
  }
  assert.deepEqual(calls, ['runtime']);
});

function configuredFixture(backend = 'rtdb') {
  const env = backend === 'rtdb' ? demoEnvironment() : { USER_STORAGE_BACKEND: backend };
  const calls = [], now = 1000;
  let configFailure;
  const memory = sessionModule.createMemoryStore();
  const firestore = firestoreFixture();
  const api = repository(env, backend === 'rtdb' ? { getRtdbUserStorage() {
    if (configFailure) throw configFailure;
    resolveRtdbConfig(env);
    return { adminSessions: memory };
  } } : undefined, backend === 'rtdb' ? undefined : { db: firestore.db });
  const handler = api.createConfiguredAdminPageHandler({
    auth: {
      verifyIdToken: async (token, revoked) => { assert.equal(token, 'synthetic-token'); assert.equal(revoked, false); return { uid: 'synthetic-owner' }; },
      getUser: async uid => ({ uid, customClaims: { role: 'owner' } }),
      createSessionCookie: async () => 'synthetic-cookie',
      verifySessionCookie: async (cookie, revoked) => { assert.equal(cookie, 'synthetic-cookie'); assert.equal(revoked, false); return { uid: 'synthetic-owner' }; },
    },
    template: async () => '<html><title></title><body><section id="admin-login"></section><main id="admin-content" data-admin-title="관리자"><a id="admin-settings" hidden></a></main></body></html>',
    now: () => now,
    getErrorSummary: async () => { calls.push('errors'); return {}; },
    getTrafficSummary: async () => { calls.push('traffic'); return {}; },
    notices: { list: async () => { calls.push('notices'); return {}; } },
    membershipCsv: { summary: async () => { calls.push('membership'); return {}; } },
  });
  return { env, calls, firestore, failConfig(error) { configFailure = error; },
    async call(url, options) { const res = response(); await handler(request(url, options), res); return res; },
  };
}

test('RTDB 설정 handler는 CSV를 포함한 명시적 관리 서비스를 연결한다', async () => {
  const fixture = configuredFixture();
  const login = await fixture.call('/admin/session', { method: 'POST', headers: { authorization: 'Bearer synthetic-token' } });
  assert.equal(login.code, 200);
  assert.deepEqual(login.body, { success: true, role: 'owner' });
  assert.match(login.headers['set-cookie'], /__session=synthetic-cookie; Path=\/admin; HttpOnly; SameSite=Strict$/);
  const headers = { cookie: '__session=synthetic-cookie' };
  assert.match((await fixture.call('/admin', { headers })).body, /data-admin-role="owner"/);
  assert.equal((await fixture.call('/admin/session/activity', { method: 'POST', headers, body: { uid: 'synthetic-owner' } })).code, 204);
  for (const route of ['/admin/api/errors', '/admin/api/traffic', '/admin/api/notices']) {
    const result = await fixture.call(route, { headers });
    assert.equal(result.code, 200, route);
    assert.deepEqual(result.body, { success: true });
  }
  const membership = await fixture.call('/admin/api/membership-csv', { headers });
  assert.equal(membership.code, 200);
  assert.deepEqual(membership.body, { success: true });
  // 홈 최초 통계 두 건과 이후 명시적인 각 API 요청을 구분한다.
  assert.deepEqual(fixture.calls, ['traffic', 'errors', 'errors', 'traffic', 'notices', 'membership']);
  assert.equal((await fixture.call('/admin/session/logout', { method: 'POST', headers })).code, 204);
});

test('기본 설정 handler는 기존 주입 관리 API와 Firestore 저장 동작을 유지한다', async () => {
  const fixture = configuredFixture('storage');
  assert.equal((await fixture.call('/admin/session', { method: 'POST', headers: { authorization: 'Bearer synthetic-token' } })).code, 200);
  const headers = { cookie: '__session=synthetic-cookie' };
  for (const route of ['/admin/api/errors', '/admin/api/traffic', '/admin/api/notices', '/admin/api/membership-csv']) {
    assert.equal((await fixture.call(route, { headers })).code, 200, route);
  }
  assert.deepEqual(fixture.calls, ['errors', 'traffic', 'notices', 'membership']);
  assert.equal(fixture.firestore.rows.size, 1);
});

test('생성된 RTDB handler도 다음 인증 요청에서 설정 변경을 거부하고 원문을 숨긴다', async () => {
  const fixture = configuredFixture();
  await fixture.call('/admin/session', { method: 'POST', headers: { authorization: 'Bearer synthetic-token' } });
  fixture.failConfig(Object.assign(Error('private-config-must-not-leak'), { code: 'USER_STORAGE_CONFIG_INVALID' }));
  const headers = { cookie: '__session=synthetic-cookie' };
  const page = await fixture.call('/admin', { headers });
  assert.equal(page.code, 503);
  assert.doesNotMatch(page.body, /id="admin-content"|private-config-must-not-leak/);
  const activity = await fixture.call('/admin/session/activity', { method: 'POST', headers, body: { uid: 'synthetic-owner' } });
  assert.equal(activity.code, 503);
  assert.deepEqual(activity.body, { success: false, code: 'ADMIN_SESSION_UNAVAILABLE' });
  assert.deepEqual(fixture.calls, []);
});

test('일반 관리자 export의 승인된 RTDB 운영 분기는 CSV selector를 포함한 관리 서비스를 준비한다', async () => {
  // 운영 대상은 단위 검사에서만 합성 설정으로 주입하며 SDK와 서비스도 모두 모의 객체다.
  const runtimeFactory = load('services/adminPageRuntime.js', {
    './adminRequestTiming': require('../services/adminRequestTiming'),
    '../config/userStorage': { resolveUserStorageConfig: () => ({ mode: 'production', projectId: 'synthetic-project',
      targetId: 'synthetic-target', instanceId: 'synthetic-instance', location: 'us-central1',
      databaseURL: 'https://synthetic-instance.firebaseio.com/' }) },
    './adminSessionRepository': { createConfiguredAdminPageHandler: () => assert.fail('합성 처리기를 주입해야 합니다.') },
    './adminTransport': transportModule,
  }).createAdminRouteHandlers;
  const routes = loadRoutes({ USER_STORAGE_BACKEND: 'rtdb' }, runtimeFactory);
  assert.equal((await routes.call('adminPages', '/admin')).code, 200);
  assert.equal((await routes.call('adminBackend', '/adminBackend?route=%2Fadmin')).code, 200);
  assert.equal(routes.dependencies.length, 1);
  assert.ok(routes.dependencies[0].auth);
  assert.ok(routes.dependencies[0].notices);
  assert.equal(typeof routes.dependencies[0].getErrorSummary, 'function');
  assert.equal(typeof routes.dependencies[0].getTrafficSummary, 'function');
  assert.ok(routes.dependencies[0].membershipCsv);
  assert.ok(routes.calls.includes('membership'));
  assert.ok(routes.calls.includes('membership-module'));
  assert.ok(routes.calls.includes('membership-store'));
});
