const { onRequest } = require('firebase-functions/v2/https');
const { db } = require('../config/firebase');
const { isLocal } = require('../services/publicReadTransport');
const { verifyAppCheck, setCors } = require('../utils/auth');
const { createPublicCardReadHandler } = require('../services/publicCardReadApi');
const sql = process.env.CARD_CATALOG_BACKEND || process.env.CARD_CATALOG_SUPABASE_URL ? require('../services/supabaseCardCatalog') : null;
const handler = createPublicCardReadHandler({ db, isLocal, verifyAppCheck, setCors,
  ...(sql?.selected() || globalThis.process?.env?.CARD_SERVICE_URL ? {
    readCards: body => (sql?.selected() ? sql.getCatalogReader() : require('../services/cardReadClient').getCardReadClient()).readCards(body),
  } : {}),
});
const options = { invoker: 'public', memory: '256MiB', timeoutSeconds: 30, maxInstances: 5, concurrency: 20 };
if (process.env.CARD_CATALOG_BACKEND === 'supabase') options.secrets=[require('firebase-functions/params').defineSecret('CARD_CATALOG_SUPABASE_URL')];
exports.getPublicCardData = onRequest(options, handler);
Object.defineProperty(exports, 'verifyUserIdentity', { enumerable: true, get: () => require('./userIdentity').verifyUserIdentity });
