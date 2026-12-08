'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdminRouteHandlers } = require('../services/adminPageRuntime');

const demoEnvironment = () => ({ USER_STORAGE_BACKEND: 'rtdb', NODE_ENV: 'test', GCLOUD_PROJECT: 'demo-admin-runtime',
  FIREBASE_DATABASE_EMULATOR_HOST: 'emulators:9000',
  USER_DATABASE_URL: 'http://emulators:9000/?ns=demo-admin-runtime-default-rtdb' });
function supabaseEnvironment() {
  const projectRef = 'a'.repeat(20);
  return {
    K_SERVICE: 'synthetic-admin', K_REVISION: 'synthetic-admin-1',
    SUPABASE_PROJECT_REF: projectRef,
    ADMIN_SESSION_BACKEND: 'supabase',
    ADMIN_SESSION_SUPABASE_URL: `postgresql://synapse_admin_session_api@db.${projectRef}.supabase.co/postgres?sslmode=verify-full`,
    MEMBERSHIP_DRIVE_ROSTER_BACKEND: 'supabase',
    MEMBERSHIP_DRIVE_SUPABASE_URL: `postgresql://synapse_roster_api@db.${projectRef}.supabase.co/postgres?sslmode=verify-full`,
  };
}
function response() {
  return { code: 200, headers: {}, set(key, value) { this.headers[key.toLowerCase()] = value; return this; },
    status(code) { this.code = code; return this; }, json(value) { this.body = value; return this; } };
}
async function call(handlers, name = 'adminPages', url = '/admin') {
  const req = { url, originalUrl: url, method: 'GET', protocol: 'http', headers: { host: 'localhost:5005' } };
  const res = response(); await handlers[name](req, res); return { req, res };
}
test('일반 export 구성의 RTDB 에뮬레이터·미등록 운영 설정은 SDK 의존성과 proxy 생성 전에 닫힌다', async () => {
  const forbidden = () => assert.fail('운영 서비스 또는 proxy를 호출할 수 없습니다.');
  for (const env of [demoEnvironment(), { USER_STORAGE_BACKEND: 'unknown' },
    { USER_STORAGE_BACKEND: 'rtdb', USER_STORAGE_MODE: 'production', NODE_ENV: 'production',
      GCLOUD_PROJECT: 'synthetic-project', USER_DATABASE_URL: 'https://synthetic-project.firebaseio.com' }]) {
    const handlers = createAdminRouteHandlers({ env, productionDependencies: forbidden, proxy: forbidden, createPageHandler: forbidden });
    for (const [name, url] of [['adminPages', '/admin'], ['adminBackend', '/adminBackend?route=%2Fadmin']]) {
      const { res } = await call(handlers, name, url);
      assert.equal(res.code, 503); assert.deepEqual(res.body, { success: false });
      assert.equal(res.headers['cache-control'], 'private, no-store');
    }
  }
});

test('관리자 의존성·handler·proxy의 비동기 실패도 원문 없이 503으로 닫힌다', async () => {
  const fail = async () => { throw new Error('synthetic-private-failure'); };
  const configurations = [
    { env: supabaseEnvironment(), productionDependencies: fail },
    { env: supabaseEnvironment(), productionDependencies: () => ({}), createPageHandler: () => fail },
    { env: { FUNCTIONS_EMULATOR: 'true' }, proxy: fail },
  ];
  for (const configuration of configurations) {
    const handlers = createAdminRouteHandlers(configuration);
    const { res } = await call(handlers);
    assert.equal(res.code, 503); assert.deepEqual(res.body, { success: false });
    assert.doesNotMatch(JSON.stringify(res), /synthetic-private-failure/);
  }
});

test('동시 관리자 요청은 Supabase 의존성을 한 번만 준비하고 세션 저장소 변경을 거부한다', async () => {
  let prepared = 0, handled = 0;
  const env = supabaseEnvironment();
  const handlers = createAdminRouteHandlers({
    env,
    async productionDependencies({ backend }) {
      assert.equal(backend, 'supabase');
      prepared++;
      return {};
    },
    createPageHandler: () => (_req, res) => {
      handled++;
      return res.json({ success: true });
    },
  });
  const responses = await Promise.all([call(handlers), call(handlers), call(handlers)]);
  assert.deepEqual(responses.map(({ res }) => res.code), [200, 200, 200]);
  assert.equal(prepared, 1);
  const role = `synapse_admin_session_api.${env.SUPABASE_PROJECT_REF}`;
  env.ADMIN_SESSION_SUPABASE_URL = `postgresql://${role}@synthetic.pooler.supabase.com/postgres?sslmode=verify-full`;
  assert.equal((await call(handlers)).res.code, 503);
  assert.equal(handled, 3);
});

test('운영 관리자 첫 결과 중계는 명시적 세션 발급에만 선택하고 문서·구형 JSON은 기존 handler를 사용한다', async () => {
  let direct = 0, relayed = 0;
  const handlers = createAdminRouteHandlers({ env: supabaseEnvironment(), productionDependencies: () => ({}),
    createPageHandler: () => (_req, res) => { direct++; return res.json({ success: true }); },
    authenticationProxy: (_req, res) => { relayed++; return res.json({ success: true }); } });
  const req = body => ({ method: 'POST', url: '/admin/session', headers: {}, body });
  await handlers.adminPages(req({ authenticationResultStream: true }), response());
  assert.equal(relayed, 1); assert.equal(direct, 0);
  await handlers.adminPages(req({}), response());
  await call(handlers); assert.equal(relayed, 1); assert.equal(direct, 2);
});
