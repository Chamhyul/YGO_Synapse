'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Client}=require('pg');
const {writeSnapshot}=require('../crawler/writer.cjs');

async function withCatalog(run){
 const url=new URL(process.env.TEST_ADMIN_DATABASE_URL);
 assert.equal(url.hostname,'database-test');
 assert.equal(url.pathname,'/demo_synapse_transition_test');
 const db=new Client({connectionString:url.href});
 await db.connect();
 // 수집기 호출도 합성 데이터와 함께 롤백할 수 있도록 같은 세션의 저장점을 사용한다.
 const crawler={connect:async()=>({
  release(){},
  query(sql,args){
   if(sql==='begin')return db.query('savepoint crawl; set local role synapse_transition_crawler');
   if(sql==='commit')return db.query('reset role; release savepoint crawl');
   if(sql==='rollback')return db.query('rollback to savepoint crawl');
   return db.query(sql,args);
  }
 })};
 async function rejected(sql,params,code='23514'){
  await db.query('savepoint rejected');
  await assert.rejects(db.query(sql,params),{code});
  await db.query('rollback to savepoint rejected');
 }
 const cid=909494,pid='9999997900',locale='ja';
 const snapshot=numbers=>({cid,pages:[{locale,common:{card_type:'Spell'},
  localized:{name:'특수 인쇄 검증',text:'합성 자료',ciid:[1]},
  rows:numbers.map(number=>({pid,locale,packName:'특수판 시험',number,numberStatus:'known',
   ciid:1,rarityLabel:'합성 특수판 레어도',displayCode:'SIGNED',officialRid:9987}))}]});
 try{
  await db.query('begin');
  await run({db,crawler,rejected,cid,snapshot});
 }finally{
  await db.query('rollback');
  await db.end();
 }
}

test('음수 CID·CIID와 수동 인쇄를 보존하고 누락된 공식 인쇄만 비활성화한다',()=>
 withCatalog(async({db,crawler,rejected,cid,snapshot})=>{
  await rejected("insert into catalog.cards(cid,card_type) values(0,'Spell')");
  await db.query("insert into catalog.cards(cid,card_type) values($1,'Spell')",[-cid]);
  const insertSource="insert into catalog.artwork_sources(cid,locale,official_ciid) values($1,'ja',$2) returning id";
  const negCard=(await db.query(insertSource,[-cid,1])).rows[0].id;
  await rejected(insertSource,[-cid,0]);
  await rejected('update catalog.artwork_sources set official_ciid=-1 where id=$1',[negCard]);
  const numbers=['KEEP-001','MANUAL-002','MISSING-003'];
  await writeSnapshot(crawler,snapshot(numbers),{verify:true});
  const negArt=(await db.query(insertSource,[cid,-1])).rows[0].id;
  const publish="insert into artwork.published(key,source_id,sha256,overframe) values($1,$2,repeat('a',64),false)";
  for(const key of ['0:ja:1','-0:ja:1',cid+':ja:0',cid+':ja:-01','2147483648:ja:1',cid+':ja:-2147483649'])
   await rejected(publish,[key,negCard]);
  await db.query(publish,[-cid+':ja:1',negCard]);
  await db.query(publish,[cid+':ja:-1',negArt]);

  await db.query(`update catalog.printing_variants v set is_manual=true from catalog.card_printings p
   where p.id=v.printing_id and p.cid=$1 and p.number='MANUAL-002'`,[cid]);
  const addVariant=`insert into catalog.printing_variants(printing_id,rarity_id,artwork_source_id)
   select p.id,v.rarity_id,$2 from catalog.card_printings p join catalog.printing_variants v on p.id=v.printing_id
   where p.cid=$1 and p.number='KEEP-001'`;
  await rejected(addVariant,[cid,negCard]);
  await db.query(addVariant,[cid,negArt]);
  const ids=async()=> (await db.query(`select v.id,p.number,s.official_ciid,v.is_manual from catalog.printing_variants v
   join catalog.card_printings p on p.id=v.printing_id join catalog.artwork_sources s on s.id=v.artwork_source_id
   where p.cid=$1 and v.is_active order by v.id`,[cid])).rows;
  const before=await ids();
  assert.equal(before.length,4);
  assert.equal(before.filter(x=>x.is_manual).length,1);
  assert.equal(before.filter(x=>x.official_ciid<0).length,1);
  const expected=before.filter(x=>x.number!=='MISSING-003');
  assert.equal((await writeSnapshot(crawler,snapshot(numbers.slice(0,1)),{verify:true})).storedVariants,1);
  assert.deepEqual(await ids(),expected);
  // 공식 목록에 수동 인쇄와 같은 조합이 추가돼도 인쇄 ID를 재발급하지 않는다.
  assert.equal((await writeSnapshot(crawler,snapshot(numbers.slice(0,2)),{verify:true})).storedVariants,2);
  assert.deepEqual(await ids(),expected);
 }));

test('리더는 표시 번호를 읽고 수집기는 수동 지정·원본 교체·표시 번호를 수정할 수 없다',()=>
 withCatalog(async({db,crawler,rejected,cid,snapshot})=>{
  await writeSnapshot(crawler,snapshot(['READER-001']),{verify:true});
  const sql='update catalog.artwork_sources set display_ciid=$2 where cid=$1 and official_ciid=1';
  await rejected(sql,[cid,0]);
  await db.query("insert into catalog.artwork_sources(cid,locale,official_ciid) values($1,'ja',2)",[cid]);
  await rejected(sql,[cid,2],'23505');
  await db.query(sql,[cid,-1]);
  const readers=await db.query(`select rolname from pg_roles where rolname in ('synapse_catalog_reader','synapse_transition_api')`);
  assert.ok(readers.rows.some(r=>r.rolname==='synapse_transition_api'));
  for(const {rolname} of readers.rows){
   await db.query('set local role '+rolname);
   const actual=await db.query(`select s.official_ciid,s.display_ciid,v.is_manual,v.replaced_source_id
    from catalog.artwork_sources s join catalog.printing_variants v on v.artwork_source_id=s.id where s.cid=$1`,[cid]);
   assert.deepEqual(actual.rows,[{official_ciid:1,display_ciid:-1,is_manual:false,replaced_source_id:null}]);
   await rejected(sql,[cid,1],'42501');
   await db.query('reset role');
  }
  await db.query('set local role synapse_transition_crawler');
  await rejected(sql,[cid,1],'42501');
  await rejected('update catalog.printing_variants set is_manual=true where false',[],'42501');
  await rejected('update catalog.printing_variants set replaced_source_id=null where false',[],'42501');
  await rejected('insert into catalog.printing_variants(is_manual) values(true)',[],'42501');
 }));

test('재수집은 숨긴 조합과 교체한 원본만 제외하고 같은 인쇄의 다른 그림·레어도·수동 추가를 보존한다',()=>
 withCatalog(async({db,crawler,rejected,cid,snapshot})=>{
  const input=snapshot(['24YA-JP002','REDIRECT-001','EXTRA-002']);
  const rows=input.pages[0].rows;
  rows.push({...rows[0],ciid:2},{...rows[1],ciid:2},
   {...rows[1],rarityLabel:'합성 별도 레어도',displayCode:'OTHER',officialRid:9988});
  await writeSnapshot(crawler,input,{verify:true});
  const load=async()=> (await db.query(`select v.id,p.number,v.artwork_source_id,s.locale,s.official_ciid,
   v.rarity_id,v.is_manual,v.is_active,v.replaced_source_id
   from catalog.printing_variants v join catalog.card_printings p on p.id=v.printing_id
   join catalog.artwork_sources s on s.id=v.artwork_source_id where p.cid=$1 order by v.id`,[cid])).rows;
  const before=await load();
  assert.equal(before.length,6);
  const hidden=before.find(r=>r.number===rows[0].number&&r.official_ciid===1);
  const replaced=before.find(r=>r.number===rows[1].number&&r.official_ciid===1&&r.rarity_id===hidden.rarity_id);
  const extra=before.find(r=>r.number===rows[2].number);
  await db.query('update catalog.printing_variants set is_manual=true,is_active=false where id=$1',[hidden.id]);
  await db.query("insert into catalog.cards(cid,card_type) values($1,'Spell')",[-cid]);
  const sources=(await db.query(`insert into catalog.artwork_sources(cid,locale,official_ciid)
    values ($1,'en',1),($1,'ko',1),($2,'ja',1) returning id,locale`,[cid,-cid])).rows;
  const foreign=sources.find(s=>s.locale==='en').id,other=sources.find(s=>s.locale==='ja').id;
  const redirect='update catalog.printing_variants set is_manual=true,artwork_source_id=$2,replaced_source_id=$3 where id=$1';
  await rejected('update catalog.printing_variants set artwork_source_id=$2 where id=$1',[replaced.id,foreign]);
  await rejected(redirect,[replaced.id,other,replaced.artwork_source_id]);
  await rejected(redirect,[replaced.id,foreign,other]);
  await rejected(redirect,[replaced.id,foreign,sources.find(s=>s.locale==='ko').id]);
  await rejected(redirect,[replaced.id,replaced.artwork_source_id,replaced.artwork_source_id]);
  await db.query(redirect,[replaced.id,foreign,replaced.artwork_source_id]);
  const added=(await db.query(`insert into catalog.printing_variants(printing_id,rarity_id,artwork_source_id,is_manual)
   select printing_id,rarity_id,$2,true from catalog.printing_variants where id=$1 returning id`,[extra.id,foreign])).rows[0];
  await rejected('update catalog.printing_variants set is_manual=false where id=$1',[added.id]);
  const expected=await load();
  assert.equal(expected.length,7);
  for(let n=0;n<2;n++){
   const result=await writeSnapshot(crawler,input,{verify:true});
   assert.equal(result.sourceRows,6);
   assert.equal(result.storedVariants,5);
   assert.deepEqual(await load(),expected);
  }
 }));
