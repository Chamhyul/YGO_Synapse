/* public의 기본 데이터 연결. 미연결 기능은 기존 구현을 보존하고 API 폴백 없이 안내한다. */
(function (root) {
'use strict';
const portfolioDemo=root.PageRoutes?.demo ?? /^\/demo(?:\/|$)/.test(root.location.pathname);
const directLoginOrigin='https://ygo-supabase-production-e4pt3uwcya-du.a.run.app';
const localPhotoPreview=['localhost','127.0.0.1'].includes(location.hostname) && location.port==='5005';
const localArtworkPreview=location.port==='5005';
const isCatalogNumber=value=>Number.isInteger(value) && value!==0 && value>=-2147483648 && value<=2147483647;
const isCatalogCid=value=>typeof value==='string' && /^-?[1-9]\d{0,9}$/.test(value) && isCatalogNumber(Number(value));
// 첫 검색의 0은 시작 표시다. 다음 페이지부터는 음수 CID도 오름차순으로 진행한다.
const validNextCid=(next,after)=>isCatalogCid(next) && (after==='0'||Number(next)>Number(after));
const client=(()=>{
 function measureLoginStage(name,work,operation='login'){
 const timing=(typeof root==='undefined'?globalThis:root).YgoLoginTiming?.request(operation);
 return timing ? timing.measure(name,work) : work();
}
 const sessionKey='synapse-sql-ui-session';
 const store=root.YgoInventoryState.create();
 const state={token:portfolioDemo?null:sessionStorage.getItem(sessionKey),summaries:new Map(),ready:null,auth:null,pending:new Map()};
 for(const key of ['items','locations','profile','generation','preferences','account','inventoryState','hasProfile'])Object.defineProperty(state,key,{get:()=>store.aliases[key],set:value=>{store.aliases[key]=value;}});
 Object.defineProperty(state,'cards',{get:()=>[...store.root.catalog.cards.values()],set:cards=>{store.root.catalog.cards=new Map(cards.map(card=>[String(card.cid),card]));store.changed();}});
 const putCard=card=>{store.root.catalog.cards.set(String(card.cid),card);store.changed();};
 let inventoryRefresh = 0, refreshedInventory = 0, resetEpoch = 0;
 let membershipRequest;
 const older = (a,b) => BigInt(a) < BigInt(b);
 const locales=['ko','ja','ae','cn','en','de','fr','it','es','pt'];
 const numberCounts = new Map();
 const numberKey = p => p.number && numberCounts.get(p.number) === 1
  ? p.number
  : `${p.number||'번호 없음'} (${p.packName} · ${p.locale})`;
 const printingsByCard=new WeakMap();
 const cardFor=cid=>store.root.catalog.cards.get(String(cid));
 const printingById=(card,id)=>{if(!card)return;let map=printingsByCard.get(card);if(!map){map=new Map(card.printings.map(p=>[p.id,p]));printingsByCard.set(card,map);}return map.get(id);};
 const packNumberKey=p=>`${p.number||'번호 없음'} (${p.packName} · ${p.locale} · ${p.id})`.toUpperCase();
 const matchesNumber=(p,key)=>[numberKey(p),packNumberKey(p)].some(value=>value.toUpperCase()===String(key).toUpperCase());
 const sameCatalogNumber=(left,right)=>left!=null && (root.YgoCardNameAutocomplete
  ? root.YgoCardNameAutocomplete.normalize(left)===root.YgoCardNameAutocomplete.normalize(right)
  : left.toUpperCase()===right.toUpperCase());
 // 보유 내역은 비활성 인쇄도 포함한다. 신규 등록과 검색용 번호만 활성 판본으로 제한한다.
 function searchablePrintings(card){
  if(!card?.inventoryOnly)return card?.printings||[];
  const active=new Set(card.variants.filter(v=>v.isActive!==false).map(v=>v.printingId));
  return card.printings.filter(p=>active.has(p.id));
 }
 function registrationPrintings(card,key){
  const value=String(key||'').trim().toUpperCase();
  return searchablePrintings(card).filter(p=>value && (matchesNumber(p,value) || sameCatalogNumber(p.number,value)));
 }
 function getCardNumberLocale(cid, number) {
  if (!cid || !number) return null;
  const matches = registrationPrintings(cardFor(cid), number);
  const locale = matches[0]?.locale;
  return locale && matches.every(printing => printing.locale === locale) ? locale : null;
 }
 function registrationNumberOptions(card,printings){
  const counts=new Map(),positions=new Map();
  const labels=printings.map(p=>{
   const label=numberKey(p);
   counts.set(label,(counts.get(label)||0)+1);
   return label;
  });
  return printings.map((printing,index)=>{
   const label=labels[index];
   const option={val:`printing:${printing.id}`,matchValue:printing.number || '번호 없음'};
   if(counts.get(label)===1)return {...option,text:label};
   const rarities=[...new Set(card.variants.filter(v=>v.printingId===printing.id).map(v=>root.getLocalizedRarity?.(v.rarityId)).filter(Boolean))];
   const position=(positions.get(label)||0)+1;
   positions.set(label,position);
   return {...option,text:`${label} · 수록 ${position}${rarities.length?` (${rarities.join(', ')})`:''}`};
  });
 }
 const artworkSlots=new WeakMap();
 function slots(card){
  if(!card)return new Map();const locale=UIStore.currentRegion||'ko';let cache=artworkSlots.get(card);if(cache?.locale===locale)return cache.map;
  const result=new Map(),used=new Set();
  for(const art of card.artworks){const preferred=art.sources.find(s=>s.locale===locale);if(preferred&&!used.has(preferred.ciid)){result.set(art.id,preferred.ciid);used.add(preferred.ciid);}}
  for(const art of card.artworks)if(!result.has(art.id)){const requested=art.sources.find(s=>s.locale==='ja')?.ciid||art.sources[0]?.ciid;let n=requested&&!used.has(requested)?requested:1;while(used.has(n))n++;result.set(art.id,n);used.add(n);}
  artworkSlots.set(card,{locale,map:result});return result;
 }
 const artSlot=(card,v)=>String(slots(card).get(v?.artworkId)||1);
 function requireRegistrationOwner(user){
  if(!user || state.firebaseUser!==user || root.firebase.auth().currentUser!==user)throw Error('서비스 계정이 변경되었습니다.');
 }
 let directSearchUnavailable=false, directDetailUnavailable=false;
 async function api(path,body,{includeToken=true,appCheck,signal,registrationOwner,preparedToken,resultStream,listRequest,detailRequest}={}){
  if(portfolioDemo){
   // 데모에서 서버로 보내는 요청은 익명 카탈로그 조회와 App Check를 거친 사진 분석으로 제한한다.
   const endpoint=path.split('?')[0];
   const cardDetail=endpoint.startsWith('cards/') && isCatalogCid(endpoint.slice(6));
   const catalog=body===undefined && (cardDetail || /^(search|packs|packs\/suggestions|packs\/\d+\/cards)$/.test(endpoint))
    || endpoint==='catalog/registration' && body && !body.includeDetails
    || localPhotoPreview && endpoint==='photo/card-names' && Array.isArray(body?.cids);
   const photo=endpoint==='searchCardByImage' && appCheck && Array.isArray(body?.images);
   if(!catalog && !photo){
    if(endpoint==='notices')return {success:true,notices:[]};
    if(!state.demoSession)throw Error('체험 데이터를 준비하고 있습니다.');
    return state.demoSession.request(endpoint,body,state.cards);
   }
   includeToken=false;
  }
  if(registrationOwner)requireRegistrationOwner(registrationOwner);
  // 공개 조회에는 이미 준비된 앱 증명만 보낸다. 로그인과 발급을 기다리지 않는다.
  const publicCatalog=!includeToken && !appCheck && !portfolioDemo && productionHost
   && isPublicCatalogRequest(path.split('?')[0],body);
  if(publicCatalog){
   catalogRequestStarted=true;
   appCheck=readyCatalogAppCheck();
   if(catalogTiming && path.startsWith('search?')){
    const kind=listRequest?'list':path.includes('mode=autocomplete')?'autocomplete':'lookup';
    markCatalogStart(kind,appCheck?'attached':catalogAppCheckPending?'pending':appCheckRequested?'unavailable':'not_started');
   }
  }
  const epoch=store.root.session.epoch;
  const firebaseUser=state.firebaseUser;
  const checkSession=()=>{
   if(!includeToken)return;
   if(epoch!==store.root.session.epoch || firebaseUser!==state.firebaseUser)throw Error('서비스 계정이 변경되었습니다.');
   if(firebaseUser)requireRegistrationOwner(firebaseUser);
  };
  const identity=()=>awaitApiPreparation(firebaseUser.getIdToken(),signal);
  // 초기 로그인 등에서 준비한 증명은 그대로 사용한다. 공개 조회와 데모는 발급하지 않는다.
  const needsCheck=includeToken && !appCheck && (state.auth==='firebase' || state.localInventory)
   && /^(bootstrap|registration|locations|inventory|preferences|profile|membership|inquiries|clearUserData|checkSheet|migrateFromData|migrateFromSheet)(?:[/?]|$)/.test(path);
  let token=registrationOwner ? preparedToken : includeToken && !firebaseUser ? state.token : null;
  if(needsCheck){
   [token,appCheck]=await Promise.all([token ?? (firebaseUser ? identity() : null),getRegistrationAppCheck(signal)]);
  }else if(includeToken && firebaseUser && token==null)token=await identity();
  checkSession();
  const operation=path.startsWith('registration')?'getRegistrationStatus':/^(bootstrap|catalog\/inventory-batches|catalog\/registration)/.test(path)?'getUserData':null;
  const timing=operation && root.YgoLoginTiming?.request(operation);
  const run=(name,work)=>timing?timing.measure(name,work):work();
  const initialLoginRead=body===undefined && includeToken && registrationOwner && path.startsWith('registration?')
   && new URLSearchParams(path.slice(path.indexOf('?')+1)).get('includeUserData')==='true'
   && new URLSearchParams(path.slice(path.indexOf('?')+1)).get('initialView')==='inventory-v1';
  // 환경 확인을 기다리지 않는다. 확인된 운영 주소만 공유하고 로그인 준비 요청은 추가하지 않는다.
  const directAvailable=productionHost && state.auth==='firebase' && state.directLoginRead===true;
  const directSearch=directAvailable && !directSearchUnavailable && publicCatalog
   && (listRequest==='prepare' || listRequest==='load') && body===undefined && path.startsWith('search?');
  const directDetail=detailRequest===true && directAvailable && !directDetailUnavailable
   && publicCatalog && body===undefined && path.startsWith('cards/');
  const direct=(directAvailable && initialLoginRead) || directSearch || directDetail;
  const send=useDirect=>fetch((useDirect?directLoginOrigin:'')+'/api/v2/'+path,{method:body===undefined?'GET':'POST',signal,
   ...(portfolioDemo || (publicCatalog && appCheck)?{credentials:'omit',redirect:'error'}:{}),
   ...(useDirect?{mode:'cors',credentials:'omit',redirect:'error'}:{}),
   headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{Authorization:'Bearer '+token}:{}),...(appCheck?{'X-Firebase-AppCheck':appCheck}:{}),...(resultStream?{Accept:'application/x-ndjson'}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  let res;
  try{res=await run('http',()=>send(direct));}
  catch(error){
   if(!(directSearch || directDetail) || signal?.aborted || error?.name!=='TypeError')throw error;
   // 연결 실패가 난 조회 종류만 이 탭에서 기존 경로로 복귀한다.
   if(directDetail)directDetailUnavailable=true;
   else{
    directSearchUnavailable=true;
    if(listRequest==='prepare')throw error;
   }
   res=await send(false);
  }
  const value=await run('response_json',()=>res.ok && resultStream ? resultStream.read(res) : res.json());
  if(publicCatalog && catalogTiming)reportCatalogTiming(path,Boolean(appCheck),res);
  checkSession();
  if(!res.ok)throw Object.assign(Error(value.message||value.code||'SERVICE_UNAVAILABLE'),{status:res.status,code:value.code});
  if(publicCatalog)lastSearchWarmup=performance.now();
  return value;
 }
 async function packSuggestions(query,signal){
  const {names}=await api('packs/suggestions?'+new URLSearchParams({q:query}),undefined,{includeToken:false,signal});
  return names;
 }
 function fetchPackPage(packId,locale,offset,signal){
  return api('packs/'+encodeURIComponent(packId)+'/cards?'+new URLSearchParams({locale,offset}),undefined,{signal,includeToken:false});
 }
 function applyAccount(value){
  state.account={accountRole:value.accountRole||'none',membership:value.membership||{status:'unknown'},
   sourceMembership:value.sourceMembership||null,membershipClaims:value.membershipClaims,claimsPending:value.claimsPending};
  UserStore.sourceMembership=state.account.sourceMembership;
  UserStore.settings.membership=state.account.membership;
  applyMembershipStatus(state.account.membership);
  const owner=state.firebaseUser;
  root.YgoInquiries?.connect(owner,state.account.accountRole,state.inquiriesEnabled,async message=>{
   requireRegistrationOwner(owner);
   return api(message?'inquiries':'inquiries/status',message?{message}:undefined,{registrationOwner:owner});
  });
 }
 function syncAccountClaims(value,owner){
  const claims=value.membershipClaims;
  if(!claims || claims.status==='not_required'){UserStore.claimsSyncStatus='not_required';return;}
  UserStore.claimsSyncStatus=claims.status==='synced'?'checking':'pending';
  if(claims.status==='synced' && typeof refreshMembershipClaims==='function'){
   const account=state.account;
   Promise.resolve(refreshMembershipClaims(owner,value)).then(ready=>{
    if(owner!==UserStore.user || account!==state.account)return;
    UserStore.claimsSyncStatus=ready?'ready':'pending';
    if(typeof followMembershipClaims==='function')followMembershipClaims(owner);
    if(typeof setInventorySyncStatus==='function')setInventorySyncStatus(UserStore.inventorySyncStatus);
   });
  }else if(typeof followMembershipClaims==='function')followMembershipClaims(owner);
 }
 function prepareMembershipEntry({claimsOnly=false}={}){
  const token=state.token, owner=UserStore.user;
  if(!token || !owner)return;
  if(membershipRequest?.token===token && membershipRequest.owner===owner)return membershipRequest.promise;
  const request={token,owner};
  request.promise=api('membership',undefined,{signal:AbortSignal.timeout(15000)}).then(value=>{
   if(membershipRequest!==request || token!==state.token || owner!==UserStore.user)return;
   applyAccount(value);
   if(!claimsOnly)syncAccountClaims(value,owner);
   return value;
  },error=>{
   if(membershipRequest!==request || token!==state.token || owner!==UserStore.user)return;
   applyAccount({membership:{status:'unknown'}});
   UserStore.claimsSyncStatus='error';
   if(claimsOnly)throw error;
   if(typeof showToast==='function')showToast('멤버십과 계정 권한을 확인하지 못했습니다. 다시 확인해 주세요.','toast-warn', 'errors.claims');
  }).finally(()=>{
   if(membershipRequest===request)membershipRequest=null;
  });
  membershipRequest=request;
  return request.promise;
 }
 const unmatchedRarityPrefix='unmatched-rarity:';
 function row(item){
  const card=cardFor(item.cid),p=printingById(card,item.printingId),raw=item.importDetails;
  const rarity=item.rarityId!=null ? String(item.rarityId)
   : unmatchedRarityPrefix+(raw?.rarity || item.rarity || '미확인');
  return [raw?.name||item.name,raw?.number||(p?numberKey(p):item.number||'미확인 수록'),rarity,Number(item.quantity),item.locationName,
   raw?.illustration||(item.artworkId?artSlot(card,{artworkId:item.artworkId}):'미확정'),item.cid||'',item.id,item.printingId,item.variantId,item.locationId];
 }
 function snapshot(){
  const region=UIStore.currentRegion||'ko';
  return store.cached(region,()=>buildSnapshot(store.inventoryView(region,buildInventoryView)));
 }
 function inventoryRarityLabel(key){
  if(typeof key!=='string')return;
  if(key.startsWith(unmatchedRarityPrefix))return key.slice(unmatchedRarityPrefix.length);
  return snapshot().inventoryDisplaySummary.rarityLabels.get(key);
 }
 // 화면에 보여 줄 이름만 선택한다. 필터 키와 CSV, 사용자가 가져온 원문은 유지한다.
 function inventoryCardLabel(fields){
  if(!fields[6] || state.items.get(fields[7])?.importDetails?.name)return fields[0];
  const region=UIStore.currentRegion||'ko';
  const entries=cardFor(fields[6])?.localizations;
  return entries?.find(entry=>entry.locale===region)?.name ||
   (region==='ae' && entries?.find(entry=>entry.locale==='en')?.name) ||
   (portfolioDemo && state.demoSession?.label?.(fields[0])) || fields[0];
 }
 function inventoryCsvEntry(itemId){
  const item=state.items.get(itemId);
  if(!item)return;
  if(item.variantId==null)return {catalogRef:'v1:unmatched'};
  const card=cardFor(item.cid), printing=printingById(card,item.printingId);
  const number=printing ? printing.number : item.catalogNumber===undefined ? item.number : item.catalogNumber;
  const name=card?.localizations?.find(entry=>entry.locale===UIStore.currentRegion)?.name
   || card?.localizations?.find(entry=>entry.locale===item.locale)?.name || item.name;
  const ids=[item.variantId,item.cid,item.printingId,item.artworkSourceId,item.rarityId];
  const validIds=ids.every((id,index)=>index===1?isCatalogCid(String(id)):/^[1-9]\d{0,17}$/.test(id));
  const catalogRef=validIds && isCatalogNumber(item.sourceCiid) ? `v1:${ids.join(':')}` : undefined;
  return {name,number:number||'번호 없음',illustration:item.sourceCiid, catalogRef};
 }
 function inventoryPrintingLabel(card,printingId){
  const printing=printingById(card,printingId);
  return printing ? numberKey(printing) : undefined;
 }
 function managementInventory(entries){
  const groupsByIdentity=new Map();
  for(const [item,fields] of entries){
   const card=cardFor(item.cid), printing=printingById(card,item.printingId);
   const base=String(printing ? printing.number || '번호 없음' : fields[1]).trim().toUpperCase();
   const key=item.printingId!=null?'printing:'+item.printingId:'item:'+item.id;
   const rank=printing ? 2 : item.importDetails ? 0 : 1;
   if(!groupsByIdentity.has(key))groupsByIdentity.set(key,{rows:[],rank:-1});
   const group=groupsByIdentity.get(key);
   if(rank>group.rank)Object.assign(group,{base,rank,label:printing ? [printing.packName,printing.locale?.toUpperCase()].filter(Boolean).join(' · ') : fields[0]});
   const variant=item.sourceCiid==null && item.variantId!=null ? card?.variants.find(entry=>entry.id===item.variantId) : null;
   const sources=card?.artworks.find(art=>art.id===(item.artworkId ?? variant?.artworkId))?.sources;
   const sourceId=item.artworkSourceId ?? variant?.artworkSourceId;
   const source=sources?.find(art=>art.id===sourceId) ?? sources?.find(art=>art.locale===printing?.locale);
   const illustration=item.variantId!=null ? String(item.sourceCiid ?? variant?.sourceCiid ?? source?.ciid ?? fields[5]) : fields[5];
   const choice=fields.slice();
   choice[5]=illustration;
   group.rows.push(choice);
  }
  const byNumber=new Map();
  for(const [key,group] of groupsByIdentity){
   if(!byNumber.has(group.base))byNumber.set(group.base,[]);
   byNumber.get(group.base).push([key,group]);
  }
  const cards=[],numbersByName=new Map(),numberBaseByLabel=new Map(),usedNumbers=new Set();
  for(const [base,groups] of byNumber){
   for(const [,group] of groups.sort(([a],[b])=>a.localeCompare(b,undefined,{numeric:true}))){
    const label=groups.length===1 ? base : `${base} (${group.label || '수록'})`;
    let number=label, copy=1;
    while(usedNumbers.has(number.toUpperCase()) || (number!==base && byNumber.has(number.toUpperCase())))number=`${label} · ${++copy}`;
    usedNumbers.add(number.toUpperCase());
    numberBaseByLabel.set(number.toUpperCase(),base);
    for(const fields of group.rows){
     fields[1]=number;
     cards.push(Object.freeze(fields));
     if(!numbersByName.has(fields[0]))numbersByName.set(fields[0],new Set());
     numbersByName.get(fields[0]).add(number.toUpperCase());
    }
   }
  }
  return {cards:Object.freeze(cards),numbers:[...usedNumbers].sort(),numbersByName,numberBaseByLabel};
 }
 function buildSnapshot(view=buildInventoryView()){
  return {success:true,...state.account,nickname:state.profile?.nickname||state.profile?.userId||'',createdAt:state.profile?.createdAt||null,
   ...view,settings:{...state.preferences,nickname:state.profile?.nickname||state.profile?.userId||'',membership:state.account?.membership||{status:'unknown'}}};
 }
 function buildInventoryView(){
  const allCards=[],managementEntries=[],displayLocations=new Map(),kindKeys=new Set(),rarities={},rarityLabels=new Map();let amount=0;
  for(const item of state.items.values()){
   const fields=row(item);allCards.push(Object.freeze(fields));amount+=fields[3];
   if(item.rarityId!=null && item.rarity)rarityLabels.set(fields[2],item.rarity);
   if(fields[3]>0){
    const loc=String(fields[4]).trim(),rarity=String(fields[2]).trim();
    const kind=item.printingId!=null ? 'printing:'+item.printingId : JSON.stringify([String(fields[0]).trim(),String(fields[1]).trim().toUpperCase()]);
    kindKeys.add(kind);
    managementEntries.push([item,fields]);
    if(loc){if(!displayLocations.has(loc))displayLocations.set(loc,new Set());displayLocations.get(loc).add(kind);}
    if(rarity)rarities[rarity]=(rarities[rarity]||0)+fields[3];
   }
  }
  return {allCards:Object.freeze(allCards),amount,locations:Object.fromEntries(state.locations.map(l=>[l.name,[]])),rarities:{},
   inventoryDisplaySummary:{version:1,amount,kindCount:kindKeys.size,locations:Object.fromEntries([...displayLocations].map(([name,kinds])=>[name,[...kinds]])),rarities,rarityLabels},
   managementInventory:managementInventory(managementEntries)};
 }
 function receive(value){
  store.commit({...value,account:value.membership?{accountRole:value.accountRole,membership:value.membership,sourceMembership:value.sourceMembership,membershipClaims:value.membershipClaims,claimsPending:value.claimsPending}:state.account});
 }

 function delta(value){
  if(!state.profile || !older(state.profile.revision,value.revision))return;
  if(BigInt(value.revision)>BigInt(state.profile.revision)+1n)inventoryRefresh++;
  for(const id of value.deleted||[])state.items.delete(id);
  for(const item of value.changed||[])state.items.set(item.id,item);
  state.profile.revision=value.revision;
 }
 function applyImportDelta({ inventoryDelta:change, importedItems }){
  if(!change || (change.version!==undefined && change.version!==2) || !state.profile || state.pending.size || refreshedInventory!==inventoryRefresh
    || change.fromRevision!==state.profile.revision || change.revision!==String(BigInt(change.fromRevision)+1n)
    || !Array.isArray(importedItems) || !Array.isArray(change.items) || !Array.isArray(change.locations)
    || importedItems.length!==change.items.length)return false;
  const locations=new Map(state.locations.map(location=>[location.id,location]));
  for(const location of change.locations)locations.set(location.id,location);
  if(change.items.some(item=>!locations.has(item.locationId)))return false;
  const imported=change.items.map((item,index)=>{
   const original=importedItems[index];
   const previous=state.items.get(item.id);
   if(change.version===2){
    if(!item.importDetails || (item.variantId!=null && (!item.rarityId || !item.artworkId || !item.artworkSourceId)))return null;
    return {...item,locationName:locations.get(item.locationId).name};
   }
   const sameItem=previous?.variantId===item.variantId ? previous : undefined;
   const card=cardFor(original.cid);
   const cached=card?.variants?.find(variant=>variant.id===item.variantId);
   const artworkId=item.artworkId ?? sameItem?.artworkId ?? cached?.artworkId;
   const artworkSourceId=item.artworkSourceId ?? sameItem?.artworkSourceId ?? cached?.artworkSourceId;
   const rarityId=item.rarityId ?? sameItem?.rarityId ?? cached?.rarityId;
   // 구형 서버는 보유 변형 메타데이터를 생략한다. 정확한 그림·레어도를 복원할 수 없으면 전체를 조회한다.
   if(item.variantId!=null && (rarityId==null || artworkId==null || artworkSourceId==null))return null;
   const printing=printingById(card,item.printingId);
   return {...sameItem,...item,rarityId,artworkId,artworkSourceId,
    sourceCiid:item.sourceCiid ?? sameItem?.sourceCiid ?? cached?.sourceCiid,
    rarity:item.rarity ?? sameItem?.rarity ?? cached?.rarity,
    catalogNumber:printing?.number ?? sameItem?.catalogNumber,
    cid:original.cid,locationName:locations.get(item.locationId).name,
    importDetails:sameItem?.importDetails ?? {
     name:item.name??original.name,number:original.cardNo,rarity:original.rarity,illustration:original.illustration,
    },
   };
  });
  if(imported.some(item=>item===null))return false;
  for(const item of imported)state.items.set(item.id,item);
  state.locations=[...locations.values()].sort((a,b)=>a.position-b.position);
  state.profile.revision=change.revision;
  return true;
 }
 async function inventorySnapshot(){
  const token=state.token;
  while(token && token===state.token && refreshedInventory!==inventoryRefresh){
   const version=inventoryRefresh;
   const value=await api('bootstrap');
   if(token!==state.token)break;
   if(version!==inventoryRefresh || older(value.profile.revision,state.profile.revision))continue;
   receive(value);
   refreshedInventory=version;
  }
  return snapshot();
 }
 function metadata(card){
  const attributes=['DARK','LIGHT','EARTH','WATER','FIRE','WIND','DIVINE'];
  const races=['Dragon','Zombie','Fiend','Pyro','Sea Serpent','Rock','Machine','Fish','Dinosaur','Insect','Beast','Beast-Warrior','Plant','Aqua','Warrior','Winged Beast','Fairy','Spellcaster','Thunder','Reptile','Creator God','Divine-Beast','Psychic','Wyrm','Cyberse','Illusion'];
  const properties=['Normal','Effect','Ritual','Fusion','Synchro','Xyz','Pendulum','Spirit','Toon','Tuner','Union','Gemini','Flip','Link','Special Summon','Normal Spell','Continuous Spell','Quick-Play Spell','Field Spell','Equip Spell','Ritual Spell','Normal Trap','Continuous Trap','Counter Trap'];
  const info={10:card.type==='Spell'?1:card.type==='Trap'?2:0,11:(card.properties||[]).map(p=>properties.indexOf(p)).filter(i=>i>=0),12:card.lv,13:attributes.indexOf(card.attribute),14:races.indexOf(card.race),15:card.atk,16:card.def,17:card.pendulumScale};
  const cardLocales=[];
  for(const localized of card.localizations||[]){
   const index=locales.indexOf(localized.locale);
   if(index>=0 && !Object.hasOwn(info,index))info[index]=[localized.name,[],[],localized.text||'',localized.pendulumText||''];
  }
  for(let i=0;i<locales.length;i++){
   if(!Object.hasOwn(info,i))continue;
   const locale=locales[i];
   cardLocales.push(locale);
   for(const art of card.artworks||[])if(art.locales.includes(locale))info[i][1].push(slots(card).get(art.id));
  }
  const linkLocale=cardLocales.includes(UIStore.currentRegion)?UIStore.currentRegion:cardLocales[0]||UIStore.currentRegion||'ko';
  return {success:true,cid:card.cid,name:card.name,info,isFull:card.inventoryOnly!==true,cachedAt:Date.now(),linkData:{id:card.cid,locale:linkLocale,locales:cardLocales},sqlArtworks:card.artworks};
 }
 function searchResult(card,key,matchedNumber,printingId){
  if(!card)return {success:false,isError:true,code:'CARD_NOT_FOUND',name:'카드 확인하세요',message:'카탈로그에서 카드를 찾을 수 없습니다.'};
  if(matchedNumber){
   const exact=card.printings.filter(p=>p.number===matchedNumber&&card.variants.some(v=>v.printingId===p.id&&v.isActive!==false));
   if(exact.length===1)printingId=exact[0].id;
  }
  const matching=printingId ? [printingById(card,printingId)] : key ? registrationPrintings(card,key) : null;
  const printings=card.printings.filter(p=>card.variants.some(v=>v.printingId===p.id)&&(matching ? matching.includes(p) : p.locale===UIStore.currentRegion)),variants=card.variants.filter(v=>printings.some(p=>p.id===v.printingId));
  const number=p=>(key && packNumberKey(p)===String(key).toUpperCase()) ? packNumberKey(p) : numberKey(p);
  const numberOptions=registrationNumberOptions(card,matching?card.printings.filter(p=>card.variants.some(v=>v.printingId===p.id)):printings);
  return {...metadata(card),numbers:printings.map(number),numberOptions,printingId:printings.length===1?printings[0].id:null,illustrations:[...new Set(variants.map(v=>artSlot(card,v)))],rarities:['레어도',...new Set(variants.map(v=>v.rarityId))],raritiesByNo:Object.fromEntries(printings.map(p=>[number(p),['레어도',...new Set(variants.filter(v=>v.printingId===p.id).map(v=>v.rarityId))]]))};
 }
 function registrationOptions(cid,number,printingId){
  const card=cardFor(cid);
  if(!card || card.projectionOnly || card.inventoryOnly)return;
  const candidates=printingId==null?registrationPrintings(card,number):[printingById(card,printingId)];
  const printing=candidates.length===1?candidates[0]:null;
  const variants=printing?card.variants.filter(v=>v.printingId===printing.id):[];
  const illustrationArtworks=Object.fromEntries(variants.map(v=>[artSlot(card,v),v.artworkId]));
  return {printingId:printing?.id ?? null,illustrationArtworks,illustrations:Object.keys(illustrationArtworks),
   rarities:['레어도',...new Set(variants.map(v=>v.rarityId))]};
 }
 function indexSearchTerms(cards=state.cards,numbersByCard){
  const summaries = [...state.summaries.values()];
  const names=new Set();
  for(const source of [summaries,cards])for(const card of source)for(const entry of card.localizations||[])names.add(entry.name);
  CardDataStore.allCardNames=[...names];
  const numbers=new Set(summaries.flatMap(card=>card.matchedNumbers||[]));
  for(const card of cards){
   const keys=searchablePrintings(card).map(numberKey);
   numbersByCard?.push(keys);
   for(const key of keys)numbers.add(key);
  }
  CardDataStore.allCardNumbers=[...numbers];
  updateNormalizedNames();
  cardCacheInstance.setAllKnownNumbers?.(CardDataStore.allCardNumbers);
 }
 function index(){
  store.changed();
  const cards=state.cards,numbersByCard=[];
  numberCounts.clear();
  for (const card of cards) {
   for (const {number,count} of card.projectionOnly?card.numberUsage:card.printings) {
    if (number) numberCounts.set(number, (numberCounts.get(number) || 0) + (card.projectionOnly?Number(count):1));
   }
  }
  measureLoginStage('catalog_names',()=>indexSearchTerms(cards,numbersByCard),'getUserData');
  measureLoginStage('catalog_packs',()=>{
  CardDataStore.masterJSON.pack=Object.fromEntries(cards.flatMap(c=>c.printings.map(p=>[`${p.pid}_${p.locale}`,{name:p.packName,totalCards:p.reportedCardCount||1}])));
  },'getUserData');
  measureLoginStage('catalog_rarities',()=>{
  CardDataStore.masterJSON.rarity=[['display',...locales],...[...cards.reduce((map,c)=>{for(const r of c.rarities||[])if(!map.has(r.id))map.set(r.id,r);return map;},new Map()).values()].map(r=>[r.id,...locales.map(locale=>r.labels[locale]||r.labels.en||r.labels.ja||Object.values(r.labels)[0]||r.displayCode||'미확인')])];
  },'getUserData');
  measureLoginStage('catalog_metadata',()=>{
  updatePackNamesCache();
  ClientCache.rebuildMasterIndexes();
  isAppConfigured=true;
  for(let i=0;i<cards.length;i++){
   const card=cards[i];
   ClientCache.registerCid(card.cid,[card.name,...(card.localizations||[]).map(l=>l.name)],numbersByCard[i]);
   cidMetaMemoryCache.set(card.cid,metadata(card));
  }
  },'getUserData');
 }
 const cardRequests=new Map();
 const suggestionDetails = new Map();
 const detailReads = new Map();
 const detailKey=(cid,locale)=>JSON.stringify([String(cid),locale]);
 // 추천과 실제 선택은 HTTP만 공유한다. 마지막 소비자가 취소할 때만 전송을 중단한다.
 function readDetail(cid,locale,signal,detailRequest=false){
  signal?.throwIfAborted();
  const key=detailKey(cid,locale);
  let read=detailReads.get(key);
  if(!read){
   const controller=new AbortController();
   read={controller,consumers:0};
   read.promise=api('cards/'+encodeURIComponent(cid)+'?locale='+locale,undefined,{includeToken:false,signal:controller.signal,detailRequest})
    .then(value=>value.card).finally(()=>{
     if(detailReads.get(key)===read)detailReads.delete(key);
    });
   detailReads.set(key,read);
  }
  read.consumers++;
  if(!signal)return read.promise;
  return new Promise((resolve,reject)=>{
   const abort=()=>{
    if(--read.consumers===0 && detailReads.get(key)===read){
     detailReads.delete(key);
     read.controller.abort();
    }
    reject(signal.reason);
   };
   signal.addEventListener('abort',abort,{once:true});
   read.promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
 }
 async function ensureCard(cid,{detailRequest=false}={}){
  const cached=cardFor(cid);if(cached&&!cached.inventoryOnly)return cached;
  const locale = UIStore.currentRegion || 'ko';
  const key=detailKey(cid,locale);
  if(cardRequests.has(key))return cardRequests.get(key);
  const prepared=readSuggestionCache(suggestionDetails,key);
  const shared=detailReads.has(key);
  const pending=prepared ? Promise.resolve(prepared) : readDetail(cid,locale,undefined,detailRequest);
  cardRequests.set(key,pending.catch(error=>{
   // 사전 조회의 일시 오류만 기존처럼 실제 선택에서 한 번 복구한다.
   if(!shared || (error.status && error.status<500))throw error;
   return readDetail(cid,locale);
  }).then(card=>{
   if(locale!==(UIStore.currentRegion||'ko'))return card;
   const cached=cardFor(cid);
   if(cached&&!cached.inventoryOnly)return cached;
   putCard(card);index();return card;
  }).finally(()=>cardRequests.delete(key)));
  return cardRequests.get(key);
 }
 function decodeCatalogRows(value){
  const invalid=()=>{throw Error('카드 정보를 확인하지 못했습니다.');};
  if(value?.format!=='schema-rows-v1'||!Array.isArray(value.schemas)||value.schemas.length>256)invalid();
  for(const keys of value.schemas)if(!Array.isArray(keys)||keys.length>64||new Set(keys).size!==keys.length||keys.some(key=>typeof key!=='string'||key.length>128))invalid();
  let nodes=0;
  const visit=(row,depth=0)=>{
   if(++nodes>2000000||depth>32)invalid();
   if(!Array.isArray(row)){if(row!==null&&typeof row==='object')invalid();return row;}
   const tag=row[0];
   if(tag===-1){const result=new Array(row.length-1);for(let i=1;i<row.length;i++)result[i-1]=visit(row[i],depth+1);return result;}
   if(!Number.isInteger(tag)||tag<0||tag>=value.schemas.length||row.length-1!==value.schemas[tag].length)invalid();
   const result={};for(let i=0;i<value.schemas[tag].length;i++){
    const key=value.schemas[tag][i],entry=visit(row[i+1],depth+1);
    if(key==='__proto__')Object.defineProperty(result,key,{value:entry,enumerable:true,writable:true,configurable:true});
    else result[key]=entry;
   }
   return result;
  };
  return visit(value.data);
 }
 async function loadInventoryCards(items,current,signal,inventoryOnly=false,combined=false,sharedRarities=false,catalogSeed){
  const allIds=[...new Set(items.map(item=>item.cid).filter(Boolean).map(String))];
  const controller=new AbortController();
  const cancel=()=>controller.abort(signal.reason);
  let next=0,failure;
  const requireCurrent=()=>{
   if(!current())throw Error('서비스 계정이 변경되었습니다.');
   controller.signal.throwIfAborted();
  };
  const validCards=(cards,cids)=>Array.isArray(cards) && cards.length===cids.length
   && new Set(cards.map(card=>card?.cid)).size===cids.length
   && cards.every(card=>card && (!inventoryOnly || card.inventoryOnly===true) && cids.includes(card.cid)
    && ['printings','variants','artworks','localizations','rarities'].every(key=>Array.isArray(card[key])));
  const decode=(value,groups,useCombined,useShared)=>{
    let received=useCombined?value.groups:[{index:groups[0].index,cards:value.cards}];
    if(useCombined && useShared){
     if(value.wireVersion!==1 || !Array.isArray(received))throw Error('카드 정보를 확인하지 못했습니다.');
     received=received.map(group=>{
      if(!group || !Array.isArray(group.rarities) || !Array.isArray(group.cards)
       || group.cards.some(card=>!card || Object.hasOwn(card,'rarities')))throw Error('카드 정보를 확인하지 못했습니다.');
      return {index:group.index,cards:group.cards.map(card=>{
       const {printings,variants,artworks,...fields}=card;
       return {...fields,rarities:group.rarities,printings,variants,artworks};
      })};
     });
    }
    if((useCombined && value.success!==true) || !Array.isArray(received) || received.length!==groups.length
      || received.some((group,index)=>group?.index!==groups[index].index || !validCards(group.cards,groups[index].cids)))throw Error('카드 정보를 확인하지 못했습니다.');
    return received;
  };
  let seedCards=[];
  if(catalogSeed!==undefined){
   requireCurrent();
   if(catalogSeed?.version!==1)throw Error('카드 정보를 확인하지 못했습니다.');
   if(Object.hasOwn(catalogSeed,'rows')){
    if(Object.hasOwn(catalogSeed,'groups'))throw Error('카드 정보를 확인하지 못했습니다.');
    catalogSeed={...catalogSeed,groups:decodeCatalogRows(catalogSeed.rows)};
   }
   const firstIds=allIds.slice(0,100),groups=[];
   for(let offset=0;offset<firstIds.length;offset+=25)groups.push({index:groups.length,cids:firstIds.slice(offset,offset+25)});
   const decoded=decode({success:true,...catalogSeed},groups,true,true);
   // 이미 준비된 공개 카드 캐시는 기존 조회/레어도 범위를 그대로 유지한다.
   if(state.cards.length===0 && catalogSeed.locale===(UIStore.currentRegion||'ko'))seedCards=decoded.flatMap(group=>group.cards);
  }
  const seeded=new Set(seedCards.map(card=>card.cid));
  const ids=allIds.filter(cid=>!cardFor(cid)&&!seeded.has(cid));
  const count=Math.ceil(ids.length/25),width=combined?4:1,requestCount=Math.ceil(count/width);
  const results=new Array(count);
  const worker=async()=>{
   while(!failure && next<requestCount){
    requireCurrent();
    const first=next++*width,groups=[];
    for(let index=first;index<Math.min(first+width,count);index++){
     const cids=ids.slice(index*25,index*25+25).filter(cid=>!cardFor(cid));
     if(cids.length)groups.push({index,cids});
    }
    if(!groups.length)continue;
    const appCheck=state.firebaseUser ? await getRegistrationAppCheck(controller.signal) : undefined;
    requireCurrent();
    const locale=UIStore.currentRegion||'ko';
    const value=combined
     ? await api('catalog/inventory-batches',{locale,groups,...(sharedRarities?{wireFormat:'shared-rarities-v1'}:{})},{includeToken:false,appCheck,signal:controller.signal})
     : await api('catalog/registration',{locale,cids:groups[0].cids,includeDetails:true,...(inventoryOnly?{inventoryOnly:true}:{})},{includeToken:false,appCheck,signal:controller.signal});
    requireCurrent();
    const received=decode(value,groups,combined,sharedRarities);
    // 응답 전체를 확인한 뒤 기존 25종 묶음 위치에 보관한다. 실패 시에는 아무 캐시도 반영하지 않는다.
    for(const group of received)results[group.index]=group.cards;
   }
  };
  if(signal?.aborted)cancel();else signal?.addEventListener('abort',cancel,{once:true});
  try{
   await Promise.all(Array.from({length:Math.min(2,requestCount)},()=>worker().catch(error=>{
    failure ||= error;controller.abort();
   })));
   if(failure)throw failure;
   requireCurrent();
   const known=new Set(state.cards.map(card=>card.cid));
   for(const cards of [seedCards,...results])for(const card of cards||[])if(!known.has(card.cid)){putCard(card);known.add(card.cid);}
   if(seedCards.length||ids.length)measureLoginStage('catalog_index',index,'getUserData');
  }finally{signal?.removeEventListener('abort',cancel);}
 }
 // 공개 검색과 상세 조회는 초기 인증이 끝나도 진행 중인 응답을 그대로 사용한다.
 async function search(query,{locale=UIStore.currentRegion||'ko',after='0',limit=50,autocomplete=false,field,view,source,signal,updateIndex=true,continuation=false,listRequest}={}){
  const params=new URLSearchParams({q:query,locale,after,limit});
  if(autocomplete)params.set('mode','autocomplete');
  if(field)params.set('field',field);
  if(view)params.set('view',view);
  if(source)params.set('source',source);
  if(continuation)params.set('continuation','1');
  const value=await api('search?'+params,undefined,{includeToken:false,signal,listRequest});
  if(updateIndex)rememberSearchResults(value);
  return value;
 }
 function rememberSearchResults(value){
  if (!value.cards.length) return;
  for (const card of value.cards) {
   state.summaries.set(card.cid,card);
   const fullCard = cardFor(card.cid);
   if (fullCard) {
    const cached = cidMetaMemoryCache.get(card.cid);
    if (!cached || Date.now() - (cached.cachedAt || 0) > 60000) cidMetaMemoryCache.set(card.cid, metadata(fullCard));
    continue;
   }
   const meta = { ...metadata(card), isFull: false };
   cidMetaMemoryCache.set(card.cid, meta);
   catalogCompleteMetadata.add(meta);
   ClientCache.registerCid(card.cid, (card.localizations || []).map(localized => localized.name), card.matchedNumbers || []);
  }
  indexSearchTerms();
 }
 async function searchAutocomplete(query,options){
  const args={...options,autocomplete:true,updateIndex:false};
  const matching=root.YgoCardNameAutocomplete;
  const versions=options.field==='number'||!matching ? [] : matching.variants(matching.normalize(query));
  if(versions.length<=1)return search(query,args);
  if(state.nameAutocompleteContinuation)return search(query,{...args,continuation:true});

  // 구형 시험 API도 기존 인덱스에서 각 완성형을 조회한다.
  const replies=await Promise.all(versions.map((value,i)=>search(value,{
   ...args,field:i===0?args.field:'name'
  })));
  const cards=new Map();
  for(const reply of replies)for(const card of reply.cards){
   const previous=cards.get(card.cid);
   const matchedNames=[...new Set([...(previous?.matchedNames||[]),...(card.matchedNames||[])])];
   const matchedNumbers=[...new Set([...(previous?.matchedNumbers||[]),...(card.matchedNumbers||[])])];
   cards.set(card.cid,{...card,matchedNames,matchedNumbers});
  }
  const prefix=new RegExp('^'+matching.pattern(versions[0],versions),'u');
  const rank=card=>{
   const values=[...card.matchedNames,...card.matchedNumbers].map(matching.normalize);
   if(values.includes(versions[0]))return 0;
   return values.some(value=>prefix.test(value)) ? 1 : 2;
  };
  const ordered=[...cards.values()].map(card=>({card,rank:rank(card)}))
   .sort((a,b)=>a.rank-b.rank||Number(a.card.cid)-Number(b.card.cid));
  const visible=ordered.slice(0,options.limit).map(({card})=>card);
  return {cards:visible,next:ordered.length>visible.length||replies.some(reply=>reply.next) ? visible.at(-1)?.cid??null : null};
 }
 const cardSuggestionCache=new Map();
 const cardSuggestionCacheMaxEntries=64;
 const cardSuggestionCacheTtlMs=60_000;
 function cardSuggestionCacheKey(query,field,limit){
  if(typeof query!=='string'||query.length>100)return;
  const normalized=root.YgoCardNameAutocomplete?.normalize(query) ?? query.normalize('NFC').replace(/\s+/gu,'').toLowerCase();
  if(!normalized)return;
  return JSON.stringify([UIStore.currentRegion||'ko',state.cardSuggestionVersion,state.nameAutocompleteContinuation,field,limit,normalized]);
 }
 function readCardSuggestionCache(key,localOnly=false){
  const entry=cardSuggestionCache.get(key);
  if(!entry)return;
  if(entry.expiresAt<=Date.now()){
   cardSuggestionCache.delete(key);
   return;
  }
  if(localOnly && !entry.local)return;
  cardSuggestionCache.delete(key);
  cardSuggestionCache.set(key,entry);
  return entry.suggestions;
 }
 function getCachedCardSuggestions(query,field,limit=field?25:5){
  return readCardSuggestionCache(cardSuggestionCacheKey(query,field,limit));
 }
 function getCachedLocalCardSuggestions(query,field,limit){
  return readCardSuggestionCache(cardSuggestionCacheKey(query,field,limit),true);
 }
 function requestLocalNameSuggestions(query,field,limit,signal,locale){
  if((field && field!=='name') || root.document?.documentElement?.dataset?.localCardCandidates!=='1'
    || typeof query!=='string' || query.length>100)return;
  const matching=root.YgoCardNameAutocomplete;
  if(!matching?.jamoQueryFor?.(matching.normalize?.(query) ?? ''))return;
  signal?.throwIfAborted();
  return search(query,{locale,limit,autocomplete:true,field,view:'candidates',source:'local',signal,updateIndex:false}).then(value=>{
   signal?.throwIfAborted();
   return Array.isArray(value?.suggestions) ? value.suggestions : undefined;
  },()=>{
   signal?.throwIfAborted();
  });
 }
 async function loadCardSuggestions(query,field,limit,signal,load){
  const locale=UIStore.currentRegion||'ko';
  const key=cardSuggestionCacheKey(query,field,limit);
  const cached=readCardSuggestionCache(key);
  if(cached!==undefined)return cached;
  const localRequest=requestLocalNameSuggestions(query,field,limit,signal,locale);
  const localSuggestions=localRequest && await localRequest;
  const local=localSuggestions!==undefined;
  if(localRequest && !local){
   signal?.throwIfAborted();
   const recovered=readCardSuggestionCache(key,true);
   if(recovered!==undefined)return recovered;
  }
  const suggestions=localSuggestions ?? await load(locale);
  if(localRequest && !local && !signal?.aborted){
   const recovered=readCardSuggestionCache(key,true);
   if(recovered!==undefined)return recovered;
  }
  // 로컬 색인 복구 뒤 구형 API의 빈 응답을 재사용하지 않도록 한다.
  if(key!==undefined && !signal?.aborted && Array.isArray(suggestions) && (!localRequest || local || suggestions.length)){
   cardSuggestionCache.delete(key);
   cardSuggestionCache.set(key,{suggestions,local,expiresAt:Date.now()+cardSuggestionCacheTtlMs});
   if(cardSuggestionCache.size>cardSuggestionCacheMaxEntries)cardSuggestionCache.delete(cardSuggestionCache.keys().next().value);
  }
  return suggestions;
 }
 function catalogSuggestions(query,signal){
  return loadCardSuggestions(query,undefined,5,signal,locale=>fetchCatalogSuggestions(query,signal,locale));
 }
 async function fetchCatalogSuggestions(query,signal,locale){
  if(state.cardSuggestionVersion===1){
   const result=await search(query,{locale,limit:5,autocomplete:true,view:'candidates',signal,updateIndex:false});
   return result.suggestions;
  }
  const result=await searchAutocomplete(query,{locale,limit:5,signal});
  const candidates=new Map();
  for(const card of result.cards)for(const [type,values] of [['name',card.matchedNames],['number',card.matchedNumbers]]){
   for(const value of values ?? []){
    const key=type+':'+value, previous=candidates.get(key);
    if(!previous)candidates.set(key,{type,value,cid:card.cid,cardType:card.type});
    else if(previous.cid!==card.cid){
     delete previous.cid;
     delete previous.cardType;
    }
   }
  }
  const items=[...candidates.values()];
  if(result.next)for(const item of items)if(item.type==='number')delete item.cid;
  return root.YgoCardNameAutocomplete?.rankSuggestions(query,items,5) ?? items.slice(0,5);
 }

 const mainSuggestions = new Map();
 const mainSuggestionKey = (candidate, locale) => JSON.stringify([candidate.type, candidate.value, candidate.cid ?? null, locale]);
 const isSuggestionCardType = type => ['Monster', 'Spell', 'Trap'].includes(type);

 function readSuggestionCache(cache, key) {
  const entry = cache.get(key);
  if (!entry) return;
  cache.delete(key);
  if (entry.expiresAt <= Date.now()) return;
  cache.set(key, entry);
  return entry.value;
 }

 function saveSuggestionCache(cache, key, value, limit) {
  cache.set(key, { value, expiresAt: Date.now() + cardSuggestionCacheTtlMs });
  if (cache.size > limit) cache.delete(cache.keys().next().value);
  return value;
 }

 function knownNameSuggestion(candidate, locale) {
  const cid = candidate.cid && String(candidate.cid);
  const cardType = candidate.cardType || cardFor(cid)?.type || state.summaries.get(cid)?.type
   || readSuggestionCache(suggestionDetails, detailKey(cid,locale))?.type;
  return isSuggestionCardType(cardType) ? { ...candidate, cardType } : undefined;
 }

 function getCachedMainSuggestions(candidates, locale = UIStore.currentRegion || 'ko') {
  const groups = candidates.map(candidate => {
   const known = candidate.type === 'name' && knownNameSuggestion(candidate, locale);
   return known ? [known] : readSuggestionCache(mainSuggestions, mainSuggestionKey(candidate, locale));
  });
  return groups.some(group => group === undefined) ? undefined : groups.flat();
 }

 async function findExactSuggestionCards(candidate, locale, signal, firstPage) {
  const { type, value } = candidate;
  const cards = new Map();
  let after = '0';
  do {
   // 첫 페이지의 소유자는 목록이다. 추천을 닫아도 Enter가 같은 응답을 이어 쓴다.
   const shared = after === '0' && firstPage?.(value);
   const page = shared ? await (signal ? awaitApiPreparation(shared, signal) : shared) : null;
   signal?.throwIfAborted();
   const result = page ?? await search(value, { locale, after, limit: CATALOG_SEARCH_PAGE_SIZE, signal, updateIndex: false });
   for (const card of result.cards) {
    const matches = type === 'name' ? card.matchedNames?.includes(value)
     : card.matchedNumbers?.some(code => sameCatalogNumber(code, value));
    if (matches) cards.set(String(card.cid), card);
   }
   if (result.next === null) break;
   if (!validNextCid(result.next,after)) throw Error('카드 후보 응답을 확인할 수 없습니다.');
   after = result.next;
  } while (true);
  return [...cards.values()];
 }

 async function resolveMainSuggestions(candidates, locale, signal, summary, query, firstPage) {
  const pendingCards = new Map();
  function readCard(cid, requestSignal=signal) {
   const known = cardFor(cid);
   if (known && !known.inventoryOnly && !known.projectionOnly) return Promise.resolve(known);
   const key = detailKey(cid,locale);
   const prepared = readSuggestionCache(suggestionDetails, key);
   if (prepared) return Promise.resolve(prepared);
   if (!pendingCards.has(cid)) {
    pendingCards.set(cid, readDetail(cid,locale,requestSignal)
     .then(card => {
      if (!isSuggestionCardType(card?.type)) throw Error('카드 종류를 확인할 수 없습니다.');
      return saveSuggestionCache(suggestionDetails, key, card, 16);
     }));
   }
   return pendingCards.get(cid);
  }

  async function resolveNumber(candidate) {
   const number = candidate.value;
   let cards = candidate.cid ? [await readCard(candidate.cid)] : [];
   if (!cards.some(card => registrationPrintings(card, number).length)) {
    const matches = await findExactSuggestionCards(candidate, locale, signal, firstPage);
    cards = await Promise.all(matches.map(card => readCard(String(card.cid))));
   }
   const suggestions = cards.flatMap(card => {
    const printings = registrationPrintings(card, number);
    if (!printings.length) return [];
    const printingLocale = printings[0].locale;
    const nameLocale = printings.every(printing => printing.locale === printingLocale) ? printingLocale : locale;
    const nameAt = language => card.localizations?.find(item => item.locale === language)?.name;
    const name = nameAt(nameLocale) || nameAt(locale) || nameAt('en') || card.name;
    if (!name) return [];
    const koreanName = nameAt('ko');
    return [{ ...candidate, cid: String(card.cid), cardType: card.type, numberName: name, koreanName: koreanName === name ? undefined : koreanName }];
   });
   return suggestions;
  }

  async function resolveCandidate(candidate) {
   const cached = getCachedMainSuggestions([candidate], locale);
   if (cached) return cached;
   let suggestions;
   if (candidate.type === 'number') {
    suggestions = await resolveNumber(candidate);
   } else {
    const match = candidate.cid && summary?.cards?.find(card =>
     String(card.cid) === String(candidate.cid) && isSuggestionCardType(card.type));
    const indexed = !match && candidate.cid && root.YgoCardSuggestionIndex?.cardType?.(candidate.cid);
    if (isSuggestionCardType(indexed)) {
     suggestions = [{ ...candidate, cardType: indexed }];
    } else {
     const cards = match ? [match] : candidate.cid ? [await readCard(candidate.cid)] : await findExactSuggestionCards(candidate, locale, signal, firstPage);
     suggestions = cards.map(card => ({ ...candidate, cid: String(card.cid), cardType: card.type }));
    }
   }
   if (suggestions.some(suggestion => !isSuggestionCardType(suggestion.cardType))) throw Error('카드 종류를 확인할 수 없습니다.');
   return saveSuggestionCache(mainSuggestions, mainSuggestionKey(candidate, locale), suggestions, cardSuggestionCacheMaxEntries);
  }

  // Enter로 추천이 닫혀도 실제 상세 조회가 이 요청을 이어 쓴다.
  function warmExactCard(){
   if(!summary || signal?.aborted || !readyCatalogAppCheck())return;
   const exact=candidates.filter(item=>item.type==='name' && item.value===query && item.cid);
   if(exact.length!==1)return;
   const cid=String(exact[0].cid);
   if(detailReads.has(detailKey(cid,locale)) || !summary.cards.some(card=>String(card.cid)===cid))return;
   readCard(cid,AbortSignal.timeout(5000)).catch(()=>{});
  }
  if(summary)whenCatalogProofReady(preparedCatalogSearch,warmExactCard);
  const groups = await Promise.all(candidates.map(resolveCandidate));
  return groups.flat();
 }
 function registrationSuggestions(query,field,signal,limit=25){
  return loadCardSuggestions(query,field,limit,signal,locale=>fetchRegistrationSuggestions(query,field,signal,limit,locale));
 }
 async function fetchRegistrationSuggestions(query,field,signal,limit,locale){
  if(state.cardSuggestionVersion===1){
   const result=await search(query,{locale,limit,autocomplete:true,field:field==='name'?'name':'number',view:'candidates',signal,updateIndex:false});
   return result.suggestions;
  }
  const result=await searchAutocomplete(query,{locale,limit:25,field:field==='name'?'name':'number',view:'suggestions',signal});
  if(field==='name'){
   const names=result.cards.flatMap(card=>[...new Set(card.matchedNames)].map(value=>({type:'name',value,cid:card.cid})));
   return root.YgoCardNameAutocomplete?.rankSuggestions(query,names,limit) ?? names.slice(0,limit);
  }
  const numbers=new Map();
  for(const card of result.cards)for(const value of new Set(card.matchedNumbers)){
   if(!numbers.has(value))numbers.set(value,{type:'number',value,cards:[],complete:result.next===null});
   numbers.get(value).cards.push({value:card.name,cid:card.cid});
  }
  const items=[...numbers.values()];
  return root.YgoCardNameAutocomplete?.rankSuggestions(query,items,limit) ?? items.slice(0,limit);
 }
 async function registrationNumberCards(number,isCurrent){
  if(state.cardSuggestionVersion!==1){
   const matches=await registrationSuggestions(number,'no');
   return matches.find(match=>sameCatalogNumber(match.value,number))?.cards ?? [];
  }
  const cards=[];
  let after='0';
  do {
   const result=await search(number,{after,limit:100,autocomplete:true,field:'number',view:'number-cards',updateIndex:false});
   if(!isCurrent())return [];
   cards.push(...result.cards.map(({cid,name})=>({cid,value:name ?? '미확인 카드'})));
   if(result.next!==null && !validNextCid(result.next,after))throw Error('카드 번호 응답을 확인할 수 없습니다.');
   after=result.next;
  } while(after);
  return cards;
 }
 async function registrationNumber(cid,number){
  const card=await ensureCard(cid);
  const printings=card.printings.filter(p=>sameCatalogNumber(p.number,number)
   && card.variants.some(v=>v.printingId===p.id));
  const printing=printings.length===1?printings[0]:null;
  return {name:card.name,number:printing?numberKey(printing):null,printingId:printing?.id,multiple:printings.length>1};
 }
 const hasName=(card,name)=>card.name===name || card.localizations?.some(l=>l.name===name);
 async function loadMatchingCards(query,match){
  const {cards}=await search(query,{limit:100});
  await Promise.all(cards.filter(match).map(card=>ensureCard(card.cid)));
 }
 async function resolveDeckCardIds(names){
  const locale=UIStore.currentRegion||'ko';
  const keys=[...new Set(names.map(name=>name.normalize('NFC').trim()).filter(name=>name && name.length<=100))];
  const matches=new Map(), cards=new Map();
  for(let offset=0;offset<keys.length;offset+=25){
   const result=await api('catalog/registration',{locale,names:keys.slice(offset,offset+25)},{includeToken:false});
   for(const [name,cid] of result.matches)matches.set(name,cid);
   for(const card of result.cards)cards.set(card.cid,card);
  }
  if(cards.size){
   const cached=new Map(state.cards.map(card=>[card.cid,card]));
   for(const [cid,card] of cards)cached.set(cid,card);
   state.cards=[...cached.values()];
   index();
  }
  return matches;
 }
 async function lookupPhotoCardNames(cids,purpose){
  if(!localPhotoPreview && purpose==='search')return;
  const locale=UIStore.currentRegion||'ko';
  const keys=[...new Set(cids.map(String).filter(isCatalogCid))];
  const names=new Map();
  const missing=keys.filter(cid=>{
   const cached=cardFor(cid);
   if(!cached || (localPhotoPreview && !cached.localizations?.some(row=>row.locale===locale && row.name)))return true;
   names.set(cid,extractLangData(metadata(cached))?.[0]||cached.name);
   return false;
  });
  const path=localPhotoPreview?'photo/card-names':'catalog/registration';
  for(let offset=0;offset<missing.length;offset+=100){
   const result=await api(path,{locale,cids:missing.slice(offset,offset+100)},{includeToken:false});
   for(const card of result.cards)names.set(String(card.cid),extractLangData(metadata(card))?.[0]||card.name);
  }
  return names;
 }
 async function ready(){return state.ready ||=Promise.resolve().then(index);}
 async function login(){
  await ready();let value;
  if(portfolioDemo){
   const {createDemo}=await import('/demo/session.js');
   state.demoSession=await createDemo();
   for(const card of state.demoSession.cards)if(!cardFor(card.cid))putCard(card);
   index();
   value=state.demoSession.request('bootstrap');
   state.token=value.profile.userId;
  }else{
   if(state.token){try{value=await api('bootstrap');}catch(error){if(error.status!==401)throw error;state.token=null;}}
   if(!state.token){value=await api('demo/session',{});state.token=value.token;sessionStorage.setItem(sessionKey,state.token);}
  }
  return finishLogin(value,{uid:value.profile.userId,displayName:'체험 계정',providerData:[],getIdTokenResult:async()=>({claims:{}})});
 }
 async function loginFirebase(user,isCurrent=()=>true,initialData){
  const signal=AbortSignal.timeout(30000);
  const current=()=>isCurrent()&&!signal.aborted;
  await ready();
  requireRegistrationOwner(user);
  if(!current())throw Error('서비스 계정이 변경되었습니다.');
  // 구형 API가 초기 자료를 제공하지 않을 때만 기존 같은 출처 조회를 사용한다.
  const value=initialData===undefined ? await api('bootstrap',undefined,{signal}) : initialData;
  requireRegistrationOwner(user);
  if(!current() || value?.profile?.userId!==user.uid)throw Error('서비스 계정이 변경되었습니다.');
  if(!Array.isArray(value.items) || !Array.isArray(value.locations)
    || typeof value.profile.revision!=='string' || !/^\d+$/.test(value.profile.revision)
    || typeof value.generation!=='string' || !/^\d+$/.test(value.generation)
    || (initialData!==undefined && value.success!==true))throw Error('초기 보유 정보를 확인하지 못했습니다.');
  state.token=user.uid;
  return finishLogin(value,user,current,signal);
 }
 async function registration(user,body,{includeUserData=false}={}){
  const signal=AbortSignal.timeout(30000);
  const request=async forceRefresh=>{
   requireRegistrationOwner(user);
   const warmup=forceRefresh?null:loginAppCheckWarmup;
   let appCheck,preparedToken;
   try{[appCheck,preparedToken]=await Promise.all([
    measureLoginStage('app_check',()=>warmup?awaitApiPreparation(warmup,signal):getRegistrationAppCheck(signal,forceRefresh),'getRegistrationStatus'),
    measureLoginStage('id_token',()=>awaitApiPreparation(user.getIdToken(),signal),'getRegistrationStatus')]);}
   finally{if(warmup && loginAppCheckWarmup===warmup)loginAppCheckWarmup=null;}
   requireRegistrationOwner(user);
   const path=body===undefined && includeUserData ? 'registration?includeUserData=true'+(state.cards.length===0?'&includeInventoryCatalog=true&inventoryLocale='+encodeURIComponent(UIStore.currentRegion||'ko')+'&inventoryCatalogEncoding=rows-v1':'&inventoryLocale='+encodeURIComponent(UIStore.currentRegion||'ko'))+'&initialView=inventory-v1' : 'registration';
   const result=await api(path,body,{appCheck,signal,registrationOwner:user,preparedToken});
   requireRegistrationOwner(user);
   return result;
  };
  try{return await request(false);}
  catch(error){
   if(error.retryable===false || error.status!==401
     || !['APPCHECK_REQUIRED','APPCHECK_INVALID'].includes(error.code))throw error;
   return request(true);
  }
 }
 function installInventoryView(value,user,current){
  const candidate=root.YgoInventoryState.validate(value,user.uid),projected=root.YgoInventoryState.projectedCards(candidate);
  if(!current())throw Error('서비스 계정이 변경되었습니다.');
  const merged=new Map();
  for(const [cid,card] of store.root.catalog.cards)if(!card.projectionOnly)merged.set(cid,card);
  for(const card of projected)if(!merged.has(card.cid))merged.set(card.cid,card);
  store.root.catalog.cards=merged;store.changed();
  store.root.readView={version:1,rulesVersion:value.rulesVersion,locale:value.locale,inventoryState:value.inventoryState};
  if(projected.length)measureLoginStage('catalog_index',index,'getUserData');
 }
 // 다른 탭에는 변경 여부만 알린다. 내용은 각 탭이 자신의 인증으로 확인한다.
 let inventoryChannel;
 function watchInventory(user){
  stopWatchingInventory();
  if(!user || !root.BroadcastChannel)return;
  let channel;
  try{channel=new root.BroadcastChannel('synapse-inventory');}catch{return;}
  const epoch=store.root.session.epoch;
  const current=()=>epoch===store.root.session.epoch && state.firebaseUser===user &&
   root.firebase.auth().currentUser===user && UserStore.user===user;
  let pending=false,running=false,timer;
  function schedule(){
   clearTimeout(timer);
   if(pending && !running && !document.hidden && current())timer=setTimeout(refresh,150);
  }
  async function refresh(){
   if(!current() || document.hidden || state.pending.size || UserStore.inventorySyncStatus!=='ready')return;
   running=true;
   let failed=false;
   pending=false;
   const region=UIStore.currentRegion;
   try{
    const result=await registration(user,undefined,{includeUserData:true});
    if(!current())return;
    if(!result?.success)return;
    if(result.registered===false){clearClientSession();return;}
    const value=result.initialView;
    if(result.registered!==true || value?.success!==true || value.profile?.userId!==user.uid ||
     !older(state.profile.revision,value.profile.revision))return;
    if(region!==UIStore.currentRegion || state.pending.size || UserStore.inventorySyncStatus!=='ready'){
     pending=true;
     return;
    }
    installInventoryView(value,user,current);
    // 현재 탭의 권한과 편집 중인 설정은 별도 검증 경로를 유지한다.
    store.commit({items:value.items,locations:value.locations,generation:value.generation,
     inventoryState:value.inventoryState,hasProfile:value.hasProfile,profile:{...state.profile,revision:value.profile.revision}});
    applyUserData(snapshot(),{includeSettings:false});
   }catch{
    // 일시적인 오류는 다음 탭 복귀나 변경 신호에서 재확인한다.
    pending=true;
    failed=true;
   }finally{
    running=false;
    if(!failed)schedule();
   }
  }
  channel.onmessage=event=>{
   if(event.data==='changed'){pending=true;schedule();}
  };
  document.addEventListener('visibilitychange',schedule);
  inventoryChannel={channel,schedule,close(){
   clearTimeout(timer);
   document.removeEventListener('visibilitychange',schedule);
   channel.close();
  }};
 }
 function stopWatchingInventory(){
  inventoryChannel?.close();
  inventoryChannel=null;
 }
 const inventoryWrites=new Set(['addCards','moveCards','discardCards','addLocation','deleteLocation',
  'mergeLocation','renameLocation','moveLocation','clearUserData','migrateFromData','migrateFromSheet']);
 async function request(action,params,data){
  if(!inventoryChannel || !inventoryWrites.has(action))return dispatch(action,params,data);
  const before=state.profile?.revision, watcher=inventoryChannel;
  try{return await dispatch(action,params,data);}
  finally{
   if(watcher===inventoryChannel){
    if(before!==state.profile?.revision)watcher.channel.postMessage('changed');
    watcher.schedule();
   }
  }
 }
 async function finishLogin(value,user,isCurrent=()=>true,signal){
  const token=state.token;
  const firebaseUser=state.firebaseUser;
  const current=()=>isCurrent() && token===state.token && firebaseUser===state.firebaseUser && !signal?.aborted;
  const cards=measureLoginStage('inventory_catalog',async()=>{
   if(Object.hasOwn(value,'version')){
    installInventoryView(value,user,current);
   }else await loadInventoryCards(value.items,current,signal,value.inventoryCatalogVersion===1,value.inventoryCatalogVersion===1 && value.inventoryCatalogBatchVersion===1,value.inventoryCatalogWireVersion===1,value.inventoryCatalog);
  },'getUserData');
  await (signal ? awaitApiPreparation(cards,signal) : cards);
  if(!isCurrent() || token!==state.token || firebaseUser!==state.firebaseUser)throw Error('서비스 계정이 변경되었습니다.');
  if(firebaseUser)requireRegistrationOwner(firebaseUser);
  state.practiceOnboarding=value.practiceOnboarding===true;
  store.root.session.phase='presenting';
  measureLoginStage('inventory_receive',()=>receive(value),'getUserData');
  const endRender=root.YgoLoginTiming?.current()?.begin('render');
  if(UserStore.user?.uid!==user.uid && typeof OnboardingManager !== 'undefined' && OnboardingManager.isActive?.())OnboardingManager.stop();
  UserStore.user=user;
  if(firebaseUser && typeof AutoLogoutManager!=='undefined' && AutoLogoutManager.start()===false)return;
  window.isAuthInitialized=true;UserStore.isInitialSyncDone=true;UserStore.isUserDataSyncDone=true;UserStore.inventorySyncStatus='ready';UserStore.settings.hideMembershipVerify=state.preferences.hideMembershipVerify!==false;
  applyAccount(value);
  syncAccountClaims(value,user);
  document.getElementById('home-unauth-content').hidden=true;document.getElementById('home-auth-content').hidden=false;
  const data=measureLoginStage('snapshot',snapshot,'getUserData');
  cardCacheInstance.bindInventorySource?.({snapshot});
  applyUserData(data);
  if(UIStore.mode==='inventory' && UIStore.inventoryMode==='list')renderInventoryGrid();
  updateUserInfoCard(user,{Nickname:state.profile.nickname,createdAt:state.profile.createdAt});renderLinkedAccounts(user);showLoading(false);getAppModal(document.getElementById('auth-modal'))?.close();
  store.root.session.phase='ready';
  watchInventory(firebaseUser);
  endRender?.(true);root.YgoLoginTiming?.current()?.checkpoint('inventory_ready');
  if(!firebaseUser)showToast(portfolioDemo?'체험 모드입니다. 새로고침하면 샘플 데이터로 돌아갑니다.':'샘플 계정으로 연결했습니다.','',portfolioDemo?'common.demo':'common.sample');
  if(typeof OnboardingManager !== 'undefined')OnboardingManager.authChanged(true);return user;
 }
 async function command(input,pendingKey){
  const token=state.token, epoch=resetEpoch, sessionEpoch=store.root.session.epoch;
  let pending=state.pending.get(pendingKey);if(!pending){pending={...input,requestId:crypto.randomUUID()};state.pending.set(pendingKey,pending);}
  const forget=()=>{if(state.pending.get(pendingKey)===pending)state.pending.delete(pendingKey);};
  try{
   const value=await api('inventory/commands',pending);
   if(!value?.success || value.requestId!==pending.requestId || typeof value.revision!=='string' || !/^\d+$/.test(value.revision)
    || !Array.isArray(value.changed) || !Array.isArray(value.deleted))throw Error('저장 결과를 확인할 수 없습니다.');
   if(token===state.token && epoch===resetEpoch && sessionEpoch===store.root.session.epoch)delta(value);
   forget();return value;
  }catch(error){if(error.status&&error.status<500)forget();throw error;}
 }
 async function location(name){let found=state.locations.find(l=>l.name===name);if(!found){const token=state.token,epoch=resetEpoch;found=(await api('locations',{name})).location;if(token!==state.token||epoch!==resetEpoch)throw Object.assign(Error('INVENTORY_GENERATION_CHANGED'),{status:409});state.locations=[...state.locations,found];}return found;}
 async function changeLocation(action, data){
  const token=state.token, epoch=resetEpoch, sessionEpoch=store.root.session.epoch;
  const isCurrent=()=>token===state.token && epoch===resetEpoch && sessionEpoch===store.root.session.epoch;
  const locationId=data.locationId ?? (action==='delete' ? state.locations.find(entry=>entry.name===data.name)?.id : undefined);
  if(action!=='add' && !locationId)throw Object.assign(Error('보관 위치를 찾을 수 없습니다.'),{code:'LOCATION_NOT_FOUND'});
  const fields=action==='rename'?{name:data.name,isDeck:data.isDeck}:['move','merge'].includes(action)?{destinationId:data.destinationId}:{};
  const key=JSON.stringify(['location',action,locationId,fields]);
  const pending=action==='add'?{name:data.name,isDeck:data.isDeck}:state.pending.get(key)??{
   requestId:crypto.randomUUID(),locationId,revision:data.version.revision,generation:data.version.generation,...fields};
  if(action!=='add')state.pending.set(key,pending);
  const forget=()=>{if(state.pending.get(key)===pending)state.pending.delete(key);};
  let confirmed=false;
  try{
   const value=await api(action==='add'?'locations':'locations/'+action,pending);
   confirmed=action==='add'?Boolean(value?.location?.id):value?.locationId===locationId && typeof value.revision==='string'
    && /^\d+$/.test(value.revision) && BigInt(value.revision)===BigInt(pending.revision)+1n;
   if(!value?.success || !confirmed)throw Error('보관 위치 작업 결과를 확인하지 못했습니다.');
   if(!isCurrent())throw Error('서비스 계정이 변경되었습니다.');
   inventoryRefresh++;
   const updated=await inventorySnapshot();
   if(!isCurrent())throw Error('서비스 계정이 변경되었습니다.');
   forget();
   return updated;
  }catch(error){
   if(!confirmed && error.status && error.status<500)forget();
   if(isCurrent() && ['INVENTORY_REVISION_CHANGED','INVENTORY_GENERATION_CHANGED','LOCATION_NOT_FOUND'].includes(error.code)){
    inventoryRefresh++;
    try{error.inventory=await inventorySnapshot();}catch(_){}
   }
   throw error;
  }
 }
 async function addCards(rows){
  const epoch=store.root.session.epoch;
  for(const cid of new Set(rows.map(row=>String(row[6]||'')).filter(Boolean)))if(cardFor(cid)?.projectionOnly)await ensureCard(cid);
  if(epoch!==store.root.session.epoch)throw Error('서비스 계정이 변경되었습니다.');
  const token=state.token, uid=state.profile?.userId;
  if(!token||!uid)throw Error('로그인 정보를 확인해 주세요.');
  const operationRows=rows.map(row=>{
   const selection=row[7];
   return selection?.printingId && selection.artworkId
    ? [row[6],selection.printingId,selection.artworkId,row[2],row[3],row[4]] : row;
  });
  const pendingKey=JSON.stringify(['addCards',operationRows]);
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([uid,pendingKey])));
  const storageKey='synapse-sql-add-request:'+Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
  if(token!==state.token)throw Error('서비스 계정이 변경되었습니다.');
  let payload=state.pending.get(pendingKey);
  if(!payload){
   if(!state.generation || refreshedInventory!==inventoryRefresh) {
    if(refreshedInventory===inventoryRefresh)inventoryRefresh++;
    await inventorySnapshot();
   }
   if(token!==state.token || typeof state.generation!=='string')throw Error('보유 정보 동기화가 필요합니다.');
   let attempt;
   try {
    const saved=sessionStorage.getItem(storageKey);
    attempt=saved?JSON.parse(saved):{requestId:crypto.randomUUID(),generation:state.generation};
    if(typeof attempt?.requestId!=='string' || typeof attempt.generation!=='string')throw Error();
    if(!saved)sessionStorage.setItem(storageKey,JSON.stringify(attempt));
   }catch(_){throw Error('등록 요청을 보관할 수 없습니다. 브라우저 저장 설정을 확인해 주세요.');}
   payload={...attempt,rows:rows.map(([name,number,rarity,quantity,location,illustration,cid,selection])=>{
    const card=selection?cardFor(cid):cardFor(cid)||state.cards.find(candidate=>candidate.name===name&&registrationPrintings(candidate,number).length===1);
    const candidates=selection?[printingById(card,selection.printingId)]:registrationPrintings(card,number);
    const printing=candidates.length===1?candidates[0]:null;
    const variants=printing?card.variants.filter(v=>v.printingId===printing.id&&v.rarityId===String(rarity)
      && (selection ? v.artworkId===selection.artworkId : artSlot(card,v)===String(illustration))):[];
    return {variantId:variants.length===1?variants[0].id:null,location,quantity:Number(quantity)};
   })};
   state.pending.set(pendingKey,payload);
  }
  const forget=()=>{
   if(state.pending.get(pendingKey)!==payload)return;
   state.pending.delete(pendingKey);
   try {
    if(JSON.parse(sessionStorage.getItem(storageKey))?.requestId===payload.requestId)sessionStorage.removeItem(storageKey);
   }catch(_){}
  };
  let confirmed=false;
  try{
   const value=await api('inventory/add-batch',payload);
   confirmed=true;
   if(token!==state.token)throw Error('서비스 계정이 변경되었습니다.');
   if(value.replayed || state.profile.revision!==value.fromRevision || refreshedInventory!==inventoryRefresh)inventoryRefresh++;
   else {
    const locations=new Map(state.locations.map(l=>[l.id,l]));
    for(const l of value.locations)locations.set(l.id,l);
    state.locations=[...locations.values()].sort((a,b)=>a.position-b.position);
    delta(value);
   }
   const snapshot=await inventorySnapshot();
   forget();
   return {...snapshot,updatedItems:[],operationResults:value.operationResults};
  }catch(error){
   if(!confirmed && error.status && error.status<500)forget();
   if(token===state.token && error.code==='INVENTORY_GENERATION_CHANGED')inventoryRefresh++;
   throw error;
  }
 }
 function managementItems(request,qty){
  if(!Number.isSafeInteger(qty) || qty<1)throw Error('INVALID_QUANTITY');
  const target=request.selection, selectedLoc=request.currentLoc||request.loc;
  if(target && (!target.locationId || Boolean(target.variantId)===Boolean(target.itemId)))throw Error('INVENTORY_ITEM_CHANGED');
  const source=state.locations.find(location=>target?.locationId ? location.id===target.locationId : location.name===selectedLoc);
  if(!source)throw Error('INVENTORY_ITEM_CHANGED');
  const candidates=[...state.items.values()].filter(item=>{
   if(item.locationId!==source.id || (request.itemId && request.itemId!==item.id))return false;
   if(target)return target.variantId ? target.variantId===item.variantId : target.itemId===item.id && item.variantId==null;
   if(request.cid && item.cid && String(item.cid)!==String(request.cid))return false;
   const fields=row(item),name=request.name||request.cardName;
   return (item.variantId!=null || !name || fields[0]===name)
    && String(fields[1]).trim().toUpperCase()===String(request.cardNo).trim().toUpperCase()
    && String(fields[2]).trim()===String(request.rarity) && String(fields[5]).trim()===String(request.illustration);
  });
  if((request.itemId || target) && !candidates.length)throw Error('INVENTORY_ITEM_CHANGED');
  if(candidates.length>1 && (candidates[0].variantId==null || candidates.some(item=>item.variantId!==candidates[0].variantId))){
   throw Error('AMBIGUOUS_INVENTORY_ITEM');
  }
  const parts=[];
  let remaining=qty;
  candidates.sort((a,b)=>Number(b.quantity)-Number(a.quantity) || a.id.localeCompare(b.id));
  for(const item of candidates){
   const quantity=Math.min(Number(item.quantity),remaining);
   if(quantity>0)parts.push({itemId:item.id,quantity});
   remaining-=quantity;
   if(!remaining)break;
  }
  if(remaining)throw Error('INSUFFICIENT_QUANTITY');
  return parts;
 }
 async function management(action,data){
  const submitted=action==='moveCards'?data.moves:data.discards;const operationResults=[];
  const operation=action==='moveCards'?'move':'discard';
  const token=state.token, epoch=resetEpoch, sessionEpoch=store.root.session.epoch;
  const current=()=>token===state.token && epoch===resetEpoch && sessionEpoch===store.root.session.epoch;
  let needsConfirmation=false;
  for(const [requestIndex,entry]of submitted.entries()){
   if(!current())break;
   if(needsConfirmation){operationResults.push({requestIndex,status:'fail',failReason:'not_attempted',qty:0});continue;}
   const r=Array.isArray(entry)?{name:entry[0],cardNo:entry[1],rarity:entry[2],qty:Number(entry[3]),loc:entry[4],illustration:entry[5],cid:entry[6],itemId:entry[7]}:entry;
   const qty=Number(r.moveQty??r.qty);
   const selection=r.selection ? [r.selection.locationId,r.selection.variantId,r.selection.itemId]
    : [r.itemId,r.cid,r.name||r.cardName,r.cardNo,r.illustration,r.rarity,r.currentLoc||r.loc];
   const planKey=JSON.stringify(['management',action,selection,r.targetLocationId ? ['id',r.targetLocationId] : r.targetLoc,qty]);
   let plan=state.pending.get(planKey);
   try{
    if(!plan){
     await inventorySnapshot();
     if(!current())break;
     const parts=managementItems(r,qty);
     let locationId;
     if(operation==='move'){
      // 선택한 목적지는 이름이 바뀌어도 같은 ID로 이동한다. 삭제된 위치는 다시 만들지 않는다.
      if(r.targetLocationId!=null){
       if(!state.locations.some(place=>place.id===r.targetLocationId))throw Error('INVENTORY_ITEM_CHANGED');
       locationId=r.targetLocationId;
      }else locationId=(await location(r.targetLoc)).id;
     }
     if(!current())break;
     plan={parts,locationId,generation:state.generation,index:0,processedQty:0};
     state.pending.set(planKey,plan);
    }
    // 같은 변형이 한 위치에 여러 행으로 저장될 수 있다. 재시도는 동일한 행·수량으로 이어간다.
    while(plan.index<plan.parts.length){
     if(!current())break;
     if(plan.generation!==state.generation)throw Error('INVENTORY_ITEM_CHANGED');
     const part=plan.parts[plan.index];
     await command({action:operation,...part,...(operation==='move'?{locationId:plan.locationId}:{})},JSON.stringify([planKey,plan.index]));
     plan.processedQty+=part.quantity;
     plan.index++;
    }
    if(!current())break;
    state.pending.delete(planKey);
    operationResults.push({requestIndex,status:'success',qty});
   }catch(error){
    if(!current())break;
    const code=error.code||error.message;
    const failReason=code==='INSUFFICIENT_QUANTITY'?'insufficient_qty'
     : ['AMBIGUOUS_INVENTORY_ITEM','INVENTORY_ITEM_CHANGED','NOT_FOUND'].includes(code)?'invalid_no'
     : code==='INVALID_QUANTITY'?'invalid_qty':!error.status||error.status>=500?'unconfirmed_result':'server_error';
    needsConfirmation=failReason==='unconfirmed_result';
    if(needsConfirmation)inventoryRefresh++;
    else {
     state.pending.delete(planKey);
     if(plan)state.pending.delete(JSON.stringify([planKey,plan.index]));
    }
    const processedQty=plan?.processedQty||0;
    operationResults.push({requestIndex,status:processedQty?'partial':'fail',failReason,qty:processedQty});
   }
  }
  return {...snapshot(),updatedItems:[],operationResults};
 }
 async function settingsApi(path,body){
  if(state.auth!=='firebase')return api(path,body);
  const user=state.firebaseUser;
  requireRegistrationOwner(user);
  const signal=AbortSignal.timeout(30000);
  const appCheck=await getRegistrationAppCheck(signal);
  return api(path,body,{appCheck,signal,registrationOwner:user});
 }
 async function clearInventory(){
  const token=state.token, uid=state.profile?.userId;
  if(!token || !uid)throw Object.assign(Error('로그인 정보를 확인해 주세요.'),{status:401});
  const key='synapse-sql-clear-request:'+uid;
  let requestId;
  try{
   requestId=sessionStorage.getItem(key);
   if(!requestId){requestId=crypto.randomUUID();sessionStorage.setItem(key,requestId);}
  }catch(_){throw Error('초기화 요청을 보관할 수 없습니다. 브라우저 저장 설정을 확인해 주세요.');}
  const value=await settingsApi('clearUserData',{requestId});
  if(value.success){
   try{if(sessionStorage.getItem(key)===requestId)sessionStorage.removeItem(key);}catch(_){}
   if(token===state.token){
    if(older(state.profile.revision,value.revision)){
     resetEpoch++;
     state.pending.clear();
     state.items.clear();state.locations=[];state.profile.revision=value.revision;
    }
    inventoryRefresh++;
   }
  }
  return value;
 }
 const membershipActions={
  startDiscordMembershipVerification:'discord/start',verifyDiscordMembership:'discord/verify',
  startYoutubeMembershipVerification:'youtube/start',verifyYoutubeMembership:'youtube/verify',
 };
 async function requestMembership(endpoint,data,owner,revision=authStateRevision){
  const requireCurrentOwner=()=>{
   if(revision!==authStateRevision)throw Error('서비스 계정이 변경되었습니다.');
   requireRegistrationOwner(owner);
  };
  requireCurrentOwner();
  const signal=AbortSignal.timeout(45000);
  const [appCheck,preparedToken]=await Promise.all([
   getRegistrationAppCheck(signal),
   awaitApiPreparation(owner.getIdToken(),signal),
  ]);
  requireCurrentOwner();
  const resultStream=endpoint.endsWith('/verify') ? root.YgoAuthenticationResult : undefined;
  const value=await api('membership/'+endpoint,data||{},{appCheck,signal,registrationOwner:owner,preparedToken,resultStream});
  requireCurrentOwner();
  if(value.uid!==owner.uid)throw Error('서비스 계정이 변경되었습니다.');
  return value;
 }
 function applyMembershipResult(value){
  if(value.membership){
   membershipRequest=null;
   applyAccount(value);
  }
 }
 async function dispatch(action,params={},data){
  const sessionEpoch=store.root.session.epoch;
  if(['getRegistrationStatus','completeRegistration'].includes(action) && state.firebaseUser){
   const user=state.firebaseUser;
   if(action==='completeRegistration'){
    if(pendingRegistrationUser!==user)throw Error('서비스 계정이 변경되었습니다.');
    return registration(user,data);
   }
   return registration(user);
  }
  await ready();
  if(sessionEpoch!==store.root.session.epoch)throw Error('서비스 계정이 변경되었습니다.');
  if(Object.hasOwn(membershipActions,action)){
   const endpoint=membershipActions[action], [provider]=endpoint.split('/');
   if(!state.firebaseUser || !state.membershipProviders?.includes(provider))return unavailable();
   const value=await requestMembership(endpoint,data,state.firebaseUser);
   applyMembershipResult(value);
   return value;
  }
  if(action==='getNotices')return api('notices');
  if(action==='getUserData'){
   if(data?.membershipClaimsOnly)return prepareMembershipEntry({claimsOnly:true});
   await prepareMembershipEntry();
   if(sessionEpoch!==store.root.session.epoch)throw Error('서비스 계정이 변경되었습니다.');
   return inventorySnapshot();
  }
  if(action==='clearUserData')return clearInventory();
  if(action==='deleteLocation')return changeLocation('delete',data);
  if(action==='addLocation')return changeLocation('add',data);
  if(action==='mergeLocation')return changeLocation('merge',data);
  if(action==='renameLocation')return changeLocation('rename',data);
  if(action==='moveLocation')return changeLocation('move',data);
  if(action==='checkSheet'){
   const query=new URLSearchParams(params).toString();
   return settingsApi(action+(query?'?'+query:''),data??undefined);
  }
  if(['migrateFromData','migrateFromSheet'].includes(action)){
   const token=state.token, search=new URLSearchParams(params);
   if(data!=null)search.set('inventoryView',state.inventoryCsvReferences?'delta-v2':'delta');
   const query=search.toString();
   const value=await api(action+(query?'?'+query:''),data??undefined);
   if(token===state.token && value.success && (data!=null || value.importRequest?.status==='completed') && !applyImportDelta(value))inventoryRefresh++;
   return value;
  }
  if(action==='getRamMemoryStats')return {success:true};
  if(action==='searchCardByName'){
   if(params.cid)return searchResult(await ensureCard(params.cid),undefined,params.matchedNumber);
   await loadMatchingCards(params.name||'',card=>!Array.isArray(card.localizations) || hasName(card,params.name));
   return searchResult(state.cards.find(card=>hasName(card,params.name)));
  }
  if(action==='searchCardByNo'){
   if(params.cid && params.printingId){
    const card=await ensureCard(params.cid);
    return searchResult(printingById(card,params.printingId)?card:null,params.cardNo,null,params.printingId);
   }
   let candidates=state.cards.filter(c=>!c.projectionOnly&&registrationPrintings(c,params.cardNo).length);
   if(!candidates.length){
    const number=String(params.cardNo||'').trim();
    await loadMatchingCards(number,card=>!Array.isArray(card.matchedNumbers)
     || card.matchedNumbers.some(code=>sameCatalogNumber(code,number)));
    candidates=state.cards.filter(c=>!c.projectionOnly&&registrationPrintings(c,number).length);
   }
   return searchResult(candidates.length===1?candidates[0]:null,params.cardNo);
  }
  if(action==='getCardMetadata'){
   const cid=params.cid || (await search(params.name||params.cardNo||'',{limit:100})).cards[0]?.cid;
   return cid ? metadata(await ensureCard(cid,{detailRequest:params.detailRequest})) : {success:false};
  }
  if(action==='getCardsMetaBatch'){const cards=await Promise.all((data?.cids||[]).map(ensureCard));return {success:true,results:Object.fromEntries(cards.map(c=>[c.cid,metadata(c).info]))};}
  if(action==='resolveCardNames')return {success:true,results:Object.fromEntries((data?.names||[]).map(name=>[name,state.cards.filter(c=>c.name===name).map(c=>c.cid)])),numberResults:Object.fromEntries((data?.numbers||[]).map(number=>[number,state.cards.filter(c=>c.printings.some(p=>numberKey(p)===number)).map(c=>({cid:c.cid,name:c.name}))])),metadata:Object.fromEntries(state.cards.map(c=>[c.cid,metadata(c).info]))};
  if(action==='addCards')return addCards(data.rows);
  if(['moveCards','discardCards'].includes(action))return management(action,data);
  if(action==='updateUserSettings'){
   const token=state.token,epoch=store.root.session.epoch,settings=data?.settings||{};
   const value=await api('preferences',settings);
   if(token===state.token && epoch===store.root.session.epoch && value.preferences){
    const applied=Object.fromEntries(Object.keys(settings).filter(key=>Object.hasOwn(value.preferences,key)).map(key=>[key,value.preferences[key]]));
    state.preferences={...state.preferences,...applied};
   }
   return {success:true};
  }
  if(action==='updateNickname'){
   const value=await api('profile',{nickname:data?.nickname||params.nickname});
   if(sessionEpoch!==store.root.session.epoch)throw Error('서비스 계정이 변경되었습니다.');
   state.profile={...state.profile,...value.profile};
   return {success:true,nickname:state.profile.nickname};
  }
  if(action==='searchPack'){
   const {packs}=await api('packs?'+new URLSearchParams({name:params.packName||''}),undefined,{includeToken:false});
   const filtered=params.locale?packs.filter(pack=>pack.locale===params.locale):packs;
   const found=filtered.length?filtered:packs;
   if(!found.length)return {isError:true,message:'수록 목록이 확정된 팩을 찾을 수 없습니다.'};
   if(found.length===1){
    const p=found[0];return {success:true,packId:p.pid,packName:p.name,totalCards:p.totalCards,validLocale:p.locale,message:`수록된 카드 ${p.totalCards}장 발견`};
   }
   return {success:true,isMultiple:true,packName:params.packName,totalCards:Math.max(...found.map(p=>p.totalCards)),
    foundLocales:found.map(p=>({locale:p.locale,targetUrl:p.pid,totalCards:p.totalCards})),message:'발매 국가 선택'};
  }
  if(action==='getPackCids'||action==='crawlPackCardsBatch'){
   const offset=Number(params.offset||0);
   const detail=action==='crawlPackCardsBatch';
   const locale=params.locale||'ko';
   if(!detail)return api('packs/'+encodeURIComponent(params.packId)+'/cids?'+new URLSearchParams({locale,offset}),undefined,{includeToken:false});
   const value=data?.packPage || await fetchPackPage(params.packId,locale,offset,data?.signal);
   data?.signal?.throwIfAborted();
   for(const card of value.cards){
    putCard(card);
   }
   index();
   return {success:true,cards:value.cards.map((card,i)=>{
    const selected=card.packPrintings[0];
    const printing=card.printings.find(p=>p.id===selected.id);
    return {index:offset+i,cid:card.cid,name:card.name,printingId:printing.id,
     cardNo:registrationNumberOptions(card,[printing])[0].text,info:metadata(card).info};
   }),nextOffset:offset+value.cards.length,isDone:offset+value.cards.length>=value.total};
  }
  if(action==='searchDeck'||action==='getDeckCards'){
   const appCheck=state.auth==='demo'?undefined:await getRegistrationAppCheck();
   return api(action+'?'+new URLSearchParams(params),undefined,{appCheck});
  }
  if(action==='searchCardByImage'){
   const signal=AbortSignal.timeout(45000);
   const appCheck=localPhotoPreview ? await getPreviewPhotoAppCheckToken(signal) : await getRegistrationAppCheck(signal);
   return api(action,data,{includeToken:false,appCheck,signal});
  }
  return unavailable();
 }
 return {inventoryCardLabel,inventoryPrintingLabel,state,store,ready,login,loginFirebase,registration,dispatch,request,stopWatchingInventory,snapshot,inventoryRarityLabel,inventoryCsvEntry,metadata,artSlot,getCardNumberLocale,registrationOptions,registrationSuggestions,registrationNumberCards,registrationNumber,search,rememberSearchResults,catalogSuggestions,getCachedCardSuggestions,getCachedLocalCardSuggestions,getCachedMainSuggestions,resolveMainSuggestions,ensureCard,resolveDeckCardIds,lookupPhotoCardNames,prepareMembershipEntry,requestMembership,applyMembershipResult,packSuggestions,fetchPackPage,
  isQualifiedNumber:value=>state.cards.some(card=>card.printings.some(printing=>matchesNumber(printing,value)))};
})();
let registrationAppCheck;
let previewPhotoAppCheck;
let loginAppCheckWarmup;
let catalogAppCheckPending;
let catalogAppCheckScheduled=false;
let catalogIntent=false;
let catalogIntentScheduled=false;
let catalogRequestStarted=false;
let appCheckRequested=false;
// 첫 입력과 결과 표시에 우선순위를 두고 백그라운드 발급만 늦춘다.
const CATALOG_APP_CHECK_DELAY_MS=1500;
const CATALOG_INTENT_DELAY_MS=400;
const loadedFirebaseScripts=new Map();
const preloadedFirebaseScripts=new Set();
const firebaseScripts=Object.freeze({app:'/__/firebase/13.0.0/firebase-app-compat.js',
 auth:'/__/firebase/13.0.0/firebase-auth-compat.js',appCheck:'/__/firebase/13.0.0/firebase-app-check-compat.js',config:'/__/firebase/init.js'});
const hasDefaultFirebaseApp=sdk=>Boolean(sdk?.apps?.some(app=>app.name==='[DEFAULT]'));
const googleApiLoaderUrl='https://apis.google.com/js/api.js';
function prepareFirebaseSdkDownloads(){
 if(portfolioDemo || !productionHost || root.YgoDiscordPopup?.isCallback)return;
 const sdk=root.firebase,paths=[
  !sdk && firebaseScripts.app,
  !sdk?.auth && firebaseScripts.auth,
  !sdk?.appCheck && firebaseScripts.appCheck,
  !hasDefaultFirebaseApp(sdk) && firebaseScripts.config,
 ];
 for(const path of paths)if(path&&!preloadedFirebaseScripts.has(path)){
  if(document.querySelector?.(`link[rel="preload"][as="script"][href="${path}"]`))continue;
  const link=document.createElement('link');link.rel='preload';link.as='script';link.href=path;
  preloadedFirebaseScripts.add(path);document.head.append(link);
 }
}
function loadFirebaseScript(path,source=path){
 if(!loadedFirebaseScripts.has(path)){
  const loading=downloadFirebaseScript(source,document).catch(error=>{loadedFirebaseScripts.delete(path);throw error;});
  loadedFirebaseScripts.set(path,loading);
 }
 return loadedFirebaseScripts.get(path);
}
function downloadFirebaseScript(source,target){
 return new Promise((resolve,reject)=>{
  const script=target.createElement('script');
  const failed=()=>{clearTimeout(timer);script.remove();reject(Error('앱 인증 도구를 불러오지 못했습니다.'));};
  const timer=setTimeout(failed,30000);
  script.src=source;
  script.onload=()=>{clearTimeout(timer);resolve();};
  script.onerror=failed;
  target.head.append(script);
 });
}
function prepareRegistrationAppCheck(){
 registrationAppCheck ||= (async()=>{
  if(!root.firebase)await loadFirebaseScript(firebaseScripts.app);
  if(!root.firebase.appCheck)await loadFirebaseScript(firebaseScripts.appCheck);
  if(!hasDefaultFirebaseApp(root.firebase))await loadFirebaseScript(firebaseScripts.config);
  const check=root.firebase.appCheck();
  if(!root.YgoAuthBootstrap?.appCheckStarted){
   if(typeof IS_LOCAL_DEV!=='undefined' && IS_LOCAL_DEV && root.FIREBASE_APPCHECK_DEBUG_TOKEN===undefined)root.FIREBASE_APPCHECK_DEBUG_TOKEN=true;
   // 자동 갱신은 보호 요청이 토큰을 확보한 뒤에만 켠다.
   check.activate(new root.firebase.appCheck.ReCaptchaEnterpriseProvider('6Le3FaksAAAAAFE9lMsuyGfgTkvNaVzrThMUthe3'),false);
  }
  // SDK가 자동 갱신한 증명도 같은 공개 조회 메모리에 반영한다.
  if(productionHost && !portfolioDemo){
   try{check.onTokenChanged?.(result=>rememberCatalogAppCheck(result?.token));}
   catch(_){} // 구독할 수 없어도 로그인과 직접 발급은 유지한다.
  }
  return check;
 })().catch(error=>{registrationAppCheck=undefined;throw error;});
 return registrationAppCheck;
}
let lastLoginConnectionIntent=-Infinity;
function prepareLoginConnection(refresh=false){
 if(!client.state.directLoginRead)return;
 const previous=document.getElementById('login-api-preconnect'),now=performance.now();
 // 초기 힌트와 별개로 로그인 의도 때 갱신한다. 모달 열기·즉시 클릭의 중복만 묶는다.
 if(previous && (!refresh || now-lastLoginConnectionIntent<1000))return;
 try{
  const connection=document.createElement('link');connection.id='login-api-preconnect';connection.rel='preconnect';
  connection.href=directLoginOrigin;connection.crossOrigin='anonymous';
  if(previous)previous.replaceWith(connection);else document.head.appendChild(connection);
  if(refresh)lastLoginConnectionIntent=now;
 }catch(_){} // 선택적 연결 힌트가 로그인 진행을 막지 않는다.
}
let loginServerPreparation;
function prepareLoginServer(){
 if(!client.state.directLoginRead || loginServerPreparation)return;
 try{
  // 공개 환경 확인으로 기동만 유도한다. 개인 데이터·권한 확인은 기존 보호 조회에서 수행한다.
  const pending=fetch(directLoginOrigin+'/api/v2/environment',{
   method:'GET',mode:'cors',credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',
   signal:AbortSignal.timeout(5000),
  }).then(response=>response.arrayBuffer()).catch(()=>{});
  loginServerPreparation=pending;
  pending.finally(()=>{if(loginServerPreparation===pending)loginServerPreparation=null;});
 }catch(_){} // 준비 실패·시간 초과를 OAuth 실패로 전파하지 않는다.
}
let lastGoogleConnection=-Infinity,googleModulePending=false;
function refreshGoogleConnections(){
 if(!productionHost || performance.now()-lastGoogleConnection<10000)return;
 try{
  for(const link of document.head.querySelectorAll('link[data-auth-connection]'))link.replaceWith(link.cloneNode());
  lastGoogleConnection=performance.now();
 }catch(_){} // 연결 힌트는 선택 사항이다.
}
const authHelperHints=new Map();
function prefetchAuthHelpers(){
 // 인증 문서나 사용자별 URL은 요청하지 않는다. 동일 출처의 공개 스크립트만 HTTP 캐시에 준비한다.
 try{
  if(root.navigator?.connection?.saveData)return;
  const now=performance.now();
  for(const name of ['iframe.js','experiments.js','handler.js']){
   const previous=authHelperHints.get(name);
   if(previous && now-previous.at<30*60*1000)continue;
   const link=document.createElement('link');
   link.rel='prefetch';
   link.href=root.location.origin+'/__/auth/'+name;
   link.referrerPolicy='no-referrer';
   link.onerror=()=>{
    if(authHelperHints.get(name)?.link===link)authHelperHints.delete(name);
    link.remove();
   };
   previous?.link.remove();
   document.head.append(link);
   authHelperHints.set(name,{link,at:now});
  }
 }catch(_){} // 힌트 지원 여부와 무관하게 Firebase의 기본 로딩 경로를 유지한다.
}
async function prepareGooglePopup(auth){
 if(typeof root.gapi?.load!=='function')await loadFirebaseScript(googleApiLoaderUrl);
 if(loginInProgress || auth.currentUser || serviceLoginFailureCode || googleModulePending ||
    root.gapi?.iframes?.Iframe || typeof root.gapi?.load!=='function')return;
 // 라이브러리만 준비한다. 인증 iframe과 팝업은 Firebase에서 생성한다.
 googleModulePending=true;
 const done=()=>{googleModulePending=false;};
 try{root.gapi.load('gapi.iframes',{callback:done,onerror:done,timeout:10000,ontimeout:done});}
 catch(_){done();}
}
let observedLoginButton;
function observeSettingsLogin(){
 const button=document.getElementById('settings-google-login-btn');
 if(!button || button===observedLoginButton)return;
 observedLoginButton=button;
 button.addEventListener('pointerenter',prepareSignIn);
 button.addEventListener('focus',prepareSignIn);
 try{
  if(root.IntersectionObserver)new root.IntersectionObserver(entries=>{
   if(!button.closest('[inert]') && entries.some(entry=>entry.isIntersecting && entry.intersectionRatio>0))prepareSignIn();
  },{threshold:0.01}).observe(button);
 }catch(_){} // 화면 관찰이 불가능해도 포인터와 키보드로 준비할 수 있다.
}
function prepareSignIn(){
 // 환경 확인에 성공한 로그인 화면에서만 준비하며, 실패 안내에는 재발급을 걸지 않는다.
 if(!authEnvironment || loginInProgress || registrationCheckPending || pendingServiceAuthUser || serviceLoginFailureCode)return;
 return authEnvironment.then(auth=>{
  if(auth && !auth.currentUser && client.state.auth==='firebase'){
   prepareLoginConnection(true);
   if(productionHost && !loginInProgress){
    refreshGoogleConnections();
    void prepareGooglePopup(auth).catch(()=>{});
    prefetchAuthHelpers();
   }
   return prepareRegistrationAppCheck();
  }
 }).catch(()=>{});
}
// 측정용 탭에서만 고정 분류와 숫자를 남긴다. 요청 주소·검색어·증명 원문은 출력하지 않는다.
function reportCatalogTiming(path,attached,res){
 try{
  const kind=path.startsWith('packs')?'pack':path.startsWith('search')?'search':'card';
  const timing=res.headers.get('Server-Timing')||'';
  const check=/(?:^|,\s*)appcheck(?:_(missing|failed|pending|skipped))?;dur=([\d.]+)/.exec(timing);
  const api=/(?:^|,\s*)api;dur=([\d.]+)/.exec(timing);
  root.console.info('[YGO catalog timing] '+JSON.stringify({kind,attached,status:res.status,
   check:check?(check[1]||'verified'):'unknown',checkMs:check && !check[1]?Number(check[2]):null,apiMs:api?Number(api[1]):null}));
 }catch(_){} // 진단 실패는 조회 결과에 영향을 주지 않는다.
}
function isPublicCatalogRequest(endpoint,body){
 if(body!==undefined)return endpoint==='catalog/registration' && body?.includeDetails!==true;
 return endpoint==='search' || endpoint==='catalog' || endpoint==='packs' || endpoint==='packs/suggestions'
  || (endpoint.startsWith('cards/') && isCatalogCid(endpoint.slice(6)))
  || /^packs\/[a-z0-9-]{1,40}\/(cards|cids)$/i.test(endpoint);
}
// exp는 전송을 중단할 시점에만 사용한다. 신뢰 여부는 서버의 Admin SDK가 판단한다.
const catalogExpiryKey='synapse-catalog-appcheck-exp-v1';
const catalogExpiryMargin=30000;
let catalogProof;
// 만료 시각은 SDK 호출 시점만 결정한다. 캐시가 지워졌으면 신규 발급될 수 있다.
function cachedCatalogExpiry(){
 try{
  const expires=Number(root.localStorage.getItem(catalogExpiryKey));
  if(Number.isSafeInteger(expires) && expires>Date.now()+catalogExpiryMargin)return expires;
 }catch(_){}
}
function forgetCatalogExpiry(expires){
 try{
  if(root.localStorage.getItem(catalogExpiryKey)===String(expires))root.localStorage.removeItem(catalogExpiryKey);
 }catch(_){}
}
function rememberCatalogAppCheck(token){
 if(!productionHost || portfolioDemo || catalogProof?.token===token)return;
 catalogProof=undefined;
 if(typeof token!=='string' || token.length>8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token))return;
 try{
  const payload=token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/');
  const {exp}=JSON.parse(atob(payload));
  const expires=exp*1000;
  if(!Number.isSafeInteger(exp) || !Number.isSafeInteger(expires) || expires<=Date.now())return;
  catalogProof={token,expires};
  if(catalogTiming && expires>Date.now()+catalogExpiryMargin)markCatalogStart('usable');
  if(expires>Date.now()+catalogExpiryMargin && preparedCatalogSearch?.onProof){
   const run=preparedCatalogSearch.onProof;
   preparedCatalogSearch.onProof=null;
   queueMicrotask(run);
  }
  if(expires>Date.now()+catalogExpiryMargin && cachedCatalogExpiry()!==expires){
   root.localStorage.setItem(catalogExpiryKey,String(expires));
  }
 }catch(_){} // 읽을 수 없는 증명은 공개 요청에 재사용하지 않는다.
}
function readyCatalogAppCheck(){
 if(!catalogProof)return;
 const remaining=catalogProof.expires-Date.now();
 if(remaining>catalogExpiryMargin)return catalogProof.token;
 // 만료 직전에는 SDK도 같은 토큰을 돌려줄 수 있으므로 실제 만료까지 첨부만 생략한다.
 if(remaining>0)return;
 catalogProof=undefined;
 // 만료 시 첫 조회는 즉시 보내고 이후 조회를 위해 SDK 캐시를 다시 확인한다.
 if(!catalogAppCheckPending)startCatalogAppCheck();
}
function startCatalogAppCheck(expectedExpiry){
 appCheckRequested=true;
 if(catalogTiming)markCatalogStart('prepare',expectedExpiry?'restore_hint':'no_hint');
 catalogAppCheckPending=prepareRegistrationAppCheck().then(()=>{
  if(catalogTiming)markCatalogStart('sdk_request');
  return getApiAppCheckToken(false);
 });
 const clear=()=>{catalogAppCheckPending=undefined;};
 catalogAppCheckPending.then(token=>{
  if(catalogTiming)markCatalogStart('sdk_end','success');
  rememberCatalogAppCheck(token);
  clear();
 },()=>{
  if(catalogTiming)markCatalogStart('sdk_end','failure');
  if(expectedExpiry)forgetCatalogExpiry(expectedExpiry);
  clear();
 });
}
// 발급은 SDK에 맡기며 공개 조회는 이 작업을 기다리지 않는다.
function scheduleCatalogAppCheck(intent=false){
 if(catalogTiming && intent)markCatalogStart('intent');
 if(!productionHost || portfolioDemo || appCheckRequested || root.YgoDiscordPopup?.isCallback ||
    root.navigator?.connection?.saveData)return;
 if(intent)catalogIntent=true;
 if(client.state.auth!=='firebase' || initialAuthPending || !preparedFirebaseAuth ||
    preparedFirebaseAuth.currentUser)return;
 if(!catalogIntent){
  const path=location.pathname.replace(/\/$/,'');
  const registration=path==='/manage' && (new URLSearchParams(location.search).get('tab')||'add')==='add';
  if((path && path!=='/search' && !registration) || !document.getElementById('card-search'))return;
 }
 const start=expectedExpiry=>{
  if(document.hidden || appCheckRequested || loginInProgress || registrationCheckPending ||
     serviceLoginFailureCode || !preparedFirebaseAuth || preparedFirebaseAuth.currentUser){
   catalogAppCheckScheduled=false;
   return;
  }
  startCatalogAppCheck(expectedExpiry);
 };
 // 유효한 SDK 캐시가 예상될 때에는 UI 준비보다 먼저 복원한다.
 const cached=cachedCatalogExpiry();
 if(cached)return start(cached);
 // 검색창을 열고 바로 조회하지 않은 경우에만 유휴 시간에 앞당긴다.
 // 이미 검색이 시작됐다면 원래의 지연 예약을 유지한다.
 if(catalogIntent && !catalogIntentScheduled && !catalogRequestStarted){
  catalogIntentScheduled=true;
  serviceUiReady.then(()=>setTimeout(()=>{
   const run=()=>{
    catalogIntentScheduled=false;
    if(!catalogRequestStarted)start();
   };
   if(root.requestIdleCallback)root.requestIdleCallback(run,{timeout:500});
   else run();
  },CATALOG_INTENT_DELAY_MS)).catch(()=>{catalogIntentScheduled=false;});
 }
 if(catalogAppCheckScheduled)return;
 catalogAppCheckScheduled=true;
 serviceUiReady.then(()=>{
  if(catalogTiming)markCatalogStart('ui_ready');
  if(appCheckRequested)return;
  const expires=cachedCatalogExpiry();
  if(expires)return start(expires);
  setTimeout(()=>{
   if(appCheckRequested)return;
   if(root.requestIdleCallback)root.requestIdleCallback(()=>start(),{timeout:1000});
   else start();
  },CATALOG_APP_CHECK_DELAY_MS);
 }).catch(()=>{catalogAppCheckScheduled=false;});
}
function getRegistrationAppCheck(signal,forceRefresh=false){
 appCheckRequested=true;
 if(forceRefresh){
  if(catalogProof)forgetCatalogExpiry(catalogProof.expires);
  catalogProof=undefined;
 }
 const pending=!forceRefresh && catalogAppCheckPending;
 return awaitApiPreparation(prepareRegistrationAppCheck().then(async check=>{
  const token=await (pending || getApiAppCheckToken(forceRefresh));
  if(!pending)rememberCatalogAppCheck(token);
  check.setTokenAutoRefreshEnabled?.(true);
  return token;
 }),signal);
}

function artworkRequestSignal(cancelSignal) {
 const timeout=AbortSignal.timeout(32000);
 if(!cancelSignal || cancelSignal.aborted)return cancelSignal || timeout;
 if(AbortSignal.any)return AbortSignal.any([timeout,cancelSignal]);
 const controller=new AbortController();
 for(const source of [timeout,cancelSignal]){
  source.addEventListener('abort',()=>controller.abort(source.reason),{once:true,signal:controller.signal});
 }
 return controller.signal;
}

// 로그인 쿠키나 ID 토큰은 사용하지 않는다. 체험 화면도 공개 판본만 요청한다.
async function requestArtworkUrls(paths, cancelSignal) {
 const signal=artworkRequestSignal(cancelSignal);
 const headers={'Content-Type':'application/json'};
 if(productionHost || localArtworkPreview)headers['X-Firebase-AppCheck']=await getRegistrationAppCheck(signal);
 let refreshed=false,backedOff=false;
 for(;;){
  signal.throwIfAborted();
  const response=await fetch('/api/v2/artwork-urls',{method:'POST',credentials:'omit',redirect:'error',
   cache:'no-store',signal,headers,body:JSON.stringify({paths})});
  if(response.ok)return response.json();
  if(response.status===401 && !refreshed){
   refreshed=true;
   headers['X-Firebase-AppCheck']=await getRegistrationAppCheck(signal,productionHost || localArtworkPreview);
   continue;
  }
  if(response.status===429 && !backedOff){
   // 프록시의 10초 차단과 최대 64장에 대한 서버 버킷 회복 시간(13초)을 고려한다.
   backedOff=true;
   const delay=Number(response.headers.get('retry-after')??10);
   if(delay>0 && delay<=13){
    await awaitApiPreparation(new Promise(resolve=>setTimeout(resolve,delay*1000+Math.floor(Math.random()*250))),signal);
    continue;
   }
  }
  throw Error('ARTWORK_GRANT_UNAVAILABLE');
 }
}

function getPreviewPhotoAppCheckToken(signal){
 previewPhotoAppCheck ||= (async()=>{
  const photoFirebase='/__photo/firebase';
  const appScript=photoFirebase+'/13.0.0/firebase-app-compat.js';
  const appCheckScript=photoFirebase+'/13.0.0/firebase-app-check-compat.js';
  const response=await fetch(photoFirebase+'/init.json');
  if(!response.ok)throw Error('사진 검색용 앱 인증 설정을 불러오지 못했습니다.');
  const config=await response.json();
  if(!config.appId||!config.projectId||!config.apiKey)throw Error('사진 검색용 앱 인증 설정을 확인해 주세요.');
  let app;
  try{
   if(!root.firebase)await loadFirebaseScript(firebaseScripts.app,appScript);
   if(!root.firebase.appCheck)await loadFirebaseScript(firebaseScripts.appCheck,appCheckScript);
   if(root.FIREBASE_APPCHECK_DEBUG_TOKEN===undefined)root.FIREBASE_APPCHECK_DEBUG_TOKEN=true;
   app=root.firebase.initializeApp(config,'preview-photo-search');
   const check=app.appCheck();
   check.activate(new root.firebase.appCheck.ReCaptchaEnterpriseProvider('6Le3FaksAAAAAFE9lMsuyGfgTkvNaVzrThMUthe3'),false);
   return check;
  }catch(error){
   await app?.delete();
   throw error;
  }
 })().catch(error=>{previewPhotoAppCheck=undefined;throw error;});
 return awaitApiPreparation(previewPhotoAppCheck.then(check=>getApiAppCheckToken(false,check)),signal);
}

// 사진 후보의 표시 키는 지역별 원화와 일치해야 한다. 화면의 선택 순번은 지역에 따라 달라진다.
function photoArtworkSource(source,cid,ciid,key){
 return source.released && source.ciid===Number(ciid) && key===[cid,source.locale,source.ciid].join(':');
}
function activePhotoPrintings(card){
 const active=new Set(card.variants.filter(v=>v.isActive!==false).map(v=>v.printingId));
 return card.printings.filter(p=>active.has(p.id)&&p.number);
}
function photoPrintingFits(card,printing,item){
 return !item.artworkKey||card.variants.some(v=>v.printingId===printing.id&&v.isActive!==false&&
  card.artworks.some(a=>a.sources.some(s=>s.id===v.artworkSourceId&&photoArtworkSource(s,card.cid,item.ciid,item.artworkKey))));
}
async function photoNumberOptions(candidates){
 // 일부 후보 조회가 실패하면 나머지를 유일한 일치로 오인하지 않는다.
 return Promise.all(candidates.slice(0,3).map(async(item,index)=>{
  const card=await client.ensureCard(String(item.cid));
  const numbers=new Set(),blocked=new Set();
  for(const printing of activePhotoPrintings(card)){
   const number=printing.number.toUpperCase();
   if(numbers.has(number)||!photoPrintingFits(card,printing,item))blocked.add(number);
   numbers.add(number);
  }
  return {index,cid:String(item.cid),numbers:[...numbers],blocked};
 }));
}
async function photoPrintingNumber(item,readings=[]){
 if(!item?.cid||(!item.artworkKey&&!readings.length))return null;
 const card=await client.ensureCard(String(item.cid)).catch(()=>null);
 if(!card)return null;
 // 원본의 전체 번호가 선택한 CID의 활성 수록 한 건과 일치해야 한다.
 if(readings.length){
  const available=activePhotoPrintings(card);
  let matches=available.filter(p=>readings.includes(p.number.toUpperCase()));
  if(!matches.length){
   const confirmed=root.PhotoCardOCR?.confirmNumber?.(readings,available.map(p=>p.number.toUpperCase()));
   if(confirmed)matches=available.filter(p=>p.number.toUpperCase()===confirmed);
  }
  if(matches.length>1)return null;
  if(matches.length===1){
   const printing=matches[0];
   if(!photoPrintingFits(card,printing,item))return null;
   return printing.number;
  }
 }
 if(!item.artworkKey)return null;
 const sources=card.artworks.flatMap(art=>art.sources)
  .filter(s=>photoArtworkSource(s,card.cid,item.ciid,item.artworkKey));
 if(sources.length!==1)return null;
 const ids=new Set(card.variants.filter(v=>v.artworkSourceId===sources[0].id).map(v=>v.printingId));
 if(ids.size!==1)return null;
 const printing=card.printings.find(p=>ids.has(p.id));
 return printing?.locale===sources[0].locale ? printing.number||null : null;
}
function applyPhotoIllustration(input,item,preserveRarities=false){
 const card=client.state.cards.find(candidate=>candidate.cid===String(item.cid));
 if(!card)return;
 const container=getActiveContainer(input);
 const rowData=JSON.parse(container?.dataset.cardData||'{}');
 if(String(rowData.linkData?.id)!==String(item.cid))return;
 const art=card.artworks.filter(candidate=>item.artworkSlot
   ? client.artSlot(card,{artworkId:candidate.id})===String(item.artworkSlot)
   : candidate.sources.some(source=>item.artworkKey
      ? photoArtworkSource(source,card.cid,item.ciid,item.artworkKey)
      : source.imageCiid===Number(item.ciid)&&source.imageVariant==='base'));
 if(art.length!==1)return;
 if(preserveRarities && rowData.registrationSelection?.printingId){
  // 일러스트 추정으로 사용자가 선택할 수 있는 레어도를 줄이지 않는다.
  const variants=card.variants.filter(v=>v.printingId===rowData.registrationSelection.printingId&&v.isActive!==false);
  const available=new Set(variants.filter(v=>v.artworkId===art[0].id).map(v=>v.rarityId));
  if(variants.some(v=>!available.has(v.rarityId)))return;
 }
 applyPageCardDataToRows({...rowData,photoArtworkId:art[0].id},container);
}
const CATALOG_SEARCH_PAGE_SIZE = 100;
const CATALOG_SEARCH_PREPARE_MS = 180;
const CATALOG_SEARCH_TIMEOUT_MS = 5000;
const CATALOG_SEARCH_PREPARED_TTL_MS = 30000;
let preparedCatalogSearch;

// 현재 입력 하나에만 연결한다. 발급하지 않으며 검색 실행과 기존 180ms 타이머도 막지 않는다.
function whenCatalogProofReady(entry,run){
 if(!entry || !productionHost || portfolioDemo)return;
 if(readyCatalogAppCheck())return run();
 entry.onProof=()=>{
  if(entry===preparedCatalogSearch && matchesPreparedCatalogSearch(entry,entry.query,UIStore.currentRegion || 'ko'))run();
 };
}

function matchesPreparedCatalogSearch(entry, query, locale) {
 return entry?.query === query && entry.locale === locale && !entry.controller.signal.aborted
  && (!entry.response || Date.now() < entry.expiresAt);
}

function startPreparedCatalogSearch(entry, input) {
 if (preparedCatalogSearch !== entry || entry.response) return;
 const { query, locale } = entry;
 if (!input || document.activeElement !== input || input.value.trim() !== query
     || !matchesPreparedCatalogSearch(entry, query, UIStore.currentRegion || 'ko')) {
  preparedCatalogSearch = undefined;
  entry.started(null);
  return;
 }
 clearTimeout(entry.timer);
 entry.expiresAt = Date.now() + CATALOG_SEARCH_TIMEOUT_MS;
 const timeout = setTimeout(() => entry.controller.abort(), CATALOG_SEARCH_TIMEOUT_MS);
 entry.response = client.search(query, { locale, limit: CATALOG_SEARCH_PAGE_SIZE, signal: entry.controller.signal, updateIndex: false, listRequest: 'prepare' })
  .then(result => {
   if (entry.controller.signal.aborted || !Array.isArray(result?.cards)) return null;
   entry.expiresAt = Date.now() + CATALOG_SEARCH_PREPARED_TTL_MS;
   return result;
  })
  .catch(() => null).finally(() => clearTimeout(timeout));
 entry.started(entry.response);
}

function prepareCatalogSearch(input, { composing = false, suggestionReady = false } = {}) {
 const query = composing ? '' : input?.value.trim() || '';
 const locale = UIStore.currentRegion || 'ko';
 if (matchesPreparedCatalogSearch(preparedCatalogSearch, query, locale)) {
  if (suggestionReady) startPreparedCatalogSearch(preparedCatalogSearch, input);
  return;
 }
 if (suggestionReady) return;
 clearTimeout(preparedCatalogSearch?.timer);
 preparedCatalogSearch?.started(null);
 preparedCatalogSearch?.controller.abort();
 preparedCatalogSearch = undefined;
 if (Array.from(query.replace(/\s/g, '')).length < 2) return;

 const entry = { query, locale, controller: new AbortController() };
 entry.summary = new Promise(resolve => { entry.started = resolve; });
 preparedCatalogSearch = entry;
 if(catalogTiming)markCatalogStart('input');
 entry.timer = setTimeout(() => startPreparedCatalogSearch(entry, input), CATALOG_SEARCH_PREPARE_MS);
}

async function loadCatalog(state,{isCurrent,onProgress,onComplete}){
 const locale = UIStore.currentRegion || 'ko';
 const normalizeName = globalThis.YgoCardNameAutocomplete.normalize;
 const queryName = normalizeName(state.query);
 const entry = preparedCatalogSearch;
 preparedCatalogSearch = undefined;
 clearTimeout(entry?.timer);
 entry?.started(null);
 const prepared = entry?.response && matchesPreparedCatalogSearch(entry, state.query, locale) ? entry : null;
 if (!prepared) entry?.controller.abort();
 state.pending=true;state.error='';const items=new Map();let after='0';
 try{do{
  let result = after === '0' && prepared ? await prepared.response : null;
  if (!isCurrent()) return;
  if (!result || !matchesPreparedCatalogSearch(prepared, state.query, UIStore.currentRegion || 'ko')) {
   result = await client.search(state.query, { locale, after, limit: CATALOG_SEARCH_PAGE_SIZE, updateIndex: false, listRequest: 'load' });
  }
  if (!isCurrent()) return;
  client.rememberSearchResults(result);
  for(const card of result.cards)items.set(card.cid,{
   cid:card.cid,name:card.name,nameMatch:card.matchedNames.length>0||String(card.cid)===state.query.trim(),
   exactName:card.matchedNames.find(name=>normalizeName(name)===queryName),
   numberMatch:card.matchedNumbers.length>0,number:card.matchedNumbers[0]||null
  });
  state.items=[...items.values()];onProgress(state);after=result.next;
 }while(after&&isCurrent());}
 catch(_){if(isCurrent())state.error='일부 카드 정보를 확인하지 못했습니다.';}
 finally{if(isCurrent()){state.pending=false;await onComplete(state);}}
}
const suggestionSequences = { desktop: 0, mobile: 0 };
function rememberSuggestionCids(candidates) {
 for(const {type,value:label,cid,numberName,koreanName} of candidates){
  if(cid)ClientCache.registerCid(cid,type==='name'?[label]:[numberName,koreanName].filter(Boolean),type==='number'?[label]:[]);
 }
}
async function prepareSuggestions(value, mobile, signal) {
 const key = mobile ? 'mobile' : 'desktop', sequence = ++suggestionSequences[key];
 if (!value?.trim()) return true;
 const locale = UIStore.currentRegion;
 const isCurrent = () => {
  const input = document.getElementById(mobile ? 'mobile-card-search' : 'card-search');
  return !signal?.aborted && sequence === suggestionSequences[key] && UIStore.currentRegion === locale
   && (!input || ((mobile ? input.value.trim() : input.value) === value && document.activeElement === input));
 };
 try {
  let local=root.YgoCardSuggestionIndex;
  let candidates=local?.get?.(value,undefined,5);
  // 초기 로딩 중 이미 도착한 워커 메시지와 우선 색인 처리를 한 번 양보한다.
  // 색인 완료를 기다리거나 기존 워커 조회 제한 시간을 다시 시작하지 않는다.
  if(candidates===undefined && (local?.status==='loading' || local?.status==='hot')
     && client.getCachedCardSuggestions(value)===undefined){
   await new Promise(resolve=>setTimeout(resolve,0));
   if(!isCurrent())return false;
   local=root.YgoCardSuggestionIndex;
   candidates=local?.get?.(value,undefined,5);
  }
  if(candidates===undefined && local?.canSearch(value)){
   candidates=client.getCachedLocalCardSuggestions(value,undefined,5) ?? await local.lookup(value,undefined,5,signal);
   if(candidates===undefined && isCurrent())candidates=local.get?.(value,undefined,5);
  }
  if(!isCurrent())return false;
  candidates ??= await client.catalogSuggestions(value,signal);
  if(!isCurrent())return false;
  // 색인이 있어도 Enter용 목록 검색 예약과 정확히 일치한 카드의 상세 준비는 유지한다.
  const entry=preparedCatalogSearch;
  let summary;
  if(candidates.length && candidates.every(item=>item.type==='name' && item.cid)
     && matchesPreparedCatalogSearch(entry,value.trim(),locale)
     && !client.getCachedMainSuggestions(candidates,locale)){
   const start=()=>{
    if(isCurrent())startPreparedCatalogSearch(entry,document.getElementById(mobile?'mobile-card-search':'card-search'));
   };
   // 최초 방문에서 복원할 증명도 진행 중인 발급도 없으면 후보 조회를 지연시키지 않는다.
   if(!productionHost || portfolioDemo || (!appCheckRequested && !cachedCatalogExpiry()))start();
   else whenCatalogProofReady(entry,start);
   if(!candidates.every(item=>local?.cardType?.(item.cid)) || candidates.some(item=>item.value===value.trim())){
    let timeout;
    try{
     summary=await Promise.race([entry.summary,new Promise(resolve=>{timeout=setTimeout(resolve,400);})]);
    }finally{clearTimeout(timeout);}
    if(!isCurrent())return false;
   }
  }
  const firstPage=term=>{
   if(!isCurrent() || entry!==preparedCatalogSearch || term!==value.trim()
      || !matchesPreparedCatalogSearch(entry,term,locale))return;
   startPreparedCatalogSearch(entry,document.getElementById(mobile?'mobile-card-search':'card-search'));
   return entry.response;
  };
  candidates = await client.resolveMainSuggestions(candidates, locale, signal, summary, value.trim(), firstPage);
  if(!isCurrent())return false;
  rememberSuggestionCids(candidates);
  return candidates;
 } catch (error) {
  if (isCurrent()) throw error;
  return false;
 }
}
async function resolveRecentCardPresentation(value, type, cid) {
 if (!['name', 'number'].includes(type) || !value) return null;
 const candidates = await client.resolveMainSuggestions([{ type, value, cid }], UIStore.currentRegion || 'ko');
 if (candidates.length !== 1) return null;
 const [card] = candidates;
 return { cid: card.cid, cardType: card.cardType, ...(card.numberName ? { displayName: card.numberName } : {}) };
}
const sqlGalleryGroups=new WeakMap();
function artworkImage(source, sameLocale = true) {
 if(!source)return null;
 const hash=source.imageAssetHash;
 if(typeof hash==='string' && /^[a-f0-9]{64}$/.test(hash) && /^[1-9]\d{0,17}$/.test(source.id)) {
  const overframe=source.overframe===true;
  return {id:`stored:${hash}${overframe?':overframe':''}`,url:`/api/v2/artwork-sources/${source.id}/${hash}.webp`,ciid:source.ciid,variant:'stored',overframe};
 }
 const hd=!localArtworkPreview && sameLocale?root.IllustrationImages?.resolveHdArts(source):null;
 if(hd?.kind==='art')return {id:`hd-arts:${hd.id}`,url:hd.url,ciid:source.ciid,variant:'hd-arts'};
 if(!Number.isInteger(source.imageCiid)||source.imageCiid<1||!['base','jp'].includes(source.imageVariant)){
  // 시험 카탈로그에 구형 연결이 없어도 운영에서는 소스 ID로 판본을 조회할 수 있다.
  if(!localArtworkPreview || !/^[1-9]\d{0,17}$/.test(source.id))return null;
  return {id:'source:'+source.id,url:'/api/v2/artwork-sources/'+source.id+'.webp',ciid:source.ciid,variant:'source'};
 }
 return {id:`image:${source.imageCiid}:${source.imageVariant}`,url:`/api/v2/artwork-sources/${source.id}.webp`,ciid:source.imageCiid,variant:source.imageVariant};
}
function sqlGalleryImages(card){
 if(!card)return [];if(sqlGalleryGroups.has(card))return sqlGalleryGroups.get(card);
 const groups=new Map();
 for(const source of card.artworks.flatMap(art=>art.sources)){
  const image=artworkImage(source);
  if(!image)continue;
  const {id}=image;
  const ciid=Number(source.ciid)||image.ciid;
  if(!groups.has(id))groups.set(id,{id,ciid,variant:image.variant,sources:[]});
  const group=groups.get(id);
  group.ciid=Math.min(group.ciid,ciid);
  if(!group.sources.some(s=>s.id===source.id))group.sources.push(source);
 }
 const result=[...groups.values()];
 sqlGalleryGroups.set(card,result);return result;
}
const sqlArtworkPreloads=new Map();

function inventoryArtworkInfo(cid, itemId) {
 const item = client.state.items.get(itemId);
 if (!item?.artworkSourceId || String(item.cid) !== String(cid)) return null;
 const card = client.store.root.catalog.cards.get(String(cid));
 const artwork = card?.artworks.find(art => art.id === item.artworkId);
 const source = artwork?.sources.find(source => source.id === item.artworkSourceId) ?? {
  id:item.artworkSourceId,cid:item.cid,locale:item.sourceLocale ?? item.locale,ciid:item.sourceCiid,
  imageCiid:item.sourceImageCiid,imageVariant:item.sourceImageVariant,
 };
 const image=artworkImage(source);
 return {locale:source.locale,ciid:source.ciid,overframe:source.overframe===true,
  status:image?'loaded':'error',url:image?.url ?? null};
}

function inventoryArtworkPreview(cid, itemId) {
 const info=inventoryArtworkInfo(cid,itemId);
 return info?.url ? {status:info.status,url:info.url,overframe:info.overframe} : null;
}

function inventoryArtworkUrl(cid, itemId) { return inventoryArtworkPreview(cid,itemId)?.url ?? null; }

function identifyOwnedRow(row) {
 const item=client.state.items.get(row[7]);
 if(!item?.printingId)return {printingKey:JSON.stringify(['original',row[0],row[1]])};
 const catalog=client.store.root.catalog.cards.get(String(item.cid));
 const number=client.inventoryPrintingLabel(catalog,item.printingId) || item.number || row[1];
 const illustration=catalog && item.artworkId ? client.artSlot(catalog,item) : row[5];
 return {printingKey:'printing:'+item.printingId,number,illustration,artworkKey:item.artworkSourceId,itemId:item.id};
}

function preloadArtwork(cid,id,options={}){
 // 사진 등록의 이름 일괄 조회에는 원화 정보가 없다. 같은 카드의 상세 조회 요청을 공유한다.
 if(options.photoRegistration || options.artworkKey){
  if(!isCatalogCid(String(cid)))return Promise.resolve({status:'error',url:null});
  return client.ensureCard(cid).then(full=>preloadSource(full,id,options),()=>({status:'error',url:null}));
 }
 const card=client.state.cards.find(c=>c.cid===String(cid));
 return preloadSource(card,id,options);
}
function preloadSource(card,id,options,previewImages){
 const group=options.gallery?sqlGalleryImages(card).find(g=>g.id===String(id)):null;
 const art=options.gallery?null:card?.artworks.find(a=>Number(client.artSlot(card,{artworkId:a.id}))===Number(id));
 const sources=options.artworkKey
  ? card?.artworks.flatMap(a=>a.sources).filter(s=>photoArtworkSource(s,card.cid,id,options.artworkKey))
  : options.gallery?group?.sources:art?.sources;
 const preferred=sources?.find(s=>s.locale===(UIStore.currentRegion||'ko'));
 const source=preferred||sources?.find(s=>artworkImage(s,Boolean(options.gallery)));
 const image=artworkImage(source,Boolean(preferred||options.gallery))
  || sources?.filter(s=>s.imageAssetHash).map(s=>artworkImage(s,false)).find(Boolean);
 if(!image)return Promise.resolve({status:'error',url:null});
 // 팩 일괄 등록 시 한 카드의 여러 지역에서 같은 원화를 쓰면 한 번만 미리 받습니다.
 // 실제 선택된 판본의 개별 조회는 기존 소스 주소를 유지합니다.
 if(previewImages?.has(image.id))return previewImages.get(image.id);
 const {url}=image;
 const cacheKey=url;
 if(!sqlArtworkPreloads.has(cacheKey))sqlArtworkPreloads.set(cacheKey,new Promise(resolve=>{
  const img=options.createImage?options.createImage():new Image();
  const finish=loaded=>{clearTimeout(timer);img.onload=img.onerror=null;if(!loaded)sqlArtworkPreloads.delete(cacheKey);resolve({status:loaded?'loaded':'error',url:loaded?url:null,...(loaded&&image.overframe?{overframe:true}:{})});};
  const timer=setTimeout(()=>finish(false),options.timeoutMs??(root.ArtworkAccess?42000:10000));
  img.onload=()=>finish(true);img.onerror=()=>finish(false);
  if(root.ArtworkAccess)root.ArtworkAccess.assign(img,url);
  else img.src=url;
 }));
 const pending=sqlArtworkPreloads.get(cacheKey);
 previewImages?.set(image.id,pending);
 return pending;
};
function galleryLabel(cid,id){
 const group=sqlGalleryImages(client.state.cards.find(c=>c.cid===String(cid))).find(g=>g.id===String(id));
 return group?IllustrationImages.label(group.ciid)+(group.variant==='jp'?' (_jp)':''):'';
};
async function galleryEntries(cid){
 const card=client.state.cards.find(c=>c.cid===String(cid));
 const locale=UIStore.currentRegion||'ko';
 const local=group=>group.sources.some(s=>s.released&&s.locale===locale);
 const groups=sqlGalleryImages(card).slice().sort((a,b)=>a.ciid-b.ciid||
  Number(local(b))-Number(local(a))||a.variant.localeCompare(b.variant));
 const loaded=await Promise.all(groups.map(async group=>({group,image:await preloadArtwork(cid,group.id,{gallery:true})})));
 return loaded.filter(({image})=>image.status==='loaded'&&image.url).map(({group})=>[group.id,new Set(group.sources.filter(s=>s.released).map(s=>['한국','일본','아시아','중국','영어권','독일','프랑스','이탈리아','스페인','포르투갈'][['ko','ja','ae','cn','en','de','fr','it','es','pt'].indexOf(s.locale)]).filter(Boolean))]);
};


function onSelectionChange(input) {
 if(UIStore.mode!=='add'||input.dataset.field!=='illust')return;
 const container=getActiveContainer(input),data=JSON.parse(container?.dataset.cardData||'{}');
 const card=client.state.cards.find(c=>c.cid===String(data.linkData?.id));
 const selection=data.registrationSelection;
 if(!selection)return;
 const artworkId=data.illustrationArtworks?.[input.dataset.raw] ?? null;
 data.registrationSelection={...selection,artworkId};
 if(data.photoArtworkId===artworkId)delete data.photoArtworkId;
 const serialized=JSON.stringify(data);
 container.dataset.cardData=serialized;
 const row=getRowFromInput(input);
 if(row && row!==container)row.dataset.cardData=serialized;
 const labels=[...new Set(card?.variants.filter(v=>v.printingId===selection.printingId&&v.artworkId===artworkId).map(v=>v.rarityId)||[])];
 const rare=container?.querySelector('[data-field="rare"]'),wrap=rare?.closest('.custom-select-wrapper');if(!wrap)return;
 wrap.dataset.options=JSON.stringify(labels.map(value=>({val:value,text:getLocalizedRarity(value)})));
 if(!labels.includes(rare.dataset.raw)){rare.value='';rare.dataset.raw='';}
 wrap.classList.toggle('no-option',labels.length===0);wrap.classList.toggle('single-option',labels.length===1);
 if(labels.length===1){rare.value=getLocalizedRarity(labels[0]);rare.dataset.raw=labels[0];}
 setupDropdownForField(rare,wrap);
}
let authEnvironment, firebaseLoginTask, preparedFirebaseAuth;
let initialAuthPending = false;
let restoringSession = false;
function setSessionRestoring(pending) {
 if (restoringSession === pending) return;
 restoringSession = pending;
 root.renderSessionLoading?.(pending);
}
// 화면 표시 전용이다. 실제 사용자와 권한은 Firebase와 서비스 API에서 확인한다.
const sessionHintKey = 'ygo_synapse_session_hint';
function hasSessionHint() {
 try {
  return root.localStorage.getItem(sessionHintKey) === '1';
 } catch (_) {
  return false;
 }
}
function rememberSession(user) {
 try {
  if (user) root.localStorage.setItem(sessionHintKey, '1');
  else root.localStorage.removeItem(sessionHintKey);
 } catch (_) {
  // 저장소 접근이 제한되어도 인증 복원은 계속한다.
 }
}
function discordReturnSession(user){
 if(!user || user!==client.state.firebaseUser || user!==root.firebase.auth().currentUser ||
    !client.state.membershipProviders?.includes('discord'))return null;
 const restore=firebaseLoginTask?.user===user ? firebaseLoginTask.promise : null;
 if(!restore && UserStore.user!==user)return null;
 const revision=authStateRevision;
 const isCurrent=()=>revision===authStateRevision && client.state.firebaseUser===user &&
  root.firebase.auth().currentUser===user && (!UserStore.user || UserStore.user===user);
 function requireRestoredOwner(){
  if(root.firebase.auth().currentUser!==user || (UserStore.user && UserStore.user!==user)){
   throw Object.assign(Error('서비스 계정이 변경되었습니다.'),{code:'DISCORD_SESSION_CHANGED'});
  }
  if(UserStore.user!==user || UserStore.inventorySyncStatus!=='ready'){
   throw Object.assign(Error('서비스 로그인을 복원하지 못했습니다.'),{code:'DISCORD_RESTORE_FAILED'});
  }
  if(revision!==authStateRevision || client.state.firebaseUser!==user){
   throw Object.assign(Error('서비스 계정이 변경되었습니다.'),{code:'DISCORD_SESSION_CHANGED'});
  }
 }
 return {
  user,
  isRestoring:()=>Boolean(restore && isCurrent() && UserStore.inventorySyncStatus!=='ready'),
  verify:proof=>client.requestMembership('discord/verify',proof,user,revision),
  async waitForInventory(){await restore;requireRestoredOwner();},
  apply(result){requireRestoredOwner();client.applyMembershipResult(result);},
 };
}
const productionHost = ['ygosynapse.com','ygo-synapse.web.app','ygo-synapse.firebaseapp.com'].includes(root.location.hostname);
const catalogTiming=productionHost && new URLSearchParams(location.search).get('catalogTiming')==='1';
// 페이지 첫 검색 진단 전용. 고정 단계와 상태만 기록하고 재검색·갱신은 누적하지 않는다.
const catalogStartMarks=catalogTiming?new Set():null;
function markCatalogStart(stage,state){
 try{
  if(!catalogStartMarks || catalogStartMarks.has(stage))return;
  catalogStartMarks.add(stage);
  root.performance.mark('ygo:catalog:'+stage+(state?':'+state:''));
 }catch(_){} // 지원하지 않는 브라우저에서도 인증과 검색은 계속한다.
}
// 파일만 먼저 받는다. SDK 실행·앱 초기화·인증/App Check는 검증된 환경의 기존 경로에서 시작한다.
prepareFirebaseSdkDownloads();
function connectProductionServices() {
 for(const name of ['auth-preconnect','analytics','advertising']){
  const template=document.querySelector(`template[data-unconnected-service="${name}"]`);
  if(!template)continue;
  const content=template.content.cloneNode(true);
  for(const inactive of content.querySelectorAll('script')){
   const script=document.createElement('script');
   for(const {name,value} of inactive.attributes)script.setAttribute(name,value);
   script.textContent=inactive.textContent;
   inactive.replaceWith(script);
  }
  template.replaceWith(content);
 }
}
function openFirebaseSession(user){
 if(root.firebase.auth().currentUser!==user)return Promise.reject(Error('서비스 계정이 변경되었습니다.'));
 if(firebaseLoginTask?.user===user)return firebaseLoginTask.promise;
 if(client.state.firebaseUser===user && (UserStore.user===user || pendingRegistrationUser===user))return Promise.resolve();
 setSessionRestoring(true);
 clearClientSession({preserveLogin:true});
 root.YgoInquiries?.reset();
 client.state.firebaseUser=user;
 client.store.root.session.phase='loading';
 registrationCheckPending=true;
 setServiceLoginPending(true);
 toggleLoginBtn();
 const task={user,revision:authStateRevision,timing:root.YgoLoginTiming?.start(),outcome:'superseded'};
 const current=()=>firebaseLoginTask===task && task.revision===authStateRevision && root.firebase.auth().currentUser===user;
 const read=()=>client.registration(user,undefined,{includeUserData:true});
 const statusTask=task.timing?task.timing.measure('registration_gate',read):read();
 const uiTask=task.timing?task.timing.measure('ui_ready_wait',()=>serviceUiReady):serviceUiReady;
 task.promise=Promise.all([uiTask,statusTask]).then(async([,status])=>{
  if(!current())return;
  if(!status?.success || typeof status.registered!=='boolean')throw Error('가입 상태 조회 실패');
  if(status.registered){if(Object.hasOwn(status,'initialView') && status.initialView?.version!==1)throw Error('초기 보유 정보를 확인하지 못했습니다.');await client.loginFirebase(user,current,Object.hasOwn(status,'initialView')?status.initialView:status.initialData);if(current())task.outcome='ready';return;}
  if(!status.consentVersions?.terms || !status.consentVersions?.privacy)throw Error('동의 문서 조회 실패');
  window.isAuthInitialized=true;
  getAppModal(document.getElementById('auth-modal'))?.close();
  client.store.root.session.phase='signup_required';
  openServiceRegistration(user,status.consentVersions);task.outcome='signup_required';
 }).catch(async error=>{
  if(!current())return;
  task.outcome='failed';
  clearClientSession();
  client.store.root.session.phase='error';
  if(['AUTH_INVALID','PREVIEW_PRODUCTION_ACCOUNT_REQUIRED','auth/user-disabled','auth/user-token-expired','auth/invalid-user-token'].includes(error.code)){
   const failureRevision=authStateRevision;
   await root.firebase.auth().signOut().catch(()=>{
    showToast('로그아웃하지 못했습니다. 다시 시도해 주세요.','toast-error', 'errors.logout');
   });
   const active=root.firebase.auth().currentUser;
   if(active && (active!==user || authStateRevision!==failureRevision))return;
   if(active)pendingServiceAuthUser=user;
   serviceLoginFailureCode=error.code==='PREVIEW_PRODUCTION_ACCOUNT_REQUIRED'?error.code:'AUTH_INVALID';
  }else{
   pendingServiceAuthUser=user;
   serviceLoginFailureCode=error.reason==='throttled' ? 'APPCHECK_THROTTLED'
    : ['APPCHECK_CONFIGURATION_REJECTED','APPCHECK_UNAVAILABLE','SERVICE_CHECK_TIMEOUT','PREVIEW_PRODUCTION_REGISTRATION_UNAVAILABLE'].includes(error.code) ? error.code
     : error.name==='AbortError' || error.name==='TimeoutError' ? 'SERVICE_CHECK_TIMEOUT' : 'SERVICE_CONNECTION_FAILED';
  }
  toggleAuthModal(true);
 }).finally(()=>{
  if(firebaseLoginTask===task){
   firebaseLoginTask=null;
   registrationCheckPending=false;
   setSessionRestoring(false);
   setServiceLoginPending(false);
   toggleLoginBtn();
  }
  if(task.outcome==='ready')task.timing?.checkpoint('entry_ready');
  task.timing?.finish(task.outcome);
 });
 firebaseLoginTask=task;
 document.dispatchEvent?.(new Event('ygo:discord-session'));
 return task.promise;
}
async function loadFirebaseAuth(){
 if(!root.firebase)await loadFirebaseScript(firebaseScripts.app);
 await Promise.all([!root.firebase.auth && loadFirebaseScript(firebaseScripts.auth),
  !root.firebase.appCheck && loadFirebaseScript(firebaseScripts.appCheck)]);
 if(!hasDefaultFirebaseApp(root.firebase))await loadFirebaseScript(firebaseScripts.config);
 if(productionHost)root.firebase.app().options.authDomain=root.location.hostname;
 return root.firebase.auth();
}
function hasDiscordReturn(){
 if(root.YgoDiscordPopup?.isCallback)return false;
 try{
  const pending=JSON.parse(sessionStorage.getItem('discord_membership_verification'));
  const params=new URLSearchParams(root.location.search);
  const code=params.get('code');
  return Boolean(pending && /^[a-f0-9]{64}$/.test(pending.state) && params.getAll('state').length===1 &&
   params.get('state')===pending.state && Number.isFinite(pending.expiresAt) && pending.expiresAt>Date.now() &&
   typeof pending.uid==='string' && pending.uid && params.getAll('code').length===1 && code && code.length<=2048 && !params.has('error'));
 }catch(_){return false;}
}
function observeFirebaseAuth(auth, environmentReady){
 return auth.onAuthStateChanged(async user=>{
  if(environmentReady && !await environmentReady)return;
  if(auth.currentUser!==user)return;
  const initial=initialAuthPending;
  initialAuthPending=false;
  rememberSession(user);
  if(!user){
   clearClientSession({preserveLogin:loginInProgress});
   if(initial)scheduleCatalogAppCheck();
   return;
  }
  openFirebaseSession(user).catch(()=>{});
 });
}
// 운영에서는 첫 인증 환경 조회도 검색과 같은 서버에 도달한다.
let lastSearchWarmup = -Infinity;
function prepareSearchServer(){
 if(portfolioDemo)return;
 scheduleCatalogAppCheck(true);
 const now=performance.now();
 if(now-lastSearchWarmup<60000)return;
 lastSearchWarmup=now;
 try{
  fetch('/api/v2/environment?prepare=search',{
   credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',
   signal:AbortSignal.timeout(5000),
  }).then(response=>response.arrayBuffer()).catch(()=>{});
 }catch(_){} // 사전 요청과 무관하게 입력과 검색은 계속한다.
}
function readAuthEnvironment(){
 if(productionHost)lastSearchWarmup=performance.now();
 return fetch('/api/v2/environment',{signal:AbortSignal.timeout(30000)}).then(async response=>response.ok
  ? {...await response.json(),localInventory:!productionHost && response.headers?.get?.('X-Local-Inventory')==='1'}:null).catch(()=>null);
}
function prepareDiscordRestore(){
 if(!hasDiscordReturn())return null;
 const environment=readAuthEnvironment();
 let allowRestore, unsubscribe, cancelled=false;
 const restoreAllowed=new Promise(resolve=>{allowRestore=resolve;});
 const auth=loadFirebaseAuth().then(auth=>{
  if(!cancelled)unsubscribe=observeFirebaseAuth(auth,restoreAllowed);
  return auth;
 });
 auth.catch(()=>{});
 return {environment,auth,allowRestore,cancel(){
  cancelled=true;
  allowRestore(false);
  unsubscribe?.();
 }};
}
let discordRestore=portfolioDemo?null:prepareDiscordRestore();
// 첫 방문은 환경 요청만 앞당기고, 기존처럼 재방문에서만 인증 SDK도 미리 준비한다.
function prepareCatalogRestore(){
 if(!productionHost || portfolioDemo || discordRestore || root.YgoDiscordPopup?.isCallback ||
    !(root.YgoCatalogEnvironment instanceof Promise))return;
 lastSearchWarmup=performance.now();
 const environment=root.YgoCatalogEnvironment.then(value=>value && {...value,localInventory:false});
 delete root.YgoCatalogEnvironment;
 const auth=cachedCatalogExpiry() && environment.then(value=>{
  if(value?.environment==='production' && value.authMode==='firebase')return loadFirebaseAuth();
 });
 auth?.catch(()=>{});
 return {environment,auth};
}
let catalogRestore=prepareCatalogRestore();
function initAuth() {
 if(authEnvironment)return authEnvironment;
 if(portfolioDemo){
  client.state.auth='demo';
  initialAuthPending=false;
  setSessionRestoring(true);
  authEnvironment=Promise.resolve(null);
  serviceUiReady.then(()=>client.login()).catch(()=>{
   showLoading(false);
   showToast('체험 데이터를 불러오지 못했습니다. 새로고침해 주세요.','toast-warn', 'errors.demo');
  }).finally(()=>setSessionRestoring(false));
  return authEnvironment;
 }
 initialAuthPending=true;
 document.getElementById('home-unauth-content').hidden=false;document.getElementById('home-auth-content').hidden=true;UserStore.isUserDataSyncDone=true;
 const resume=discordRestore;
 discordRestore=null;
 const early=catalogRestore;
 catalogRestore=null;
 setSessionRestoring(Boolean(resume || hasSessionHint() || client.state.token));
 toggleLoginBtn();
 const preparation=(resume?.environment || early?.environment || readAuthEnvironment()).then(async environment=>{
  if(catalogTiming)markCatalogStart('environment');
  if(productionHost && (environment?.environment!=='production' || environment.authMode!=='firebase')){
   throw Error('운영 인증 상태를 확인하지 못했습니다.');
  }
  client.state.inquiriesEnabled=environment?.environment==='production' && environment.authMode==='firebase' && !portfolioDemo;
  client.state.localInventory=environment?.localInventory===true;
  client.state.auth=environment?.authMode==='firebase'?'firebase':'demo';
  client.state.nameAutocompleteContinuation=environment?.nameAutocompleteContinuation===true;
  client.state.cardSuggestionVersion=environment?.cardSuggestionVersion;
  client.state.inventoryCsvReferences=environment?.inventoryCsvReferenceVersion===1;
  client.state.inventoryCsvLocations=environment?.inventoryCsvLocationVersion===1;
  client.state.directLoginRead=productionHost && environment?.environment==='production'
   && environment.authMode==='firebase' && environment.loginReadDirectVersion===1;
  prepareLoginConnection();
  client.state.membershipProviders=environment?.membershipProviders || [];
  if(client.state.auth==='demo'){
   resume?.cancel();
   initialAuthPending=false;
   toggleLoginBtn();
   window.isAuthInitialized=true;
   if(client.state.token && !loginInProgress)serviceUiReady.then(()=>client.login()).catch(()=>{sessionStorage.removeItem('synapse-sql-ui-session');showLoading(false);}).finally(()=>setSessionRestoring(false));
   else {
    setSessionRestoring(false);
    checkAndHideInitialLoading();
   }
   return;
  }
  client.state.token=null;
  sessionStorage.removeItem('synapse-sql-ui-session');
  if(productionHost)connectProductionServices();
  const auth=await (resume?.auth || early?.auth || loadFirebaseAuth());
  if(catalogTiming)markCatalogStart('auth_ready');
  preparedFirebaseAuth=auth;
  if(early && !auth.currentUser && !hasSessionHint() && !document.hidden && !loginInProgress &&
     !registrationCheckPending && !appCheckRequested && !serviceLoginFailureCode){
   const expires=cachedCatalogExpiry();
   if(expires)startCatalogAppCheck(expires);
  }
  if(productionHost)observeSettingsLogin();
  if(resume)resume.allowRestore(true);
  else observeFirebaseAuth(auth);
  return auth;
 }).catch(()=>{
  resume?.cancel();
  if(authEnvironment!==preparation)return;
  initialAuthPending=false;
  authEnvironment=undefined;
  preparedFirebaseAuth=null;
  clearClientSession();
  serviceLoginFailureCode='AUTH_PREPARATION_FAILED';
  toggleAuthModal(true);
 });
 authEnvironment=preparation;
 return preparation;
}
async function preloadCard(cid, ids = []) {
 try {
  const card = await client.ensureCard(cid);
  const values = new Set([...ids.map(String), ...card.artworks.map(art => client.artSlot(card, { artworkId: art.id }))]);
  const previewImages=new Map();
  return await Promise.all([...values].map(id => preloadSource(card,id,{},previewImages)));
 } catch (_) { return []; }
}
let onboardingSync = Promise.resolve();
function syncOnboarding(value) {
 const token = client.state.token;
 const epoch = client.store.root.session.epoch;
 if (!token || !client.state.profile) return Promise.resolve({pending:true});
 const keys = ['home','add','move','discard','inventory'];
 if(client.state.practiceOnboarding)keys.push('location','search','settings');
 const patch = Object.fromEntries(keys.filter(key=>typeof value?.[key] === 'boolean').map(key=>[key,value[key]]));
 onboardingSync = onboardingSync.catch(()=>{}).then(()=>{
  if(token!==client.state.token || epoch!==client.store.root.session.epoch)return;
  const saved=client.state.preferences.onboarding || {};
  if(Object.keys(patch).every(key=>saved[key]===patch[key]))return {success:true,onboarding:saved};
  return client.dispatch('updateUserSettings',{}, {settings:{onboarding:patch}}).then(result=>{
   if(token!==client.state.token || epoch!==client.store.root.session.epoch)return {pending:true};
   return {...result,onboarding:client.state.preferences.onboarding || {}};
  });
 });
 return onboardingSync;
}
let readSync = Promise.resolve();
function readNoticesStorageKey() {
 const key='ygo_synapse_read_notices:supabase:'+(client.state.profile?.userId && client.state.token ? client.state.profile.userId : 'guest');
 if(key.endsWith(':guest'))try{if(localStorage.getItem(key)===null){const legacy=localStorage.getItem('ygo_synapse_read_notices');if(legacy!==null)localStorage.setItem(key,legacy);}}catch(_){}
 return key;
}
function syncReadNotices(ids) {
 const token=client.state.token;
 const epoch=client.store.root.session.epoch;
 if(!token || !client.state.profile)return Promise.resolve({pending:true});
 const patch=[...new Set(ids.filter(id=>typeof id==='string').map(id=>id.replace(/^(\d{4})-(\d{2})-(\d{2})T/,'$1.$2.$3T')).filter(id=>/^\d{4}\.\d{2}\.\d{2}T\d{2}:\d{2}$/.test(id)))].sort().reverse().slice(0,8);
 readSync=readSync.catch(()=>{}).then(()=>{
  if(token!==client.state.token || epoch!==client.store.root.session.epoch)return;
  const saved=client.state.preferences.readNotices || [];
  if(patch.every(id=>saved.includes(id)))return {success:true};
  return client.dispatch('updateUserSettings',{}, {settings:{readNotices:patch}});
 });
 return readSync;
}
function getCardLinkData(cid) {
 const card=client.state.cards.find(card=>card.cid===String(cid));
 return card?client.metadata(card).linkData:null;
}
async function signIn(providerName) {
 if(loginInProgress || registrationCheckPending)return;
 loginInProgress=true;
 serviceLoginFailureCode=null;
 if(root.document)getAppModal(document.getElementById('auth-modal'))?.close();
 setSessionRestoring(true);
 setServiceLoginPending(true);
 toggleLoginBtn();
 try{
  const auth=preparedFirebaseAuth || await initAuth();
  if(client.state.auth==='demo')return await client.login();
  if(!auth)return;
  prepareLoginConnection(true);
  // Firebase 인증이 끝난 계정은 OAuth를 반복하지 않고 서비스 연결만 확인한다.
  if(auth.currentUser)return await openFirebaseSession(auth.currentUser);
  const provider=getProviderInstance(providerName);
  if(!provider)throw Error('로그인 방법을 선택해 주세요.');
  if(providerName==='google')refreshGoogleConnections();
  prepareLoginServer();
  root.YgoLoginTiming?.provider('popup');
  const popupTiming=providerName==='google'?root.YgoLoginTiming?.beginPopup():undefined;
  // 사용자가 시작한 같은 로그인에서만 증명을 미리 준비하고, 실패도 다음 단계에 그대로 전달한다.
  const warmup=getRegistrationAppCheck();loginAppCheckWarmup=warmup;warmup.catch(()=>{});
  let result;
  try{const pending=auth.signInWithPopup(provider);popupTiming?.returned();result=await pending;popupTiming?.settled(true);}
  catch(error){if(loginAppCheckWarmup===warmup)loginAppCheckWarmup=null;popupTiming?.settled(false);root.YgoLoginTiming?.cancelProvider();throw error;}
  if(auth.currentUser===result.user && pendingServiceAuthUser!==result.user)await openFirebaseSession(result.user);
 }catch(error){
  if(!registrationCheckPending && !UserStore.user){
   if(error?.code==='auth/popup-closed-by-user')return;
   reportAuthFailure('sign-in-popup',error);
   serviceLoginFailureCode='PROVIDER_SIGN_IN_FAILED';
   toggleAuthModal(true);
  }
 }finally{
  loginInProgress=false;
  if(!registrationCheckPending){setServiceLoginPending(false);setSessionRestoring(false);}
  toggleLoginBtn();
 }
}
async function retrySignIn(){
 if(loginInProgress || registrationCheckPending || !preparedFirebaseAuth)return;
 const user=preparedFirebaseAuth.currentUser;
 if(!user || pendingServiceAuthUser!==user){toggleAuthModal();return;}
 getAppModal(document.getElementById('auth-modal'))?.close();
 return openFirebaseSession(user);
}
function clearClientSession({preserveLogin=false}={}){
 client.stopWatchingInventory();
 if(portfolioDemo){
  client.state.demoSession=null;
  sessionStorage.removeItem('inventory');
 }
 locationCache=undefined;
 clearServiceRegistration();
 firebaseLoginTask=null;
 pendingServiceAuthUser=null;
 serviceLoginFailureCode=null;
 registrationCheckPending=false;
 const discordResult=document.getElementById('discord-restore-membership-result');
 if(discordResult){discordResult.hidden=true;discordResult.textContent='';}
 if(!preserveLogin){setServiceLoginPending(false);loginAppCheckWarmup=null;}
 root.YgoInquiries?.reset();
 client.state.token=null;client.state.firebaseUser=null;client.state.account=null;
 try{sessionStorage.removeItem('synapse-sql-ui-session');}catch{/* 저장소 제한 중에도 메모리를 비운다. */}
 client.state.pending.clear();client.store.clear();client.state.cards=client.state.cards.filter(card=>!card.projectionOnly);applyServiceAuthState(null);applyMembershipStatus(null);refreshNoticeReadState();showLoading(false);
 if(!preserveLogin)setSessionRestoring(false);
 toggleLoginBtn();
}
async function signOut(){
 // SDK 응답이나 다른 탭의 알림을 기다리는 동안에도 이전 계정 내용을 표시하지 않는다.
 try{clearClientSession();}
 finally{
  if(client.state.auth==='firebase'){
   try{const auth=await authEnvironment;await auth?.signOut();}
   catch(_){showToast('로그아웃을 완료하지 못했습니다.','toast-warn', 'errors.logoutIncomplete');}
  }
 }
}
async function refreshInitialData() {await client.ready();UserStore.isInitialSyncDone=true;checkAndHideInitialLoading();}
function notifyUnavailable() {showToast('이 기능은 아직 Supabase API에 연결되지 않았습니다.', 'toast-warn', 'errors.unavailable');}
function unavailable() {return {success:false,isError:true,code:'FEATURE_NOT_CONNECTED',message:'이 기능은 아직 Supabase API에 연결되지 않았습니다.'};}

// 같은 인벤토리를 읽는 동안 위치별 합계는 한 번만 계산한다.
let locationCache;
function getInventoryLocations(){
 const sequence=client.store.sequence;
 if(locationCache?.sequence===sequence)return locationCache.places;
 const amounts=new Map();
 for(const {locationId,quantity} of client.state.items.values())amounts.set(locationId,(amounts.get(locationId)??0n)+BigInt(quantity));
 const places=Object.freeze(client.state.locations.map(({id,name,isDeck=false})=>
  Object.freeze({id,name,isDeck,amount:amounts.get(id)??0n})));
 locationCache={sequence,places};
 return places;
}

root.AppBackend = Object.freeze({
 cardMetadata: client.metadata,
 requestArtworkUrls,
 id: 'supabase', cacheName: portfolioDemo?'YgoSynapsePortfolioDB':'YgoSynapseSqlTrialDB',
 get initialAuthPending(){return initialAuthPending;},
 get restoringSession(){return restoringSession;},
 capabilities: Object.freeze({
  notices: true,
  get photoOcrDiagnostics(){return !portfolioDemo && !productionHost && location.port==='5005' && client.state.localInventory===true;},
  get photoRegistration(){return !portfolioDemo && client.state.auth==='firebase';},
  get samplePhotoRegistration(){return portfolioDemo && client.state.auth==='demo';},
  get guestOnboardingTransfer(){return !portfolioDemo && client.state.auth==='firebase';},
  get advertising(){return productionHost && client.state.auth==='firebase';},
  get accountLinking(){return productionHost && client.state.auth==='firebase';},
  get accountDeletion(){return productionHost && client.state.auth==='firebase';},
  get inventoryCsvReferences(){return client.state.inventoryCsvReferences===true;},
  get inventoryCsvLocations(){return client.state.inventoryCsvLocations===true;},
  publicRefresh: false,
 }),
 syncOnboarding, readNoticesStorageKey, syncReadNotices, fetchNotices: () => client.dispatch('getNotices'),
 ready: client.ready, request: client.request, initAuth, prepareSignIn, prepareSearchServer, signIn, retrySignIn, signOut, refreshInitialData, notifyUnavailable,
 finishRegistration:client.loginFirebase,
 get inventoryState(){return {phase:client.store.root.session.phase,uid:client.store.root.session.uid,revision:client.state.profile?.revision,generation:client.state.generation,inventoryState:client.state.inventoryState};},
 getInventoryRarityLabel:client.inventoryRarityLabel,
 getLocationRows:()=>client.snapshot().allCards,
 getInventoryLocations,
 inventoryCsvEntry:client.inventoryCsvEntry,
 inventoryCardLabel:client.inventoryCardLabel,
 get demoNickname(){return portfolioDemo && client.state.profile?.nickname==='체험 계정' ? client.state.demoSession?.label?.('체험 계정') : undefined;},
 demoLabel:portfolioDemo ? value=>client.state.demoSession?.label?.(value) ?? value : undefined,
 membershipEnabled:provider=>Boolean(client.state.firebaseUser && client.state.membershipProviders?.includes(provider)),
 identifyOwnedRow, inventoryArtworkInfo,
 buildAuthPayload: () => ({}), refreshInventory: () => applyUserData(client.snapshot()),
 loadCatalog, prepareCatalogSearch, prepareSuggestions, rememberSuggestionCids, getCachedCardSuggestions:client.getCachedCardSuggestions,
 getCachedLocalCardSuggestions:client.getCachedLocalCardSuggestions, getCachedMainSuggestions:client.getCachedMainSuggestions, resolveRecentCardPresentation, preloadArtwork, preloadCard, inventoryArtworkUrl, inventoryArtworkPreview, getCardLinkData, getCardNumberLocale:client.getCardNumberLocale, galleryEntries, galleryLabel, onSelectionChange,applyPhotoIllustration,
 getRegistrationOptions:client.registrationOptions, registrationSuggestions:client.registrationSuggestions, registrationNumberCards:client.registrationNumberCards, registrationNumber:client.registrationNumber,
 resolveDeckCardIds:client.resolveDeckCardIds, lookupPhotoCardNames:client.lookupPhotoCardNames, photoNumberOptions, photoPrintingNumber, prepareMembershipEntry:client.prepareMembershipEntry, discordReturnSession,
 isQualifiedNumber:client.isQualifiedNumber, packSuggestions:client.packSuggestions, fetchPackPage:client.fetchPackPage,
});
})(globalThis);
