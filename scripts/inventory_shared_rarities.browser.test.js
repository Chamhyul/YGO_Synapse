'use strict';
const{test}=require('node:test'),assert=require('node:assert/strict');
const{sharedLoginFixture,signIn,failed,requests}=require('./fixtures/supabase-login.cjs');
const fixture=sharedLoginFixture();
// 1000종 정상 응답의 전송 방식별 비교는 inventory_bundles.browser.test.js에서 실행한다.
for(const badWire of ['version','rarities','mixed'])test('공유 레어도 '+badWire+' 응답은 부분 반영·다른 경로 재요청을 하지 않는다',async()=>{
 const f=await fixture({inventoryCount:100,account:{inventoryCatalogVersion:1,inventoryCatalogBatchVersion:1,inventoryCatalogWireVersion:1},badWire});
 try{await signIn(f);await failed(f);assert.equal(await f.page.locator('#applied').textContent(),'0');assert.equal(requests(f,'catalog/inventory-batches').length,1);assert.equal(requests(f,'catalog/registration').length,0);assert.equal(await f.page.evaluate(()=>fixture.indexCalls),0);}finally{await f.close();}
});
