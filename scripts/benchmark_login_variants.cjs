'use strict';
// database-test 전용. /workspace/baseline/api에는 ff1b875의 API를 연결한다.
const assert=require('node:assert/strict');
const {prepare,finish,systems,load,users}=require('./benchmark_login_db_roundtrips.cjs');
const {Client}=require('pg');
const modes=['before','join','after'],rounds=30;
function median(values){
 const v=[...values].sort((a,b)=>a-b);
 return +((v[Math.floor((v.length-1)/2)]+v[Math.floor(v.length/2)])/2).toFixed(3);
}
const queries={};
function configure(mode,db){
 if(mode==='join'){
  // 캐시 미설치 조건을 새 세션의 빈 UID 사전 준비에도 동일하게 적용한다.
  db.hasLoginVariants=()=>false;
  const init=db.pool.options.onConnect;
  db.pool.options.onConnect=async client=>{
   const query=client.query;
   client.query=async function(sql,...args){
    const result=await query.call(this,sql,...args);
    if(sql.includes("login_variants_v1") && sql.includes('as variants'))result[1].rows[0].variants=false;
    return result;
   };
   try{await init(client);}finally{client.query=query;}
  };
 }
 const read=db.withUserRead;
 db.withUserRead=(uid,sql,...args)=>{
  queries[mode]=sql[1];
  return read(uid,sql,...args);
 };
}
async function plans(count){
 const result={},samples=Object.fromEntries(modes.map(m=>[m,[]]));
 const uid=users.get(count);
 await systems.after.db.withUser(uid,async client=>{
  for(let i=0;i<rounds;i++)for(const mode of rotate(i)){
   const r=await client.query('explain (analyze,buffers,timing off,format json) '+queries[mode],[uid]);
   const p=r.rows[0]['QUERY PLAN'][0];
   assert.equal(p.Plan['Actual Rows'],count);
   samples[mode].push(p['Execution Time']);
   result[mode]={blocks:p.Plan['Shared Hit Blocks']+p.Plan['Shared Read Blocks']};
  }
 },{readOnly:true});
 for(const mode of modes)result[mode].exec=median(samples[mode]);
 return result;
}
function rotate(i){const offset=i%modes.length;return [...modes.slice(offset),...modes.slice(0,offset)];}
(async()=>{
 assert(process.argv.includes('--compact-items'));
 const sizes=[64,120,1000];
 try{
  await prepare({extraModes:['join'],counts:[0,1,...sizes],configure});
  assert(systems.after.db.hasLoginVariants());
  // 공통 준비 도구가 검사한 격리 시험 DB에서만 통계와 표본 일치를 확인한다.
  const admin=new Client({connectionString:process.env.TEST_ADMIN_DATABASE_URL});
  await admin.connect();
  try{
   await admin.query('analyze catalog.login_variants_v1; analyze catalog.printing_variants; analyze catalog.card_printings');
   const {rows:[sample]}=await admin.query(`select count(*)::int as variants,
    count(*) filter (where (c.id,c.printing_id,c.cid,c.rarity_id,c.artwork_source_id,c.is_active)
    is distinct from (v.id,v.printing_id,p.cid,v.rarity_id,v.artwork_source_id,v.is_active))::int as mismatch
    from catalog.printing_variants v join catalog.card_printings p on p.id=v.printing_id
    full join catalog.login_variants_v1 c on c.id=v.id`);
   assert.equal(sample.mismatch,0);
   console.log(JSON.stringify(sample));
  }finally{await admin.end();}
  let equal=0;
  for(const count of users.keys())for(const locale of ['ko','ja','ae','cn','en','de','fr','it','es','pt']){
   const base=await load('before',count,0,locale);
   for(const mode of ['join','after']){
    const candidate=await load(mode,count,0,locale);
    assert.deepEqual(candidate.body,base.body);
    assert.equal(candidate.wireBytes,base.wireBytes);
    assert.equal(candidate.decodedBytes,base.decodedBytes);
    equal++;
   }
  }
  assert.match(queries.before,/select p.cid::text/);
  assert.match(queries.join,/left join catalog.card_printings/);
  assert.match(queries.after,/catalog.login_variants_v1/);
  console.log(JSON.stringify({equal,rounds}));
  for(const count of sizes)console.log(JSON.stringify({count,plans:await plans(count)}));
  for(const session of ['first','reused'])for(const count of sizes){
   const records=Object.fromEntries(modes.map(m=>[m,[]]));
   for(let i=0;i<rounds;i++)for(const mode of rotate(i)){
    const pool=systems[mode].db.pool;
    if(session==='first'){
     (await pool.connect()).release(true);
     (await pool.connect()).release();
    }
    const {calls,inventoryMs,metrics,readMs,ms}=await load(mode,count);
    assert.equal(calls,4);assert.equal('first_read' in metrics,session==='first');
    assert(Number.isFinite(metrics.items_pg));
    records[mode].push({items:metrics.items_pg,readMs,inventoryMs,ms});
   }
   const summary={};
   for(const [m,v] of Object.entries(records))summary[m]=Object.fromEntries(Object.keys(v[0]).map(k=>[k,median(v.map(x=>x[k]))]));
   console.log(JSON.stringify({session,count,summary}));
  }
 }finally{await finish();}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
