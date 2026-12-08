'use strict';

const assert = require('node:assert/strict');
const {randomBytes} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const {Pool} = require('pg');
const {chromium} = require('playwright');
const {projectId,authEmulatorOrigin,openAuthEmulator} = require('../../transition/test/auth-emulator.cjs');
const {configuration} = require('../../transition/api/config.cjs');
const {createAuthentication} = require('../../transition/api/auth.cjs');
const {createDatabase} = require('../../transition/api/db.cjs');
const {createServer} = require('../../transition/api/server.cjs');

const source = name => fs.readFileSync(path.resolve(__dirname, '../../public', name), 'utf8');
const script = source('script.js');
function readFunction(name) {
  const start = script.search(new RegExp('^(?:async )?function '+name+'\\(', 'm'));
  assert.ok(start >= 0, name);
  const tail = script.slice(start);
  const end = tail.slice(1).search(/\n(?:async )?function /);
  return tail.slice(0, end + 1);
}

test('미가입 Firebase UID는 기존 약관 화면에서 App Check로 가입하고 두 동의를 보존한다', {timeout:60000}, async t => {
  const url = new URL(process.env.TEST_ADMIN_DATABASE_URL);
  assert.equal(url.hostname, 'database-test');
  assert.equal(url.pathname, '/demo_synapse_transition_test');
  const connection = openAuthEmulator();
  const admin = new Pool({connectionString:url.href});
  const runId = randomBytes(16).toString('hex');
  const uid = 'synthetic-supabase-signup';
  const email = uid+'@example.invalid', password = 'synthetic-only-password';
  const allowedOrigins = process.env.TRANSITION_ALLOWED_ORIGINS;
  const errors = [], requests = [];
  let api, browser, membershipDatabase;
  try {
    await connection.auth.createUser({uid,email,password});
    const signin = await fetch(authEmulatorOrigin+'/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic',{
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({email,password,returnSecureToken:true}),
    });
    assert.equal(signin.status,200);
    const {idToken} = await signin.json();
    // 이 테스트의 쓰기 허용 조건만 합성한다. 실제 승계 작업은 별도 통합 검사에서 다룬다.
    for (const table of ['user_inventory_cutover','membership_cutover','import_receipt_cutover']) {
      await admin.query(`insert into app.${table}(run_id,backend,epoch,report) values($1,'rtdb',1,'{}')`,[runId]);
    }
    await admin.query('update app.import_receipt_coverage set verified=true where singleton');
    await admin.query("insert into app.admin_session_cutover(source_run_id,source,source_epoch,imported) values($1,'rtdb',1,0)",[runId]);
    await admin.query("insert into app.card_api_cutover(run_id,backend,epoch,imported) values($1,'rtdb',1,0)",[runId]);
    await admin.query("insert into app.transition_release(run_id,backend,epoch,review_digest) values($1,'rtdb',1,$2)",[runId,'a'.repeat(64)]);
    await admin.query("create role signup_member_test login password 'local_test_only' in role synapse_membership_writer");
    const memberUrl = new URL(url);
    memberUrl.username = 'signup_member_test';
    membershipDatabase = createDatabase(memberUrl.href, 2, memberUrl.username);
    url.username = 'synapse_transition_api';
    const config = configuration({TRANSITION_ENV:'test',TRANSITION_AUTH_MODE:'firebase',
      FIREBASE_PROJECT_ID:projectId,DATABASE_URL:url.href});
    const authentication = createAuthentication(config,{
      firebaseAppCheck:()=>({async verifyToken(token){if(token!=='synthetic-check')throw Error('invalid synthetic token');}}),
    });
    api = createServer({config,authentication,membershipWriter:{database:membershipDatabase}});
    await api.database.ready();
    await new Promise(resolve=>api.server.listen(0,'127.0.0.1',resolve));
    const base = 'http://127.0.0.1:'+api.server.address().port;
    process.env.TRANSITION_ALLOWED_ORIGINS = base;
    const headers = {Authorization:'Bearer '+idToken,'Content-Type':'application/json'};
    const registration = base+'/api/v2/registration';
    for (const authorization of [undefined, 'Bearer invalid-token']) {
      const unauthenticated = await fetch(registration, { headers: {
        ...(authorization ? { Authorization: authorization } : {}), 'X-Firebase-AppCheck': 'synthetic-check',
      } });
      assert.equal(unauthenticated.status, 401);
      assert.equal((await unauthenticated.json()).code, 'UNAUTHORIZED');
    }
    const absent = await fetch(registration,{headers});
    assert.equal(absent.status,401);
    assert.equal((await absent.json()).code,'APPCHECK_REQUIRED');
    const invalid = await fetch(registration,{headers:{...headers,'X-Firebase-AppCheck':'invalid'}});
    assert.equal(invalid.status,401);
    assert.equal((await invalid.json()).code,'APPCHECK_INVALID');
    const before = await fetch(registration,{headers:{...headers,'X-Firebase-AppCheck':'synthetic-check'}});
    const {registered,consentVersions} = await before.json();
    assert.equal(registered,false);
    const agreement = {agreements:{terms:true,privacy:true},consentVersions};
    const unverified = await fetch(registration,{method:'POST',headers,body:JSON.stringify(agreement)});
    assert.equal(unverified.status,401);
    assert.equal((await unverified.json()).code,'APPCHECK_REQUIRED');
    assert.equal((await admin.query('select 1 from app.user_subjects where user_id=$1',[uid])).rowCount,0);

    browser = await chromium.launch();
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',request=>{
      if (new URL(request.url()).pathname.startsWith('/api/v2/')) requests.push([request.method(),new URL(request.url()).pathname]);
    });
    await page.addInitScript(({uid,idToken})=>{
      window.syntheticAppCheck = 'synthetic-check';
      const user = {uid,getIdToken:async()=>idToken};
      const auth = {currentUser:user,onAuthStateChanged(fn){queueMicrotask(()=>fn(this.currentUser));}};
      window.firebase = {apps:[{name:'[DEFAULT]'}],auth:()=>auth,appCheck:()=>({})};
      window.YgoAuthBootstrap = {appCheckStarted:true};
    },{uid,idToken});
    const pageSource = source('index.html');
    const start = pageSource.indexOf('<div id="signup-modal"');
    const end = pageSource.indexOf('<!-- 가져오기 모달',start);
    assert.ok(start >= 0 && end > start);
    const modal = pageSource.slice(start,end);
    const functions = ['callApi','requestApi','awaitApiPreparation','openServiceRegistration','clearServiceRegistration',
      'setServiceLoginPending','toggleRegistrationButton','setRegistrationSaving','completeServiceRegistration'].map(readFunction).join('\n');
    await page.route(base+'/signup-fixture',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><meta charset="utf-8">
      <div id="home-unauth-content">로그인 필요</div><div id="home-auth-content" hidden>회원 인벤토리</div><span id="login-sub-msg"></span>
      <div id="auth-modal"></div>${modal}
      <script>
      const serviceUiReady=Promise.resolve(), UserStore={settings:{}}, UIStore={currentRegion:'ko'};
      const CardDataStore={masterJSON:{}}, cardCacheInstance={setAllKnownNames(){}}, ClientCache={rebuildMasterIndexes(){}};
      const CardListCache={rememberResponse(){}}, cardRequestPromises=new Map();
      let isAppConfigured=false, cardCacheRevision=0, authStateRevision=0, registrationSaving=false;
      let pendingRegistrationUser=null,pendingConsentVersions=null;
      let loginInProgress=false,registrationCheckPending=false,pendingServiceAuthUser=null;
      let serviceLoginFailureCode=null,serviceLoginPending=false;
      function updateNormalizedNames(){} function updatePackNamesCache(){} function applyMembershipStatus(){}
      function getAppModal(node){return {options:{},open(){node.hidden=false;},close(){node.hidden=true;}};}
      const M={Modal:{getInstance:getAppModal}};
      function applyUserData(){} function updateUserInfoCard(){} function renderLinkedAccounts(){}
      function syncMembershipHeader(){} function showLoading(){} function showToast(){}
      function toggleAuthModal(){throw Error('합성 로그인 실패: '+serviceLoginFailureCode);}
      function toggleLoginBtn(){}
      function applyServiceAuthState(user){UserStore.user=user;} function refreshNoticeReadState(){}
      async function getApiAppCheckToken(){return window.syntheticAppCheck;}
      ${functions}
      </script><script>${source('backend/inventory-state.js')}</script><script>${source('backend/supabase.js')}</script>
      <script>AppBackend.initAuth();</script>`}));
    await page.goto(base+'/signup-fixture');
    await page.locator('#signup-modal').waitFor({state:'visible'});
    const button = page.locator('#signup-complete-btn');
    assert.ok(await button.isDisabled());
    assert.equal(requests.some(([,url])=>url.endsWith('/bootstrap')),false);
    await page.locator('#terms-agree-cb').check();
    assert.ok(await button.isDisabled());
    await page.locator('#privacy-agree-cb').check();
    assert.equal(await button.isEnabled(),true);

    await page.evaluate(()=>{window.syntheticAppCheck='';});
    const denied = page.waitForResponse(response=>response.url()===registration&&response.request().method()==='POST');
    await button.click();
    const rejected = await denied;
    assert.equal(rejected.status(),401);
    assert.equal((await rejected.json()).code,'APPCHECK_REQUIRED');
    await page.waitForFunction(()=>!document.getElementById('signup-complete-btn').disabled);
    assert.equal(await page.locator('#signup-status').textContent(),'가입을 완료하지 못했습니다. 다시 시도하거나 취소해 주세요.');
    assert.equal((await admin.query('select 1 from app.user_subjects where user_id=$1',[uid])).rowCount,0);

    await page.evaluate(()=>{window.syntheticAppCheck='synthetic-check';});
    await button.click();
    await page.locator('#signup-modal').waitFor({state:'hidden'});
    await page.locator('#home-auth-content').waitFor({state:'visible'});
    assert.equal(await page.evaluate(()=>UserStore.user.uid),uid);
    const {rows:[profile]} = await admin.query('select user_id,registration_completed from app.user_profiles where user_id=$1',[uid]);
    assert.deepEqual(profile,{user_id:uid,registration_completed:true});
    const {rows:consents} = await admin.query('select document_type,document_version,accepted_at from app.user_consents where user_id=$1',[uid]);
    assert.equal(consents.length,2);
    assert.deepEqual(Object.fromEntries(consents.map(row=>[row.document_type,row.document_version])),consentVersions);
    assert.ok(consents.every(row=>row.accepted_at instanceof Date));
    await page.reload();
    await page.locator('#home-auth-content').waitFor({state:'visible'});
    assert.equal(await page.locator('#signup-modal').isVisible(),false);
    assert.deepEqual(errors,[]);
  } catch (error) {
    if (errors.length || requests.length) t.diagnostic(JSON.stringify({ errors, requests }));
    throw error;
  } finally {
    if (allowedOrigins === undefined) delete process.env.TRANSITION_ALLOWED_ORIGINS;
    else process.env.TRANSITION_ALLOWED_ORIGINS = allowedOrigins;
    await browser?.close();
    await api?.close();
    await Promise.all([admin.end(),membershipDatabase?.close(),connection.close()]);
  }
});
