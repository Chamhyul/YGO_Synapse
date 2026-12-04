'use strict';

const invalid = () => Object.assign(new Error('관리자 세션 저장소 설정이 올바르지 않습니다.'), {
  code: 'USER_STORAGE_CONFIG_INVALID',
});

function resolveSupabaseAdminSessionConfig(env = process.env) {
  const backend = env.ADMIN_SESSION_BACKEND || 'legacy';
  if (backend === 'legacy' && !env.ADMIN_SESSION_SUPABASE_URL) return null;
  if (backend !== 'supabase' || !env.K_SERVICE || !env.K_REVISION || env.GOOGLE_APPLICATION_CREDENTIALS
      || Object.entries(env).some(([key, value]) => key.includes('EMULATOR') && value)) throw invalid();
  return { databaseUrl: databaseUrl(env.SUPABASE_PROJECT_REF, env.ADMIN_SESSION_SUPABASE_URL, 'synapse_admin_session_api') };
}

function databaseUrl(ref, connectionString, role) {
  let url;
  try { url = new URL(connectionString); } catch { throw invalid(); }
  const direct = url.hostname === `db.${ref}.supabase.co` && url.username === role;
  const pooled = url.hostname.endsWith('.pooler.supabase.com') && url.username === `${role}.${ref}`;
  if (!/^[a-z0-9]{20}$/.test(ref || '') || (!direct && !pooled) || !['postgres:', 'postgresql:'].includes(url.protocol)
      || url.pathname !== '/postgres' || url.searchParams.size !== 1
      || url.searchParams.get('sslmode') !== 'verify-full' || url.hash) throw invalid();
  return url.href;
}

function resolveAdminSessionImportUrl(env) {
  if (!env.CLOUD_RUN_JOB || !env.CLOUD_RUN_EXECUTION) throw invalid();
  return databaseUrl(env.SUPABASE_PROJECT_REF, env.ADMIN_SESSION_IMPORT_SUPABASE_URL, 'synapse_admin_session_import_api');
}

module.exports = { resolveSupabaseAdminSessionConfig, resolveAdminSessionImportUrl };
