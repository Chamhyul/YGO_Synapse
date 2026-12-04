'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {fixture,ready,requests}=require('./fixtures/supabase-login.cjs');
const origin='https://ygo-supabase-production-e4pt3uwcya-du.a.run.app';
test('오래 열린 로그인 모달의 Google·X 클릭은 고정 익명 사전 연결을 새로 만들고 보호 조회는 인증 후 한 번만 보낸다',async()=>{
 for(const provider of ['google','twitter']){
  const f=await fixture({directRead:true});try{
   await f.page.evaluate(()=>{window.previousConnection=document.getElementById('login-api-preconnect');});
   await f.page.waitForTimeout(1050);
   await f.page.locator('#'+provider+'-login-btn').click();
   const state=await f.page.evaluate(()=>{const link=document.getElementById('login-api-preconnect');return {changed:link!==previousConnection,count:document.querySelectorAll('#login-api-preconnect').length,href:link.href,crossOrigin:link.crossOrigin,popups:fixture.popupCalls};});
   assert.deepEqual(state,{changed:true,count:1,href:origin+'/',crossOrigin:'anonymous',popups:1});
   assert.equal(requests(f,'registration').length,0);
   await f.page.evaluate(()=>fixture.completePopup());await ready(f);
   const reads=requests(f,'registration');assert.equal(reads.length,1);assert.equal(reads[0].appCheck,'synthetic-app-check');assert.equal(reads[0].authorization,'Bearer synthetic-id-token');assert.deepEqual(f.errors,[]);
  }finally{await f.close();}
 }
});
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
