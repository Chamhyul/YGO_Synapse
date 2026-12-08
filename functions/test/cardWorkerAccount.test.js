'use strict';
const { readSourceFile } = require('./sourceFile');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

function load(file, mocks = {}, env = {}) {
  const module = { exports: {} };
  vm.runInNewContext(readSourceFile(path.join(__dirname, '..', file), 'utf8'), {
    module, exports: module.exports, process: { env }, Buffer,
    console: { log() {} },
    require(name) {
      assert.ok(Object.hasOwn(mocks, name), `격리되지 않은 의존성: ${name}`);
      return mocks[name];
    },
  });
  return module.exports;
}
const plain = value => JSON.parse(JSON.stringify(value));

test('기본 DB·버킷은 유지하고 로컬에서 운영 파일 다운로드를 차단한다', async () => {
  const db = {}, bucketCalls = [], initCalls = [];
  const env = { GCLOUD_PROJECT: 'ygo-synapse', STORAGE_BUCKET: 'fixture-service-bucket',
    FUNCTIONS_EMULATOR: 'true', FIRESTORE_EMULATOR_HOST: '127.0.0.1:5003',
    FIREBASE_STORAGE_EMULATOR_HOST: '127.0.0.1:5004' };
  const before = { ...env };
  const config = load('config/firebase.js', {
    'firebase-admin': { apps: [], initializeApp: opts => initCalls.push(plain(opts)),
      firestore: () => db, storage: () => ({ bucket: name => { bucketCalls.push(name); return { name }; } }),
      app: () => assert.fail('로컬에서 운영 자격증명에 접근하면 안 됩니다.') },
    'firebase-admin/firestore': {}, 'firebase-functions/params': { defineSecret: name => ({ name }) },
  }, env);
  assert.equal(config.db, db);
  assert.equal(config.getBucket().name, 'fixture-service-bucket');
  assert.deepEqual(initCalls, [{ storageBucket: 'fixture-service-bucket' }]);
  assert.deepEqual(bucketCalls, ['fixture-service-bucket']);
  await assert.rejects(config.downloadProductionFile('fixture.json'), /운영 API/);
  assert.deepEqual(env, before);
});
