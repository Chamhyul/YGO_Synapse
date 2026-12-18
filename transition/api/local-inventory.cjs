'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const { createServer } = require('./server.cjs');
const { createDatabase } = require('./db.cjs');
const { createPreviewInventoryDatabase } = require('./preview-inventory-db.cjs');

const trial = 'https://firebase-login---ygo-supabase-transition-e4pt3uwcya-du.a.run.app';
const fail = (code, status) => Object.assign(Error(code), {status});

// 원격 시험 서버에서 토큰 폐기 여부·App Check·가입 상태만 확인한다.
// 사용자 데이터 조회 옵션이나 호출자의 본문, 쿠키, 쿼리는 전달하지 않는다.
async function verifyRegistration(headers, fetchImpl) {
  const authorization = headers.authorization;
  const appCheck = headers['x-firebase-appcheck'];
  if (!/^Bearer [A-Za-z0-9._~-]+$/.test(authorization || '') || authorization.length > 8199) throw fail('UNAUTHORIZED',401);
  if (!appCheck) throw fail('APPCHECK_REQUIRED',401);
  const response = await fetchImpl(trial + '/api/v2/registration', {
    method:'GET', redirect:'error', signal:AbortSignal.timeout(15000),
    headers:{Authorization:authorization, 'X-Firebase-AppCheck':appCheck, Accept:'application/json'},
  });
  const result = await response.json();
  if (response.status === 401) throw fail(result.code === 'APPCHECK_INVALID' ? result.code : 'UNAUTHORIZED',401);
  if (response.status === 403) throw fail('PREVIEW_PRODUCTION_ACCOUNT_REQUIRED',403);
  if (response.status !== 200 || result.success !== true || result.registered !== true) {
    throw fail('PREVIEW_PRODUCTION_REGISTRATION_UNAVAILABLE',503);
  }
  return true;
}

function createLocalInventory({webRoot, upstreamOrigin, fetchImpl, artworkAssets}) {
  if (process.env.TRANSITION_ENV !== 'local' || upstreamOrigin !== trial) throw Error('LOCAL_INVENTORY_ONLY');
  const config = {environment:'preview', mode:'firebase', projectId:'ygo-synapse', webRoot};
  const inventory = createPreviewInventoryDatabase(config,'1');
  const database = createDatabase('postgres://synapse_transition_api:local_test_only@127.0.0.1:5432/demo_synapse_transition_preview',2);
  // 같은 요청 안에서만 검증 결과를 공유한다. 계정 간 캐시나 관리자 키를 두지 않는다.
  const requests = new AsyncLocalStorage();
  function registered() {
    const context = requests.getStore();
    return context.check ||= verifyRegistration(context.headers,fetchImpl);
  }
  let firebase;
  const authentication = {
    verifyAppCheck: registered,
    async verify() {
      await registered();
      const token = requests.getStore().headers.authorization.slice(7);
      firebase ||= require('firebase-admin/auth').getAuth(
        require('firebase-admin/app').initializeApp({projectId:config.projectId}, 'local-inventory'));
      // 원격에서 폐기 여부까지 검사한 동일 토큰의 서명·대상·UID를 다시 검증한다.
      try { return (await firebase.verifyIdToken(token)).uid; }
      catch { throw fail('UNAUTHORIZED',401); }
    },
  };
  const app = createServer({config,database,authentication,artworkAssets,previewInventoryDatabase:inventory,readPreviewRegistration:registered});
  return {
    handles: path => path === '/healthz' || /^\/api\/v2\/(environment|bootstrap|registration|locations|inventory|preferences|profile|membership|clearUserData|checkSheet|migrateFromData|migrateFromSheet)(?:\/|$)/.test(path),
    dispatch: (req,res) => requests.run({headers:req.headers},()=>app.server.emit('request',req,res)),
    close: () => Promise.all([database.close(),inventory.close()]),
  };
}

module.exports = {createLocalInventory,verifyRegistration};
