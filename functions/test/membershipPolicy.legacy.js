const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const policy = require('../services/membershipPolicy');
const { createFirestoreUserProfileRepository } = require('../services/userProfileRepository');
const response = () => ({ code:200, set(){}, status(code){this.code=code;return this;}, json(body){this.body=body;return this;}, send(){} });
function load(file, mocks, env={}) {
  const module={exports:{}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..',file),'utf8'), {
    module,exports:module.exports,process:{env},console:{log(){},warn(){},error(){}},
    require(name){ if (name === '../services/requestAccount') return require('../services/requestAccount');  if (name === '../services/loginUserData') return load('services/loginUserData.js', Object.fromEntries(Object.entries(mocks).map(([key,value])=>[key.replace('../services/', './'),value])), env); if (['../services/inventoryRequestTiming', './inventoryRequestTiming'].includes(name)) return require('../services/inventoryRequestTiming'); assert.ok(Object.hasOwn(mocks,name),name);return mocks[name];}
  });
  return module.exports;
}
const external = {type:'discord',status:'active',levelName:'실제 회원',verificationVersion:2,verificationProvider:'discord'};
function userFixture({role='none',source=null,fail=false}={}) {
  let reads=0, inventoryReads=0, writes=0;
  const repository=createFirestoreUserProfileRepository({
    db:{collection:()=>({doc:()=>({get:async()=>{reads++;return{exists:true,data:()=>({settings:{theme:'dark',membership:source}})};}})})}
  });
  const routes=load('routes/user.js',{
    '../services/membershipPolicy':policy,
    'firebase-functions/v2/https':{onRequest:(_,fn)=>fn},
    '../services/publicReadTransport':{withPublicReadRequest:fn=>fn},
    '../services/userStorageRequestGuard':{withUserStorageRequestGuard:fn=>fn},
    '../services/userProfileRepository':{getUserProfileRepository:()=>repository},
    '../utils/auth':{setCors(){},verifyRegisteredUser:async(_req,_res,options)=>{assert.equal(options.includeAccountRole,true);return'user-a';},getVerifiedAccountRole:async()=>{if(fail)throw Object.assign(Error('현재 계정 권한을 확인하지 못했습니다.'),{code:'ACCOUNT_ROLE_UNAVAILABLE'});return role;}},
    '../utils/inventoryStorage':{updateInventoryWithRetry:async()=>{writes++;}},
    '../services/inventoryMigrationService':{inventoryMigrationStatus:()=>({status:'ready'}),ensureInventoryV2:async()=>{inventoryReads++;return{cards:{},locations:{},rarities:{}};}}
  });
  return{run:async()=>{const res=response();await routes.getUserData({method:'POST',headers:{},query:{},body:{}},res);return res;},counts:()=>[reads,inventoryReads,writes]};
}
test('로그인 데이터 조회만으로 관리자 혜택을 적용하고 외부 기록·인벤토리를 변경하지 않는다',async()=>{
  for(const role of ['owner','admin','none']) {
    const f=userFixture({role,source:external}),res=await f.run();
    assert.equal(res.code,200);assert.equal(res.body.settings.membership.type,role==='none'?'discord':'account');
    assert.equal(res.body.sourceMembership.levelName,'실제 회원');assert.deepEqual(f.counts(),[1,1,0]);
  }
  const res=await userFixture({role:'owner'}).run();assert.equal(res.body.settings.membership.levelName,'소유자');assert.equal(res.body.sourceMembership.status,'none');
});
test('현재 권한 조회 실패는 병렬 읽기를 회수하고503으로 닫으며 사용자 정보를 반환하거나 쓰지 않는다',async()=>{
  const f=userFixture({fail:true}),res=await f.run();assert.equal(res.code,503);assert.equal(res.body.code,'ACCOUNT_ROLE_UNAVAILABLE');assert.deepEqual(f.counts(),[1,1,0]);assert.equal(res.body.settings,undefined);
});
