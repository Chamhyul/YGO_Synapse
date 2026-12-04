'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{chromium}=require('playwright');
const html=fs.readFileSync('scripts/fixtures/login-wire-check.html','utf8');
async function fixture({denied=false,signedOut=false}={}){
 const browser=await chromium.launch(),page=await browser.newPage();let checks=0,accounts=0,issued=0;
 const sdk=`const user={uid:'PRIVATE_UID',getIdToken:async()=> 'PRIVATE_ID_TOKEN'};window.firebase={app:()=>({options:{}}),auth:()=>({onAuthStateChanged(fn){queueMicrotask(()=>fn(${signedOut?'null':'user'}));return()=>{};}}),appCheck:()=>({activate(_p,refresh){if(refresh)throw Error('unexpected refresh');},getToken:async force=>{if(force)throw Error('unexpected forced refresh');return{token:'PRIVATE_PROOF'};}})};firebase.appCheck.ReCaptchaEnterpriseProvider=class{};`;
 await page.route('**/*',async r=>{const u=new URL(r.request().url());
  if(u.pathname==='/login-wire-check.html')return r.fulfill({contentType:'text/html',body:html});
  if(u.pathname.includes('firebase-app-compat.js'))return r.fulfill({contentType:'application/javascript',body:sdk});
  if(u.pathname.startsWith('/__/firebase/'))return r.fulfill({contentType:'application/javascript',body:''});
  if(u.pathname==='/api/v2/registration'){accounts++;assert.equal(r.request().headers().authorization,'Bearer PRIVATE_ID_TOKEN');assert.equal(r.request().headers()['x-firebase-appcheck'],'PRIVATE_PROOF');return r.fulfill({json:{registered:true,initialData:{profile:{userId:'PRIVATE_UID'},items:[{cid:'1'},{cid:'2'}]}}});}
  if(u.pathname==='/api/v2/catalog/inventory-batches'){
   checks++;assert(!r.request().headers().authorization);assert.equal(r.request().headers()['x-firebase-appcheck'],'PRIVATE_PROOF');if(denied)return r.fulfill({status:403,json:{}});
   const body=r.request().postDataJSON(),rarities=[{id:'1',labels:{ko:'PRIVATE_LABEL'}}];
   let groups=body.groups.map(({index,cids})=>({index,cards:cids.map(cid=>({cid,name:'PRIVATE_CARD',inventoryOnly:true,localizations:[],rarities,printings:[],variants:[],artworks:[]}))}));
   const shared=body.wireFormat==='shared-rarities-v1';if(shared)groups=groups.map(({index,cards})=>({index,rarities,cards:cards.map(({rarities,...card})=>card)}));
   return r.fulfill({json:{success:true,...(shared?{wireVersion:1}:{}),groups},headers:{'Server-Timing':'api;dur=1.2'}});
  }
  throw Error('unexpected request '+u.pathname);
 });
 await page.goto('https://ygo-synapse.web.app/login-wire-check.html');
 return{page,count:()=>({checks,accounts,issued}),close:()=>browser.close()};
}
for(const options of [{},{denied:true},{signedOut:true}])test('교차 비교는 정상 증명·현재 계정·읽기만 사용하고 결과에 비밀/개인 데이터를 남기지 않는다 '+JSON.stringify(options),async()=>{
 const f=await fixture(options);try{await f.page.locator('#run').click();await f.page.locator('#result[data-done=true]').waitFor();const value=JSON.parse(await f.page.locator('#result').textContent());assert(!JSON.stringify(value).includes('PRIVATE'));
  if(options.signedOut){assert.equal(value.code,'EXISTING_LOGIN_REQUIRED');assert.deepEqual(f.count(),{checks:0,accounts:0,issued:0});}
  else if(options.denied){assert.equal(value.ok,false);assert.equal(f.count().checks,1);}
  else{assert.equal(value.ok,true);assert.equal(value.allEqual,true);assert.equal(value.rows.length,10);assert.equal(f.count().checks,12);assert.equal(f.count().accounts,1);}
 }finally{await f.close();}
});
