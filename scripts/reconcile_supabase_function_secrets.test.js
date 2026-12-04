'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {changes}=require('./reconcile_supabase_function_secrets.cjs');
const fn=()=>({name:'projects/ygo-synapse/locations/asia-northeast3/functions/verifyDiscordMembership',state:'ACTIVE',labels:{'firebase-functions-codebase':'default'},serviceConfig:{environmentVariables:{CARD_CATALOG_BACKEND:'supabase',USER_CUTOVER_WRITE_GATE:'required'},secretEnvironmentVariables:[{key:'DISCORD_CLIENT_SECRET',version:'1'}]}});
test('빠진 SQL 시크릿만 대조하고 다른 codebase의 탈퇴 함수는 변경하지 않는다',()=>{
 const value=fn(),expected={verifyDiscordMembership:['DISCORD_CLIENT_SECRET','MEMBERSHIP_VERIFICATION_SUPABASE_URL']};
 const result=changes(expected,[value,{name:'separate-account-erasure-codebase'}]);assert.equal(result.length,1);assert.equal(result[0].name,value.name);
 value.serviceConfig.secretEnvironmentVariables.push({key:'MEMBERSHIP_VERIFICATION_SUPABASE_URL',version:'1'});assert.deepEqual(changes(expected,[value]),[]);
 delete value.labels['firebase-functions-codebase'];assert.deepEqual(changes(expected,[value]),[]);
});
test('중간 배포·다른 codebase·기존 DB 환경이 있으면 시크릿 수정 전 중단한다',()=>{
 for(const mutate of [v=>v.state='DEPLOYING',v=>v.labels['firebase-functions-codebase']='account-erasure',v=>v.serviceConfig.environmentVariables.USER_DATABASE_URL='retired']){
  const value=fn();mutate(value);assert.throws(()=>changes({verifyDiscordMembership:[]},[value]));
 }
});
