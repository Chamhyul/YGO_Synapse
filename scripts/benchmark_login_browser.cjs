'use strict';
// /baseline에는 비교할 커밋의 public/backend 파일 두 개를 마운트한다.
const {chromium}=require('playwright'),fs=require('node:fs'),assert=require('node:assert/strict');
const {fixture,ready,signIn}=require('./fixtures/supabase-login.cjs');
const baseline={backendSource:fs.readFileSync('/baseline/supabase.js','utf8'),inventorySource:fs.readFileSync('/baseline/inventory-state.js','utf8')};
const median=a=>a.slice().sort((a,b)=>a-b)[Math.floor(a.length/2)];
async function measure(browser,count,old){
 const f=await fixture({modelFixture:true,readView:true,realCache:true,loginTiming:true,inventoryCount:count,denseCards:true,multilingual:true,...(old?baseline:{})},browser);
 try{
  await signIn(f);await ready(f);
  const log=f.notices.find(line=>line.startsWith('[YGO login timing] '));
  const flow=JSON.parse(log.slice(log.indexOf('{')));
  const span=name=>flow.spans.find(s=>s.name===name);
  const data=await f.page.evaluate(()=>JSON.stringify([fixture.lastSnapshot,CardDataStore.allCardNames,CardDataStore.allCardNumbers,CardDataStore.masterJSON,[...cidMetaMemoryCache]],(k,v)=>k==='cachedAt'?0:v instanceof Map?[...v]:v));
  const end=span('registration_gate');
  return {data,catalog:span('inventory_catalog').durationMs,index:span('catalog_index').durationMs,after:flow.entryReadyMs-end.startMs-end.durationMs};
 }finally{await f.close();}
}
(async()=>{
 const browser=await chromium.launch();
 try{
  for(const count of [64,400,1000]){
   const runs=[[],[]];
   for(let round=0;round<7;round++){
    let reference;
    for(const mode of round%2?[1,0]:[0,1]){
     const {data,...values}=await measure(browser,count,!mode);
     if(reference)assert(data===reference,'브라우저 결과 불일치');else reference=data;
     runs[mode].push(values);
    }
   }
   console.log(JSON.stringify({count,runs,summary:runs.map(rows=>['catalog','index','after'].map(k=>median(rows.map(r=>r[k]))))}));
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
