'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium}=require('playwright');
const {sharedChromium}=require('./browser-test.cjs');
const app=fs.readFileSync('public/script.js','utf8'),backend=fs.readFileSync(process.env.LOGIN_BACKEND_SOURCE||'public/backend/supabase.js','utf8');
const html=fs.readFileSync('public/index.html','utf8'),claimsSync=fs.readFileSync('public/membership-claims-sync.js','utf8');
const modal=html.slice(html.indexOf('    <div id="auth-modal"'),html.indexOf('    <!-- SNS 인증 이후'));
const settingsLogin=html.match(/<button type="button" id="settings-google-login-btn"[\s\S]*?<\/button>/)[0];
const authHints=html.match(/<template data-unconnected-service="auth-preconnect">[\s\S]*?<\/template>/)[0];
function fn(name){return fnFromSource(name,app);}
function fnFromSource(name,source){const start=source.search(new RegExp(`^(?:async )?function ${name}\\(`,'m'));assert(start>=0,name);const tail=source.slice(start),end=tail.slice(1).search(/\n(?:async )?function /);return end<0?tail:tail.slice(0,end+1);}
function gate(){let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve};}
const bootstrap=uid=>({success:true,profile:{userId:uid,revision:'1',nickname:'합성',createdAt:'2025-01-02T03:04:00Z'},items:[],locations:[],preferences:{},generation:'0',accountRole:'none',membership:{status:'none',type:'none',levelName:'일반'},sourceMembership:null,membershipClaims:{status:'not_required'}});
function syntheticCard(cid){return {cid,name:'합성 카드 '+cid,type:'Monster',properties:['Normal'],localizations:[{locale:'ko',name:'합성 카드 '+cid,text:'합성 설명'}],
 printings:[{id:'p'+cid,pid:'pack',locale:'ko',number:'TEST-'+cid,packName:'합성 팩'}],
 variants:[{id:'v'+cid,printingId:'p'+cid,rarityId:'1',artworkId:'a'+cid}],
 artworks:[{id:'a'+cid,locales:['ko'],sources:[{id:'s'+cid,locale:'ko',ciid:3,imageCiid:3,imageVariant:'base',released:true}]}],
 rarities:[{id:'1',labels:{ko:'울트라'},displayCode:'UR'}]};}
const syntheticItem=cid=>({id:'i'+cid,cid,name:'합성 카드 '+cid,printingId:'p'+cid,variantId:'v'+cid,rarityId:'1',artworkId:'a'+cid,quantity:'3',locationName:'합성 보관함'});
async function fixture(options={},sharedBrowser){
 const launch={args:options.browserArgs||[],channel:options.browserChannel},context={ignoreHTTPSErrors:!!options.syntheticHttps};
 const browser=sharedBrowser || (options.browserProfile ? await chromium.launchPersistentContext(options.browserProfile,{...launch,...context}) : await chromium.launch(launch));
 const page=await browser.newPage(context);
 const calls=[],errors=[],notices=[],hold=gate(),serverPrepareGate=gate();
 const source=options.backendSource||backend,detailGates=new Map();
 const cacheApp=options.cacheSource||app,cacheClass=cacheApp.slice(cacheApp.indexOf('class ClientCache {'),cacheApp.indexOf('\nconst cardCacheInstance'));
 const chosung=app.slice(app.indexOf('const HANGUL_CHOSUNG_LIST'),app.indexOf('// 디바운스',app.indexOf('const HANGUL_CHOSUNG_LIST')));
 const control={registrationStatus:200,registrationCode:null,environmentStatus:200,bootstrapStatus:200,registered:true,...options};
 const pause=ms=>ms ? new Promise(resolve=>setTimeout(resolve,ms)) : Promise.resolve();
 const catalogCard=cid=>{
  const card=syntheticCard(cid);if(!control.modelFixture)return card;
  Object.assign(card,{atk:null,def:null,lv:null,attribute:null,race:null,pendulumScale:null,revision:'1'});
  for(const p of card.printings)Object.assign(p,{cid,numberStatus:'known',reportedCardCount:null});
  for(const art of card.artworks)for(const source of art.sources)Object.assign(source,{cid,groupId:art.id});
  for(const v of card.variants)Object.assign(v,{cid,artworkSourceId:'s'+cid,rarity:'울트라',displayCode:null,sourceCiid:3});
  for(const r of card.rarities)Object.assign(r,{sortOrder:1,displayCodes:{}});
  if(control.multilingual)card.localizations=['ko','ja','ae','cn','en','de','fr','it','es','pt'].map(locale=>({...card.localizations[0],locale,name:locale==='ko'?card.name:card.name+' '+locale}));
  if(control.denseCards)for(let i=0;i<8;i++){
   card.printings.push({...card.printings[0],id:'extra-'+cid+'-'+i,number:'EXTRA-'+cid+'-'+i});
   card.variants.push({...card.variants[0],id:'extra-v-'+cid+'-'+i,printingId:'extra-'+cid+'-'+i});
  }
  return card;
 };
 function fixtureView(data){
  const model=require('../../public/backend/inventory-state.js'),ids=[...new Set(data.items.map(i=>i.cid).filter(Boolean))],cards=ids.map(catalogCard),printingIds=new Set(data.items.map(i=>i.printingId)),rarityIds=new Set(data.items.map(i=>i.rarityId));
  const usage=[];for(const card of cards){const counts=new Map();for(const p of card.printings)if(p.number)counts.set(p.number,(counts.get(p.number)||0)+1);for(const[number,count]of counts)usage.push({cid:card.cid,number,count:String(count)});}
  return {...data,version:1,rulesVersion:1,complete:true,locale:'ko',itemCount:data.items.length,summary:{quantity:String(data.items.reduce((n,i)=>n+BigInt(i.quantity),0n)),entries:data.items.length,printings:new Set(data.items.map(i=>i.printingId).filter(Boolean)).size},catalog:{
   cards:model.pack('cards',cards),printings:model.pack('printings',cards.flatMap(c=>c.printings).filter(p=>printingIds.has(p.id))),
   sources:model.pack('sources',cards.flatMap(c=>c.artworks.flatMap(a=>a.sources))),
   localizations:model.pack('localizations',cards.flatMap(c=>c.localizations.map(l=>({cid:c.cid,...l})))),
   rarities:model.pack('rarities',[...new Map(cards.flatMap(c=>c.rarities).filter(r=>rarityIds.has(r.id)).map(r=>[r.id,r])).values()]),numbers:model.pack('numbers',usage)}};
 }

 async function initialData(){
  if(control.holdBootstrap)await hold.promise;
  await pause(control.bootstrapDelay);
  if(Object.hasOwn(control,'initialData'))return control.initialData;
  const value={...bootstrap(control.bootstrapUid||'synthetic'),...(control.account||{})};
  if(control.inventoryCount)value.items=Array.from({length:control.inventoryCount},(_,i)=>syntheticItem(String(4007+i)));
  if(control.modelFixture){value.hasProfile=true;value.inventoryState='active';value.locations=[{id:'l1',name:'합성 보관함',position:1}];for(const item of value.items)Object.assign(item,{locationId:'l1',artworkSourceId:'s'+item.cid,sourceCiid:3,isActive:true});}
  return value;
 }
 const traffic={active:0,peak:0,rejected:0,batchSizes:[],started:0,completed:[],cancelled:0,groupStarted:0,groupCompleted:0,workActive:0,workPeak:0,bundleSizes:[]};
 async function detail(route,cids,batch,inventoryOnly=false){
  const admitted=traffic.active<(control.maxDetailConcurrency||8);if(!admitted){traffic.rejected++;return route.fulfill({status:429,json:{code:'TOO_MANY_REQUESTS'}});}
  const position=traffic.started++,cancelled=gate();let aborted=false;
  const onFailure=request=>{if(request===route.request()){aborted=true;traffic.cancelled++;cancelled.resolve();}};
  page.on('requestfailed',onFailure);
  traffic.active++;traffic.peak=Math.max(traffic.peak,traffic.active);
  try{
   if(batch)traffic.batchSizes.push(cids.length);
   await pause(control.cardRequestDelay);
   const delay=control.detailDelays?.[position]??control.detailDelay??12;
   const pending=control.holdDetails ? (detailGates.set(position,gate()),detailGates.get(position).promise) : new Promise(resolve=>setTimeout(resolve,delay));
   await Promise.race([pending,cancelled.promise]);
   if(aborted)return;
   const cards=cids.map(cid=>{const card=catalogCard(cid);if(inventoryOnly){card.inventoryOnly=true;card.localizations=card.localizations.map(({text,pendulumText,...entry})=>entry);}return card;});if(control.incompleteBatch || control.incompleteBatchIndex===position)cards.pop();
   await route.fulfill({status:control.detailStatus||200,json:control.detailStatus?{code:'TOO_MANY_REQUESTS'}:batch?{cards}:{card:cards[0]}});
   traffic.completed.push(position);
  }finally{page.off('requestfailed',onFailure);traffic.active--;}
 }
 async function bundle(route,groups){
  if(traffic.active>=(control.maxDetailConcurrency||8)){traffic.rejected++;return route.fulfill({status:429,json:{code:'TOO_MANY_REQUESTS'}});}
  const position=traffic.started++,cancelled=gate();let aborted=false;
  const onFailure=request=>{if(request===route.request()){aborted=true;traffic.cancelled++;cancelled.resolve();}};
  page.on('requestfailed',onFailure);traffic.active++;traffic.peak=Math.max(traffic.peak,traffic.active);traffic.bundleSizes.push(groups.length);
  try{
   await Promise.race([pause(control.cardRequestDelay),cancelled.promise]);
   if(aborted)return;
   const results=[];
   for(const group of groups){
    if(aborted)return;
    const part=traffic.groupStarted++;traffic.workActive++;traffic.workPeak=Math.max(traffic.workPeak,traffic.workActive);
    traffic.batchSizes.push(group.cids.length);
    try{
     const pending=control.holdDetails?(detailGates.set(part,gate()),detailGates.get(part).promise):pause(control.detailDelays?.[part]??control.detailDelay??12);
     await Promise.race([pending,cancelled.promise]);if(aborted)return;
     if(control.detailStatus)return route.fulfill({status:control.detailStatus,json:{code:'TOO_MANY_REQUESTS'}});
     const cards=group.cids.map(cid=>{const card=catalogCard(cid);card.inventoryOnly=true;card.localizations=card.localizations.map(({text,pendulumText,...entry})=>entry);return card;});
     if(control.incompleteBatch || control.incompleteBatchIndex===group.index)cards.pop();
     results.push({index:group.index,cards});traffic.groupCompleted++;
    }finally{traffic.workActive--;}
   }
   if(control.badBundle==='order')results.reverse();
   if(control.badBundle==='missing')results.pop();
   if(control.badBundle==='duplicate')results[results.length-1].index=results[0].index;
   if(control.badBundle==='foreign')results[0].cards[0].cid='2147483647';
   if(control.badBundle==='marker')delete results[0].cards[0].inventoryOnly;
   let response={success:true,groups:results};
   if(route.request().postDataJSON().wireFormat==='shared-rarities-v1'){
    response={success:true,wireVersion:1,groups:results.map(({index,cards})=>({index,rarities:cards[0]?.rarities||[],cards:cards.map(({rarities,...card})=>card)}))};
    if(control.badWire==='version')response.wireVersion=2;
    if(control.badWire==='rarities')delete response.groups[0].rarities;
    if(control.badWire==='mixed')response.groups[0].cards[0].rarities=[];
   }
   await route.fulfill({status:200,json:response});traffic.completed.push(position);
  }finally{page.off('requestfailed',onFailure);traffic.active--;}
 }
 const functions=['showLoading','setServiceLoginPending','getApiAppCheckToken','awaitApiPreparation','toggleAuthModal','signInFromAccountCard','toggleLoginBtn','retryServiceLoginConfirmation','signInWithProvider','clearServiceRegistration','openServiceRegistration','setRegistrationSaving','toggleRegistrationButton','reportAuthFailure','refreshMembershipClaims','followMembershipClaims','getAccountCardElement','renderMembershipSettings','applyMembershipStatus','updateUserInfoCard'].map(fn).join('\n');
 const routeHandler=async route=>{
  const url=new URL(route.request().url());
  if(url.href==='https://apis.google.com/js/api.js'){
   return route.fulfill({contentType:'application/javascript',body:'window.gapi ||= { load() {} };'});
  }
  if(options.popupWindow && url.hostname==='identitytoolkit.googleapis.com'){
   return route.fulfill({json:{},headers:{'Access-Control-Allow-Origin':'*'}});
  }
  if(url.pathname.startsWith('/api/')){
   const headers=route.request().headers();calls.push({origin:url.origin,method:route.request().method(),path:url.pathname,query:url.search,appCheck:headers['x-firebase-appcheck'],authorization:headers.authorization,cookie:headers.cookie});
   if(options.catalogPage && url.pathname==='/api/v2/packs/suggestions')return route.fulfill({json:{names:['합성 팩']}});
   const corsHeaders={'Access-Control-Allow-Origin':options.pageOrigin||'https://ygo-synapse.web.app'};
   if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:{...corsHeaders,'Access-Control-Allow-Methods':'GET,POST,OPTIONS','Access-Control-Allow-Headers':'Authorization,X-Firebase-AppCheck,Content-Type'}});
   if(url.pathname==='/api/v2/environment'){
    if(url.origin===(options.pageOrigin||'https://ygo-synapse.web.app')){
     if(control.holdEnvironment)await serverPrepareGate.promise;
     return route.fulfill({status:control.environmentStatus,json:{environment:'production',authMode:'firebase',...(options.directRead?{loginReadDirectVersion:1}:{}),...options.environment}});
    }
    if(control.holdServerPrepare)await serverPrepareGate.promise;
    if(control.serverPrepareError)return route.abort('failed');
    if(control.serverPrepareRedirect)return route.fulfill({status:302,headers:{...corsHeaders,Location:'https://invalid.example/collect'}});
    return route.fulfill({status:control.serverPrepareStatus||200,headers:corsHeaders,json:control.serverPrepareEnvironment||{environment:'production',authMode:'firebase'}});
   }
   if(url.pathname==='/api/v2/registration'){
    await pause(control.accountRequestDelay);await pause(control.registrationDelay);
    if(control.registrationRedirect)return route.fulfill({status:302,headers:{...corsHeaders,Location:'https://invalid.example/collect'}});
    if(control.registrationStatus!==200)return route.fulfill({status:control.registrationStatus,headers:corsHeaders,json:{code:control.registrationCode||'SERVICE_UNAVAILABLE'}});
    const result={success:true,registered:control.registered,consentVersions:{terms:'synthetic',privacy:'synthetic'}};
    if(control.registered && url.searchParams.get('includeUserData')==='true' && !control.legacyRegistration){
     result.initialData=await initialData();
     if(control.readView && url.searchParams.get('initialView')==='inventory-v1'){
      const view=fixtureView(result.initialData);
      if(control.badView==='version')view.version=2;
      if(control.badView==='missingVersion')delete view.version;
      if(control.badView==='count')view.itemCount++;
      if(control.badView==='foreign')view.profile.userId='foreign';
      if(control.badView==='location')view.items[0].locationId='foreign';
      if(control.badView==='duplicate')view.items[1].id=view.items[0].id;
      if(control.badView==='printing')view.catalog.printings=[];
      if(control.badView==='source')view.catalog.sources=[];
      if(control.badView==='shape')view.catalog.cards[0].pop();
      if(control.badView==='complete')view.complete=false;
      if(control.badView==='summary')view.summary.quantity='999999';
      if(control.badView==='zeroCount')view.catalog.numbers[0][2]='0';
      if(control.badView==='paddedCount')view.catalog.numbers[0][2]='01';
      if(control.badView==='missingNumber')view.catalog.numbers[0][1]+=':other';
      if(control.badView==='numberDuplicate')view.catalog.numbers.push(view.catalog.numbers[0]);
      if(control.badView==='sourceGroup')view.items[0].artworkId='foreign';
      if(control.badView==='variant')view.items[1].variantId=view.items[0].variantId;
      if(control.bootstrapStatus!==200)return route.fulfill({status:control.bootstrapStatus,headers:corsHeaders,json:{code:'SERVICE_UNAVAILABLE'}});
      return route.fulfill({status:200,headers:corsHeaders,json:{success:true,registered:true,consentVersions:result.consentVersions,initialView:view}});
     }

     if(control.inlineCatalog && url.searchParams.get('includeInventoryCatalog')==='true'){
      const ids=[...new Set(result.initialData.items.map(item=>item.cid).filter(Boolean).map(String))].slice(0,100),groups=[];
      for(let offset=0;offset<ids.length;offset+=25){const cards=ids.slice(offset,offset+25).map(cid=>{const card=catalogCard(cid);card.inventoryOnly=true;card.localizations=card.localizations.map(({text,...entry})=>entry);return card;});
       groups.push({index:groups.length,rarities:cards[0]?.rarities||[],cards:cards.map(({rarities,...card})=>card)});}
      result.initialData.inventoryCatalog={version:1,locale:url.searchParams.get('inventoryLocale')||'ko',wireVersion:1,groups};
      if(control.badSeed==='version')result.initialData.inventoryCatalog.version=2;
      if(control.badSeed==='wire')result.initialData.inventoryCatalog.wireVersion=2;
      if(control.badSeed==='foreign')groups[0].cards[0].cid='2147483647';
      if(control.badSeed==='missing')groups[0].cards.pop();
      if(control.badSeed==='order')groups.reverse();
      if(!control.legacyCatalogRows && url.searchParams.get('inventoryCatalogEncoding')==='rows-v1'){const seed=result.initialData.inventoryCatalog;seed.rows=require('../../transition/api/catalog-wire.cjs').encodeCatalogRows(seed.groups);delete seed.groups;
       if(control.badSeed==='rowTag')seed.rows.data[0]=999;
       if(control.badSeed==='rowWidth')seed.rows.data=[0];
       if(control.badSeed==='rowSchema')seed.rows.schemas=[[null]];
      }
     }

     if(control.bootstrapStatus!==200)return route.fulfill({status:control.bootstrapStatus,json:{code:'SERVICE_UNAVAILABLE'}});
    }
    return route.fulfill({status:200,headers:corsHeaders,json:result});
   }
   if(url.pathname==='/api/v2/bootstrap'){
    await pause(control.accountRequestDelay);
    const value=await initialData();
    return route.fulfill({status:control.bootstrapStatus,json:control.bootstrapStatus===200?value:{code:'SERVICE_UNAVAILABLE'}});
   }
   if(url.pathname==='/api/v2/membership'){
    if(control.holdMembership)await hold.promise;
    return route.fulfill({status:control.membershipStatus||200,json:control.membershipStatus?{code:'ACCOUNT_UNAVAILABLE'}:{success:true,...bootstrap('synthetic'),...(control.account||{})}});
   }
   if(url.pathname==='/api/v2/catalog/registration'){
    const body=route.request().postDataJSON();assert.equal(body.includeDetails,true);assert(body.cids.length<=25);assert.equal(headers['x-firebase-appcheck'],'synthetic-app-check');
    return detail(route,body.cids,true,body.inventoryOnly===true);
   }
   if(url.pathname==='/api/v2/catalog/inventory-batches'){
    const body=route.request().postDataJSON();assert(body.groups.length<=4);assert(body.groups.every(group=>group.cids.length<=25));assert.equal(headers['x-firebase-appcheck'],'synthetic-app-check');
    return bundle(route,body.groups);
   }
   if(url.pathname.startsWith('/api/v2/cards/'))return detail(route,[url.pathname.split('/').at(-1)],false);
   throw Error('Unexpected synthetic request '+url.pathname);
  }
  if(url.pathname!=='/')return route.abort();
  await route.fulfill({contentType:'text/html',body:`<!doctype html><meta charset="utf-8">
   ${options.catalogPage?html.match(/<script id="catalog-environment-prepare">[\s\S]*?<\/script>/)[0]+'<input id="card-search">':''}
   ${options.settingsLogin?authHints+'<div id="settings-test" hidden>'+settingsLogin+'</div>':''}
   ${modal}<div id="signup-modal" class="modal" hidden><input id="terms-agree-cb"><input id="privacy-agree-cb"><p id="signup-status"></p><button id="signup-complete-btn"></button></div>
   <div id="home-unauth-content"></div><div id="home-auth-content" hidden></div><div id="loading-overlay" hidden><span id="loading-text"></span></div><output id="applied">0</output><section data-account-card><span data-account="membership"></span><span data-account="nickname"></span><span data-account="joined"></span></section><button id="auth-capsule-btn"><span class="auth-icon"></span></button>
   <script>
   ${claimsSync}
   let authStateRevision=0,pendingRegistrationUser=null,pendingConsentVersions=null,registrationSaving=false,loginInProgress=false,registrationCheckPending=false,pendingServiceAuthUser=null,serviceLoginFailureCode=null,serviceLoginPending=false,isAppConfigured=false;
   const IS_LOCAL_DEV=false,UserStore={user:null,settings:{}},UIStore={currentRegion:'ko'},CardDataStore={masterJSON:{}},${options.realCache?'':'ClientCache={rebuildMasterIndexes(){if(CardDataStore.allCardNames?.length)fixture.indexCalls++;else fixture.emptyIndexCalls++;},registerCid(){}},'}cidMetaMemoryCache=new Map(),catalogCompleteMetadata=new WeakSet();
   ${options.realCache ? `${chosung}\n${fn('normalizeStr')}\nfunction refreshLocalLookups(){}\nlet rarityMappingRaw=[],rarityColMap={},rarityRows=[],rarityReverseMap={},rarityOrderMap={};\n${cacheClass}\nconst cardCacheInstance=new ClientCache();` : 'const cardCacheInstance={setAllKnownNames(){},setAllKnownNumbers(){}};'}
   const AutoLogoutManager={start:()=>true};
   ${options.realCache ? fnFromSource('updateNormalizedNames',cacheApp) : 'function updateNormalizedNames(){}'}function updatePackNamesCache(){}function refreshNoticeReadState(){}function renderLinkedAccounts(){}function syncMembershipHeader(){}function switchToMode(){}
   ${options.realInitialLoading ? fn('checkAndHideInitialLoading') : 'function checkAndHideInitialLoading(){showLoading(false);}'}
   ${options.realCache ? `function scheduleInventoryMigration(){}function loadUserSettings(){}function updateTotals(){}function updateRarityInputs(){}function refreshCurrentSearchResult(){}\n${fn('applyUserData').replace('function applyUserData(', 'function applyRealUserData(')}` : ''}
   function applyUserData(data){${options.realCache?'applyRealUserData(data);':''}fixture.lastSnapshot=data;fixture.readyAt=performance.now();document.getElementById('applied').value=String(+document.getElementById('applied').value+1);showLoading(false);}
   function applyServiceAuthState(user){if(!user){delete UserStore.settings.membership;UserStore.sourceMembership=null;}UserStore.user=user;document.getElementById('home-auth-content').hidden=!user;showLoading(false);}
   function getAppModal(node){return{open(){node.hidden=false;},close(){node.hidden=true;},options:{}};}
   const M={Modal:{getInstance:getAppModal}};
   window.fixture={popupCalls:0,indexCalls:0,emptyIndexCalls:0,appCheckForces:[],appError:${JSON.stringify(options.appError||null)},restore:${!!options.restore},holdAppCheck:${!!options.holdAppCheck}};
   if(${!!options.controlledTimeouts}){fixture.deadlines=[];AbortSignal.timeout=()=>{const controller=new AbortController();fixture.deadlines.push(controller);return controller.signal;};}
   function showToast(message){fixture.notices??=[];fixture.notices.push(message);}
   let uiReady;const serviceUiReady=${options.holdUi?'new Promise(r=>uiReady=r)':'Promise.resolve()'};
   const claimTokenReady=${options.holdClaimToken?'new Promise(resolve=>{fixture.releaseClaimToken=resolve;})':'Promise.resolve()'};
   const user={uid:${JSON.stringify(options.uid||'synthetic')},getIdToken:async force=>{if(fixture.idTokenError)throw{code:fixture.idTokenError};if(force){fixture.forceRefreshes=(fixture.forceRefreshes||0)+1;fixture.tokenVersion='synthetic-claim-version';}return ${JSON.stringify(options.idToken||'synthetic-id-token')};},getIdTokenResult:async()=>{await claimTokenReady;return{claims:{ygoMembership:{version:fixture.tokenVersion}}};}};
   let observer,popupResolve;const checkResolvers=[];
   ${options.popupWindow ? `
   const originalOpen=window.open;
   ${options.popupWindow==='readonly' ? "Object.defineProperty(window,'open',{value:originalOpen,writable:false,configurable:true});" : ''}
   fixture.openRestored=()=>window.open===originalOpen;
   function exercisePopupWindow(){
    const popup=window.open('about:blank','fixture-popup');
    fixture.windowOpened=Boolean(popup);
    if(!popup)throw {code:'auth/popup-blocked'};
    fixture.popupRequests=Promise.all(['accounts:signInWithIdp','accounts:lookup'].map(action=>
     fetch('https://identitytoolkit.googleapis.com/v1/'+action+'?key=PRIVATE').then(response=>response.json())))
     .finally(()=>popup.close());
   }
   ` : ''}
   const auth={currentUser:fixture.restore?user:null,onAuthStateChanged(fn){fixture.observerCalls=(fixture.observerCalls||0)+1;observer=fn;queueMicrotask(()=>fn(auth.currentUser));},signInWithPopup(){fixture.popupCalls++;fixture.popupActivated=navigator.userActivation.isActive;${options.popupWindow?'exercisePopupWindow();':''}return new Promise((resolve,reject)=>{popupResolve=resolve;fixture.cancelPopup=(code='auth/popup-closed-by-user')=>reject({code,message:'PRIVATE'});});},async signOut(){auth.currentUser=null;observer(null);}};
   function getProviderInstance(){return{};}function callApi(...args){return AppBackend.request(...args);}function setInventorySyncStatus(status){UserStore.inventorySyncStatus=status;}
   const check=async force=>{fixture.appCheckForces.push(force);if(${Number(options.appCheckDelay)||0})await new Promise(r=>setTimeout(r,${Number(options.appCheckDelay)||0}));if(fixture.holdAppCheck)await new Promise(r=>checkResolvers.push(r));if(fixture.appError)throw fixture.appError;return{token:${JSON.stringify(options.appCheckToken||'synthetic-app-check')}};};
   fixture.activations=[];fixture.refreshes=[];
   let releaseModule;const moduleReady=${options.holdModule?'new Promise(r=>releaseModule=r)':'Promise.resolve()'};fixture.releaseModule=()=>releaseModule?.();
   const appCheck={async getToken(force){await moduleReady;return check(force);},activate(_provider,refresh){fixture.activations.push(refresh);if(refresh)this.getToken(false).catch(()=>{});},setTokenAutoRefreshEnabled(enabled){fixture.refreshes.push(enabled);}};
   appCheck.onTokenChanged=fn=>{fixture.changed=fn;};
   const defaultFirebaseApp={name:'[DEFAULT]',options:{}};
   const fixtureFirebase={apps:[defaultFirebaseApp],app:()=>defaultFirebaseApp,auth:()=>{fixture.sdkReadyAt??=performance.now();return auth;},appCheck:()=>appCheck},YgoAuthBootstrap={appCheckStarted:${!options.coldAppCheck&&!options.coldSdk}};
   fixtureFirebase.appCheck.ReCaptchaEnterpriseProvider=class{};
   fixture.sdkEvents=[];fixture.installSdk=kind=>{
    fixture.sdkEvents.push({kind,at:performance.now()});
    if(kind==='app')window.firebase={apps:[],app:fixtureFirebase.app};
    else if(kind==='config'){
     if(!window.firebase?.auth||!window.firebase?.appCheck)throw Error('합성 SDK 실행 순서 오류');
     window.firebase.apps.push(defaultFirebaseApp);
    }else{
     if(!window.firebase)throw Error('기본 SDK 없음');
     window.firebase[kind==='check'?'appCheck':kind]=fixtureFirebase[kind==='check'?'appCheck':kind];
    }
   };
   if(${!!options.coldSdk}){
    for(const kind of ${JSON.stringify(options.readySdk||[])})fixture.installSdk(kind);
    if(${!!options.initializedSdk})window.firebase.apps.push(defaultFirebaseApp);
   }else window.firebase=fixtureFirebase;
   window.YgoAuthBootstrap=YgoAuthBootstrap;
   fixture.releaseUi=()=>uiReady();fixture.releaseCheck=()=>{fixture.holdAppCheck=false;checkResolvers.splice(0).forEach(resolve=>resolve());};
   function completePopup(){fixture.startedAt=performance.now();auth.currentUser=user;observer(user);popupResolve({user});}
   fixture.completePopup=()=>fixture.popupRequests ? fixture.popupRequests.then(completePopup) : completePopup();
   fixture.notify=()=>observer(auth.currentUser);fixture.signOut=()=>auth.signOut();fixture.restoreUser=()=>{auth.currentUser=user;observer(user);};
   fixture.switchUser=()=>{auth.currentUser={uid:'other',getIdToken:async()=> 'synthetic-other'};observer(auth.currentUser);};
   fixture.state=()=>({uid:UserStore.user?.uid||null,claims:UserStore.claimsSyncStatus,pending:serviceLoginPending,checking:registrationCheckPending,failed:serviceLoginFailureCode});
   ${functions}
   ${options.loginTiming ? fs.readFileSync('public/login-timing.js','utf8') : ''}
   ${options.inventorySource||fs.readFileSync('public/backend/inventory-state.js','utf8')}
   fixture.sdkStartedAt=performance.now();
   ${options.discordReturnState ? `sessionStorage.setItem('discord_membership_verification',JSON.stringify({uid:user.uid,state:${JSON.stringify(options.discordReturnState)},expiresAt:Date.now()+10000}));` : ''}
   ${source}
   fixture.prepare=()=>AppBackend.initAuth();fixture.prepare().then(()=>{fixture.preparedAt=performance.now();document.body.dataset.prepared='true';});${options.openModal===false?'':'toggleAuthModal();'}
   </script>`});
 };
 async function close(){
  hold.resolve();serverPrepareGate.resolve();control.holdDetails=false;
  for(const gate of detailGates.values())gate.resolve();
  if(sharedBrowser)await page.close();
  else await browser.close();
 }
 try{
  if(options.documentServer){
   await routeHandler({request:()=>({url:()=> (options.pageOrigin||'https://ygo-synapse.web.app')+'/'}),fulfill:async response=>options.documentServer(response.body)});
  }else await page.route('**/*',routeHandler);
  page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>notices.push(m.text()));
  await page.goto((options.pageOrigin||'https://ygo-synapse.web.app')+'/'+(options.query||''),{waitUntil:options.navigationWaitUntil||'load'});
  if(options.waitForPreparation!==false)await page.waitForFunction(()=>document.body.dataset.prepared==='true');
 }catch(error){
  await close();
  throw error;
 }
 return{page,calls,errors,notices,control,traffic,release:hold.resolve,releaseServerPrepare:serverPrepareGate.resolve,
  releaseDetail:index=>detailGates.get(index)?.resolve(),
  releaseDetails:()=>{control.holdDetails=false;for(const gate of detailGates.values())gate.resolve();},
  close};
}
function sharedLoginFixture(){
 const getBrowser=sharedChromium();
 return (options={})=>{
  if(options.browserProfile || options.browserChannel || options.browserArgs?.length)return fixture(options);
  return fixture(options,getBrowser());
 };
}
const requests=(f,path)=>f.calls.filter(c=>c.path==='/api/v2/'+path);
async function signIn(f){await f.page.locator('#google-login-btn').click();await f.page.evaluate(()=>fixture.completePopup());}
async function failed(f){await f.page.waitForFunction(()=>!!fixture.state().failed);assert.equal(await f.page.locator('#loading-overlay').isVisible(),false);assert.equal(await f.page.locator('#service-login-retry-btn').isEnabled(),true);}
async function ready(f){await f.page.waitForFunction(()=>fixture.state().uid==='synthetic'&&!fixture.state().pending);assert.deepEqual(f.errors,[]);assert.equal(await f.page.locator('#loading-overlay').isVisible(),false);assert.equal(await f.page.locator('#auth-modal').isVisible(),false);}

module.exports={fixture,sharedLoginFixture,requests,signIn,failed,ready,bootstrap};
