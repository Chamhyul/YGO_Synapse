'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createAuthentication}=require('../auth.cjs');
test('preview sessions survive process replacement and reject tampering',async()=>{
 const config={mode:'demo',sessionSecret:'local_test_only_signing_secret_32_characters'};
 const a=createAuthentication(config),b=createAuthentication(config),session=a.createDemoSession();
 assert.equal(await b.verify('Bearer '+session.token),session.uid);
 const [data,signature]=session.token.split('.');
 await assert.rejects(b.verify('Bearer '+Buffer.from(JSON.stringify({uid:'other',expiresAt:Date.now()+10000})).toString('base64url')+'.'+signature),{message:'UNAUTHORIZED'});
 await assert.rejects(createAuthentication({...config,sessionSecret:'different_local_test_secret_32_characters'}).verify('Bearer '+session.token),{message:'UNAUTHORIZED'});
 await assert.rejects(b.verify('Bearer '+data+'.invalid'),{message:'UNAUTHORIZED'});
});
test('현재 계정 조회는 토큰의 과거 역할을 재사용하지 않고 비활성·삭제·장애를 차단한다',async()=>{
 let role='owner',disabled=false,error;
 const auth=createAuthentication({mode:'firebase',projectId:'demo-current-account'}, {firebaseAuth:()=>({
  getUser:async uid=>{if(error)throw error;return{uid,disabled,customClaims:{role,privateField:'never-return'}};},
 })});
 assert.equal((await auth.currentAccount('synthetic')).customClaims.role,'owner');
 role='none';assert.equal((await auth.currentAccount('synthetic')).customClaims.role,'none');
 assert.equal('privateField' in (await auth.currentAccount('synthetic')).customClaims,false);
 disabled=true;await assert.rejects(auth.currentAccount('synthetic'),{message:'UNAUTHORIZED',status:401});disabled=false;
 error={code:'auth/user-not-found'};await assert.rejects(auth.currentAccount('synthetic'),{message:'UNAUTHORIZED',status:401});
 error=Error('PRIVATE');await assert.rejects(auth.currentAccount('synthetic'),{message:'ACCOUNT_UNAVAILABLE',status:503});
});
