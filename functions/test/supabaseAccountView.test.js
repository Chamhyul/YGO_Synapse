'use strict';
const { test }=require('node:test'), assert=require('node:assert/strict');
const {accountView,sourceMembership,expectedClaim}=require('../../transition/api/account.cjs');
const {membershipClaim}=require('../services/membershipClaims');
for(const provider of ['youtube','discord'])for(const status of ['active','none'])test(`${provider}/${status}: 현재 writer와 같은 권한 버전을 읽고 계정 권한을 외부 인증과 구분한다`,()=>{
 const row={provider,status,provider_account_id:provider==='youtube'?'UC'+'A'.repeat(22):'123456789012345678',level_name:'합성 등급'};
 const source=sourceMembership(row),desired=membershipClaim({membership:source});
 assert.deepEqual(expectedClaim(source),desired);
 assert.deepEqual(expectedClaim(source),membershipClaim({membership:{...source,lastChecked:999999}}));
 assert.notEqual(expectedClaim({...source,levelName:'다른 등급'}).version,desired.version);
 for(const role of ['owner','admin','none']){
  const value=accountView({customClaims:{role,ygoMembership:desired}},row);
  assert.equal(value.accountRole,role);assert.equal(value.membershipClaims.status,'synced');
  assert.equal(value.membership.status,role==='none'?status:'active');
  assert.equal(value.sourceMembership.status,status);
  assert.equal('provider_account_id' in value.sourceMembership,false);
  assert.equal('account' in value,false);assert.equal('customClaims' in value,false);
 }
 assert.equal(accountView({customClaims:{ygoMembership:{...desired,version:'stale'}}},row).membershipClaims.status,'pending');
});
test('연결 정보 누락·기존 관리자 claim·외부 회원 부재를 구분하고 Auth를 쓰지 않는다',()=>{
 assert.deepEqual(expectedClaim(undefined),membershipClaim({membership:undefined}));
 const noLink={provider:'youtube',status:'active',level_name:'확인되지 않은 원본'};
 assert.equal(accountView({customClaims:{}},noLink).membership.status,'none');
 assert.equal(accountView({customClaims:{}},undefined).membership.status,'unknown');
 const owner=accountView({customClaims:{role:'owner'}},undefined);
 assert.equal(owner.membership.levelName,'소유자');assert.equal(owner.sourceMembership,null);
 assert.equal(accountView({customClaims:{admin:true}},undefined).membership.levelName,'관리자');
 assert.equal(accountView({customClaims:{role:'none'}},undefined).membership.status,'unknown');
});
