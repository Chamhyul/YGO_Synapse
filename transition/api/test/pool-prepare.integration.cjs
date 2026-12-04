'use strict';
const{test}=require('node:test'),assert=require('node:assert/strict');
const{createDatabase}=require('../db.cjs');
test('API 준비는 일반 세션 두 개를 유지하며 동시 요청의 새 세션에도 UID가 남지 않는다',async()=>{
 const url=new URL(process.env.DATABASE_URL);assert.equal(url.hostname,'database-test');assert.equal(url.pathname,'/demo_synapse_transition_test');
 const db=createDatabase(url.href,4,'synapse_transition_api',{prepareCatalog:true}),clients=[];
 try{
  await db.ready();assert.equal(db.pool.options.min,2);assert.equal(db.pool.options.max,4);assert.equal(db.pool.totalCount,2);assert.equal(db.pool.idleCount,2);
  for(let i=0;i<4;i++)clients.push(await db.pool.connect());
  assert.equal(db.pool.totalCount,4);
  for(const client of clients){
   const state=(await client.query("select current_user as role,nullif(current_setting('synapse.uid',true),'') as uid")).rows[0];
   assert.equal(state.role,'synapse_transition_api');assert.equal(state.uid,null);
   const prepared=await client.query('select * from catalog.card_printings limit 0');assert.equal(prepared.rowCount,0);
  }
  db.pool.options.idleTimeoutMillis=40;
  while(clients.length)clients.pop().release();
  await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal(db.pool.totalCount,2);assert.equal(db.pool.idleCount,2);
  await db.withUser('synthetic-ready-user',async client=>assert.equal((await client.query("select current_setting('synapse.uid') as uid")).rows[0].uid,'synthetic-ready-user'),{readOnly:true});
  assert.equal((await db.pool.query("select nullif(current_setting('synapse.uid',true),'') as uid")).rows[0].uid,null);
  const writer=createDatabase(url.href,2);try{assert.equal(writer.pool.options.min,0);assert.equal(writer.pool.options.onConnect,undefined);}finally{await writer.close();}
 }finally{for(const client of clients)client.release();await db.close();}
});
