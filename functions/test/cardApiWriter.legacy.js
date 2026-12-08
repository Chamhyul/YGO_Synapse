'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseArgs, validateTarget } = require('../../scripts/manage_card_api_keys');

test('writer CLI는 독립 명시 대상만 허용하고 dry-run 전에 네 에뮬레이터·run·운영 차단을 검사한다', () => {
  const args = parseArgs(['disable', '--writer-emulator', '--id', 'a'.repeat(24)]);
  const env = { NODE_ENV: 'test', USER_STORAGE_BACKEND: 'rtdb', GCLOUD_PROJECT: 'demo-user-migration', USER_PROFILE_WRITER_MODE: 'emulator', USER_PROFILE_WRITER_RUN_ID: 'a'.repeat(32),
    FIREBASE_DATABASE_EMULATOR_HOST: 'emulators:9000', USER_DATABASE_URL: 'http://emulators:9000?ns=demo-user-migration-default-rtdb',
    FIRESTORE_EMULATOR_HOST: 'emulators:8080', FIREBASE_STORAGE_EMULATOR_HOST: 'emulators:9199', FIREBASE_AUTH_EMULATOR_HOST: 'emulators:9099' };
  assert.doesNotThrow(() => validateTarget(args, env));
  for (const override of [{ NODE_ENV: 'production' }, { GCLOUD_PROJECT: 'ygo-synapse' }, { USER_PROFILE_WRITER_RUN_ID: 'invalid' }, { FIREBASE_AUTH_EMULATOR_HOST: '' }, { CARD_SERVICE_URL: 'https://synthetic.invalid' }, { GOOGLE_APPLICATION_CREDENTIALS: '/tmp/synthetic' }]) assert.throws(() => validateTarget(args, { ...env, ...override }));
  for (const extra of ['--production', '--rtdb-emulator', '--writer-emulator']) assert.throws(() => parseArgs(['disable', '--writer-emulator', '--id', 'a'.repeat(24), extra]));
  assert.throws(() => validateTarget(parseArgs(['disable', '--rtdb-emulator', '--id', 'a'.repeat(24)]), env));
});
