'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { getApps } = require('firebase-admin/app');
const { resolveRtdbConfig, resolveProductionRtdbConfig, resolveUserStorageConfig,
  createUserStorageConnection, createConfiguredUserStorageConnection } = require('../config/userStorage');

const fixture = {
  NODE_ENV: 'test', USER_STORAGE_BACKEND: 'rtdb', GCLOUD_PROJECT: 'demo-user-storage',
  FIREBASE_DATABASE_EMULATOR_HOST: 'emulators:9000',
  USER_DATABASE_URL: 'http://emulators:9000?ns=demo-user-storage-default-rtdb',
};
const invalid = { code: 'USER_STORAGE_CONFIG_INVALID' };

test('RTDB 준비 연결은 같은 demo namespace와 명시된 로컬 주소만 받는다', () => {
  const before = { ...fixture };
  const config = resolveRtdbConfig(fixture);
  assert.equal(config.databaseURL, 'http://emulators:9000/?ns=demo-user-storage-default-rtdb');
  assert.equal(config.projectId, fixture.GCLOUD_PROJECT);
  assert.equal(config.mode, 'emulator');
  assert.ok(Object.isFrozen(config));
  assert.deepEqual(fixture, before);
  for (const host of ['localhost:9000', '127.0.0.1:9000', '[::1]:9000']) {
    assert.equal(resolveRtdbConfig({ ...fixture, FIREBASE_DATABASE_EMULATOR_HOST: host,
      USER_DATABASE_URL: `http://${host}/?ns=demo-user-storage-default-rtdb` }).emulatorHost, host);
  }
});

const target = Object.freeze({ id: 'synthetic-user-data', projectId: 'synthetic-runtime',
  instanceId: 'synthetic-user-data', location: 'asia-southeast1',
  databaseURL: 'https://synthetic-user-data.asia-southeast1.firebasedatabase.app/' });
const production = () => ({ USER_STORAGE_MODE: 'production', USER_STORAGE_BACKEND: 'rtdb', NODE_ENV: 'production',
  USER_STORAGE_TARGET: target.id, GCLOUD_PROJECT: target.projectId, USER_DATABASE_URL: target.databaseURL,
  K_SERVICE: 'synthetic-function', K_REVISION: 'synthetic-function-revision' });

test('기본 선택기는 기존 emulator를 유지하고 실제 운영 대상 미등록 상태에서는 SDK 연결을 거부한다', () => {
  assert.equal(resolveUserStorageConfig(fixture).mode, 'emulator');
  assert.equal(resolveUserStorageConfig({ ...fixture, USER_STORAGE_MODE: 'emulator' }).mode, 'emulator');
  assert.throws(() => resolveUserStorageConfig({ ...fixture, USER_STORAGE_MODE: 'invalid' }), invalid);
  assert.throws(() => resolveUserStorageConfig(production()), invalid);
  assert.throws(() => resolveProductionRtdbConfig(production()), invalid);
  const original = { ...process.env }, before = getApps().map(app => app.name);
  try {
    Object.assign(process.env, production());
    assert.throws(createConfiguredUserStorageConnection, invalid);
    assert.deepEqual(getApps().map(app => app.name), before);
  } finally {
    for (const key of Object.keys(process.env)) if (!Object.hasOwn(original, key)) delete process.env[key];
    Object.assign(process.env, original);
  }
});

function connectionFixture(env) {
  const dependencies = [], app = {}, database = {};
  let appName;
  const filename = path.join(__dirname, '../config/userStorage.js'), loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = name => {
    if (name === '__synthetic_env__') return env;
    dependencies.push(name);
    if (name === './userStorageTargets') return { PRODUCTION_TARGETS: [] };
    if (name === 'node:crypto') return { randomUUID: () => 'synthetic-unique-app' };
    if (name === 'firebase-admin/app') return {
      initializeApp(_options, name) { appName = name; return app; },
    };
    if (name === 'firebase-admin/database') return { getDatabase(value) {
      assert.equal(value, app);
      return database;
    } };
    assert.fail(`SDK 또는 인증 의존성 추가 접근 금지: ${name}`);
  };
  loaded._compile(`const process = { env: require('__synthetic_env__') };\n${fs.readFileSync(filename, 'utf8')}`, filename);
  return { dependencies, loaded: loaded.exports, getAppName: () => appName };
}

test('시험 전용 생성기는 production을 거부하고 미등록 운영 대상은 SDK·인증 의존성을 로드하지 않는다', () => {
  for (const method of ['createConfiguredUserStorageConnection', 'createUserStorageConnection']) {
    const { dependencies, loaded } = connectionFixture(production());
    assert.throws(loaded[method], invalid);
    assert.deepEqual(dependencies, ['./userStorageTargets']);
  }
  const { loaded, getAppName } = connectionFixture({ ...fixture });
  const connection = loaded.createConfiguredUserStorageConnection();
  assert.equal(connection.config.mode, 'emulator');
  assert.equal(getAppName(), 'user-storage-test-synthetic-unique-app');
});

test('운영 URL·실프로젝트·잘못된 namespace·불완전한 격리 설정은 거부한다', () => {
  const before = getApps().map(app => app.name);
  for (const key of Object.keys(fixture)) {
    const env = { ...fixture }; delete env[key];
    assert.throws(() => resolveRtdbConfig(env), invalid, `누락: ${key}`);
  }
  const cases = [
    { USER_STORAGE_MODE: 'production' }, { USER_STORAGE_MODE: 'unknown' },
    { NODE_ENV: 'production' }, { USER_STORAGE_BACKEND: 'legacy' },
    { GCLOUD_PROJECT: 'ygo-synapse' }, { GOOGLE_CLOUD_PROJECT: 'different-project' },
    { FIREBASE_DATABASE_EMULATOR_HOST: 'https://emulators:9000' },
    { FIREBASE_DATABASE_EMULATOR_HOST: 'emulators:65536' },
    { FIREBASE_DATABASE_EMULATOR_HOST: 'remote.example:9000' },
    { USER_DATABASE_URL: 'https://ygo-synapse-default-rtdb.asia-southeast1.firebasedatabase.app' },
    { USER_DATABASE_URL: 'https://emulators:9000/?ns=demo-user-storage-default-rtdb' },
    { USER_DATABASE_URL: 'http://emulators:9001/?ns=demo-user-storage-default-rtdb' },
    { USER_DATABASE_URL: 'http://emulators:9000/?ns=wrong-default-rtdb' },
    { USER_DATABASE_URL: 'http://owner@emulators:9000/?ns=demo-user-storage-default-rtdb' },
    { USER_DATABASE_URL: 'http://emulators:9000/path?ns=demo-user-storage-default-rtdb' },
    { USER_DATABASE_URL: 'http://emulators:9000/?ns=demo-user-storage-default-rtdb&ns=other' },
    { USER_DATABASE_URL: 'http://emulators:9000/?ns=demo-user-storage-default-rtdb&auth=token' },
    { USER_DATABASE_URL: 'http://emulators:9000/?ns=demo-user-storage-default-rtdb#extra' },
  ];
  for (const change of cases) assert.throws(() => resolveRtdbConfig({ ...fixture, ...change }), invalid);
  assert.deepEqual(getApps().map(app => app.name), before);
});

test('설정 거부는 기본 Firebase 앱 생성이나 운영 자격증명 조회보다 먼저 일어난다', () => {
  const original = process.env.USER_STORAGE_BACKEND;
  const before = getApps().map(app => app.name);
  try {
    delete process.env.USER_STORAGE_BACKEND;
    assert.throws(createUserStorageConnection, invalid);
    assert.deepEqual(getApps().map(app => app.name), before);
  } finally {
    if (original === undefined) delete process.env.USER_STORAGE_BACKEND;
    else process.env.USER_STORAGE_BACKEND = original;
  }
});
