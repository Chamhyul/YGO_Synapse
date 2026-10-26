'use strict';

const invalid = () => Object.assign(new Error('Drive 회원 목록 자동 반영 설정을 확인해 주세요.'),
  { code: 'MEMBERSHIP_DRIVE_CONFIG_INVALID' });
function resolveMembershipDriveSyncConfig(env = process.env) {
  const enabled = env.MEMBERSHIP_DRIVE_SYNC_ENABLED;
  if (enabled === undefined || enabled === '' || enabled === 'false') return { enabled: false };
  if (enabled !== 'true') throw invalid();
  const folderId = env.MEMBERSHIP_DRIVE_FOLDER_ID, projectId = env.GCLOUD_PROJECT;
  const readerAccount = env.MEMBERSHIP_DRIVE_READER_SERVICE_ACCOUNT;
  if (!env.K_SERVICE || !env.K_REVISION || !/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(projectId || '')
      || env.USER_PROFILE_WRITER_MODE !== 'production' || env.USER_STORAGE_MODE !== 'production'
      || env.GOOGLE_APPLICATION_CREDENTIALS
      || Object.entries(env).some(([key, value]) => key.includes('EMULATOR') && value)
      || !/^[A-Za-z0-9_-]{10,200}$/.test(folderId || '')
      || typeof readerAccount !== 'string' || !readerAccount.endsWith(`@${projectId}.iam.gserviceaccount.com`)
      || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]@/.test(readerAccount)
      || readerAccount === `user-storage-writer@${projectId}.iam.gserviceaccount.com`) throw invalid();
  return { enabled: true, folderId, projectId, readerAccount };
}
module.exports = { resolveMembershipDriveSyncConfig };
