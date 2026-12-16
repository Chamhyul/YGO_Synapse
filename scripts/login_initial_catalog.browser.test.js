'use strict';
const{test}=require('node:test'),assert=require('node:assert/strict');
const{sharedLoginFixture,signIn,ready,failed,requests}=require('./fixtures/supabase-login.cjs');
const fixture=sharedLoginFixture();
const account={inventoryCatalogVersion:1,inventoryCatalogBatchVersion:1,inventoryCatalogWireVersion:1};
// 1000종 정상 응답의 전송 방식별 비교는 inventory_bundles.browser.test.js에서 실행한다.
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
