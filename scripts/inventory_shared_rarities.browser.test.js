'use strict';
const{test}=require('node:test'),assert=require('node:assert/strict');
const{sharedLoginFixture,signIn,ready,failed,requests}=require('./fixtures/supabase-login.cjs');
const fixture=sharedLoginFixture();
test('레어도 공유 전송은 1000종 결과·순서·색인·App Check·10요청을 보존하며 지원 표식으로만 사용한다',async()=>{
 const values=[];
 for(const shared of [false,true]){
  const f=await fixture({inventoryCount:1000,account:{inventoryCatalogVersion:1,inventoryCatalogBatchVersion:1,...(shared?{inventoryCatalogWireVersion:1}:{})}});
  try{await signIn(f);await ready(f);
   values.push(await f.page.evaluate(()=>({snapshot:fixture.lastSnapshot,names:CardDataStore.allCardNames,numbers:CardDataStore.allCardNumbers,master:CardDataStore.masterJSON,metadata:[...cidMetaMemoryCache].map(([id,{cachedAt,...value}])=>[id,value])})));
   assert.equal(requests(f,'catalog/inventory-batches').length,10);assert.equal(requests(f,'catalog/registration').length,0);
   assert(requests(f,'catalog/inventory-batches').every(c=>c.appCheck==='synthetic-app-check'&&!c.authorization));
   assert.equal(await f.page.evaluate(()=>fixture.indexCalls),1);
  }finally{await f.close();}
 }
 assert.deepEqual(values[0],values[1]);
});
for(const badWire of ['version','rarities','mixed'])test('공유 레어도 '+badWire+' 응답은 부분 반영·다른 경로 재요청을 하지 않는다',async()=>{
 const f=await fixture({inventoryCount:100,account:{inventoryCatalogVersion:1,inventoryCatalogBatchVersion:1,inventoryCatalogWireVersion:1},badWire});
 try{await signIn(f);await failed(f);assert.equal(await f.page.locator('#applied').textContent(),'0');assert.equal(requests(f,'catalog/inventory-batches').length,1);assert.equal(requests(f,'catalog/registration').length,0);assert.equal(await f.page.evaluate(()=>fixture.indexCalls),0);}finally{await f.close();}
});
