'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createServer}=require('../server.cjs');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
test('단계 헤더는 기존 응답·검증·최종 권한 재조회를 유지하고 고정 숫자만 제공한다',async t=>{
 const order=[],uid='PRIVATE_SYNTHETIC';let reads=0;
 const app=createServer({config:{mode:'firebase',webRoot:'/missing'},database:{close:async()=>{}},
 authentication:{verify:async()=>{await delay(12);return uid;},verifyAppCheck:async token=>{if(token!=='check')throw Object.assign(Error('APPCHECK_REQUIRED'),{status:401});await delay(8);},currentAccount:async()=>{order.push('account');await delay(8);return{uid,customClaims:{}};}},
 membershipWriter:{database:{withUser:async(_u,work)=>{order.push('membership');return work({query:async()=>({rows:[]})});}}},
 repository:{bootstrap:async()=>{order.push('inventory');await delay(8);return{profile:{userId:uid},items:[],padding:'SYNTHETIC'.repeat(200)};},inventoryCardBatches:async()=>{reads++;return{groups:[]};}}});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));t.after(()=>app.close());const base='http://127.0.0.1:'+app.server.address().port;
 const response=await fetch(base+'/api/v2/registration?includeUserData=true',{headers:{'X-Firebase-AppCheck':'check','Accept-Encoding':'gzip'}});
 assert.equal(response.status,200);const body=await response.json();assert.equal(body.initialData.profile.userId,uid);assert.equal(body.registered,true);assert.deepEqual(order,['inventory','membership','account']);
 const header=response.headers.get('server-timing');assert(!header.includes('PRIVATE'));const phases=Object.fromEntries(header.split(',').map(s=>s.split(';dur=')));
 for(const key of ['api','identity','appcheck','inventory_read','membership_read','membership_db_sql','auth_account','json','compression'])assert(Number.isFinite(Number(phases[key])),key);
 const denied=await fetch(base+'/api/v2/catalog/inventory-batches',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({groups:[]})});assert.equal(denied.status,401);assert.equal(reads,0);
});
