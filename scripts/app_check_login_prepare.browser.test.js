'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {fixture,signIn,ready,failed,requests}=require('./fixtures/supabase-login.cjs');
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
