const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
function fixture(){
 const records=new Map([['ygo_onboarding_done','{"add":true}']]),synced=[];let blocked=false;
 const context=vm.createContext({
  console,Map,UserStore:{user:{uid:'synthetic-A'},isUserDataSyncDone:true},UIStore:{mode:'add'},
  AppBackend:{syncOnboarding(value){synced.push(JSON.parse(JSON.stringify(value)));return Promise.resolve();}},
  localStorage:{getItem:key=>records.get(key)??null,removeItem:key=>records.delete(key),setItem(key,value){if(blocked)throw Error('QUOTA');records.set(key,value);}},
  document:{documentElement:{classList:{contains:()=>false}}},window:{},saveUserSetting(){},
 });
 vm.runInContext(fs.readFileSync(require.resolve('../public/onboarding.js'),'utf8'),context);
 return {context,records,synced,manager:vm.runInContext('OnboardingManager',context),block:()=>{blocked=true;}};
}
test('온보딩 완료는 계정별로 복원하고 소유자를 알 수 없는 기존 공용 기록과 섞지 않는다',()=>{
 const f=fixture();assert.equal(f.manager.isPageDone('add'),false);
 f.manager.restore({home:true,unknown:true});assert.equal(f.manager.isPageDone('home'),true);assert.equal(f.manager.isPageDone('unknown'),false);
 f.context.UserStore.user={uid:'synthetic-B'};assert.equal(f.manager.isPageDone('home'),false);f.manager.restore({move:true});
 f.context.UserStore.user={uid:'synthetic-A'};assert.equal(f.manager.isPageDone('home'),true);assert.equal(f.manager.isPageDone('move'),false);
 assert.equal(f.records.get('ygo_onboarding_done'),' {"add":true}'.trim());
});
test('완료 병합은 미전송 로컬 상태를 보존하고 저장 공간 부족에서도 현재 상태를 유지한다',()=>{
 const f=fixture();f.manager.restore({home:true});f.manager.restore({add:true});assert.equal(f.manager.isPageDone('home'),true);assert.equal(f.manager.isPageDone('add'),true);
 f.block();f.manager.restore({inventory:true});assert.equal(f.manager.isPageDone('inventory'),true);
});
test('잘못된 상태는 무시하며 재설정은 현재 계정의 페이지 상태에만 적용한다',()=>{
 const f=fixture();f.manager.restore(['add']);assert.equal(f.manager.isPageDone('add'),false);f.manager.restore({add:true});f.manager.restore({add:false});assert.equal(f.manager.isPageDone('add'),false);f.manager.resetAllPages();assert.equal(f.manager.isPageDone('add'),false);
 f.context.UserStore.user={uid:'synthetic-B'};f.manager.restore({add:true});f.context.UserStore.user={uid:'synthetic-A'};assert.equal(f.manager.isPageDone('add'),false);
});
test('카드 안내 대상은 실제 관리 모드와 앱의 모바일 판정을 사용한다',()=>{
 const f=fixture();f.context.UIStore.mode='move';assert.equal(vm.runInContext("getOnboardingTarget('container')",f.context),'#desktop-cards-list-move');
 f.context.document.documentElement.classList.contains=()=>true;f.context.UIStore.mode='discard';assert.equal(vm.runInContext("getOnboardingTarget('container')",f.context),'#mobile-cards-list-discard');
});
test('위치 탭 완료 기록은 등록과 독립적이며 계정별로 복원한다',()=>{
 const f=fixture();
 f.manager.restore({add:true});
 assert.equal(f.manager.isPageDone('location'),false);
 f.manager.restore({location:true});
 assert.equal(f.manager.isPageDone('location'),true);
 assert.equal(f.manager.isPageDone('add'),true);
 f.context.UserStore.user={uid:'synthetic-B'};
 assert.equal(f.manager.isPageDone('location'),false);
 f.context.UserStore.user={uid:'synthetic-A'};
 assert.equal(f.synced.at(-1)?.location,true);
 f.manager.resetAllPages();
 assert.equal(f.manager.isPageDone('location'),false);
});
test('환경 설정은 기존 완료 기록이 있어도 안내를 시작하지 않는다',()=>{
 const f=fixture();
 f.context.UIStore.mode='settings';
 f.manager.restore({settings:true});
 assert.equal(f.manager.isPageDone('settings'),false);
 f.manager.start('settings',true);
 assert.equal(f.manager.isActive(),false);
});
test('모든 화면은 강조 없는 개요로 시작하고 이후 단계에서 대상을 강조한다',()=>{
 const f=fixture();
 const topics=vm.runInContext('ONBOARDING_STEPS',f.context);
 assert.deepEqual(Object.keys(topics).sort(),['add','discard','home','inventory','location','move','search']);
 for(const steps of Object.values(topics)){
  assert.match(steps[0][1],/한눈에 보기$/);
  assert.equal(steps[0][0],null);
  assert.ok(steps[0][2]);
  for(const [selector,title,content] of steps.slice(1))assert.ok(selector && title && content);
 }
 assert.deepEqual(Array.from(topics.home,step=>step[1]),[
  '홈 한눈에 보기','카드 검색','추천 목록에서 선택','보유 카드 요약','카드 관리','보유 현황','내 계정','공지사항','화면 테마','언어 설정'
 ]);
 assert.equal(topics.location[1][0],'#add-location');
 assert.equal(topics.location[6][0],'#stock-rows .stock-printing button');
 assert.deepEqual(Array.from(topics.add.slice(1,4),step=>step[0]),['@card','#manage-auto-loc-container','@new']);
 for(const topic of [topics.home,topics.search]){
  assert.ok(topic.some(([, ,text])=>text.includes('스탯') && text.includes('일러스트')));
 }
 for(const mode of ['add','move','discard']){
  const selectors=topics[mode].map(([key])=>key);
  assert.ok(selectors.indexOf('@no')<selectors.indexOf('@loc'));
  assert.ok(selectors.indexOf('@loc')<selectors.indexOf('@qty'));
  assert.deepEqual(Array.from(selectors.slice(-2)),['#manage-primary-btn','@result']);
  assert.deepEqual(Array.from(selectors.slice(selectors.indexOf('@search'),selectors.indexOf('@loc'))),['@search','@no','@illust','@rare']);
 }
 assert.deepEqual(Array.from(new Set(topics.location.map(step=>step[3]))),[undefined,'create','detail','printing','stock-list','stock-move','stock-delete','menu','edit','merge','bulk','delete']);
});
test('홈의 원본 입력 노드와 요약을 데모에서 분리하고 종료할 때 원본을 돌려놓는다',()=>{
 const f=fixture(),nodes=new Map(),undo=[];
 function node(selector,value){
  return {value,dataset:{},cloneNode:()=>node(selector,value),querySelectorAll:()=>[],replaceWith(other){nodes.set(selector,other);}};
 }
 for(const key of ['#home-auth-content .ui-stat-grid','#total-cards','#kind-cards','#card-search'])nodes.set(key,node(key,'작성 중'));
 const input=nodes.get('#card-search'),summary=nodes.get('#home-auth-content .ui-stat-grid');
 f.context.document.querySelector=key=>nodes.get(key);
 f.context.document.getElementById=id=>nodes.get('#'+id);
 const script=fs.readFileSync(require.resolve('../public/script.js'),'utf8');
 vm.runInContext(script.slice(script.indexOf('function renderHomeTotals('),script.indexOf('function updateTotals(')),f.context);
 vm.runInContext('mountOnboardingPage',f.context)('home',undo,{rows:[],total:21,kinds:10,places:[]});
 assert.equal(nodes.get('#total-cards').dataset.i18nNumber,'21');
 assert.equal(nodes.get('#kind-cards').dataset.i18nNumber,'10');
 assert.notEqual(nodes.get('#home-auth-content .ui-stat-grid'),summary);
 assert.equal(nodes.get('#card-search').value,'푸른 눈');
 while(undo.length)undo.pop()();
 assert.equal(nodes.get('#card-search'),input);
 assert.equal(input.value,'작성 중');
 assert.equal(nodes.get('#home-auth-content .ui-stat-grid'),summary);
 assert.equal(f.synced.length,0);
});

const guestKey='ygo_onboarding_done:pending-guest';
test('임시 완료는 유효한 화면만 병합하고 저장 응답에서 확인한 항목만 지운다',async()=>{
 const f=fixture(),now=Date.now();
 const fresh={owner:null,expiresAt:now+60000};
 f.records.set(guestKey,JSON.stringify({home:fresh,location:fresh,other:fresh,move:{owner:null,expiresAt:now-1}}));
 let sent;
 f.context.AppBackend.syncOnboarding=async patch=>{
  sent={...patch};
  return {success:true,onboarding:{home:true,inventory:true}};
 };
 await f.manager.restore({home:false,inventory:true});
 assert.deepEqual(sent,{home:true,inventory:true,location:true});
 assert.deepEqual(JSON.parse(f.records.get(guestKey)),{location:{...fresh,owner:'synthetic-A'}});
 assert.equal(f.manager.isPageDone('location'),true);
 assert.equal(JSON.parse(f.records.get('ygo_onboarding_done:supabase:synthetic-A')).location,undefined);
 f.context.AppBackend.syncOnboarding=async patch=>({success:true,onboarding:patch});
 await f.manager.restore({home:true,inventory:true});
 assert.equal(f.records.has(guestKey),false);
 assert.equal(f.manager.isPageDone('location'),true);
});
test('저장 실패 후 다른 계정에 전달하지 않고 원래 계정의 미전송 완료도 만료된다',async()=>{
 const f=fixture(),now=Date.now();
 f.context.Date={now:()=>now};
 f.records.set(guestKey,JSON.stringify({add:{owner:null,expiresAt:now+3600000}}));
 f.context.AppBackend.syncOnboarding=async()=>{throw Error('offline');};
 await f.manager.restore({});
 assert.equal(f.manager.isPageDone('add'),true);
 f.context.UserStore.user={uid:'synthetic-B'};
 let sent;
 f.context.AppBackend.syncOnboarding=async patch=>{sent={...patch};return {success:true,onboarding:patch};};
 await f.manager.restore({search:true});
 assert.deepEqual(sent,{search:true});
 assert.equal(f.manager.isPageDone('add'),false);
 f.context.Date.now=()=>now+3599999;
 f.context.UserStore.user={uid:"synthetic-A"};
 assert.equal(f.manager.isPageDone("add"),true);
 f.context.Date.now=()=>now+3600000;
 await f.manager.restore({});
 assert.equal(f.manager.isPageDone('add'),false);
 assert.equal(f.records.has(guestKey),false);
});
test('체험 계정은 비로그인 완료 정보를 가져가지 않는다',async()=>{
 const f=fixture();
 f.context.AppBackend.capabilities={guestOnboardingTransfer:false};
 const json=JSON.stringify({home:{owner:null,expiresAt:Date.now()+60000}});
 f.records.set(guestKey,json);
 await f.manager.restore({});
 assert.equal(f.records.get(guestKey),json);
 assert.deepEqual(f.synced.at(-1),{});
});
