'use strict';
// Docker·합성 응답 전용. 운영 인증·DB·사용자 자료를 사용하지 않는다.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {fixture,signIn,ready}=require('./fixtures/supabase-login.cjs');
if(!process.argv[2])throw Error('수정 전 backend 소스를 지정해 주세요.');
const sources={before:fs.readFileSync(process.argv[2],'utf8'),after:fs.readFileSync('public/backend/supabase.js','utf8')};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const median=rows=>[...rows].sort((a,b)=>a-b)[Math.floor(rows.length/2)];
const cpu=[];
for(const n of [1000,5000])for(const version of ['before','after']){
 const context={sessionStorage:{getItem:()=>null},UIStore:{currentRegion:'ko'},CardDataStore:{masterJSON:{}},
  ClientCache:{rebuildMasterIndexes(){},registerCid(){}},cardCacheInstance:{setAllKnownNames(){},setAllKnownNumbers(){}},
  updateNormalizedNames(){},updatePackNamesCache(){},cidMetaMemoryCache:new Map(),isAppConfigured:false,performance};
 context.globalThis=context;vm.createContext(context);const source=sources[version];
 vm.runInContext(source.slice(source.indexOf('const client='),source.indexOf('let registrationAppCheck;'))+`
  state=client.state;
  state.cards=Array.from({length:${n}},(_,i)=>({cid:String(i+1),name:'합성 '+i,properties:[],localizations:[],printings:[{id:'p'+i,number:'T-'+i}],artworks:[],rarities:[]}));
  state.items=new Map(state.cards.map((c,i)=>[String(i),{id:String(i),cid:c.cid,printingId:'p'+i,name:c.name,quantity:'3',locationName:'합성'}]));
  globalThis.client=client;`,context);
 // ready의 실제 카드 인덱스를 먼저 만든 뒤 순수 변환 비용을 측정한다.
 cpu.push({n,version,context});
}
(async()=>{
 const cpuResults=[];
 for(const row of cpu){await row.context.client.ready();const samples=[];let digest;
  for(let i=0;i<7;i++){
   const sample=vm.runInContext(`(()=>{const start=performance.now();const value=client.snapshot();return{ms:performance.now()-start,rows:value.allCards.map(r=>r.slice(0,7))};})()`,row.context);
   samples.push(sample.ms);digest=hash(sample.rows);
  }
  cpuResults.push({inventoryCount:row.n,version:row.version,samples:7,medianMs:+median(samples).toFixed(3),visibleRowsHash:digest});
 }
 for(const n of [1000,5000])assert.equal(cpuResults.find(r=>r.inventoryCount===n&&r.version==='before').visibleRowsHash,cpuResults.find(r=>r.inventoryCount===n&&r.version==='after').visibleRowsHash);
 const browser=[];
 for(const n of [64,1000])for(let round=0;round<5;round++)for(const version of round%2?['after','before']:['before','after']){
  const f=await fixture({inventoryCount:n,backendSource:sources[version],account:{inventoryCatalogVersion:version==='after'?1:undefined},detailDelay:20,accountRequestDelay:30});
  try{await signIn(f);await ready(f);const value=await f.page.evaluate(()=>({ms:fixture.readyAt-fixture.startedAt,payload:{rows:fixture.lastSnapshot.allCards.map(r=>r.slice(0,7)),amount:fixture.lastSnapshot.amount,names:CardDataStore.allCardNames,numbers:CardDataStore.allCardNumbers,master:CardDataStore.masterJSON}}));
   browser.push({inventoryCount:n,version,round,milliseconds:+value.ms.toFixed(2),visibleHash:hash(value.payload),detailRequests:f.traffic.started,peak:f.traffic.peak});
  }finally{await f.close();}
 }
 const browserSummary=[];
 for(const n of [64,1000]){
  assert.equal(new Set(browser.filter(r=>r.inventoryCount===n).map(r=>r.visibleHash)).size,1);
  for(const version of ['before','after']){const rows=browser.filter(r=>r.inventoryCount===n&&r.version===version);browserSummary.push({inventoryCount:n,version,samples:rows.length,medianMs:median(rows.map(r=>r.milliseconds)),detailRequests:rows[0].detailRequests,peak:rows[0].peak,visibleHash:rows[0].visibleHash});}
 }
 console.log(JSON.stringify({method:'Docker Node actual snapshot conversion; 7 samples after index; Docker Chromium intercepted synthetic API, 30ms account request +20ms card batch, 5 interleaved samples. Not production latency.',cpu:cpuResults,browser:browserSummary,rows:browser,sourceHashes:Object.fromEntries(Object.entries(sources).map(([k,v])=>[k,hash(v)]))}));
})().catch(error=>{console.error(error);process.exitCode=1;});
