'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const https=require('node:https'),net=require('node:net'),{generateKeyPairSync,createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process'),{performance}=require('node:perf_hooks');
const {fixture,bootstrap,ready}=require('./fixtures/supabase-login.cjs');
const directHost='ygo-supabase-production-e4pt3uwcya-du.a.run.app',hostingHost='ygo-synapse.web.app';
const baseline=fs.readFileSync(process.env.LOGIN_BASELINE_SOURCE||'/baseline/baseline-supabase.js','utf8');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
const keys=generateKeyPairSync('rsa',{modulusLength:2048}),key=keys.privateKey.export({type:'pkcs8',format:'pem'});
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'synthetic-preconnect-'));let cert;
try{const file=path.join(temp,'key');fs.writeFileSync(file,key,{mode:0o600});const r=spawnSync('openssl',['req','-new','-x509','-key',file,'-subj','/CN='+directHost,'-days','1'],{encoding:'utf8'});assert.equal(r.status,0);cert=r.stdout;}finally{fs.rmSync(temp,{recursive:true,force:true});}
async function run(mode){
 const sockets=new Set(),connections=[],requests=[],profile=fs.mkdtempSync(path.join(os.tmpdir(),'synthetic-preconnect-profile-'));let html,f;
 const tls=https.createServer({key,cert},(req,res)=>{
  const row={method:req.method,path:req.url.split('?')[0],at:performance.now(),auth:req.headers.authorization==='Bearer synthetic-id-token',proof:req.headers['x-firebase-appcheck']==='synthetic-app-check'};requests.push(row);
  const headers={'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':req.headers.origin||'*','Access-Control-Allow-Headers':'authorization,x-firebase-appcheck','Access-Control-Max-Age':'600','Timing-Allow-Origin':req.headers.origin||'*'};
  if(req.method==='OPTIONS'){res.writeHead(204,headers);res.end();return;}
  if(req.url==='/'){res.writeHead(200,{'Content-Type':'text/html'});res.end(html);return;}
  if(row.path==='/favicon.ico'){res.writeHead(204);res.end();return;}
  if(row.path==='/api/v2/environment'){res.writeHead(200,headers);res.end(JSON.stringify({environment:'production',authMode:'firebase',loginReadDirectVersion:1}));return;}
  if(row.path==='/api/v2/registration'){
   assert(row.auth&&row.proof);res.writeHead(200,headers);res.end(JSON.stringify({success:true,registered:true,initialData:bootstrap('synthetic')}));return;
  }
  res.writeHead(404);res.end();
 });
 tls.on('secureConnection',s=>{if(s.servername===directHost){const row=connections.find(r=>r.port===s.remotePort);if(row)row.ready=performance.now();}});
 await listen(tls);
 // TCP accept 후 TLS 교환을 120ms 늦추어 원격 연결 비용을 통제한다. 브라우저 fetch/힌트는 실제 네트워크 스택이다.
 const gateway=net.createServer(socket=>{
  const row={accepted:performance.now(),ready:null};connections.push(row);sockets.add(socket);
  socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));
  const timer=setTimeout(()=>{
   if(socket.destroyed)return;
   const upstream=net.connect(tls.address().port,'127.0.0.1',()=>{row.port=upstream.localPort;socket.pipe(upstream);upstream.pipe(socket);});
   upstream.on('error',()=>socket.destroy());socket.on('close',()=>upstream.destroy());
  },120);socket.on('close',()=>clearTimeout(timer));
 });await listen(gateway);
 const origin='https://'+hostingHost+':'+tls.address().port;
 try{
  f=await fixture({...(mode==='before'?{backendSource:baseline}:{}),pageOrigin:origin,syntheticHttps:true,browserProfile:profile,browserChannel:'chromium',
   browserArgs:['--no-proxy-server','--ignore-certificate-errors','--host-resolver-rules=MAP '+hostingHost+' 127.0.0.1, MAP '+directHost+' 127.0.0.1:'+gateway.address().port],
   documentServer:value=>{html=value;}});
  await sleep(1200);
  assert(connections.some(c=>c.ready),'페이지 초기 사전 연결이 실제 TLS 완료되어야 한다 '+JSON.stringify({connections,requests:requests.map(r=>({path:r.path})),hint:await f.page.locator('#login-api-preconnect').count(),errors:f.errors}));
  // 초기 힌트를 소비한 뒤 원격 연결 종료를 합성한다. 기존 서버/사용자 브라우저에는 영향이 없다.
  for(const socket of sockets)socket.destroy();await sleep(50);
  const oldCount=connections.length;
  await f.page.locator('#google-login-btn').click();const intent=performance.now();
  assert.equal(requests.filter(r=>r.path==='/api/v2/registration').length,0);
  await sleep(250);const preparedBeforeAuth=connections.slice(oldCount).some(c=>c.ready&&c.ready<intent+250);
  await f.page.evaluate(()=>fixture.completePopup());await ready(f);
  const result=await f.page.evaluate(()=>{
   const r=performance.getEntriesByType('resource').find(r=>r.name.includes('.run.app/api/v2/registration'));
   return {postAuthMs:fixture.readyAt-fixture.startedAt,httpMs:r.duration,connectionMs:r.connectEnd-r.connectStart,
    requestWaitMs:r.requestStart-r.fetchStart,protocol:r.nextHopProtocol,snapshot:fixture.lastSnapshot,popups:fixture.popupCalls,proofs:fixture.appCheckForces.length};
  });
  assert.equal(result.popups,1);assert.equal(result.proofs,1);assert.equal(requests.filter(r=>r.path==='/api/v2/registration'&&r.method==='GET').length,1);assert.deepEqual(f.errors,[]);
  const completed=connections.slice(oldCount).filter(c=>c.ready),connectionReadyMs=completed.length?Math.min(...completed.map(c=>c.ready-intent)):null;
  return {mode,postAuthMs:result.postAuthMs,httpMs:result.httpMs,connectionMs:result.connectionMs,requestWaitMs:result.requestWaitMs,
   preparedBeforeAuth,connectionReadyMs,protocol:result.protocol,protectedGets:1,popups:1,proofs:1,hash:createHash('sha256').update(JSON.stringify(result.snapshot)).digest('hex')};
 }finally{
  if(f)await f.close();for(const socket of sockets)socket.destroy();await new Promise(resolve=>gateway.close(resolve));tls.closeAllConnections();await new Promise(resolve=>tls.close(resolve));fs.rmSync(profile,{recursive:true,force:true});
 }
}
(async()=>{
 const records=[];
 for(let round=0;round<7;round++){
  const pair=[];for(const mode of round%2?['after','before']:['before','after']){const row=await run(mode);records.push({...row,round});pair.push(row);}
  assert.equal(pair[0].hash,pair[1].hash);
 }
 const summary=['before','after'].map(mode=>{const rows=records.filter(r=>r.mode===mode);return {mode,samples:rows.length,
  preparedBeforeAuth:rows.filter(r=>r.preparedBeforeAuth).length,connectionReadyMedianMs:median(rows.map(r=>r.connectionReadyMs)),
  postAuthMedianMs:median(rows.map(r=>r.postAuthMs)),httpMedianMs:median(rows.map(r=>r.httpMs)),connectionMedianMs:median(rows.map(r=>r.connectionMs)),requestWaitMedianMs:median(rows.map(r=>r.requestWaitMs))};});
 assert.equal(summary[0].preparedBeforeAuth,0);assert.equal(summary[1].preparedBeforeAuth,7);
 assert(summary[1].requestWaitMedianMs<summary[0].requestWaitMedianMs-60);
 const result={method:'Docker full Chromium (channel=chromium), disposable persistent profile, actual HTTPS/TLS and preconnect, no request interception; isolated loopback only; 120ms TLS transport gate, 250ms synthetic Google popup interval; explicitly close initial API sockets before button click; seven alternating before/after pairs; synthetic account and App Check; HTTP/1.1, no actual DNS/HTTP3/reCAPTCHA/Google/production latency measurement',equal:true,summary,records};
 if(process.env.TEST_ARTIFACT_DIR){fs.mkdirSync(process.env.TEST_ARTIFACT_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.TEST_ARTIFACT_DIR,'preconnect-benchmark.json'),JSON.stringify(result,null,2)+'\n');}
 console.log(JSON.stringify(result));
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
