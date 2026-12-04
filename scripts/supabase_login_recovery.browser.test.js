'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {fixture,requests,signIn,failed,ready}=require('./fixtures/supabase-login.cjs');
async function waitForTraffic(f,predicate){
 for(let i=0;i<200;i++){if(predicate(f.traffic))return;await new Promise(resolve=>setTimeout(resolve,10));}
 assert.fail('합성 상세 요청이 제한 시간 안에 기대 상태에 도달하지 않았습니다.');
}
test('Discord 복귀는 환경 응답 전에 Firebase 세션을 복원하고 확인 뒤에만 보호 조회를 시작한다',async()=>{
 const state='a'.repeat(64);
 const f=await fixture({restore:true,openModal:false,query:'?code=synthetic&state='+state,discordReturnState:state,
  holdEnvironment:true,waitForPreparation:false});
 try{
  await f.page.waitForFunction(()=>fixture.observerCalls===1);
  assert.equal(requests(f,'registration').length,0);
  f.releaseServerPrepare();
  await ready(f);
  assert.equal(requests(f,'environment').length,1);
  assert.equal(requests(f,'registration').length,1);
 }finally{await f.close();}
});

test('보유 목록 진입 상태에서 Firebase 세션 복원으로 받은 인벤토리를 즉시 표시한다',async()=>{
 const f=await fixture({restore:true,openModal:false,holdUi:true,inventoryCount:1});
 try{
  await f.page.evaluate(()=>{
   Object.assign(UIStore,{mode:'inventory',inventoryMode:'list'});
   fixture.listRenders=[];
   window.renderInventoryGrid=()=>fixture.listRenders.push({
    uid:UserStore.user?.uid,status:UserStore.inventorySyncStatus,amount:fixture.lastSnapshot?.amount,
   });
   fixture.releaseUi();
  });
  await ready(f);
  assert.deepEqual(await f.page.evaluate(()=>fixture.listRenders),[{uid:'synthetic',status:'ready',amount:3}]);
  assert.equal(requests(f,'registration').length,1);
  assert.equal(requests(f,'bootstrap').length,0);
 }finally{await f.close();}
});

test('통합 가입 확인 한 번으로 초기 인벤토리를 적용하고 별도 bootstrap을 요청하지 않는다',async()=>{
 const f=await fixture({inventoryCount:64});try{
  await signIn(f);await ready(f);
  assert.equal(requests(f,'registration').length,1);assert.equal(requests(f,'bootstrap').length,0);
  assert.equal(requests(f,'registration')[0].query,'?includeUserData=true&includeInventoryCatalog=true&inventoryLocale=ko&inventoryCatalogEncoding=rows-v1&initialView=inventory-v1');
  assert.equal(requests(f,'registration')[0].appCheck,'synthetic-app-check');
  assert.equal(requests(f,'registration')[0].authorization,'Bearer synthetic-id-token');
  assert.equal(await f.page.evaluate(()=>fixture.lastSnapshot.amount),192);
 }finally{await f.close();}
});

test('통합 자료가 없는 구형 API만 기존 보호 확인 뒤 같은 Supabase bootstrap으로 호환한다',async()=>{
 const f=await fixture({inventoryCount:64,legacyRegistration:true});try{
  await signIn(f);await ready(f);
  assert.equal(requests(f,'registration').length,1);assert.equal(requests(f,'bootstrap').length,1);
  assert.equal(requests(f,'registration')[0].appCheck,'synthetic-app-check');
  assert.equal(requests(f,'bootstrap')[0].authorization,'Bearer synthetic-id-token');
  assert.equal(await f.page.evaluate(()=>fixture.lastSnapshot.amount),192);
 }finally{await f.close();}
});

test('Firebase 모드의 시트 확인과 전체 삭제는 ID 토큰과 App Check를 함께 보낸다', async () => {
 const f=await fixture();
 try{
  await signIn(f);
  await ready(f);
  const calls=[];
  await f.page.route(/\/api\/v2\/(checkSheet|clearUserData)(?:\?|$)/, async route => {
   const request=route.request(), url=new URL(request.url()), headers=request.headers();
   calls.push({path:url.pathname,method:request.method(),authorization:headers.authorization,
    appCheck:headers['x-firebase-appcheck'],targetId:url.searchParams.get('targetId')});
   if(url.pathname.endsWith('/checkSheet'))return route.fulfill({json:{status:'OK'}});
   assert.match(request.postDataJSON().requestId,/^[0-9a-f-]{36}$/);
   return route.fulfill({json:{success:true,revision:'2'}});
  });
  assert.equal(await f.page.evaluate(async()=> (await AppBackend.request('checkSheet',{targetId:'synthetic-sheet'})).status),'OK');
  assert.equal(await f.page.evaluate(async()=> (await AppBackend.request('clearUserData',{},{})).success),true);
  assert.deepEqual(calls,[
   {path:'/api/v2/checkSheet',method:'GET',authorization:'Bearer synthetic-id-token',appCheck:'synthetic-app-check',targetId:'synthetic-sheet'},
   {path:'/api/v2/clearUserData',method:'POST',authorization:'Bearer synthetic-id-token',appCheck:'synthetic-app-check',targetId:null},
  ]);

  const checkCount=await f.page.evaluate(()=>{
   fixture.holdAppCheck=true;
   return fixture.appCheckForces.length;
  });
  const deletion=f.page.evaluate(()=>AppBackend.request('clearUserData',{},{}).then(()=>null,error=>error.message));
  await f.page.waitForFunction(count=>fixture.appCheckForces.length>count,checkCount);
  await f.page.evaluate(async()=>{await fixture.signOut();fixture.releaseCheck();});
  assert.equal(await deletion,'서비스 계정이 변경되었습니다.');
  assert.equal(calls.length,2);
 }finally{await f.close();}
});

for(const initialData of [null,{success:true,profile:{userId:'synthetic'},locations:[]},
 {success:true,profile:{userId:'synthetic'},locations:[],items:[]},
 {success:false,profile:{userId:'synthetic'},locations:[],items:[]}])test('불완전한 통합 초기 자료는 빈 인벤토리나 별도 bootstrap으로 대체하지 않는다: '+JSON.stringify(initialData),async()=>{
 const f=await fixture({initialData});try{
  await signIn(f);await failed(f);
  assert.equal(requests(f,'registration').length,1);assert.equal(requests(f,'bootstrap').length,0);
  assert.equal(await f.page.locator('#applied').textContent(),'0');assert.equal(await f.page.evaluate(()=>fixture.state().uid),null);
 }finally{await f.close();}
});

test('인증·가입 확인·보유 반영까지 진행 표시와 버튼 잠금을 유지하며 동시 알림은 공유한다',async()=>{
 const f=await fixture({holdAppCheck:true,holdBootstrap:true});try{
  await f.page.locator('#google-login-btn').click();assert.equal(await f.page.locator('#loading-text').innerText(),'로그인 중...');
  assert.equal(await f.page.locator('#google-login-btn').isDisabled(),true);
  await f.page.evaluate(()=>{fixture.completePopup();fixture.notify();showLoading(false);});
  await f.page.waitForFunction(()=>fixture.appCheckForces.length===1);
  assert.equal(await f.page.locator('#loading-text').innerText(),'내 인벤토리 로딩 중...');assert.equal(await f.page.locator('#loading-overlay').isVisible(),true);
  const registered=f.page.waitForRequest(r=>new URL(r.url()).pathname==='/api/v2/registration');await f.page.evaluate(()=>fixture.releaseCheck());await registered;
  assert.equal(await f.page.locator('#loading-overlay').isVisible(),true);assert.equal(await f.page.locator('#applied').textContent(),'0');
  f.release();await ready(f);assert.equal(requests(f,'registration').length,1);assert.equal(requests(f,'bootstrap').length,0);assert.equal(requests(f,'registration')[0].appCheck,'synthetic-app-check');
 }finally{await f.close();}
});
for(const restore of [false,true])test(`App Check403 제한 ${restore?'기존 세션 복원':'Google 인증'}: 자동 반복 없이 안내하고 현재 계정으로만 재시도한다`,async()=>{
 const f=await fixture({restore,appError:{code:'appCheck/throttled',customData:{httpStatus:403,token:'PRIVATE'},message:'PRIVATE'}});try{
  if(!restore)await signIn(f);await failed(f);
  assert.match(await f.page.locator('#login-guide-msg').innerText(),/앱 인증 요청이 제한/);assert.equal(requests(f,'registration').length,0);assert.equal(await f.page.locator('#google-login-btn').isVisible(),false);
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false]);const popup=await f.page.evaluate(()=>fixture.popupCalls);
  await f.page.evaluate(()=>{fixture.appError=null;fixture.holdAppCheck=true;});await f.page.locator('#service-login-retry-btn').click();
  await f.page.waitForFunction(()=>fixture.appCheckForces.length===2);await f.page.evaluate(()=>{retryServiceLoginConfirmation();fixture.releaseCheck();});await ready(f);
  assert.equal(await f.page.evaluate(()=>fixture.popupCalls),popup);assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false,false]);assert.equal(requests(f,'registration').length,1);
  assert(!JSON.stringify(f.notices).includes('PRIVATE'));
 }finally{await f.close();}
});
test('서버 App Check 거부·제한·장애는 강제 갱신 없이 중단하고401 토큰 만료만 한 번 갱신한다',async()=>{
 for(const status of [400,403,404,429,500,401]){
  const f=await fixture({registrationStatus:status,registrationCode:'APPCHECK_INVALID'});try{
   await signIn(f);await failed(f);assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),status===401?[false,true]:[false]);assert.equal(requests(f,'registration').length,status===401?2:1);assert.equal(requests(f,'bootstrap').length,0);
  }finally{await f.close();}
 }
});
test('가입 확인 성공 후 보유 조회503도 실패 안내 뒤 같은 계정으로 재연결한다',async()=>{
 const f=await fixture({bootstrapStatus:503});try{await signIn(f);await failed(f);assert.match(await f.page.locator('#login-guide-msg').innerText(),/서비스 계정을 연결/);f.control.bootstrapStatus=200;await f.page.locator('#service-login-retry-btn').click();await ready(f);assert.equal(await f.page.evaluate(()=>fixture.popupCalls),1);assert.equal(await f.page.locator('#applied').textContent(),'1');}finally{await f.close();}
});
test('로그아웃 뒤 이전 가입 응답은 보유 조회나 실패 안내를 만들지 않는다',async()=>{
 const f=await fixture({holdAppCheck:true});try{await signIn(f);await f.page.waitForFunction(()=>fixture.appCheckForces.length===1);await f.page.evaluate(async()=>{await fixture.signOut();fixture.releaseCheck();});await f.page.waitForFunction(()=>!fixture.state().pending);assert.equal(requests(f,'bootstrap').length,0);assert.equal(requests(f,'registration').length,0);assert.equal(await f.page.locator('#applied').textContent(),'0');assert.equal(await f.page.evaluate(()=>fixture.state().failed),null);}finally{await f.close();}
});
test('로그아웃 뒤 같은 Firebase 객체로 재연결해도 이전 보유 응답은 적용하지 않는다',async()=>{
 const f=await fixture({holdBootstrap:true});try{
  const first=f.page.waitForRequest(r=>new URL(r.url()).pathname==='/api/v2/registration');await signIn(f);await first;
  const next=f.page.waitForRequest(r=>new URL(r.url()).pathname==='/api/v2/registration');await f.page.evaluate(async()=>{await fixture.signOut();fixture.restoreUser();});await next;
  f.release();await ready(f);assert.equal(await f.page.locator('#applied').textContent(),'1');
 }finally{await f.close();}
});
test('운영 인증 준비 실패는 샘플 로그인을 열지 않으며 다음 클릭에서 준비를 다시 확인한다',async()=>{
 const f=await fixture({environmentStatus:503});try{assert.match(await f.page.locator('#login-guide-msg').innerText(),/로그인 도구/);f.control.environmentStatus=200;await f.page.locator('#google-login-btn').click();await f.page.waitForFunction(()=>fixture.popupCalls===1);await f.page.evaluate(()=>fixture.completePopup());await ready(f);assert.equal(requests(f,'environment').length,2);assert.equal(requests(f,'demo/session').length,0);}finally{await f.close();}
});
test('서비스 가입이 필요한 계정은 진행 표시를 끝내고 동의창만 연다',async()=>{
 const f=await fixture({registered:false});try{await signIn(f);await f.page.waitForFunction(()=>!fixture.state().pending);assert.equal(await f.page.locator('#signup-modal').isVisible(),true);assert.equal(await f.page.locator('#loading-overlay').isVisible(),false);assert.equal(requests(f,'bootstrap').length,0);assert.equal(await f.page.evaluate(()=>fixture.state().uid),null);assert.deepEqual(f.errors,[]);}finally{await f.close();}
});

test('App Check 준비 시간 초과 뒤 늦은 토큰으로 가입 요청을 보내지 않으며 수동 재시도할 수 있다',async()=>{
 const f=await fixture({holdAppCheck:true,controlledTimeouts:true});try{
  await signIn(f);await f.page.waitForFunction(()=>fixture.appCheckForces.length===1);
  await f.page.evaluate(()=>fixture.deadlines[1].abort());await failed(f);
  assert.match(await f.page.locator('#login-guide-msg').innerText(),/시간이 초과/);
  await f.page.evaluate(()=>fixture.releaseCheck());assert.equal(requests(f,'registration').length,0);
  await f.page.locator('#service-login-retry-btn').click();await ready(f);assert.equal(requests(f,'registration').length,1);assert.equal(await f.page.evaluate(()=>fixture.popupCalls),1);
 }finally{await f.close();}
});
test('화면 준비와 가입 읽기는 병렬로 시작하되 로그아웃 뒤에는 늦은 준비를 반영하지 않는다',async()=>{
 const f=await fixture({holdUi:true});try{
  await signIn(f);for(let i=0;i<100&&!requests(f,'registration').length;i++)await new Promise(r=>setTimeout(r,5));assert.equal(await f.page.locator('#loading-overlay').isVisible(),true);assert.equal(requests(f,'registration').length,1);assert.equal(await f.page.locator('#applied').textContent(),'0');
  await f.page.evaluate(async()=>{await fixture.signOut();fixture.releaseUi();});await f.page.waitForFunction(()=>!fixture.state().pending);
  assert.equal(requests(f,'registration').length,1);assert.equal(await f.page.locator('#applied').textContent(),'0');assert.equal(await f.page.locator('#loading-overlay').isVisible(),false);
 }finally{await f.close();}
});
test('팝업 취소는 진행 표시와 버튼을 복원하며 같은 클릭의 중복 인증을 막는다',async()=>{
 const f=await fixture();try{
  await f.page.locator('#google-login-btn').click();await f.page.evaluate(()=>{AppBackend.signIn('google');fixture.cancelPopup();});
  await f.page.waitForFunction(()=>fixture.state().failed==='PROVIDER_SIGN_IN_FAILED');assert.equal(await f.page.locator('#loading-overlay').isVisible(),false);assert.equal(await f.page.locator('#google-login-btn').isEnabled(),true);assert.equal(await f.page.evaluate(()=>fixture.popupCalls),1);assert.equal(requests(f,'registration').length,0);assert(!JSON.stringify(f.notices).includes('PRIVATE'));
 }finally{await f.close();}
});
test('보유 응답의 UID가 현재 Firebase 계정과 다르면 로그인 상태나 데이터로 적용하지 않는다',async()=>{
 const f=await fixture({bootstrapUid:'other'});try{await signIn(f);await failed(f);assert.equal(await f.page.evaluate(()=>fixture.state().uid),null);assert.equal(await f.page.locator('#applied').textContent(),'0');assert.equal(await f.page.locator('#service-login-retry-btn').isEnabled(),true);}finally{await f.close();}
});
test('무효한 Firebase 인증은 재시도 화면에 남겨두지 않고 새 로그인을 안내한다',async()=>{
 const f=await fixture();try{
  await f.page.evaluate(()=>fixture.idTokenError='auth/user-token-expired');await signIn(f);
  await f.page.waitForFunction(()=>fixture.state().failed==='AUTH_INVALID');assert.match(await f.page.locator('#login-guide-msg').innerText(),/다시 로그인/);assert.equal(await f.page.locator('#service-login-retry-btn').isVisible(),false);assert.equal(await f.page.locator('#google-login-btn').isEnabled(),true);assert.equal(requests(f,'registration').length,0);
 }finally{await f.close();}
});
test('다른 계정으로 바뀌면 이전 요청은 새 계정의 로딩·실패 안내·보유 데이터를 덮어쓰지 않는다',async()=>{
 const f=await fixture({holdAppCheck:true,bootstrapUid:'other'});try{
  await signIn(f);await f.page.waitForFunction(()=>fixture.appCheckForces.length===1);await f.page.evaluate(()=>fixture.switchUser());assert.equal(await f.page.evaluate(()=>fixture.appCheckForces.length),1);
  await f.page.evaluate(()=>{fixture.releaseCheck();showLoading(false);});
  await f.page.waitForFunction(()=>fixture.state().uid==='other'&&!fixture.state().pending);
  assert.equal(requests(f,'registration').length,1);assert.equal(requests(f,'registration')[0].authorization,'Bearer synthetic-other');assert.equal(await f.page.locator('#applied').textContent(),'1');assert.equal(await f.page.evaluate(()=>fixture.state().failed),null);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('App Check 설정 거부403은 정확한 안내만 표시하고 보호 헤더 없는 요청으로 우회하지 않는다',async()=>{
 const f=await fixture({appError:{code:'appCheck/fetch-status-error',customData:{httpStatus:403,token:'PRIVATE'},message:'PRIVATE'}});try{
  await signIn(f);await failed(f);assert.match(await f.page.locator('#login-guide-msg').innerText(),/앱 인증 설정/);assert.equal(requests(f,'registration').length,0);assert.equal(requests(f,'bootstrap').length,0);assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false]);assert(!JSON.stringify(f.notices).includes('PRIVATE'));
 }finally{await f.close();}
});

for(const inventoryCount of [64,1000])test(`카드 ${inventoryCount}종의 기존 계정은 동시 요청 한도8을 유지하고 수량·수록·일러스트를 보존한다`,async()=>{
 const {createHash}=require('node:crypto');const start=performance.now();
 const f=await fixture({inventoryCount,detailDelay:50});try{
  await signIn(f);
  if(process.env.LOGIN_EXPECT_LEGACY==='true'){
   await failed(f);assert(f.traffic.rejected>0);assert.equal(await f.page.evaluate(()=>fixture.state().uid),null);
  }else{
   await ready(f);assert.equal(f.traffic.peak,2);assert.equal(f.traffic.rejected,0);assert.equal(requests(f,'catalog/registration').length,Math.ceil(inventoryCount/25));assert.equal(f.calls.filter(c=>c.path.startsWith('/api/v2/cards/')).length,0);
   assert.equal(await f.page.evaluate(()=>fixture.indexCalls),1);
   assert(f.traffic.batchSizes.every(size=>size<=25));
   const actual=await f.page.evaluate(async()=>{const value=fixture.lastSnapshot;const data=JSON.stringify(value.allCards.map(row=>row.slice(0,7)));const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data));return{rows:value.allCards.length,amount:value.amount,hash:Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')};});
   const expected=Array.from({length:inventoryCount},(_,i)=>{const cid=String(4007+i);return['합성 카드 '+cid,'TEST-'+cid,'1',3,'합성 보관함','3',cid];});
   assert.equal(actual.rows,inventoryCount);assert.equal(actual.amount,inventoryCount*3);assert.equal(actual.hash,createHash('sha256').update(JSON.stringify(expected)).digest('hex'));
  }
  console.log(JSON.stringify({benchmark:'login-owned-card-metadata',version:process.env.LOGIN_EXPECT_LEGACY==='true'?'before':'after',inventoryCount,requests:f.calls.filter(c=>c.path.startsWith('/api/v2/cards/')||c.path==='/api/v2/catalog/registration').length,peak:f.traffic.peak,rejected429:f.traffic.rejected,durationMs:Math.round(performance.now()-start)}));
 }finally{await f.close();}
});
test('카드 묶음 조회도429에서 자동 재요청이나 개별 조회로 우회하지 않으며 현재 계정 재시도로 복구한다',async()=>{
 const f=await fixture({inventoryCount:64,detailStatus:429});try{
  await signIn(f);await failed(f);assert.equal(requests(f,'catalog/registration').length,2);assert.equal(f.calls.filter(c=>c.path.startsWith('/api/v2/cards/')).length,0);
  f.control.detailStatus=0;await f.page.locator('#service-login-retry-btn').click();await ready(f);assert.equal(await f.page.evaluate(()=>fixture.popupCalls),1);assert.equal(await f.page.evaluate(()=>fixture.lastSnapshot.amount),192);
 }finally{await f.close();}
});

test('뒤 묶음이 먼저 끝나도 기존 순서로 한 번만 반영하고 모든 상세 전에는 로딩을 닫지 않는다',async()=>{
 const f=await fixture({inventoryCount:64,holdDetails:true});try{
  await signIn(f);await waitForTraffic(f,t=>t.started===2);
  f.releaseDetail(1);await waitForTraffic(f,t=>t.started===3);
  f.releaseDetail(2);await waitForTraffic(f,t=>t.completed.length===2);
  assert.deepEqual(f.traffic.completed,[1,2]);
  assert.equal(await f.page.locator('#applied').textContent(),'0');
  assert.equal(await f.page.evaluate(()=>fixture.indexCalls),0);
  assert.equal(await f.page.locator('#loading-overlay').isVisible(),true);
  f.releaseDetail(0);await ready(f);
  assert.equal(f.traffic.peak,2);assert.equal(await f.page.evaluate(()=>fixture.indexCalls),1);
  assert.deepEqual(await f.page.evaluate(()=>CardDataStore.allCardNames),Array.from({length:64},(_,i)=>'합성 카드 '+(4007+i)));
 }finally{await f.close();}
});

test('첫 묶음 실패는 다른 진행 요청을 취소하고 다음 묶음·부분 캐시 반영을 막는다',async()=>{
 const f=await fixture({inventoryCount:1000,holdDetails:true,incompleteBatchIndex:0});try{
  await signIn(f);await waitForTraffic(f,t=>t.started===2);f.releaseDetail(0);await failed(f);
  await waitForTraffic(f,t=>t.active===0);
  assert.equal(f.traffic.started,2);assert.equal(f.traffic.cancelled,1);
  assert.equal(await f.page.evaluate(()=>fixture.indexCalls),0);assert.equal(await f.page.locator('#applied').textContent(),'0');
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('일부 묶음 성공 뒤 불완전한 응답이 와도 캐시를 남기지 않고 현재 계정 재시도로 복구한다',async()=>{
 const f=await fixture({inventoryCount:64,detailDelays:[5,60,5],incompleteBatchIndex:1});try{
  await signIn(f);await failed(f);await waitForTraffic(f,t=>t.active===0);
  assert.equal(await f.page.evaluate(()=>fixture.indexCalls),0);assert.equal(await f.page.locator('#applied').textContent(),'0');
  assert.equal(requests(f,'catalog/registration').length,3);
  f.control.incompleteBatchIndex=undefined;
  await f.page.locator('#service-login-retry-btn').click();await ready(f);
  assert.equal(requests(f,'catalog/registration').length,6);assert.equal(await f.page.evaluate(()=>fixture.indexCalls),1);
  assert.equal(await f.page.evaluate(()=>fixture.lastSnapshot.amount),192);
 }finally{await f.close();}
});

test('두 상세 요청 대기 중 계정이 바뀌면 이전 카드·인덱스·로그인 상태를 반영하지 않는다',async()=>{
 const f=await fixture({inventoryCount:64,holdDetails:true});try{
  await signIn(f);await waitForTraffic(f,t=>t.started===2);
  f.control.bootstrapUid='other';f.control.inventoryCount=0;
  await f.page.evaluate(()=>fixture.switchUser());
  await f.page.waitForFunction(()=>fixture.state().uid==='other'&&!fixture.state().pending);
  f.releaseDetails();await waitForTraffic(f,t=>t.active===0);
  await f.page.waitForTimeout(30);
  assert.equal(await f.page.evaluate(()=>fixture.state().uid),'other');
  assert.equal(await f.page.evaluate(()=>fixture.lastSnapshot.allCards.length),0);
  assert.equal(await f.page.evaluate(()=>fixture.indexCalls),0);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('로그인 제한시간 만료는 두 상세 요청을 취소하고 전체 인벤토리를 준비 상태로 만들지 않는다',async()=>{
 const f=await fixture({inventoryCount:64,holdDetails:true,controlledTimeouts:true});try{
  await signIn(f);await waitForTraffic(f,t=>t.started===2);
  await f.page.evaluate(()=>fixture.deadlines.at(-1).abort());await failed(f);
  await waitForTraffic(f,t=>t.active===0);
  assert.equal(f.traffic.cancelled,2);assert.equal(await f.page.evaluate(()=>fixture.indexCalls),0);
  assert.equal(await f.page.locator('#applied').textContent(),'0');assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('같은 페이지에서 이미 확인한 공개 카드 상세는 재로그인 때 다시 조회하거나 재색인하지 않는다',async()=>{
 const f=await fixture({inventoryCount:64});try{
  await signIn(f);await ready(f);const count=requests(f,'catalog/registration').length;
  await f.page.evaluate(async()=>{await fixture.signOut();fixture.restoreUser();});await ready(f);
  assert.equal(requests(f,'catalog/registration').length,count);
  assert.equal(await f.page.evaluate(()=>fixture.indexCalls),1);assert.equal(await f.page.evaluate(()=>fixture.lastSnapshot.amount),192);
 }finally{await f.close();}
});
test('불완전한 카드 묶음을 빈 보유 목록으로 완료하거나 후속 개별 요청으로 대체하지 않는다',async()=>{
 const f=await fixture({inventoryCount:64,incompleteBatch:true});try{await signIn(f);await failed(f);assert.equal(await f.page.locator('#applied').textContent(),'0');assert.equal(requests(f,'catalog/registration').length,2);assert.equal(f.calls.filter(c=>c.path.startsWith('/api/v2/cards/')).length,0);}finally{await f.close();}
});

for(const role of ['owner','admin','none'])test(`Supabase 로그인 ${role}: 현재 권한과 외부 회원을 구분하고 설정 재조회에서 회수를 반영한다`,async()=>{
 const account={accountRole:role,membership:role==='none'?{status:'active',type:'discord',levelName:'합성 회원'}:{status:'active',type:'account',levelName:role==='owner'?'소유자':'관리자'},sourceMembership:{status:'none',type:'discord'}};
 const f=await fixture({account});try{
  await signIn(f);await ready(f);
  assert.equal(await f.page.locator('[data-account="membership"]').innerText(),account.membership.levelName);
  assert.equal(await f.page.locator('body').evaluate(el=>el.classList.contains('is-premium')),true);
  assert.match(await f.page.locator('[data-account="joined"]').innerText(),/2025-/);
  assert.equal(await f.page.evaluate(()=>fixture.lastSnapshot.sourceMembership.status),'none');
  f.control.account={accountRole:'none',membership:{status:'none',type:'discord',levelName:'일반'},sourceMembership:{status:'none',type:'discord'}};
  await f.page.evaluate(()=>AppBackend.prepareMembershipEntry());
  assert.equal(await f.page.locator('[data-account="membership"]').innerText(),'일반');
  assert.equal(await f.page.locator('body').evaluate(el=>el.classList.contains('is-premium')),false);
  const before=requests(f,'bootstrap').length;
  await f.page.evaluate(()=>AppBackend.request('getUserData',{}, {membershipClaimsOnly:true}));
  assert.equal(requests(f,'bootstrap').length,before);
  f.control.membershipStatus=503;await f.page.evaluate(()=>AppBackend.prepareMembershipEntry());
  assert.equal(await f.page.locator('[data-account="membership"]').innerText(),'확인 필요');
  assert.equal(await f.page.locator('body').evaluate(el=>el.classList.contains('is-premium')),false);
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('늦은 권한 응답은 로그아웃 뒤 이전 관리자 표시를 되살리지 않는다',async()=>{
 const f=await fixture({account:{membership:{status:'active',type:'account',levelName:'관리자'}}});try{
  await signIn(f);await ready(f);f.control.holdMembership=true;
  const pending=f.page.waitForRequest('**/membership');await f.page.evaluate(()=>{AppBackend.prepareMembershipEntry();});await pending;
  await f.page.evaluate(()=>fixture.signOut());f.release();await f.page.waitForTimeout(30);
  assert.equal(await f.page.locator('body').evaluate(el=>el.classList.contains('is-premium')),false);
  assert.equal(await f.page.evaluate(()=>fixture.state().uid),null);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

const membershipScripts = [
  ...(process.env.MEMBERSHIP_ENTRY_BASELINE ? [{path:process.env.MEMBERSHIP_ENTRY_BASELINE, label:'변경 전', startReads:1}] : []),
  {path:'public/script.js', label:'변경 후', startReads:0},
];
for (const {path,label,startReads} of membershipScripts) {
  for (const provider of ['discord','youtube']) test(`${label} ${provider} 화면 진입 조회와 인증 요청 횟수`, async t => {
    const f=await fixture({restore:true,openModal:false,environment:{membershipProviders:[provider]}});
    try {
      await ready(f);
      const source=readFileSync(path,'utf8');
      const youtube=source.indexOf('let youtubeMembershipVerificationPending = false;');
      const modal=source.indexOf('function openMembershipAuthModal(');
      assert(youtube>=0 && modal>youtube);
      await f.page.addScriptTag({content:`
        function requireInventoryReady(){return UserStore.inventorySyncStatus==='ready';}
        function resetMembershipVerifyModal(){}
        function getYoutubeAccessTokenViaSecondaryApp(){return Promise.resolve('synthetic-youtube-token');}
        window.YgoDiscordPopup={open(){return {
          authorize({state}){this.result=Promise.resolve({state,code:'synthetic-discord-code'});return true;}, cancel(){},
        };}};
        ${source.slice(youtube,source.indexOf('/**',youtube))}
        ${source.slice(modal,source.indexOf('/**\n * 멤버십 인증 메시지',modal))}
        document.body.insertAdjacentHTML('beforeend', '<button id="open-membership">인증창</button><div id="membership-auth-modal" class="modal"><button id="start-membership">인증</button></div>');
        document.getElementById('open-membership').onclick=()=>openMembershipAuthModal('settings');
        document.getElementById('start-membership').onclick=()=>{
          fixture.membershipVerification=${provider==='discord'?'startDiscordMembershipVerify':'startYoutubeMembershipVerify'}();
        };
      `});
      const statuses=()=>requests(f,'membership').map(request=>request.method);
      const member=levelName=>({status:'active',type:'discord',levelName});
      f.control.account={membership:member('합성 설정 등급')};
      await f.page.evaluate(()=>prepareMembershipEntry());
      assert.deepEqual(statuses(),['GET']);
      assert.equal(await f.page.locator('[data-account="membership"]').textContent(),'합성 설정 등급');

      f.control.account={membership:member('합성 인증창 등급')};
      await f.page.locator('#open-membership').click();
      await f.page.waitForFunction(()=>document.querySelector('[data-account="membership"]').textContent==='합성 인증창 등급');
      assert.deepEqual(statuses(),['GET','GET']);

      const verificationId='a'.repeat(64), calls=[];
      await f.page.route(`**/api/v2/membership/${provider}/*`, async route => {
        const request=route.request(), action=new URL(request.url()).pathname.split('/').at(-1);
        calls.push({action,method:request.method(),appCheck:request.headers()['x-firebase-appcheck'],body:request.postDataJSON()});
        const result=action==='start' ? {verificationId} : {
          membership:member('합성 검증 결과'),sourceMembership:{status:'active',type:provider==='discord'?'discord':'csv'},
        };
        if (action==='start' && provider==='discord') {
          const params=new URLSearchParams({state:verificationId,redirect_uri:'https://ygo-synapse.web.app/'});
          result.authorizationUrl='https://discord.com/oauth2/authorize?'+params;
        }
        await route.fulfill({json:{success:true,uid:'synthetic',...result}});
      });
      const entryReads=statuses().length;
      await f.page.locator('#start-membership').click();
      await f.page.evaluate(()=>fixture.membershipVerification);
      assert.equal(statuses().length-entryReads,startReads);
      assert.deepEqual(calls.map(({action,method,appCheck})=>({action,method,appCheck})),[
        {action:'start',method:'POST',appCheck:'synthetic-app-check'},
        {action:'verify',method:'POST',appCheck:'synthetic-app-check'},
      ]);
      assert.deepEqual(calls[1].body,{verificationId,...(provider==='discord'?{code:'synthetic-discord-code'}:{accessToken:'synthetic-youtube-token'})});
      assert.equal(await f.page.locator('[data-account="membership"]').textContent(),'합성 검증 결과');
      assert.equal(await f.page.locator('#membership-auth-modal').isVisible(),false);
      assert.equal(requests(f,'bootstrap').length,0);
      assert.deepEqual(f.errors,[]);
      t.diagnostic(JSON.stringify({provider,label,settingsReads:1,modalReads:1,providerStatusReads:startReads,providerPosts:calls.length}));
    } finally { await f.close(); }
  });
}

async function discordReturnFixture({baseline, inventoryDelay, verifyDelay=180, uid='synthetic', ...options}={}) {
  const state='d'.repeat(64);
  const f=await fixture({restore:true,holdBootstrap:true,openModal:false,
    environment:{membershipProviders:['discord']},query:'?code=synthetic-discord-code&state='+state,
    backendSource:baseline && readFileSync(baseline+'/supabase.js','utf8'),...options});
  const posts=[];
  let releaseTimer;
  try {
    await f.page.setViewportSize({width:390,height:844});
    const source=readFileSync(baseline ? baseline+'/script.js' : 'public/script.js','utf8');
    const start=source.indexOf('let discordMembershipStarting = false;');
    const end=source.indexOf('/**\n * 멤버십 인증 메시지',start);
    assert(start>=0 && end>start);
    await f.page.addScriptTag({content:readFileSync('public/authentication-result.js','utf8')});
    await f.page.addScriptTag({content:`
      let youtubeMembershipVerificationPending=false;
      function resetMembershipVerifyModal(){}
      window.YgoAuthenticationResult.displayed=()=>{fixture.discordDisplayed=performance.now();};
      ${source.slice(start,end)}
    `});
    await f.page.route('**/api/v2/membership/discord/verify',async route=>{
      const request=route.request();
      const at=await f.page.evaluate(()=>performance.now());
      posts.push({at,method:request.method(),appCheck:request.headers()['x-firebase-appcheck'],
        authorization:request.headers().authorization,body:request.postDataJSON()});
      if(verifyDelay)await new Promise(resolve=>setTimeout(resolve,verifyDelay));
      await route.fulfill({json:{success:true,uid:'synthetic',membership:{status:'active',type:'discord',levelName:'검증된 합성 회원'},
        sourceMembership:{status:'active',type:'discord'}}});
    });
    await f.page.waitForFunction(()=>registrationCheckPending);
    if(inventoryDelay)releaseTimer=setTimeout(f.release,inventoryDelay);
    await f.page.evaluate(({state,uid})=>{
      document.documentElement.classList.add('is-mobile-device');
      sessionStorage.setItem('discord_membership_verification',JSON.stringify({uid,state,expiresAt:Date.now()+30_000}));
      fixture.discordReturned=performance.now();
      fixture.discordReturn=handleDiscordOAuthCallback();
    },{state,uid});
  } catch (error) {
    clearTimeout(releaseTimer);
    await f.close();
    throw error;
  }
  return {...f,posts,async close(){clearTimeout(releaseTimer);await f.close();}};
}

test('모바일 Discord 복귀의 검증과 인벤토리 복원은 같은 계정에서 병렬로 진행된다',async t=>{
  const baseline=process.env.DISCORD_RETURN_BASELINE;
  const rows=[];
  for(let round=0;round<(baseline?3:1);round++){
    const modes=baseline?(round%2?['after','before']:['before','after']):['after'];
    for(const mode of modes){
      const f=await discordReturnFixture({baseline:mode==='before'?baseline:undefined,inventoryDelay:450});
      try {
        await f.page.evaluate(()=>fixture.discordReturn);
        const {returned,restored,displayed}=await f.page.evaluate(()=>({
          returned:fixture.discordReturned,restored:fixture.readyAt,displayed:fixture.discordDisplayed,
        }));
        assert.equal(f.posts.length,1);
        const {at,...request}=f.posts[0];
        assert.deepEqual(request,{method:'POST',appCheck:'synthetic-app-check',authorization:'Bearer synthetic-id-token',
          body:{code:'synthetic-discord-code',verificationId:'d'.repeat(64)}});
        assert.equal(at<restored,mode==='after');
        assert(displayed>=restored);
        assert.equal(await f.page.locator('[data-account="membership"]').textContent(),'검증된 합성 회원');
        assert.equal(await f.page.locator('#applied').textContent(),'1');
        assert.equal(requests(f,'registration').length,1);
        assert.equal(requests(f,'bootstrap').length,0);
        assert.equal(new URL(f.page.url()).search,'');
        assert.deepEqual(f.errors,[]);
        rows.push({mode,round,verifyStartedMs:at-returned,inventoryReadyMs:restored-returned,resultDisplayedMs:displayed-returned});
      } finally {await f.close();}
    }
  }
  t.diagnostic(JSON.stringify(rows));
});

for(const outcome of ['logout','logout-before-request','restore-failure','wrong-uid'])test(`모바일 Discord 복귀에서 ${outcome} 뒤 검증 결과를 적용하지 않는다`,async()=>{
  const beforeRequest=outcome==='logout-before-request';
  const f=await discordReturnFixture({verifyDelay:0,holdAppCheck:beforeRequest,uid:outcome==='wrong-uid'?'other':'synthetic'});
  try {
    if(beforeRequest){
      await f.page.waitForFunction(()=>fixture.appCheckForces.length===2);
      await f.page.evaluate(async()=>{await fixture.signOut();fixture.releaseCheck();});
    }else if(outcome!=='wrong-uid'){
      await waitForTraffic({traffic:f.posts},posts=>posts.length===1);
      assert.equal(await f.page.locator('#applied').textContent(),'0');
      assert.notEqual(await f.page.locator('[data-account="membership"]').textContent(),'검증된 합성 회원');
      if(outcome==='logout')await f.page.evaluate(()=>fixture.signOut());
      else f.control.bootstrapStatus=503;
    }
    f.release();
    await f.page.evaluate(()=>fixture.discordReturn);
    assert.equal(f.posts.length,beforeRequest || outcome==='wrong-uid'?0:1);
    assert.equal(await f.page.evaluate(()=>fixture.discordDisplayed),undefined);
    assert.notEqual(await f.page.locator('[data-account="membership"]').textContent(),'검증된 합성 회원');
    assert.deepEqual(f.errors,[]);
  } finally {await f.close();}
});

test('권한 요약이 pending이어도 회원 화면을 먼저 열고 경량 확인 후 토큰만 갱신한다',async()=>{
 const f=await fixture({account:{membership:{status:'active',type:'discord',levelName:'합성 회원'},sourceMembership:{status:'active',type:'discord'},membershipClaims:{status:'pending'}}});try{
  await signIn(f);await ready(f);assert.equal(await f.page.locator('[data-account="membership"]').innerText(),'합성 회원');
  await f.page.waitForFunction(()=>fixture.state().claims==='checking');
  f.control.account.membershipClaims={status:'synced',version:'synthetic-claim-version'};
  await f.page.waitForFunction(()=>fixture.state().claims==='ready');
  assert.equal(requests(f,'bootstrap').length,0);assert.equal(requests(f,'registration').length,1);
  assert.equal(await f.page.evaluate(()=>fixture.forceRefreshes),1);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

for(const mode of ['passive','fresh'])test(`폐기된 ${mode} 진단 주소도 강제 갱신 없이 일반 로그인·App Check 보호를 유지한다`,async()=>{
 const f=await fixture({query:'?authDiag='+mode});try{
  await signIn(f);await ready(f);
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false]);
  assert.equal(requests(f,'registration').length,1);assert.equal(requests(f,'bootstrap').length,0);
  assert.equal(requests(f,'registration')[0].appCheck,'synthetic-app-check');
  assert.equal(requests(f,'registration')[0].authorization,'Bearer synthetic-id-token');
  assert.equal(await f.page.locator('#app-check-diagnostic-panel').count(),0);
  assert.equal(await f.page.locator('#app-check-diagnostic-report').count(),0);
  assert(!f.notices.some(message=>message.includes('[YGO App Check diagnostic]')));
 }finally{await f.close();}
});
