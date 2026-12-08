'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {fixture,signIn,ready,failed,requests}=require('./fixtures/supabase-login.cjs');
const rows=f=>f.notices.filter(s=>s.startsWith('[YGO login timing] ')).map(s=>JSON.parse(s.slice(s.indexOf('] ')+2)));
test('실제 Supabase 로그인 경로가 공급자·UI대기·증명·HTTP·JSON·카드·색인·변환·렌더를 같은 흐름으로 기록한다',async()=>{
 for(const popupWindow of ['writable','readonly']){
  const f=await fixture({loginTiming:true,popupWindow,inventoryCount:125,account:{inventoryCatalogVersion:1,inventoryCatalogBatchVersion:1},detailDelay:5});
  try{
   await signIn(f);await ready(f);const logs=rows(f);assert.equal(logs.length,1);const value=logs[0];assert.equal(value.outcome,'ready');assert.equal(value.mode,'popup');
   for(const name of ['provider_round_trip','ui_ready_wait','registration_gate','id_token','app_check','http','response_json','inventory_catalog','catalog_index','inventory_receive','snapshot','render'])assert(value.spans.some(s=>s.name===name&&s.ok),name);
   assert(value.inventoryReadyMs<=value.entryReadyMs&&value.entryReadyMs<=value.totalMs);assert.equal(requests(f,'registration').length,1);assert.equal(requests(f,'catalog/inventory-batches').length,2);
   assert(!JSON.stringify(value).includes('synthetic'));assert(!JSON.stringify(value).includes('TEST-'));assert.equal(value.droppedSpans,0);

   const browserState=await f.page.evaluate(()=>({activated:fixture.popupActivated,opened:fixture.windowOpened,restored:fixture.openRestored()}));
   assert.deepEqual(browserState,{activated:true,opened:true,restored:true});
   const popup=value.popup;
   assert.equal(popup.outcome,'resolved');
   assert.equal(popup.openHookInstalled,popupWindow==='writable');
   assert.deepEqual(popup.resources.filter(r=>['auth_idp','auth_lookup'].includes(r.category)).map(r=>r.category).sort(),['auth_idp','auth_lookup']);
   if(popupWindow==='writable'){
    assert.equal(popup.opened,true);
    assert(Number.isFinite(popup.marks.window_open_call));
   }
   assert(!JSON.stringify(value).includes('PRIVATE'));
  }finally{await f.close();}
 }
});
test('기존 로그인 복원·HTTP 실패도 같은 보호/복구 경계와 실제 완료 상태로 계측한다',async()=>{
 for(const failure of [false,true]){const f=await fixture({loginTiming:true,restore:true,registrationStatus:failure?503:200});
  try{failure?await failed(f):await ready(f);const value=rows(f).at(-1);assert.equal(value.mode,'restore');assert.equal(value.outcome,failure?'failed':'ready');if(failure)assert(!Object.hasOwn(value,'entryReadyMs'));assert.equal(requests(f,'registration').length,1);assert(!JSON.stringify(value).includes('synthetic'));}finally{await f.close();}}
});
test('계측 콘솔 거부가 토큰 검증·같은 계정 로그인·원래 결과를 바꾸지 않는다',async()=>{
 const f=await fixture({loginTiming:true});try{await f.page.evaluate(()=>console.info=()=>{throw Error('PRIVATE');});await signIn(f);await ready(f);assert.equal(requests(f,'registration').length,1);assert.equal(requests(f,'registration')[0].appCheck,'synthetic-app-check');}finally{await f.close();}
});
