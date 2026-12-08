'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomBytes}=require('node:crypto');
const {open}=require('../../integration/user-migration/connection.cjs');
const {createWriterJournalStore}=require('../services/user-storage/writerJournalStore');
const {createWriterHistoryStore}=require('../services/user-storage/writerHistoryStore');
const {encodeKey}=require('../services/user-storage/codec');
const id=()=>randomBytes(16).toString('hex');
test('실제 SDK의 보관 완료·현재 미확정 우선순위와 전체 이력 변조 검증을 유지한다',async()=>{
 const run=id(),operation=id(),c=open(run),journal=createWriterJournalStore({database:c.targetDatabase}),history=createWriterHistoryStore({database:c.targetDatabase,runId:run});
 const completed={id:operation,status:'completed',backend:'rtdb',epoch:1,resources:['fs/users/synthetic']};
 const state={format:1,backend:'rtdb',epoch:1,phase:'accepting',sequence:0,operations:{},events:[],frozen:{},external:{}};
 try{
  await journal.compareAndSet(run,0,state);await history.put('external',operation,completed);
  assert.deepEqual(await journal.readExternalWithFallback(run,operation,()=>history.get('external',operation)),completed);
  await journal.update(run,current=>({value:{...current,external:{[operation]:{...completed,status:'running'}}}}));
  let archives=0;const hot=await journal.readExternalWithFallback(run,operation,()=>{archives++;throw Error('archive');});
  assert.equal(hot.status,'running');assert.equal(archives,0);
  await journal.update(run,current=>({value:{...current,external:{}}}));
  const ref=c.targetDatabase.ref(`profileWriterHistory/${encodeKey(run)}/external/${encodeKey(operation)}`),raw=(await ref.get()).val();
  // 보관 본문의 전체 digest 검사는 생략하지 않는다.
  raw.payload.value[encodeKey('digest')]='0'.repeat(64);await ref.set(raw);
  await assert.rejects(journal.readExternalWithFallback(run,operation,()=>history.get('external',operation)));
 }finally{await c.close();}
});
