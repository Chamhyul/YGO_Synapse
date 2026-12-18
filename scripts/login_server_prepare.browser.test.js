'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {sharedLoginFixture,requests,ready,failed,signIn}=require('./fixtures/supabase-login.cjs');
const fixture=sharedLoginFixture();
const origin='https://ygo-supabase-production-e4pt3uwcya-du.a.run.app';
const preparationUrl=origin+'/api/v2/environment';
const preparations=f=>requests(f,'environment').filter(r=>r.origin===origin);
const options={directRead:true,readView:true,modelFixture:true,inventoryCount:64};

async function observePreparation(page,{controlTimeout=false}={}){
 await page.evaluate(({url,controlTimeout})=>{
  if(controlTimeout){
   const timeout=AbortSignal.timeout.bind(AbortSignal);
   AbortSignal.timeout=delay=>{
    if(delay!==5000)return timeout(delay);
    fixture.preparationDeadline=new AbortController();
    return fixture.preparationDeadline.signal;
   };
  }
  const send=window.fetch.bind(window);
  window.fetch=(...args)=>{
   const response=send(...args);
   if(args[0]===url){
    response.then(value=>{fixture.preparationResult=value.status;},error=>{fixture.preparationResult=error.name;});
   }
   return response;
  };
 },{url:preparationUrl,controlTimeout});
}

test('Google·X는 모달 준비 뒤 클릭할 때만 익명 공개 준비를 보내고 그 답변 전에 로그인을 진행한다',async()=>{
 for(const provider of ['google','twitter']){
  const f=await fixture({...options,openModal:false,holdServerPrepare:true,
   serverPrepareEnvironment:{environment:'demo',authMode:'demo'}});try{
   await f.page.clock.install();
   await f.page.evaluate(async()=>{
    toggleAuthModal();
    await AppBackend.prepareSignIn();
    window.previousConnection=document.getElementById('login-api-preconnect');
   });
   assert.equal(await f.page.locator('#login-api-preconnect').count(),1);
   await f.page.clock.fastForward(1050);
   assert.equal(preparations(f).length,0);
   assert.equal(requests(f,'registration').length,0);
   assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[]);
   await f.page.context().addCookies([{name:'synthetic-cookie',value:'do-not-send',url:origin}]);
   const sent=f.page.waitForRequest(r=>r.url()===preparationUrl);
   await f.page.locator('#'+provider+'-login-btn').click();await sent;await f.page.waitForFunction(()=>fixture.popupCalls===1);
   const connection=await f.page.evaluate(()=>{
    const link=document.getElementById('login-api-preconnect');
    return {changed:link!==previousConnection,count:document.querySelectorAll('#login-api-preconnect').length,
     href:link.href,crossOrigin:link.crossOrigin};
   });
   assert.deepEqual(connection,{changed:true,count:1,href:origin+'/',crossOrigin:'anonymous'});
   assert.equal(preparations(f).length,1);const request=preparations(f)[0];
   assert.equal(request.method,'GET');assert.equal(request.authorization,undefined);assert.equal(request.appCheck,undefined);assert.equal(request.cookie,undefined);assert.equal(request.query,'');
   assert.equal(requests(f,'registration').length,0);
   await f.page.evaluate(()=>fixture.completePopup());await ready(f);
   const read=requests(f,'registration');assert.equal(read.length,1);assert.equal(read[0].appCheck,'synthetic-app-check');assert.equal(read[0].authorization,'Bearer synthetic-id-token');assert.deepEqual(f.errors,[]);
   const prepared=f.page.waitForResponse(preparationUrl);
   f.releaseServerPrepare();
   const response=await prepared;
   assert.equal(response.status(),200);
   await response.finished();
   await ready(f);
   assert.equal(requests(f,'registration').length,1);
  }finally{await f.close();}
 }
});
test('중복 클릭과 팝업 취소 뒤 재진입도 진행 중 준비 요청은 공유하고 자동 반복하지 않는다',async()=>{
 const f=await fixture({...options,holdServerPrepare:true});try{
  await f.page.evaluate(()=>{AppBackend.signIn('google');AppBackend.signIn('google');AppBackend.signIn('twitter');});
  await f.page.waitForFunction(()=>fixture.popupCalls===1);assert.equal(preparations(f).length,1);
  await f.page.evaluate(()=>fixture.cancelPopup());await f.page.waitForFunction(()=>!fixture.state().pending);
  assert.equal(await f.page.evaluate(()=>!!fixture.state().failed || AppBackend.restoringSession),false);
  assert.equal(await f.page.evaluate(()=>fixture.popupCalls),1);
  assert.equal(await f.page.locator('#auth-modal').isVisible(),false);
  await f.page.evaluate(()=>toggleAuthModal());
  assert.equal(await f.page.locator('#google-login-btn').isEnabled(),true);
  await f.page.locator('#google-login-btn').click();await f.page.waitForFunction(()=>fixture.popupCalls===2);
  assert.equal(preparations(f).length,1);await f.page.evaluate(()=>fixture.completePopup());await ready(f);
  f.releaseServerPrepare();assert.equal(requests(f,'registration').length,1);
 }finally{await f.close();}
});
for(const [label,setup,result] of [
 ['503',{serverPrepareStatus:503},503],
 ['리다이렉트 거부',{serverPrepareRedirect:true},'TypeError'],
])test(`공개 준비 ${label}는 인증 상태와 정상 결과를 바꾸지 않는다`,async()=>{
 const f=await fixture({...options,...setup});try{
  const externalRequests=[];
  f.page.on('request',request=>{
   if(new URL(request.url()).origin==='https://invalid.example')externalRequests.push(request.url());
  });
  await observePreparation(f.page);
  await signIn(f);await ready(f);
  await f.page.waitForFunction(expected=>fixture.preparationResult===expected,result);
  assert.equal(preparations(f).length,1);
  assert.equal(requests(f,'registration').length,1);
  assert.equal(await f.page.evaluate(()=>fixture.state().uid),'synthetic');
  assert.deepEqual(externalRequests,[]);
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('준비 시간 초과도 로그인 후 재요청·실패 안내를 만들지 않는다',async()=>{
 const f=await fixture({...options,holdServerPrepare:true});try{
  await observePreparation(f.page,{controlTimeout:true});
  await signIn(f);await ready(f);
  await f.page.evaluate(()=>{
   fixture.preparationDeadline.abort(new DOMException('준비 시간 초과','TimeoutError'));
  });
  await f.page.waitForFunction(()=>fixture.preparationResult==='TimeoutError');
  await ready(f);
  assert.equal(preparations(f).length,1);assert.equal(requests(f,'registration').length,1);
  assert.equal(await f.page.evaluate(()=>fixture.state().failed),null);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('공개 준비에 성공해도 App Check가 거부되면 보호 조회를 보내지 않는다',async()=>{
 const f=await fixture({...options,appError:{code:'appCheck/initial-throttle'}});try{
  await signIn(f);await failed(f);
  assert.equal(preparations(f).length,1);
  assert.equal(requests(f,'registration').length,0);
  assert.equal(await f.page.locator('#applied').textContent(),'0');
 }finally{await f.close();}
});
test('로그아웃 뒤 늦은 준비 응답은 이전 사용자·권한을 복원하지 않는다',async()=>{
 const f=await fixture({...options,holdServerPrepare:true});try{
  await signIn(f);await ready(f);await f.page.evaluate(()=>AppBackend.signOut());f.releaseServerPrepare();
  await f.page.waitForTimeout(50);assert.equal(await f.page.evaluate(()=>fixture.state().uid),null);
  assert.equal(await f.page.locator('#applied').textContent(),'1');assert.equal(requests(f,'registration').length,1);
 }finally{await f.close();}
});
