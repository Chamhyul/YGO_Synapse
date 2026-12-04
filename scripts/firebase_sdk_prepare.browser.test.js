'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {nativeSdk,files,until}=require('./fixtures/firebase-sdk-prepare.cjs');
const {ready,signIn,failed}=require('./fixtures/supabase-login.cjs');
test('환경 확인 중 네 SDK 파일만 병렬 다운로드하고 검증 뒤 순서대로 한 번 실행한다',async()=>{
 const f=await nativeSdk({holdEnvironment:true,holdSdk:true});
 try{
  await until(()=>Object.keys(files).every(kind=>f.requests.some(r=>r.kind===kind)));
  assert(f.requests.filter(r=>r.kind).every(r=>r.status===undefined));
  f.releaseSdk();
  await until(()=>Object.keys(files).every(kind=>f.requests.some(r=>r.kind===kind&&r.status===200)));
  assert.deepEqual(await f.page.evaluate(()=>({events:fixture.sdkEvents,proof:fixture.appCheckForces,sdk:!!window.firebase})),{events:[],proof:[],sdk:false});
  assert.equal(f.requests.filter(r=>r.path==='/api/v2/registration').length,0);
  f.releaseEnvironment();await ready(f);
  await f.page.evaluate(()=>Promise.all([fixture.prepare(),fixture.prepare(),fixture.prepare()]));
  const state=await f.page.evaluate(()=>({events:fixture.sdkEvents.map(e=>e.kind),observers:fixture.observerCalls,proof:fixture.appCheckForces,activations:fixture.activations}));
  assert.equal(state.events[0],'app');assert.equal(state.events.at(-1),'config');assert.equal(state.events.length,4);assert.equal(new Set(state.events).size,4);assert.equal(state.observers,1);
  assert.deepEqual(state.proof,[false]);assert.deepEqual(state.activations,[false]);
  for(const kind of Object.keys(files))assert.equal(f.requests.filter(r=>r.kind===kind).length,1,kind);
  const reads=f.requests.filter(r=>r.path==='/api/v2/registration');assert.equal(reads.length,1);assert(reads[0].hasAuth&&reads[0].hasAppCheck);
 }finally{await f.close();}
});
test('잘못된 운영 환경에서는 SDK 실행·인증·증명을 시작하지 않고 명시 재시도로 복구한다',async()=>{
 const f=await nativeSdk({environment:{environment:'preview',authMode:'demo'}});
 try{
  await f.page.waitForFunction(()=>fixture.state().failed==='AUTH_PREPARATION_FAILED');
  assert.deepEqual(await f.page.evaluate(()=>fixture.sdkEvents),[]);assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[]);assert.equal(await f.page.evaluate(()=>!!window.firebase),false);
  assert.equal(f.requests.filter(r=>r.path==='/api/v2/registration').length,0);
  f.control.environment={environment:'production',authMode:'firebase'};await f.page.evaluate(()=>fixture.prepare());await ready(f);
  for(const kind of Object.keys(files))assert.equal(f.requests.filter(r=>r.kind===kind).length,1,kind);
 }finally{await f.close();}
});
test('5005와 같은 비운영 demo는 Firebase 파일을 선조회하거나 실행하지 않는다',async()=>{
 const f=await nativeSdk({host:'localhost',environment:{environment:'preview',authMode:'demo'}});
 try{
  await f.page.waitForFunction(()=>document.body.dataset.prepared==='true');
  assert.equal(f.requests.filter(r=>r.kind).length,0);assert.deepEqual(await f.page.evaluate(()=>fixture.sdkEvents),[]);assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[]);
 }finally{await f.close();}
});
test('이미 초기화된 기본 앱과 App Check 라이브러리는 다시 받지 않고 빠진 Auth만 받는다',async()=>{
 const f=await nativeSdk({readySdk:['app','check'],initializedSdk:true});
 try{await ready(f);assert.deepEqual(f.requests.filter(r=>r.kind).map(r=>r.kind),['auth']);assert.equal(await f.page.evaluate(()=>fixture.observerCalls),1);}finally{await f.close();}
});
test('SDK 로드 실패는 보호 없는 요청·자동 반복을 만들지 않고 명시 재시도로 복구한다',async()=>{
 const f=await nativeSdk({sdkFailures:new Set(['auth'])});
 try{
  await f.page.waitForFunction(()=>fixture.state().failed==='AUTH_PREPARATION_FAILED');
  assert.equal(f.requests.filter(r=>r.path==='/api/v2/registration').length,0);assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[]);
  assert.equal(await f.page.evaluate(()=>fixture.sdkEvents.some(e=>e.kind==='config')),false);
  const count=f.requests.filter(r=>r.kind==='auth').length;await f.page.waitForTimeout(60);assert.equal(f.requests.filter(r=>r.kind==='auth').length,count);
  f.control.sdkFailures.clear();await f.page.evaluate(()=>fixture.prepare());await ready(f);
  assert.equal(await f.page.evaluate(()=>fixture.observerCalls),1);
 }finally{await f.close();}
});
test('새 Google 팝업 로그인도 SDK 준비 뒤 한 번의 증명과 보호 헤더로 연결된다',async()=>{
 const f=await nativeSdk({restore:false});
 try{
  await f.page.waitForFunction(()=>document.body.dataset.prepared==='true');assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[]);
  await signIn(f);await ready(f);assert.equal(await f.page.evaluate(()=>fixture.popupCalls),1);assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false]);
  const reads=f.requests.filter(r=>r.path==='/api/v2/registration');assert.equal(reads.length,1);assert(reads[0].hasAuth&&reads[0].hasAppCheck);
 }finally{await f.close();}
});
test('SDK 캐시 재사용 뒤에도 App Check 거부는 가입·보유 조회 전에 차단한다',async()=>{
 const f=await nativeSdk({appError:{code:'appCheck/fetch-status-error',customData:{httpStatus:403}}});
 try{await failed(f);assert.equal(f.requests.filter(r=>r.path==='/api/v2/registration').length,0);assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false]);}finally{await f.close();}
});
