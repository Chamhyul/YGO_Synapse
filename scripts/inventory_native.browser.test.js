'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {sharedLoginFixture,requests,signIn,ready,failed}=require('./fixtures/supabase-login.cjs');
const fixture=sharedLoginFixture();
test('목록용 카드는 설명문 없이 로그인하고 상세 클릭 때 전체 자료를 한 번만 조회한다',async()=>{
 const f=await fixture({inventoryCount:64,account:{inventoryCatalogVersion:1}});
 try{
  await signIn(f);await ready(f);
  assert.equal(requests(f,'catalog/registration').length,3);
  assert.equal(f.calls.filter(c=>c.path.startsWith('/api/v2/cards/')).length,0);
  const before=await f.page.evaluate(()=>({full:cidMetaMemoryCache.get('4007').isFull,text:cidMetaMemoryCache.get('4007').info[0][3],rows:fixture.lastSnapshot.allCards.map(r=>r.slice(0,7))}));
  assert.equal(before.full,false);assert.equal(before.text,'');assert.equal(before.rows.length,64);
  const result=await f.page.evaluate(async()=>{
   const [a,b]=await Promise.all([AppBackend.request('getCardMetadata',{cid:'4007'}),AppBackend.request('getCardMetadata',{cid:'4007'})]);
   return {full:a.isFull,text:a.info[0][3],same:JSON.stringify(a.info)===JSON.stringify(b.info)};
  });
  assert.equal(result.full,true);assert.equal(result.text,'합성 설명');assert.equal(result.same,true);
  assert.equal(f.calls.filter(c=>c.path==='/api/v2/cards/4007').length,1);
  assert.equal((await f.page.evaluate(()=>cidMetaMemoryCache.get('4008').isFull)),false);
 }finally{await f.close();}
});
test('목록용·전체 상세 로딩은 같은 표시 목록·검색 이름·번호·팩·레어도를 만든다',async()=>{
 const results=[];
 for(const inventoryCatalogVersion of [undefined,1]){
  const f=await fixture({inventoryCount:64,account:{inventoryCatalogVersion}});
  try{await signIn(f);await ready(f);results.push(await f.page.evaluate(()=>({rows:fixture.lastSnapshot.allCards,names:CardDataStore.allCardNames,numbers:CardDataStore.allCardNumbers,master:CardDataStore.masterJSON})));}
  finally{await f.close();}
 }
 assert.deepEqual(results[1],results[0]);
});
test('목록용 응답도 부분 누락 때 성공이나 빈 목록으로 처리하지 않는다',async()=>{
 const f=await fixture({inventoryCount:64,account:{inventoryCatalogVersion:1},incompleteBatchIndex:1});
 try{await signIn(f);await failed(f);assert.equal(await f.page.evaluate(()=>document.getElementById('applied').value),'0');}finally{await f.close();}
});
test('App Check와 ID 토큰은 함께 준비하고 둘 다 완료되기 전에는 요청하지 않는다',async()=>{
 const f=await fixture({holdAppCheck:true});
 try{
  await f.page.evaluate(()=>{user.getIdToken=async()=>{fixture.tokenStarted=true;await new Promise(resolve=>fixture.releaseToken=resolve);return 'synthetic-id-token';};});
  await signIn(f);await f.page.waitForFunction(()=>fixture.tokenStarted&&fixture.appCheckForces.length===1);
  assert.equal(requests(f,'registration').length,0);
  await f.page.evaluate(()=>fixture.releaseCheck());assert.equal(requests(f,'registration').length,0);
  await f.page.evaluate(()=>fixture.releaseToken());await ready(f);
  assert.equal(requests(f,'registration').length,1);
 }finally{await f.close();}
});
for(const mode of ['account-change','timeout'])test('목록용 조회의 '+mode+' 뒤 늦은 자료를 반영하지 않는다',async()=>{
 const f=await fixture({inventoryCount:64,account:{inventoryCatalogVersion:1},holdDetails:true,controlledTimeouts:true});
 try{
  await signIn(f);await f.page.waitForFunction(()=>fixture.deadlines.length>=3);
  for(let i=0;i<100&&f.traffic.peak<2;i++)await new Promise(r=>setTimeout(r,10));
  assert.equal(f.traffic.peak,2);
  if(mode==='timeout'){await f.page.evaluate(()=>fixture.deadlines.at(-1).abort());await failed(f);}
  else await f.page.evaluate(()=>fixture.signOut());
  f.releaseDetails();await f.page.waitForTimeout(30);
  assert.equal(await f.page.evaluate(()=>document.getElementById('applied').value),'0');
 }finally{await f.close();}
});
