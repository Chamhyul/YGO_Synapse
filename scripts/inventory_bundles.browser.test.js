'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {fixture,requests,signIn,ready,failed}=require('./fixtures/supabase-login.cjs');
const account={inventoryCatalogVersion:1,inventoryCatalogBatchVersion:1};
async function payload(f){return f.page.evaluate(()=>({snapshot:fixture.lastSnapshot,names:CardDataStore.allCardNames,numbers:CardDataStore.allCardNumbers,master:CardDataStore.masterJSON,
 metadata:[...cidMetaMemoryCache].map(([id,{cachedAt,...value}])=>[id,value])}));}
test('1000종은 40개 기존 요청과 같은 전체 결과·순서를 10개 요청으로 만들고 하위 동시 작업은 2개다',async()=>{
 const values=[];
 for(const combined of [false,true]){
  const f=await fixture({inventoryCount:1000,account:combined?account:{inventoryCatalogVersion:1},detailDelay:2});
  try{await signIn(f);await ready(f);values.push(await payload(f));
   assert.equal(requests(f,combined?'catalog/inventory-batches':'catalog/registration').length,combined?10:40);
   assert.equal(f.traffic.peak,2);assert.equal(f.traffic.rejected,0);assert(f.traffic.batchSizes.every(size=>size<=25));
   if(combined){assert.equal(f.traffic.workPeak,2);assert.equal(f.traffic.groupCompleted,40);assert(f.traffic.bundleSizes.every(size=>size===4));
    assert(requests(f,'catalog/inventory-batches').every(call=>call.appCheck==='synthetic-app-check'&&!call.authorization));}
  }finally{await f.close();}
 }
 assert.deepEqual(values[1],values[0]);
});
test('새 지원 표식이 없는 API는 기존 25종 경로를 사용한다',async()=>{
 const f=await fixture({inventoryCount:125,account:{inventoryCatalogVersion:1}});
 try{await signIn(f);await ready(f);assert.equal(requests(f,'catalog/registration').length,5);assert.equal(requests(f,'catalog/inventory-batches').length,0);}finally{await f.close();}
});
test('뒤 HTTP 응답이 먼저 끝나도 25종 묶음의 원래 순서로 한 번만 반영한다',async()=>{
 const f=await fixture({inventoryCount:200,account,detailDelay:1,detailDelays:[120,1,1,1,1,1,1,1]});
 try{await signIn(f);await ready(f);assert.equal(f.traffic.completed[0],1);assert.equal(await f.page.evaluate(()=>fixture.indexCalls),1);
  const cids=await f.page.evaluate(()=>[...cidMetaMemoryCache.keys()]);assert.deepEqual(cids,Array.from({length:200},(_,i)=>String(4007+i)));
 }finally{await f.close();}
});
for(const badBundle of ['order','missing','duplicate','foreign','marker'])test('잘못된 합친 응답 '+badBundle+'는 부분 반영이나 구형 경로 우회를 하지 않는다',async()=>{
 const f=await fixture({inventoryCount:100,account,badBundle});
 try{await signIn(f);await failed(f);assert.equal(await f.page.locator('#applied').textContent(),'0');assert.equal(requests(f,'catalog/registration').length,0);assert.equal(await f.page.evaluate(()=>fixture.indexCalls),0);}finally{await f.close();}
});
test('하위 카드가 누락되면 다음 요청·부분 캐시 적용을 막는다',async()=>{
 const f=await fixture({inventoryCount:1000,account,holdDetails:true,incompleteBatchIndex:0});
 try{
  await signIn(f);
  for(const index of [0,2,3,4]){
   for(let i=0;i<100&&f.traffic.groupStarted<=index;i++)await new Promise(r=>setTimeout(r,10));
   assert(f.traffic.groupStarted>index);f.releaseDetail(index);
  }
  await failed(f);assert.equal(f.traffic.started,2);assert.equal(requests(f,'catalog/registration').length,0);assert.equal(await f.page.evaluate(()=>fixture.indexCalls),0);
 }finally{await f.close();}
});
for(const mode of ['signout','timeout'])test('합친 요청의 '+mode+' 뒤 늦은 자료로 로그인이나 캐시를 복원하지 않는다',async()=>{
 const f=await fixture({inventoryCount:1000,account,holdDetails:true,controlledTimeouts:true});
 try{await signIn(f);for(let i=0;i<100&&f.traffic.groupStarted<2;i++)await new Promise(r=>setTimeout(r,10));assert.equal(f.traffic.groupStarted,2);
  if(mode==='signout')await f.page.evaluate(()=>fixture.signOut());else{await f.page.evaluate(()=>fixture.deadlines.at(-1).abort());await failed(f);}
  f.releaseDetails();await f.page.waitForTimeout(30);assert.equal(await f.page.locator('#applied').textContent(),'0');assert.equal(await f.page.evaluate(()=>fixture.indexCalls),0);
 }finally{await f.close();}
});
test('429는 자동 작은 요청 우회 없이 실패하고 사용자의 같은 계정 재시도만 허용한다',async()=>{
 const f=await fixture({inventoryCount:100,account,detailStatus:429});
 try{await signIn(f);await failed(f);assert.equal(requests(f,'catalog/inventory-batches').length,1);assert.equal(requests(f,'catalog/registration').length,0);
  f.control.detailStatus=0;await f.page.locator('#service-login-retry-btn').click();await ready(f);assert.equal(await f.page.evaluate(()=>fixture.popupCalls),1);
 }finally{await f.close();}
});
