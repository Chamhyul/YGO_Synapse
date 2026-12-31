'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { readFileSync } = require('node:fs');
const { AsyncLocalStorage } = require('node:async_hooks');
const { gunzipSync, brotliDecompressSync } = require('node:zlib');
const { Pool } = require('pg');
const { createRepository } = require('../repository.cjs');
const { createServer } = require('../server.cjs');
const { importIdentity } = require('../inventory-import.cjs');
const inventoryState = require('../../../public/backend/inventory-state.js');
const referenceCard = require('./fixtures/card-details-reference.cjs');
const locales = ['ko','ja','ae','cn','en','de','fr','it','es','pt'];
const cards = ['990001','990002','990003','14742'];
const expected = new Map(), trace = new AsyncLocalStorage(), requests = [];
const referenceQueries = new Map();
const appCheckTokens = [];
let pool, admin, repository, currentApp;
let queryCount = 0;
let cardDetailTime = 0;

async function measure(work) {
  const state = { calls: 0 };
  const value = await trace.run(state, work);
  return { value, calls: state.calls };
}
async function fixtureServer(repo) {
  const app = createServer({ config: { mode:'firebase', webRoot:'/missing' },
    database: { close:async()=>{} }, repository:repo,
    cardDetailNow: () => cardDetailTime,
    authentication: { verifyAppCheck:async token => {
      appCheckTokens.push(token);
      if (token !== 'synthetic-check') throw Object.assign(Error(token ? 'APPCHECK_INVALID' : 'APPCHECK_REQUIRED'), { status:401 });
    } },
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  return app;
}
function request(app, path, { body, appCheck, encoding='identity', origin }={}) {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname:'127.0.0.1', port:app.server.address().port, path,
      method:payload ? 'POST':'GET', headers:{ 'Accept-Encoding':encoding,
        ...(payload ? { 'Content-Type':'application/json', 'Content-Length':Buffer.byteLength(payload) }:{}),
        ...(appCheck ? { 'X-Firebase-AppCheck':appCheck }:{}), ...(origin ? { Origin:origin }:{}),
      } }, res => {
      const chunks=[]; res.on('data', chunk=>chunks.push(chunk)); res.on('error',reject);
      res.on('end',()=>{
        const wire=Buffer.concat(chunks), enc=res.headers['content-encoding'];
        const decoded=enc==='gzip' ? gunzipSync(wire) : enc==='br' ? brotliDecompressSync(wire) : wire;
        resolve({ status:res.statusCode, body:JSON.parse(decoded), headers:res.headers });
      });
    });
    req.on('error',reject); req.end(payload);
  });
}
before(async()=>{
  for (const key of ['DATABASE_URL','TEST_ADMIN_DATABASE_URL']) {
    const url=new URL(process.env[key]);
    assert.equal(url.hostname,'database-test'); assert.equal(url.pathname,'/demo_synapse_transition_test');
    assert.equal(url.username,key==='DATABASE_URL' ? 'synapse_transition_api':'postgres');
  }
  admin=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});
  await admin.query(readFileSync(__dirname+'/fixtures/card-details.sql','utf8'));
  pool=new Pool({connectionString:process.env.DATABASE_URL,max:4});
  const database={pool:{query:async(...args)=>{
    queryCount++;
    const state=trace.getStore(); if(state)state.calls++;
    return pool.query(...args);
  }}};
  repository=createRepository(database);
  const legacy=referenceCard(database);
  for(const cid of cards)for(const locale of locales){
    const result=await measure(()=>legacy(cid,locale)),key=cid+':'+locale;
    // 기존 조회는 언어 목록에 ORDER BY가 없었으므로 그 배열만 명시된 locale 순서로 비교한다.
    result.value.localizations.sort((a,b)=>a.locale<b.locale?-1:a.locale>b.locale?1:0);
    expected.set(key,result.value); referenceQueries.set(key,result.calls);
  }
  const trackedCard=async(cid,locale,options)=>{
    const result=await measure(()=>repository.card(cid,locale,options));
    requests.push({cid,locale,calls:result.calls}); return result.value;
  };
  currentApp=await fixtureServer({...repository,card:trackedCard});
});
after(async()=>{
  if(currentApp)await currentApp.close();
  if(pool)await pool.end();
  if(admin){
    try { await admin.query(readFileSync(__dirname+'/fixtures/card-details-cleanup.sql','utf8')); }
    finally { await admin.end(); }
  }
});

test('10개 언어의 상세 응답과 실제 DB의 gzip 응답은 기존 상세 필드를 보존한다',async t=>{
  let comparisons=0;
  for(const cid of cards)for(const locale of locales){
    const next=await measure(()=>repository.card(cid,locale));
    assert.equal(referenceQueries.get(cid+':'+locale),6); assert.equal(next.calls,2);
    assert.deepEqual(next.value,expected.get(cid+':'+locale),`${cid}/${locale}`);
    comparisons++;
  }
  const heavy=expected.get('990001:ko');
  assert.equal(heavy.printings.length,400); assert.equal(heavy.variants.length,800);
  assert.equal(heavy.localizations.length,10); assert.equal(heavy.atk,-1); assert.equal(heavy.def,0);
  assert.equal(heavy.pendulumScale,8); assert(heavy.rarities.some(r=>r.displayCode==='DETAIL-INACTIVE'));
  assert(heavy.artworks.some(a=>a.id.startsWith('source:')));
  assert(heavy.artworks.some(a=>a.locales.length===0));
  assert(heavy.printings.some(p=>p.numberStatus==='unverified' && p.number===null));
  assert(heavy.printings.some(p=>p.numberStatus==='not_assigned' && p.number===null));
  for(const locale of locales){
    assert.equal(expected.get('990001:'+locale).name,'합성 카드 '+locale);
    assert.equal(expected.get('990002:'+locale).name,'合成フォールバック');
    assert.equal(expected.get('990003:'+locale).name,null);
  }
  const before=queryCount;
  const response=await request(currentApp,'/api/v2/cards/990001?locale=ko',{encoding:'gzip'});
  assert.equal(response.status,200);
  assert.equal(response.headers['content-encoding'],'gzip');
  assert.equal(response.headers['cache-control'],'no-store');
  for (const phase of ['catalog_cache_miss','catalog_base','catalog_detail_sql','catalog_shape','catalog_read']) {
    assert.match(response.headers['server-timing'],new RegExp(phase+';dur=[0-9]+[.][0-9]'));
  }
  assert.deepEqual(response.body,{success:true,card:heavy});
  assert.equal(queryCount-before,2);
  t.diagnostic(JSON.stringify({referenceResponses:comparisons,queriesBefore:6,queriesAfter:2}));
});

test('없는 CID는 404이며 잘못된 CID·언어는 DB 조회 없이 거부한다',async()=>{
  const missing={calls:0};
  await assert.rejects(trace.run(missing,()=>repository.card('990099','ko')),{message:'NOT_FOUND',status:404});
  assert.equal(missing.calls,1);
  for(const cid of ['0','-0','-01','0990001','-2147483649','2147483648','invalid']){
    let state;
    await assert.rejects(trace.run(state={calls:0},()=>repository.card(cid,'ko')),{message:'INVALID_QUERY'});
    assert.equal(state.calls,0);
  }
  const beforeInvalid=queryCount;
  const invalid=await request(currentApp,'/api/v2/cards/990001?locale=xx');
  assert.equal(invalid.status,400); assert.equal(invalid.body.code,'INVALID_QUERY');
  assert.equal(queryCount,beforeInvalid);
  const before=queryCount;
  const response=await request(currentApp,'/api/v2/cards/990099?locale=ko');
  assert.equal(response.status,404); assert.equal(response.body.code,'NOT_FOUND');
  assert.equal(queryCount-before,1);
});

async function checkSignedImportAndLogin(client,repo,cards) {
  const uid='demo-'+'d'.repeat(32);
  await client.query("select set_config('synapse.uid',$1,true)",[uid]);
  await client.query('insert into app.user_subjects(user_id) values($1)',[uid]);
  await client.query("insert into app.user_profiles(user_id,nickname,registration_completed) values($1,'합성 특수판',true)",[uid]);
  const generation=await repo.inventoryGeneration(uid);
  const identity=importIdentity(uid,'a'.repeat(32),'b'.repeat(64));
  const data=cards.map(card=>{
    const v=card.variants[0];
    return {name:card.name,no:card.printings[0].number,rare:v.rarity,illust:String(v.sourceCiid),
      catalogRef:['v1',v.id,card.cid,v.printingId,v.artworkSourceId,v.rarityId].join(':')};
  });
  await repo.reserveImport(uid,identity,generation);
  const {result}=await repo.importInventory(uid,'file',{data},identity,generation);
  assert.deepEqual(result.importedItems.map(i=>i.cid),cards.map(c=>c.cid));
  const view=JSON.parse(JSON.stringify(await repo.loginView(uid,'ja')));
  const projected=inventoryState.projectedCards(inventoryState.validate(view,uid));
  const keys=list=>list.map(c=>[c.cid,c.variants[0].id,c.variants[0].sourceCiid]);
  assert.deepEqual(keys(projected),keys(cards));
  for(const invalid of [0,-2147483649,2147483648,'-1']){
    const bad=structuredClone(view);
    for(const s of bad.catalog.sources)s[inventoryState.columns.sources.indexOf('ciid')]=invalid;
    for(const item of bad.items)item.sourceCiid=invalid;
    assert.throws(()=>inventoryState.validate(bad,uid));
  }
}

test('음수 CID를 상세·등록·보유·팩·검색·가져오기·로그인에서 보존하고 CIID와 소스 ID를 구분한다',async()=>{
  const client=await admin.connect();
  const cids=['-2147483648','-2147483647','2147483647'];
  const repo=createRepository({pool:{query:(...args)=>client.query(...args)},withUser:(_uid,work)=>work(client)});
  let app;
  try {
    await client.query('begin');
    await client.query(`
      insert into catalog.cards(cid,card_type) values(-2147483648,'Spell'),(-2147483647,'Spell'),(2147483647,'Spell');
      insert into catalog.packs(pid,locale,name,reported_card_count) values('signed-fixture','ja','합성 음수 팩',3);
      insert into catalog.pack_cards(pid,locale,cid,position) values
        ('signed-fixture','ja',-2147483648,1),('signed-fixture','ja',-2147483647,2),('signed-fixture','ja',2147483647,3);
      insert into catalog.card_localizations(cid,locale,name)
        select cid,locale,'SignedFixture'||position from catalog.pack_cards where pid='signed-fixture';
      insert into catalog.card_printings(cid,pid,locale,number,number_status)
        select cid,pid,locale,'SIGNED-001','known' from catalog.pack_cards where pid='signed-fixture';
      insert into catalog.artwork_sources(cid,locale,official_ciid)
        select cid,locale,case when cid>0 then -1 else 1 end from catalog.pack_cards where pid='signed-fixture';
      insert into catalog.printing_variants(printing_id,rarity_id,artwork_source_id)
        select p.id,r.id,s.id from catalog.card_printings p join catalog.artwork_sources s using(cid,locale)
        join catalog.rarities r on r.display_code='DETAIL-A' where p.pid='signed-fixture';
      update app.import_receipt_coverage set verified=true where singleton;
      set local role synapse_transition_api`);
    app=await fixtureServer(repo);
    const response=await request(app,'/api/v2/cards/'+cids[0]+'?locale=ja');
    assert.equal(response.status,200);
    assert.equal(response.body.card.cid,cids[0]);
    const registration=await repo.registrationCards({locale:'ja',cids,includeDetails:true});
    const batches=await repo.inventoryCardBatches({locale:'ja',groups:[{index:0,cids}]});
    const pack=await repo.packCards('signed-fixture','ja');
    for(const cards of [registration.cards,batches.groups[0].cards,pack.cards]){
      assert.deepEqual(cards.map(card=>card.cid),cids);
      for(const card of cards){
        const source=card.artworks[0].sources[0],variant=card.variants[0];
        assert.equal(source.ciid,card.cid===cids[2]?-1:1);
        assert.equal(variant.sourceCiid,source.ciid);
        assert.equal(variant.artworkSourceId,source.id);
        assert([source.id,variant.printingId,variant.id].every(id=>BigInt(id)>0n));
      }
    }
    await checkSignedImportAndLogin(client,repo,registration.cards);
    assert.equal((await repo.search(cids[0],'ja')).cards[0].cid,cids[0]);
    assert.equal((await repo.search('','ja','0',1)).next,cids[0]);
    for(const [q,options] of [['SignedFixture',{}],['SignedFixture',{autocomplete:true}],
      ['SIGNED-001',{autocomplete:true,field:'number',view:'number-cards'}]]){
      let after='0';
      for(const cid of cids){
        const result=await repo.search(q,'ja',after,1,options);
        assert.deepEqual(result.cards.map(card=>card.cid),[cid]);
        assert.equal(result.next,cid===cids[2]?null:cid);
        after=result.next;
      }
    }
  } finally {
    if(app)await app.close();
    await client.query('rollback');
    client.release();
  }
});

test('등록 상세·보유 목록은 App Check로 보호하고 이름 조회는 익명으로 제공한다',async()=>{
  const path='/api/v2/catalog/registration', body={cids:['990001'],includeDetails:true}, compact={...body,inventoryOnly:true};
  const checkStart=appCheckTokens.length;
  assert.equal((await request(currentApp,'/api/v2/cards/990001')).status,200);
  const cachedQueries=queryCount;
  assert.equal((await request(currentApp,'/api/v2/cards/990001',{origin:'https://invalid.example'})).status,403);
  assert.equal(queryCount,cachedQueries);
  for(const details of [body,compact]){
    for(const [appCheck,code] of [[undefined,'APPCHECK_REQUIRED'],['invalid','APPCHECK_INVALID']]){
      const before=queryCount,response=await request(currentApp,path,{body:details,appCheck,encoding:'gzip'});
      assert.equal(response.status,401); assert.equal(response.body.code,code); assert.equal(queryCount,before);
      assert.equal(response.headers['content-encoding'],undefined);
    }
  }
  for(const [options,status] of [
    [{body:{...body,cids:Array(3000).fill('990001')},appCheck:'synthetic-check'},413],
    [{body,appCheck:'synthetic-check',origin:'https://invalid.example'},403],
  ]){
    const before=queryCount,response=await request(currentApp,path,options);
    assert.equal(response.status,status); assert.equal(queryCount,before);
  }
  const response=await request(currentApp,path,{body,appCheck:'synthetic-check',encoding:'br'});
  const full=expected.get('990001:ko');
  assert.equal(response.status,200); assert.deepEqual(response.body,{success:true,cards:[full]});
  assert.equal(response.headers['content-encoding'],'br');
  const inventory=await request(currentApp,path,{body:compact,appCheck:'synthetic-check'});
  assert.equal(inventory.status,200);
  assert.deepEqual(inventory.body,{success:true,cards:[{...full,inventoryOnly:true,
    localizations:full.localizations.map(({cid,locale,name})=>({cid,locale,name})),
  }]});
  const anonymous=await request(currentApp,path,{body:{names:[full.name]}});
  assert.equal(anonymous.status,200);assert.deepEqual(anonymous.body.matches,[[full.name,full.cid]]);
  assert.deepEqual(appCheckTokens.slice(checkStart),[undefined,'invalid',undefined,'invalid','synthetic-check','synthetic-check']);
});

test('단일 상세만 팩 조인에서 중복 CID 조건을 생략하고 등록 상세와 같은 결과를 반환한다',async()=>{
  const sql=[];
  const repo=createRepository({pool:{query:(query,args)=>{
    sql.push(query);
    return pool.query(query,args);
  }}});
  const card=await repo.card('990001');
  const registration=await repo.registrationCards({cids:['990001'],includeDetails:true});
  assert.deepEqual(registration.cards,[card]);
  assert.equal(sql.length,4);
  assert.equal(sql[0],sql[2]);
  assert.match(sql[1],/from catalog\.card_printings where cid=any\(\$1::integer\[\]\)/);
  const filter=/where p\.cid=any\(\$1::integer\[\]\)(?=\s+order by p\.locale,p\.id)/;
  assert.match(sql[3],filter);
  assert.equal(sql[1],sql[3].replace(filter,''));
});

test('동시 HTTP 요청은 같은 CID·언어의 조회를 공유하며 다른 결과를 섞지 않는다',async()=>{
  for (const concurrency of [8,16,32]) {
    cardDetailTime += 30_000;
    const start=requests.length, keys=new Set();
    await Promise.all(Array.from({length:concurrency},async(_,i)=>{
      const cid=concurrency===8?'990001':cards[i%cards.length],locale=concurrency===8?'ko':locales[i%locales.length];
      const key=cid+':'+locale;
      keys.add(key);
      const response=await request(currentApp,`/api/v2/cards/${cid}?locale=${locale}`,{encoding:i%2?'gzip':'br'});
      const timing=response.headers['server-timing'];
      assert.match(timing,/catalog_(cache_hit|cache_miss|shared);dur=/);
      assert.equal(timing.includes('catalog_detail_sql;'),timing.includes('catalog_cache_miss;'));
      assert.equal(response.status,200); assert.deepEqual(response.body,{success:true,card:expected.get(key)});
    }));
    const completed=requests.slice(start);
    assert.equal(completed.length,keys.size);
    assert.deepEqual(new Set(completed.map(r=>r.cid+':'+r.locale)),keys);
    assert(completed.every(r=>r.calls===2));
  }
});

test('캐시 적중은 만료를 연장하지 않고 만료 후 수정된 카드 이름을 읽는다',async()=>{
  cardDetailTime += 30_000;
  const path='/api/v2/cards/990002?locale=ja';
  const before=queryCount, original=await request(currentApp,path);
  const name=original.body.card.name;
  assert.equal(queryCount-before,2);
  try {
    await admin.query("update catalog.card_localizations set name=$1 where cid=990002 and locale='ja'",['수정된 이름']);
    cardDetailTime += 29_999;
    const hit=await request(currentApp,path);
    assert.match(hit.headers['server-timing'],/catalog_cache_hit;dur=0\.0/);
    assert.doesNotMatch(hit.headers['server-timing'],/catalog_(base|detail_sql|shape|shared|cache_miss)/);
    assert.deepEqual(hit.body,original.body);
    assert.equal(queryCount-before,2);
    cardDetailTime++;
    assert.equal((await request(currentApp,path)).body.card.name,'수정된 이름');
    assert.equal(queryCount-before,4);
  } finally {
    await admin.query("update catalog.card_localizations set name=$1 where cid=990002 and locale='ja'",[name]);
    cardDetailTime += 30_000;
  }
});

test('임시 조회 실패 후 재시도하고 캐시 한도를 넘는 응답은 계속 제공한다',async t=>{
  let calls=0;
  const app=await fixtureServer({card:async cid=>{
    calls++;
    if(calls===1) throw Error('synthetic database outage');
    return {cid, text:cid==='1'?'x'.repeat(2*1024*1024):''};
  }});
  t.after(()=>app.close());
  assert.equal((await request(app,'/api/v2/cards/1')).status,503);
  for(let i=0;i<2;i++)assert.equal((await request(app,'/api/v2/cards/1')).body.card.text.length,2*1024*1024);
  assert.equal(calls,3);
  for(let cid=2;cid<=130;cid++)assert.equal((await request(app,`/api/v2/cards/${cid}`)).status,200);
  const filled=calls;
  assert.equal((await request(app,'/api/v2/cards/130?locale=ko')).status,200);
  assert.equal(calls,filled);
  assert.equal((await request(app,'/api/v2/cards/2')).status,200);
  assert.equal(calls,filled+1);
});
