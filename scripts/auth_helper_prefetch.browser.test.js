'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {sharedLoginFixture,requests,ready,signIn}=require('./fixtures/supabase-login.cjs');
const fixture=sharedLoginFixture();
const assets=['experiments.js','handler.js','iframe.js'].map(name=>'/__/auth/'+name);
async function observe(f){
 await f.page.evaluate(()=>{
  fixture.hints=[];
  const append=document.head.append.bind(document.head);
  document.head.append=(...nodes)=>{
   for(const node of nodes)if(node.rel==='prefetch')fixture.hints.push(node);
   append(...nodes);
  };
 });
 await f.page.route('**/__/auth/*.js',route=>route.fulfill({contentType:'application/javascript',body:'fixture.executed=true;'}));
}
for(const settings of [false,true])test((settings?'환경 설정':'로그인 모달')+'에서 공개 스크립트만 한 번씩 준비하고 클릭 전에 실행하지 않는다',async()=>{
 const f=await fixture({openModal:false,settingsLogin:settings,coldAppCheck:true,directRead:true});
 try{
  await observe(f);
  assert.equal(await f.page.locator('link[rel=prefetch]').count(),0);
  await f.page.evaluate(settings=>{
   if(settings)document.getElementById('settings-test').hidden=false;
   else toggleAuthModal();
  },settings);
  await f.page.waitForFunction(()=>fixture.hints.length>=3);
  await f.page.evaluate(()=>AppBackend.prepareSignIn());
  assert.deepEqual(await f.page.evaluate(()=>fixture.hints.map(link=>[link.href,link.referrerPolicy]).sort()),
   assets.map(path=>['https://ygo-synapse.web.app'+path,'no-referrer']));
  assert.deepEqual(await f.page.evaluate(()=>[!!fixture.executed,fixture.popupCalls,fixture.appCheckForces]),[false,0,[]]);
  assert.equal(requests(f,'registration').length,0);
  assert.equal(requests(f,'environment').length,1);
  await f.page.locator(settings?'#settings-google-login-btn':'#google-login-btn').click();
  await f.page.evaluate(()=>fixture.completePopup());await ready(f);
  assert.equal(requests(f,'registration')[0].appCheck,'synthetic-app-check');
  assert.equal(requests(f,'registration')[0].authorization,'Bearer synthetic-id-token');
 }finally{await f.close();}
});
test('로컬·미승인 호스트·인증 복원·데이터 절약 모드에서는 인증 도우미를 다운로드하지 않는다',async()=>{
 for(const options of [{pageOrigin:'http://localhost:5005'},{pageOrigin:'https://example.test'},{restore:true},{saveData:true}]){
  const f=await fixture({openModal:false,...options});
  try{
   await observe(f);
   await f.page.evaluate(save=>{
    if(save)Object.defineProperty(navigator,'connection',{value:{saveData:true}});
    return AppBackend.prepareSignIn();
   },!!options.saveData);
   assert.equal(await f.page.evaluate(()=>fixture.hints.length),0);
  }finally{await f.close();}
 }
});
test('실패한 힌트만 다시 준비하고 삽입 오류는 로그인과 증명 발급을 막지 않는다',async()=>{
 const f=await fixture({openModal:false});
 try{
  await observe(f);
  await f.page.evaluate(async()=>{
   toggleAuthModal();await AppBackend.prepareSignIn();
   fixture.hints[1].dispatchEvent(new Event('error'));
   await AppBackend.prepareSignIn();
  });
  assert.deepEqual(await f.page.evaluate(()=>[fixture.hints.length,fixture.hints[1].href===fixture.hints[3].href]),[4,true]);
  await f.page.evaluate(async()=>{
   fixture.hints[3].dispatchEvent(new Event('error'));
   const append=document.head.append;
   document.head.append=node=>{if(node.rel==='prefetch')throw Error('synthetic');return append(node);};
   await AppBackend.prepareSignIn();
  });
  await signIn(f);await ready(f);
  assert.deepEqual(await f.page.evaluate(()=>[fixture.popupCalls,fixture.appCheckForces]),[1,[false]]);
 }finally{await f.close();}
});
test('장시간 열린 탭은 30분이 지난 뒤 다음 로그인 준비에서만 힌트를 교체한다',async()=>{
 const f=await fixture({openModal:false});
 try{
  await observe(f);
  const counts=await f.page.evaluate(async()=>{
   let now=100;
   Object.defineProperty(performance,'now',{configurable:true,value:()=>now});
   try{
    await AppBackend.prepareSignIn();
    now+=1799999;
    await AppBackend.prepareSignIn();
    const before=fixture.hints.length;
    now+=1;
    await AppBackend.prepareSignIn();
    return [before,fixture.hints.length,fixture.hints.filter(link=>link.isConnected).length,fixture.popupCalls,fixture.appCheckForces];
   }finally{delete performance.now;}
  });
  assert.deepEqual(counts,[3,6,3,0,[]]);
 }finally{await f.close();}
});
