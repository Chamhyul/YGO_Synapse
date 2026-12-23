'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {Pool}=require('pg'),{performance}=require('node:perf_hooks'),{gunzipSync}=require('node:zlib');
const {seed,cleanup}=require('./benchmark_login_catalog_sql.cjs');
const beforeDb=require('/workspace/baseline/api/db.cjs').createDatabase,beforeRepo=require('/workspace/baseline/api/repository.cjs').createRepository;
const afterDb=require('../transition/api/db.cjs').createDatabase,afterRepo=require('../transition/api/repository.cjs').createRepository;
const {createServer}=require('../transition/api/server.cjs');
for(const key of ['DATABASE_URL','TEST_ADMIN_DATABASE_URL']){const u=new URL(process.env[key]);assert.equal(u.hostname,'database-test');assert.equal(u.pathname,'/demo_synapse_transition_test');}
const admin=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL}),users=new Map(),systems={},records=[];
const compact=process.argv.includes('--compact-items');
const combined=process.argv.includes('--combine-catalog');
// 두 변경을 분리한 비교용 API 모듈을 /workspace/items, /workspace/details에 마운트한다.
const variants=process.argv.includes('--variants');
const modes=variants?['before','items','details','after']:['before','after'];
const sample=Number(process.env.PUBLIC_SAMPLE_SIZE||0);
assert(!variants || (compact && !combined && !sample));
assert(!combined || (compact && !sample));
const delays=combined?[0,5]:compact?[0]:[0,5];
const sessions=compact?['first','reused']:['reused'];
const root=process.env.TEST_ARTIFACT_DIR,median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
const plain=value=>JSON.parse(JSON.stringify(value));
function recordFile(name,value){if(root){fs.mkdirSync(root,{recursive:true});fs.writeFileSync(path.join(root,name),JSON.stringify(value,null,2)+'\n');}}
function countDatabase(db,measurement){const clients=new WeakSet();db.pool.on('acquire',client=>{
 if(clients.has(client))return;clients.add(client);const query=client.query.bind(client);
 client.query=(...args)=>{
  if(!measurement.active)return query(...args);measurement.calls++;
  if(!measurement.delay)return query(...args);
  return new Promise(resolve=>setTimeout(resolve,measurement.delay)).then(()=>query(...args));
 };
});}
async function prepare({extraModes=[],counts=[0,1,64,1000],configure}={}){
 await seed(admin);
 if(compact){
  while((await admin.query('select catalog.refresh_login_cards_v1() as n')).rows[0].n>0){}
  await admin.query('analyze catalog.login_cards_v1');
  if((await admin.query("select to_regprocedure('catalog.refresh_login_details_v1()') is not null as ready")).rows[0].ready){
   while((await admin.query('select catalog.refresh_login_details_v1() as n')).rows[0].n>0){}
   await admin.query('analyze catalog.login_printings_v1;analyze catalog.login_rarities_v1;analyze catalog.login_pending_v1');
  }
 }
 await admin.query("create role roundtrip_member_test login password 'local_test_only' in role synapse_membership_writer");
 for(const count of counts){
  const uid='synthetic-roundtrip-'+count;users.set(count,uid);
  await admin.query('insert into app.user_subjects(user_id)values($1)',[uid]);
  await admin.query("insert into app.user_profiles(user_id,nickname,registration_completed)values($1,'합성 회원',true)",[uid]);
  await admin.query("insert into app.inventory_heads(user_id,state,revision,generation,next_location_number)values($1,'active',7,4,2)",[uid]);
  await admin.query("insert into app.storage_locations(user_id,name,position,location_number)values($1,'합성 위치',1,1),($1,'빈 위치',2,2)",[uid]);
  await admin.query("insert into app.user_preferences(user_id,theme,is_detail_mode,hide_membership_verify)values($1,'dark',true,false)",[uid]);
  await admin.query(`insert into app.inventory_items(user_id,variant_id,location_id,quantity)
   select $1,v.id,l.id,(p.cid%3)+1 from catalog.card_printings p join catalog.printing_variants v on v.printing_id=p.id
   join catalog.artwork_sources s on s.id=v.artwork_source_id join app.storage_locations l on l.user_id=$1 and l.position=1
   where p.cid between 920001 and $2 and p.pid='sql-bench-1' and s.official_ciid=1`,[uid,920000+count]);
 }
 await admin.query('analyze app.user_subjects;analyze app.user_profiles;analyze app.inventory_heads;analyze app.inventory_items;analyze app.storage_locations;analyze app.user_preferences');
 for(const mode of [...modes,...extraModes]){
  const variant=mode==='items'||mode==='details';
  const createDb=variant?require('/workspace/'+mode+'/api/db.cjs').createDatabase:!combined && mode==='before'?beforeDb:afterDb,measurement={active:false,calls:0,delay:0};
  const db=compact?createDb(process.env.DATABASE_URL,1,'synapse_transition_api',{prepareCatalog:true}):createDb(process.env.DATABASE_URL);
  await configure?.(mode,db);
  if(mode==='after' && combined)await require('./fixtures/login-sql-experiment.cjs').combine(db);
  if(mode==='after' && sample)require('./fixtures/login-sql-experiment.cjs').sampleSize(db,sample);
  const url=new URL(process.env.DATABASE_URL);url.username='roundtrip_member_test';
  const member=createDb(url.href,2);countDatabase(db,measurement);countDatabase(member,measurement);await db.ready();
  const repo=(variant?require('/workspace/'+mode+'/api/repository.cjs').createRepository:!combined && mode==='before'?beforeRepo:afterRepo)(db);
  const app=createServer({config:{mode:'firebase',environment:'production',webRoot:'/missing'},database:{...db,close:async()=>{}},repository:repo,
   authentication:{verify:async h=>{const uid=h?.slice(7);if(![...users.values()].includes(uid))throw Error('UNAUTHORIZED');return uid;},verifyAppCheck:async t=>assert.equal(t,'synthetic-proof'),currentAccount:async uid=>({uid,customClaims:{}})},membershipWriter:{database:member}});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));systems[mode]={db,member,repo,measurement,app};
 }
}
async function request(mode,count,locale){
 const system=systems[mode],uid=users.get(count),route='/api/v2/registration?includeUserData=true&initialView=inventory-v1&inventoryLocale='+locale;
 return new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port:system.app.server.address().port,path:route,headers:{Authorization:'Bearer '+uid,'X-Firebase-AppCheck':'synthetic-proof','Accept-Encoding':'gzip'}},res=>{
  const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>{const wire=Buffer.concat(chunks),raw=res.headers['content-encoding']==='gzip'?gunzipSync(wire):wire;
   const phases=Object.fromEntries((res.headers['server-timing']||'').split(',').map(pair=>pair.trim().split(';dur=')));
   const metrics={};
   for(const key of ['first_read','state_pg','items_pg','read_other','catalog_pg','catalog_other','transform']){
    const ms=Number(phases['db_'+key]);if(Number.isFinite(ms))metrics[key]=ms;
   }
   resolve({metrics,catalogMs:Number(phases.db_catalog_sql||0),readMs:Number(phases.db_read_batch),inventoryMs:Number(phases.inventory_read),status:res.statusCode,body:JSON.parse(raw),wireBytes:wire.length,decodedBytes:raw.length});});});req.on('error',reject);req.end();});
}
async function load(mode,count,delay=0,locale='ko'){
 const m=systems[mode].measurement;m.calls=0;m.delay=delay;m.active=true;
 const start=performance.now();try{const r=await request(mode,count,locale);assert.equal(r.status,200);return {...r,mode,count,delay,ms:performance.now()-start,calls:m.calls};}finally{m.active=false;}
}
async function finish(){
 for(const system of Object.values(systems)){await system.app.close();await system.member.close();await system.db.close();}
 for(const uid of users.values())for(const table of ['inventory_items','storage_locations','user_preferences','inventory_heads','user_profiles','user_subjects'])await admin.query('delete from app.'+table+' where user_id=$1',[uid]);
 await cleanup(admin);await admin.query('drop role if exists roundtrip_member_test');await admin.end();
}
module.exports={prepare,finish,systems,users,load};
if(require.main===module)(async()=>{
 try{
  await prepare();let equalCases=0;
  for(const count of users.keys())for(const locale of ['ko','ja','ae','cn','en','de','fr','it','es','pt']){
   const a=await load('before',count,0,locale);
   for(const mode of modes.slice(1)){
    const b=await load(mode,count,0,locale);
    assert.deepEqual(b.body,a.body);assert.equal(b.wireBytes,a.wireBytes);assert.equal(b.decodedBytes,a.decodedBytes);equalCases++;
   }
  }
  const sizes=variants?[64,1000]:[...users.keys()];
  for(const session of sessions)for(const delay of delays)for(const count of sizes){
   for(const mode of modes)await load(mode,count,delay);
   for(let round=0;round<(variants?16:7);round++)for(const mode of [...modes.slice(round%modes.length),...modes.slice(0,round%modes.length)]){
    let prepareMs=0;
    if(session==='first'){
     // 운영과 같은 공개 카드 준비까지 끝낸 새 연결에서 첫 개인 조회만 잰다.
     const pool=systems[mode].db.pool;
     (await pool.connect()).release(true);
     const start=performance.now();
     (await pool.connect()).release();
     prepareMs=performance.now()-start;
    }
    const {body,...r}=await load(mode,count,delay);
    if(compact)assert.equal(r.calls,count && !(combined && mode==='after')?4:3);
    records.push({...r,round,session,prepareMs});
   }
  }
  const summary=[];for(const session of sessions)for(const delay of delays)for(const count of sizes)for(const mode of modes){
   const rows=records.filter(r=>r.session===session&&r.mode===mode&&r.count===count&&r.delay===delay);assert(rows.every(r=>r.calls===rows[0].calls));
   summary.push({session,mode,count,injectedDelayPerQueryMs:delay,medianPrepareMs:median(rows.map(r=>r.prepareMs)),medianCatalogMs:median(rows.map(r=>r.catalogMs)),medianHttpMs:median(rows.map(r=>r.ms)),medianReadMs:median(rows.map(r=>r.readMs)),medianInventoryMs:median(rows.map(r=>r.inventoryMs)),dbQuerySubmissions:rows[0].calls,wireBytes:rows[0].wireBytes,decodedBytes:rows[0].decodedBytes});
  }
  const startup=[];
  if(process.argv.includes('--startup')){
   assert(compact && !combined && !sample);
   const {timeStartup}=require('./fixtures/login-sql-experiment.cjs');
   for(const delay of [0,5])for(let round=0;round<11;round++){
    for(const mode of round%2?['after','before']:['before','after']){
     const result=await timeStartup(mode==='before'?beforeDb:afterDb,delay);
     startup.push({mode,round,delay,...result});
    }
   }
  }
  if(combined){
   await admin.query('delete from catalog.login_cards_v1 where cid=920001');
   const a=await load('before',64),b=await load('after',64);
   assert.deepEqual(b.body,a.body);
   assert.equal(b.calls,4);
  }
  const result={variants,combined,sample,startup,method:'isolated Docker PostgreSQL17; actual restricted UID/RLS and HTTP gzip; exact task-start modules vs candidate; synthetic0/1/64/1000-card accounts;40 whole response/order/byte comparisons per variant; warmup plus 16 rotating rounds for variants or 7 alternating pairs; measured DB client.query submissions, not server SQL statement count; delay0 is local actual transport, delay5 adds synthetic5ms before each query and is not production RTT; identity/AppCheck provider exchanges synthetic and not timed',equal:true,equalCases,summary,records};
  recordFile('roundtrip-benchmark.json',result);console.log(JSON.stringify({variants,combined,sample,startup,equal:true,equalCases,summary}));
 }finally{await finish();}
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
