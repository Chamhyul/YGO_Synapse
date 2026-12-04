'use strict';
const{test}=require('node:test'),assert=require('node:assert/strict'),{Pool}=require('pg'),fs=require('node:fs');
const migration=fs.readFileSync(require('node:path').join(__dirname,'../../supabase/migrations/20261109065048_catalog_printings_cid_lookup.sql'),'utf8');
test('9만 수록의 CID 조회는 전체 상태·행을 유지하며 CID 선두 인덱스로 읽기 범위를 줄인다',async t=>{
 const url=new URL(process.env.DATABASE_URL),adminUrl=new URL(process.env.TEST_ADMIN_DATABASE_URL);
 assert.equal(url.hostname,'database-test');assert.equal(url.pathname,'/demo_synapse_transition_test');assert.equal(adminUrl.hostname,url.hostname);
 const admin=new Pool({connectionString:adminUrl.href}),api=new Pool({connectionString:url.href,max:1});
 try{
  await admin.query('drop index if exists catalog.card_printings_cid_lookup');
  await admin.query(`insert into catalog.cards(cid,card_type,properties)select cid,'Monster',array['Normal'] from generate_series(700001,715000)cid;
   insert into catalog.packs(pid,locale,name,reported_card_count)values('cid-index-check','ko','합성 인덱스 검사 팩',15000);
   insert into catalog.pack_cards(pid,locale,cid,position)select 'cid-index-check','ko',cid,cid-700000 from generate_series(700001,715000)cid;
   insert into catalog.card_printings(cid,pid,locale,number,number_status)
    select cid,'cid-index-check','ko',case when n<=4 then 'IDX-'||cid||'-'||n else null end,
     case when n<=4 then 'known' when n=5 then 'unverified' else 'not_assigned' end
     from generate_series(700001,715000)cid cross join generate_series(1,6)n;
   analyze catalog.card_printings;`);
  const cids=Array.from({length:100},(_,i)=>700001+i),sql='select id::text,cid,pid,locale,number,number_status from catalog.card_printings where cid=any($1::integer[]) order by id';
  const expected=(await api.query(sql,[cids])).rows;
  async function measure(){const p=(await api.query('explain(analyze,buffers,format json) '+sql,[cids])).rows[0]['QUERY PLAN'][0],indexes=[];
   function visit(n){if(n['Index Name'])indexes.push(n['Index Name']);for(const child of n.Plans||[])visit(child);}visit(p.Plan);
   return{executionMs:p['Execution Time'],hits:p.Plan['Shared Hit Blocks'],reads:p.Plan['Shared Read Blocks'],indexes};}
  const before=await measure();await admin.query(migration);const after=await measure();
  assert.deepEqual((await api.query(sql,[cids])).rows,expected);assert.equal(expected.length,600);
  assert.deepEqual([...new Set(expected.map(r=>r.number_status))].sort(),['known','not_assigned','unverified']);
  assert(after.indexes.includes('card_printings_cid_lookup'));assert(after.hits<before.hits);
  t.diagnostic(JSON.stringify({syntheticPrintings:90000,selectedRows:expected.length,before,after,equal:true}));
 }finally{
  await admin.query("delete from catalog.card_printings where pid='cid-index-check';delete from catalog.pack_cards where pid='cid-index-check';delete from catalog.cards where cid between 700001 and 715000;delete from catalog.packs where pid='cid-index-check';");
  await Promise.all([api.end(),admin.end()]);
 }
});
