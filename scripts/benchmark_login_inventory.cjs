'use strict';
// Docker Chromium·가로챈 합성 API 전용. 운영에 로그인하거나 쓰지 않는다.
const fs=require('node:fs'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {fixture,requests,signIn,ready}=require('./fixtures/supabase-login.cjs');
const beforePath=process.argv[2];
if(!beforePath)throw Error('수정 전 backend 모듈 경로를 지정해야 합니다.');
const sources={before:fs.readFileSync(beforePath,'utf8'),after:fs.readFileSync('public/backend/supabase.js','utf8')};
function boundary(source){
 const start=source.indexOf(' async function loadInventoryCards('),end=source.indexOf(' async function search(',start);
 assert(start>=0&&end>start);return[source.slice(0,start),source.slice(end)];
}
assert.deepEqual(boundary(sources.before),boundary(sources.after),'계측 대상 외 제품 코드가 달라졌습니다.');
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
const hash=x=>createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex');
const scenarios=[
 {name:'64-cards-50ms',inventoryCount:64,detailDelay:50,repetitions:5},
 {name:'1000-cards-50ms',inventoryCount:1000,detailDelay:50,repetitions:5},
 {name:'64-cards-recorded-delay-replay',inventoryCount:64,detailDelays:[2241,940,408],repetitions:3},
];
const rows=[];
async function run(scenario,version,round){
 const f=await fixture({...scenario,backendSource:sources[version]});
 try{
  await signIn(f);await ready(f);
  const value=await f.page.evaluate(()=>({
   milliseconds:fixture.readyAt-fixture.startedAt,indexCalls:fixture.indexCalls,emptyIndexCalls:fixture.emptyIndexCalls,
   payload:{snapshot:fixture.lastSnapshot,names:CardDataStore.allCardNames,numbers:CardDataStore.allCardNumbers,
    master:CardDataStore.masterJSON,metadata:[...cidMetaMemoryCache].map(([cid,value])=>{const {cachedAt,...data}=value;return[cid,data];})},
  }));
  const batches=requests(f,'catalog/registration'),batchCount=Math.ceil(scenario.inventoryCount/25);
  assert.equal(batches.length,batchCount);assert.equal(f.traffic.peak,version==='before'?1:2);
  assert.equal(f.traffic.rejected,0);assert.equal(value.indexCalls,version==='before'?batchCount:1);
  assert.equal(value.emptyIndexCalls,1);assert.equal(value.payload.snapshot.allCards.length,scenario.inventoryCount);
  assert.equal(value.payload.snapshot.amount,scenario.inventoryCount*3);
  assert(f.traffic.batchSizes.every(n=>n<=25));assert(batches.every(call=>call.appCheck==='synthetic-app-check'&&!call.authorization));
  assert.equal(requests(f,'registration').length,1);assert.equal(requests(f,'bootstrap').length,1);
  assert.equal(f.calls.filter(call=>call.path.startsWith('/api/v2/cards/')).length,0);
  const row={scenario:scenario.name,version,round,milliseconds:+value.milliseconds.toFixed(2),requests:batches.length,
   peak:f.traffic.peak,indexCalls:value.indexCalls,emptyIndexCalls:value.emptyIndexCalls,payloadHash:hash(value.payload),
   snapshotBytes:Buffer.byteLength(JSON.stringify(value.payload.snapshot)),rejected429:f.traffic.rejected};
  rows.push(row);console.log(JSON.stringify(row));
 }finally{await f.close();}
}
(async()=>{
 for(const scenario of scenarios)for(let round=1;round<=scenario.repetitions;round++){
  for(const version of round%2?['before','after']:['after','before'])await run(scenario,version,round);
 }
 const summary=[];
 for(const scenario of scenarios){
  const group=rows.filter(row=>row.scenario===scenario.name);
  assert.equal(new Set(group.map(row=>row.payloadHash)).size,1,'전후 전체 snapshot·메타데이터·인덱스 응답이 다릅니다.');
  assert.equal(new Set(group.map(row=>row.snapshotBytes)).size,1);
  for(const version of ['before','after']){
   const sample=group.filter(row=>row.version===version),times=sample.map(row=>row.milliseconds).sort((a,b)=>a-b);
   summary.push({scenario:scenario.name,version,samples:sample.length,medianMs:times[Math.floor(times.length/2)],
    minMs:times[0],maxMs:times.at(-1),requests:sample[0].requests,indexCalls:sample[0].indexCalls,
    emptyIndexCalls:sample[0].emptyIndexCalls,peak:sample[0].peak,snapshotBytes:sample[0].snapshotBytes,payloadHash:sample[0].payloadHash});
  }
 }
 console.log(JSON.stringify({result:'login-inventory-loading',method:'isolated Docker Chromium; synthetic OAuth completion to inventory application; API delays simulated; same complete payload; interleaved runs',
  sourceHashes:Object.fromEntries(Object.entries(sources).map(([key,value])=>[key,createHash('sha256').update(value).digest('hex')])),summary,rows}));
})().catch(error=>{console.error(error);process.exitCode=1;});
