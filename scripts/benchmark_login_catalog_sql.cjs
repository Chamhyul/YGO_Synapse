'use strict';
// 격리 DB의 합성 카탈로그에서 작업 시작 SQL과 후보 SQL을 같은 조건으로 비교한다.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {Client,Pool}=require('pg'),{performance}=require('node:perf_hooks'),{createHash}=require('node:crypto');
const cacheMode=process.argv.includes('--login-cache');
let before,after;
const model=require('../public/backend/inventory-state.js'),locales=model.locales;
for(const key of ['DATABASE_URL','TEST_ADMIN_DATABASE_URL']){
 const u=new URL(process.env[key]);assert.equal(u.hostname,'database-test');assert.equal(u.pathname,'/demo_synapse_transition_test');
}
const rounds=7,records=[];
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const plain=value=>JSON.parse(JSON.stringify(value));
const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
const output=process.env.TEST_ARTIFACT_DIR;
function artifact(name,value){if(output){fs.mkdirSync(output,{recursive:true});fs.writeFileSync(path.join(output,name),JSON.stringify(value,null,2)+'\n');}}
async function seed(admin){
 await admin.query(`
 insert into catalog.cards(cid,card_type,properties,lv,attribute,race,atk,def)
 select cid,'Monster',array['Normal'],4,'LIGHT','Dragon',1000,1000 from generate_series(920001,921000) cid;
 insert into catalog.card_localizations(cid,locale,name,card_text)
 select cid,l,'SQL 합성 '||cid||' '||l,repeat('상세 본문 ',20)
 from generate_series(920001,921000) cid cross join unnest(array['ko','ja','ae','cn','en','de','fr','it','es','pt']) l;
 delete from catalog.card_localizations where cid=920001 and locale='ja' or cid=921000;
 insert into catalog.packs(pid,locale,name,reported_card_count)
 select 'sql-bench-'||n,'ko','SQL 합성 팩 '||n,1000 from generate_series(1,8) n;
 insert into catalog.pack_cards(pid,locale,cid,position)
 select 'sql-bench-'||n,'ko',cid,cid-920000 from generate_series(920001,921000) cid cross join generate_series(1,8) n;
 insert into catalog.card_printings(cid,pid,locale,number,number_status)
 select cid,'sql-bench-'||n,'ko',case when n in(1,2) then 'DUP-'||cid when n=3 then 'SHARED'
 when n in(4,5) then null else 'SQL-'||cid||'-'||n end,
 case when n=4 then 'not_assigned' when n=5 then 'unverified' else 'known' end
 from generate_series(920001,921000) cid cross join generate_series(1,8) n;
 insert into catalog.rarities(display_code,sort_order) values('SQL-BENCH-A',301),('SQL-BENCH-B',302),('SQL-BENCH-C',303);
 insert into catalog.rarity_labels(rarity_id,locale,label,display_code,is_preferred)
 select id,l,display_code||'-'||l,display_code,true from catalog.rarities
 cross join unnest(array['ko','ja','ae','cn','en','de','fr','it','es','pt']) l where display_code like 'SQL-BENCH-%';
 insert into catalog.artworks(cid) select cid from generate_series(920001,921000) cid cross join generate_series(1,2) n;
 insert into catalog.artwork_sources(cid,locale,official_ciid,artwork_id,image_ciid,image_variant)
 select c.cid,s.locale,s.ciid,case when s.g=1 then a.first when s.g=2 then a.last else null end,s.ciid,'base'
 from generate_series(920001,921000)c(cid) cross join (values('ko',1,1),('ja',9,1),('ko',9,2),('ko',3,3),('ja',3,3))s(locale,ciid,g)
 cross join lateral(select min(id)first,max(id)last from catalog.artworks where cid=c.cid)a;
 insert into catalog.printing_variants(printing_id,rarity_id,artwork_source_id,is_active)
 select p.id,r.id,s.id,s.official_ciid<>3 from catalog.card_printings p
 join catalog.artwork_sources s on s.cid=p.cid and s.locale=p.locale
 join catalog.rarities r on r.display_code=case s.official_ciid when 1 then 'SQL-BENCH-A' when 9 then 'SQL-BENCH-B' else 'SQL-BENCH-C' end
 where p.cid between 920001 and 921000;
 analyze catalog.cards;analyze catalog.card_localizations;analyze catalog.card_printings;
 analyze catalog.artwork_sources;analyze catalog.printing_variants;analyze catalog.packs;analyze catalog.rarities;analyze catalog.rarity_labels;
 `);
 return (await admin.query(`select p.cid::text,p.id::text as "printingId",v.rarity_id::text as "rarityId"
 from catalog.card_printings p join catalog.printing_variants v on v.printing_id=p.id
 join catalog.artwork_sources s on s.id=v.artwork_source_id
 where p.cid between 920001 and 921000 and p.pid='sql-bench-1' and s.official_ciid=1 order by p.cid`)).rows;
}
async function cleanup(admin){
 await admin.query(`delete from catalog.printing_variants where printing_id in(select id from catalog.card_printings where cid between 920001 and 921000);
 delete from catalog.card_printings where cid between 920001 and 921000;
 delete from catalog.artwork_sources where cid between 920001 and 921000;delete from catalog.artworks where cid between 920001 and 921000;
 delete from catalog.card_localizations where cid between 920001 and 921000;delete from catalog.pack_cards where cid between 920001 and 921000;
 delete from catalog.cards where cid between 920001 and 921000;delete from catalog.packs where pid like 'sql-bench-%';
 delete from catalog.rarity_labels where rarity_id in(select id from catalog.rarities where display_code like 'SQL-BENCH-%');
 delete from catalog.rarities where display_code like 'SQL-BENCH-%';`);
}
async function connect(){
 const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:10000});
 const start=performance.now();await client.connect();const connectMs=performance.now()-start;
 await client.query('begin isolation level repeatable read read only');
 await client.query("select set_config('synapse.uid','synthetic-catalog-benchmark',true)");
 return {client,connectMs};
}
async function close(client){try{await client.query('rollback');}finally{await client.end();}}
function data(items){return {profile:{userId:'synthetic-catalog-benchmark',revision:'7'},hasProfile:true,inventoryState:'active',generation:'4',preferences:{},locations:[],items,summary:{quantity:'0',entries:items.length,printings:items.length}};}
async function run(client,selected,mode,locale='ko'){
 let sqlMs=0,calls=0;const start=performance.now();
 const view=await ({before,after}[mode])({query:async(...args)=>{calls++;return client.query(...args);}},selected,locale,
  {timing:async(name,work)=>{assert.equal(name,'db_catalog_sql');const at=performance.now();try{return await work();}finally{sqlMs+=performance.now()-at;}}});
 return {view,ms:performance.now()-start,sqlMs,calls};
}
async function explain(client,selected,mode){
 let query;await ({before,after}[mode])({query:async(text,values)=>{query??={text,values};return {rows:[Object.fromEntries(Object.keys(model.columns).map(key=>[key,[]]))]};}},selected,'ko');
 const plan=(await client.query('explain(analyze,buffers,settings,format json) '+query.text,query.values)).rows[0]['QUERY PLAN'][0];
 artifact('catalog-sql-plan-'+mode+'.json',plan);
 const scans=[];function visit(n){if(n['Relation Name'])scans.push({relation:n['Relation Name'],node:n['Node Type'],loops:n['Actual Loops'],rows:n['Actual Rows']});for(const child of n.Plans||[])visit(child);}visit(plan.Plan);
 return {planningMs:plan['Planning Time'],executionMs:plan['Execution Time'],jit:plan.JIT||null,scans};
}
async function main(){
 const admin=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});
 const project=require('../transition/api/login-view.cjs').projectLogin;
 before=cacheMode?project:require('/baseline/transition/api/login-view.cjs').projectLogin;
 after=cacheMode?((client,selected,locale,opts)=>project(client,selected,locale,{...opts,loginCache:true})):project;
 let connected;
 try{
  const items=await seed(admin);assert.equal(items.length,1000);const equal=[];
  if(cacheMode){
   const start=performance.now();
   let total=0;
   for(;;){
    const {rows:[{count}]}=await admin.query('select catalog.refresh_login_cards_v1() as count');
    if(!count)break;
    total+=count;
   }
   assert.ok(total>=1000);
   console.log(JSON.stringify({refreshed:total,buildMs:performance.now()-start}));
  }
  // 결과 검사는 성능 표본과 분리한다. 누락 언어·이름 없음·빈 목록도 원 SQL과 대조한다.
  connected=await connect();
  for(const count of [0,1,64,1000])for(const locale of locales){
   const selected=data(items.slice(0,count)),a=await run(connected.client,selected,'before',locale),b=await run(connected.client,selected,'after',locale);
   if(cacheMode)assert.equal(b.calls,count?1:0);
   assert.deepEqual(plain(b.view),plain(a.view));assert.equal(hash(a.view),hash(b.view));equal.push({count,locale,hash:hash(a.view)});
  }
  await close(connected.client);connected=null;
  for(const count of [1,64,1000]){
   const selected=data(items.slice(0,count));
   for(let round=0;round<rounds;round++)for(const mode of round%2?['after','before']:['before','after']){
    const connection=await connect();try{const r=await run(connection.client,selected,mode);records.push({count,phase:'first-session',round,mode,ms:r.ms,sqlMs:r.sqlMs,calls:r.calls,connectMs:connection.connectMs});}finally{await close(connection.client);}
   }
   connected=await connect();
   await run(connected.client,selected,'before');await run(connected.client,selected,'after');
   for(let round=0;round<rounds;round++)for(const mode of round%2?['after','before']:['before','after']){
    const r=await run(connected.client,selected,mode);records.push({count,phase:'reused-session',round,mode,ms:r.ms,sqlMs:r.sqlMs,calls:r.calls});
   }
   await close(connected.client);connected=null;
  }
  connected=await connect();const plans={};for(const mode of ['before','after'])plans[mode]=await explain(connected.client,data(items),mode);
  await close(connected.client);connected=null;
  const summary=[];for(const count of [1,64,1000])for(const phase of ['first-session','reused-session'])for(const mode of ['before','after']){
   const rows=records.filter(r=>r.count===count&&r.phase===phase&&r.mode===mode);
   summary.push({count,phase,mode,medianMs:median(rows.map(r=>r.ms)),medianSqlMs:median(rows.map(r=>r.sqlMs)),calls:rows[0].calls});
  }
  const result={method:'isolated Docker PostgreSQL17; synthetic1000 cards/10locales/8000printings/24000variants; restricted API role; exact whole projection/order equality; seven alternating pairs; new-session first catalog query vs reused session; connect/BEGIN/UID excluded from catalog timing; DB shared/OS caches not cleared; no production/Firebase/network speed claim',equalCases:equal.length,equal:true,summary,plans,records};
  artifact('catalog-sql-benchmark.json',result);console.log(JSON.stringify({equalCases:equal.length,equal:true,summary,plans}));
 }finally{if(connected)await close(connected.client);try{await cleanup(admin);}finally{await admin.end();}}
}
if(require.main===module)main().catch(error=>{console.error(error.stack);process.exitCode=1;});
module.exports={seed,cleanup};
