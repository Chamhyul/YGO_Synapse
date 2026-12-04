'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createMembershipClaimsEnqueue, dispatchCommittedMembershipClaims } = require('../services/supabaseMembershipClaimsDispatch');

test('관리형 운영에서만 고정 작업 큐에 UID를 전송한다', async () => {
  const production={projectId:'ygo-synapse',env:{K_SERVICE:'api',K_REVISION:'revision'}};
  const sent=[];
  const getFunctions=()=>({taskQueue(name){return {async enqueue(data,options){sent.push({name,data,options});}};}});
  await createMembershipClaimsEnqueue(getFunctions,production)('synthetic-uid');
  assert.deepEqual(sent,[{
    name:'projects/ygo-synapse/locations/asia-northeast3/functions/processMembershipClaimsTask',
    data:{uid:'synthetic-uid'},options:{dispatchDeadlineSeconds:30},
  }]);
  assert.equal(createMembershipClaimsEnqueue(getFunctions,{...production,env:{}}),undefined);
  assert.equal(createMembershipClaimsEnqueue(getFunctions,{...production,projectId:'demo-test'}),undefined);
  assert.equal(createMembershipClaimsEnqueue(getFunctions,{
    ...production,env:{...production.env,FIREBASE_AUTH_EMULATOR_HOST:'emulators:9099'},
  }),undefined);
});

test('접수가 실패하거나 늦어져도 검증 응답 경로는 계속 진행한다', async t => {
  const warning=t.mock.method(console,'warn',()=>{});
  await dispatchCommittedMembershipClaims('synthetic-uid',()=>Promise.reject(Error('synthetic queue failure')));
  let rejectLate;
  const late=new Promise((_,reject)=>{rejectLate=reject;});
  await dispatchCommittedMembershipClaims('synthetic-uid',()=>late,10);
  rejectLate(Error('late rejection'));
  assert.equal(warning.mock.callCount(),2);
  for (const call of warning.mock.calls) {
    assert.deepEqual(JSON.parse(call.arguments[0]),{severity:'WARNING',event:'membership_claims_dispatch_deferred'});
  }
});
