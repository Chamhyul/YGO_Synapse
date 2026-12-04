'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createTaskReporter,summarizeCrawl,EVENT}=require('../utils/serverTaskLog');
const {createServerTaskHistory}=require('../services/serverTaskHistory');
const {createAdminActionHistory}=require('../services/adminActionHistory');
const at=Date.parse('2026-10-27T05:00:00Z'),id='1'.repeat(32);
const row=(patch={},service='autocrawlquick')=>({resource:{type:'cloud_run_revision',labels:{service_name:service}},jsonPayload:{event:EVENT,id,job:'cards.quick',trigger:'schedule',outcome:'completed',reason:'finished',occurredAt:new Date(at).toISOString(),crawled:5,...patch}});
test('서버 기록은 고정 필드만 남기고 업무 반환/예외를 보존하며 로그 장애로 재실행하지 않는다',async()=>{
 const events=[],report=createTaskReporter({emit:e=>events.push(e),now:()=>at,id:()=>id});let runs=0;
 const value={secret:'PRIVATE',uid:'PRIVATE',csv:'PRIVATE'};assert.equal(await report({job:'cards.quick',trigger:'schedule'},async()=>{runs++;return value;},()=>({outcome:'completed',reason:'finished',crawled:5,uid:'PRIVATE',message:'PRIVATE'})),value);
 assert.equal(runs,1);assert.equal(events[0].crawled,5);assert.doesNotMatch(JSON.stringify(events),/PRIVATE|secret|uid|csv/);
 const error=Object.assign(Error('PRIVATE token'),{code:'WRITER_CONFIG_INVALID'});await assert.rejects(report({job:'membership.drive',trigger:'schedule'},async()=>{throw error;}),e=>e===error);assert.equal(events[1].outcome,'failed');assert.equal(events[1].errorKind,'configuration');assert.doesNotMatch(JSON.stringify(events),/PRIVATE/);
 const broken=createTaskReporter({emit:()=>{throw Error();}});assert.equal(await broken({job:'cards.quick',trigger:'schedule'},async()=>42),42);
 await report({job:'storage.history',trigger:'schedule'},async()=>1,()=>({suppress:true}));assert.equal(events.length,2);
});
test('크롤러 반환형 오류·부분 오류·중지·진행 중 잠금·변경 없음·남은 회차를 구분한다',()=>{
 for(const [result,expected] of [[{phase:'error',error:'PRIVATE timeout'},'failed'],[{phase:'done',targetPack:{},crawlResult:{failed:2}},'partial'],[{phase:'stopped'},'stopped'],[{phase:'skipped'},'skipped'],[{phase:'done',newPacksCount:0},'skipped'],[{phase:'done',targetPack:{},reschedule:{remainingPacks:3}},'completed']])assert.equal(summarizeCrawl(result).outcome,expected);
 const result=summarizeCrawl({phase:'done',targetPack:{name:'PRIVATE'},reschedule:{remainingPacks:3}});assert.equal(result.remainingPacks,3);assert.equal('targetPack' in result,false);
});
test('서버 조회는 이벤트/작업별 실행 서비스/고정 필드만 반환하며 관리자 기록 커서를 재사용하지 않는다',async()=>{
 const calls=[],read=createServerTaskHistory({now:()=>at,list:async q=>{calls.push(q);return{entries:[row(),row(),row({id:'2'.repeat(32)},'untrusted'),row({id:'3'.repeat(32),job:'membership.drive'}),row({id:'4'.repeat(32),message:'PRIVATE',error:'PRIVATE',uid:'PRIVATE'})],nextPageToken:'next'};}});
 const data=await read(new URLSearchParams());assert.equal(data.entries.length,2);assert.equal('currentActorKey' in data,false);assert.doesNotMatch(JSON.stringify(data),/PRIVATE/);assert.match(calls[0].filter,/server_task_v1/);assert.equal(calls[0].pageSize,30);
 const next=createServerTaskHistory({now:()=>at,list:async q=>{assert.equal(q.pageToken,'next');return{nextPageToken:''};}});assert.equal((await next(new URLSearchParams({cursor:data.nextCursor}))).nextCursor,null);
 const admin=createAdminActionHistory({now:()=>at,list:async()=>({nextPageToken:'next'})});const old=await admin(new URLSearchParams(),{uid:'synthetic'});
 await assert.rejects(read(new URLSearchParams({cursor:old.nextCursor})),{code:'ADMIN_LOG_QUERY_INVALID'});
 for(const q of ['type=role','outcome=succeeded','days=999','days=7&days=30','url=PRIVATE'])await assert.rejects(read(new URLSearchParams(q)),{code:'ADMIN_LOG_QUERY_INVALID'});
});
test('분류/결과 필터와 날짜 경계를 서버에서 다시 검사하고 원문 오류를 노출하지 않는다',async()=>{
 const read=createServerTaskHistory({now:()=>at,list:async q=>{assert.match(q.filter,/jsonPayload.outcome="partial"/);return{entries:[row({outcome:'partial'}),row({id:'2'.repeat(32)}),row({id:'3'.repeat(32),outcome:'partial',occurredAt:'2000-01-01T00:00:00Z'})]};}});
 const data=await read(new URLSearchParams({type:'cards',outcome:'partial'}));assert.equal(data.entries.length,1);
});
test('내부 정리는 runtime 종료 뒤 결과를 기록하고 변경 없는 회차를 생략하며 종료 오류도 감춘다',async()=>{
 const {createWriterHistoryMaintenanceHandler}=require('../services/writerHistoryMaintenance');
 for(const mode of ['changed','noop','close-failed','create-failed']){
  const events=[];let closed=false;
  const report=createTaskReporter({emit:e=>{assert(closed||mode==='create-failed');events.push(e);}});
  const handler=createWriterHistoryMaintenanceHandler({report,clock:()=>0,log:()=>{},createRuntime:()=>{
   if(mode==='create-failed')throw Error('PRIVATE');
   return{getProfileWriterBinding:()=>({transition:{withSession:fn=>fn(),compact:async()=>({moved:mode==='changed'?1:0,removedEvents:0})}}),closeProfileWriterRuntime:async()=>{closed=true;if(mode==='close-failed')throw Error('PRIVATE');}};
  }});
  if(mode.endsWith('failed')){await assert.rejects(handler());assert.equal(events[0].outcome,'failed');}else{const result=await handler();assert.equal(result.moved,mode==='changed'?4:0);assert.equal(events.length,mode==='noop'?0:1);}
  assert.doesNotMatch(JSON.stringify(events),/PRIVATE/);
 }
});
test('비활성 Drive 동기화는 runtime을 만들지 않고 건너뜀으로 기록한다',async()=>{
 const {createMembershipDriveSyncHandler}=require('../services/membershipDriveSync'),events=[];
 const handler=createMembershipDriveSyncHandler({env:{},createRuntime:()=>assert.fail('비활성 상태의 runtime 생성'),report:createTaskReporter({emit:e=>events.push(e)})});
 assert.deepEqual(await handler(),{status:'disabled'});assert.equal(events[0].outcome,'skipped');assert.equal(events[0].reason,'disabled');
});
