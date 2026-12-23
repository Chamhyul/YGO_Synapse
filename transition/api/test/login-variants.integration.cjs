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

test('공개 판본 캐시와 원본 조인은 응답이 동일하고 변경·롤백·누락·읽기 권한을 구분한다',async()=>{
 const admin=new Pool({connectionString:local('TEST_ADMIN_DATABASE_URL')});
 const db=createDatabase(local('DATABASE_URL'),1);
 const uid='demo-'+randomUUID().replaceAll('-','');
 const repo=createRepository(db);
 const direct=createRepository({...db,hasLoginVariants:()=>false});
 try{
  await db.ready();
  assert.equal(db.hasLoginVariants(),true);
  const {rows:[acl]}=await admin.query(`select relrowsecurity as secured,
   has_table_privilege('synapse_transition_crawler',oid,'INSERT,UPDATE,DELETE,TRUNCATE') as writes,
   has_function_privilege('synapse_transition_api','catalog.sync_login_variant_v1()','EXECUTE') as execute
   from pg_class where oid='catalog.login_variants_v1'::regclass`);
  assert.deepEqual(acl,{secured:true,writes:false,execute:false});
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
   await c.query('delete from catalog.login_variants_v1 where id=$1',[id]);
   assert.deepEqual(await read(),baseline);
   assert(phases.includes('db_variant_fallback'));
  }finally{
   await c.query('rollback');
   await c.query(`insert into catalog.login_variants_v1(id,printing_id,artwork_source_id,cid,rarity_id,is_active)
    select v.id,v.printing_id,v.artwork_source_id,p.cid,v.rarity_id,v.is_active
    from catalog.printing_variants v join catalog.card_printings p on p.id=v.printing_id
    where v.id=$1 on conflict(id) do nothing`,[id]);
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
