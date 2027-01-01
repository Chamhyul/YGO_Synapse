'use strict';
// 합성 PostgreSQL 벤치마크 전용. API에는 연결하지 않는다.
const assert=require('node:assert/strict');
const {projectLogin}=require('../../transition/api/login-view.cjs');
async function combine(db){
 // 현재 버전의 고정 카탈로그 쿼리를 수집한다. 실제 쿼리 실행이나 입력값 삽입은 없다.
 const {rows:[{details}]}=await db.pool.query("select to_regclass('catalog.login_rarities_v1') is not null and to_regclass('catalog.login_pending_v1') is not null as details");
 let cached;
 const probe={query:async sql=>{cached=sql;return {rows:[{entries:[[['1'],[],[],[]]],printings:[],rarities:[]}]};}};
 await projectLogin(probe,{items:[{cid:'1'}]},'ko',{loginCache:true,detailCache:details});
 assert(cached.includes('catalog.login_cards_v1'));
 const combined=cached.replace(/\$([123])\b/g,(_,n)=>['','k.cids','k.printings','k.rarities'][n]);
 const read=db.withUserRead;
 db.withUserRead=(uid,[subject,items],action,options)=>{
  const sql=`with owned as materialized (${items}),
   keys as (select array_agg(distinct cid::int) filter(where cid is not null) as cids,
    array_agg(distinct "printingId"::bigint) filter(where "printingId" is not null) as printings,
    array_agg(distinct "rarityId"::integer) filter(where "rarityId" is not null) as rarities from owned)
   select (select json_agg(o order by o.id) from owned o) as inventory, c.*
   from keys k left join lateral (${combined}) c on true`;
  return read(uid,[subject,sql],(client,[state,result])=>{
   const {inventory,...catalog}=result.rows[0];
   return action({query:(query,params)=>query===cached?{rows:[catalog]}:client.query(query,params)},[state,{rows:inventory||[]}]);
  },options);
 };
}
function sampleSize(db,size){
 assert([8,32,64].includes(size));
 const prepare=db.pool.options.onConnect;
 db.pool.options.onConnect=async client=>{
  const query=client.query;
  client.query=function(sql,...args){return query.call(this,sql.replace('catalog.cards order by cid limit 8','catalog.cards order by cid limit '+size),...args);};
  try{await prepare(client);}finally{client.query=query;}
 };
}
// 준비 중 각 연결의 고정 SQL과 이후 풀의 역할·스키마 검사만 계측한다.
async function timeStartup(createDb,delay){
 const db=createDb(process.env.DATABASE_URL,4,'synapse_transition_api',{prepareCatalog:true});
 const prepare=db.pool.options.onConnect;
 const sessions=[],checks={calls:0};
 function observe(target,counter){
  const query=target.query;
  target.query=async function(...args){
   counter.calls++;
   if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
   return query.apply(this,args);
  };
  return ()=>{target.query=query;};
 }
 db.pool.options.onConnect=async client=>{
  const counter={calls:0};sessions.push(counter);
  const restore=observe(client,counter);
  try{await prepare(client);}finally{restore();}
 };
 observe(db.pool,checks);
 try{
  const start=performance.now();
  await db.ready();
  assert.equal(sessions.length,2);
  return {ms:performance.now()-start,sessions:sessions.map(s=>s.calls),checks:checks.calls};
 }finally{await db.close();}
}
module.exports={combine,sampleSize,timeStartup};
