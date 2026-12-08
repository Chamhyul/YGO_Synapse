'use strict';

const assert = require('node:assert/strict');
const { deleteApp, initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');

const projectId = 'demo-synapse-cutover';
const host = 'auth-test:9099';

function openAuthEmulator() {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.GCLOUD_PROJECT, projectId);
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, host);
  for (const key of ['GOOGLE_APPLICATION_CREDENTIALS', 'CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE', 'FIREBASE_CONFIG', 'USER_STORAGE_TARGET']) {
    assert.ok(!process.env[key], `${key}는 격리 Auth 검사에 사용할 수 없습니다.`);
  }

  const app = initializeApp({
    projectId,
    credential: { getAccessToken: async () => ({ access_token: 'owner', expires_in: 3600 }) },
  }, 'synapse-cutover-test');
  return { auth: getAuth(app), close: () => deleteApp(app) };
}

module.exports = { projectId, authEmulatorOrigin: `http://${host}`, openAuthEmulator };
