'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { fixture, requests, ready, failed } = require('./fixtures/supabase-login.cjs');

const loaderUrl = 'https://apis.google.com/js/api.js';
const loaderBody = process.env.LOGIN_GAPI_PUBLIC_SCRIPT
 ? readFileSync(process.env.LOGIN_GAPI_PUBLIC_SCRIPT,'utf8')
 : 'window.gapi ||= { load() {} };';
const popupTimingPrefix = '[YGO popup timing] ';

async function setup({ backendSource, holdLoader, loaderStatus = 200, loaderMs = 0, appError } = {}) {
 const f = await fixture({ backendSource, openModal:false, loginTiming:true, appError });
 const traffic = { modal:0, firebase:0 };
 let releaseLoader;
 const loaderGate = holdLoader ? new Promise(resolve => { releaseLoader = resolve; }) : null;
 try {
  await f.page.route(loaderUrl+'*',async route => {
   const isFirebase = new URL(route.request().url()).searchParams.has('onload');
   traffic[isFirebase ? 'firebase' : 'modal']++;
   if (!isFirebase && loaderGate) await loaderGate;
   await delay(loaderMs);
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

if (process.env.LOGIN_GAPI_BASELINE_SOURCE) {
 test('같은 Chromium 조건에서 첫 팝업 시간을 변경 전후로 비교한다',async t => {
  const baseline = readFileSync(process.env.LOGIN_GAPI_BASELINE_SOURCE,'utf8');
  const pairs = [];
  for (let round=0;round<5;round++) {
   const pair = {};
   for (const mode of round%2 ? ['after','before'] : ['before','after']) {
    const f = await setup({backendSource:mode === 'before' ? baseline : undefined,loaderMs:94});
    try {
     await f.page.evaluate(() => toggleAuthModal());
     await delay(160);
     await complete(f);
     const log = f.notices.find(line => line.startsWith(popupTimingPrefix));
     assert(log,'기존 팝업 계측 누락');
     const popup = JSON.parse(log.slice(popupTimingPrefix.length));
     assert.equal(popup.opened,true);
     assert.equal(popup.openCallsObserved,1);
     const snapshot = await f.page.evaluate(() => fixture.lastSnapshot);
     pair[mode] = {ms:popup.marks.window_open_return,traffic:f.traffic,snapshot};
    } finally { await f.close(); }
   }
   assert.deepEqual(pair.before.snapshot,pair.after.snapshot);
   assert.deepEqual(pair.before.traffic,{modal:0,firebase:1});
   assert.deepEqual(pair.after.traffic,{modal:1,firebase:0});
   pairs.push([pair.before.ms,pair.after.ms]);
  }
  const median = index => pairs.map(pair => pair[index]).sort((a,b) => a-b)[2];
  t.diagnostic(JSON.stringify({pairs,baselineMedianMs:median(0),candidateMedianMs:median(1)}));
  assert(median(1)<median(0));
 });
}
