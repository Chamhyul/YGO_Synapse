'use strict';
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { createMembershipDriveSyncHandler } = require('../services/membershipDriveSync');
const emulator = Object.entries(process.env).some(([key, value]) => key.includes('EMULATOR') && value);
const account = !emulator && process.env.GCLOUD_PROJECT === 'ygo-synapse'
  ? { serviceAccount: 'user-storage-writer@ygo-synapse.iam.gserviceaccount.com' } : {};
const secrets = process.env.MEMBERSHIP_DRIVE_ROSTER_BACKEND === 'supabase'
  ? [require('firebase-functions/params').defineSecret('MEMBERSHIP_DRIVE_SUPABASE_URL')] : [];
const driveJobName = 'sync-youtube-membership-csv';
const syncMembership = createMembershipDriveSyncHandler();
exports.syncYoutubeMembershipCsvFromDrive = onSchedule({ ...account,
  ...(secrets.length ? { secrets } : {}),
  schedule: '0 * * * *', timeZone: 'Asia/Seoul', region: 'asia-northeast3',
  memory: '256MiB', timeoutSeconds: 300, concurrency: 1, maxInstances: 1,
  retryCount: 3, minBackoffSeconds: 30, maxBackoffSeconds: 120,
}, event => syncMembership({ checkDrive: event?.jobName?.split('/').at(-1) === driveJobName }));
