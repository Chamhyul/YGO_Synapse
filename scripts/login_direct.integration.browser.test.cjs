'use strict';
const {test,before,after}=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),https=require('node:https');
const {generateKeyPairSync,sign}=require('node:crypto'),{spawnSync}=require('node:child_process'),{Pool}=require('pg');
const {fixture,signIn}=require('./fixtures/supabase-login.cjs');
const {createDatabase}=require('../transition/api/db.cjs'),{createRepository}=require('../transition/api/repository.cjs');
const {createAuthentication}=require('../transition/api/auth.cjs'),{createServer}=require('../transition/api/server.cjs');
const project='synthetic-direct-login',uid='synthetic-direct-a',other='synthetic-direct-b';
const directHost='ygo-supabase-production-e4pt3uwcya-du.a.run.app',origin='https://ygo-synapse.web.app';
const route='/api/v2/registration?includeUserData=true&initialView=inventory-v1&inventoryLocale=ko';
const keys=generateKeyPairSync('rsa',{modulusLength:2048}),publicKey=keys.publicKey.export({type:'spki',format:'pem'});
function jwt(payload,key=keys.privateKey){const data=[{alg:'RS256',kid:'synthetic-key'},payload].map(x=>Buffer.from(JSON.stringify(x)).toString('base64url')).join('.');return data+'.'+sign('RSA-SHA256',Buffer.from(data),key).toString('base64url');}
const now=Math.floor(Date.now()/1000),idToken=who=>jwt({aud:project,iss:'https://securetoken.google.com/'+project,sub:who,iat:now,auth_time:now-5,exp:now+3600,role:'owner'});
const proof=jwt({aud:['projects/'+project],iss:'https://firebaseappcheck.googleapis.com/'+project,sub:'synthetic-app',iat:now,exp:now+3600});
let db,admin,member,app,proxy,tls,sdkApp,documentHtml;const accounts=new Map();let reads=0,onRead;const transport=[];
const listen=server=>new Promise(r=>server.listen(0,'127.0.0.1',r));
function relay(req,res){const upstream=http.request({hostname:'127.0.0.1',port:app.server.address().port,path:req.url,method:req.method,headers:req.headers},response=>{res.writeHead(response.statusCode,response.headers);response.pipe(res);});upstream.on('error',()=>res.destroy());req.pipe(upstream);}
function request(target,path=route,{token=idToken(uid),appCheck=proof,method='GET',body,source=origin}={}){
 const server=target==='direct'?app.server:proxy,blob=body===undefined?null:Buffer.from(JSON.stringify(body));
 return new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port:server.address().port,path,method,headers:{...(source?{Origin:source}:{}),...(token?{Authorization:'Bearer '+token}:{}),...(appCheck?{'X-Firebase-AppCheck':appCheck}:{}),...(blob?{'Content-Type':'application/json','Content-Length':blob.length}:{})}},res=>{const chunks=[];res.on('data',x=>chunks.push(x));res.on('end',()=>{const data=Buffer.concat(chunks);resolve({status:res.statusCode,headers:res.headers,body:data.length?JSON.parse(data):null});});});req.on('error',reject);req.end(blob);});
}
before(async()=>{
 assert((process.env.TRANSITION_ALLOWED_ORIGINS||'').split(',').includes(origin),'운영과 같은 시험 Origin을 명시해야 합니다.');
 for(const key of ['DATABASE_URL','TEST_ADMIN_DATABASE_URL']){const u=new URL(process.env[key]);assert.equal(u.hostname,'database-test');assert.equal(u.pathname,'/demo_synapse_transition_test');}
 admin=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});db=createDatabase(process.env.DATABASE_URL);const repo=createRepository(db);await db.ready();
 for(const id of [uid,other]){await repo.createDemo(id);accounts.set(id,{uid:id,disabled:false,tokensValidAfterTime:new Date((now-100)*1000).toISOString(),customClaims:{role:'none'}});}
 await admin.query("create role direct_login_member_test login password 'local_test_only' in role synapse_membership_writer");
 const url=new URL(process.env.DATABASE_URL);url.username='direct_login_member_test';member=createDatabase(url.href,2);
 const {initializeApp}=require('firebase-admin/app'),{getAuth}=require('firebase-admin/auth'),{getAppCheck}=require('firebase-admin/app-check');
 sdkApp=initializeApp({projectId:project,credential:{getAccessToken:async()=>{throw Error('NETWORK_FORBIDDEN');}}},'synthetic-direct-sdk');
 const auth=getAuth(sdkApp),check=getAppCheck(sdkApp);
 // SDK의 실제 JWT 내용/서명/만료·철회 검사는 실행하고 시험 공개키와 계정 저장소만 메모리에서 주입한다.
 auth.idTokenVerifier.signatureVerifier.keyFetcher.fetchPublicKeys=async()=>({'synthetic-key':publicKey});
 check.appCheckTokenVerifier.signatureVerifier.keyFetcher.fetchPublicKeys=async()=>({'synthetic-key':publicKey});
 auth.getUser=async id=>{const a=accounts.get(id);if(!a)throw{code:'auth/user-not-found'};return a;};
 const authentication=createAuthentication({mode:'firebase',projectId:project},{firebaseAuth:()=>auth,firebaseAppCheck:()=>check});
 app=createServer({config:{mode:'firebase',environment:'production',webRoot:'/missing'},authentication,database:db,
  repository:{...repo,loginView:async(...args)=>{reads++;const value=await repo.loginView(...args);await onRead?.();return value;}},membershipWriter:{database:member}});
 await listen(app.server);proxy=http.createServer(relay);await listen(proxy);
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),temporary=fs.mkdtempSync(path.join(os.tmpdir(),'synthetic-login-tls-'));
 const key=keys.privateKey.export({type:'pkcs8',format:'pem'});let certificate;
 try{const keyFile=path.join(temporary,'synthetic.key');fs.writeFileSync(keyFile,key,{mode:0o600});certificate=spawnSync('openssl',['req','-new','-x509','-key',keyFile,'-subj','/CN='+directHost,'-addext','subjectAltName=DNS:'+directHost,'-days','1'],{encoding:'utf8'});assert.equal(certificate.status,0,'합성 TLS 인증서 생성');}finally{fs.rmSync(temporary,{recursive:true,force:true});}
 tls=https.createServer({key,cert:certificate.stdout},(req,res)=>{
  if(req.headers.host==='ygo-synapse.web.app'){
   if(req.url==='/'){res.writeHead(200,{'Content-Type':'text/html'});res.end(documentHtml);}
   else if(req.url==='/api/v2/environment'){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({environment:'production',authMode:'firebase',loginReadDirectVersion:1}));}
   else{res.writeHead(404);res.end();}return;
  }
  transport.push({method:req.method,path:req.url.split('?')[0],hasAuth:!!req.headers.authorization,hasAppCheck:!!req.headers['x-firebase-appcheck']});relay(req,res);
 });await listen(tls);
 // Docker 안의 합성 TLS 서버를 공개 API 호스트처럼 연결한다. 실제 외부로 나가는 터널은 허용하지 않는다.
 proxy.on('connect',(req,socket,head)=>{
  if(![directHost+':443','ygo-synapse.web.app:443'].includes(req.url)){socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');return;}
  const upstream=require('node:net').connect(tls.address().port,'127.0.0.1',()=>{socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)upstream.write(head);socket.pipe(upstream);upstream.pipe(socket);});
  upstream.on('error',()=>socket.destroy());socket.on('error',()=>upstream.destroy());socket.on('close',()=>upstream.destroy());
 });
});
after(async()=>{
 for(const server of [tls,proxy])if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
 if(app)await app.close();if(member)await member.close();if(sdkApp)await require('firebase-admin/app').deleteApp(sdkApp);
 if(admin){for(const id of [uid,other])for(const table of ['inventory_items','storage_locations','user_preferences','inventory_heads','user_profiles','user_subjects'])await admin.query('delete from app.'+table+' where user_id=$1',[id]);await admin.query('drop role if exists direct_login_member_test');await admin.end();}
});
test('기존 중계와 직접 초기 조회의 전체 응답·UID·권한·결과 순서는 실제 제한 DB에서 같다',async()=>{
 const a=await request('direct'),b=await request('hosting');assert.equal(a.status,200);assert.equal(b.status,200);assert.deepEqual(a.body,b.body);assert.equal((await request('direct','/api/v2/environment')).body.loginReadDirectVersion,1);
 assert.equal(app.server.headersTimeout,15000);assert.equal(app.server.requestTimeout,20000);
});
test('실제 SDK 서명 검사는 App Check 누락·위조·만료와 토큰 누락·위조·회수를 양쪽 경로에서 DB 전에 차단한다',async()=>{
 const badProof=proof.slice(0,-12)+'aaaaaaaaaaaa';
 for(const target of ['hosting','direct'])for(const option of [{appCheck:null},{appCheck:badProof},{appCheck:jwt({aud:['projects/'+project],iss:'https://firebaseappcheck.googleapis.com/'+project,sub:'synthetic-app',exp:now-60})},{token:null},{token:idToken(uid).slice(0,-12)+'aaaaaaaaaaaa'},{token:'a'.repeat(8193)}]){
  const count=reads;const response=await request(target,route,option);assert.equal(response.status,401);assert.equal(reads,count);assert(!response.body.initialView);
 }
 accounts.get(uid).tokensValidAfterTime=new Date((now+1)*1000).toISOString();try{for(const target of ['hosting','direct'])assert.equal((await request(target)).status,401);}finally{accounts.get(uid).tokensValidAfterTime=new Date((now-100)*1000).toISOString();}
});
test('허용되지 않은 출처는 차단하고 사전 요청 캐시는 업무 인증을 대신하지 않는다',async()=>{
 assert.equal((await request('direct',route,{source:'https://invalid.example'})).status,403);
 const result=await new Promise((resolve,reject)=>{const q=http.request({hostname:'127.0.0.1',port:app.server.address().port,path:route,method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':'GET','Access-Control-Request-Headers':'authorization,x-firebase-appcheck'}},r=>{r.resume();r.on('end',()=>resolve(r));});q.on('error',reject);q.end();});
 assert.equal(result.statusCode,204);assert.equal(result.headers['access-control-max-age'],'600');assert.equal(result.headers['access-control-allow-origin'],origin);
 assert.equal((await request('direct',route,{appCheck:null})).status,401);const ok=await request('direct');assert.equal(ok.headers['cache-control'],'no-store');assert.equal(ok.headers['timing-allow-origin'],origin);
});
test('오래된 토큰의 관리자 주장·다른 UID 입력을 신뢰하지 않고 DB 읽기 중 권한 회수와 계정 정지를 반영한다',async()=>{
 for(const target of ['hosting','direct']){
  accounts.get(uid).customClaims.role='owner';onRead=async()=>{accounts.get(uid).customClaims.role='none';};
  try{const response=await request(target,route+'&uid='+other+'&role=owner');assert.equal(response.status,200);assert.equal(response.body.initialView.profile.userId,uid);assert.equal(response.body.initialView.accountRole,'none');}finally{onRead=null;}
  onRead=async()=>{accounts.get(uid).disabled=true;};try{assert.equal((await request(target)).status,401);}finally{onRead=null;accounts.get(uid).disabled=false;}
 }
 const value=await request('direct',route+'&uid='+uid,{token:idToken(other)});assert.equal(value.body.initialView.profile.userId,other);
 assert.equal((await db.withUser(uid,c=>c.query('select id from app.inventory_items where user_id=$1',[other]),{readOnly:true})).rowCount,0);
});
test('기존 카드 묶음 크기 제한과 App Check는 직접 API에서도 유지된다',async()=>{
 for(const target of ['hosting','direct'])for(const groups of [[{index:0,cids:Array(26).fill('4007')}],Array.from({length:5},(_,index)=>({index,cids:['4007']}))]){
 const result=await request(target,'/api/v2/catalog/inventory-batches',{method:'POST',body:{groups}});assert.equal(result.status,400);
 }
});
test('인벤토리 읽기 중 멤버십이 회수되면 양쪽 경로 모두 회수된 상태를 반환한다',async()=>{
 for(const target of ['hosting','direct']){
  await admin.query("insert into app.user_memberships(user_id,provider,status,level_name,provider_account_id) values($1,'discord','active','합성 회원','123456789012345678')",[uid]);
  try{assert.equal((await request(target)).body.initialView.isMemberActive,true);
   onRead=()=>admin.query("update app.user_memberships set status='none',level_name=null where user_id=$1",[uid]);
   assert.equal((await request(target)).body.initialView.isMemberActive,false);
  }finally{onRead=null;await admin.query('delete from app.user_memberships where user_id=$1',[uid]);}
 }
});
test('기존 샘플 세션 발급의 분당20회 제한을 늘리지 않는다',async()=>{
 const demo=createServer({config:{mode:'demo',environment:'test',webRoot:'/missing'},database:{close:async()=>{}},repository:{createDemo:async id=>({profile:{userId:id}})}});await listen(demo.server);
 try{for(let i=0;i<21;i++){const r=await fetch('http://127.0.0.1:'+demo.server.address().port+'/api/v2/demo/session',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});assert.equal(r.status,i<20?201:429);await r.arrayBuffer();}}finally{await demo.close();}
});
test('Chromium의 실제 교차 출처 OPTIONS→TLS API→SDK→RLS→화면과 상세 계측이 동작한다',async t=>{
 const f=await fixture({directRead:true,documentServer:html=>{documentHtml=html;},syntheticHttps:true,uid,idToken:idToken(uid),appCheckToken:proof,loginTiming:true,
  browserArgs:['--proxy-server=http://127.0.0.1:'+proxy.address().port,'--proxy-bypass-list=<-loopback>']});
 const failures=[];f.page.on('requestfailed',r=>failures.push(r.failure()?.errorText));
 try{const start=transport.length;await signIn(f);await f.page.waitForFunction(()=>fixture.state().uid==='synthetic-direct-a'&&!fixture.state().pending,null,{timeout:10000});
  assert.equal(await f.page.locator('#applied').textContent(),'1');assert.deepEqual(f.errors,[]);assert(transport.slice(start).some(x=>x.method==='OPTIONS'));
  assert.equal(transport.slice(start).filter(x=>x.method==='GET'&&x.path==='/api/v2/registration').length,1);
  const prepared=transport.slice(start).filter(x=>x.method==='GET'&&x.path==='/api/v2/environment');
  assert.equal(prepared.length,1);assert.equal(prepared[0].hasAuth,false);assert.equal(prepared[0].hasAppCheck,false);
  const timing=await f.page.evaluate(()=>performance.getEntriesByType('resource').filter(x=>x.name.includes('.run.app/api/v2/registration')).map(x=>({detailed:x.responseStart>0,phases:x.serverTiming.map(s=>s.name)})));
  assert.equal(timing.length,1);assert(timing[0].detailed);assert(timing[0].phases.includes('identity'));assert(timing[0].phases.includes('auth_account'));
  const optionsCount=transport.filter(x=>x.method==='OPTIONS').length;
  const initialUrl=await f.page.evaluate(()=>performance.getEntriesByType('resource').find(x=>x.name.includes('.run.app/api/v2/registration')).name);accounts.get(uid).disabled=true;
  try{const status=await f.page.evaluate(async({url,token,proof})=>(await fetch(url,{credentials:'omit',headers:{Authorization:'Bearer '+token,'X-Firebase-AppCheck':proof}})).status,{url:initialUrl,token:idToken(uid),proof});assert.equal(status,401);assert.equal(transport.filter(x=>x.method==='OPTIONS').length,optionsCount);}finally{accounts.get(uid).disabled=false;}
 }catch(error){t.diagnostic(JSON.stringify({transport,failures,state:await f.page.evaluate(()=>fixture.state())}));throw error;}finally{await f.close();}
});
