'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {prepare}=require('./prepare_functions_supabase_environment.cjs');
const metadata=()=>({name:'projects/ygo-synapse/locations/asia-northeast3/functions/syncYoutubeMembershipCsvFromDrive',state:'ACTIVE',serviceConfig:{environmentVariables:{
  MEMBERSHIP_DRIVE_SYNC_ENABLED:'true',MEMBERSHIP_DRIVE_FOLDER_ID:'synthetic-folder',
  MEMBERSHIP_DRIVE_READER_SERVICE_ACCOUNT:'synthetic-reader@ygo-synapse.iam.gserviceaccount.com',
  USER_DATABASE_URL:'legacy-database',USER_PROFILE_WRITER_MODE:'production',PRIVATE_SECRET:'must-not-copy',
}}});
test('운영 SQL 설정과 예약 작업 상태만 승계하고 기존 DB·비밀값은 제외한다',()=>{
 const result=prepare(metadata());assert.match(result,/CARD_CATALOG_BACKEND="supabase"/);
 assert.match(result,/MEMBERSHIP_DRIVE_SYNC_ENABLED="true"/);
 assert.doesNotMatch(result,/legacy-database|must-not-copy|USER_PROFILE_WRITER|PRIVATE_SECRET/);
});
test('일러스트 검수는 명시한 배포에서만 켜고 DB 접속 정보는 환경 파일에 복사하지 않는다',()=>{
 const data=metadata();
 data.serviceConfig.environmentVariables.ARTWORK_REVIEW_ENABLED='1';
 assert.doesNotMatch(prepare(data,{}),/ARTWORK_REVIEW|TRANSITION_ARTWORK_BUCKET/);
 const output=prepare(data,{ARTWORK_REVIEW_ENABLED:'1',ARTWORK_REVIEW_DATABASE_URL:'must-not-copy'});
 assert.match(output,/ARTWORK_REVIEW_ENABLED="1"/);
 assert.match(output,/TRANSITION_ARTWORK_BUCKET="ygo-synapse-transition-artworks"/);
 assert.doesNotMatch(output,/ARTWORK_REVIEW_DATABASE_URL|must-not-copy/);
});
test('다른 함수·중간 배포·빠진 예약 설정·설정 삽입은 배포 전에 거부한다',()=>{
 for(const change of [m=>m.name+='-other',m=>m.state='DEPLOYING',
   m=>delete m.serviceConfig.environmentVariables.MEMBERSHIP_DRIVE_SYNC_ENABLED,
   m=>m.serviceConfig.environmentVariables.MEMBERSHIP_DRIVE_FOLDER_ID='invalid\nSECRET=value']) {
   const value=metadata();change(value);assert.throws(()=>prepare(value));
 }
});
