'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {runBatch,targets}=require('../crawler/batch.cjs');
const {createLimiter}=require('../crawler/fetch.cjs');
function memory(){let state;return {read:async()=>state&&structuredClone(state),save:async s=>{state=structuredClone(s);},snapshot:async()=>{},get value(){return state;}};}
test('batch resume skips committed cards, retries failed cards explicitly and rejects target changes',async()=>{
 const journal=memory(),calls=[],stored=[];let interrupted=true;
 const options={id:'pilot',cids:[1,2,3],journal,log:()=>{},collectCard:async cid=>{calls.push(cid);if(cid===2&&interrupted)throw Error('TEMPORARY_FAILURE');return {cid,pages:[],notListed:['ae']};},store:async s=>{stored.push(s.cid);return {cid:s.cid};}};
 assert.equal((await runBatch(options)).status,'incomplete');interrupted=false;
 assert.equal((await runBatch({...options,retryFailed:true})).status,'complete');
 assert.deepEqual(calls,[1,2,3,2]);assert.deepEqual(stored,[1,3,2]);assert.equal(journal.value.cards[2].attempts,2);
 await assert.rejects(runBatch({...options,cids:[1,2]}),{message:'BATCH_TARGET_MISMATCH'});
 assert.throws(()=>targets('1:1'),{message:'INVALID_BATCH_TARGETS'});
});
test('access denial pauses the entire batch immediately',async()=>{
 const journal=memory(),calls=[];
 const result=await runBatch({id:'limited',cids:[1,2],journal,log:()=>{},collectCard:async cid=>{calls.push(cid);throw Error('OFFICIAL_RATE_OR_ACCESS_DENIED');},store:()=>assert.fail('must not write')});
 assert.equal(result.status,'paused');assert.deepEqual(calls,[1]);assert.equal(result.cards[2],undefined);
});
test('shared limiter spaces requests across cards and has a hard batch request limit',async()=>{
 let clock=0;const sleeps=[],starts=[],limiter=createLimiter({maxRequests:3,now:()=>clock,sleep:async ms=>{sleeps.push(ms);clock+=ms;}});
 for(let n=0;n<3;n++){await limiter.wait();starts.push(clock);clock+=50;}
 assert.deepEqual(starts,[0,3000,6000]);assert.deepEqual(sleeps,[2950,2950]);
 await assert.rejects(limiter.wait(),{message:'CRAWL_REQUEST_LIMIT'});
});
