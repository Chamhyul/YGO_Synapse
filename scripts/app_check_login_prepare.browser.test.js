'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {fixture,signIn,ready,failed,requests}=require('./fixtures/supabase-login.cjs');
test('사전 발급 예약보다 먼저 로그인하면 타이머를 기다리지 않고 발급하고 예약은 건너뛴다',async()=>{
 const f=await fixture({catalogPage:true,coldAppCheck:true,holdUi:true});try{
  await f.page.evaluate(()=>{
   const schedule=window.setTimeout;
   window.setTimeout=(work,delay,...args)=>{
    if(delay===1500){fixture.startIdle=work;return 0;}
    return schedule(work,delay,...args);
   };
   fixture.releaseUi();
  });
  assert.equal(await f.page.evaluate(()=>typeof fixture.startIdle),'function');
  await signIn(f);await ready(f);
  await f.page.evaluate(()=>{window.requestIdleCallback=run=>run();fixture.startIdle();});
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false]);
  assert.equal(requests(f,'registration').length,1);
 }finally{await f.close();}
});
test('공개 화면 준비 후 한 번만 발급하고 팩 검색과 Google 팝업은 발급을 기다리지 않는다',async()=>{
 const f=await fixture({catalogPage:true,coldAppCheck:true,holdUi:true,holdAppCheck:true});try{
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[]);
  await f.page.evaluate(()=>fixture.releaseUi());
  await f.page.waitForFunction(()=>fixture.appCheckForces.length===1,null,{timeout:3000});
  assert.deepEqual(await f.page.evaluate(()=>{
   AppBackend.prepareSearchServer();AppBackend.prepareSearchServer();
   return AppBackend.packSuggestions('합성');
  }),['합성 팩']);
  const [pack]=requests(f,'packs/suggestions');
  assert.equal(pack.appCheck,undefined);assert.equal(pack.authorization,undefined);
  assert.deepEqual(await f.page.evaluate(()=>fixture.refreshes),[]);
  await signIn(f);
  assert.equal(await f.page.evaluate(()=>fixture.popupCalls),1);
  assert.equal(requests(f,'registration').length,0);
  await f.page.evaluate(()=>fixture.releaseCheck());await ready(f);
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false]);
  assert.deepEqual(await f.page.evaluate(()=>fixture.refreshes),[true]);
  assert.equal(requests(f,'registration')[0].appCheck,'synthetic-app-check');
 }finally{await f.close();}
});
test('사전 발급 실패 시 공개 검색은 유지하고 실제 로그인에서 정상 발급을 다시 시도한다',async()=>{
 const f=await fixture({catalogPage:true,coldAppCheck:true,appError:{code:'appCheck/fetch-network-error'}});try{
  await f.page.waitForFunction(()=>fixture.appCheckForces.length===1,null,{timeout:3000});
  assert.deepEqual(await f.page.evaluate(()=>{
   AppBackend.prepareSearchServer();return AppBackend.packSuggestions('합성');
  }),['합성 팩']);
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false]);
  await f.page.evaluate(()=>{fixture.appError=null;});
  await signIn(f);await ready(f);
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false,false]);
  assert.equal(requests(f,'registration').length,1);
 }finally{await f.close();}
});
test('세션 복원은 로그인 발급만 사용하고 검색 초점으로 다시 발급하지 않는다',async()=>{
 const f=await fixture({catalogPage:true,restore:true,openModal:false});try{
  await ready(f);
  await f.page.evaluate(()=>AppBackend.prepareSearchServer());
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false]);
 }finally{await f.close();}
});
test('로그인 모달은 모듈만 한 번 준비하고 Google 인증 시에만 증명 한 번·보호 헤더·자동 갱신을 연결한다',async()=>{
 const f=await fixture({coldAppCheck:true});try{
  await f.page.waitForFunction(()=>fixture.activations.length===1);
  assert.deepEqual(await f.page.evaluate(()=>fixture.activations),[false]);
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[]);
  await f.page.evaluate(()=>{toggleAuthModal();toggleAuthModal();});
  assert.deepEqual(await f.page.evaluate(()=>fixture.activations),[false]);
  await signIn(f);await ready(f);
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false]);
  assert((await f.page.evaluate(()=>fixture.refreshes)).every(v=>v===true));
  assert.equal(requests(f,'registration').length,1);
  assert.equal(requests(f,'registration')[0].appCheck,'synthetic-app-check');
  assert.equal(await f.page.evaluate(()=>fixture.popupCalls),1);
 }finally{await f.close();}
});
test('모듈 준비가 늦어도 Google 팝업은 즉시 열며 증명 완료 전에는 서비스 요청을 보내지 않는다',async()=>{
 const f=await fixture({coldAppCheck:true,holdModule:true});try{
  await f.page.locator('#google-login-btn').click();
  assert.equal(await f.page.evaluate(()=>fixture.popupCalls),1);
  await f.page.evaluate(()=>fixture.completePopup());
  assert.equal(requests(f,'registration').length,0);
  assert.deepEqual(await f.page.evaluate(()=>fixture.refreshes),[]);
  await f.page.evaluate(()=>fixture.releaseModule());await ready(f);
  assert.deepEqual(await f.page.evaluate(()=>fixture.activations),[false]);
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false]);
 }finally{await f.close();}
});
test('새 증명이403으로 거부되면 자동 갱신·모달 재진입 재발급·보호 없는 읽기가 발생하지 않는다',async()=>{
 const f=await fixture({coldAppCheck:true,appError:{code:'appCheck/initial-throttle'}});try{
  await signIn(f);await failed(f);
  await f.page.evaluate(()=>{toggleAuthModal(true);AppBackend.prepareSignIn();});
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false]);
  assert.deepEqual(await f.page.evaluate(()=>fixture.refreshes),[]);
  assert.equal(requests(f,'registration').length,0);assert.equal(requests(f,'bootstrap').length,0);
 }finally{await f.close();}
});
