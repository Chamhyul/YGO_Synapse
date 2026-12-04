'use strict';
const{test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{chromium}=require('playwright');
const html=fs.readFileSync('scripts/fixtures/app-check-cold-probe.html','utf8');
const appSdk=`window.firebase={initializeApp(_config,name){window.appNames??=[];appNames.push(name);return{name,delete:async()=>{window.deleted=true;}};}};`;
const checkSdk=`firebase.appCheck=app=>{let initialized;return{app,activate(provider,refresh){window.refreshOption=refresh;initialized=new Promise(resolve=>{const script=document.createElement('script');script.src='https://www.google.com/recaptcha/enterprise.js?render=explicit';script.onload=()=>grecaptcha.enterprise.ready(()=>{grecaptcha.enterprise.render();resolve();});document.head.append(script);});},async getToken(force){window.forces??=[];forces.push(force);await initialized;await grecaptcha.enterprise.execute();const r=await fetch('https://content-firebaseappcheck.googleapis.com/v1/projects/PUBLIC/apps/PUBLIC:exchangeRecaptchaEnterpriseToken',{method:'POST'});if(!r.ok)throw{code:'appCheck/initial-throttle',message:'PRIVATE_SECRET'};return{token:(await r.json()).token};}};};firebase.appCheck.ReCaptchaEnterpriseProvider=class{};`;
async function fixture({denied=false}={}){
 const browser=await chromium.launch(),page=await browser.newPage();let exchanges=0,protectedReads=0;
 await page.addInitScript(()=>{window.originalFetch=fetch;sessionStorage.setItem('google-session','PRIVATE_GOOGLE');});
 await page.route('**/*',async r=>{const u=new URL(r.request().url());
 if(u.pathname==='/app-check-cold-probe.html')return r.fulfill({contentType:'text/html',body:html});
 if(u.pathname==='/api/v2/environment')return r.fulfill({json:{environment:'production',authMode:'firebase'}});
 if(u.pathname==='/__/firebase/init.json')return r.fulfill({json:{appId:'PUBLIC'}});
 if(u.pathname.endsWith('firebase-app-compat.js'))return r.fulfill({contentType:'application/javascript',body:appSdk});
 if(u.pathname.endsWith('firebase-app-check-compat.js'))return r.fulfill({contentType:'application/javascript',body:checkSdk});
 if(u.pathname==='/recaptcha/enterprise.js'){await new Promise(res=>setTimeout(res,30));return r.fulfill({contentType:'application/javascript',body:`const queued=[];window.grecaptcha={enterprise:{ready(cb){queued.push(cb);if(queued.length===1){const s=document.createElement('script');s.src='https://www.gstatic.com/recaptcha/releases/test/recaptcha_ko.js';s.onload=()=>queued.splice(0).forEach(fn=>fn());document.head.append(s);}},render(){throw Error('PRIVATE_OLD_RENDER');},execute(){throw Error('PRIVATE_OLD_EXECUTE');}}};`});}
 if(u.hostname==='www.gstatic.com')return r.fulfill({contentType:'application/javascript',body:`Object.assign(grecaptcha.enterprise,{ready:cb=>queueMicrotask(cb),render(){},execute(){return new Promise(resolve=>setTimeout(()=>resolve('PRIVATE_RECAPTCHA'),20));}});grecaptcha.enterprise.execute.original=true;`});
 if(u.hostname==='content-firebaseappcheck.googleapis.com'){exchanges++;await new Promise(res=>setTimeout(res,20));return r.fulfill({status:denied?403:200,json:denied?{}:{token:'PRIVATE_APP_PROOF'}});}
 if(u.pathname==='/api/v2/catalog/registration'){protectedReads++;assert.equal(r.request().headers()['x-firebase-appcheck'],'PRIVATE_APP_PROOF');assert(!r.request().headers().authorization);return r.fulfill({json:{success:true,cards:[]}});}
 return r.abort();});
 await page.goto('https://ygo-synapse.web.app/app-check-cold-probe.html');
 return{page,exchanges:()=>exchanges,reads:()=>protectedReads,close:()=>browser.close()};
}
async function result(f){await f.page.locator('#result[data-done=true]').waitFor();return JSON.parse(await f.page.locator('#result').textContent());}
for(const prepared of [false,true])test('새 앱 인스턴스의 '+(prepared?'모듈 선행 준비':'완전 초기 준비')+'도 발급1회·기존Google세션·보호 헤더를 유지한다',async()=>{
 const f=await fixture();try{if(prepared){await f.page.locator('#prepare').click();await f.page.locator('#start').waitFor({state:'visible'});await f.page.waitForFunction(()=>!document.getElementById('start').disabled);assert.equal(f.exchanges(),0);}
 await f.page.locator('#start').click();const r=await result(f);assert.equal(r.ok,true);assert.equal(r.exchangeCalls,1);assert.equal(r.executeCalls,1);assert.equal(f.exchanges(),1);assert.equal(f.reads(),1);assert.equal(r.protectedStatus,200);assert.equal(r.forceRefresh,false);assert.equal(r.mode,prepared?'prewarmed':'cold');assert(r.spans.some(x=>x.name==='enterprise_execute'));assert(r.spans.some(x=>x.name==='exchange_http'));
 assert(!JSON.stringify(r).includes('PRIVATE'));const state=await f.page.evaluate(()=>({session:sessionStorage.getItem('google-session'),forces,appNames,refreshOption,fetchRestored:fetch===originalFetch,executeRestored:grecaptcha.enterprise.execute.original}));
 assert.equal(state.session,'PRIVATE_GOOGLE');assert.deepEqual(state.forces,[false]);assert.equal(state.appNames.length,1);assert.match(state.appNames[0],/^app-check-cold-/);assert.equal(state.refreshOption,false);assert.equal(state.fetchRestored,true);assert.equal(state.executeRestored,true);
 await f.page.waitForTimeout(40);assert.equal(f.exchanges(),1);
 }finally{await f.close();}
});
test('403 증명 거부는 자동 재발급·보호 없는 읽기 없이 끝나고 민감 오류를 출력하지 않는다',async()=>{const f=await fixture({denied:true});try{await f.page.locator('#start').click();const r=await result(f);assert.equal(r.ok,false);assert.equal(r.failureCode,'appCheck/initial-throttle');assert.equal(f.exchanges(),1);assert.equal(f.reads(),0);assert(!JSON.stringify(r).includes('PRIVATE'));assert.equal(await f.page.locator('#start').isDisabled(),true);}finally{await f.close();}});
