'use strict';
const{test}=require('node:test'),assert=require('node:assert/strict');
const{fixture,signIn,ready,failed,requests}=require('./fixtures/supabase-login.cjs');
const account={inventoryCatalogVersion:1,inventoryCatalogBatchVersion:1,inventoryCatalogWireVersion:1};
for(const count of [0,64,100,1000])test(`초기 응답의 ${count}종도 기존 결과·순서·전체 완료 장벽을 지키고 첫100종의 추가 요청을 없앤다`,async()=>{
 const values=[];
 for(const inlineCatalog of [false,true]){
  const f=await fixture({inventoryCount:count,account,inlineCatalog});try{await signIn(f);await ready(f);
   values.push(await f.page.evaluate(()=>({snapshot:fixture.lastSnapshot,names:CardDataStore.allCardNames,numbers:CardDataStore.allCardNumbers,master:CardDataStore.masterJSON,metadata:[...cidMetaMemoryCache].map(([id,{cachedAt,...row}])=>[id,row])})));
   assert.equal(requests(f,'catalog/inventory-batches').length,Math.ceil(Math.max(0,count-(inlineCatalog?100:0))/100));
   assert.equal(requests(f,'registration').length,1);assert.equal(requests(f,'registration')[0].appCheck,'synthetic-app-check');
   assert.equal(requests(f,'bootstrap').length,0);
  }finally{await f.close();}
 }
 assert.deepEqual(values[0],values[1]);
});
for(const badSeed of ['version','wire','foreign','missing','order','rowTag','rowWidth','rowSchema'])test('잘못된 초기 카드 '+badSeed+'는 부분 적용·추가 요청으로 우회하지 않는다',async()=>{
 const f=await fixture({inventoryCount:100,account,inlineCatalog:true,badSeed});try{await signIn(f);await failed(f);assert.equal(await f.page.locator('#applied').textContent(),'0');assert.equal(requests(f,'catalog/inventory-batches').length,0);assert.equal(await f.page.evaluate(()=>fixture.indexCalls),0);}finally{await f.close();}
});
test('통합 응답이 늦게 끝나도 전체 카드가 준비되기 전 로딩을 끝내지 않는다',async()=>{
 const f=await fixture({inventoryCount:100,account,inlineCatalog:true,holdBootstrap:true});try{await signIn(f);await f.page.waitForFunction(()=>fixture.state().checking);assert.equal(await f.page.locator('#applied').textContent(),'0');assert.equal(await f.page.locator('#loading-overlay').isVisible(),true);f.release();await ready(f);}finally{await f.close();}
});

test('구형 API의 객체 전송도 새 클라이언트에서 그대로 복원된다',async()=>{
 const f=await fixture({inventoryCount:100,account,inlineCatalog:true,legacyCatalogRows:true});try{await signIn(f);await ready(f);assert.equal(requests(f,'catalog/inventory-batches').length,0);}finally{await f.close();}
});
