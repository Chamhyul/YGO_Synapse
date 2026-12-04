'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {approvedTargets,runRetryErrors}=require('../crawler/retry-errors.cjs');
const records=[{cid:11,code:'OFFICIAL_VARIANT_INCOMPLETE',locale:'es'},{cid:11,code:'OFFICIAL_VARIANT_INCOMPLETE',locale:'pt'},{cid:12,code:'OFFICIAL_VARIANT_INCOMPLETE',locale:'pt'}];
const sha256=crypto.createHash('sha256').update(JSON.stringify(records)).digest('hex');
function fixture(){const data=new Map(),calls=[],writes=[],stored=[];return {id:'retry-test',sourceId:'full-source',approved:approvedTargets(records,{count:3,sha256}),data,calls,writes,stored,log:()=>{},
 journal:{read:async k=>structuredClone(data.get(k)||null),write:async(k,v)=>{assert.ok(k==='state'||k==='targets'||/^cards\/(es|pt)\/\d+\.(ok|error)$/.test(k));writes.push(k);data.set(k,structuredClone(v));}},
 collectCard:async(cid,{languages,limiter})=>{assert.equal(languages.length,1);calls.push([cid,languages[0]]);return {cid,pages:[{locale:languages[0]}]};},
 store:async s=>{stored.push(s);return {verified:true,storedVariants:1,pendingReleases:[{cid:s.cid,locale:s.pages[0].locale,pid:'22',recheckOn:'2099-01-01'}]};}};}
test('approved source errors must have exact count, pairs, error code and canonical hash',()=>{
 assert.deepEqual(approvedTargets(records,{count:3,sha256}).targets,records);
 assert.throws(()=>approvedTargets(records,{count:4,sha256}),{message:'RETRY_TARGETS_INVALID'});
 assert.throws(()=>approvedTargets([...records,records[0]],{count:4,sha256}),{message:'RETRY_TARGETS_INVALID'});
 assert.throws(()=>approvedTargets(records.map(r=>({...r,locale:'en'})),{count:3,sha256}),{message:'RETRY_TARGETS_INVALID'});
 assert.throws(()=>approvedTargets(records.map(r=>({...r,code:'OTHER'})),{count:3,sha256}),{message:'RETRY_TARGETS_INVALID'});
 assert.throws(()=>approvedTargets(records,{count:3,sha256:'0'.repeat(64)}),{message:'RETRY_TARGET_HASH_MISMATCH'});
});
test('retry requests only approved CID-locale pairs, verifies writes and retains pending results independently',async()=>{
 const f=fixture(),s=await runRetryErrors(f);assert.deepEqual(f.calls,[[11,'es'],[11,'pt'],[12,'pt']]);
 assert.equal(s.status,'complete_with_pending');assert.deepEqual(s.counts,{stored:3,failed:0,pendingCards:3,pendingRows:3});assert.equal(f.data.get('cards/es/11.ok').result.pendingReleases[0].recheckOn,'2099-01-01');
 await runRetryErrors({...f,collectCard:()=>assert.fail()});assert.equal(f.calls.length,3);
});
test('an existing committed receipt resumes without a second official request or database write',async()=>{
 const f=fixture();f.data.set('cards/es/11.ok',{status:'stored',cid:11,locale:'es',result:{verified:true,pendingReleases:[]}});
 const s=await runRetryErrors(f);assert.deepEqual(f.calls,[[11,'pt'],[12,'pt']]);assert.equal(s.counts.stored,3);
});
test('403 or 429 pauses immediately and later tasks cannot silently resume',async()=>{
 const f=fixture(),s=await runRetryErrors({...f,collectCard:async()=>{throw Error('OFFICIAL_RATE_OR_ACCESS_DENIED');}});
 assert.equal(s.status,'paused');assert.equal(f.stored.length,0);assert.equal(f.writes.includes('cards/es/11.error'),false);
 await runRetryErrors({...f,collectCard:()=>assert.fail()});
});
test('wrong returned locale is rejected before storage and changed target hashes cannot reuse state',async()=>{
 const f=fixture(),s=await runRetryErrors({...f,collectCard:async cid=>({cid,pages:[{locale:'en'}]})});assert.equal(s.status,'paused');assert.equal(s.counts.failed,3);assert.equal(f.stored.length,0);
 await assert.rejects(runRetryErrors({...f,approved:{...f.approved,sha256:'0'.repeat(64)}}),{message:'RETRY_RUN_MISMATCH'});
});
