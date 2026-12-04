'use strict';

const secretName = 'USER_CUTOVER_GATE_SUPABASE_URL';
const unavailable = () => Object.assign(new Error('CUTOVER_WRITE_UNAVAILABLE'), {code:'CUTOVER_WRITE_UNAVAILABLE',status:503});

function resolveCutoverUrl(env, release = false) {
  const managed = release ? env.CLOUD_RUN_JOB && env.CLOUD_RUN_EXECUTION
    : (env.K_SERVICE && env.K_REVISION) || (env.CLOUD_RUN_JOB && env.CLOUD_RUN_EXECUTION);
  if (!managed || env.GOOGLE_APPLICATION_CREDENTIALS || Object.entries(env).some(([key,value])=>key.includes('EMULATOR') && value)) throw unavailable();
  const role = release ? 'synapse_cutover_release_api' : 'synapse_cutover_gate_api';
  const ref = env.SUPABASE_PROJECT_REF;
  let url;
  try { url = new URL(env[release ? 'USER_CUTOVER_RELEASE_SUPABASE_URL' : secretName]); }
  catch (_) { throw unavailable(); }
  const direct = url.hostname === `db.${ref}.supabase.co` && url.username === role;
  const pooled = url.hostname.endsWith('.pooler.supabase.com') && url.username === `${role}.${ref}`;
  if (!/^[a-z0-9]{20}$/.test(ref || '') || (!direct && !pooled) || !['postgres:','postgresql:'].includes(url.protocol)
      || url.pathname !== '/postgres' || url.searchParams.size !== 1 || url.searchParams.get('sslmode') !== 'verify-full' || url.hash) throw unavailable();
  return url.href;
}
module.exports = { secretName, unavailable, resolveCutoverUrl };
