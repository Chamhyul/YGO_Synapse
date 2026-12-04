'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {fixture,requests,ready,failed,signIn}=require('./fixtures/supabase-login.cjs');
const origin='https://ygo-supabase-production-e4pt3uwcya-du.a.run.app';
const preparations=f=>requests(f,'environment').filter(r=>r.origin===origin);
const options={directRead:true,readView:true,modelFixture:true,inventoryCount:64};
test('모달 준비만으로 HTTP 준비 요청이나 새 App Check 증명을 발급하지 않는다',async()=>{
 const f=await fixture(options);try{
  await f.page.evaluate(()=>{toggleAuthModal();AppBackend.prepareSignIn();});
  assert.equal(preparations(f).length,0);assert.equal(requests(f,'registration').length,0);
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[]);
 }finally{await f.close();}
});
test('Google·X 클릭은 공개 준비 요청을 한 번 보내고 그 응답을 기다리지 않고 팝업과 보호 조회를 진행한다',async()=>{
 for(const provider of ['google','twitter']){
  const f=await fixture({...options,holdServerPrepare:true});try{
   await f.page.context().addCookies([{name:'synthetic-cookie',value:'do-not-send',url:origin}]);
   const sent=f.page.waitForRequest(r=>r.url()===origin+'/api/v2/environment');
   await f.page.locator('#'+provider+'-login-btn').click();await sent;await f.page.waitForFunction(()=>fixture.popupCalls===1);
   assert.equal(preparations(f).length,1);const request=preparations(f)[0];
   assert.equal(request.method,'GET');assert.equal(request.authorization,undefined);assert.equal(request.appCheck,undefined);assert.equal(request.cookie,undefined);assert.equal(request.query,'');
   assert.equal(requests(f,'registration').length,0);
   await f.page.evaluate(()=>fixture.completePopup());await ready(f);
   const read=requests(f,'registration');assert.equal(read.length,1);assert.equal(read[0].appCheck,'synthetic-app-check');assert.equal(read[0].authorization,'Bearer synthetic-id-token');assert.deepEqual(f.errors,[]);
  }finally{await f.close();}
 }
});
test('중복 클릭과 팝업 취소 뒤 재진입도 진행 중 준비 요청은 공유하고 자동 반복하지 않는다',async()=>{
 const f=await fixture({...options,holdServerPrepare:true});try{
  await f.page.evaluate(()=>{AppBackend.signIn('google');AppBackend.signIn('google');AppBackend.signIn('twitter');});
  await f.page.waitForFunction(()=>fixture.popupCalls===1);assert.equal(preparations(f).length,1);
  await f.page.evaluate(()=>fixture.cancelPopup());await f.page.waitForFunction(()=>fixture.state().failed==='PROVIDER_SIGN_IN_FAILED');
  assert.equal(await f.page.locator('#google-login-btn').isEnabled(),true);
  await f.page.locator('#google-login-btn').click();await f.page.waitForFunction(()=>fixture.popupCalls===2);
  assert.equal(preparations(f).length,1);await f.page.evaluate(()=>fixture.completePopup());await ready(f);
  f.releaseServerPrepare();assert.equal(requests(f,'registration').length,1);
 }finally{await f.close();}
});
for(const scenario of [{serverPrepareStatus:503},{serverPrepareError:true},{serverPrepareRedirect:true},{serverPrepareEnvironment:{environment:'demo',authMode:'demo'}}])test('준비 오류/거부/리다이렉트/다른 환경 응답은 인증 상태·정상 결과를 바꾸지 않는다 '+JSON.stringify(scenario),async()=>{
 const f=await fixture({...options,...scenario});try{
  await signIn(f);await ready(f);assert.equal(preparations(f).length,1);assert.equal(requests(f,'registration').length,1);
  assert.equal(await f.page.evaluate(()=>fixture.state().uid),'synthetic');assert(!f.calls.some(r=>r.origin==='https://invalid.example'));assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('준비 시간 초과도 로그인 후 재요청·실패 안내를 만들지 않는다',async()=>{
 const f=await fixture({...options,holdServerPrepare:true});try{
  await signIn(f);await ready(f);await f.page.waitForTimeout(5100);
  assert.equal(preparations(f).length,1);assert.equal(requests(f,'registration').length,1);
  assert.equal(await f.page.evaluate(()=>fixture.state().failed),null);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('준비 요청이 성공해도 App Check 거부·보호 API403/429·다른 UID 응답은 그대로 차단한다',async()=>{
 for(const setup of [{appError:{code:'appCheck/initial-throttle'}},{registrationStatus:403},{registrationStatus:429},{bootstrapUid:'foreign'}]){
  const f=await fixture({...options,...setup});try{
   await signIn(f);await failed(f);assert.equal(preparations(f).length,1);assert.equal(await f.page.locator('#applied').textContent(),'0');
   assert.equal(requests(f,'registration').length,setup.appError?0:1);
  }finally{await f.close();}
 }
});
test('5005·비허용 호스트·구형 직접 조회 미지원은 추가 준비 요청 없이 기존 경로를 유지한다',async()=>{
 for(const setup of [{pageOrigin:'http://localhost:5005'},{pageOrigin:'https://unapproved.example'},{directRead:false}]){
  const f=await fixture({...options,...setup});try{await signIn(f);await ready(f);assert.equal(preparations(f).length,0);assert.equal(requests(f,'registration').length,1);}finally{await f.close();}
 }
});
test('로그아웃 뒤 늦은 준비 응답은 이전 사용자·권한을 복원하지 않는다',async()=>{
 const f=await fixture({...options,holdServerPrepare:true});try{
  await signIn(f);await ready(f);await f.page.evaluate(()=>AppBackend.signOut());f.releaseServerPrepare();
  await f.page.waitForTimeout(50);assert.equal(await f.page.evaluate(()=>fixture.state().uid),null);
  assert.equal(await f.page.locator('#applied').textContent(),'1');assert.equal(requests(f,'registration').length,1);
 }finally{await f.close();}
});
