'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const sharp=require('sharp');
const {Pool}=require('pg');
const {createHash}=require('node:crypto');
const {digest,objectStore}=require('../../functions/services/artworkObjects');
const {createArtworkReview}=require('../../functions/services/artworkReview');
const {createAdminPageHandler}=require('../../functions/services/adminPageSession');
const {createServer}=require('../../transition/api/server.cjs');
const {execute}=require('./cloud-job.cjs');
const {loadDatabase}=require('./queue.cjs');
const {triggerArtwork,endpoint}=require('../../transition/api/crawler/artwork-trigger.cjs');

test('공식 수집 저장 성공 시에만 고정된 수집 Job을 호출한다',async()=>{
  const env={CLOUD_RUN_EXECUTION:'fixture',ARTWORK_AFTER_CRAWL:'1'};
  const seen=[],send=async url=>seen.push(url);
  const result={stored:1,status:'complete'};
  await triggerArtwork(result,{},send);
  await triggerArtwork(result,{...env,AUTO_PLAN_ONLY:'true'},send);
  await triggerArtwork({...result,stored:0},env,send);
  await triggerArtwork({...result,status:'paused'},env,send);
  assert.deepEqual(seen,[]);
  await triggerArtwork(result,env,send);
  assert.deepEqual(seen,[endpoint]);
});

const url=role=>'postgresql://'+role+'@127.0.0.1:5432/artwork_test';
const origin='https://ygosynapse.com';
const key='4007:ja:1';
const api='/admin/api/overframes';
const json=o=>Buffer.from(JSON.stringify(o));
function storage(){
  const files=new Map();
  const bucket={file:k=>({
    async download(){
      if(!files.has(k))throw Object.assign(Error('missing'),{code:404});
      return [files.get(k)];
    },
    async save(bytes,options){
      assert.equal(options.preconditionOpts.ifGenerationMatch,0);
      if(files.has(k))throw Object.assign(Error('exists'),{code:412});
      files.set(k,bytes);
    }
  })};
  const objects=objectStore(bucket);
  async function config(data){
    const bytes=json(data),hash=digest(bytes);
    await objects.put('private/intake/config/'+hash+'.json',bytes);
    return hash;
  }
  return {objects,files,config};
}
async function artwork(){
  const pixels=Buffer.alloc(192*192);
  for(let i=0;i<pixels.length;i++){
    const x=i%192,y=Math.floor(i/192);
    pixels[i]=Math.round(115+42*(Math.sin(x*y*.003)+Math.cos(y*.31+x*.08)));
  }
  const image=await sharp(pixels,{raw:{width:192,height:192,channels:1}}).jpeg({quality:98}).toBuffer();
  const card=await sharp({create:{width:256,height:372,channels:3,background:'#a19a83'}})
    .composite([{input:image,left:32,top:69}]).png().toBuffer();
  return {image,card};
}
function adminRequest(review){
  let admin=true;
  const handler=createAdminPageHandler({
    auth:{verifySessionCookie:async()=>({uid:'test'}),getUser:async()=>({customClaims:{admin}})},
    store:{get:async()=>({uid:'test',expiresAt:Date.now()+60000,lastActivity:Date.now()}),remove:async()=>{}},
    template:n=>fs.readFile('functions/templates/admin/'+n+'.html','utf8'),overframeReview:review
  });
  return async (path,body,allowed=true,host=origin)=>{
    admin=allowed;
    const req={url:path,method:body?'POST':'GET',body,protocol:'https',
      headers:{host:'ygosynapse.com',origin:host,'content-type':'application/json',cookie:'__session=test'}};
    const res={code:200,set(){return this;},type(){return this;},status(n){this.code=n;return this;},
      json(o){this.data=o;},send(o){this.data=o;}};
    await handler(req,res);
    return res;
  };
}
async function publicServer(t,pool,objects,base){
  const card={cid:'4007',artworks:[{sources:[{id:'2',cid:'4007',locale:'ja',ciid:1}]}]};
  const app=createServer({
    config:{environment:'preview',mode:'demo',webRoot:'/missing',artworkReviewEnabled:true},
    database:{pool,close:async()=>{}},authentication:{verifyAppCheck:async()=>{}},
    repository:{card:async()=>card,packCards:async()=>({cards:[card]}),catalog:async()=>[card],
      registrationCards:async()=>({cards:[card]}),inventoryCardBatches:async()=>({groups:[{cards:[card]}]})},
    artworkAssets:base,readArtworkObject:objects.read});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  t.after(()=>app.close());
  const root='http://127.0.0.1:'+app.server.address().port;
  const get=(path,body)=>fetch(root+path,{headers:{Origin:'http://localhost:5005','content-type':'application/json'},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{})});
  const hash=async()=>{
    const res=await get('/api/v2/cards/4007');
    assert.equal(res.status,200);
    return (await res.json()).card.artworks[0].sources[0].imageAssetHash;
  };
  return {get,hash};
}
test('격리 PostgreSQL 수집부터 검수·게시·철회까지 두 API 인스턴스에 반영한다',async t=>{
  const connect=role=>{
    const pool=new Pool({connectionString:url(role),max:4});t.after(()=>pool.end());return pool;
  };
  const root=connect('postgres');
  assert.equal((await root.query('select current_database() name')).rows[0].name,'artwork_test');
  await root.query("create role synapse_transition_api login; create schema catalog; "+
    "create table catalog.artwork_sources(id bigint primary key,cid int,locale text,official_ciid int,display_ciid int,artwork_id bigint,image_ciid int,image_variant text);"+
    "create table catalog.printing_variants(artwork_source_id bigint,is_active boolean);"+
    "create table catalog.card_localizations(cid int,locale text,name text);"+
    "insert into catalog.artwork_sources values (1,4008,'ja',1,2),(2,4007,'ja',1,null),(3,-1,'en',1,null),(4,4008,'ja',-1,1),(5,12539,'ja',-1,null);"+
    "insert into catalog.printing_variants values(1,true),(2,true),(3,true),(4,true),(5,true);"+
    "grant usage on schema catalog to synapse_transition_api; grant select on catalog.artwork_sources to synapse_transition_api");
  await root.query(await fs.readFile('transition/supabase/migrations/20261218130617_artwork_review_pipeline.sql','utf8'));
  await root.query('alter role synapse_artwork_job login; alter role synapse_artwork_review login');
  const pool=connect('synapse_artwork_job'),reviewPool=connect('synapse_artwork_review'),reader=connect('synapse_transition_api');
  for(const [p,sql] of [[pool,'delete from artwork.published'],[reader,'select * from artwork.tasks'],
    [reader,'delete from artwork.published'],[reviewPool,'delete from artwork.history'],[reviewPool,'delete from artwork.tasks']])
    await assert.rejects(p.query(sql),{code:'42501'});
  const {objects,config,files}=storage(),{image,card}=await artwork();
  const oid=createHash('sha1').update('blob '+image.length+'\0').update(image).digest('hex');
  const revision='a'.repeat(40);
  const options={pool,objects,loadCatalog:()=>loadDatabase(url('synapse_artwork_job')),
    baseHash:await config({schemaVersion:1,index:{'4008:ja:1':{sourceId:'4',sha256:'d'.repeat(64)},
      '4008:ja:2':{sourceId:'1',sha256:'e'.repeat(64)}}}),
    sourceHash:await config({schemaVersion:1,sources:{1:{cid:'4008',locale:'ja',key:'4008:ja:1',active:true,officialCiid:1}}}),
    seedHash:await config({revision,files:{1234:{cid:'4007',oid}}}),
    request:async path=>{
      if(path.includes('/commits'))return json([{id:revision}]);
      if(path.includes('/files/arts'))return image;
      if(path.includes('-jp-n.'))return card;
      throw Error('HTTP_404');
    }};
  const catalog=await options.loadCatalog();
  assert.deepEqual(Object.keys(catalog.sources),['1','2']);
  assert.equal(catalog.sources[1].key,'4008:ja:1');
  assert.equal(catalog.sources[1].displayCiid,2);
  const results=await Promise.all([execute(options),execute(options)]);
  assert.equal(results.filter(r=>r.status==='skipped').length,1);
  assert.equal(results.find(r=>r.status!=='skipped').matched,1);
  assert.equal((await execute(options)).compared,0);
  const reference=[...files.keys()].find(path=>path.startsWith('private/intake/references/'));
  assert(reference);
  files.delete(reference);
  assert.equal((await execute(options)).matched,1);
  assert(files.has(reference));
  const review=createArtworkReview({pool:reviewPool,objects}),request=adminRequest(review);
  const baseline='f'.repeat(64);
  const a=await publicServer(t,reader,objects,{}),b=await publicServer(t,reader,objects,{
    [key]:{sourceId:'2',sha256:baseline,overframe:false}
  });
  assert.equal(await a.hash(),undefined);assert.equal(await b.hash(),baseline);
  assert.equal((await request(api,undefined,false)).code,401);
  assert.equal((await request('/admin/overframes')).code,200);
  const item=(await request(api)).data.cases[0];
  assert.equal(item.id,key);assert(item.recommended);assert.equal(item.applied,false);
  assert.equal((await request(item.image,undefined,false)).code,401);
  assert.deepEqual((await request(item.image)).data,card);
  assert.equal((await request(api+'/monitor')).data.monitor.history[0].matched,1);
  const choice={id:key,revision:0,status:'confirmed',snapshot:item.snapshot,target:item.recommended};
  assert.equal((await request(api,choice,true,'https://other.invalid')).code,403);
  assert.equal((await request(api,{...choice,target:'asset:'+digest(card)})).code,400);
  const replies=await Promise.all([request(api,choice),request(api,choice)]);
  assert.deepEqual(replies.map(r=>r.code).sort(),[200,409]);
  const published=await a.hash();
  assert.equal(published,await b.hash());assert.match(published,/^[a-f0-9]{64}$/);
  for(const [path,body] of [['/api/v2/catalog'],['/api/v2/packs/100/cards'],['/api/v2/catalog/registration',{}],['/api/v2/catalog/inventory-batches',{}]]){
    const data=await (await a.get(path,body)).json();
    assert.equal((data.cards||data.groups[0].cards)[0].artworks[0].sources[0].imageAssetHash,published);
  }
  const paths=['/api/v2/artwork-sources/2/'+published+'.webp'];
  const {urls}=await (await a.get('/api/v2/artwork-urls',{paths})).json();
  const served=Buffer.from(await (await a.get(urls[0])).arrayBuffer());
  assert.equal(digest(served),published);
  assert.equal((await sharp(served).metadata()).width,512);
  assert.equal((await execute(options)).compared,0);
  const archived=(await review.list()).cases[0];
  assert.equal(archived.intake,'archived');assert.equal(archived.applied,true);
  const upload={...choice,revision:1,snapshot:archived.snapshot,target:null,artwork:'data:image/png;base64,'+card.toString('base64')};
  await assert.rejects(review.save(upload,{uid:'test',role:'admin'},async()=>{throw Error('expired');}),/expired/);
  assert.equal((await request(api,{...upload,artwork:'data:image/jpeg;base64,ZmFrZQ=='})).code,400);
  const saved=await request(api,upload);
  assert.equal(saved.code,200);
  assert.notEqual(await b.hash(),published);
  assert.equal((await a.get(urls[0])).status,404);
  const latest=(await review.list()).cases[0];
  assert.equal((await request(latest.decision.upload.image)).code,200);
  const beforeFailure=await a.hash();
  const failing=createArtworkReview({pool:reviewPool,objects:{...objects,put:async()=>{throw Error('storage unavailable');}}});
  const reject=adminRequest(failing);
  assert.equal((await reject(api,{...upload,revision:2,snapshot:latest.snapshot})).code,503);
  assert.equal(await b.hash(),beforeFailure);
  await root.query('alter table artwork.history add constraint test_failure check(revision < 3)');
  assert.equal((await request(api,{id:key,revision:2,snapshot:latest.snapshot,status:'held'})).code,503);
  assert.equal(await b.hash(),beforeFailure);
  await root.query('alter table artwork.history drop constraint test_failure');
  assert.equal((await request(api,{id:key,revision:2,snapshot:latest.snapshot,status:'held'})).code,200);
  assert.equal(await a.hash(),undefined);assert.equal(await b.hash(),baseline);
  assert.equal((await review.list()).cases[0].decision.status,'held');
  assert.equal((await root.query('select * from artwork.history')).rowCount,3);
  assert.equal((await reader.query('select * from artwork.published')).rowCount,0);
  await assert.rejects(execute({...options,loadCatalog:async()=>{throw Error('catalog unavailable');}}),/catalog unavailable/);
  assert.equal((await review.monitor()).history[0].status,'failed');
  assert.equal((await execute(options)).matched,1);
  const reopened=(await review.list()).cases[0];
  assert.equal(reopened.decision.status,'held');
  await root.query('update catalog.printing_variants set is_active=false where artwork_source_id=2');
  assert.equal((await request(api,{...choice,revision:3,snapshot:reopened.snapshot})).code,409);
  assert.equal(await a.hash(),undefined);
  assert(files.size>5);
});
