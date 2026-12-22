'use strict';
// /sdk에 공개 Firebase 13 compat app.js, auth.js 및 변경 전 before.js를 읽기 전용으로 연결한다.
const {chromium}=require('playwright');
const {fixture}=require('./fixtures/supabase-login.cjs');
const fs=require('node:fs'),assert=require('node:assert/strict');
const before=fs.readFileSync('/sdk/before.js','utf8');
async function run(browser,old,settings,delay){
 const f=await fixture({settingsLogin:true,openModal:false,backendSource:old?before:undefined},browser);
 const p=f.page;
 try{
  await p.evaluate(()=>{window.mockFirebase=window.firebase;delete window.firebase;});
  for(const name of ['app','auth'])await p.addScriptTag({path:'/sdk/'+name+'.js'});
  await p.evaluate(async()=>{
   const sdk=window.firebase;
   window.firebase=window.mockFirebase;
   sdk.initializeApp({apiKey:'synthetic',projectId:'synthetic',authDomain:location.hostname});
   const auth=sdk.auth();
   await new Promise(resolve=>auth.onAuthStateChanged(resolve));
   firebase.auth().signInWithPopup=()=>auth.signInWithPopup(new sdk.auth.GoogleAuthProvider());
   const open=window.open;
   window.open=()=>{
    fixture.ms=performance.now()-fixture.click;
    const popup=open('about:blank','_blank','popup');
    fixture.opened=!!popup;
    return popup;
   };
   document.addEventListener('click',()=>fixture.click=performance.now(),true);
  });
  await p.route('https://apis.google.com/js/api.js*',async r=>{
   const callback=new URL(r.request().url()).searchParams.get('onload');
   await new Promise(resolve=>setTimeout(resolve,182));
   await r.fulfill({contentType:'application/javascript',body:`
    window.gapi ||= {load(name,opts){
     setTimeout(()=>{
      gapi.iframes={Iframe:class{},getContext:()=>({
       open:async(config,ready)=>ready({restyle:async()=>{},ping:()=>new Promise(r=>setTimeout(r,503)),register(){},send(){}})
      })};
      opts.callback();
     },3);
    }};
    window[${JSON.stringify(callback)}]?.();
   `});
  });
  await p.evaluate(settings=>settings?document.getElementById('settings-test').hidden=false:toggleAuthModal(),settings);
  if(delay)await p.waitForTimeout(delay);
  assert.equal(await p.evaluate(()=>fixture.ms),undefined);
  await p.locator(settings?'#settings-google-login-btn':'#google-login-btn').click();
  await p.waitForFunction(()=>fixture.opened,null,{timeout:3500});
  assert.deepEqual(f.errors,[]);
  return Math.round(await p.evaluate(()=>fixture.ms));
 }catch(e){console.error(f.errors,f.notices.slice(-3));throw e;}
 finally{await f.close();}
}
(async()=>{
 const browser=await chromium.launch();
 try{
  for(const [settings,delay] of [[true,500],[false,500],[true,0]]){
   const samples=[[],[]];
   for(let i=0;i<Number(process.env.PAIRS||7);i++){
    for(const side of i%2?[1,0]:[0,1])samples[side].push(await run(browser,!side,settings,delay));
   }
   console.log(JSON.stringify({settings,delay,samples,median:samples.map(a=>a.slice().sort((x,y)=>x-y)[Math.floor(a.length/2)])}));
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
