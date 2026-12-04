'use strict';
const {test,before,after}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {Pool}=require('pg'),{createDatabase}=require('../db.cjs'),{createRepository}=require('../repository.cjs');
const {performance}=require('node:perf_hooks'),{gzipSync}=require('node:zlib');
const reference=require('./fixtures/bootstrap-reference.cjs');
let db,admin,repository,uid;
const plain=value=>JSON.parse(JSON.stringify(value));
before(async()=>{
 for(const key of ['DATABASE_URL','TEST_ADMIN_DATABASE_URL'])assert.equal(new URL(process.env[key]).hostname,'database-test');
 db=createDatabase(process.env.DATABASE_URL);admin=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});repository=createRepository(db);
 await db.ready();uid='demo-'+randomUUID().replaceAll('-','');await repository.createDemo(uid);
});
after(async()=>{
 if(uid){for(const table of ['inventory_items','storage_locations','inventory_heads','user_preferences','user_profiles','user_subjects'])await admin.query(`delete from app.${table} where user_id=$1`,[uid]);}
 await Promise.all([db?.close(),admin?.end()]);
});
test('초기 SELECT 5→2 통합은 모든 필드·날짜·정렬·집계를 보존한다',async t=>{
 let selects=0;const measured={...db,withUser:(id,action,options)=>db.withUser(id,client=>action({query:(sql,args)=>{selects++;return client.query(sql,args);}}),options)};
 const before=await reference(measured,uid);assert.equal(selects,5);selects=0;
 const next=await createRepository(measured).bootstrap(uid);assert.equal(selects,2);
 const {inventoryCatalogVersion,inventoryCatalogBatchVersion,inventoryCatalogWireVersion,...data}=next;assert.equal(inventoryCatalogWireVersion,1);assert.equal(inventoryCatalogVersion,1);assert.deepEqual(plain(data),plain(before));
 t.diagnostic(JSON.stringify({beforeSelects:5,afterSelects:2,items:next.items.length,equal:true}));
});
test('목록용 카드 조회는 10개 언어에서 설명문만 제외하고 표시·식별 정보를 유지한다',async()=>{
 for(const locale of ['ko','ja','ae','cn','en','de','fr','it','es','pt']){
  const full=(await repository.registrationCards({locale,cids:['4007'],includeDetails:true})).cards;
  const compact=(await repository.registrationCards({locale,cids:['4007'],includeDetails:true,inventoryOnly:true})).cards;
  assert.equal(compact.length,1);assert.equal(compact[0].inventoryOnly,true);
  const expected=full.map(card=>({...card,inventoryOnly:true,localizations:card.localizations.map(({text,pendulumText,...row})=>row)}));
  assert.deepEqual(compact,expected);
 }
 assert.deepEqual((await repository.registrationCards({cids:['2147483647'],includeDetails:true,inventoryOnly:true})).cards,[]);
 for(const body of [{cids:['4007'],inventoryOnly:true},{names:['합성'],includeDetails:true,inventoryOnly:true},{cids:['4007'],includeDetails:true,inventoryOnly:false}])await assert.rejects(repository.registrationCards(body),{message:'INVALID_QUERY'});
});
test('같은 항목 행에서 만든 호환 집계도 안전 정수 범위를 넘는 합계를 문자열로 정확히 유지한다',async()=>{
 const {rows:[item]}=await admin.query(`insert into app.inventory_items(user_id,location_id,quantity,unresolved_details)
  values($1,(select id from app.storage_locations where user_id=$1 order by position,id limit 1),9007199254740991,
    '{"name":"합성 큰 수량","number":"SYNTH-LARGE"}') returning id`,[uid]);
 try{const value=await repository.bootstrap(uid),old=await reference(db,uid);assert.deepEqual(value.summary,old.summary);assert.equal(value.summary.quantity,'9007199254740993');}
 finally{await admin.query('delete from app.inventory_items where id=$1',[item.id]);}
});
test('같은 합성 DB에서 초기 조회 전후 시간·전체 응답·압축 크기를 교차 측정한다',async t=>{
 const summary=[];
 for(const count of [1,1000]){
  if(count===1000)await admin.query(`insert into app.inventory_items(user_id,location_id,quantity,unresolved_details)
   select $1,(select id from app.storage_locations where user_id=$1 order by position,id limit 1),1,
    jsonb_build_object('name','합성 비교 '||n,'number','SYNTH-'||n,'rarity','기본','illustration','1') from generate_series(1,999) n`,[uid]);
  try{
   const samples={before:[],after:[]};let referenceData;
   for(let round=0;round<8;round++)for(const version of round%2?['after','before']:['before','after']){
    const start=performance.now();const value=version==='before'?await reference(db,uid):await repository.bootstrap(uid);
    if(round)samples[version].push(performance.now()-start);
    const {inventoryCatalogVersion,inventoryCatalogBatchVersion,inventoryCatalogWireVersion,...data}=value;
    if(version==='before')referenceData=plain(data);else assert.deepEqual(plain(data),referenceData);
   }
   const json=Buffer.from(JSON.stringify(referenceData));
   for(const version of ['before','after'])summary.push({items:count,version,samples:samples[version].length,
    medianMs:+samples[version].sort((a,b)=>a-b)[3].toFixed(3),selects:version==='before'?5:2,
    jsonBytes:json.length,gzipBytes:gzipSync(json,{level:3}).length});
  }finally{if(count===1000)await admin.query('delete from app.inventory_items where user_id=$1 and variant_id is null',[uid]);}
 }
 const full=(await repository.registrationCards({locale:'ko',cids:['4007'],includeDetails:true})).cards;
 const compact=(await repository.registrationCards({locale:'ko',cids:['4007'],includeDetails:true,inventoryOnly:true})).cards;
 t.diagnostic(JSON.stringify({method:'isolated Docker PostgreSQL, actual restricted role, no injected latency, 1 warmup +7 interleaved samples, exact full response equality',summary,
  cardProjection:{fullBytes:Buffer.byteLength(JSON.stringify(full)),compactBytes:Buffer.byteLength(JSON.stringify(compact))}}));
});
test('통합 조회는 다른 UID를 노출하지 않고 프로필 없는 빈 인벤토리·삭제 상태를 보존한다',async()=>{
 const other='demo-'+randomUUID().replaceAll('-','');
 await assert.rejects(repository.bootstrap(other),{message:'REGISTRATION_REQUIRED'});
 await admin.query('delete from app.inventory_items where user_id=$1',[uid]);
 await admin.query('delete from app.user_preferences where user_id=$1',[uid]);
 await admin.query('delete from app.user_profiles where user_id=$1',[uid]);
 const value=await repository.bootstrap(uid);assert.equal(value.hasProfile,false);assert.deepEqual(value.items,[]);assert.equal(value.inventoryState,'active');
 assert.deepEqual(plain((({inventoryCatalogVersion,inventoryCatalogBatchVersion,inventoryCatalogWireVersion,...data})=>data)(value)),plain(await reference(db,uid)));
 await admin.query("update app.inventory_heads set state='deleted',generation=1,revision=1 where user_id=$1",[uid]);
 await assert.rejects(repository.bootstrap(uid),{message:'REGISTRATION_REQUIRED'});
});
