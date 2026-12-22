'use strict';
// /baseline에 변경 전 before.js와 운영 공개 iframe.js, experiments.js, handler.js를 읽기 전용으로 연결한다.
// 외부 통신이 차단된 Docker에서 실행한다. 라우팅 가로채기는 브라우저 HTTP 캐시를 비활성화하므로 사용하지 않는다.
const assert=require('node:assert/strict'),fs=require('node:fs'),https=require('node:https');
const {execFileSync}=require('node:child_process'),{gzipSync}=require('node:zlib');
const {chromium}=require('playwright'),{fixture}=require('./fixtures/supabase-login.cjs');
const host='ygo-synapse.web.app',before=fs.readFileSync('/baseline/before.js','utf8');
const files=['iframe.js','experiments.js','handler.js'];
const assets=new Map(files.map(name=>['/__/auth/'+name,gzipSync(fs.readFileSync('/baseline/'+name))]));
const delay=Number(process.env.DELAY_MS||120),pairs=Number(process.env.PAIRS||7);
const parallel=process.env.PARALLEL==='1';
const median=a=>a.slice().sort((x,y)=>x-y)[Math.floor(a.length/2)];
async function run(context,tls,old,lead){
 let html;
 const requests=[];
 const server=https.createServer(tls,(req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html');return res.end(html);}
  if(req.url==='/api/v2/environment')return res.end(JSON.stringify({environment:'production',authMode:'firebase'}));
  if(assets.has(req.url)){
   assert(!req.headers.authorization && !req.headers['x-firebase-appcheck']);
   const hint=(req.headers['sec-purpose']||req.headers.purpose||'').includes('prefetch');
   requests.push({url:req.url,hint});
   setTimeout(()=>{
    res.writeHead(200,{'Content-Type':'application/javascript','Content-Encoding':'gzip','Cache-Control':'max-age=1800',Vary:'x-fh-requested-host, accept-encoding'});
    res.end(assets.get(req.url));
   },delay);
   return;
  }
  // 실제 공개 파일을 로드하되 Firebase 인증 시작 함수와 계정 요청은 실행하지 않는다.
  if(req.url==='/__/auth/iframe'||req.url==='/__/auth/handler'){
   const frame=req.url.endsWith('/iframe');
   res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});
   return res.end((frame?files.slice(0,1):files.slice(1)).map(n=>'<script src="'+n+'"></script>').join('')+
    '<script>window.onload=()=>'+(frame?'parent':'opener')+'?.postMessage("loaded",location.origin)</script>');
  }
  res.writeHead(404);res.end();
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 let f;
 try{
  f=await fixture({openModal:false,settingsLogin:true,pageOrigin:'https://'+host+':'+server.address().port,
   backendSource:old?before:undefined,documentServer:s=>{html=s;}},context);
  const p=f.page;
  if(lead==='cached'){
   await p.evaluate(()=>Promise.all(['iframe','handler'].map(name=>new Promise(resolve=>{
    const helper=document.createElement('iframe');
    helper.onload=()=>{helper.remove();resolve();};
    helper.src='/__/auth/'+name;
    document.body.append(helper);
   }))));
   assert.equal(requests.length,3);
   requests.length=0;
  }
  await p.evaluate(parallel=>{
   window.gapi={load(){},iframes:{Iframe:class{}}};
   firebase.auth().signInWithPopup=()=>new Promise(()=>{
    const start=performance.now(),frame=document.createElement('iframe');
    let popup,handlerReady=false;
    function receive(event){
     if(event.origin!==location.origin||event.data!=='loaded')return;
     if(event.source===frame.contentWindow){
      fixture.frame=performance.now()-start;
      if(!popup)popup=window.open('/__/auth/handler','_blank','popup');
     }else if(popup && event.source===popup){
      handlerReady=true;
     }
     if(handlerReady && fixture.frame!==undefined){
      fixture.elapsed=performance.now()-start;
      window.removeEventListener('message',receive);popup.close();frame.remove();
     }
    }
    window.addEventListener('message',receive);
    frame.src='/__/auth/iframe';document.body.append(frame);
    if(parallel)popup=window.open('/__/auth/handler','_blank','popup');
   });
   document.getElementById('settings-test').hidden=false;
  },parallel);
  if(lead)await p.waitForTimeout(lead==='cached'?500:lead);
  const prior=requests.length;
  await p.locator('#settings-google-login-btn').click();
  await p.waitForFunction(()=>fixture.elapsed>0,null,{timeout:5000});
  assert.deepEqual(f.errors,[]);
  if(lead==='cached')assert.equal(requests.length,0);
  else {
   assert.deepEqual([...new Set(requests.map(r=>r.url))].sort(),[...assets.keys()].sort());
   assert.equal(requests.length,3);
   if(lead===500 && !old)assert.equal(requests.filter(r=>r.hint).length,3);
  }
  const result=await p.evaluate(()=>[Math.round(fixture.frame),Math.round(fixture.elapsed)]);
  return {frame:result[0],total:result[1],prior,network:requests.length,hints:requests.filter(r=>r.hint).length};
 }finally{await f?.close();server.closeAllConnections();server.close();}
}
(async()=>{
 const key='/tmp/auth-helper.key';
 const cert=execFileSync('openssl',['req','-new','-newkey','rsa:2048','-nodes','-x509','-keyout',key,'-subj','/CN='+host,'-addext','subjectAltName=DNS:'+host,'-days','1'],{stdio:['ignore','pipe','ignore']});
 const tls={key:fs.readFileSync(key),cert};
 const crypto=require('node:crypto');
 const pin=crypto.createHash('sha256').update(crypto.createPublicKey(tls.key).export({type:'spki',format:'der'})).digest('base64');
 const context=await chromium.launchPersistentContext('',{channel:'chromium',args:['--no-proxy-server','--ignore-certificate-errors-spki-list='+pin,'--host-resolver-rules=MAP '+host+' 127.0.0.1']});
 try{
  for(const lead of [500,0,'cached']){
   const groups=[[],[]];
   for(let i=0;i<pairs;i++)for(const side of i%2?[1,0]:[0,1])groups[side].push(await run(context,tls,!side,lead));
   console.log(JSON.stringify({parallel,delay,lead,groups,summary:groups.map(g=>Object.fromEntries(Object.keys(g[0]).map(k=>[k,median(g.map(r=>r[k]))])))}));
  }
 }finally{await context.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
