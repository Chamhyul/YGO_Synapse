const { onRequest } = require('firebase-functions/v2/https');
const { db, admin } = require('../config/firebase');
const { isLocal } = require('../services/publicReadTransport');
const { verifyAppCheck, verifyRegisteredUser, setCors } = require('../utils/auth');
const { forwardYoutubeMembership } = require('../services/youtubeMembershipTransport');
const { createYoutubeMembershipHandlers } = require('../services/youtubeMembership');
const { guardMembershipProviderRoute } = require('../services/membershipProviderRuntime');
const { withMembershipRequestTiming } = require('../services/inventoryRequestTiming');
const handlers = createYoutubeMembershipHandlers({ db, auth: {
  getUser: (...args) => admin.auth().getUser(...args),
  setCustomUserClaims: (...args) => admin.auth().setCustomUserClaims(...args),
}, isLocal,
  verifyAppCheck, verifyRegisteredUser, setCors, forward: forwardYoutubeMembership });
const options = { invoker: 'public', timeoutSeconds: 60, memory: '256MiB', maxInstances: 5 };
const supabase = require('../config/membershipDriveSync').rosterSwitch();
const supabaseHandler = action => require('../services/supabaseMembershipHttp').managedMembershipHandler({
  provider:'youtube',action,auth:()=>admin.auth(),verifyAppCheck,setCors,
});
const configured = supabase ? { ...options, secrets:[require('firebase-functions/params').defineSecret('MEMBERSHIP_VERIFICATION_SUPABASE_URL')] } : options;
exports.startYoutubeMembershipVerification = onRequest(configured, withMembershipRequestTiming('startYoutubeMembershipVerification', supabase ? supabaseHandler('start') : guardMembershipProviderRoute(handlers.startYoutubeMembershipVerification)));
exports.verifyYoutubeMembership = onRequest(configured, withMembershipRequestTiming('verifyYoutubeMembership', supabase ? supabaseHandler('verify') : guardMembershipProviderRoute(handlers.verifyYoutubeMembership)));
