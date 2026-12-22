'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createAuthentication}=require('../auth.cjs');
test.afterEach(async()=>{
 const {getApps,deleteApp}=require('firebase-admin/app');
 for(const app of getApps())if(app.name==='synapse-transition')await deleteApp(app);
});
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

test('SDK 준비는 사용자 조회 없이 끝나며 요청별 철회 검사와 최신 권한 조회를 생략하지 않는다',async()=>{
 const calls=[];
 let revoked=false;
 const auth=createAuthentication({mode:'firebase',projectId:'demo-current-account'},{
  firebaseAuth:()=>({
   async verifyIdToken(_,checkRevoked){
    calls.push('verify');assert.equal(checkRevoked,true);
    if(revoked)throw Error('revoked');
    return {uid:'test'};
   },
   async getUser(uid){calls.push('account');return {uid,customClaims:{role:'none'}};},
  }),
  firebaseAppCheck:()=>({async verifyToken(){calls.push('appcheck');}}),
 });
 auth.prepare();
 assert.deepEqual(calls,[]);
 const uid=await auth.verify('Bearer synthetic');
 await auth.verifyAppCheck('synthetic');
 await auth.currentAccount(uid);
 revoked=true;
 await assert.rejects(auth.verify('Bearer synthetic'),{status:401});
 assert.deepEqual(calls,['verify','appcheck','account','verify']);
});

test('공개키 준비는 운영에서만 SDK 조회기를 사용하고 실패해도 요청별 철회 검사를 유지한다',async()=>{
 const calls=[];
 const sdk={verifyIdToken:async(_,check)=>{calls.push('verify');assert.equal(check,true);return {uid:'test'};}};
 const create=environment=>createAuthentication({environment,mode:'firebase',projectId:'demo-test'},{firebaseAuth:()=>sdk});
 await create('preview').preparePublicKeys();
 const auth=create('production');
 await assert.rejects(auth.preparePublicKeys(),/KEY_PREPARATION_UNAVAILABLE/);
 assert.equal(await auth.verify('Bearer synthetic'),'test');
 let fail=true;
 sdk.idTokenVerifier={signatureVerifier:{keyFetcher:{async fetchPublicKeys(){
  calls.push('keys');if(fail)throw Error('offline');return {synthetic:'unused'};
 }}}};
 await assert.rejects(auth.preparePublicKeys(),/offline/);
 assert.equal(await auth.verify('Bearer synthetic'),'test');
 fail=false;
 assert.equal(await auth.preparePublicKeys(),undefined);
 assert.equal(await auth.verify('Bearer synthetic'),'test');
 assert.deepEqual(calls,['verify','keys','verify','keys','verify']);
});
