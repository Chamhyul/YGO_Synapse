'use strict';
const{test}=require('node:test'),assert=require('node:assert/strict'),{Pool}=require('pg');
const{createDatabase}=require('../db.cjs');
test('35초 유휴 뒤에도 제한된 연결을 재사용하고 UID 트랜잭션 상태는 다음 사용자에게 남기지 않는다',async()=>{
 const url=new URL(process.env.DATABASE_URL);assert.equal(url.hostname,'database-test');assert.equal(url.pathname,'/demo_synapse_transition_test');
 const before=new Pool({connectionString:url.href,max:1,idleTimeoutMillis:30000}),after=createDatabase(url.href,1);
 const pid=async pool=>{const client=await pool.connect();try{return(await client.query('select pg_backend_pid() as id')).rows[0].id;}finally{client.release();}};
 try{
  const oldFirst=await pid(before),nextFirst=await pid(after.pool);
  await new Promise(resolve=>setTimeout(resolve,35000));
  assert.notEqual(await pid(before),oldFirst);assert.equal(await pid(after.pool),nextFirst);
  for(const uid of ['synthetic-first','synthetic-second'])await after.withUser(uid,async client=>{
   assert.equal((await client.query("select current_setting('synapse.uid',true) as uid")).rows[0].uid,uid);
  },{readOnly:true});
  assert.equal((await after.pool.query("select nullif(current_setting('synapse.uid',true),'') as uid")).rows[0].uid,null);
 }finally{await Promise.all([before.end(),after.close()]);}
});
