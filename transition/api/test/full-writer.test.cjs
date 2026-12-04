'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{Pool}=require('pg'),{writeSnapshot}=require('../crawler/writer.cjs');
test('verified locale refresh preserves higher-priority common data and other locales active printing IDs',async()=>{
 const url=new URL(process.env.TEST_ADMIN_DATABASE_URL);assert.equal(url.hostname,'database-test');assert.equal(url.pathname,'/demo_synapse_transition_test');const pool=new Pool({connectionString:url.href}),cid=900099,pid='9999990001';
 const snapshot=(locale,atk)=>({cid,pages:[{locale,common:{card_type:'Monster',properties:['Effect'],lv:1,attribute:'LIGHT',race:'Dragon',atk,def:0},localized:{name:'SQL writer '+locale,text:'text '+locale,text_pen:'',ciid:[1]},rows:[{pid,locale,packName:'SQL writer pack',number:'ZZ-001',numberStatus:'known',ciid:1,rarityLabel:'SQL writer normal',displayCode:'SQL',officialRid:9999}]}]});
 try{const en=await writeSnapshot(pool,snapshot('en',0),{verify:true});assert.equal(en.verified,true);assert.equal(en.storedVariants,1);
  const before=(await pool.query("select v.id from catalog.printing_variants v join catalog.card_printings p on p.id=v.printing_id where p.cid=$1 and p.locale='en' and v.is_active",[cid])).rows;
  await writeSnapshot(pool,snapshot('de',9999),{verify:true});assert.equal((await pool.query('select atk from catalog.cards where cid=$1',[cid])).rows[0].atk,0);
  assert.deepEqual((await pool.query("select v.id from catalog.printing_variants v join catalog.card_printings p on p.id=v.printing_id where p.cid=$1 and p.locale='en' and v.is_active",[cid])).rows,before);
  await writeSnapshot(pool,snapshot('en',100),{verify:true});assert.equal((await pool.query('select atk from catalog.cards where cid=$1',[cid])).rows[0].atk,100);
 }finally{await pool.query('delete from catalog.printing_variants where printing_id in(select id from catalog.card_printings where cid=$1)',[cid]);for(const table of ['card_printings','pack_cards','card_localizations','artwork_sources','cards'])await pool.query('delete from catalog.'+table+' where cid=$1',[cid]);await pool.query('delete from catalog.packs where pid=$1',[pid]);const ids=(await pool.query("delete from catalog.rarity_labels where label='SQL writer normal' returning rarity_id")).rows.map(r=>r.rarity_id);await pool.query('delete from catalog.rarities where id=any($1::integer[])',[ids]);await pool.end();}
});
