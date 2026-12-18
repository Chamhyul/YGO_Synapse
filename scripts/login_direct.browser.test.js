'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {sharedLoginFixture,requests,signIn,ready,failed}=require('./fixtures/supabase-login.cjs');
const fixture=sharedLoginFixture();
const origin='https://ygo-supabase-production-e4pt3uwcya-du.a.run.app';
const options={directRead:true,modelFixture:true,readView:true,inventoryCount:64};
const gets=f=>requests(f,'registration').filter(c=>c.method==='GET');
const preparations=f=>requests(f,'environment').filter(request=>request.origin===origin);
test('운영 초기 조회만 고정 Cloud Run으로 보내고 토큰·App Check·전체 결과를 유지한다',async()=>{
 const results=[];
 for(const directRead of [false,true]){const f=await fixture({...options,directRead});try{
  await f.page.context().addCookies([{name:'synthetic-cookie',value:'never-send',url:origin}]);
  await signIn(f);await ready(f);results.push(await f.page.evaluate(()=>fixture.lastSnapshot));
  assert.equal(gets(f).length,1);const r=gets(f)[0];assert.equal(r.origin,directRead?origin:'https://ygo-synapse.web.app');
  assert.equal(r.authorization,'Bearer synthetic-id-token');assert.equal(r.appCheck,'synthetic-app-check');assert(!r.cookie);assert(!r.query.includes('token'));
  assert.equal(requests(f,'bootstrap').length,0);assert.equal(requests(f,'catalog/inventory-batches').length,0);
  assert.equal(await f.page.locator('#login-api-preconnect').count(),directRead?1:0);
 }finally{await f.close();}}
 assert.deepEqual(results[1],results[0]);
});
test('5005·다른 호스트·구형 API·preview 환경에서는 공개 준비 없이 같은 출처를 조회한다',async()=>{
 for(const setup of [{pageOrigin:'http://localhost:5005'},{pageOrigin:'https://unapproved.example'},{directRead:false},{pageOrigin:'http://localhost:5005',environment:{environment:'preview',authMode:'firebase'}}]){
  const f=await fixture({...options,...setup});try{
   await signIn(f);await ready(f);
   assert.equal(preparations(f).length,0);
   assert.equal(requests(f,'registration').length,1);
   assert.equal(gets(f)[0].origin,setup.pageOrigin||'https://ygo-synapse.web.app');
   assert.equal(await f.page.locator('#login-api-preconnect').count(),0);
  }finally{await f.close();}
 }
});
test('같은 계정의 중복 인증 이벤트는 직접 조회도 한 번만 보내고 한 번 적용한다',async()=>{
 const f=await fixture({...options,holdBootstrap:true});try{await signIn(f);await f.page.waitForFunction(()=>fixture.state().checking);await f.page.evaluate(()=>{fixture.notify();fixture.notify();});assert.equal(gets(f).length,1);f.release();await ready(f);assert.equal(await f.page.locator('#applied').textContent(),'1');}finally{f.release();await f.close();}
});
test('카드 상세 GET과 가입 POST는 직접 초기 조회를 켠 상태에서도 기존 같은 출처로 보낸다',async()=>{
 const f=await fixture(options);try{await signIn(f);await ready(f);await f.page.evaluate(()=>AppBackend.request('getCardMetadata',{cid:'4007'}));assert.equal(f.calls.find(r=>r.path==='/api/v2/cards/4007').origin,'https://ygo-synapse.web.app');}finally{await f.close();}
 const signup=await fixture({...options,registered:false});try{await signIn(signup);await signup.page.locator('#signup-modal').waitFor({state:'visible'});await signup.page.evaluate(()=>AppBackend.request('completeRegistration',{}, {agreements:{terms:true,privacy:true},consentVersions:{terms:'synthetic',privacy:'synthetic'}}));const post=requests(signup,'registration').find(r=>r.method==='POST');assert(post);assert.equal(post.origin,'https://ygo-synapse.web.app');assert.equal(post.appCheck,'synthetic-app-check');}finally{await signup.close();}
});
for(const status of [403,429,503])test('공개 준비 뒤 직접 조회 '+status+'는 Hosting 재요청이나 자동 반복 없이 실패한다',async()=>{
 const f=await fixture({...options,registrationStatus:status});try{
  await signIn(f);await failed(f);
  assert.equal(preparations(f).length,1);
  assert.equal(requests(f,'registration').length,1);
  assert.equal(gets(f)[0].origin,origin);
  assert.equal(await f.page.locator('#applied').textContent(),'0');
 }finally{await f.close();}
});
test('App Check 401 재시도도 기존 한 회 한도와 직접 경로를 유지한다',async()=>{
 const f=await fixture({...options,registrationStatus:401,registrationCode:'APPCHECK_INVALID'});try{await signIn(f);await failed(f);assert.equal(gets(f).length,2);assert(gets(f).every(r=>r.origin===origin&&r.appCheck==='synthetic-app-check'));assert.equal((await f.page.evaluate(()=>fixture.appCheckForces)).filter(Boolean).length,1);}finally{await f.close();}
});
test('직접 조회의 리다이렉트는 토큰을 다른 호스트로 전달하지 않고 실패한다',async()=>{
 const f=await fixture({...options,registrationRedirect:true});try{await signIn(f);await failed(f);assert.equal(gets(f).length,1);assert(!f.calls.some(r=>r.origin==='https://invalid.example'));assert.equal(await f.page.locator('#applied').textContent(),'0');}finally{await f.close();}
});
test('직접 응답도 다른 UID·계정 변경 뒤의 늦은 결과는 적용하지 않는다',async()=>{
 for(const changed of [false,true]){
  const f=await fixture({...options,...(changed?{holdBootstrap:true}:{bootstrapUid:'foreign'})});try{
   await signIn(f);
   if(changed){
    await f.page.waitForFunction(()=>fixture.state().checking);
    await f.page.evaluate(()=>fixture.signOut());f.release();await f.page.waitForTimeout(40);
   }else{
    await failed(f);
    assert.equal(preparations(f).length,1);
    assert.equal(requests(f,'registration').length,1);
   }
   assert.equal(await f.page.locator('#applied').textContent(),'0');
  }finally{f.release();await f.close();}
 }
});

test('신규 도메인과 Firebase 보조 주소에서도 초기 로그인 조회 최적화와 앱 인증을 유지한다',async()=>{
 for (const pageOrigin of ['https://ygosynapse.com','https://ygo-synapse.firebaseapp.com']) {
  const f=await fixture({...options,pageOrigin});
  try {
   await signIn(f);await ready(f);
   assert.equal(gets(f).length,1);
   assert.equal(gets(f)[0].origin,origin);
   assert.equal(gets(f)[0].appCheck,'synthetic-app-check');
   assert.equal(requests(f,'bootstrap').length,0);
  } finally {await f.close();}
 }
});
