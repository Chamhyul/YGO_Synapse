'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createAdminAuditor,keyOf,EVENT}=require('../services/adminActionLog');
const {createAdminActionHistory}=require('../services/adminActionHistory');
const time=Date.parse('2026-10-27T03:00:00Z'), id='1'.repeat(32), uid='synthetic-operator';
const entry=(patch={})=>({resource:{type:'cloud_run_revision',labels:{service_name:'adminpages'}},jsonPayload:{event:EVENT,id,action:'notice.update',actorKey:keyOf(uid),actorRole:'admin',outcome:'succeeded',occurredAt:new Date(time).toISOString(),...patch}});
test('작업 기록은 검증된 메타정보만 남기며 기록 장애로 업무를 재실행하거나 결과를 바꾸지 않는다',async()=>{
 const events=[],audit=createAdminAuditor({emit:e=>events.push(e),now:()=>time,id:()=>id});let work=0;
 const secret={notice:{id:'2026.10.27T12:00',title:'synthetic-private-title',content:'synthetic-private-body'},email:'synthetic@example.invalid',csvText:'synthetic-private-csv'};
 assert.equal(await audit({uid,role:'admin',action:'notice.update',targetUid:'synthetic-target'},async()=>{work++;return secret;}),secret);
 assert.equal(work,1);assert.equal(events[0].actorKey,keyOf(uid));assert.equal(events[0].noticeId,secret.notice.id);
 assert.doesNotMatch(JSON.stringify(events),/synthetic-|example.invalid|csvText|content|title/);
 const boom=Object.assign(Error('synthetic-sensitive-error'),{status:400});await assert.rejects(audit({uid,role:'owner',action:'role.revoke'},async()=>{throw boom;}),e=>e===boom);assert.equal(events[1].outcome,'rejected');
 await assert.rejects(audit({uid,role:'admin',action:'membership.replace'},async()=>{throw Error('ambiguous');}));assert.equal(events[2].outcome,'unconfirmed');
 await assert.rejects(audit({uid,role:'owner',action:'role.grant'},async()=>{throw Object.assign(Error('post-write-conflict'),{status:409});}));assert.equal(events[3].outcome,'unconfirmed');
 const broken=createAdminAuditor({emit:()=>{throw Error('logger-down');}});assert.equal(await broken({uid,role:'admin',action:'notice.delete'},async()=>42),42);
 assert.equal(events.length,4);await audit({uid,role:'admin',action:'not-whitelisted'},async()=>5);assert.equal(events.length,4);
});
test('기록 조회는 고정 필터의 한 페이지만 읽고 원문·계정 데이터·다른 서비스 로그를 반환하지 않는다',async()=>{
 const calls=[],read=createAdminActionHistory({now:()=>time,list:async q=>{calls.push(q);return{entries:[entry({email:'synthetic@example.invalid',message:'sensitive'}),entry(),{...entry(),resource:{type:'cloud_run_revision',labels:{service_name:'unrelated'}}},entry({id:'2'.repeat(32),action:'untrusted'})],nextPageToken:'opaque'};}});
 const data=await read(new URLSearchParams(),{uid});assert.equal(calls.length,1);assert.equal(calls[0].pageSize,30);assert.equal(calls[0].orderBy,'timestamp desc');assert.match(calls[0].filter,/admin_action_v1/);assert.match(calls[0].filter,/service_name/);
 assert.equal(data.entries.length,1);assert.equal(data.currentActorKey,keyOf(uid));assert.doesNotMatch(JSON.stringify(data),/synthetic|sensitive|example.invalid/);
 const again=createAdminActionHistory({now:()=>time+1000,list:async q=>{assert.equal(q.pageToken,'opaque');return{};}});assert.equal((await again(new URLSearchParams({cursor:data.nextCursor}),{uid})).nextCursor,null);
});
test('기간·종류·결과·중복 인자·변조 커서와 필터가 다른 커서를 거부한다',async()=>{
 let calls=0;const read=createAdminActionHistory({now:()=>time,list:async()=>{calls++;return{nextPageToken:'opaque'};}});
 for(const q of ['days=365','days=7&days=30','type=notice%22%20OR%20true','outcome=failed','actor=raw','cursor=invalid','cursor='])await assert.rejects(read(new URLSearchParams(q),{uid}),{code:'ADMIN_LOG_QUERY_INVALID'});
 assert.equal(calls,0);const first=await read(new URLSearchParams({type:'role'}),{uid});
 await assert.rejects(read(new URLSearchParams({type:'notice',cursor:first.nextCursor}),{uid}),{code:'ADMIN_LOG_QUERY_INVALID'});
 const saved=JSON.parse(Buffer.from(first.nextCursor,'base64url'));saved.until=time+10000;
 await assert.rejects(read(new URLSearchParams({type:'role',cursor:Buffer.from(JSON.stringify(saved)).toString('base64url')}),{uid}),{code:'ADMIN_LOG_QUERY_INVALID'});
});
test('빈 페이지라도 다음 토큰을 보존하고 같은 토큰 반복·비정상 응답을 성공으로 표시하지 않는다',async()=>{
 const read=createAdminActionHistory({now:()=>time,list:async()=>({entries:[],nextPageToken:'next'})});const a=await read(new URLSearchParams(),{uid});assert.equal(a.entries.length,0);assert.ok(a.nextCursor);
 const last=await createAdminActionHistory({now:()=>time,list:async()=>({entries:[],nextPageToken:''})})(new URLSearchParams(),{uid});assert.equal(last.nextCursor,null);
 await assert.rejects(read(new URLSearchParams({cursor:a.nextCursor}),{uid}));
 await assert.rejects(createAdminActionHistory({now:()=>time,list:async()=>({entries:'bad'})})(new URLSearchParams(),{uid}));
});

test('소유자 설정은 현재 소유자로 권한 변경만 기록하고 조회는 기록하지 않는다',async()=>{
 const {createAdminAccounts}=require('../services/adminAccounts');const events=[];let target={uid:'synthetic-target',customClaims:{role:'none'}};
 const auth={getUser:async who=>who===uid?{uid,customClaims:{role:'owner'}}:target,listUsers:async()=>({users:[target]})};
 const manage=createAdminAccounts({auth,updateClaims:async(_uid,patch)=>{target={...target,customClaims:patch};},audit:createAdminAuditor({emit:e=>events.push(e)})});
 await manage({action:'settingsList'},uid);await manage({action:'settingsLookup',kind:'uid',value:target.uid},uid);assert.equal(events.length,0);
 await manage({action:'settingsSetAdmin',targetUid:target.uid,isAdmin:true,expectedRole:'none'},uid);
 assert.equal(events.length,1);assert.equal(events[0].action,'role.grant');assert.equal(events[0].actorKey,keyOf(uid));assert.equal(events[0].targetKey,keyOf(target.uid));assert.equal(events[0].outcome,'succeeded');
});
