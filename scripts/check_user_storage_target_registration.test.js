'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validate } = require('./check_user_storage_target_registration.cjs');
const fixture = () => ({ projectId: 'synthetic-project', targets: [{ id: 'user-data', projectId: 'synthetic-project',
  instanceId: 'synthetic-project-default-rtdb', location: 'asia-southeast1',
  databaseURL: 'https://synthetic-project-default-rtdb.asia-southeast1.firebasedatabase.app/', writerRunId: 'a'.repeat(32) }] });

test('Supabase 전환 후에는 운영 RTDB 등록을 비워야 하며 재등록을 거부한다', () => {
  assert.deepEqual(validate({...fixture(),targets:[],backend:'supabase'}),{targets:0,backend:'supabase',valid:true});
  assert.throws(()=>validate({...fixture(),backend:'supabase'}));
});
