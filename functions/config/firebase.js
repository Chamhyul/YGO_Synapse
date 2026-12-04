const admin = require("firebase-admin");
const { FieldValue, FieldPath } = require("firebase-admin/firestore");
const { defineSecret } = require("firebase-functions/params");

if (!admin.apps.length) {
  admin.initializeApp({
    storageBucket: process.env.STORAGE_BUCKET || "ygo-synapse.firebasestorage.app"
  });
}
// 운영 데이터는 SQL만 사용한다. 공통 Auth·Storage 초기화가 폐기한 DB를
// 생성하지 않도록 하고, 남은 호환 코드의 운영 접근도 요청 전에 거부한다.
const managedRuntime = Boolean((process.env.K_SERVICE && process.env.K_REVISION)
  || (process.env.CLOUD_RUN_JOB && process.env.CLOUD_RUN_EXECUTION));
const emulator = Object.entries(process.env).some(([key, value]) => key.includes('EMULATOR') && value);
const sqlRuntime = process.env.CARD_CATALOG_BACKEND === 'supabase'
  || Boolean(process.env.CLOUD_RUN_JOB && process.env.CARD_API_ACCESS_BACKEND === 'supabase');
const db = managedRuntime && !emulator && sqlRuntime ? new Proxy({}, {
  get() {
    throw Object.assign(new Error('폐기한 Firebase DB에는 접근할 수 없습니다.'), { code: 'LEGACY_DATABASE_RETIRED' });
  },
}) : admin.firestore();

// Secrets 정의
const DISCORD_CLIENT_SECRET = defineSecret("DISCORD_CLIENT_SECRET");

// Discord 상수
const DISCORD_CLIENT_ID = "1536191827705733191";
const DISCORD_GUILD_ID = "670629266328649749";
const DISCORD_ROLE_ID = "1462257396020809800";

function getBucket() {
  const bucketName = process.env.STORAGE_BUCKET || "ygo-synapse.firebasestorage.app";
  return admin.storage().bucket(bucketName);
}

function getStorageEmulatorBaseUrl() {
  const host = process.env.FIREBASE_STORAGE_EMULATOR_HOST || "127.0.0.1:5004";
  return `http://${host}`;
}

async function downloadProductionFile(objectPath) {
  const bucketName = process.env.STORAGE_BUCKET || "ygo-synapse.firebasestorage.app";
  if (process.env.FUNCTIONS_EMULATOR || process.env.FIREBASE_EMULATOR_HUB
      || process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_STORAGE_EMULATOR_HOST
      || process.env.FIREBASE_AUTH_EMULATOR_HOST || process.env.FIREBASE_DATABASE_EMULATOR_HOST) {
    throw new Error("로컬에서는 운영 API로 조회해야 합니다.");
  }
  const token = await admin.app().options.credential.getAccessToken();
  const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucketName)}/o/${encodeURIComponent(objectPath)}?alt=media`;
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token.access_token}` } });
  if (!response.ok) throw new Error(`운영 Storage 파일 조회 실패: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

module.exports = {
  admin,
  db,
  getBucket,
  getStorageEmulatorBaseUrl,
  downloadProductionFile,
  FieldValue,
  FieldPath,
  DISCORD_CLIENT_SECRET,
  DISCORD_CLIENT_ID,
  DISCORD_GUILD_ID,
  DISCORD_ROLE_ID
};
