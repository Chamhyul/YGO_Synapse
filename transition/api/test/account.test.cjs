'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createServer}=require('../server.cjs');
const {expectedClaim,sourceMembership}=require('../account.cjs');
test('로그인과 후속 조회는 현재 Auth 권한과 같은 UID의 원본만 읽고 회수·장애를 즉시 반영한다',async t=>{
 let role='owner',disabled=false,outage=false, registered=true, reads=0;
 let source={provider:'discord',status:'none',level_name:null,provider_account_id:'123456789012345678'};
 const account=()=>({uid:'synthetic',customClaims:{role,ygoMembership:expectedClaim(sourceMembership(source))}});
 const called=[];
 const database={close:async()=>{},writesReady:async()=>true};
 const authentication={verify:async header=>{assert.equal(header,'Bearer synthetic-token');return 'synthetic';},
  currentAccount:async uid=>{reads++;assert.equal(uid,'synthetic');if(disabled)throw Object.assign(Error('UNAUTHORIZED'),{status:401});if(outage)throw Object.assign(Error('ACCOUNT_UNAVAILABLE'),{status:503});return account();}};
 const repository={registrationStatus:async()=>registered,bootstrap:async uid=>{assert.equal(uid,'synthetic');return{profile:{userId:uid,revision:'1'},items:[],locations:[],summary:{quantity:'0'}};}};
 const writer={database:{withUser:async(uid,work,options)=>{called.push({uid,options});return work({query:async sql=>{assert.match(sql,/^select /);return{rows:source?[source]:[]};}});}},providers:{}};
 const app=createServer({config:{mode:'firebase',webRoot:'/missing'},database,authentication,repository,membershipWriter:writer});
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));t.after(()=>app.close());
 const request=async path=>{const response=await fetch('http://127.0.0.1:'+app.server.address().port+'/api/v2/'+path,{headers:{Authorization:'Bearer synthetic-token'}});return{status:response.status,body:await response.json()};};
 let value=await request('bootstrap');assert.equal(value.status,200);assert.equal(value.body.membership.levelName,'소유자');assert.equal(value.body.sourceMembership.status,'none');assert.equal(value.body.membershipClaims.status,'synced');
 role='admin';assert.equal((await request('membership?uid=other&role=owner')).body.membership.levelName,'관리자');
 role='none';assert.equal((await request('membership')).body.membership.status,'none');
 source={...source,status:'active',level_name:'합성 Discord 회원'};assert.equal((await request('membership')).body.membership.levelName,'합성 Discord 회원');
 source={...source,status:'none',level_name:null};assert.equal((await request('bootstrap')).body.membership.status,'none');
 assert.equal(called.every(x=>x.uid==='synthetic'&&x.options.readOnly===true),true);
 assert.equal(reads,5);
 outage=true;assert.equal((await request('membership')).status,503);outage=false;disabled=true;assert.equal((await request('bootstrap')).status,401);disabled=false;
 registered=false;assert.equal((await request('membership')).status,403);
});
