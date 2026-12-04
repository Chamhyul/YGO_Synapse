'use strict';

const invalid = () => Object.assign(new Error('Drive 회원 목록 자동 반영 설정을 확인해 주세요.'),
  { code: 'MEMBERSHIP_DRIVE_CONFIG_INVALID' });
function rosterSwitch(env = process.env) {
  return Boolean(env.MEMBERSHIP_DRIVE_ROSTER_BACKEND && env.MEMBERSHIP_DRIVE_ROSTER_BACKEND !== 'legacy'
    || env.MEMBERSHIP_DRIVE_SUPABASE_URL || env.MEMBERSHIP_VERIFICATION_SUPABASE_URL);
}
function resolveConnection(env, value, role, job) {
  const backend=env.MEMBERSHIP_DRIVE_ROSTER_BACKEND || 'legacy';
  if(!rosterSwitch(env))return null;
  const managed=job ? env.CLOUD_RUN_JOB && env.CLOUD_RUN_EXECUTION : env.K_SERVICE && env.K_REVISION;
  if(backend!=='supabase' || !managed || env.GOOGLE_APPLICATION_CREDENTIALS
      || Object.entries(env).some(([key,value])=>key.includes('EMULATOR') && value))throw invalid();
  let url;
  try { url=new URL(value); } catch (_) { throw invalid(); }
  const ref=env.SUPABASE_PROJECT_REF;
  const direct=url.hostname===`db.${ref}.supabase.co` && url.username===role;
  const pooled=url.hostname.endsWith('.pooler.supabase.com') && url.username===`${role}.${ref}`;
  if (!/^[a-z0-9]{20}$/.test(ref || '') || (!direct && !pooled) || !['postgres:','postgresql:'].includes(url.protocol)
      || url.pathname!=='/postgres' || url.searchParams.size!==1 || url.searchParams.get('sslmode')!=='verify-full' || url.hash) throw invalid();
  return {backend,databaseUrl:url.href};
}
function resolveSupabaseRosterConfig(env = process.env, { job = false } = {}) {
  return resolveConnection(env,env.MEMBERSHIP_DRIVE_SUPABASE_URL,'synapse_roster_api',job);
}
function resolveSupabaseVerificationConfig(env = process.env) {
  return resolveConnection(env,env.MEMBERSHIP_VERIFICATION_SUPABASE_URL,'synapse_membership_api',false);
}
function resolveMembershipImportConfig(env = process.env) {
  return resolveConnection({ ...env, MEMBERSHIP_DRIVE_ROSTER_BACKEND:'supabase' },
    env.MEMBERSHIP_IMPORT_SUPABASE_URL,'synapse_membership_import_api',true);
}
function resolveImportReceiptConfig(env = process.env) {
  return resolveConnection({ ...env, MEMBERSHIP_DRIVE_ROSTER_BACKEND:'supabase' },
    env.IMPORT_RECEIPT_SUPABASE_URL,'synapse_import_receipt_api',true);
}
function resolveUserInventoryImportConfig(env = process.env) {
  return resolveConnection({ ...env, MEMBERSHIP_DRIVE_ROSTER_BACKEND:'supabase' },
    env.USER_INVENTORY_IMPORT_SUPABASE_URL,'synapse_user_inventory_import_api',true);
}
function resolveMembershipDriveSyncConfig(env = process.env) {
  const enabled = env.MEMBERSHIP_DRIVE_SYNC_ENABLED;
  if (enabled === undefined || enabled === '' || enabled === 'false') return { enabled: false };
  if (enabled !== 'true') throw invalid();
  const folderId = env.MEMBERSHIP_DRIVE_FOLDER_ID, projectId = env.GCLOUD_PROJECT;
  const readerAccount = env.MEMBERSHIP_DRIVE_READER_SERVICE_ACCOUNT;
  const backend = env.MEMBERSHIP_DRIVE_ROSTER_BACKEND || 'legacy';
  if (!env.K_SERVICE || !env.K_REVISION || !/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(projectId || '')
      || !['legacy','supabase'].includes(backend)
      || backend==='legacy' && (env.USER_PROFILE_WRITER_MODE !== 'production' || env.USER_STORAGE_MODE !== 'production' || env.MEMBERSHIP_DRIVE_SUPABASE_URL)
      || env.GOOGLE_APPLICATION_CREDENTIALS
      || Object.entries(env).some(([key, value]) => key.includes('EMULATOR') && value)
      || !/^[A-Za-z0-9_-]{10,200}$/.test(folderId || '')
      || typeof readerAccount !== 'string' || !readerAccount.endsWith(`@${projectId}.iam.gserviceaccount.com`)
      || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]@/.test(readerAccount)
      || readerAccount === `user-storage-writer@${projectId}.iam.gserviceaccount.com`) throw invalid();
  if (backend==='supabase') {
    return { enabled:true,folderId,projectId,readerAccount,...resolveSupabaseRosterConfig(env) };
  }
  return { enabled: true, folderId, projectId, readerAccount };
}
module.exports = { resolveMembershipDriveSyncConfig, resolveSupabaseRosterConfig, resolveSupabaseVerificationConfig, resolveMembershipImportConfig, resolveImportReceiptConfig, resolveUserInventoryImportConfig, rosterSwitch };
