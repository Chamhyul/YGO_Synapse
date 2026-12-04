'use strict';

const fs = require('node:fs');
const path = require('node:path');
const functions = require('firebase-functions/v1');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { Pool } = require('pg');
const { eraseDeletedAccount } = require('./erase.js');

const project = 'ygo-synapse';
const ref = 'xeipznzgzvmybnsxavin';
const role = 'synapse_account_eraser_api';
const secret = 'ACCOUNT_ERASURE_SUPABASE_URL';
let auth;
let pool;

function database() {
  if (pool) return pool;
  const url = new URL(process.env[secret]);
  const direct = url.hostname === `db.${ref}.supabase.co` && url.username === role;
  const pooled = url.hostname.endsWith('.pooler.supabase.com') && url.username === `${role}.${ref}`;
  if (url.protocol !== 'postgresql:' || url.pathname !== '/postgres' || (!direct && !pooled)
      || url.hash || url.searchParams.size !== 1 || url.searchParams.get('sslmode') !== 'verify-full') {
    throw Error('ACCOUNT_ERASURE_CONFIG_INVALID');
  }
  url.search = '';
  pool = new Pool({
    connectionString: url.href,
    ssl: { ca: fs.readFileSync(path.join(__dirname, 'supabase-ca.crt')), rejectUnauthorized: true },
    max: 2,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
  });
  pool.on('error', () => {});
  return pool;
}

exports.eraseSupabaseAccount = functions.region('asia-northeast3').runWith({
  serviceAccount: `synapse-account-eraser@${project}.iam.gserviceaccount.com`,
  secrets: [secret],
  failurePolicy: true,
  memory: '256MB',
  timeoutSeconds: 60,
}).auth.user().onDelete(async ({ uid }) => {
  try {
    auth ||= getAuth(initializeApp({ projectId: project }));
    await eraseDeletedAccount(uid, { auth, query: (sql, args) => database().query(sql, args) });
  } catch (error) {
    const code = ['ACCOUNT_DELETE_NOT_VISIBLE', 'ACCOUNT_ERASURE_LOCKED'].includes(error.message)
      ? error.message : 'ACCOUNT_ERASURE_FAILED';
    // Re-throw only the fixed code for retry. SDK errors may contain user data.
    throw Error(code);
  }
});
