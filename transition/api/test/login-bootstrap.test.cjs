'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createServer}=require('../server.cjs');
const {readProductionRegistration}=require('../preview-registration.cjs');

async function fixture(t,{preview=false}={}){
 const calls={writeChecks:0,verify:0,appCheck:0,status:0,bootstrap:0,account:0,membership:0,complete:0,production:0,ensure:0};
 const control={registered:true,productionRegistered:true,productionError:null,role:'none',bootstrapError:null,accountError:null};
 const trialUsers=new Set();
 const isRegistered=uid=>preview ? trialUsers.has(uid) : control.registered;
 const data=uid=>({profile:{userId:uid,nickname:'합성',createdAt:null,revision:'4'},hasProfile:false,
  generation:'2',inventoryState:'active',locations:[],items:[],summary:{quantity:'0',entries:0,printings:0},preferences:{theme:'dark'}});
 const app=createServer({config:{mode:'firebase',environment:preview?'preview':'production',webRoot:'/missing'},
  database:{close:async()=>{},writesReady:async()=>{calls.writeChecks++;return !preview;}},
  authentication:{
   verify:async (header,details)=>{
    if(details)Object.assign(details,{identity_keys:3,identity_lookup_new:4,identity_lookup_reused:NaN,PRIVATE:5});
    calls.verify++;if(!/^Bearer synthetic-[ab]$/.test(header||''))throw Object.assign(Error('UNAUTHORIZED'),{status:401});return header.slice(7);},
   verifyAppCheck:async token=>{calls.appCheck++;if(token!=='synthetic-check')throw Object.assign(Error(token?'APPCHECK_INVALID':'APPCHECK_REQUIRED'),{status:401});},
   currentAccount:async uid=>{calls.account++;if(control.accountError)throw control.accountError;return{uid,customClaims:{role:control.role}};},
  },
  repository:{
   nickname:async(uid,nickname)=>({uid,nickname}),
   staffInquiries:async(uid,action)=>({uid,action}),
   registrationStatus:async uid=>{calls.status++;return isRegistered(uid);},
   bootstrap:async uid=>{calls.bootstrap++;if(control.bootstrapError)throw control.bootstrapError;if(!isRegistered(uid))throw Object.assign(Error('REGISTRATION_REQUIRED'),{status:403});return data(uid);},
   loginView:async(uid,locale)=>{calls.bootstrap++;if(control.bootstrapError)throw control.bootstrapError;if(!isRegistered(uid))throw Object.assign(Error('REGISTRATION_REQUIRED'),{status:403});return {...data(uid),version:1,locale};},
   completeRegistration:async()=>{calls.complete++;control.registered=true;},
   membershipStatus:async()=>{calls.membership++;return {status:'unknown'};},
  },
  ...(preview ? {
   previewInventoryDatabase:{ensureUser:async uid=>{calls.ensure++;trialUsers.add(uid);}},
   readPreviewRegistration:async(authorization,appCheck)=>{
    calls.production++;
    assert.match(authorization,/^Bearer synthetic-[ab]$/);
    assert.equal(appCheck,'synthetic-check');
    if(control.productionError)throw control.productionError;
    return control.productionRegistered;
   },
  } : {
   membershipWriter:{database:{withUser:async(_uid,action)=>{calls.membership++;return action({query:async()=>({rows:[]})});}}},
  }),
 });
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));t.after(()=>app.close());
 const base='http://127.0.0.1:'+app.server.address().port;
 async function get(path,{token='synthetic-a',appCheck='synthetic-check',body,origin}={}){
  const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{
   ...(token?{Authorization:'Bearer '+token}:{}),...(appCheck?{'X-Firebase-AppCheck':appCheck}:{}),
   ...(origin?{Origin:origin}:{}),
   ...(body!==undefined?{'Content-Type':'application/json'}:{}),
  },...(body!==undefined?{body:JSON.stringify(body)}:{})});
  return{status:response.status,body:await response.json(),headers:response.headers};
 }
 return{get,calls,control,data};
}
const route='/api/v2/registration?includeUserData=true';

test('운영 가입 계정은 재가입 없이 본인 시험 보유 목록을 열고 신규 약관 기록을 만들지 않는다',async t=>{
 const config={mode:'firebase',environment:'preview',webRoot:'/missing'};
 assert.throws(()=>createServer({config}),/PREVIEW_FIREBASE_REQUIRES_ISOLATED_DATA/);
 assert.throws(()=>createServer({config,previewInventoryDatabase:{ensureUser(){}},membershipWriter:{}}),/PREVIEW_FIREBASE_REQUIRES_ISOLATED_DATA/);
 const f=await fixture(t,{preview:true});
 f.control.role='owner';
 assert.equal((await f.get(route,{appCheck:null})).status,401);
 assert.equal(f.calls.production,0);
 const first=await f.get('/api/v2/registration');
 assert.equal(first.body.registered,true);
 assert.equal(f.calls.ensure,0);
 const ready=await f.get(route+'&initialView=inventory-v1&uid=synthetic-b');
 assert.equal(ready.status,200);
 assert.equal(ready.body.registered,true);
 assert.equal(ready.body.initialView.profile.userId,'synthetic-a');
 assert.equal(ready.body.initialView.accountRole,'none');
 assert.equal(ready.body.initialView.membershipClaims.status,'not_required');
 assert.equal(f.calls.account,0);
 assert.equal(f.calls.membership,1);
 assert.equal(f.calls.ensure,1);
 assert.equal((await f.get(route)).status,200);
 assert.equal(f.calls.ensure,1);
 assert.equal((await f.get('/api/v2/bootstrap',{token:'synthetic-b'})).status,401);
 assert.equal((await f.get('/api/v2/registration',{body:{agreements:{terms:true,privacy:true},consentVersions:first.body.consentVersions}})).status,403);
 assert.equal(f.calls.complete,0);
});

test('운영 미가입 및 조회 실패는 시험 보유 공간을 만들지 않는다',async t=>{
 const f=await fixture(t,{preview:true});
 f.control.productionRegistered=false;
 const denied=await f.get(route);
 assert.equal(denied.status,403);
 assert.equal(denied.body.code,'PREVIEW_PRODUCTION_ACCOUNT_REQUIRED');
 f.control.productionError=Object.assign(Error('PREVIEW_PRODUCTION_REGISTRATION_UNAVAILABLE'),{status:503});
 const unavailable=await f.get(route);
 assert.equal(unavailable.status,503);
 assert.equal(unavailable.body.code,'PREVIEW_PRODUCTION_REGISTRATION_UNAVAILABLE');
 assert.equal(f.calls.ensure,0);
 assert.equal(f.calls.bootstrap,0);
});

test('운영 조회는 가입 여부만 읽는 고정 GET이며 오류는 미가입으로 해석하지 않는다',async ()=>{
 const registered=await readProductionRegistration('Bearer synthetic-a','synthetic-check',async(url,options)=>{
  assert.equal(url,'https://ygo-synapse.web.app/api/v2/registration');
  assert.equal(options.method,'GET');
  assert.equal(options.redirect,'error');
  assert.deepEqual(options.headers,{Accept:'application/json',Authorization:'Bearer synthetic-a','X-Firebase-AppCheck':'synthetic-check'});
  return Response.json({success:true,registered:true,ignored:{profile:'synthetic'}});
 });
 assert.equal(registered,true);
 assert.equal(await readProductionRegistration('Bearer synthetic-a','synthetic-check',async()=>Response.json({success:true,registered:false})),false);
 for(const response of [new Response('unavailable',{status:500}),Response.json({success:true,registered:'false'})]){
  await assert.rejects(readProductionRegistration('Bearer synthetic-a','synthetic-check',async()=>response),/PREVIEW_PRODUCTION_REGISTRATION_UNAVAILABLE/);
 }
});

test('통합 가입 확인은 기존 bootstrap 전체 응답과 같고 인증·등록 상태 중복 조회를 줄인다',async t=>{
 const f=await fixture(t);
 const status=await f.get('/api/v2/registration'),old=await f.get('/api/v2/bootstrap');
 assert.equal(status.status,200);assert.equal(status.body.registered,true);assert(!Object.hasOwn(status.body,'initialData'));
 assert.equal(f.calls.verify,2);assert.equal(f.calls.status,1);assert.equal(f.calls.bootstrap,1);
 const before={...f.calls},combined=await f.get(route);
 assert.equal(combined.status,200);assert.equal(combined.body.registered,true);
 assert.deepEqual(combined.body.initialData,old.body);assert.deepEqual(combined.body.consentVersions,status.body.consentVersions);
 assert.equal(f.calls.verify-before.verify,1);assert.equal(f.calls.appCheck-before.appCheck,1);
 assert.equal(f.calls.bootstrap-before.bootstrap,1);assert.equal(f.calls.status-before.status,0);
 assert.equal(f.calls.account-before.account,1);assert.equal(f.calls.membership-before.membership,1);
 assert.equal(combined.headers.get('cache-control'),'no-store');assert.equal(f.calls.complete,0);
});

test('통합 조회도 인증·App Check 누락/위조와 비허용 출처를 DB 읽기 전에 차단한다',async t=>{
 const f=await fixture(t);
 for(const options of [{token:null},{token:'invalid'},{appCheck:null},{appCheck:'invalid'}]){
  const result=await f.get(route,options);assert.equal(result.status,401);
 }
 assert.equal((await f.get(route,{origin:'https://invalid.example'})).status,403);
 const invalid=await f.get('/api/v2/registration?includeUserData=invalid');assert.equal(invalid.status,400);
 assert.equal(f.calls.bootstrap,0);assert.equal(f.calls.status,0);assert.equal(f.calls.account,0);
});

test('미가입은 동의 버전만 반환하고 초기 보유 자료·회원 조회·가입 쓰기를 만들지 않는다',async t=>{
 const f=await fixture(t);f.control.registered=false;
 const result=await f.get(route);assert.equal(result.status,200);assert.equal(result.body.registered,false);
 assert.deepEqual(Object.keys(result.body).sort(),['consentVersions','registered','success']);
 assert.equal(f.calls.status,0);assert.equal(f.calls.bootstrap,1);assert.equal(f.calls.account,0);assert.equal(f.calls.membership,0);assert.equal(f.calls.complete,0);
});

test('인벤토리·현재 계정 조회 장애를 미가입이나 빈 인벤토리로 바꾸지 않는다',async t=>{
 const f=await fixture(t);f.control.bootstrapError=Object.assign(Error('ACCOUNT_UNAVAILABLE'),{status:503});
 let result=await f.get(route);assert.equal(result.status,503);assert.equal(result.body.success,false);assert(!Object.hasOwn(result.body,'initialData'));
 f.control.bootstrapError=null;f.control.accountError=Object.assign(Error('UNAUTHORIZED'),{status:401});
 result=await f.get(route);assert.equal(result.status,401);assert.equal(result.body.success,false);
});

test('통합 응답은 인증된 UID와 현재 역할을 쓰고 요청의 UID·역할을 신뢰하지 않는다',async t=>{
 const f=await fixture(t);f.control.role='admin';
 let result=await f.get(route+'&uid=synthetic-b&role=owner');
 assert.equal(result.body.initialData.profile.userId,'synthetic-a');assert.equal(result.body.initialData.accountRole,'admin');
 f.control.role='none';result=await f.get(route,{token:'synthetic-b'});
 assert.equal(result.body.initialData.profile.userId,'synthetic-b');assert.equal(result.body.initialData.accountRole,'none');
});

test('구형 가입 GET·명시 false·기존 동의 POST 계약을 보존한다',async t=>{
 const f=await fixture(t);f.control.registered=false;
 const old=await f.get('/api/v2/registration'),plain=await f.get('/api/v2/registration?includeUserData=false');
 assert.deepEqual(old.body,plain.body);assert.equal(f.calls.bootstrap,0);
 const result=await f.get('/api/v2/registration',{body:{agreements:{terms:true,privacy:true},consentVersions:old.body.consentVersions}});
 assert.equal(result.status,200);assert.deepEqual(result.body,{success:true,registered:true});assert.equal(f.calls.complete,1);
});

test('로그인 읽기 모델도 현재 Auth·멤버십을 함께 확인하고 확인 실패·미가입 때 부분 응답하지 않는다',async t=>{
 const f=await fixture(t),route='/api/v2/registration?includeUserData=true&initialView=inventory-v1&inventoryLocale=ja';
 // 조회 전용 저장소의 새 계약만 주입하고 실제 HTTP 인증·권한 경로를 실행한다.
 f.control.readView=true;
 const value=await f.get(route);assert.equal(value.status,200);assert.equal(value.body.initialView.version,1);assert.equal(value.body.initialView.locale,'ja');assert(!Object.hasOwn(value.body,'initialData'));assert.equal(value.body.initialView.profile.userId,'synthetic-a');assert.equal(f.calls.appCheck,1);assert.equal(f.calls.account,1);assert.equal(f.calls.membership,1);assert.equal(f.calls.status,0);
 f.control.role='admin';const admin=await f.get(route);assert.equal(admin.body.initialView.accountRole,'admin');
 f.control.accountError=Object.assign(Error('UNAUTHORIZED'),{status:401});const failed=await f.get(route);assert.equal(failed.status,401);assert(!Object.hasOwn(failed.body,'initialView'));
 f.control.accountError=null;f.control.registered=false;const unregistered=await f.get(route);assert.equal(unregistered.status,200);assert.equal(unregistered.body.registered,false);assert(!Object.hasOwn(unregistered.body,'initialView'));
 for(const appCheck of [null,'invalid'])assert.equal((await f.get(route,{appCheck})).status,401);
});

test('공개 서버 준비는 인증·DB 읽기·쓰기를 실행하지 않고 후속 App Check·현재 역할·정지 검사를 대신하지 않는다',async t=>{
 const f=await fixture(t),initial={...f.calls};
 assert.equal((await f.get('/api/v2/environment',{token:null,appCheck:null})).status,200);assert.deepEqual(f.calls,initial);
 const source=(process.env.TRANSITION_ALLOWED_ORIGINS||'https://ygosynapse.com').split(',')[0];
 if(!process.env.TRANSITION_ALLOWED_ORIGINS)assert.equal((await f.get('/api/v2/environment',{token:null,appCheck:null,origin:'http://localhost:5005'})).status,403);
 const prepared=await f.get('/api/v2/environment',{token:null,appCheck:null,origin:source});
 assert.equal(prepared.status,200);assert.equal(prepared.headers.get('access-control-allow-origin'),source);assert.equal(prepared.headers.get('cache-control'),'no-store');
 assert.equal((await f.get('/api/v2/environment',{token:null,appCheck:null,origin:'https://invalid.example'})).status,403);assert.deepEqual(f.calls,initial);
 assert.equal((await f.get(route,{appCheck:null})).status,401);assert.equal(f.calls.bootstrap,0);
 f.control.role='owner';assert.equal((await f.get(route)).body.initialData.accountRole,'owner');
 await f.get('/api/v2/environment',{token:null,appCheck:null});f.control.role='none';
 assert.equal((await f.get(route)).body.initialData.accountRole,'none');
 f.control.accountError=Object.assign(Error('UNAUTHORIZED'),{status:401});assert.equal((await f.get(route)).status,401);
});

test('인증 세부 시간은 정상 로그인 응답에만 고정 이름과 숫자로 제공한다',async t=>{
 const f=await fixture(t);
 const path='/api/v2/registration?includeUserData=true&initialView=inventory-v1';
 const header=async (...args)=>(await f.get(...args)).headers.get('server-timing');
 const success=await header(path);
 assert.match(success,/identity_keys;dur=3.0,identity_lookup_new;dur=4.0/);
 assert.doesNotMatch(success,/PRIVATE|identity_lookup_reused/);
 assert.doesNotMatch(await header('/api/v2/registration?includeUserData=true'),/identity_/);
 assert.doesNotMatch(await header(path,{appCheck:'invalid'}),/identity_/);
 f.control.registered=false;
 assert.doesNotMatch(await header(path),/identity_/);
});

test('개인·운영진 18개 경로는 앱 증명이 누락되거나 무효이면 업무 처리 전에 거부한다',async t=>{
 const f=await fixture(t);
 const reads=['bootstrap','membership','inquiries','inquiries/status','migrateFromData','migrateFromSheet'];
 const writes=['inventory/add-batch','inventory/commands','locations','locations/delete','locations/rename',
  'locations/move','locations/merge','preferences','profile','migrateFromData','migrateFromSheet','inquiries/confirm'];
 for(const [paths,body] of [[reads,undefined],[writes,{}]])for(const path of paths){
  for(const appCheck of [null,'invalid']){
   const before=f.calls.appCheck;
   const result=await f.get('/api/v2/'+path,{body,appCheck});
   assert.equal(result.status,401,path);
   assert.equal(result.body.code,appCheck?'APPCHECK_INVALID':'APPCHECK_REQUIRED',path);
   assert.equal(f.calls.appCheck,before+1);
  }
 }
 for(const key of ['writeChecks','status','bootstrap','account','membership','complete'])assert.equal(f.calls[key],0);
 for(const path of ['bootstrap','membership']){
  const before=f.calls.appCheck;
  assert.equal((await f.get('/api/v2/'+path)).status,200);
  assert.equal(f.calls.appCheck,before+1);
 }
 assert.equal((await f.get('/api/v2/inquiries')).status,403);
 assert.equal((await f.get('/api/v2/inquiries/confirm',{body:{}})).status,403);
});

test('앱 인증 후에도 사용자 본인과 문의 운영진 권한을 구분하고 요청당 한 번만 검증한다',async t=>{
 const f=await fixture(t);
 const profile=await f.get('/api/v2/profile',{body:{nickname:'합성'}});
 assert.equal(profile.status,200);
 assert.deepEqual(profile.body.profile,{uid:'synthetic-a',nickname:'합성'});
 assert.equal(f.calls.appCheck,1);
 assert.equal((await f.get('/api/v2/profile',{token:null,body:{nickname:'합성'}})).status,401);
 assert.equal(f.calls.writeChecks,1);
 f.control.role='admin';
 for(const [suffix,action] of [['','list'],['/status','status'],['/confirm','confirm']]){
  const before=f.calls.appCheck;
  const result=await f.get('/api/v2/inquiries'+suffix,{body:action==='confirm'?{id:'1'}:undefined});
  assert.equal(result.status,200);
  assert.equal(result.body.action,action);
  assert.equal(f.calls.appCheck,before+1);
 }
});
