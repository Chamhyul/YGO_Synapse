'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const C=require('../services/membershipCsvWriterContract');
test('기존 명단 백업의 활성 참조·작업 형식·회원 시각과 지문을 대조한다',()=>{
  const member={channelId:'UC'+'b'.repeat(22),memberName:'합성 회원',levelName:'A'};
  const original=[member],normal={members:original,fingerprint:C.digest(original)};
  const active={revision:'a'.repeat(32),fingerprint:normal.fingerprint,count:1,updatedAt:0};
  assert.deepEqual(C.controlValue({active,operations:{}}).active,active);
  assert.throws(()=>C.controlValue({active:{...active,revision:'bad'},operations:{}}));
  assert.throws(()=>C.candidateValue({...normal,members:[{...member,levelName:'B'}]}));
  assert.throws(()=>C.fromLegacyOperation({actor:'admin',binding:'a'.repeat(64),status:'pending',startedAt:0,unexpected:true}));
  assert.deepEqual(C.valueFor('csv/legacyUsers',original),original);
  assert.deepEqual(C.candidateValue(normal),normal);
  assert.equal(C.legacyRevision(original),'legacy-'+createHash('sha256').update(JSON.stringify(original)).digest('hex'));
  for(const updatedAt of [0,1700000000000,Number.MAX_SAFE_INTEGER]){
    const members=[{...member,updatedAt}],before=structuredClone(members);
    const legacy={members,fingerprint:C.digest(members),legacyList:true};
    assert.deepEqual(C.valueFor('csv/legacyUsers',members),before);
    assert.deepEqual(C.candidateValue(legacy),{members:before,fingerprint:legacy.fingerprint});
    assert.deepEqual(members,before);
    assert.throws(()=>C.candidateValue({members,fingerprint:C.digest(members)}));
    assert.throws(()=>C.candidateValue({...legacy,fingerprint:C.digest(original)}));
  }
  for(const updatedAt of [-1,0.5,Number.MAX_SAFE_INTEGER+1,'0',null,NaN,Infinity]){
    const members=[{...member,updatedAt}];
    assert.throws(()=>C.valueFor('csv/legacyUsers',members));
    assert.throws(()=>C.candidateValue({members,fingerprint:C.digest(members),legacyList:true}));
  }
  for(const changed of [{...member,updatedAt:0,unexpected:true},{...member,memberName:' 합성 회원 ',updatedAt:0},{...member,channelId:'invalid',updatedAt:0}]){
    const members=[changed];
    assert.throws(()=>C.valueFor('csv/legacyUsers',members));
    assert.throws(()=>C.candidateValue({members,fingerprint:C.digest(members),legacyList:true}));
  }
});
