'use strict';
const https=require('node:https'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {generateKeyPairSync}=require('node:crypto'),{spawnSync}=require('node:child_process'),{performance}=require('node:perf_hooks');
const {fixture,bootstrap}=require('./supabase-login.cjs');
const files={app:'/__/firebase/13.0.0/firebase-app-compat.js',auth:'/__/firebase/13.0.0/firebase-auth-compat.js',check:'/__/firebase/13.0.0/firebase-app-check-compat.js',config:'/__/firebase/init.js'};
function gate(){let release;const promise=new Promise(resolve=>release=resolve);return {promise,release};}
async function nativeSdk(options={}){
 const keys=generateKeyPairSync('rsa',{modulusLength:2048}),key=keys.privateKey.export({type:'pkcs8',format:'pem'});
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'synthetic-sdk-tls-'));let certificate;
 try{const file=path.join(temp,'key');fs.writeFileSync(file,key,{mode:0o600});certificate=spawnSync('openssl',['req','-new','-x509','-key',file,'-subj','/CN=ygo-synapse.web.app','-days','1'],{encoding:'utf8'});if(certificate.status!==0)throw Error('합성 TLS 생성 실패');}finally{fs.rmSync(temp,{recursive:true,force:true});}
 const envGate=gate(),sdkGate=gate(),requests=[],control={environment:{environment:'production',authMode:'firebase'},environmentStatus:200,environmentDelay:0,sdkDelays:{},sdkFailures:new Set(),holdEnvironment:false,holdSdk:false,...options};
 let html,f;
 const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const server=https.createServer({key,cert:certificate.stdout},async(req,res)=>{
  const url=new URL(req.url,'https://synthetic.invalid'),kind=Object.keys(files).find(k=>files[k]===url.pathname);
  const row={path:url.pathname,kind:kind||null,start:performance.now(),hasAuth:!!req.headers.authorization,hasAppCheck:!!req.headers['x-firebase-appcheck']};requests.push(row);
  const send=(status,type,body,cache='no-store')=>{row.status=status;row.end=performance.now();if(res.destroyed)return;res.writeHead(status,{'Content-Type':type,'Cache-Control':cache,Vary:'x-fh-requested-host, accept-encoding'});res.end(body);};
  if(url.pathname==='/')return send(200,'text/html; charset=utf-8',html);
  if(url.pathname==='/favicon.ico')return send(204,'text/plain','');
  if(url.pathname==='/api/v2/environment'){
   if(control.holdEnvironment)await envGate.promise;await sleep(control.environmentDelay);
   return send(control.environmentStatus,'application/json',JSON.stringify(control.environment));
  }
  if(kind){
   if(control.holdSdk)await sdkGate.promise;
   await sleep(control.sdkDelays[kind]||0);
   if(control.sdkFailures.has(kind))return send(503,'text/plain','synthetic SDK failure');
   return send(200,'text/javascript; charset=utf-8','fixture.installSdk('+JSON.stringify(kind)+');',kind==='config'?'max-age=3600':'max-age=31556926');
  }
  if(url.pathname==='/api/v2/registration'){
   if(req.headers.authorization!=='Bearer synthetic-id-token'||req.headers['x-firebase-appcheck']!=='synthetic-app-check')return send(401,'application/json',JSON.stringify({code:'APPCHECK_REQUIRED'}));
   return send(200,'application/json',JSON.stringify({success:true,registered:true,initialData:bootstrap('synthetic')}));
  }
  return send(404,'text/plain','synthetic missing route');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const host=options.host||'ygo-synapse.web.app',origin='https://'+host+':'+server.address().port;
 try{
  f=await fixture({...options,coldSdk:true,restore:options.restore!==false,waitForPreparation:false,navigationWaitUntil:'domcontentloaded',
   pageOrigin:origin,syntheticHttps:true,browserArgs:['--host-resolver-rules=MAP ygo-synapse.web.app 127.0.0.1, MAP ygo-synapse.firebaseapp.com 127.0.0.1'],documentServer:value=>{html=value;}});
 }catch(error){envGate.release();sdkGate.release();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));throw error;}
 return {...f,control,requests,releaseEnvironment:()=>envGate.release(),releaseSdk:()=>sdkGate.release(),async close(){envGate.release();sdkGate.release();await f.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}
async function until(check){const end=Date.now()+5000;while(!check()){if(Date.now()>end)throw Error('합성 SDK 요청 대기 초과');await new Promise(resolve=>setTimeout(resolve,10));}}
module.exports={nativeSdk,files,until};
