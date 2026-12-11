'use strict';
const{test}=require('node:test'),assert=require('node:assert/strict');
const{sharedLoginFixture,signIn,ready,failed,requests}=require('./fixtures/supabase-login.cjs');
const fixture=sharedLoginFixture();
const account={inventoryCatalogVersion:1,inventoryCatalogBatchVersion:1,inventoryCatalogWireVersion:1};
test('구형 compact 초기 응답은 1,000종 전체 결과를 보존하고 첫 100종 추가 요청을 없앤다',async()=>{
 const count=1000;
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
test('스키마가 손상된 구형 초기 카탈로그는 부분 적용·추가 요청으로 우회하지 않는다',async()=>{
 const f=await fixture({inventoryCount:100,account,inlineCatalog:true,badSeed:'rowSchema'});try{
  await signIn(f);await failed(f);
  assert.equal(await f.page.locator('#applied').textContent(),'0');
  assert.equal(requests(f,'catalog/inventory-batches').length,0);
  assert.equal(await f.page.evaluate(()=>fixture.indexCalls),0);
 }finally{await f.close();}
});

test('구형 API의 객체 전송도 새 클라이언트에서 그대로 복원된다',async()=>{
 const f=await fixture({inventoryCount:100,account,inlineCatalog:true,legacyCatalogRows:true});try{await signIn(f);await ready(f);assert.equal(requests(f,'catalog/inventory-batches').length,0);}finally{await f.close();}
});
