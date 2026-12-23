'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {Pool}=require('pg');
const {createDatabase}=require('../db.cjs');
const {createRepository}=require('../repository.cjs');
function local(key){
 const u=new URL(process.env[key]);
 assert.equal(u.hostname,'database-test');
 assert.equal(u.pathname,'/demo_synapse_transition_test');
 return u.href;
}

test('판본 뷰는 원본 RLS와 CID 제약을 유지하고 변경·롤백·누락·읽기 권한을 구분한다',async()=>{
 const admin=new Pool({connectionString:local('TEST_ADMIN_DATABASE_URL')});
 const db=createDatabase(local('DATABASE_URL'),1);
 const uid='demo-'+randomUUID().replaceAll('-','');
 const repo=createRepository(db);
 const direct=createRepository({...db,hasLoginVariants:()=>false});
 try{
  await db.ready();
  assert.equal(db.hasLoginVariants(),true);
  const {rows:[acl]}=await admin.query(`select relkind='v' and 'security_invoker=true'=any(reloptions) as invoker,
   (select relrowsecurity from pg_class where oid='catalog.printing_variants'::regclass) as secured,
   has_column_privilege('synapse_transition_crawler','catalog.printing_variants','login_cid','UPDATE') as override,
   has_table_privilege('synapse_transition_crawler',oid,'INSERT,UPDATE,DELETE,TRUNCATE') as writes,
   has_function_privilege('synapse_transition_api','catalog.set_variant_login_cid()','EXECUTE') as execute
   from pg_class where oid='catalog.login_variants_v1'::regclass`);
  assert.deepEqual(acl,{invoker:true,secured:true,override:false,writes:false,execute:false});
  await assert.rejects(db.pool.query('delete from catalog.login_variants_v1 where false'),{code:'42501'});
  await repo.createDemo(uid);
  const baseline=await direct.loginView(uid);
  assert.equal(baseline.items.length,1);
  const id=baseline.items[0].variantId;
  const phases=[];
  const read=()=>repo.loginView(uid,'ko',{timing:(key,work)=>{phases.push(key);return work();}});
  assert.deepEqual(await read(),baseline);
  assert(!phases.includes('db_variant_fallback'));
  await assert.rejects(repo.loginView('no-profile-'+uid),/REGISTRATION_REQUIRED/);
  const c=await admin.connect();
  try{
   await c.query('begin');
   await c.query('update catalog.printing_variants set is_active=false where id=$1',[id]);
   assert.equal((await c.query('select is_active from catalog.login_variants_v1 where id=$1',[id])).rows[0].is_active,false);
   assert.deepEqual(await read(),baseline);
   await c.query('rollback');
   assert.deepEqual(await read(),baseline);
   await assert.rejects(c.query('update catalog.printing_variants set login_cid=0 where id=$1',[id]),{code:'23503'});
   // 뷰에서 행을 삭제하면 실제 판본이 삭제되므로 해당 조회에만 누락을 주입한다.
   const missing=createRepository({...db,withUserRead:(user,queries,work,options)=>
    db.withUserRead(user,queries,async(client,results)=>{
     results[1].rows[0].cid=null;
     return work(client,results);
    },options)});
   assert.deepEqual(await missing.loginView(uid,'ko',{timing:(key,work)=>{phases.push(key);return work();}}),baseline);
   assert(phases.includes('db_variant_fallback'));
  }finally{
   await c.query('rollback');
   c.release();
  }
  await admin.query('revoke select on catalog.login_variants_v1 from synapse_transition_api');
  try{
   await db.ready();
   assert.equal(db.hasLoginVariants(),false);
   assert.deepEqual(await read(),baseline);
  }finally{await admin.query('grant select on catalog.login_variants_v1 to synapse_transition_api');}
 }finally{
  await db.close();
  for(const table of ['inventory_items','storage_locations','user_preferences','inventory_heads','user_profiles','user_subjects'])
   await admin.query('delete from app.'+table+' where user_id=$1',[uid]);
  await admin.end();
 }
});
