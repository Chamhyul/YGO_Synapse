'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { load, loadRoutes } = require('./adminSessionRepositoryFixture.cjs');

test('Supabase 관리자 세션 전환 후 공지는 동결된 writer를 거치지 않는다', () => {
  const env = { USER_PROFILE_WRITER_MODE: 'production', ADMIN_SESSION_BACKEND: 'supabase' };
  const notices = { source: 'existing-storage' };
  const writerBinding = { notices: { source: 'frozen-writer' } };
  const api = load('services/adminSessionRepository.js', {
    './adminPageSession': { createAdminPageHandler: options => options },
    './userWriterSelection': { selectProductionWriter: () => writerBinding },
    '../config/adminSessionStorage': {
      resolveSupabaseAdminSessionConfig: settings => settings.ADMIN_SESSION_BACKEND === 'supabase' ? {} : null,
    },
    '../config/membershipDriveSync': { resolveSupabaseRosterConfig: () => ({}) },
    './adminMembershipCsv': { createAdminSupabaseMembershipCsv: () => ({}) },
  }, env);
  const options = { env, sessionStore: () => ({}) };
  assert.equal(api.createConfiguredAdminPageHandler({ notices }, options).notices, notices);
  env.ADMIN_SESSION_BACKEND = 'legacy';
  assert.equal(api.createConfiguredAdminPageHandler({ notices }, options).notices, writerBinding.notices);
});

test('일반 관리자 export는 RTDB·알 수 없는 backend를 운영 proxy와 직접 handler 앞에서 거부한다', async () => {
  for (const backend of ['rtdb', 'unknown']) {
    for (const emulator of [undefined, 'emulators:9000']) {
      const routes = loadRoutes({ USER_STORAGE_BACKEND: backend, FIREBASE_DATABASE_EMULATOR_HOST: emulator });
      for (const [name, url] of [['adminPages', '/admin'], ['adminBackend', '/adminBackend?route=%2Fadmin']]) {
        const result = await routes.call(name, url);
        assert.equal(result.code, 503);
        assert.deepEqual(result.body, { success: false });
        assert.equal(result.headers['cache-control'], 'private, no-store');
      }
      assert.deepEqual(routes.calls, []);
    }
  }
});

test('기본 관리자 export의 운영 직접 처리와 로컬 proxy 및 backend 에뮬레이터 차단은 유지된다', async () => {
  for (const backend of [undefined, '', 'storage']) {
    const production = loadRoutes({ USER_STORAGE_BACKEND: backend });
    assert.deepEqual((await production.call('adminPages', '/admin')).body, { source: 'production' });
    assert.deepEqual((await production.call('adminBackend', '/adminBackend?route=%2Fadmin')).body, { source: 'production' });
    assert.equal(production.calls.filter(value => value === 'create-production').length, 1);
    assert.equal(production.calls.filter(value => value === 'production').length, 2);
    const local = loadRoutes({ USER_STORAGE_BACKEND: backend, FIREBASE_DATABASE_EMULATOR_HOST: 'emulators:9000' });
    assert.deepEqual((await local.call('adminPages', '/admin')).body, { source: 'proxy' });
    assert.equal((await local.call('adminBackend', '/adminBackend?route=%2Fadmin')).code, 503);
    assert.deepEqual(local.calls, ['proxy']);
  }
});

test('이미 생성된 관리자 export도 runtime backend 변경 뒤 운영 handler를 재호출하지 않는다', async () => {
  const env = { USER_STORAGE_BACKEND: 'storage' }, routes = loadRoutes(env);
  await routes.call('adminPages', '/admin');
  const before = [...routes.calls];
  env.USER_STORAGE_BACKEND = 'rtdb';
  assert.equal((await routes.call('adminPages', '/admin')).code, 503);
  assert.equal((await routes.call('adminBackend', '/adminBackend?route=%2Fadmin')).code, 503);
  assert.deepEqual(routes.calls, before);
});
