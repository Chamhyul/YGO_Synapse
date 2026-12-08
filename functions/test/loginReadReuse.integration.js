'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,call}=require('./commonWriterFixture.cjs');
async function setup(){const f=await fixture();await f.binding.transition.initialize();await f.binding.repository.completeRegistration(f.uid,{terms:'test',privacy:'test'});const writer=await f.binding.transition.route();await f.binding.transition.copy(writer);await f.binding.transition.drain(writer);await f.binding.transition.activate(writer);f.claims=f.load('functions/services/membershipClaims.js');f.user=f.load('functions/routes/user.js');assert.equal((await call(f.user.getUserData,{method:'GET'})).body.membershipClaims.status,'synced');return f;}
for(const kind of ['epoch','phase'])test(`실제 SDK 조회 중 ${kind} 관측 변경은 pending이고 Auth 쓰기 없음`,async()=>{
 const f=await setup(),route=f.binding.transition.route,auth=f.connection.auth,write=auth.setCustomUserClaims;let reads=0,writes=0;
 f.binding.transition.route=async()=>{const r=await route();if(++reads===2)return{...r,[kind]:kind==='epoch'?r.epoch+1:'draining'};return r;};auth.setCustomUserClaims=async(...args)=>{writes++;return write.apply(auth,args);};
 try{assert.deepEqual(await f.claims.syncMembershipClaims(f.uid),{status:'pending'});assert.equal(writes,0);assert.equal((await f.binding.claimsStorage.customClaims.inspect(f.uid)).state,'idle');}
 finally{f.binding.transition.route=route;auth.setCustomUserClaims=write;await f.close();}
});
