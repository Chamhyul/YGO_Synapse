const { onRequest } = require('firebase-functions/v2/https');
const { db, admin, DISCORD_CLIENT_ID, DISCORD_GUILD_ID, DISCORD_CLIENT_SECRET } = require('../config/firebase');
const { isLocal } = require('../services/publicReadTransport');
const { verifyAppCheck, verifyRegisteredUser, setCors } = require('../utils/auth');
const { forwardDiscordMembership } = require('../services/discordMembershipTransport');
const { createDiscordMembershipHandlers } = require('../services/discordMembership');
const { getDiscordMembershipWithCode } = require('../integrations/discordMembership');
const { guardMembershipProviderRoute } = require('../services/membershipProviderRuntime');
const { withMembershipRequestTiming } = require('../services/inventoryRequestTiming');
const handlers = createDiscordMembershipHandlers({ db, auth: {
  getUser: (...args) => admin.auth().getUser(...args),
  setCustomUserClaims: (...args) => admin.auth().setCustomUserClaims(...args),
}, isLocal, verifyAppCheck,
  verifyRegisteredUser, setCors, forward: forwardDiscordMembership,
  clientId: DISCORD_CLIENT_ID, guildId: DISCORD_GUILD_ID,
  getMembership: getDiscordMembershipWithCode, getClientSecret: () => DISCORD_CLIENT_SECRET.value() });
const options = { invoker: 'public', timeoutSeconds: 60, memory: '256MiB', maxInstances: 5 };
const supabase = require('../config/membershipDriveSync').rosterSwitch();
const supabaseHandler = action => require('../services/supabaseMembershipHttp').managedMembershipHandler({
  provider:'discord',action,auth:()=>admin.auth(),verifyAppCheck,setCors,
  discord:()=>({clientId:DISCORD_CLIENT_ID,guildId:DISCORD_GUILD_ID,clientSecret:DISCORD_CLIENT_SECRET.value(),
    redirectUri:'https://ygo-synapse.web.app/'}),
});
const configured = supabase ? { ...options, secrets:[DISCORD_CLIENT_SECRET, require('firebase-functions/params').defineSecret('MEMBERSHIP_VERIFICATION_SUPABASE_URL')] } : options;
exports.startDiscordMembershipVerification = onRequest(configured, withMembershipRequestTiming('startDiscordMembershipVerification', supabase ? supabaseHandler('start') : guardMembershipProviderRoute(handlers.startDiscordMembershipVerification)));
// 로컬 라우트는 비밀정보를 읽지 않으며 운영 라우트만 Secret Manager를 사용한다.
exports.verifyDiscordMembership = onRequest(supabase ? configured : { ...options, ...(isLocal() ? {} : { secrets: [DISCORD_CLIENT_SECRET] }) }, withMembershipRequestTiming('verifyDiscordMembership', supabase ? supabaseHandler('verify') : guardMembershipProviderRoute(handlers.verifyDiscordMembership)));
