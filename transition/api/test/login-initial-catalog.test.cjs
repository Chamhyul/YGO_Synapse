'use strict';
const{test}=require('node:test'),assert=require('node:assert/strict'),{createServer}=require('../server.cjs');
const gate=()=>{let resolve;return{promise:new Promise(r=>resolve=r),resolve:()=>resolve()};};
async function fixture(t){
 const calls={inventory:0,member:0,account:0,catalog:[]},accountGate=gate(),catalogGate=gate();
 const control={registered:true,holdAccount:false,holdCatalog:false,role:'none',accountError:null};
 const app=createServer({config:{mode:'firebase',webRoot:'/missing'},database:{close:async()=>{}},
  authentication:{verify:async h=>{if(h!=='Bearer synthetic')throw Object.assign(Error('UNAUTHORIZED'),{status:401});return 'synthetic';},verifyAppCheck:async p=>{if(p!=='proof')throw Object.assign(Error('APPCHECK_REQUIRED'),{status:401});},
   currentAccount:async uid=>{calls.account++;if(control.holdAccount)await accountGate.promise;if(control.accountError)throw control.accountError;return{uid,customClaims:{role:control.role}};}},
  membershipWriter:{database:{withUser:async(_uid,work)=>{calls.member++;return work({query:async()=>({rows:[]})});}}},
  repository:{bootstrap:async uid=>{calls.inventory++;if(!control.registered)throw Object.assign(Error('REGISTRATION_REQUIRED'),{status:403});return {profile:{userId:uid},items:Array.from({length:150},(_,i)=>({cid:String(4007+i)}))};},
   inventoryCardBatches:async body=>{calls.catalog.push(body);if(control.holdCatalog)await catalogGate.promise;return{wireVersion:1,groups:body.groups.map(g=>({index:g.index,cards:[],rarities:[]}))};}},
 });
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));t.after(async()=>{accountGate.resolve();catalogGate.resolve();await app.close();});
 const get=async(query='',{proof='proof',auth='Bearer synthetic'}={})=>{const r=await fetch('http://127.0.0.1:'+app.server.address().port+'/api/v2/registration?includeUserData=true'+query,{headers:{...(proof?{'X-Firebase-AppCheck':proof}:{}),...(auth?{Authorization:auth}:{})}});return{status:r.status,body:await r.json(),headers:r.headers};};
 return{get,calls,control,accountGate,catalogGate};
}
test('카드는 본인 초기자료에서 최대100종만 고르고 기존 가입 응답은 요청할 때만 확장한다',async t=>{
 const f=await fixture(t);const old=await f.get();assert.equal(f.calls.catalog.length,0);assert(!Object.hasOwn(old.body.initialData,'inventoryCatalog'));
 const value=await f.get('&includeInventoryCatalog=true&inventoryLocale=ja&uid=foreign');assert.equal(value.status,200);assert.equal(value.body.initialData.profile.userId,'synthetic');
 const body=f.calls.catalog[0];assert.equal(body.locale,'ja');assert.equal(body.wireFormat,'shared-rarities-v1');assert.equal(body.groups.length,4);assert.equal(body.groups.flatMap(g=>g.cids).length,100);assert.equal(body.groups[0].cids[0],'4007');assert.equal(value.body.initialData.inventoryCatalog.locale,'ja');assert.equal(value.headers.get('cache-control'),'no-store');
});
test('최신 권한 확인과 공개 카드 준비를 병렬로 하고 둘 다 끝나야 응답한다',async t=>{
 const f=await fixture(t);f.control.holdAccount=f.control.holdCatalog=true;let completed=false;
 const request=f.get('&includeInventoryCatalog=true').then(value=>{completed=true;return value;});
 for(let i=0;i<50&&(!f.calls.account||!f.calls.catalog.length);i++)await new Promise(r=>setTimeout(r,5));
 assert.equal(f.calls.account,1);assert.equal(f.calls.catalog.length,1);assert.equal(completed,false);
 f.control.role='admin';f.catalogGate.resolve();await new Promise(r=>setTimeout(r,10));assert.equal(completed,false);
 f.accountGate.resolve();const result=await request;assert.equal(result.body.initialData.accountRole,'admin');
});
test('미가입·증명/인증 거부는 카드 조회와 회원 조회 없이 기존대로 차단한다',async t=>{
 const f=await fixture(t);for(const options of [{proof:null},{proof:'invalid'},{auth:null},{auth:'invalid'}])assert.equal((await f.get('&includeInventoryCatalog=true',options)).status,401);
 assert.equal(f.calls.inventory,0);assert.equal(f.calls.catalog.length,0);f.control.registered=false;const result=await f.get('&includeInventoryCatalog=true');assert.equal(result.body.registered,false);assert(!result.body.initialData);assert.equal(f.calls.catalog.length,0);assert.equal(f.calls.member,0);assert.equal(f.calls.account,0);
});
test('권한 조회 실패와 잘못된 파라미터는 부분 초기자료를 반환하지 않는다',async t=>{
 const f=await fixture(t);for(const query of ['&includeInventoryCatalog=invalid','&includeInventoryCatalog=true&inventoryLocale=invalid'])assert.equal((await f.get(query)).status,400);
 assert.equal(f.calls.inventory,0);f.control.accountError=Object.assign(Error('ACCOUNT_UNAVAILABLE'),{status:503});const result=await f.get('&includeInventoryCatalog=true');assert.equal(result.status,503);assert(!result.body.initialData);
});
test('열 목록 전송은 명시 요청에만 사용하고 기존 공유 형식과 정확히 복원된다',async t=>{
 const f=await fixture(t),plain=await f.get('&includeInventoryCatalog=true'),packed=await f.get('&includeInventoryCatalog=true&inventoryCatalogEncoding=rows-v1');
 assert.equal(packed.status,200);const seed=packed.body.initialData.inventoryCatalog;assert(!Object.hasOwn(seed,'groups'));assert.equal(seed.rows.format,'schema-rows-v1');
 const decode=row=>!Array.isArray(row)?row:row[0]===-1?row.slice(1).map(decode):Object.fromEntries(seed.rows.schemas[row[0]].map((key,i)=>[key,decode(row[i+1])]));
 assert.deepEqual(decode(seed.rows.data),plain.body.initialData.inventoryCatalog.groups);
 assert.equal((await f.get('&includeInventoryCatalog=true&inventoryCatalogEncoding=unknown')).status,400);
});
