'use strict';
const fs=require('node:fs'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {fixture,ready}=require('./fixtures/supabase-login.cjs');
const sources={before:fs.readFileSync(process.argv[2],'utf8'),after:fs.readFileSync('public/backend/supabase.js','utf8')};
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
(async()=>{const rows=[];
 for(let round=0;round<5;round++)for(const version of round%2?['after','before']:['before','after']){
  const f=await fixture({backendSource:sources[version],loginTiming:true,appCheckDelay:180,inventoryCount:100,account:{inventoryCatalogVersion:1,inventoryCatalogBatchVersion:1},detailDelay:3});
  try{await f.page.evaluate(()=>fixture.flowStart=performance.now());await f.page.locator('#google-login-btn').click();await new Promise(r=>setTimeout(r,120));await f.page.evaluate(()=>fixture.completePopup());await ready(f);
   const value=await f.page.evaluate(()=>({durationMs:fixture.readyAt-fixture.flowStart,payload:fixture.lastSnapshot,checks:fixture.appCheckForces}));assert(value.checks.every(x=>x===false));
   const row={version,round,durationMs:+value.durationMs.toFixed(2),resultHash:hash(value.payload),requests:f.calls.filter(c=>/registration|inventory-batches/.test(c.path)).length,checkPreparations:value.checks.length};rows.push(row);console.log(JSON.stringify(row));
  }finally{await f.close();}
 }
 assert.equal(new Set(rows.map(r=>r.resultHash)).size,1);
 console.log(JSON.stringify({method:'Docker Chromium synthetic cold AppCheck180ms / provider120ms / card group3ms; 5 interleaved; not production',rows}));
})().catch(e=>{console.error(e);process.exitCode=1;});
