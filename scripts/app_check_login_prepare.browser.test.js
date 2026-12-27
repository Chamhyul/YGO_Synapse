'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {fixture,signIn,ready,failed,requests}=require('./fixtures/supabase-login.cjs');
test('사전 발급보다 먼저 로그인해도 이후 팩 검색은 앱 증명만 재사용한다',async()=>{
 const token='fixture.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')+'.test';
 const f=await fixture({catalogPage:true,coldAppCheck:true,appCheckToken:token});try{
  await signIn(f);await ready(f);
  await f.page.evaluate(()=>AppBackend.packSuggestions('합성'));
  const [pack]=requests(f,'packs/suggestions');
  assert.equal(pack.appCheck,token);
  assert.equal(pack.authorization,undefined);
  assert.equal(requests(f,'registration').length,1);
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false]);
 }finally{await f.close();}
});
test('사전 발급 후 공개 카드·팩에만 앱 증명을 붙이고 만료 직전에는 기다리지 않는다',async()=>{
 const expires=Math.floor(Date.now()/1000)+3600;
 const token='fixture.'+Buffer.from(JSON.stringify({exp:expires})).toString('base64url')+'.test';
 const f=await fixture({catalogPage:true,coldAppCheck:true,openModal:false,appCheckToken:token,query:'?catalogTiming=1'});try{
  const seen=[];
  await f.page.route('**/api/v2/**',route=>{
   const req=route.request(),url=new URL(req.url());
   seen.push([url.pathname,req.headers()['x-firebase-appcheck']===token,!!req.headers().authorization,url.search.includes(token)]);
   if(url.pathname==='/api/v2/cards/4007')return route.fallback();
   return route.fulfill({headers:{'Server-Timing':'api;dur=8.1,appcheck;dur=0.3'},json:{success:true,cards:[],packs:[],names:[],cids:[],next:null}});
  });
  await f.page.waitForFunction(()=>fixture.appCheckForces.length===1,null,{timeout:5000});
  await f.page.evaluate(async()=>{
   const a=AppBackend;
   await a.request('searchCardByName',{name:'합성'});
   await a.request('getCardMetadata',{cid:'4007'});
   await a.packSuggestions('합성');
   await a.request('searchPack',{packName:'합성'});
   await a.request('getPackCids',{packId:'1'});
   await a.fetchPackPage('1','ko',0);
  });
  assert.deepEqual(seen.splice(0),['search','cards/4007','packs/suggestions','packs','packs/1/cids','packs/1/cards'].map(path=>['/api/v2/'+path,true,false,false]));
  const timings=f.notices.filter(line=>line.startsWith('[YGO catalog timing] '));
  assert.equal(timings.length,6);
  assert(!timings.some(line=>line.includes(token)||line.includes('합성')||line.includes('4007')));
  assert.deepEqual(JSON.parse(timings[0].slice(timings[0].indexOf('{'))),
   {kind:'search',attached:true,status:200,check:'verified',checkMs:0.3,apiMs:8.1});
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false]);
  await f.page.evaluate(async expires=>{
   Date.now=()=>expires*1000-10000;
   fixture.holdAppCheck=true;
   await AppBackend.packSuggestions('만료 직전');
   Date.now=()=>expires*1000+1000;
   await Promise.all([AppBackend.packSuggestions('가'),AppBackend.packSuggestions('나')]);
  },expires);
  assert.deepEqual(seen,Array(3).fill(['/api/v2/packs/suggestions',false,false,false]));
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false,false]);
  await f.page.evaluate(()=>fixture.releaseCheck());
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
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
