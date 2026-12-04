'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {fixture,requests,signIn,ready}=require('./fixtures/supabase-login.cjs');
if(!process.argv[2])throw Error('수정 전 backend 모듈 경로를 지정해야 합니다.');
const sources={before:fs.readFileSync(process.argv[2],'utf8'),after:fs.readFileSync('public/backend/supabase.js','utf8')};
function cardLoader(source){const start=source.indexOf(' async function loadInventoryCards('),end=source.indexOf(' async function search(',start);assert(start>=0&&end>start);return source.slice(start,end);}
assert.equal(cardLoader(sources.before),cardLoader(sources.after),'카드 병렬 조회 조건도 달라졌습니다.');
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
const hash=x=>createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex');
const rows=[];
(async()=>{
 for(const inventoryCount of [0,64,1000])for(let round=1;round<=5;round++)for(const version of round%2?['before','after']:['after','before']){
  const f=await fixture({inventoryCount,backendSource:sources[version],accountRequestDelay:100,registrationDelay:20,bootstrapDelay:80,detailDelay:50});
  try{
   await signIn(f);await ready(f);
   const value=await f.page.evaluate(()=>({milliseconds:fixture.readyAt-fixture.startedAt,indexCalls:fixture.indexCalls,
    payload:{snapshot:fixture.lastSnapshot,names:CardDataStore.allCardNames||[],numbers:CardDataStore.allCardNumbers||[],master:CardDataStore.masterJSON,
     metadata:[...cidMetaMemoryCache].map(([cid,value])=>{const {cachedAt,...data}=value;return[cid,data];})}}));
   assert.equal(requests(f,'registration').length,1);assert.equal(requests(f,'bootstrap').length,version==='before'?1:0);
   assert.equal(requests(f,'registration')[0].appCheck,'synthetic-app-check');
   assert.equal(requests(f,'registration')[0].authorization,'Bearer synthetic-id-token');
   const batchCount=Math.ceil(inventoryCount/25);assert.equal(requests(f,'catalog/registration').length,batchCount);
   assert.equal(f.traffic.rejected,0);assert.equal(f.traffic.peak,inventoryCount?2:0);
   assert.equal(value.indexCalls,inventoryCount?1:0);assert.equal(value.payload.snapshot.allCards.length,inventoryCount);
   const row={inventoryCount,version,round,milliseconds:+value.milliseconds.toFixed(2),accountRequests:version==='before'?2:1,
    detailRequests:batchCount,peak:f.traffic.peak,indexCalls:value.indexCalls,payloadHash:hash(value.payload),snapshotBytes:Buffer.byteLength(JSON.stringify(value.payload.snapshot))};
   rows.push(row);console.log(JSON.stringify(row));
  }finally{await f.close();}
 }
 const summary=[];
 for(const inventoryCount of [0,64,1000]){
  const group=rows.filter(row=>row.inventoryCount===inventoryCount);assert.equal(new Set(group.map(row=>row.payloadHash)).size,1);
  assert.equal(new Set(group.map(row=>row.snapshotBytes)).size,1);
  for(const version of ['before','after']){
   const sample=group.filter(row=>row.version===version),times=sample.map(row=>row.milliseconds).sort((a,b)=>a-b);
   summary.push({inventoryCount,version,samples:sample.length,medianMs:times[Math.floor(times.length/2)],minMs:times[0],maxMs:times.at(-1),
    accountRequests:sample[0].accountRequests,detailRequests:sample[0].detailRequests,indexCalls:sample[0].indexCalls,
    snapshotBytes:sample[0].snapshotBytes,payloadHash:sample[0].payloadHash});
  }
 }
 console.log(JSON.stringify({result:'login-bootstrap-loading',method:'Docker Chromium; synthetic OAuth completion to inventory applied; per-account-request cost100ms, shared registration work20ms and bootstrap work80ms; card batch50ms; all simulated; interleaved5runs',summary,rows,
  sourceHashes:Object.fromEntries(Object.entries(sources).map(([key,value])=>[key,createHash('sha256').update(value).digest('hex')]))}));
})().catch(error=>{console.error(error);process.exitCode=1;});
