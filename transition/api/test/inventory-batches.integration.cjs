'use strict';
const {test,before,after}=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const {Pool}=require('pg'),{Readable}=require('node:stream'),{performance}=require('node:perf_hooks');
const {gunzipSync,brotliDecompressSync}=require('node:zlib'),{createHash}=require('node:crypto');
const {createDatabase}=require('../db.cjs'),{createRepository}=require('../repository.cjs');
const {createServer}=require('../server.cjs'),{createLocalPreview,previewOrigin}=require('../local-preview.cjs');
let db,admin,repository,api,proxy,sql=0,sqlActive=0,sqlPeak=0,checks=0,oldOrigins,legacyBatches=false;
const ids=Array.from({length:1000},(_,i)=>String(800001+i));
const groups=Array.from({length:40},(_,index)=>({index,cids:ids.slice(index*25,index*25+25)}));
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hydrate=value=>({groups:value.groups.map(({index,cards,rarities})=>({index,cards:cards.map(({printings,variants,artworks,...fields})=>({...fields,rarities,printings,variants,artworks}))}))});
before(async()=>{
 for(const key of ['DATABASE_URL','TEST_ADMIN_DATABASE_URL']){
  const url=new URL(process.env[key]);assert.equal(url.hostname,'database-test');assert.equal(url.pathname,'/demo_synapse_transition_test');
 }
 admin=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});db=createDatabase(process.env.DATABASE_URL);await db.ready();
 await admin.query(`
  insert into catalog.cards(cid,card_type,properties,lv,attribute,race,atk,def)
   select cid,'Monster',array['Normal'],4,'LIGHT','Dragon',1000,1000 from generate_series(800001,801000) cid;
  insert into catalog.card_localizations(cid,locale,name,card_text)
   select cid,locale,'합성 묶음 '||cid||' '||locale,'합성 상세 설명'
   from generate_series(800001,801000) cid cross join unnest(array['ko','ja','ae','cn','en','de','fr','it','es','pt']) locale;
  insert into catalog.packs(pid,locale,name,reported_card_count) values('inventory-bundles-test','ko','합성 묶음 검증 팩',1000);
  insert into catalog.pack_cards(pid,locale,cid,position) select 'inventory-bundles-test','ko',cid,cid-800000 from generate_series(800001,801000) cid;
  insert into catalog.card_printings(cid,pid,locale,number,number_status)
   select cid,'inventory-bundles-test','ko','BUNDLE-'||cid,'known' from generate_series(800001,801000) cid;
  insert into catalog.artworks(cid) select cid from generate_series(800001,801000) cid;
  insert into catalog.artwork_sources(cid,locale,official_ciid,artwork_id,image_ciid,image_variant)
   select cid,'ko',1,id,1,'base' from catalog.artworks where cid between 800001 and 801000;
  with rarity as (select id,row_number() over(order by id) as n from catalog.rarities order by id limit 4)
  insert into catalog.printing_variants(printing_id,rarity_id,artwork_source_id,is_active)
   select p.id,r.id,s.id,true from catalog.card_printings p join catalog.artwork_sources s on s.cid=p.cid and s.locale=p.locale
   join rarity r on r.n=((p.cid-800001)/25)%4+1 where p.cid between 800001 and 801000;
  insert into catalog.printing_variants(printing_id,rarity_id,artwork_source_id,is_active)
   select p.id,r.id,s.id,false from catalog.card_printings p join catalog.artwork_sources s on s.cid=p.cid
   cross join lateral(select id from catalog.rarities order by id offset 1 limit 1) r where p.cid=800001;
 `);
 const query=db.pool.query.bind(db.pool);db.pool.query=async(...args)=>{sql++;sqlActive++;sqlPeak=Math.max(sqlPeak,sqlActive);try{return await query(...args);}finally{sqlActive--;}};
 const connect=db.pool.connect.bind(db.pool);db.pool.connect=(...args)=>{
  if(args.length)return connect(...args);
  return connect().then(client=>({query:async(...params)=>{sql++;sqlActive++;sqlPeak=Math.max(sqlPeak,sqlActive);try{return await client.query(...params);}finally{sqlActive--;}},release:()=>client.release()}));
 };
 repository=createRepository(db);oldOrigins=process.env.TRANSITION_ALLOWED_ORIGINS;process.env.TRANSITION_ALLOWED_ORIGINS=previewOrigin;
 api=createServer({config:{mode:'firebase',webRoot:require('node:path').join(__dirname,'../../../public')},database:{close:async()=>{}},repository:{...repository,inventoryCardBatches:async(body,options)=>{if(!legacyBatches)return repository.inventoryCardBatches(body,options);const result=[];for(const group of body.groups)result.push({index:group.index,...await repository.registrationCards({locale:body.locale,cids:group.cids,includeDetails:true,inventoryOnly:true})});return{groups:result};}},
  authentication:{verifyAppCheck:async token=>{checks++;if(token!=='synthetic-check')throw Object.assign(Error('APPCHECK_REQUIRED'),{status:401});}}});
 await new Promise(r=>api.server.listen(0,'127.0.0.1',r));
 proxy=createLocalPreview({webRoot:require('node:path').join(__dirname,'../../../public'),upstreamOrigin:previewOrigin,allowedOrigins:['http://localhost:5005'],fetchImpl:()=>{throw Error('unexpected unencoded remote request');},fetchEncodedImpl:(url,{method,headers,body,signal})=>new Promise((resolve,reject)=>{
  assert.equal(url.origin,previewOrigin);
  const req=http.request({hostname:'127.0.0.1',port:api.server.address().port,path:url.pathname+url.search,method,headers,signal},res=>resolve({status:res.statusCode,headers:new Headers(res.headers),body:Readable.toWeb(res)}));
  req.on('error',reject);req.end(body);
 })});await new Promise(r=>proxy.server.listen(0,'127.0.0.1',r));
});
after(async()=>{
 await proxy?.close();await api?.close();await db?.close();
 if(admin){await admin.query(`
  delete from catalog.printing_variants where printing_id in(select id from catalog.card_printings where cid between 800001 and 801000);
  delete from catalog.artwork_sources where cid between 800001 and 801000;
  delete from catalog.artworks where cid between 800001 and 801000;
  delete from catalog.card_printings where cid between 800001 and 801000;
  delete from catalog.pack_cards where cid between 800001 and 801000;
  delete from catalog.card_localizations where cid between 800001 and 801000;
  delete from catalog.cards where cid between 800001 and 801000;
  delete from catalog.packs where pid='inventory-bundles-test';
 `);await admin.end();}
 if(oldOrigins===undefined)delete process.env.TRANSITION_ALLOWED_ORIGINS;else process.env.TRANSITION_ALLOWED_ORIGINS=oldOrigins;
});
function request(path,body,{encoding='gzip',token='synthetic-check'}={}){
 const payload=JSON.stringify(body);
 return new Promise((resolve,reject)=>{
  const req=http.request({hostname:'127.0.0.1',port:proxy.server.address().port,path,method:'POST',headers:{Origin:'http://localhost:5005',
   'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload),'Accept-Encoding':encoding,...(token?{'X-Firebase-AppCheck':token}:{})}},res=>{
   const chunks=[];res.on('data',c=>chunks.push(c));res.on('error',reject);res.on('end',()=>{
    const wire=Buffer.concat(chunks),enc=res.headers['content-encoding'],body=enc==='gzip'?gunzipSync(wire):enc==='br'?brotliDecompressSync(wire):wire;
    resolve({status:res.statusCode,headers:res.headers,body:JSON.parse(body),wireBytes:wire.length,decodedBytes:body.length});
   });
  });req.on('error',reject);req.end(payload);
 });
}
test('실제 SQL에서 10개 언어·404 항목과 묶음별 레어도·수록·그림·정렬을 기존 조회와 대조한다',async()=>{
 for(const locale of ['ko','ja','ae','cn','en','de','fr','it','es','pt']){
  const selected=groups.slice(0,4),expected=[];
  for(const group of selected)expected.push({index:group.index,...await repository.registrationCards({locale,cids:group.cids,includeDetails:true,inventoryOnly:true})});
  const result=await repository.inventoryCardBatches({locale,groups:selected});for(const group of expected)for(const card of group.cards)card.localizations.sort((a,b)=>a.locale<b.locale?-1:a.locale>b.locale?1:0);assert.deepEqual(result.groups,expected);
  const shared=await repository.inventoryCardBatches({locale,groups:selected,wireFormat:'shared-rarities-v1'});assert.equal(shared.wireVersion,1);assert.deepEqual(hydrate(shared).groups,expected);assert(JSON.stringify(shared).length<JSON.stringify(result).length);
 }
 for(const selected of [[{index:Number.MAX_SAFE_INTEGER,cids:[ids[24],ids[0],ids[12]]},{index:7,cids:[ids[26],'2147483647']}],groups.slice(0,1),groups.slice(0,2),groups.slice(0,3)]){
  const expected=[];for(const group of selected)expected.push({index:group.index,...await repository.registrationCards({cids:group.cids,includeDetails:true,inventoryOnly:true})});
  for(const group of expected)for(const card of group.cards)card.localizations.sort((a,b)=>a.locale<b.locale?-1:a.locale>b.locale?1:0);
  const before=sql;assert.deepEqual((await repository.inventoryCardBatches({groups:selected})).groups,expected);assert.equal(sql-before,2);
 }
 const missing=await repository.inventoryCardBatches({groups:[{index:0,cids:['2147483647']}]});assert.deepEqual(missing,{groups:[{index:0,cards:[]}]});
});
test('5005→실제 API→제한 DB 계정 경로도 App Check 누락·위조를 SQL 전에 차단하고 압축을 보존한다',async()=>{
 const body={groups:groups.slice(0,4)},before=sql;
 assert.equal((await request('/api/v2/catalog/inventory-batches',body,{token:null})).status,401);
 assert.equal((await request('/api/v2/catalog/inventory-batches',body,{token:'invalid'})).status,401);assert.equal(sql,before);
 const identity=await request('/api/v2/catalog/inventory-batches',body,{encoding:'identity'});
 assert.equal(identity.status,200);
 for(const encoding of ['gzip','br']){const value=await request('/api/v2/catalog/inventory-batches',body,{encoding});assert.equal(value.headers['content-encoding'],encoding);assert.deepEqual(value.body,identity.body);assert(value.wireBytes<identity.wireBytes);assert.equal(value.headers['cache-control'],'no-store');}
});
test('1000종은 기존10 HTTP·전체 응답을 보존하면서80→20 SQL로 줄이고 5005 시간을 교차 계측한다',async t=>{
 async function load(mode){
  legacyBatches=mode==='before';
  const beforeSql=sql,beforeChecks=checks,results=new Array(40);sqlPeak=0;
  let next=0,wireBytes=0,decodedBytes=0;
  const width=4,requests=Math.ceil(groups.length/width),start=performance.now();
  await Promise.all(Array.from({length:2},async()=>{
   while(next<requests){const first=next++*width,selected=groups.slice(first,first+width);
    const response=await request('/api/v2/catalog/inventory-batches',{locale:'ko',groups:selected,...(mode==='after'?{wireFormat:'shared-rarities-v1'}:{})});
    assert.equal(response.status,200);assert.equal(response.headers['content-encoding'],'gzip');wireBytes+=response.wireBytes;decodedBytes+=response.decodedBytes;
    const received=mode==='after'?hydrate(response.body).groups:response.body.groups;
    received.forEach(group=>results[group.index]=group);
   }
  }));
  assert.equal(sql-beforeSql,mode==='before'?80:20);assert.equal(checks-beforeChecks,requests);assert(sqlPeak<=2);
  return{mode,milliseconds:+(performance.now()-start).toFixed(2),requests,sql:sql-beforeSql,checks:checks-beforeChecks,sqlPeak,wireBytes,decodedBytes,resultHash:hash(results)};
 }
 const rows=[];
 for(let round=0;round<6;round++)for(const mode of round%2?['after','before']:['before','after']){const value=await load(mode);if(round)rows.push({...value,round});}
 assert.equal(new Set(rows.map(row=>row.resultHash)).size,1);
 const summary=['before','after'].map(mode=>{
  const sample=rows.filter(row=>row.mode===mode),times=sample.map(r=>r.milliseconds).sort((a,b)=>a-b);
  return{mode,samples:sample.length,medianMs:times[2],requests:sample[0].requests,sql:sample[0].sql,checks:sample[0].checks,sqlPeak:sample[0].sqlPeak,wireBytes:sample[0].wireBytes,decodedBytes:sample[0].decodedBytes,resultHash:sample[0].resultHash};
 });
 legacyBatches=false;
 t.diagnostic(JSON.stringify({method:'isolated Docker; actual HTTP local preview→API→restricted PostgreSQL; synthetic1000 cards/10locale names; gzip both versions, no injected delay, 1warmup+5 interleaved samples; no production OAuth/App Check issuance',summary,rows}));
});
