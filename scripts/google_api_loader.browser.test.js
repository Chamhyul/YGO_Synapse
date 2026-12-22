'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { fixture, requests, ready, failed } = require('./fixtures/supabase-login.cjs');

const loaderUrl = 'https://apis.google.com/js/api.js';
const loaderBody = process.env.LOGIN_GAPI_PUBLIC_SCRIPT
 ? readFileSync(process.env.LOGIN_GAPI_PUBLIC_SCRIPT,'utf8')
 : 'window.gapi ||= { load() {} };';

async function setup({ holdLoader, loaderStatus = 200, appError } = {}) {
 const f = await fixture({ openModal:false, loginTiming:true, appError });
 const traffic = { modal:0, firebase:0 };
 let releaseLoader;
 const loaderGate = holdLoader ? new Promise(resolve => { releaseLoader = resolve; }) : null;
 try {
  await f.page.route(loaderUrl+'*',async route => {
   const isFirebase = new URL(route.request().url()).searchParams.has('onload');
   traffic[isFirebase ? 'firebase' : 'modal']++;
   if (!isFirebase && loaderGate) await loaderGate;
   await route.fulfill({
    status:isFirebase ? 200 : loaderStatus,
    contentType:'application/javascript',
    body:isFirebase || loaderStatus === 200
     ? loaderBody + (isFirebase ? '' : '\nwindow.fixture.modalLoaderExecuted = true;')
     : '',
   });
  });
  await f.page.evaluate(url => {
   const auth = firebase.auth();
   const signIn = auth.signInWithPopup.bind(auth);
   // Firebase 13의 기본 로더 유무 분기를 재현하고, 창은 Chromium에서 연다.
   auth.signInWithPopup = async provider => {
    fixture.hadLoaderAtClick = typeof window.gapi?.load === 'function';
    if (!fixture.hadLoaderAtClick) {
     await new Promise((resolve,reject) => {
      const script = document.createElement('script');
      script.src = url+'?onload=syntheticFirebaseLoader';
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
     });
    }
    // 후속 iframe 모듈 준비 비용은 양쪽에 같은 지연을 적용한다.
    await new Promise(resolve => setTimeout(resolve,20));
    const popup = window.open('about:blank','_blank','popup');
    fixture.popupOpened = Boolean(popup);
    popup?.close();
    return signIn(provider);
   };
  },loaderUrl);
  return { ...f, traffic, releaseLoader,
   async close() {
    releaseLoader?.();
    await f.close();
   },
  };
 } catch (error) {
  releaseLoader?.();
  await f.close();
  throw error;
 }
}

async function complete(f, { denied = false } = {}) {
 await f.page.locator('#google-login-btn').click();
 await f.page.waitForFunction(() => fixture.popupCalls === 1);
 assert.equal(await f.page.evaluate(() => fixture.popupOpened),true);
 await f.page.evaluate(() => fixture.completePopup());
 if (denied) {
  await failed(f);
  assert.equal(requests(f,'registration').length,0);
  return;
 }
 await ready(f);
 const reads = requests(f,'registration');
 assert.equal(reads.length,1);
 assert.equal(reads[0].appCheck,'synthetic-app-check');
 assert.equal(reads[0].authorization,'Bearer synthetic-id-token');
 assert.deepEqual(await f.page.evaluate(() => fixture.appCheckForces),[false]);
}

test('모달의 기본 로더는 중복 요청이나 인증을 만들지 않고 Google 팝업에서 재사용된다',async () => {
 const f = await setup();
 try {
  await f.page.evaluate(() => { toggleAuthModal(); toggleAuthModal(); });
  await f.page.waitForFunction(() => typeof window.gapi?.load === 'function');
  assert.deepEqual(f.traffic,{modal:1,firebase:0});
  assert.equal(requests(f,'registration').length,0);
  assert.deepEqual(await f.page.evaluate(() => [fixture.popupCalls,fixture.appCheckForces]),[0,[]]);
  await complete(f);
  const prefix = '[YGO popup timing] ';
  const log = f.notices.find(line => line.startsWith(prefix));
  assert(log, '팝업 계측 누락');
  const timing = JSON.parse(log.slice(prefix.length));
  assert.equal(timing.opened, true);
  assert.equal(timing.openCallsObserved, 1);
  assert.deepEqual(f.traffic,{modal:1,firebase:0});
 } finally { await f.close(); }
});

test('모달을 열자마자 누르면 진행 중인 기본 로더를 기다리지 않고 Google 로그인과 App Check를 처리한다',async () => {
 const f = await setup({holdLoader:true});
 try {
  const requested = f.page.waitForRequest(loaderUrl);
  await f.page.evaluate(() => toggleAuthModal());
  await requested;
  await complete(f);
  assert.equal(await f.page.evaluate(() => fixture.hadLoaderAtClick),false);
  assert.deepEqual(f.traffic,{modal:1,firebase:1});
  const lateResponse = f.page.waitForResponse(loaderUrl);
  f.releaseLoader();
  await lateResponse;
  await f.page.waitForFunction(() => fixture.modalLoaderExecuted === true);
  assert.equal(await f.page.evaluate(() => fixture.state().uid),'synthetic');
  assert.equal(requests(f,'registration').length,1);
 } finally { await f.close(); }
});

test('기본 로더가 실패하면 Firebase가 자체 로딩하고 App Check 거부는 보호 조회 전에 차단한다',async () => {
 for (const denied of [false,true]) {
  const f = await setup({loaderStatus:503,appError:denied ? {code:'appCheck/initial-throttle'} : undefined});
  try {
   const response = f.page.waitForResponse(loaderUrl);
   await f.page.evaluate(() => toggleAuthModal());
   assert.equal((await response).status(),503);
   await complete(f,{denied});
   assert.deepEqual(f.traffic,{modal:1,firebase:1});
  } finally { await f.close(); }
 }
});

test('환경 설정 버튼이 보이면 모달과 준비를 공유하고 클릭 전에는 인증과 서버 준비를 시작하지 않는다',async()=>{
 const f=await fixture({settingsLogin:true,openModal:false,directRead:true,coldAppCheck:true});
 try{
  await f.page.route(loaderUrl,r=>r.fulfill({contentType:'application/javascript',body:`
   window.gapi={load(name,opts){fixture.modules.push(name);fixture.finish=()=>{gapi.iframes={Iframe:class{}};opts.callback();};}};
  `}));
  await f.page.evaluate(()=>{
   fixture.modules=[];
   fixture.hints=[...document.head.querySelectorAll('[data-auth-connection]')];
   document.getElementById('settings-test').hidden=false;
  });
  await f.page.waitForFunction(()=>fixture.finish!==undefined);
  await f.page.locator('#settings-google-login-btn').focus();
  await f.page.evaluate(()=>{toggleAuthModal();fixture.finish();AppBackend.prepareSignIn();});
  assert.deepEqual(await f.page.evaluate(()=>[fixture.modules,fixture.activations,fixture.appCheckForces,fixture.popupCalls,
   fixture.hints.filter(h=>!h.isConnected).length,document.head.querySelectorAll('[data-auth-connection]').length]),
   [['gapi.iframes'],[false],[],0,3,3]);
  assert.equal(f.calls.filter(c=>c.origin!=='https://ygo-synapse.web.app').length,0);
  await f.page.locator('#settings-google-login-btn').click();
  assert.deepEqual(await f.page.evaluate(()=>[fixture.popupCalls,fixture.popupActivated]),[1,true]);
  await f.page.evaluate(()=>fixture.completePopup());
  await ready(f);
  assert.equal(requests(f,'registration').length,1);
 }finally{await f.close();}
});

test('iframe 라이브러리 준비 실패 후에도 환경 설정의 Google 로그인은 기존 증명을 유지한다',async()=>{
 const f=await fixture({settingsLogin:true,openModal:false});
 try{
  await f.page.evaluate(()=>{
   window.gapi={load(){fixture.attempted=true;throw Error('synthetic');}};
   document.getElementById('settings-test').hidden=false;
  });
  await f.page.waitForFunction(()=>fixture.attempted);
  await f.page.locator('#settings-google-login-btn').click();
  await f.page.evaluate(()=>fixture.completePopup());await ready(f);
  assert.equal(requests(f,'registration')[0].appCheck,'synthetic-app-check');
  assert.equal(await f.page.evaluate(()=>fixture.popupCalls),1);
 }finally{await f.close();}
});

test('비활성 설정 화면에서는 준비하지 않고 라이브러리 응답이 없어도 클릭을 기다리게 하지 않는다',async()=>{
 const f=await fixture({settingsLogin:true,openModal:false,coldAppCheck:true});
 try{
  await f.page.evaluate(()=>{
   window.gapi={load(){fixture.waiting=true;}};
   const panel=document.getElementById('settings-test');
   panel.inert=true;panel.hidden=false;
   return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
  });
  assert.deepEqual(await f.page.evaluate(()=>[!!fixture.waiting,fixture.activations]),[false,[]]);
  await f.page.evaluate(()=>{document.getElementById('settings-test').inert=false;});
  await f.page.locator('#settings-google-login-btn').focus();
  assert.equal(await f.page.evaluate(()=>fixture.waiting),true);
  await f.page.locator('#settings-google-login-btn').click();
  assert.equal(await f.page.evaluate(()=>fixture.popupActivated),true);
  await f.page.evaluate(()=>fixture.completePopup());await ready(f);
  assert.equal(requests(f,'registration').length,1);
 }finally{await f.close();}
});
