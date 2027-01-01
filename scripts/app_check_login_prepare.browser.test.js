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

const expiryKey='synapse-catalog-appcheck-exp-v1';
async function catalogMarks(page){
 return page.evaluate(()=>performance.getEntriesByType('mark')
  .filter(e=>e.name.startsWith('ygo:catalog:')).map(e=>[e.name.slice(12),e.startTime]));
}
test('복원 단서가 없으면 초기 검색과 발급 시작 전 대기를 별도로 기록한다',async()=>{
 const f=await fixture({catalogPage:true,query:'?catalogTiming=1',coldAppCheck:true,holdUi:true,
  openModal:false,appCheckToken:proof(Math.floor(Date.now()/1000)+3600)});
 try{
  const calls=await watchList(f,(route,headers)=>route.fulfill({headers,json:{cards:[],next:null}}));
  assert.equal(await listSearch(f,true),'');
  assert.equal(calls.length,1);
  assert.equal(calls[0].headers['x-firebase-appcheck'],undefined);
  await f.page.evaluate(()=>fixture.releaseUi());
  await f.page.waitForFunction(()=>performance.getEntriesByName('ygo:catalog:usable').length,null,{timeout:4000});
  const times=Object.fromEntries(await catalogMarks(f.page));
  assert.ok(times['list:not_started']<=times.ui_ready);
  assert.ok(times.ui_ready<times['prepare:no_hint']);
  assert.ok(times['prepare:no_hint']<=times.sdk_request);
  assert.ok(times.sdk_request<=times['sdk_end:success']);
 }finally{await f.close();}
});
for(const enabled of [true,false])test('첫 목록 검색은 앱 증명 복원을 기다리지 않는다. 진단 '+enabled,async()=>{
 const token=proof(Math.floor(Date.now()/1000)+3600);
 const f=await fixture({catalogPage:true,query:enabled?'?catalogTiming=1':'',coldAppCheck:true,
  holdAppCheck:true,holdUi:true,openModal:false,appCheckToken:token});
 try{
  const calls=await watchList(f,(route,headers)=>route.fulfill({headers,json:{cards:[],next:null}}));
  await f.page.evaluate(key=>{localStorage.setItem(key,String(Date.now()+600000));fixture.releaseUi();},expiryKey);
  await f.page.waitForFunction(()=>fixture.appCheckForces.length===1);
  assert.equal(await listSearch(f,true),'');
  assert.equal(calls[0].headers['x-firebase-appcheck'],undefined);
  await f.page.evaluate(()=>fixture.releaseCheck());
  await f.page.waitForFunction(key=>Number(localStorage.getItem(key))>Date.now()+900000,expiryKey);
  assert.equal(await listSearch(f,true),'');
  assert.equal(calls.length,2);
  assert.equal(calls[1].headers['x-firebase-appcheck'],token);
  assert.equal(await f.page.evaluate(()=>fixture.appCheckForces.length),1);
  const marks=await catalogMarks(f.page);
  if(!enabled)return assert.deepEqual(marks,[]);
  const times=Object.fromEntries(marks);
  const order=['environment','auth_ready','prepare:restore_hint','sdk_request','input','list:pending','sdk_end:success','usable'];
  for(const name of order)assert.ok(Number.isFinite(times[name]),name);
  for(let i=1;i<order.length;i++)assert.ok(times[order[i]]>=times[order[i-1]],order[i]);
  assert.equal(marks.filter(([name])=>name.startsWith('list:')).length,1);
  assert.ok(marks.every(([name])=>order.includes(name)||['intent','ui_ready'].includes(name)));
 }finally{await f.close();}
});
test('검색 진입 시 환경 조회는 한 번만 실행하고 재방문 비로그인에서만 익명 연결을 사용한다',async()=>{
 const f=await fixture({catalogPage:true,openModal:false,holdUi:true});
 try{
  const page=f.page;
  await page.addInitScript(()=>{
   const original=window.fetch;
   window.environmentCalls=[];
   window.fetch=(url,options)=>{
    if(url==='/api/v2/environment')window.environmentCalls.push([
     !window.AppBackend,options?.credentials,options?.redirect
    ]);
    return original(url,options);
   };
  });
  for(const [cached,session,early,anonymous] of [
   [false,false,true,false],[true,false,true,true],[true,true,true,false],[false,true,false,false]
  ]){
   await page.evaluate(({cached,session,key})=>{
    if(cached)localStorage.setItem(key,String(Date.now()+600000));else localStorage.removeItem(key);
    if(session)localStorage.setItem('ygo_synapse_session_hint','1');else localStorage.removeItem('ygo_synapse_session_hint');
   },{cached,session,key:expiryKey});
   await page.reload();
   await page.waitForFunction(()=>document.body.dataset.prepared==='true');
   assert.deepEqual(await page.evaluate(()=>window.environmentCalls),
    [[early,anonymous?'omit':undefined,anonymous?'error':undefined]]);
  }
  assert.equal(requests(f,'environment').length,5);
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('최근 공개 조회 성공 후 검색창을 열면 준비 GET을 생략하고 60초가 지나면 한 번만 보낸다',async()=>{
 const f=await fixture({catalogPage:true,openModal:false,holdUi:true});
 try{
  await f.page.evaluate(async()=>{
   let now=performance.now()+61000;
   performance.now=()=>now;
   await AppBackend.packSuggestions('합성');
   now+=59000;
   AppBackend.prepareSearchServer();
  });
  assert.equal(requests(f,'environment').length,1);
  const prepared=f.page.waitForResponse(r=>r.url().endsWith('/api/v2/environment?prepare=search'));
  await f.page.evaluate(()=>{
   const now=performance.now()+1001;
   performance.now=()=>now;
   AppBackend.prepareSearchServer();
   AppBackend.prepareSearchServer();
  });
  await prepared;
  assert.equal(requests(f,'environment').length,2);
 }finally{await f.close();}
});
const proof=exp=>'fixture.'+Buffer.from(JSON.stringify({exp})).toString('base64url')+'.test';
async function releaseCatalogUi(page){
 await page.evaluate(()=>{
  const schedule=window.setTimeout;
  window.setTimeout=(work,delay,...args)=>{
   if(delay===1500){fixture.delayed=work;return 0;}
   return schedule(work,delay,...args);
  };
  fixture.releaseUi();
 });
}
test('첫 발급은 지연하고 새로고침 후에는 만료 시각만 참고해 SDK 캐시를 즉시 요청한다',async()=>{
 const exp=Math.floor(Date.now()/1000)+3600,token=proof(exp);
 const f=await fixture({catalogPage:true,coldAppCheck:true,holdUi:true,openModal:false,appCheckToken:token});
 try{
  await releaseCatalogUi(f.page);
  assert.deepEqual(await f.page.evaluate(()=>[typeof fixture.delayed,fixture.appCheckForces]),['function',[]]);
  await f.page.evaluate(()=>fixture.delayed());
  await f.page.waitForFunction(key=>localStorage.getItem(key),expiryKey);
  assert.equal(await f.page.evaluate(key=>localStorage.getItem(key),expiryKey),String(exp*1000));
  await f.page.reload();
  await f.page.waitForFunction(()=>document.body.dataset.prepared==='true');
  await f.page.waitForFunction(()=>fixture.appCheckForces.length===1,null,{timeout:3000});
  assert.equal(requests(f,'environment').length,2);
  await releaseCatalogUi(f.page);
  await f.page.evaluate(()=>AppBackend.packSuggestions('재방문'));
  const refreshed=proof(exp+600);
  await f.page.evaluate(token=>{fixture.changed({token});return AppBackend.packSuggestions('갱신');},refreshed);
  assert.deepEqual(requests(f,'packs/suggestions').map(r=>r.appCheck),[token,refreshed]);
  assert.deepEqual(await f.page.evaluate(key=>[fixture.appCheckForces,fixture.refreshes,localStorage.getItem(key),
   JSON.stringify(localStorage).includes('fixture.')],expiryKey),[[false],[],String((exp+600)*1000),false]);
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('캐시 유실로 발급이 느려져도 공개 조회와 팝업은 진행하고 로그인과 발급을 공유한다',async()=>{
 const f=await fixture({catalogPage:true,coldAppCheck:true,holdUi:true,holdAppCheck:true});
 try{
  await f.page.evaluate(key=>localStorage.setItem(key,String(Date.now()+600000)),expiryKey);
  await releaseCatalogUi(f.page);
  await f.page.waitForFunction(()=>fixture.appCheckForces.length===1,null,{timeout:3000});
  await f.page.evaluate(()=>AppBackend.packSuggestions('발급 중'));
  assert.equal(requests(f,'packs/suggestions')[0].appCheck,undefined);
  await signIn(f);
  assert.equal(requests(f,'registration').length,0);
  await f.page.evaluate(()=>fixture.releaseCheck());await ready(f);
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false]);
  assert.equal(requests(f,'registration').length,1);
 }finally{await f.close();}
});
test('저장소 사용 불가·만료 임박 시 기존 지연을 유지하고 메모리 증명으로 검색한다',async()=>{
 const token=proof(Math.floor(Date.now()/1000)+3600);
 for(const blocked of [false,true]){
  const f=await fixture({catalogPage:true,holdUi:true,openModal:false,appCheckToken:token});
  try{
   await f.page.evaluate(({key,blocked})=>{
    if(blocked)Object.defineProperty(window,'localStorage',{get(){throw Error('blocked');}});
    else localStorage.setItem(key,String(Date.now()+10000));
   },{key:expiryKey,blocked});
   await releaseCatalogUi(f.page);
   await f.page.evaluate(()=>fixture.delayed());
   await f.page.waitForFunction(()=>fixture.appCheckForces.length===1,null,{timeout:3000});
   await f.page.evaluate(()=>AppBackend.packSuggestions('합성'));
   assert.equal(requests(f,'packs/suggestions')[0].appCheck,token);
   assert.deepEqual(f.errors,[]);
  }finally{await f.close();}
 }
});
test('조기 복원이 실패하면 같은 만료 시각을 지우고 로그인에서 다시 시도한다',async()=>{
 const f=await fixture({catalogPage:true,holdUi:true,appError:{code:'appCheck/fetch-network-error'}});
 try{
  await f.page.evaluate(key=>localStorage.setItem(key,String(Date.now()+600000)),expiryKey);
  await releaseCatalogUi(f.page);
  await f.page.waitForFunction(key=>localStorage.getItem(key)===null,expiryKey,{timeout:3000});
  await f.page.evaluate(()=>{fixture.appError=null;return AppBackend.packSuggestions('복원 실패');});
  assert.equal(requests(f,'packs/suggestions')[0].appCheck,undefined);
  await signIn(f);await ready(f);
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false,false]);
  assert.equal(requests(f,'registration').length,1);
 }finally{await f.close();}
});

test('환경 확인 전에 검색창을 열어도 SDK는 실행하지 않고 확인 후 지연 예약을 한 번만 앞당긴다',async()=>{
 const f=await fixture({catalogPage:true,holdEnvironment:true,holdUi:true,coldAppCheck:true,openModal:false,waitForPreparation:false});
 try{
  await f.page.evaluate(()=>{
   const timer=window.setTimeout;
   fixture.intentTimers=[];
   window.setTimeout=(fn,delay,...args)=>{
    if(delay===400){fixture.intentTimers.push(fn);return 0;}
    return timer(fn,delay,...args);
   };
   AppBackend.prepareSearchServer();
   AppBackend.prepareSearchServer();
  });
  assert.deepEqual(await f.page.evaluate(()=>fixture.activations),[]);
  f.releaseServerPrepare();
  await f.page.waitForFunction(()=>document.body.dataset.prepared==='true');
  await releaseCatalogUi(f.page);
  await f.page.evaluate(()=>{
   AppBackend.prepareSearchServer();
   window.requestIdleCallback=fn=>fn();
   fixture.intentTimers[0]();
   fixture.delayed();
  });
  assert.deepEqual(await f.page.evaluate(()=>[fixture.intentTimers.length,fixture.appCheckForces]),[1,[false]]);
  assert.equal(requests(f,'environment').length,1);
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('이미 시작한 팩 조회는 검색 의도에 따른 발급을 앞당기지 않는다',async()=>{
 const f=await fixture({catalogPage:true,holdUi:true,coldAppCheck:true,openModal:false});
 try{
  await releaseCatalogUi(f.page);
  await f.page.evaluate(async()=>{
   const timer=window.setTimeout;
   window.setTimeout=(fn,delay,...args)=>{
    if(delay===400){fixture.intentTimer=fn;return 0;}
    return timer(fn,delay,...args);
   };
   window.requestIdleCallback=fn=>fn();
   AppBackend.prepareSearchServer();
   await AppBackend.packSuggestions('즉시');
   fixture.intentTimer();
  });
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[]);
  await f.page.evaluate(()=>fixture.delayed());
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false]);
  assert.equal(requests(f,'packs/suggestions').length,1);
 }finally{await f.close();}
});

test('캐시 힌트가 있어도 잘못된 환경에서는 SDK를 실행하지 않고 재시도는 환경을 다시 확인한다',async()=>{
 const {nativeSdk}=require('./fixtures/firebase-sdk-prepare.cjs');
 const f=await nativeSdk({catalogPage:true,restore:false,holdUi:true,openModal:false});
 const count=path=>f.requests.filter(r=>r.path==='/api/v2/'+path).length;
 try{
  await f.page.waitForFunction(()=>fixture.observerCalls===1);
  await f.page.evaluate(key=>localStorage.setItem(key,String(Date.now()+600000)),expiryKey);
  f.control.environment={environment:'preview',authMode:'demo'};
  await f.page.reload();
  await f.page.waitForFunction(()=>fixture.state().failed==='AUTH_PREPARATION_FAILED',null,{timeout:4000});
  assert.deepEqual(await f.page.evaluate(()=>[fixture.sdkEvents,fixture.appCheckForces]),[[],[]]);
  assert.equal(count('environment'),2);
  f.control.environment={environment:'production',authMode:'firebase'};
  await f.page.evaluate(()=>fixture.prepare());
  await f.page.waitForFunction(()=>fixture.observerCalls===1,null,{timeout:4000});
  assert.equal(count('environment'),3);
  assert.equal(count('registration'),0);
 }finally{await f.close();}
});

test('색인에 종류가 있는 이름은 느린 목록을 기다리거나 상세를 추가 요청하지 않는다',async()=>{
 const f=await fixture({catalogPage:true,openModal:false});
 let release;
 const gate=new Promise(resolve=>{release=resolve;});
 try{
  let searches=0,details=0;
  await f.page.route('**/api/v2/search?*',async route=>{
   searches++;await gate;await route.fulfill({json:{success:true,cards:[],next:null}});
  });
  await f.page.route('**/api/v2/cards/**',route=>{details++;return route.fallback();});
  const result=await f.page.evaluate(async()=>{
   const input=document.getElementById('card-search');
   input.focus();input.value='합성';
   const types=['Monster','Spell','Trap','Monster','Spell'];
   window.YgoCardSuggestionIndex={
    get:()=>types.map((_,i)=>({cid:String(4007+i),type:'name',value:'합성 '+i})),
    cardType:cid=>types[Number(cid)-4007],
   };
   AppBackend.prepareCatalogSearch(input);
   const matches=await AppBackend.prepareSuggestions(input.value,false);
   const cached=AppBackend.getCachedMainSuggestions(window.YgoCardSuggestionIndex.get());
   return [matches,cached].map(group=>group.map(item=>item.cardType));
  });
  assert.deepEqual(result[0],['Monster','Spell','Trap','Monster','Spell']);
  assert.deepEqual(result[1],result[0]);
  release();
  await f.page.waitForLoadState('networkidle');
  assert.equal(searches,1);
  assert.equal(details,0);
  assert.deepEqual(f.errors,[]);
 }finally{release();await f.close();}
});

test('이름 후보 5개는 검색 1건을 공유하고 토큰 준비 후 정확히 일치한 상세만 실제 선택과 공유한다',async()=>{
 const token=proof(Math.floor(Date.now()/1000)+3600);
 const f=await fixture({catalogPage:true,coldAppCheck:true,holdUi:true,openModal:false,appCheckToken:token});
 let release;
 const gate=new Promise(resolve=>{release=resolve;});
 try{
  const cards=Array.from({length:5},(_,i)=>({cid:String(4007+i),type:'Monster',name:'합성 카드 '+(4007+i)}));
  let searches=0;
  await f.page.route('**/api/v2/search?*',route=>{
   searches++;
   return route.fulfill({json:{success:true,cards,next:null}});
  });
  let details=0;
  await f.page.route('**/api/v2/cards/**',async route=>{details++;await gate;return route.fallback();});
  await f.page.evaluate(key=>{localStorage.setItem(key,String(Date.now()+600000));fixture.releaseUi();},expiryKey);
  await f.page.waitForFunction(()=>fixture.appCheckForces.length===1);
  const result=await f.page.evaluate(async cards=>{
   const input=document.getElementById('card-search');
   input.focus();input.value=cards[0].name;
   window.YgoCardSuggestionIndex={get:()=>cards.map(({cid,name})=>({cid,type:'name',value:name}))};
   const controller=new AbortController();
   AppBackend.prepareCatalogSearch(input);
   const matches=await AppBackend.prepareSuggestions(input.value,false,controller.signal);
   controller.abort();
   fixture.detail=AppBackend.request('getCardMetadata',{cid:cards[0].cid});
   return matches.map(item=>item.cardType);
  },cards);
  release();
  assert.deepEqual(result,Array(5).fill('Monster'));
  assert.equal((await f.page.evaluate(()=>fixture.detail)).cid,'4007');
  assert.equal(searches,1);
  assert.equal(details,1);
  assert.equal(requests(f,'cards/4007')[0].appCheck,token);
  assert.equal(requests(f,'cards/4007')[0].authorization,undefined);
  assert.deepEqual(f.errors,[]);
 }finally{release();await f.close();}
});

test('앱 증명이 늦어도 모바일 이름 후보를 표시하고 준비 후에는 현재 입력의 상세 한 장만 받는다',async()=>{
 const token=proof(Math.floor(Date.now()/1000)+3600);
 const f=await fixture({catalogPage:true,coldAppCheck:true,holdUi:true,holdAppCheck:true,openModal:false,appCheckToken:token});
 try{
  const cards=Array.from({length:5},(_,i)=>({cid:String(4007+i),type:'Monster',name:'합성 카드 '+(4007+i)}));
  let searches=0;
  await f.page.route('**/api/v2/search?*',route=>{
   searches++;
   return route.fulfill({json:{success:true,cards,next:null}});
  });
  await f.page.evaluate(key=>{localStorage.setItem(key,String(Date.now()+600000));fixture.releaseUi();},expiryKey);
  await f.page.waitForFunction(()=>fixture.appCheckForces.length===1);
  const count=await f.page.evaluate(async cards=>{
   const input=document.createElement('input');
   input.id='mobile-card-search';document.body.append(input);
   input.focus();input.value=cards[0].name;
   window.YgoCardSuggestionIndex={get:()=>cards.map(({cid,name})=>({cid,type:'name',value:name}))};
   AppBackend.prepareCatalogSearch(input);
   return (await AppBackend.prepareSuggestions(input.value,true)).length;
  },cards);
  assert.equal(count,5);
  assert.equal(searches,1);
  assert.equal(f.calls.filter(r=>r.path.startsWith('/api/v2/cards/')).length,0);
  const response=f.page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v2/cards/4007',{timeout:3000});
  await f.page.evaluate(()=>fixture.releaseCheck());
  await response;
  const details=f.calls.filter(r=>r.path.startsWith('/api/v2/cards/'));
  assert.equal(details.length,1);
  assert.equal(details[0].appCheck,token);
  assert.equal(details[0].authorization,undefined);
 }finally{await f.close();}
});

const searchHost='https://ygo-supabase-production-e4pt3uwcya-du.a.run.app';
const pageHost='https://ygo-synapse.web.app';
async function listSearch(f,prepare=false){
 return f.page.evaluate(async prepare=>{
  window.YgoCardNameAutocomplete={normalize:s=>s};
  const state={query:'합성'};
  if(prepare){
   const input=document.getElementById('card-search');
   input.focus();input.value=state.query;
   AppBackend.prepareCatalogSearch(input);
   AppBackend.prepareCatalogSearch(input,{suggestionReady:true});
  }
  await AppBackend.loadCatalog(state,{isCurrent:()=>true,onProgress(){},onComplete(){}});
  return state.error;
 },prepare);
}
async function watchList(f,respond){
 const calls=[];
 await f.page.route('**/api/v2/search?*',route=>{
  const req=route.request(),url=new URL(req.url());
  const headers={'Access-Control-Allow-Origin':pageHost,'Access-Control-Allow-Headers':'X-Firebase-AppCheck'};
  if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
  calls.push({origin:url.origin,params:url.searchParams,headers:req.headers()});
  return respond(route,headers,calls.length);
 });
 return calls;
}
test('추천 취소 후 Enter는 진행 중인 App Check 목록 요청을 이어 쓴다',async()=>{
 const token=proof(Math.floor(Date.now()/1000)+3600);
 const f=await fixture({catalogPage:true,directRead:true,coldAppCheck:true,appCheckToken:token});
 let release;
 const gate=new Promise(resolve=>{release=resolve;});
 try{
  await signIn(f);await ready(f);
  const calls=await watchList(f,async(route,headers)=>{
   await gate;
   return route.fulfill({headers,json:{cards:[],next:null}});
  });
  const started=f.page.waitForRequest(req=>req.method()==='GET' && req.url().includes('/api/v2/search?'));
  await f.page.evaluate(()=>{
   window.YgoCardNameAutocomplete={normalize:s=>s};
   const input=document.getElementById('card-search');
   input.focus();input.value='합성';
   window.YgoCardSuggestionIndex={get:()=>[{type:'name',value:input.value}]};
   fixture.controller=new AbortController();
   AppBackend.prepareCatalogSearch(input);
   fixture.pending=AppBackend.prepareSuggestions(input.value,false,fixture.controller.signal);
  });
  await started;
  await f.page.evaluate(()=>{
   fixture.controller.abort();
   const state={query:'합성'};
   fixture.list=AppBackend.loadCatalog(state,{isCurrent:()=>true,onProgress(){},onComplete(){}}).then(()=>state.error);
  });
  release();
  assert.deepEqual(await f.page.evaluate(()=>Promise.all([fixture.pending,fixture.list])),[false,'']);
  assert.equal(calls.length,1);
  assert.equal(calls[0].origin,searchHost);
  assert.equal(calls[0].headers['x-firebase-appcheck'],token);
  assert.equal(calls[0].headers.authorization,undefined);
 }finally{release();await f.close();}
});
test('일반 목록은 준비한 첫 요청과 다음 페이지에만 직접 연결하고 로그인 토큰과 쿠키는 보내지 않는다',async()=>{
 const token=proof(Math.floor(Date.now()/1000)+3600);
 const f=await fixture({catalogPage:true,directRead:true,coldAppCheck:true,appCheckToken:token});
 try{
  await signIn(f);await ready(f);
  await f.page.context().addCookies([{name:'synthetic',value:'private',url:searchHost}]);
  const calls=await watchList(f,(route,headers,i)=>route.fulfill({headers,json:{cards:[],next:i===1?'42':null}}));
  assert.equal(await listSearch(f,true),'');
  assert.deepEqual(calls.map(c=>[c.origin,c.params.get('after')]),[[searchHost,'0'],[searchHost,'42']]);
  for(const c of calls){
   assert.equal(c.headers['x-firebase-appcheck'],token);
   assert.equal(c.headers.authorization,undefined);
   assert.equal(c.headers.cookie,undefined);
   assert.deepEqual([...c.params.keys()],['q','locale','after','limit']);
  }
  await f.page.evaluate(()=>AppBackend.request('searchCardByName',{name:'합성'}));
  assert.equal(calls[2].origin,pageHost);
  await f.page.evaluate(()=>AppBackend.packSuggestions('합성'));
  assert.equal(requests(f,'packs/suggestions')[0].origin,pageHost);
  assert.equal(requests(f,'registration').filter(r=>r.method==='GET').length,1);
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false]);
 }finally{await f.close();}
});
for(const prepare of [true,false])test('직접 연결 실패 후 일반 목록만 기존 경로로 복귀하고 로그인은 유지한다 '+(prepare?'사전 검색':'즉시 검색'),async()=>{
 const f=await fixture({catalogPage:true,directRead:true});
 try{
  const calls=await watchList(f,(route,headers,i)=>i===1?route.abort('failed'):route.fulfill({headers,json:{cards:[]}}));
  assert.equal(await listSearch(f,prepare),'');
  assert.equal(await listSearch(f),'');
  assert.deepEqual(calls.map(c=>c.origin),[searchHost,pageHost,pageHost]);
  await signIn(f);await ready(f);
  assert.equal(requests(f,'registration').find(r=>r.method==='GET').origin,searchHost);
 }finally{await f.close();}
});
test('증명 발급 중에도 목록을 조회하고 HTTP 오류를 다른 경로에 재전송하지 않는다',async()=>{
 const f=await fixture({catalogPage:true,directRead:true,coldAppCheck:true,holdAppCheck:true,openModal:false});
 try{
  const calls=await watchList(f,(route,headers,i)=>route.fulfill({headers,status:i===1?429:200,json:{cards:[]}}));
  assert.ok(await listSearch(f));
  assert.equal(await listSearch(f),'');
  assert.deepEqual(calls.map(c=>[c.origin,c.headers['x-firebase-appcheck']]),[[searchHost,undefined],[searchHost,undefined]]);
 }finally{await f.close();}
});

test('운영 환경 확인 전에는 기존 경로로 즉시 검색하고 취소된 사전 검색은 직접 연결을 끄지 않는다',async()=>{
 const f=await fixture({catalogPage:true,directRead:true,holdEnvironment:true,waitForPreparation:false,openModal:false});
 let release;
 const gate=new Promise(resolve=>{release=resolve;});
 try{
  const calls=await watchList(f,async(route,headers,i)=>{
   if(i===2)await gate;
   return route.fulfill({headers,json:{cards:[]}});
  });
  assert.equal(await listSearch(f),'');
  f.releaseServerPrepare();
  await f.page.waitForFunction(()=>document.body.dataset.prepared==='true');
  const started=f.page.waitForRequest(r=>r.url().startsWith(searchHost+'/api/v2/search?')&&r.method()==='GET',{timeout:3000});
  await f.page.evaluate(()=>{
   const input=document.getElementById('card-search');
   input.focus();input.value='변경 전';
   AppBackend.prepareCatalogSearch(input);
   AppBackend.prepareCatalogSearch(input,{suggestionReady:true});
  });
  await started;
  await f.page.evaluate(()=>AppBackend.prepareCatalogSearch(null));
  release();
  assert.equal(await listSearch(f),'');
  assert.deepEqual(calls.map(c=>c.origin),[pageHost,searchHost,searchHost]);
 }finally{release();await f.close();}
});

async function watchDetails(f, firstFailure){
 const calls=[];
 await f.page.route('**/api/v2/cards/**',async route=>{
  const req=route.request(),url=new URL(req.url());
  const headers={'Access-Control-Allow-Origin':pageHost,'Access-Control-Allow-Headers':'X-Firebase-AppCheck'};
  if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
  calls.push({origin:url.origin,headers:await req.allHeaders()});
  if(calls.length===1 && firstFailure)return firstFailure(route,headers);
  const cid=url.pathname.split('/').pop();
  return route.fulfill({headers,json:{card:{cid,name:'합성',type:'Monster',properties:[],localizations:[{locale:'ko',name:'합성'}],artworks:[],variants:[],printings:[],rarities:[]}}});
 });
 return calls;
}
function openDetail(f,cid){
 return f.page.evaluate(cid=>AppBackend.request('getCardMetadata',{cid,detailRequest:true}).then(v=>v.cid),cid);
}
test('상세 화면은 앱 증명만 전송하고 동일 조회를 공유하며 일반 메타 조회는 기존 경로를 유지한다',async()=>{
 const token=proof(Math.floor(Date.now()/1000)+3600);
 const f=await fixture({catalogPage:true,directRead:true,coldAppCheck:true,appCheckToken:token});
 try{
  await signIn(f);await ready(f);
  await f.page.context().addCookies([{name:'synthetic',value:'private',url:searchHost}]);
  const calls=await watchDetails(f);
  assert.deepEqual(await Promise.all([openDetail(f,'4007'),openDetail(f,'4007')]),['4007','4007']);
  await f.page.evaluate(()=>AppBackend.request('getCardMetadata',{cid:'4041'}));
  assert.deepEqual(calls.map(c=>c.origin),[searchHost,pageHost]);
  assert.equal(calls[0].headers['x-firebase-appcheck'],token);
  assert.equal(calls[0].headers.authorization,undefined);
  assert.equal(calls[0].headers.cookie,undefined);
  assert.deepEqual(await f.page.evaluate(()=>fixture.appCheckForces),[false]);
 }finally{await f.close();}
});
test('상세 연결 오류만 기존 경로로 한 번 복구하고 목록과 로그인 직접 연결을 유지한다',async()=>{
 const f=await fixture({catalogPage:true,directRead:true});
 try{
  const calls=await watchDetails(f,route=>route.abort('failed'));
  assert.equal(await openDetail(f,'4007'),'4007');
  assert.equal(await openDetail(f,'-8'),'-8');
  assert.deepEqual(calls.map(c=>c.origin),[searchHost,pageHost,pageHost]);
  const lists=await watchList(f,(route,headers)=>route.fulfill({headers,json:{cards:[]}}));
  assert.equal(await listSearch(f),'');
  assert.equal(lists[0].origin,searchHost);
  await signIn(f);await ready(f);
  assert.equal(requests(f,'registration').find(r=>r.method==='GET').origin,searchHost);
 }finally{await f.close();}
});
test('상세 HTTP 오류는 재전송하지 않고 앱 증명 발급을 기다리지 않는다',async()=>{
 const f=await fixture({catalogPage:true,directRead:true,coldAppCheck:true,holdAppCheck:true,openModal:false});
 try{
  const calls=await watchDetails(f,(route,headers)=>route.fulfill({headers,status:429,json:{code:'RATE_LIMIT'}}));
  await assert.rejects(openDetail(f,'4007'),/RATE_LIMIT/);
  assert.equal(await openDetail(f,'4041'),'4041');
  assert.deepEqual(calls.map(c=>[c.origin,c.headers['x-firebase-appcheck']]),[[searchHost,undefined],[searchHost,undefined]]);
 }finally{await f.close();}
});
