'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {randomUUID}=require('node:crypto');
const source=fs.readFileSync('public/backend/supabase.js','utf8');
function fixture(){
 const calls=[];
 const context={sessionStorage:{getItem:()=>null},UIStore:{currentRegion:'ko'},CardDataStore:{masterJSON:{}},
  ClientCache:{rebuildMasterIndexes(){},registerCid(){}},cardCacheInstance:{setAllKnownNames(){},setAllKnownNumbers(){}},
  updateNormalizedNames(){},updatePackNamesCache(){},cidMetaMemoryCache:new Map(),isAppConfigured:false,crypto:{randomUUID},
  fetch:async(path,options)=>{const body=JSON.parse(options.body);calls.push({path,body});return{ok:true,json:async()=>({revision:'2',changed:[],deleted:[]})};}};
 context.globalThis=context;context.root=context;vm.createContext(context);vm.runInContext(fs.readFileSync('public/backend/inventory-state.js','utf8'),context);
 vm.runInContext(source.slice(source.indexOf('const client='),source.indexOf('let registrationAppCheck;'))+'globalThis.client=client;',context);
 const state=context.client.state;state.token='synthetic';state.profile={userId:'synthetic',revision:'1'};state.generation='1';
 state.locations=[{id:'loc',name:'합성 보관함'}];
 const item=(id,name)=>({id,name,quantity:'2',locationId:'loc',locationName:'합성 보관함',
  importDetails:{name,number:'SAME-001',rarity:'기본',illustration:'1'}});
 state.items=new Map([['A',item('A','합성 카드 A')],['B',item('B','합성 카드 B')]]);
 const discard=patch=>context.client.dispatch('discardCards',{}, {discards:[{name:'합성 카드 B',cardNo:'SAME-001',rarity:'기본',illustration:'1',loc:'합성 보관함',qty:1,...patch}]});
 return {state,calls,discard,client:context.client};
}
test('같은 번호·레어도·위치인 다른 이름의 미매칭 자료를 정확히 제거한다',async()=>{
 const f=fixture();const value=await f.discard();assert.equal(value.operationResults[0].status,'success');assert.equal(f.calls[0].body.itemId,'B');
});
test('표시값이 모두 같아도 명시한 SQL itemId로 변경한다',async()=>{
 const f=fixture();f.state.items.get('A').importDetails.name='합성 카드 B';
 const value=await f.discard({itemId:'B'});assert.equal(value.operationResults[0].status,'success');assert.equal(f.calls[0].body.itemId,'B');
});
test('식별자 없는 모호한 자료와 오래된·다른 위치·다른 CID 식별자는 쓰지 않는다',async()=>{
 for(const patch of [{itemId:'missing'},{itemId:'A'},{itemId:'B',cid:'other'},{itemId:'B',loc:'다른 위치'}]){
  const f=fixture();const value=await f.discard(patch);assert.equal(value.operationResults[0].status,'fail');assert.equal(f.calls.length,0);
 }
 const f=fixture();f.state.items.get('A').importDetails.name='합성 카드 B';
 const value=await f.discard();assert.equal(value.operationResults[0].status,'fail');assert.equal(f.calls.length,0);
});
test('배열 경계에서도 SQL 식별자를 유지하며 캐시 카드 탐색은 CID 맵을 사용한다',async()=>{
 const f=fixture();f.state.cards=[{cid:'1',printings:[{id:'p',number:'A'}],localizations:[],rarities:[],artworks:[]}];
 await f.client.ready();
 f.state.cards.find=()=>{throw Error('linear card scan');};
 f.state.items.set('C',{id:'C',cid:'1',printingId:'p',variantId:'v',locationId:'loc',quantity:'1',locationName:'합성 보관함'});
 const row=f.client.snapshot().allCards.at(-1);assert.equal(row[7],'C');assert.equal(row[8],'p');assert.equal(row[9],'v');assert.equal(row[10],'loc');
});
test('확정 카드의 다른 언어 이름도 같은 CID의 항목으로 해석한다',async()=>{
 const f=fixture();f.state.cards=[{cid:'4007',printings:[{id:'p',number:'SAME-001'}],
  localizations:[{locale:'ja',name:'合成カード'}],rarities:[],artworks:[]}];
 f.state.items.set('B',{id:'B',cid:'4007',name:'합성 카드 B',printingId:'p',rarityId:'기본',quantity:'2',locationId:'loc',locationName:'합성 보관함'});
 const value=await f.discard({name:'合成カード',cid:'4007',illustration:'미확정'});
 assert.equal(value.operationResults[0].status,'success');assert.equal(f.calls[0].body.itemId,'B');
});
test('위치 일괄 이동은 실제 제출 함수에서 SQL 항목·수록·변형·위치 ID를 전달한다',async()=>{
 const source=fs.readFileSync('public/script.js','utf8'),start=source.indexOf('async function submitBulkMoveEntries(');
 const tail=source.slice(start),end=tail.slice(1).search(/\n(?:async )?function /);
 let submitted;
 const context={requireInventoryReady:()=>true,managementRequestPending:false,
  document:{getElementById:id=>({value:id==='rename-from-input'?'원래 위치':'새 위치'})},UserStore:{user:{}},
  cardCacheInstance:{_inventory:[['합성','A','기본',2,'원래 위치','1','4007','item','printing','variant','location']]},
  findCidByNameOrNo:()=>{throw Error('표시값 재해석 금지');},
  requestManagementOperation:async(action,data)=>{submitted={action,data};return null;}};
 vm.createContext(context);vm.runInContext(tail.slice(0,end+1)+'\nthis.run=submitBulkMoveEntries;',context);await context.run();
 assert.equal(submitted.action,'moveCards');
 const move=submitted.data.moves[0];assert.equal(move.itemId,'item');assert.equal(move.printingId,'printing');assert.equal(move.variantId,'variant');assert.equal(move.locationId,'location');
});

test('단일 상태는 늦은 낮은 revision 응답으로 최신 수량을 덮어쓰지 않는다',async()=>{
 const f=fixture();
 f.client.state.items.set('A',{...f.client.state.items.get('A'),quantity:'10'});
 // 두 작업의 HTTP 응답 순서를 반대로 만들어 최신 항목을 먼저 적용한다.
 const source=fs.readFileSync('public/backend/supabase.js','utf8');
 const start=source.indexOf(' function delta(value){'),end=source.indexOf(' function applyImportDelta',start);
 const context={state:f.state,snapshotRevision:'1',inventoryRefresh:0,older:(a,b)=>BigInt(a)<BigInt(b)};vm.createContext(context);vm.runInContext(source.slice(start,end)+'this.applyDelta=delta;',context);
 context.applyDelta({revision:'3',changed:[{...f.state.items.get('A'),quantity:'7'}]});
 context.applyDelta({revision:'2',changed:[{...f.state.items.get('A'),quantity:'9'}]});
 assert.equal(f.state.items.get('A').quantity,'7');assert.equal(f.state.profile.revision,'3');assert.equal(context.inventoryRefresh,1);
});
