'use strict';

async function eraseDeletedAccount(uid, { auth, query }) {
  if (typeof uid !== 'string' || uid.length < 1 || uid.length > 128) throw Error('INVALID_ACCOUNT');
  try {
    await auth.getUser(uid);
    throw Error('ACCOUNT_DELETE_NOT_VISIBLE');
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
  }
  const { rows: [result] } = await query('SELECT app.erase_deleted_account($1) AS completed', [uid]);
  if (result?.completed !== true) throw Error('ACCOUNT_ERASURE_LOCKED');
}

module.exports = { eraseDeletedAccount };
