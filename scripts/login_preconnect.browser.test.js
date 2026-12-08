'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {sharedLoginFixture,ready,requests}=require('./fixtures/supabase-login.cjs');
const fixture=sharedLoginFixture();
test('로그인 모달을 다시 열 때 갱신하고 즉시 중복 클릭은 같은 힌트·팝업 한 개를 유지한다',async()=>{
 const f=await fixture({directRead:true});try{
  await f.page.evaluate(()=>{window.previousConnection=document.getElementById('login-api-preconnect');});
  await f.page.waitForTimeout(1050);await f.page.evaluate(()=>AppBackend.prepareSignIn());
  assert.equal(await f.page.evaluate(()=>document.getElementById('login-api-preconnect')!==previousConnection),true);
  await f.page.evaluate(()=>{window.previousConnection=document.getElementById('login-api-preconnect');AppBackend.prepareSignIn();AppBackend.signIn('google');AppBackend.signIn('google');});
  assert.equal(await f.page.evaluate(()=>document.getElementById('login-api-preconnect')===previousConnection),true);
  assert.equal(await f.page.evaluate(()=>fixture.popupCalls),1);
  await f.page.evaluate(()=>fixture.completePopup());await ready(f);assert.equal(requests(f,'registration').length,1);
 }finally{await f.close();}
});
test('사전 연결 삽입 실패도 팝업과 기존 보호 조회를 막지 않는다',async()=>{
 const f=await fixture({directRead:true});try{
  await f.page.waitForTimeout(1050);
  await f.page.evaluate(()=>{document.getElementById('login-api-preconnect').replaceWith=()=>{throw Error('synthetic hint failure');};});
  await f.page.locator('#google-login-btn').click();await f.page.evaluate(()=>fixture.completePopup());await ready(f);
  assert.equal(requests(f,'registration').length,1);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
