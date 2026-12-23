'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{Pool}=require('pg');
const {writeSnapshot}=require('../crawler/writer.cjs'),{finishPack}=require('../crawler/packs.cjs'),{recordPartialPack}=require('../crawler/automatic.cjs');
test('partial publication preserves unknown totals and existing IDs, then final publication verifies order and counts',async()=>{
 const url=new URL(process.env.TEST_ADMIN_DATABASE_URL);assert.equal(url.hostname,'database-test');assert.equal(url.pathname,'/demo_synapse_transition_test');
 const admin=new Pool({connectionString:url.href}),pid='9999997300',a=900093,b=900094;
 const crawler={connect:async()=>{const c=await admin.connect();return {release:()=>c.release(),query:async(...args)=>{const r=await c.query(...args);if(args[0].toLowerCase()==='begin')await c.query('set local role synapse_transition_crawler');return r;}};}};
 const row=cid=>({cid,locale:'es',pid,packName:'Synthetic preview',number:'AUTO-SP'+cid,numberStatus:'known',ciid:1,rarityLabel:'Synthetic normal',displayCode:'AUTO',officialRid:9995});
 const snapshot=(cid,pending)=>({cid,pages:[{locale:'es',common:{card_type:'Monster',atk:0,def:0},localized:{name:'Synthetic '+cid,ciid:pending?[]:[1],text:'known text'},rows:pending?[]:[row(cid)],pendingRows:pending?[{...row(cid),ciid:null,rarityLabel:null,displayCode:null,status:'awaiting_release',missingFields:['rarityLabel','displayCode','ciid'],releaseDate:'2099-01-01',recheckOn:'2099-01-01',checkedOn:'2026-11-05'}]:[]}]});
 try{
  await writeSnapshot(crawler,snapshot(a,true),{verify:true});await writeSnapshot(crawler,snapshot(b,false),{verify:true});
  // 별도 갱신 작업 전에도 크롤러가 커밋한 공개 판본만 즉시 반영된다.
  const cached=await admin.query(`select c.cid from catalog.login_variants_v1 c
   join catalog.card_printings p on p.id=c.printing_id where p.pid=$1 order by c.cid`,[pid]);
  assert.deepEqual(cached.rows,[{cid:b}]);
  const pack={pid,locale:'es',name:'Synthetic preview',cids:[a,b]};await recordPartialPack(crawler,pack);
  assert.equal((await admin.query('select reported_card_count from catalog.packs where pid=$1',[pid])).rows[0].reported_card_count,null);
  assert.equal((await admin.query('select count(*)::int n from catalog.printing_variants v join catalog.card_printings p on p.id=v.printing_id where p.cid=$1',[a])).rows[0].n,0);
  const before=(await admin.query('select id::text,cid,number from catalog.card_printings where pid=$1 order by cid',[pid])).rows;
  const versions=async()=>(await admin.query(`select c.revision,c.xmin::text as card_version,l.xmin::text as name_version,
   p.xmin::text as pack_version,m.xmin::text as position_version,v.xmin::text as variant_version,s.xmin::text as source_version
   from catalog.cards c join catalog.card_localizations l on l.cid=c.cid
   join catalog.pack_cards m on m.cid=c.cid and m.locale=l.locale
   join catalog.packs p on p.pid=m.pid and p.locale=m.locale
   join catalog.card_printings cp on cp.cid=c.cid and cp.pid=p.pid and cp.locale=p.locale
   join catalog.printing_variants v on v.printing_id=cp.id
   join catalog.artwork_sources s on s.id=v.artwork_source_id
   where c.cid=$1 and p.pid=$2 order by v.id`,[b,pid])).rows;
  const refresh=async()=>{
   const c=await admin.connect();
   try{
    await c.query('set role synapse_transition_crawler');
    return await require('../crawler/automatic-run.cjs').refreshLoginCards(c);
   }finally{await c.query('reset role');c.release();}
  };
  const pending=async()=>(await admin.query(
   'select payload is null as pending from catalog.login_cards_v1 where cid in ($1,$2) order by cid',[a,b]
  )).rows.map(r=>r.pending);
  assert.deepEqual(await pending(),[true,true]);
  assert.ok(await refresh()>=2);
  assert.deepEqual(await pending(),[false,false]);
  const previewVersions=await versions();
  assert.equal(previewVersions.length,1);
  await writeSnapshot(crawler,snapshot(b,false),{verify:true});await recordPartialPack(crawler,pack);
  assert.deepEqual(await versions(),previewVersions);
  assert.deepEqual((await admin.query('select id::text,cid,number from catalog.card_printings where pid=$1 order by cid',[pid])).rows,before);
  await writeSnapshot(crawler,snapshot(a,false),{verify:true});assert.deepEqual((await finishPack(crawler,pack)).missing,[]);
  assert.equal((await admin.query('select reported_card_count from catalog.packs where pid=$1',[pid])).rows[0].reported_card_count,2);
  // 같은 자료를 다시 수집한 b는 유지하고 실제 발매된 a만 재생성한다.
  assert.deepEqual(await pending(),[true,false]);
  assert.equal(await refresh(),1);
  assert.deepEqual(await pending(),[false,false]);
  const publishedVersions=await versions();
  await finishPack(crawler,pack);
  assert.deepEqual(await versions(),publishedVersions);
  const positions=(await admin.query('select cid,position from catalog.pack_cards where pid=$1 order by position',[pid])).rows;
  assert.deepEqual(positions,[{cid:a,position:1},{cid:b,position:2}]);
  await recordPartialPack(crawler,{...pack,cids:[b]});assert.deepEqual((await admin.query('select cid,position from catalog.pack_cards where pid=$1 order by position',[pid])).rows,positions);
  assert.equal((await admin.query('select reported_card_count from catalog.packs where pid=$1',[pid])).rows[0].reported_card_count,2);
  assert.deepEqual((await admin.query('select id::text,cid,number from catalog.card_printings where pid=$1 order by cid',[pid])).rows,before);
  assert.equal((await admin.query('select count(*)::int n from catalog.artwork_sources where cid=any($1::integer[])and(image_ciid is not null or image_variant is not null or artwork_id is not null)',[[a,b]])).rows[0].n,0);
 }finally{await admin.end();}
});
