'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{Pool}=require('pg');
const {writeSnapshot}=require('../crawler/writer.cjs'),{finishPack}=require('../crawler/packs.cjs');
test('partial SQL writes preserve known variants, keep announced printings and later converge without invented rarity',async()=>{
 const url=new URL(process.env.TEST_ADMIN_DATABASE_URL);assert.equal(url.hostname,'database-test');assert.equal(url.pathname,'/demo_synapse_transition_test');
 const admin=new Pool({connectionString:url.href}),cid=900097,pid='9999997100';
 // 실제 crawler 역할·RLS로 writer를 검증한다. 대상은 이 검사의 폐기 가능한 합성 DB뿐이다.
 const crawler={connect:async()=>{const c=await admin.connect();return {release:()=>c.release(),query:async(...args)=>{const r=await c.query(...args);if(args[0]==='begin')await c.query('set local role synapse_transition_crawler');return r;}};}};
 const r=(pack,number)=>({cid,locale:'en',pid:pack,packName:'합성 팩',number,numberStatus:'known',ciid:1,rarityLabel:'합성 일반',displayCode:'TEST',officialRid:9997});
 const snapshot=(locale,rows,pendingRows=[])=>({cid,pages:[{locale,common:{card_type:'Monster',atk:0,def:0},localized:{name:'합성 공개 카드',text:'known',ciid:[1]},rows:rows.map(row=>({...row,locale})),pendingRows:pendingRows.map(row=>({...row,locale}))}]});
 const pending=(number)=>({...r(pid,number),rarityLabel:null,displayCode:null,officialRid:null,releaseDate:'2099-01-01',checkedOn:'2026-11-04',recheckOn:'2099-01-01',rowIndex:1,missingFields:['rarityLabel','displayCode'],status:'awaiting_release'});
 try{
  await writeSnapshot(crawler,snapshot('en',[r('9999997101','OLD-001'),r(pid,'FUT-001'),r('9999997102','OBSOLETE-001')]),{verify:true});
  await writeSnapshot(crawler,snapshot('de',[r('9999997101','DE-001')]),{verify:true});
  const before=(await admin.query('select v.id::text from catalog.printing_variants v join catalog.card_printings p on p.id=v.printing_id where p.cid=$1 and p.pid=$2',[cid,pid])).rows[0].id;
  const rareCount=(await admin.query('select count(*)::int n from catalog.rarities')).rows[0].n;
  const partial=snapshot('en',[r('9999997101','OLD-001')],[pending('FUT-001'),pending('FUT-002')]);
  const result=await writeSnapshot(crawler,partial,{verify:true});assert.equal(result.verified,true);assert.equal(result.pendingReleases.length,2);assert.equal(result.storedVariants,2);
  assert.equal((await admin.query('select count(*)::int n from catalog.rarities')).rows[0].n,rareCount);
  assert.equal((await admin.query('select is_active from catalog.printing_variants where id=$1',[before])).rows[0].is_active,true);
  assert.equal((await admin.query("select count(*)::int n from catalog.printing_variants v join catalog.card_printings p on p.id=v.printing_id where p.cid=$1 and p.locale='de' and v.is_active",[cid])).rows[0].n,1);
  const print=(await admin.query("select p.id::text,(select count(*)::int from catalog.printing_variants v where v.printing_id=p.id) variants from catalog.card_printings p where p.cid=$1 and p.locale='en' and p.number='FUT-002'",[cid])).rows[0];assert.equal(print.variants,0);
  assert.equal((await admin.query("select count(*)::int n from catalog.printing_variants v join catalog.card_printings p on p.id=v.printing_id where p.cid=$1 and p.pid='9999997102' and v.is_active",[cid])).rows[0].n,0);
  await writeSnapshot(crawler,partial,{verify:true});assert.equal((await admin.query("select count(*)::int n from catalog.card_printings where cid=$1 and locale='en' and number='FUT-002'",[cid])).rows[0].n,1);
  await writeSnapshot(crawler,snapshot('en',[r('9999997101','OLD-001'),r(pid,'FUT-001'),r(pid,'FUT-002')]),{verify:true});
  assert.equal((await admin.query("select p.id::text from catalog.card_printings p where p.cid=$1 and p.locale='en' and p.number='FUT-002'",[cid])).rows[0].id,print.id);
  const only={cid:900096,pages:[{locale:'pt',common:{card_type:'Spell'},localized:{name:'신규 공개',ciid:[]},rows:[],pendingRows:[{...pending(null),cid:900096,locale:'pt',numberStatus:'unverified',ciid:null}]}]};
  const one=await writeSnapshot(crawler,only,{verify:true});assert.equal(one.storedVariants,0);assert.equal(one.officialSources,0);assert.equal(one.pendingReleases.length,1);
  await writeSnapshot(crawler,only,{verify:true});assert.equal((await admin.query('select count(*)::int n from catalog.card_printings where cid=900096')).rows[0].n,1);
  const pack={pid,locale:'pt',name:'합성 팩',cids:[900096]};
  assert.deepEqual((await finishPack(admin,pack)).missing,[900096]);
  const checked=await finishPack(admin,{...pack,pendingCids:[900096]});assert.deepEqual(checked.missing,[]);assert.deepEqual(checked.pending,[900096]);
 }finally{await admin.end();}
});
