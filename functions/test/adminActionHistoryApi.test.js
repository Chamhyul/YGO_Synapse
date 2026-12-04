'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),express=require('express'),{createHash}=require('node:crypto');
const {createAdminAuditor,keyOf}=require('../services/adminActionLog');
const {createAdminPageHandler,createMemoryStore}=require('../services/adminPageSession');
const {createAdminBackendHandler,createAdminProxy}=require('../services/adminTransport');
async function fixture({backend=false,readonly=false}={}){
 const store=createMemoryStore(),state={role:'admin',reads:0,accounts:0,readScopes:0,writes:0,audits:[],csvActors:[]},time=100000;
 await store.set(createHash('sha256').update('synthetic-cookie').digest('hex'),{uid:'synthetic-admin',lastActivity:time,expiresAt:time+100000});
 if(readonly){store.withRequest=()=>{state.writes++;assert.fail('읽기 API에 쓰기 잠금을 추가하면 안 된다');};store.withReadRequest=async(req,authorize,read)=>{state.readScopes++;const access=await authorize({readOnly:true});if(!access)return{access:null};const result=await read(access);const latest=await authorize({readOnly:true,confirmSession:true});return{access:latest,result};};}
 const auth={verifySessionCookie:async()=>({uid:'synthetic-admin',auth_time:0}),getUser:async()=>{state.accounts++;return{customClaims:{role:state.role}};}};
 const handler=createAdminPageHandler({auth,store,now:()=>time,audit:createAdminAuditor({emit:e=>state.audits.push(e),now:()=>time}),notices:{list:async()=>({notices:[]}),preview:async()=>({}),mutate:async()=>({notice:{id:'2026.10.27T12:00',content:'synthetic-private-body'}})},membershipCsv:{apply:async(_body,actor)=>{state.csvActors.push(actor);return{count:2};}},template:async()=>'<html><body><div id="admin-content"></div></body></html>',
  getServerTaskHistory:async(params,access)=>{state.reads++;assert.equal(access.uid,'synthetic-admin');if(params.has('revoke'))state.role='none';if(params.has('bad'))throw Object.assign(Error(),{code:'ADMIN_LOG_QUERY_INVALID',status:400});return{entries:[{safe:'synthetic-result'}]};},
  getActionHistory:async(params,access)=>{state.reads++;assert.equal(access.uid,'synthetic-admin');if(params.has('revoke'))state.role='none';if(params.has('bad'))throw Object.assign(Error(),{code:'ADMIN_LOG_QUERY_INVALID',status:400});return{entries:[{safe:'synthetic-result'}]};}});
 const app=express();app.use(express.json());app.use(backend?createAdminBackendHandler({handler,env:{}}):handler);
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 return{state,async call(path,{cookie=true,method='GET',body}={}){return fetch(`http://127.0.0.1:${server.address().port}${path}`,{method,headers:{...(cookie?{Cookie:'__session=synthetic-cookie'}:{}),...(method==='POST'?{'Content-Type':'application/json',Origin:`http://127.0.0.1:${server.address().port}`}:{})},...(body?{body:JSON.stringify(body)}:{})});},close:()=>new Promise(resolve=>{server.close(resolve);server.closeIdleConnections();})};
}
test('기록 API는 비로그인·권한 없는 계정·POST를 거부하고 운영 전달 허용 목록으로 연결된다',async()=>{
 for(const backend of [false,true]){
  const f=await fixture({backend});const path=backend?'/?route='+encodeURIComponent('/admin/api/admin-logs?days=7'):'/admin/api/admin-logs?days=7';
  try{assert.equal((await f.call(path,{cookie:false})).status,401);assert.equal(f.state.reads,0);
   const ok=await f.call(path);assert.equal(ok.status,200);assert.match(ok.headers.get('cache-control'),/no-store/);assert.equal((await ok.json()).success,true);
   assert.equal((await f.call(path,{method:'POST'})).status,405); f.state.role='none';assert.equal((await f.call(path)).status,401);assert.equal(f.state.reads,1);
  }finally{await f.close();}
 }
});
test('기록 조회는 기존 읽기 경계를 사용하며 조회 중 권한 회수 시 결과를 버린다',async()=>{
 const f=await fixture({readonly:true});try{
  assert.equal((await f.call('/admin/api/admin-logs')).status,200);assert.equal(f.state.readScopes,1);assert.equal(f.state.accounts,2);assert.equal(f.state.writes,0);
  const revoked=await f.call('/admin/api/admin-logs?revoke=1');assert.equal(revoked.status,401);assert.doesNotMatch(await revoked.text(),/synthetic-result/);assert.equal(f.state.writes,0);
  f.state.role='admin';assert.equal((await f.call('/admin/api/admin-logs?bad=1')).status,400);
 }finally{await f.close();}
});
test('로컬 전달은 쿠키와 허용된 route만 고정 운영 서버로 전달한다',async()=>{
 let called;const proxy=createAdminProxy({fetchImpl:async(url,options)=>{called={url:new URL(url),options};return new Response('{"success":true}',{status:200,headers:{'X-YGO-Admin-Backend':'1','Content-Type':'application/json'}});}});
 const res={statusCode:200,set(){return this;},status(n){this.statusCode=n;return this;},send(){return this;},json(){return this;}};
 await proxy({originalUrl:'/admin/api/admin-logs?days=7',method:'GET',headers:{host:'localhost',cookie:'__session=synthetic-cookie'},protocol:'http'},res);
 assert.equal(called.url.hostname,'asia-northeast3-ygo-synapse.cloudfunctions.net');assert.equal(called.url.searchParams.get('route'),'/admin/api/admin-logs?days=7');assert.equal(called.options.headers.Cookie,'__session=synthetic-cookie');assert.equal(res.statusCode,200);
});

test('서버 기록 API는 비로그인·권한 없는 계정·POST를 거부하고 운영 전달 허용 목록으로 연결된다',async()=>{
 for(const backend of [false,true]){
  const f=await fixture({backend});const path=backend?'/?route='+encodeURIComponent('/admin/api/server-logs?days=7'):'/admin/api/server-logs?days=7';
  try{assert.equal((await f.call(path,{cookie:false})).status,401);assert.equal(f.state.reads,0);
   const ok=await f.call(path);assert.equal(ok.status,200);assert.match(ok.headers.get('cache-control'),/no-store/);assert.equal((await ok.json()).success,true);
   assert.equal((await f.call(path,{method:'POST'})).status,405); f.state.role='none';assert.equal((await f.call(path)).status,401);assert.equal(f.state.reads,1);
  }finally{await f.close();}
 }
});
test('서버 기록 조회는 기존 읽기 경계를 사용하며 조회 중 권한 회수 시 결과를 버린다',async()=>{
 const f=await fixture({readonly:true});try{
  assert.equal((await f.call('/admin/api/server-logs')).status,200);assert.equal(f.state.readScopes,1);assert.equal(f.state.accounts,2);assert.equal(f.state.writes,0);
  const revoked=await f.call('/admin/api/server-logs?revoke=1');assert.equal(revoked.status,401);assert.doesNotMatch(await revoked.text(),/synthetic-result/);assert.equal(f.state.writes,0);
  f.state.role='admin';assert.equal((await f.call('/admin/api/server-logs?bad=1')).status,400);
 }finally{await f.close();}
});
test('서버 로컬 전달은 쿠키와 허용된 route만 고정 운영 서버로 전달한다',async()=>{
 let called;const proxy=createAdminProxy({fetchImpl:async(url,options)=>{called={url:new URL(url),options};return new Response('{"success":true}',{status:200,headers:{'X-YGO-Admin-Backend':'1','Content-Type':'application/json'}});}});
 const res={statusCode:200,set(){return this;},status(n){this.statusCode=n;return this;},send(){return this;},json(){return this;}};
 await proxy({originalUrl:'/admin/api/server-logs?days=7',method:'GET',headers:{host:'localhost',cookie:'__session=synthetic-cookie'},protocol:'http'},res);
 assert.equal(called.url.hostname,'asia-northeast3-ygo-synapse.cloudfunctions.net');assert.equal(called.url.searchParams.get('route'),'/admin/api/server-logs?days=7');assert.equal(called.options.headers.Cookie,'__session=synthetic-cookie');assert.equal(res.statusCode,200);
});

test('공지·CSV 쓰기만 실제 세션 작업자로 기록하며 미리보기·조회·비인증 요청은 기록하지 않는다',async()=>{
 const f=await fixture();try{
  assert.equal((await f.call('/admin/api/notices',{method:'POST',body:{action:'add',uid:'forged-actor',role:'owner'}})).status,200);
  assert.equal(f.state.audits[0].actorKey,keyOf('synthetic-admin'));assert.equal(f.state.audits[0].actorRole,'admin');assert.equal(f.state.audits[0].action,'notice.add');
  assert.equal((await f.call('/admin/api/membership-csv',{method:'POST',body:{uid:'forged-actor'}})).status,200);assert.deepEqual(f.state.csvActors,['synthetic-admin']);assert.equal(f.state.audits[1].memberCount,2);
  await f.call('/admin/api/notices');await f.call('/admin/api/notices/preview',{method:'POST',body:{}});assert.equal(f.state.audits.length,2);
  assert.equal((await f.call('/admin/api/notices',{cookie:false,method:'POST',body:{action:'delete'}})).status,401);assert.equal(f.state.audits.length,2);assert.doesNotMatch(JSON.stringify(f.state.audits),/forged|private-body|synthetic-admin/);
 }finally{await f.close();}
});
