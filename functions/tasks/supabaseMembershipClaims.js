'use strict';

const { onTaskDispatched } = require('firebase-functions/v2/tasks');
const { HttpsError } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const { resolveSupabaseRosterConfig } = require('../config/membershipDriveSync');
const { secretName: cutoverGateSecret } = require('../config/cutoverWriteGate');

function createMembershipClaimsTaskHandler({ env = process.env, createRoster = config =>
  require('../services/supabaseYoutubeRoster').createManagedSupabaseYoutubeRoster(config, require('../config/firebase').admin.auth()),
} = {}) {
  return async ({ data }) => {
    const uid = data?.uid;
    if (typeof uid !== 'string' || !uid.length || uid.length > 128 || uid.includes('\0') || Object.keys(data).length !== 1) {
      throw new HttpsError('invalid-argument', 'MEMBERSHIP_CLAIMS_TASK_INVALID');
    }
    let roster;
    try {
      const config = resolveSupabaseRosterConfig(env);
      if (!config) throw Error();
      roster = createRoster(config);
      await roster.ready?.();
      await roster.syncClaimsForUser(uid);
    } catch (_) {
      throw new HttpsError('unavailable', 'MEMBERSHIP_CLAIMS_TASK_DEFERRED');
    } finally {
      await roster?.close().catch(() => {});
    }
  };
}

const emulator = Object.entries(process.env).some(([key, value]) => key.includes('EMULATOR') && value);
const production = !emulator && process.env.GCLOUD_PROJECT === 'ygo-synapse';
exports.processMembershipClaimsTask = onTaskDispatched({
  region: 'asia-northeast3',
  invoker: production ? [
    'synapse-transition-prod@ygo-synapse.iam.gserviceaccount.com',
    'synapse-member-runtime@ygo-synapse.iam.gserviceaccount.com',
  ] : 'private',
  ...(production ? { serviceAccount:'user-storage-writer@ygo-synapse.iam.gserviceaccount.com' } : {}),
  secrets: emulator ? [] : [
    defineSecret('MEMBERSHIP_DRIVE_SUPABASE_URL'),
    // Firebase 배포의 함수 탐색 단계에는 운영 dotenv가 아직 적용되지 않을 수 있다.
    ...(production ? [defineSecret(cutoverGateSecret)] : []),
  ],
  retryConfig: { maxAttempts:1 },
  rateLimits: { maxConcurrentDispatches:1 },
  memory: '256MiB', timeoutSeconds:30, maxInstances:1,
}, createMembershipClaimsTaskHandler());

exports.createMembershipClaimsTaskHandler = createMembershipClaimsTaskHandler;
