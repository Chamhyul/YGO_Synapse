'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {nativeSdk}=require('./fixtures/firebase-sdk-prepare.cjs'),{ready}=require('./fixtures/supabase-login.cjs');
const baseline=fs.readFileSync('/baseline/public/backend/supabase.js','utf8'),records=[];
const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
async function run(mode,scenario){
 const f=await nativeSdk({environmentDelay:120,sdkDelays:{app:80,auth:100,check:80,config:40},
  ...(mode==='before'?{backendSource:baseline}:{}),...(scenario==='installed'?{readySdk:['app','auth','check','config']}:{})});
 try{
  await ready(f);
  const value=await f.page.evaluate(()=>({sdkMs:fixture.sdkReadyAt-fixture.sdkStartedAt,readyMs:fixture.readyAt-fixture.sdkStartedAt,
   snapshot:fixture.lastSnapshot,proofs:fixture.appCheckForces.length,observers:fixture.observerCalls}));
  const downloads=f.requests.filter(r=>r.kind).length,reads=f.requests.filter(r=>r.path==='/api/v2/registration');
  assert.equal(downloads,scenario==='cold'?4:0);assert.equal(reads.length,1);assert(reads[0].hasAuth&&reads[0].hasAppCheck);assert.equal(value.proofs,1);assert.equal(value.observers,1);
  return {mode,scenario,sdkMs:value.sdkMs,readyMs:value.readyMs,downloads,protectedReads:reads.length,hash:createHash('sha256').update(JSON.stringify(value.snapshot)).digest('hex')};
 }finally{await f.close();}
}
(async()=>{
 for(const scenario of ['cold','installed']){
  await run('before',scenario);await run('after',scenario);
  for(let round=0;round<7;round++){
   const pair=[];for(const mode of round%2?['after','before']:['before','after']){const row=await run(mode,scenario);records.push({...row,round});pair.push(row);}
   assert.equal(pair[0].hash,pair[1].hash);
  }
 }
 const summary=[];for(const scenario of ['cold','installed'])for(const mode of ['before','after']){
  const rows=records.filter(r=>r.mode===mode&&r.scenario===scenario);summary.push({mode,scenario,sdkReadyMedianMs:median(rows.map(r=>r.sdkMs)),entryReadyMedianMs:median(rows.map(r=>r.readyMs)),downloads:rows[0].downloads,protectedReads:1});
 }
 const result={method:'Docker Chromium native HTTPS/cache, no request interception; task-start vs current frontend; seven alternating pairs after warmup; synthetic SDK bodies with environment120ms and app80/auth100/check80/config40ms delivery delays; installed scenario has SDK modules already present in memory; measures module-start to SDK ready and restored empty inventory ready; no actual Firebase/reCAPTCHA/OAuth/CDN or production latency claim',equal:true,summary,records};
 if(process.env.TEST_ARTIFACT_DIR){fs.mkdirSync(process.env.TEST_ARTIFACT_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.TEST_ARTIFACT_DIR,'sdk-prepare-benchmark.json'),JSON.stringify(result,null,2)+'\n');}
 console.log(JSON.stringify({equal:true,summary}));
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
