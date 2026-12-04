const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
function fixture(){
 const records=new Map([['ygo_onboarding_done','{"add":true}']]),synced=[];let blocked=false;
 const context=vm.createContext({
  console,Map,UserStore:{user:{uid:'synthetic-A'},isUserDataSyncDone:true},UIStore:{mode:'add'},
  AppBackend:{syncOnboarding(value){synced.push(JSON.parse(JSON.stringify(value)));return Promise.resolve();}},
  localStorage:{getItem:key=>records.get(key)??null,setItem(key,value){if(blocked)throw Error('QUOTA');records.set(key,value);}},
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
