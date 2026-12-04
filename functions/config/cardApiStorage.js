'use strict';

const invalid = () => Object.assign(new Error('카드 API 저장소 설정이 올바르지 않습니다.'), { code: 'USER_STORAGE_CONFIG_INVALID' });

function resolveCardApiStorage(env = process.env, { management = false } = {}) {
  const raw = management ? env.CARD_API_MANAGEMENT_SUPABASE_URL : env.CARD_API_SUPABASE_URL;
  const backend = env.CARD_API_ACCESS_BACKEND || 'legacy';
  if (!management && backend === 'legacy' && !raw) return null;
  const managed = management ? env.CLOUD_RUN_JOB && env.CLOUD_RUN_EXECUTION : env.K_SERVICE && env.K_REVISION;
  if (backend !== 'supabase' || !managed || env.GOOGLE_APPLICATION_CREDENTIALS
      || Object.entries(env).some(([key, value]) => key.includes('EMULATOR') && value)) throw invalid();
  let url;
  try { url = new URL(raw); } catch { throw invalid(); }
  const ref = env.SUPABASE_PROJECT_REF;
  const role = management ? 'synapse_card_api_manage' : 'synapse_card_api_read';
  const direct = url.hostname === `db.${ref}.supabase.co` && url.username === role;
  const pooled = url.hostname.endsWith('.pooler.supabase.com') && url.username === `${role}.${ref}`;
  if (!/^[a-z0-9]{20}$/.test(ref || '') || (!direct && !pooled) || !['postgres:', 'postgresql:'].includes(url.protocol)
      || url.pathname !== '/postgres' || url.searchParams.size !== 1
      || url.searchParams.get('sslmode') !== 'verify-full' || url.hash) throw invalid();
  return { databaseUrl: url.href, management };
}

module.exports = { resolveCardApiStorage };
