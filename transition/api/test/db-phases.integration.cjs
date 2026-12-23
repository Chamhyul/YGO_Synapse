'use strict';
const{test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{performance}=require('node:perf_hooks');
const{createDatabase}=require('../db.cjs'),{createRepository}=require('../repository.cjs');
function local(){const url=new URL(process.env.DATABASE_URL);assert.equal(url.hostname,'database-test');assert.equal(url.pathname,'/demo_synapse_transition_test');return url.href;}
function recorder(){const phases={};return{phases,onTiming:(n,ms)=>{assert(/^(db|membership_db)_[a-z_]+$/.test(n));assert(Number.isFinite(ms)&&ms>=0);phases[n]=(phases[n]||0)+ms;},timing:async(n,work)=>{const at=performance.now();try{return await work();}finally{phases[n]=(phases[n]||0)+performance.now()-at;}}};}
test('공개 자동완성의 연결 준비·풀 대기·SQL을 구분하고 오류 연결을 반납한다',async()=>{
 const db=createDatabase(local(),1,'synapse_transition_api',{prepareCatalog:true});
 const repo=createRepository(db);
 try{
  const fresh=recorder(),first=await repo.search('0','ko','0',5,{autocomplete:true,onTiming:fresh.onTiming});
  for(const key of ['db_acquire','db_connect','db_prepare','db_pool_wait','db_sql'])assert(Number.isFinite(fresh.phases[key]),key);
  assert(fresh.phases.db_connect>0);assert(fresh.phases.db_prepare>0);
  assert(Math.abs(fresh.phases.db_acquire-fresh.phases.db_connect-fresh.phases.db_prepare-fresh.phases.db_pool_wait)<2);
  assert.deepEqual(first,await repo.search('0','ko','0',5,{autocomplete:true}));
  const held=await db.pool.connect(),queued=recorder();
  const pending=repo.search('0','ko','0',5,{autocomplete:true,onTiming:queued.onTiming});
  await new Promise(resolve=>setTimeout(resolve,30));held.release();
  assert.deepEqual(await pending,first);assert(queued.phases.db_pool_wait>=20);
  assert.equal(queued.phases.db_connect,0);assert.equal(queued.phases.db_prepare,0);
  const failed=recorder();await assert.rejects(db.queryCatalog('select missing_column_for_timing_test',[],failed));
  assert(failed.phases.db_sql>=0);assert.equal(db.pool.totalCount,0);
  assert.deepEqual(await repo.search('0','ko','0',5,{autocomplete:true,onTiming:()=>{throw Error('controlled logger failure');}}),first);
 }finally{await db.close();}
});
test('새 연결은 빈 UID 로그인 SQL과 소량의 공개 카드만 읽고 UID를 반납한다',async()=>{
 const db=createDatabase(local(),1,'synapse_transition_api',{prepareCatalog:true}),prepare=db.pool.options.onConnect;
 let seeds=0,batches=0,cache=0;
 db.pool.options.onConnect=async client=>{
  const query=client.query.bind(client);
  client.query=async(sql,...args)=>{
   assert(!/\b(insert|update|delete)\b/i.test(sql));
   if(/\bapp\./i.test(sql)){
    const state=(await query("select current_setting('synapse.uid') uid,current_setting('transaction_read_only') readonly")).rows[0];
    assert.equal(state.uid,'');assert.equal(state.readonly,'on');
    assert.match(sql,/registered_subject/);assert.doesNotMatch(sql,/join catalog.rarity_labels/);
    batches++;
   }
   const result=await query(sql,...args);
   if(/\bapp\./i.test(sql))assert.deepEqual(result.map(r=>r.rows.length),[0,0,0]);
   if(sql.includes('catalog.cards order by cid'))seeds=result.rows.length;
   if(sql.includes('packed.entries'))cache++;
   return result;
  };
  try{await prepare(client);}finally{client.query=query;}
 };
 try{
  const c=await db.pool.connect();
  try{assert.equal((await c.query("select nullif(current_setting('synapse.uid',true),'') uid")).rows[0].uid,null);}
  finally{c.release();}
  assert(seeds>0&&seeds<=8);assert.equal(batches,1);assert.equal(cache,1);
 }finally{await db.close();}
});
test('준비 중 빈 UID 격리가 깨지면 준비 실패로 닫고 트랜잭션을 종료한다',async()=>{
 for(const index of [0,1,2]){
  const queries=[],repo=createRepository({}),client={query:async sql=>{
   queries.push(sql);
   if(sql.includes('registered_subject'))return [0,1,2].map(i=>({command:'SELECT',rows:i===index?[{}]:[]}));
   return [{command:'BEGIN'},{command:'SELECT',rows:[{uid:'',readonly:'on',isolation:'repeatable read'}]}];
  }};
  await assert.rejects(repo.prepareLoginRead(client),/빈 UID 격리/);
  assert.equal(queries.at(-1),'ROLLBACK');assert(!queries.some(sql=>sql.includes('join lateral')));
 }
});
test('새 연결의 획득은 연결/준비/풀대기로 나누고 재사용 연결은 연결·준비를 다시 세지 않는다',async()=>{
 const db=createDatabase(local(),1,'synapse_transition_api',{prepareCatalog:true});
 try{for(let sample=0;sample<2;sample++){const r=recorder();await db.withUser('synthetic-phases',c=>c.query('select 1'),{readOnly:true,onTiming:r.onTiming});for(const n of ['acquire','connect','prepare','pool_wait','begin','uid','commit'])assert(Number.isFinite(r.phases['db_'+n]));assert(Math.abs(r.phases.db_acquire-r.phases.db_connect-r.phases.db_prepare-r.phases.db_pool_wait)<2);if(sample){assert.equal(r.phases.db_connect,0);assert.equal(r.phases.db_prepare,0);}else{assert(r.phases.db_connect>0);assert(r.phases.db_prepare>0);}}}finally{await db.close();}
});
test('한쪽 준비가 실패해도 남은 연결을 반납하고 두 세션을 다시 준비할 수 있다',async()=>{
 const db=createDatabase(local(),4,'synapse_transition_api',{prepareCatalog:true}),prepare=db.pool.options.onConnect;
 let attempts=0;
 db.pool.options.onConnect=async client=>{
  attempts++;
  if(attempts===1)throw Error('controlled-prepare');
  await prepare(client);
 };
 try{
  await assert.rejects(db.ready(),/controlled-prepare/);
  assert.equal(attempts,2);
  assert.equal(db.pool.waitingCount,0);
  assert.equal(db.pool.idleCount,1);
  assert.equal(db.pool.totalCount,1);
  await db.ready();
  assert.equal(attempts,3);
  assert.equal(db.pool.waitingCount,0);
  assert.equal(db.pool.idleCount,2);
  assert.equal(db.pool.totalCount,2);
 }finally{await db.close();}
});
test('풀 고갈 대기는 SQL 시간과 구분하며 계측 콜백의 실패도 UID/RR/rollback을 바꾸지 않는다',async()=>{
 const db=createDatabase(local(),1);try{const held=await db.pool.connect(),r=recorder();let entered=false;
 const waiting=db.withUser('synthetic-queued',async c=>{entered=true;const v=(await c.query("select current_setting('synapse.uid') as uid,current_setting('transaction_isolation') as isolation,current_setting('transaction_read_only') as readonly")).rows[0];assert.equal(v.uid,'synthetic-queued');assert.equal(v.isolation,'repeatable read');assert.equal(v.readonly,'on');},{readOnly:true,onTiming:r.onTiming});
 await new Promise(resolve=>setTimeout(resolve,30));assert.equal(entered,false);held.release();await waiting;assert(r.phases.db_pool_wait>=20);assert.equal(r.phases.db_connect,0);
 const failed=recorder();await assert.rejects(db.withUser('synthetic-rollback',async()=>{throw Error('controlled');},{readOnly:true,onTiming:failed.onTiming}),/controlled/);assert(failed.phases.db_rollback>=0);
 await db.withUser('synthetic-next',async c=>assert.equal((await c.query("select current_setting('synapse.uid') as uid")).rows[0].uid,'synthetic-next'),{readOnly:true,onTiming:()=>{throw Error('PRIVATE');}});
 assert.equal((await db.pool.query("select nullif(current_setting('synapse.uid',true),'') as uid")).rows[0].uid,null);
 }finally{await db.close();}
});
test('로그인 묶음 SQL의 계측을 켜도 전체 응답과 비등록 거부가 동일하다',async()=>{
 const db=createDatabase(local()),repo=createRepository(db),uid='demo-'+randomUUID().replaceAll('-','');try{await repo.createDemo(uid);const a=await repo.loginView(uid),r=recorder(),b=await repo.loginView(uid,'ko',r);assert.deepEqual(b,a);assert(r.phases.db_read_batch>=0);assert(r.phases.db_catalog_sql>=0);assert(r.phases.db_commit>=0);
 const denied=recorder();await assert.rejects(repo.loginView('synthetic-no-profile','ko',denied),/REGISTRATION_REQUIRED/);assert(denied.phases.db_read_batch>=0);assert(!Object.hasOwn(denied.phases,'db_items_sql'));assert(denied.phases.db_rollback>=0);
 }finally{await db.close();}
});

test('빈 UID와 읽기 전용 반복 읽기가 확인되기 전에는 개인 SQL을 실행하지 않는다',async()=>{
 for(const invalid of [{uid:'other'},{readonly:'off'},{isolation:'read committed'}]){
  const queries=[],client={query:async sql=>{
   queries.push(sql);
   return [{command:'BEGIN'},{command:'SELECT',rows:[{uid:'',readonly:'on',isolation:'repeatable read',...invalid}]}];
  }};
  await assert.rejects(createRepository({}).prepareLoginRead(client),/빈 UID 격리/);
  assert.equal(queries.length,2);
  assert.doesNotMatch(queries[0],/app\./);
  assert.equal(queries[1],'ROLLBACK');
 }
});

test('로그인 시간은 연결별 첫 시도에만 첫 조회를 표시하고 사용자 응답에 섞이지 않는다',async()=>{
 const db=createDatabase(local(),1,'synapse_transition_api',{prepareCatalog:true});
 const repo=createRepository(db),uid='demo-'+randomUUID().replaceAll('-','');
 try{
  await repo.createDemo(uid);
  let baseline;
  for(const fresh of [true,false,true]){
   if(fresh)(await db.pool.connect()).release(true);
   const r=recorder(),view=await repo.loginView(uid,'ko',r),p=r.phases;
   baseline??=view;
   assert.deepEqual(view,baseline);
   assert.equal(Object.hasOwn(p,'db_first_read'),fresh);
   for(const key of ['state_pg','items_pg','read_other','catalog_pg','catalog_other','transform'])assert(p['db_'+key]>=0,key);
   if(fresh)assert.equal(p.db_first_read,p.db_read_batch);
   assert(Math.abs(p.db_state_pg+p.db_items_pg+p.db_read_other-p.db_read_batch)<0.001);
   assert(p.db_catalog_pg+p.db_catalog_other<=p.db_catalog_sql+1);
  }
  assert.deepEqual(await repo.loginView(uid),baseline);
  assert.deepEqual(await repo.loginView(uid,'ko',{onTiming:()=>{throw Error('controlled');}}),baseline);
 }finally{await db.close();}
});

test('DB 경과 시간이 드라이버 측정보다 크면 음수 잔여 시간만 생략한다',async()=>{
 const db=createDatabase(local(),1),repo=createRepository(db),uid='demo-'+randomUUID().replaceAll('-','');
 try{
  await repo.createDemo(uid);
  const baseline=await repo.loginView(uid),r=recorder();
  const c=await db.pool.connect(),query=c.query.bind(c);
  c.query=async(sql,...args)=>{
   const result=await query(sql,...args);
   if(Array.isArray(result)&&sql.includes('as elapsed'))result[5].rows[0].elapsed=60000;
   if(result.rows?.[0]?.elapsed!==undefined)result.rows[0].elapsed=60000;
   return result;
  };
  c.release();
  assert.deepEqual(await repo.loginView(uid,'ko',r),baseline);
  assert(r.phases.db_items_pg>0);
  assert.equal(r.phases.db_catalog_pg,60000);
  assert.equal(r.phases.db_read_other,undefined);
  assert.equal(r.phases.db_catalog_other,undefined);
 }finally{await db.close();}
});
