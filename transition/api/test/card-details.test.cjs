'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { readFileSync } = require('node:fs');
const { AsyncLocalStorage } = require('node:async_hooks');
const { performance } = require('node:perf_hooks');
const { gunzipSync, brotliDecompressSync } = require('node:zlib');
const { Pool } = require('pg');
const { createRepository } = require('../repository.cjs');
const { createServer } = require('../server.cjs');
const referenceCard = require('./fixtures/card-details-reference.cjs');
const locales = ['ko','ja','ae','cn','en','de','fr','it','es','pt'];
const cards = ['990001','990002','990003','14742'];
const expected = new Map(), trace = new AsyncLocalStorage(), requests = [];
const referenceQueries = new Map();
let pool, admin, repository, legacy, currentApp, legacyApp;
let queryCount = 0;
let cardDetailTime = 0;

async function measure(work) {
  const state = { calls: 0 }, start = performance.now();
  const value = await trace.run(state, work);
  return { value, calls: state.calls, ms: performance.now() - start };
}
async function fixtureServer(repo) {
  const app = createServer({ config: { mode:'firebase', webRoot:'/missing' },
    database: { close:async()=>{} }, repository:repo,
    cardDetailNow: () => cardDetailTime,
    authentication: { verifyAppCheck:async token => {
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
        resolve({ status:res.statusCode, body:JSON.parse(decoded), headers:res.headers, bytes:wire.length,
          serverMs:Number(/api;dur=([\d.]+)/.exec(res.headers['server-timing'])[1]) });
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
  repository=createRepository(database); legacy=referenceCard(database);
  for(const cid of cards)for(const locale of locales){
    const result=await measure(()=>legacy(cid,locale)),key=cid+':'+locale;
    // 기존 조회는 언어 목록에 ORDER BY가 없었으므로 그 배열만 명시된 locale 순서로 비교한다.
    result.value.localizations.sort((a,b)=>a.locale<b.locale?-1:a.locale>b.locale?1:0);
    expected.set(key,result.value); referenceQueries.set(key,result.calls);
  }
  const trackedCard=async(cid,locale)=>{
    const result=await measure(()=>repository.card(cid,locale));
    requests.push({cid,locale,calls:result.calls}); return result.value;
  };
  currentApp=await fixtureServer({...repository,card:trackedCard});
  legacyApp=await fixtureServer({...repository,card:legacy});
});
after(async()=>{
  if(currentApp)await currentApp.close(); if(legacyApp)await legacyApp.close();
  if(pool)await pool.end();
  if(admin){
    try { await admin.query(readFileSync(__dirname+'/fixtures/card-details-cleanup.sql','utf8')); }
    finally { await admin.end(); }
  }
});

test('전체10개 언어에서 기존 필드·식별자·배열 순서·언어 대체와 빈 상세를 보존한다',async t=>{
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
  t.diagnostic(JSON.stringify({referenceResponses:comparisons,queriesBefore:6,queriesAfter:2}));
});

test('없는 CID는 전체10개 언어에서404이며 잘못된 CID·언어는 DB 조회 없이 거부한다',async()=>{
  for(const locale of locales){
    for(const read of [legacy,repository.card]){
      let state;
      await assert.rejects(trace.run(state={calls:0},()=>read('990099',locale)),{message:'NOT_FOUND',status:404});
      assert.equal(state.calls,1);
    }
    const response=await request(currentApp,'/api/v2/cards/990099?locale='+locale);
    assert.equal(response.status,404); assert.equal(response.body.code,'NOT_FOUND');
  }
  for(const cid of ['0','-1','0990001','2147483648','invalid']){
    let state;
    await assert.rejects(trace.run(state={calls:0},()=>repository.card(cid,'ko')),{message:'INVALID_QUERY'});
    assert.equal(state.calls,0);
  }
  const invalid=await request(currentApp,'/api/v2/cards/990001?locale=xx');
  assert.equal(invalid.status,400); assert.equal(invalid.body.code,'INVALID_QUERY');
  const before=queryCount;
  assert.equal((await request(currentApp,'/api/v2/cards/990099?locale=ko')).status,404);
  assert.equal(queryCount-before,1);
});

test('HTTP 상세의 gzip·Brotli·identity 응답이 기존 전체 응답과 같다',async()=>{
  for(const encoding of ['identity','gzip','br'])for(const locale of locales){
    const response=await request(currentApp,'/api/v2/cards/990001?locale='+locale,{encoding});
    assert.equal(response.status,200); assert.deepEqual(response.body,{success:true,card:expected.get('990001:'+locale)});
    assert.equal(response.headers['content-encoding'],encoding==='identity' ? undefined:encoding);
    assert.equal(response.headers['cache-control'],'no-store');
  }
});

test('App Check 누락·위조·본문 초과·비허용 출처는 DB 조회 전에 차단하고 유효 상세 묶음은 유지한다',async()=>{
  const path='/api/v2/catalog/registration', body={cids:['990001'],includeDetails:true};
  assert.equal((await request(currentApp,'/api/v2/cards/990001')).status,200);
  const cachedQueries=queryCount;
  assert.equal((await request(currentApp,'/api/v2/cards/990001',{origin:'https://invalid.example'})).status,403);
  assert.equal(queryCount,cachedQueries);
  for(const [appCheck,code] of [[undefined,'APPCHECK_REQUIRED'],['invalid','APPCHECK_INVALID']]){
    const before=queryCount,response=await request(currentApp,path,{body,appCheck,encoding:'gzip'});
    assert.equal(response.status,401); assert.equal(response.body.code,code); assert.equal(queryCount,before);
  }
  for(const [options,status] of [
    [{body:{...body,cids:Array(3000).fill('990001')},appCheck:'synthetic-check'},413],
    [{body,appCheck:'synthetic-check',origin:'https://invalid.example'},403],
  ]){
    const before=queryCount,response=await request(currentApp,path,options);
    assert.equal(response.status,status); assert.equal(queryCount,before);
  }
  const response=await request(currentApp,path,{body,appCheck:'synthetic-check',encoding:'br'});
  assert.equal(response.status,200); assert.deepEqual(response.body,{success:true,cards:[expected.get('990001:ko')]});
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
    assert.deepEqual((await request(currentApp,path)).body,original.body);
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

test('동일 합성 DB에서 변경 전후 HTTP 서버 처리와 응답 크기를 교차 측정한다',async t=>{
  const rows=[];
  for(const cid of ['990001','990002']){
    for(const app of [legacyApp,currentApp])await request(app,`/api/v2/cards/${cid}?locale=ko`);
    for(let round=0;round<9;round++)for(const mode of round%2?['after','before']:['before','after']){
      cardDetailTime += 30_000;
      const app=mode==='before'?legacyApp:currentApp,start=performance.now();
      const response=await request(app,`/api/v2/cards/${cid}?locale=ko`);
      // 구형 쿼리의 비보장 언어 순서만 최초 기준값과 같은 방식으로 정규화한다.
      // 현행 응답은 정렬하지 않고 명시된 순서까지 그대로 검증한다.
      if(mode==='before')response.body.card.localizations.sort((a,b)=>a.locale<b.locale?-1:a.locale>b.locale?1:0);
      assert.equal(response.status,200); assert.deepEqual(response.body.card,expected.get(cid+':ko'));
      rows.push({cid,mode,serverMs:response.serverMs,totalMs:+(performance.now()-start).toFixed(2),bytes:response.bytes});
    }
  }
  const median=values=>values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
  const summary=[];
  for(const cid of ['990001','990002'])for(const mode of ['before','after']){
    const group=rows.filter(r=>r.cid===cid&&r.mode===mode);
    assert.equal(new Set(group.map(r=>r.bytes)).size,1);
    summary.push({cid,mode,samples:group.length,medianServerMs:median(group.map(r=>r.serverMs)),medianTotalMs:median(group.map(r=>r.totalMs)),bytes:group[0].bytes});
  }
  t.diagnostic(JSON.stringify({benchmark:'isolated Docker synthetic DB; no injected latency; warmed; interleaved; identity',summary,rows}));
});
