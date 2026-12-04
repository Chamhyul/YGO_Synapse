'use strict';
const {secretName,unavailable,resolveCutoverUrl} = require('../config/cutoverWriteGate');

const sourceOnly = [
  'addCards','moveCards','discardCards','getUserData','updateUserSettings','clearUserData','updateNickname',
  'getRegistrationStatus','completeRegistration','migrateFromSheet','migrateFromData','compactUserWriterHistory',
  'syncMembershipClaimsAfterProfile','refreshInventoryReadSnapshot','prepareInventoryReadSnapshot','membershipCsvPrepareLookup',
];
const roster = [
  'uploadMembershipCsv','syncYoutubeMembershipCsvFromDrive','startYoutubeMembershipVerification','verifyYoutubeMembership',
  'startDiscordMembershipVerification','verifyDiscordMembership','manageAdminRole','processMembershipClaimsTask',
];
const admin = ['adminPages','adminBackend','adminHandleOperationRequest','checkAdminAccess'];
const scheduled = new Set(['syncYoutubeMembershipCsvFromDrive','compactUserWriterHistory',
  'autoCrawlFull','autoCrawlQuick','processCardIndexTask','processMembershipClaimsTask','autoCrawlTask','migrateCardNumbersTask','migrateCardIllustrationsTask',
  'syncMembershipClaimsAfterProfile','refreshInventoryReadSnapshot','prepareInventoryReadSnapshot']);
const guarded = new Set([...sourceOnly,...roster,...admin,...scheduled,'manageNotice','getCardInfo','triggerAutoCrawl',
  'migrateCardNumbersField','rebuildCardNames','migrateCardIllustrations','crawlCardMetaByName','crawlPackCardsBatch','crawlPackBatchNew',
  'searchCard','searchCardByName','searchCardByNo','getCardMetadata','getCardFullMetaByCid','searchPack','searchPackNew','getPackCids']);
const allowsRoster = env => env.MEMBERSHIP_DRIVE_ROSTER_BACKEND === 'supabase';
const allowsAdmin = env => allowsRoster(env) && env.ADMIN_SESSION_BACKEND === 'supabase';
const allowsCardApi = env => env.CARD_API_ACCESS_BACKEND === 'supabase';
let gatePool;
async function readRelease(env) {
  const connectionString = resolveCutoverUrl(env);
  if (!gatePool) {
    const {Pool} = require('pg');
    gatePool = new Pool({connectionString,max:2,connectionTimeoutMillis:3000,statement_timeout:3000,allowExitOnIdle:true});
    gatePool.on('error',()=>{});
  }
  const {rows:[state]} = await gatePool.query('select ready from app.transition_release_readiness');
  return state?.ready === true;
}
async function requireCutoverWrite({env=process.env,allowed=true,readReady=readRelease}={}) {
  if (!env.USER_CUTOVER_WRITE_GATE) return;
  if (env.USER_CUTOVER_WRITE_GATE !== 'required' || !allowed) throw unavailable();
  let ready;
  try { ready = await readReady(env); } catch (_) { throw unavailable(); }
  if (ready !== true) throw unavailable();
}
function registerCutoverGuards(exports, {env=process.env,readReady}={}) {
  if (!env.USER_CUTOVER_WRITE_GATE) return;
  for (const [name,handler] of Object.entries(exports)) {
    if (!guarded.has(name)) continue;
    const legacyOnly = sourceOnly.includes(name);
    const allowed = () => !legacyOnly && (!roster.includes(name) || allowsRoster(env))
      && (!admin.includes(name) || allowsAdmin(env)) && (name !== 'getCardInfo' || allowsCardApi(env));
    if (!legacyOnly && handler.__endpoint) {
      const configured = handler.__endpoint.secretEnvironmentVariables;
      const secrets = Array.isArray(configured) ? configured : [];
      if (!secrets.some(secret => secret.key === secretName)) {
        handler.__endpoint.secretEnvironmentVariables = [...secrets,{key:secretName}];
      }
    }
    const check = () => requireCutoverWrite({env,allowed:allowed(),readReady});
    exports[name] = new Proxy(handler,{
      async apply(target,self,args) {
        const res = args[1];
        try { await check(); }
        catch (error) {
          if (!res?.status) throw error;
          return res.status(503).set('Cache-Control','no-store').json({success:false,code:error.code});
        }
        return Reflect.apply(target,self,args);
      },
      get(target,key,receiver) {
        const value = Reflect.get(target,key,receiver);
        if (key !== 'run' || !scheduled.has(name) || typeof value !== 'function') return value;
        return async (...args) => { await check(); return value.apply(target,args); };
      },
    });
  }
}
module.exports = { requireCutoverWrite, registerCutoverGuards };
