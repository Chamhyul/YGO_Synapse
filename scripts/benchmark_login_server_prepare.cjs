'use strict';
const assert=require('node:assert/strict'),https=require('node:https'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {generateKeyPairSync,createHash}=require('node:crypto'),{spawnSync}=require('node:child_process'),{performance}=require('node:perf_hooks');
const {fixture,ready,bootstrap}=require('./fixtures/supabase-login.cjs');
const {createServer}=require('../transition/api/server.cjs');
const directHost='ygo-supabase-production-e4pt3uwcya-du.a.run.app',hostingHost='ygo-synapse.web.app';
const baseline=fs.readFileSync(process.env.LOGIN_BASELINE_SOURCE||'/baseline/baseline-supabase.js','utf8');
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
const keys=generateKeyPairSync('rsa',{modulusLength:2048}),key=keys.privateKey.export({type:'pkcs8',format:'pem'});
const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'synthetic-server-prepare-'));let certificate;
try{const file=path.join(temporary,'key');fs.writeFileSync(file,key,{mode:0o600});const result=spawnSync('openssl',['req','-new','-x509','-key',file,'-subj','/CN='+directHost,'-days','1'],{encoding:'utf8'});assert.equal(result.status,0);certificate=result.stdout;}finally{fs.rmSync(temporary,{recursive:true,force:true});}
async function run(mode,scenario){
 let html,f,cold=false,starting,bootStarted,bootReady;const calls=[],checks={identity:0,proof:0,account:0,inventory:0};
 const view={...bootstrap('synthetic'),hasProfile:true,inventoryState:'active',version:1,rulesVersion:1,complete:true,locale:'ko',itemCount:0,
  summary:{quantity:'0',entries:0,printings:0},catalog:{cards:[],printings:[],sources:[],localizations:[],rarities:[],numbers:[]}};
 const api=createServer({config:{mode:'firebase',environment:'production',webRoot:'/missing'},database:{close:async()=>{}},
  authentication:{verify:async value=>{assert.equal(value,'Bearer synthetic-id-token');checks.identity++;return'synthetic';},
   verifyAppCheck:async value=>{assert.equal(value,'synthetic-app-check');checks.proof++;},
   currentAccount:async uid=>{checks.account++;return{uid,customClaims:{role:'none'}};}},
  repository:{loginView:async()=>{checks.inventory++;await sleep(30);return view;}},
  membershipWriter:{database:{withUser:async(_uid,work)=>work({query:async()=>({rows:[]})})}}});
 const tls=https.createServer({key,cert:certificate},async(req,res)=>{
  const url=new URL(req.url,'https://synthetic.invalid');
  if(req.headers.host.startsWith(hostingHost)){
   if(url.pathname==='/'){res.writeHead(200,{'Content-Type':'text/html'});res.end(html);return;}
   if(url.pathname==='/api/v2/environment')return api.server.emit('request',req,res);
   res.writeHead(204);res.end();return;
  }
  const row={method:req.method,path:url.pathname,at:performance.now(),hasAuth:!!req.headers.authorization,hasProof:!!req.headers['x-firebase-appcheck'],hasCookie:!!req.headers.cookie};calls.push(row);
  // Cloud Run 프록시의 공유 기동 대기를 합성한다. preconnect/TLS만으로는 기동을 시작하지 않는다.
  if(cold){starting||=(async()=>{bootStarted=performance.now();await sleep(scenario.bootMs);cold=false;bootReady=performance.now();})();await starting;}
  if(!res.destroyed)api.server.emit('request',req,res);
 });await new Promise(r=>tls.listen(0,'127.0.0.1',r));
 const origin='https://'+hostingHost+':'+tls.address().port,previousOrigins=process.env.TRANSITION_ALLOWED_ORIGINS;
 process.env.TRANSITION_ALLOWED_ORIGINS=origin;
 try{
  f=await fixture({...(mode==='before'?{backendSource:baseline}:{}),pageOrigin:origin,syntheticHttps:true,browserChannel:'chromium',
   browserArgs:['--no-proxy-server','--ignore-certificate-errors','--host-resolver-rules=MAP '+hostingHost+' 127.0.0.1, MAP '+directHost+' 127.0.0.1:'+tls.address().port],
   documentServer:body=>{html=body;}});
  assert.equal(calls.length,0);cold=scenario.bootMs>0;
  const click=performance.now();await f.page.locator('#google-login-btn').click();
  assert.equal(await f.page.evaluate(()=>fixture.popupCalls),1);assert.equal(checks.inventory,0);
  await sleep(scenario.authMs);const authDone=performance.now();
  await f.page.evaluate(()=>fixture.completePopup());await ready(f);
  const actual=await f.page.evaluate(()=>({postAuthMs:fixture.readyAt-fixture.startedAt,snapshot:fixture.lastSnapshot,
   httpMs:performance.getEntriesByType('resource').find(r=>r.name.includes('.run.app/api/v2/registration')).duration,proofs:fixture.appCheckForces.length}));
  const env=calls.filter(r=>r.method==='GET'&&r.path==='/api/v2/environment'),reads=calls.filter(r=>r.method==='GET'&&r.path==='/api/v2/registration');
  assert.equal(env.length,mode==='before'?0:1);assert.equal(reads.length,1);assert.equal(actual.proofs,1);
  assert.equal(checks.identity,1);assert.equal(checks.proof,1);assert.equal(checks.account,1);assert.equal(checks.inventory,1);
  if(env.length)assert(!env[0].hasAuth&&!env[0].hasProof&&!env[0].hasCookie);assert.deepEqual(f.errors,[]);
  const extraNotices=f.notices.filter(n=>/CORS|Failed to fetch|Uncaught/.test(n));assert.deepEqual(extraNotices,[]);
  return {mode,scenario:scenario.name,bootMs:scenario.bootMs,authMs:scenario.authMs,postAuthMs:actual.postAuthMs,httpMs:actual.httpMs,
   bootStartRelativeClickMs:bootStarted===undefined?null:bootStarted-click,bootReadyRelativeAuthMs:bootReady===undefined?null:bootReady-authDone,
   prepareRequests:env.length,protectedRequests:reads.length,checks,hash:createHash('sha256').update(JSON.stringify(actual.snapshot)).digest('hex')};
 }finally{
  if(f)await f.close();tls.closeAllConnections();await new Promise(r=>tls.close(r));await api.close();
  if(previousOrigins===undefined)delete process.env.TRANSITION_ALLOWED_ORIGINS;else process.env.TRANSITION_ALLOWED_ORIGINS=previousOrigins;
 }
}
(async()=>{
 const records=[],scenarios=[{name:'warm',bootMs:0,authMs:600},{name:'cold_hidden',bootMs:400,authMs:600},{name:'cold_remaining',bootMs:900,authMs:300}];
 for(const scenario of scenarios)for(let round=0;round<7;round++){
  const pair=[];for(const mode of round%2?['after','before']:['before','after']){const row=await run(mode,scenario);records.push({...row,round});pair.push(row);}
  assert.equal(pair[0].hash,pair[1].hash);
 }
 const summary=[];for(const scenario of scenarios)for(const mode of ['before','after']){const rows=records.filter(r=>r.mode===mode&&r.scenario===scenario.name);summary.push({scenario:scenario.name,mode,samples:rows.length,postAuthMedianMs:median(rows.map(r=>r.postAuthMs)),httpMedianMs:median(rows.map(r=>r.httpMs)),prepareRequests:mode==='after'?1:0,protectedRequests:1});}
 const metric=(scenario,mode)=>summary.find(r=>r.scenario===scenario&&r.mode===mode).postAuthMedianMs;
 assert(metric('cold_hidden','after')<metric('cold_hidden','before')-250);assert(metric('cold_remaining','after')<metric('cold_remaining','before')-180);
 assert(metric('cold_remaining','after')>450);assert(Math.abs(metric('warm','after')-metric('warm','before'))<80);
 const result={method:'Docker full Chromium native HTTPS/CORS with actual API routing and injected synthetic authentication/repository. No request interception or external access. After initial page preparation, model idle server shutdown using shared readiness gate: 0/400/900ms startup, 600/600/300ms synthetic Google popup, 30ms inventory read. Seven alternating pairs each scenario. Same result hash, one protected read, fresh identity/App Check/current account verification every login. No actual Cloud Run startup, Google/reCAPTCHA or production latency measurement.',equal:true,summary,records};
 if(process.env.TEST_ARTIFACT_DIR){fs.mkdirSync(process.env.TEST_ARTIFACT_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.TEST_ARTIFACT_DIR,'server-prepare-benchmark.json'),JSON.stringify(result,null,2)+'\n');}
 console.log(JSON.stringify({equal:true,summary}));
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
