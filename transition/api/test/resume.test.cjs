'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{prepareResume}=require('../crawler/resume.cjs');
function fixture(){const before={id:'full-test',status:'paused',reason:'FULL_CRAWL_FAILED',localeIndex:1,packIndex:3,counts:{ko:{cards:13853},ja:{packs:3,packIssues:2,cards:915}},updatedAt:'original'};
 const data=new Map([['state',before],['catalogs/ja',[{pid:'1'},{pid:'2'},{pid:'3'}]]]);
 return {id:'jp-recheck-test',locale:'ja',data,journal:{read:async k=>structuredClone(data.get(k)||null),write:async(k,v)=>{data.set(k,structuredClone(v));}},loadResults:async()=>[{pid:'1',locale:'ja',status:'review'},{pid:'2',locale:'ja',status:'complete'},{pid:'3',locale:'ja',status:'review'}]};}
test('explicit resume archives the original cursor and schedules only reviewed past packs',async()=>{
 const f=fixture(),s=await prepareResume(f);assert.equal(s.status,'running');assert.deepEqual(s.recovery.pids,['1','3']);assert.equal(s.packIndex,3);assert.equal(s.counts.ko.cards,13853);
 assert.equal(f.data.get('resumes/jp-recheck-test').before.status,'paused');
});
test('later tasks with the same authorization never automatically clear a new 403/429 pause',async()=>{
 const f=fixture(),s=await prepareResume(f);s.status='paused';s.reason='OFFICIAL_RATE_OR_ACCESS_DENIED';f.data.set('state',s);
 const again=await prepareResume({...f,loadResults:()=>assert.fail()});assert.equal(again.status,'paused');assert.equal(again.reason,s.reason);
});
test('source changes and mismatched review counts fail before clearing the pause',async()=>{
 const f=fixture();await assert.rejects(prepareResume({...f,loadResults:async()=>[]}),{message:'RESUME_REVIEW_COUNT_MISMATCH'});assert.equal(f.data.get('state').status,'paused');
 f.data.get('state').reason='OFFICIAL_RATE_OR_ACCESS_DENIED';await assert.rejects(prepareResume(f),{message:'RESUME_SOURCE_MISMATCH'});
});
