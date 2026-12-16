'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {sharedLoginFixture,requests,signIn,ready,failed}=require('./fixtures/supabase-login.cjs');
const fixture=sharedLoginFixture();
const account={inventoryCatalogVersion:1,inventoryCatalogBatchVersion:1};
async function payload(f){return f.page.evaluate(()=>({snapshot:fixture.lastSnapshot,names:CardDataStore.allCardNames,numbers:CardDataStore.allCardNumbers,master:CardDataStore.masterJSON,
 metadata:[...cidMetaMemoryCache].map(([id,{cachedAt,...value}])=>[id,value])}));}
// 한 전송 방식당 새 페이지에서 한 번만 로그인한다. 비교에는 결과 데이터만 재사용한다.
const sharedAccount = { ...account, inventoryCatalogWireVersion: 1 };
async function loadCatalog({ versions, batches, shared = false, inlineCatalog = false }) {
  const f = await fixture({ inventoryCount: 1000, account: versions, inlineCatalog, detailDelay: 2 });
  const formats = [];
  f.page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v2/catalog/inventory-batches') {
      formats.push(request.postDataJSON().wireFormat);
    }
  });
  try {
    await signIn(f);
    await ready(f);
    const calls = requests(f, 'catalog/inventory-batches');
    assert.equal(calls.length, batches);
    assert.equal(requests(f, 'catalog/registration').length, batches ? 0 : 40);
    assert.equal(requests(f, 'registration').length, 1);
    assert.equal(requests(f, 'registration')[0].appCheck, 'synthetic-app-check');
    assert.equal(requests(f, 'bootstrap').length, 0);
    assert.equal(await f.page.evaluate(() => fixture.indexCalls), 1);
    assert.deepEqual(formats, Array(batches).fill(shared ? 'shared-rarities-v1' : undefined));
    assert(calls.every(call => call.appCheck === 'synthetic-app-check' && !call.authorization));
    assert.equal(f.traffic.peak, 2);
    assert.equal(f.traffic.rejected, 0);
    assert(f.traffic.batchSizes.every(size => size <= 25));
    if (batches) {
      assert.equal(f.traffic.workPeak, 2);
      assert.equal(f.traffic.groupCompleted, batches * 4);
      assert(f.traffic.bundleSizes.every(size => size === 4));
    }
    return await payload(f);
  } finally {
    await f.close();
  }
}

test('보유 1000종의 결과·순서·색인과 요청 수를 전송 방식별로 비교한다', async t => {
  const baseline = await loadCatalog({ versions: { inventoryCatalogVersion: 1 }, batches: 0 });
  for (const [name, options] of [
    ['40회 개별 요청을 10회로 묶고 동시 작업을 2개로 제한한다', { versions: account, batches: 10 }],
    ['지원 표식이 있으면 레어도를 공유해 10회 요청한다', { versions: sharedAccount, batches: 10, shared: true }],
    ['초기 100종을 포함하면 추가 요청은 9회다', { versions: sharedAccount, batches: 9, shared: true, inlineCatalog: true }],
  ]) {
    await t.test(name, async () => assert.deepEqual(await loadCatalog(options), baseline));
  }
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
