'use strict';
const assert=require('node:assert/strict'),{Pool}=require('/app/api/node_modules/pg');
const {runAudit}=require('/app/api/audit/catalog.cjs');
(async()=>{
  const pool=new Pool({connectionString:'postgres://postgres:local_test_only@catalog-audit-db:5432/demo_synapse_audit',max:1});
  try {
    assert.equal((await pool.query('select current_database() db')).rows[0].db,'demo_synapse_audit');
    await pool.query('truncate catalog.cards,catalog.packs,catalog.rarities restart identity cascade');
    await pool.query(`insert into catalog.cards(cid,card_type,atk,def,pendulum_scale) values(900001,'Monster',null,-1,null),(900002,'Monster',0,0,null);
      insert into catalog.card_localizations(cid,locale,name) values(900001,'ko','합성 카드 A'),(900002,'ko','합성 카드 B');
      insert into catalog.packs(pid,locale,name,reported_card_count) values('1','ko','완료 팩',2),('2','ko','번호 재사용',1),('3','ko','수집 중',999);
      insert into catalog.pack_cards(pid,locale,cid,position) values('1','ko',900001,1),('1','ko',900002,2),('2','ko',900001,1);
      insert into catalog.card_printings(cid,pid,locale,number,number_status) values(900001,'1','ko','PC1-001','known'),(900002,'1','ko',null,'not_assigned'),(900001,'2','ko','PC1-001','known');
      insert into catalog.rarities(display_code,sort_order) values('N',1);
      insert into catalog.rarity_labels(rarity_id,locale,label,is_preferred) values(1,'ko','노멀',true);
      insert into catalog.artwork_sources(cid,locale,official_ciid,image_ciid,image_variant) values(900001,'ko',1,1,'base'),(900002,'ko',3,null,null);
      insert into catalog.printing_variants(printing_id,rarity_id,artwork_source_id) values(1,1,1),(2,1,2),(3,1,1);`);
    const options={completedPacks:[{pid:'1',locale:'ko'},{pid:'2',locale:'ko'}],expectedPacks:[{pid:'1',locale:'ko',cids:[900001,900002]}]};
    const get=(r,id)=>r.checks.find(c=>c.id===id).count;
    let r=await runAudit(pool,options);assert.equal(r.checks.filter(c=>c.level==='error').reduce((s,c)=>s+c.count,0),0);
    assert.equal(get(r,'image_mapping_unresolved'),1);assert.equal(get(r,'number_multiple_cards'),0);
    assert.equal(r.scope.packsWithVerifiedCount,2); // 수집 중 팩의 999는 오류로 집계하지 않는다.
    await pool.query("update catalog.pack_cards set position=1 where pid='1' and cid=900002; update catalog.rarity_labels set is_preferred=false;");
    r=await runAudit(pool,options);assert.equal(get(r,'pack_positions'),1);assert.equal(get(r,'expected_pack_order'),1);assert.equal(get(r,'rarity_preferred_label'),1);
    // 총수는 같아도 CID가 바뀐 경우를 원문 대조로 검출한다.
    r=await runAudit(pool,{...options,expectedPacks:[{pid:'1',locale:'ko',cids:[900001,900003]}]});
    assert.equal(get(r,'expected_pack_missing'),1);assert.equal(get(r,'expected_pack_extra'),1);assert.equal(get(r,'pack_card_count'),0);
    await pool.query("update catalog.card_printings set number='ＰＣ1-001' where id=1");
    r=await runAudit(pool,options);assert.equal(get(r,'number_nfkc'),1);assert.equal(get(r,'number_encoding'),0);
    const before=(await pool.query('select md5(jsonb_agg(t order by id)::text) hash from catalog.card_printings t')).rows[0].hash;
    await runAudit(pool,options);
    assert.equal((await pool.query('select md5(jsonb_agg(t order by id)::text) hash from catalog.card_printings t')).rows[0].hash,before);
    await pool.query('begin read only');await assert.rejects(pool.query("update catalog.cards set atk=99"),{code:'25006'});await pool.query('rollback');
    console.log(JSON.stringify({status:'PASS',checks:['completed scope excludes in-flight packs','NULL and ? accepted','unnumbered and reused numbers accepted','missing image is pending','duplicate positions','missing preferred rarity','equal-count CID replacement','fullwidth number review','audit preserves data','Postgres rejects writes']}));
  } finally { await pool.end(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
