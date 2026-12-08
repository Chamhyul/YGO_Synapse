'use strict';
const {test,before,after}=require('node:test'),assert=require('node:assert/strict'),{Pool}=require('pg');
const {createDatabase}=require('../db.cjs'),{createRepository}=require('../repository.cjs');
let admin,db,repo;const users=['synthetic-batch-owner',"synthetic'\\; SELECT pg_sleep(99);--\n$1"];
before(async()=>{
 for(const key of ['DATABASE_URL','TEST_ADMIN_DATABASE_URL']){const u=new URL(process.env[key]);assert.equal(u.hostname,'database-test');assert.equal(u.pathname,'/demo_synapse_transition_test');}
 admin=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});db=createDatabase(process.env.DATABASE_URL,1);repo=createRepository(db);await db.ready();
 for(const uid of users)await repo.createDemo(uid);
});
after(async()=>{
 await db?.close();if(admin){for(const uid of users)for(const table of ['inventory_items','storage_locations','user_preferences','inventory_heads','user_profiles','user_subjects'])await admin.query('delete from app.'+table+' where user_id=$1',[uid]);await admin.end();}
});
test('한 묶음의 실제 UID·읽기 전용·RR과 RLS를 보존하고 같은 연결에서 UID를 회수한다',async()=>{
 assert.equal(db.pool.options.idleTimeoutMillis,120_000);
 let pid;
 for(const uid of users){
  const result=await db.readUser(uid,`select current_setting('synapse.uid') as uid,current_setting('transaction_isolation') as isolation,
   current_setting('transaction_read_only') as readonly,pg_backend_pid() as pid,
   (select count(*)::int from app.inventory_items where user_id<>$1) as foreign_count,
   (select count(*)::int from app.inventory_items where user_id=$1) as own_count`);
  const row=result.rows[0];assert.equal(row.uid,uid);assert.equal(row.isolation,'repeatable read');assert.equal(row.readonly,'on');assert.equal(row.foreign_count,0);assert.equal(row.own_count,1);
  if(pid!==undefined)assert.equal(row.pid,pid);
  pid=row.pid;
  const outside=(await db.pool.query("select pg_backend_pid() pid,nullif(current_setting('synapse.uid',true),'') uid")).rows[0];assert.equal(outside.pid,pid);assert.equal(outside.uid,null);
 }
});
test('묶음 중 SQL 오류·쓰기 시도·시간 초과는 부분 응답 없이 롤백하고 다음 UID를 격리한다',async()=>{
 await assert.rejects(db.readUser(users[0],'select 1/0'),{code:'22012'});
 await assert.rejects(db.withUserRead(users[0],["select current_setting('synapse.uid') uid"],client=>client.query('select 1/0')),{code:'22012'});
 await assert.rejects(db.withUserRead(users[0],['select 1'],async client=>{await client.query('select 1/0').catch(()=>{});return 'partial';}),/READ_COMMIT_FAILED/);
 await assert.rejects(db.readUser(users[0],"insert into app.user_preferences(user_id)values($1)returning user_id"),{code:'25006'});
 await db.pool.query('set statement_timeout=20');
 try{await assert.rejects(db.readUser(users[0],'select pg_sleep(0.1)'),{code:'57014'});}finally{await db.pool.query('set statement_timeout=10000');}
 assert.equal((await db.pool.query("select nullif(current_setting('synapse.uid',true),'') uid")).rows[0].uid,null);
 assert.equal((await db.readUser(users[1],"select user_id from app.user_subjects where user_id=$1")).rows[0].user_id,users[1]);
});
test('롤백도 실패한 연결은 풀에서 버리고 새 연결로 다음 요청을 처리한다',async()=>{
 const client=await db.pool.connect(),pid=(await client.query('select pg_backend_pid() pid')).rows[0].pid,query=client.query.bind(client);
 client.query=(sql,...args)=>sql==='ROLLBACK'?Promise.reject(Error('synthetic rollback failure')):query(sql,...args);client.release();
 await assert.rejects(db.readUser(users[0],'select 1/0'),{code:'22012'});
 const row=(await db.readUser(users[1],"select pg_backend_pid() pid,current_setting('synapse.uid') uid")).rows[0];assert.notEqual(row.pid,pid);assert.equal(row.uid,users[1]);
});
test('로그인 한 묶음은 기존 프로필 날짜·설정·보유 순서와 같은 읽기 모델을 반환한다',async()=>{
 const legacy=createRepository({pool:db.pool,withUser:db.withUser});
 for(const uid of users)for(const locale of ['ko','ja','en'])assert.deepEqual(await repo.loginView(uid,locale),await legacy.loginView(uid,locale));
});
test('첫 묶음 뒤 외부 수량 변경이 완료돼도 후속 SELECT는 같은 RR 스냅샷을 읽는다',async()=>{
 const uid=users[0],sql='select quantity::text from app.inventory_items where user_id=$1 order by id',original=(await db.readUser(uid,sql)).rows;
 try{
  await db.withUserRead(uid,[sql],async(client,[initial])=>{
   await admin.query('update app.inventory_items set quantity=quantity+1 where user_id=$1',[uid]);
   assert.deepEqual((await client.query(sql,[uid])).rows,initial.rows);assert.deepEqual(initial.rows,original);
  });
  assert.notDeepEqual((await db.readUser(uid,sql)).rows,original);
 }finally{await admin.query('update app.inventory_items set quantity=$2 where user_id=$1',[uid,original[0].quantity]);}
});
test('미가입은 보유·카탈로그를 반환하지 않고 묶음 종료 뒤 기존 거부 계약을 유지한다',async()=>{
 const uid='synthetic-unregistered-batch';await admin.query('insert into app.user_subjects(user_id)values($1)',[uid]);
 const read=db.withUserRead;let sql;db.withUserRead=(owner,texts,action,options)=>{sql=texts;return read(owner,texts,action,options);};
 try{
  await assert.rejects(repo.loginView(uid),{message:'REGISTRATION_REQUIRED'});
  assert.equal((await db.pool.query("select nullif(current_setting('synapse.uid',true),'') uid")).rows[0].uid,null);
  await db.withUserRead(uid,sql,async(_client,[subject,inventory])=>{assert.equal(subject.rows[0].registered,false);assert.deepEqual(inventory.rows,[]);});
  const plan=await db.withUser(uid,async client=>(await client.query('explain(analyze,format json) '+sql[1],[uid])).rows[0]['QUERY PLAN'][0],{readOnly:true}),scans=[];
  function visit(n){if(['inventory_items','cards','printing_variants'].includes(n['Relation Name']))scans.push(n);for(const c of n.Plans||[])visit(c);}visit(plan.Plan);
  assert(scans.length>0);assert(scans.every(n=>n['Actual Loops']===0));
 }finally{db.withUserRead=read;await admin.query('delete from app.user_subjects where user_id=$1',[uid]);}
});
test('다른 UID 동시 요청·풀 대기에서도 개인 행과 전체 결과가 섞이지 않는다',async()=>{
 const legacy=createRepository({pool:db.pool,withUser:db.withUser}),expected=await Promise.all(users.map(uid=>legacy.loginView(uid)));
 const values=await Promise.all(Array.from({length:12},(_,i)=>repo.loginView(users[i%2])));
 for(let i=0;i<values.length;i++)assert.deepEqual(values[i],expected[i%2]);assert.equal(db.pool.waitingCount,0);
});
