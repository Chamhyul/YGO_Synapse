'use strict';
const{test}=require('node:test'),assert=require('node:assert/strict');
const{sharedLoginFixture,requests,signIn,ready,failed}=require('./fixtures/supabase-login.cjs');
const fixture=sharedLoginFixture();
const account={inventoryCatalogVersion:1,inventoryCatalogBatchVersion:1,inventoryCatalogWireVersion:1};
for(const inventoryCount of [0,1,64,100,1000])test(`읽기 모델 ${inventoryCount}종은 기존 전체 보유 결과·순서·설정과 같고 추가 카드 요청이 없다`,async()=>{
 const values=[];
 for(const readView of [false,true]){
  const f=await fixture({inventoryCount,account,modelFixture:true,denseCards:true,readView});
  try{await signIn(f);await ready(f);values.push(await f.page.evaluate(()=>({snapshot:fixture.lastSnapshot,meta:AppBackend.inventoryState})));
   assert.equal(requests(f,'catalog/inventory-batches').length,readView?0:Math.ceil(inventoryCount/100));
   assert.equal(requests(f,'catalog/registration').length,0);assert.equal(f.calls.filter(c=>c.path.startsWith('/api/v2/cards/')).length,0);assert.equal(values.at(-1).meta.phase,'ready');
   assert.equal(requests(f,'registration').length,1);assert.equal(requests(f,'registration')[0].appCheck,'synthetic-app-check');
  }finally{await f.close();}
 }
 assert.deepEqual(values[1].snapshot,values[0].snapshot);
});
for(const badView of ['version','missingVersion','count','foreign','location','duplicate','printing','source','shape','complete','summary','numberDuplicate','zeroCount','paddedCount','missingNumber','sourceGroup','variant'])test('손상된 읽기 모델 '+badView+'는 부분 적용이나 구형 경로로 우회하지 않는다',async()=>{
 const f=await fixture({inventoryCount:3,modelFixture:true,readView:true,badView,account});try{await signIn(f);await failed(f);assert.equal(await f.page.locator('#applied').textContent(),'0');assert.equal(requests(f,'catalog/inventory-batches').length,0);assert.equal(requests(f,'bootstrap').length,0);}finally{await f.close();}
});
test('읽기 모델도 계정 전환 뒤 늦은 응답을 적용하지 않는다',async()=>{
 const f=await fixture({inventoryCount:64,modelFixture:true,readView:true,holdBootstrap:true,account});try{await signIn(f);await f.page.waitForFunction(()=>fixture.state().checking);await f.page.evaluate(()=>fixture.signOut());f.release();await f.page.waitForTimeout(40);assert.equal(await f.page.locator('#applied').textContent(),'0');assert.equal(await f.page.evaluate(()=>AppBackend.inventoryState.uid),null);}finally{await f.close();}
});
test('단일 상태의 보유 행은 수정 불가이며 새 상세 조회는 한 번만 실행한다',async()=>{
 const f=await fixture({inventoryCount:3,modelFixture:true,readView:true,account});try{await signIn(f);await ready(f);
  const value=await f.page.evaluate(async()=>{const rows=fixture.lastSnapshot.allCards;const changed=Reflect.set(rows[0],3,999);
   const [a,b]=await Promise.all([AppBackend.request('getCardMetadata',{cid:'4007'}),AppBackend.request('getCardMetadata',{cid:'4007'})]);return{changed,quantity:rows[0][3],frozen:Object.isFrozen(rows)&&Object.isFrozen(rows[0]),full:a.isFull&&b.isFull};});
  assert.equal(value.changed,false);assert.equal(value.quantity,3);assert.equal(value.frozen,true);assert.equal(value.full,true);assert.equal(f.calls.filter(c=>c.path==='/api/v2/cards/4007').length,1);
 }finally{await f.close();}
});

test('실제 화면 캐시도 읽기 모델 적용·상세 승격·로그아웃 뒤 단일 상태와 일치한다',async()=>{
 const f=await fixture({inventoryCount:64,modelFixture:true,readView:true,realCache:true,account});try{await signIn(f);await ready(f);
  assert.equal(await f.page.evaluate(()=>cardCacheInstance.getInventory()===fixture.lastSnapshot.allCards),true);
  await f.page.evaluate(()=>AppBackend.request('getCardMetadata',{cid:'4007'}));
  assert.deepEqual(await f.page.evaluate(()=>cardCacheInstance.getInventory()),await f.page.evaluate(()=>fixture.lastSnapshot.allCards));
  await f.page.evaluate(()=>AppBackend.signOut());assert.equal(await f.page.evaluate(()=>cardCacheInstance.getAmount()),0);assert.equal(await f.page.evaluate(()=>cardCacheInstance.getInventory().length),0);assert.equal(await f.page.evaluate(()=>AppBackend.inventoryState.phase),'signed_out');assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
