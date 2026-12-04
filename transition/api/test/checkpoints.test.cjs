'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{createJournal}=require('../crawler/checkpoints.cjs');
function fixture({save=async()=>{},download=async()=>[Buffer.from('{"ok":true}')]}={}){
 let time=0;const calls=[],delays=[];return {calls,delays,journal:createJournal({prefix:'test/',now:()=>time,sleep:async ms=>{time+=ms;delays.push(ms);},bucket:{file:name=>({download,save:async(body,options)=>{calls.push({name,at:time,body,options});return save(body,options);}})}})};
}
test('writes to the same object stay over one second apart, including concurrent callers',async()=>{
 const f=fixture();await Promise.all([f.journal.write('state',{n:1}),f.journal.write('state',{n:2}),f.journal.write('state',{n:3})]);
 assert.deepEqual(f.calls.map(c=>c.at),[0,1250,2500]);
});
test('checkpoint 429 retries with backoff and preserves immutable write preconditions',async()=>{
 let n=0;const f=fixture({save:async()=>{if(n++<2)throw Object.assign(Error('rate limit'),{code:429});}});
 await f.journal.write('receipt',{done:true},{once:true});assert.equal(f.calls.length,3);assert.ok(f.calls.every(c=>c.options.preconditionOpts.ifGenerationMatch===0));
 assert.ok(f.calls[2].at>=3250);await f.journal.write('state',{ok:true});
});
test('exhausted checkpoint errors retain operation, key and source status without secret-bearing raw errors',async()=>{
 const f=fixture({save:async()=>{throw Object.assign(Error('private request contents'),{code:429,errors:[{reason:'rateLimitExceeded'}]});}});
 await assert.rejects(f.journal.write('state',{}),e=>{assert.equal(e.message,'CHECKPOINT_WRITE_FAILED');assert.deepEqual(e.details,{operation:'WRITE',key:'state',attempts:5,sourceCode:'429',sourceName:'Error',reasons:['rateLimitExceeded']});assert.ok(!JSON.stringify(e).includes('private request'));return true;});
});
test('missing receipts and already-created immutable objects are safe; other permission errors are explicit',async()=>{
 const f=fixture({download:async()=>{throw Object.assign(Error('missing'),{code:404});},save:async()=>{throw Object.assign(Error('exists'),{code:412});}});
 assert.equal(await f.journal.read('receipt'),null);await f.journal.write('receipt',{}, {once:true});
 await assert.rejects(f.journal.write('state',{}),{message:'CHECKPOINT_WRITE_FAILED'});
 const g=fixture({download:async()=>{throw Object.assign(Error('forbidden'),{code:403});}});await assert.rejects(g.journal.read('state'),{message:'CHECKPOINT_READ_FAILED'});
});
