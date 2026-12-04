'use strict';
// Docker Chromium·합성 통신 전용. 운영 OAuth·DB·사용자 자료는 사용하지 않는다.
const fs=require('node:fs'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {fixture,requests,signIn,ready}=require('./fixtures/supabase-login.cjs');
if(!process.argv[2])throw Error('수정 전 backend 소스를 지정해 주세요.');
const sources={before:fs.readFileSync(process.argv[2],'utf8'),after:fs.readFileSync('public/backend/supabase.js','utf8')};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const rows=[];
(async()=>{
 for(const inventoryCount of [64,1000])for(let round=1;round<=5;round++)for(const mode of round%2?['before','after']:['after','before']){
  const f=await fixture({inventoryCount,backendSource:sources[mode],account:{inventoryCatalogVersion:1,inventoryCatalogBatchVersion:1},cardRequestDelay:40,detailDelay:5});
  try{
   await signIn(f);await ready(f);
   const value=await f.page.evaluate(()=>({ms:fixture.readyAt-fixture.startedAt,indexCalls:fixture.indexCalls,
    payload:{snapshot:fixture.lastSnapshot,names:CardDataStore.allCardNames,numbers:CardDataStore.allCardNumbers,master:CardDataStore.masterJSON,
     metadata:[...cidMetaMemoryCache].map(([id,{cachedAt,...card}])=>[id,card])}}));
   const count=Math.ceil(inventoryCount/25),requestCount=mode==='before'?count:Math.ceil(count/4);
   assert.equal(f.traffic.started,requestCount);assert.equal(f.traffic.batchSizes.length,count);assert.equal(f.traffic.rejected,0);
   assert.equal(value.indexCalls,1);assert(f.traffic.batchSizes.every(size=>size<=25));assert(f.traffic.peak<=2);
   const calls=requests(f,mode==='before'?'catalog/registration':'catalog/inventory-batches');
   assert.equal(calls.length,requestCount);assert(calls.every(call=>call.appCheck==='synthetic-app-check'&&!call.authorization));
   rows.push({inventoryCount,mode,round,ms:+value.ms.toFixed(2),requests:requestCount,groups:count,indexCalls:value.indexCalls,
    workPeak:mode==='before'?f.traffic.peak:f.traffic.workPeak,payloadHash:hash(value.payload)});
  }finally{await f.close();}
 }
 const summary=[];
 for(const inventoryCount of [64,1000]){
  const group=rows.filter(row=>row.inventoryCount===inventoryCount);assert.equal(new Set(group.map(row=>row.payloadHash)).size,1);
  for(const mode of ['before','after']){const sample=group.filter(row=>row.mode===mode),times=sample.map(row=>row.ms).sort((a,b)=>a-b);
   summary.push({inventoryCount,mode,samples:sample.length,medianMs:times[2],requests:sample[0].requests,groups:sample[0].groups,indexCalls:sample[0].indexCalls,workPeak:sample[0].workPeak,payloadHash:sample[0].payloadHash});}
 }
 console.log(JSON.stringify({method:'isolated Docker Chromium, intercepted synthetic APIs; fixed per-HTTP request40ms +per25-card read5ms, server groups sequential, client requests<=2; 5 interleaved samples each; not production latency',summary,rows,
  sourceHashes:Object.fromEntries(Object.entries(sources).map(([mode,source])=>[mode,createHash('sha256').update(source).digest('hex')]))}));
})().catch(error=>{console.error(error);process.exitCode=1;});
