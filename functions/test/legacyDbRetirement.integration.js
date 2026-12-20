'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),Module=require('node:module'),path=require('node:path');
const {Pool}=require('pg');
const {createCatalogReader,configuration}=require('../services/supabaseCardCatalog');
const {createCardInfoHandler}=require('../services/cardInfoApi');
const {createPublicCardReadHandler}=require('../services/publicCardReadApi');
const {createCatalogJobs}=require('../services/supabaseCatalogJobs');
const forbidden=new Proxy({}, {get(){throw Error('LEGACY_DB_ACCESS');}});
function response(){return {code:200,headers:{},set(k,v){this.headers[k]=v;return this;},status(v){this.code=v;return this;},json(value){this.body=value;return this;},send(){return this;}};}
test('카드 호환 조회는 사용자 DB 권한 없이 SQL만 읽으며 기존 API 계약과 오류를 유지한다',async()=>{
  assert.ok(process.env.TEST_ADMIN_DATABASE_URL,'격리 DB가 필요합니다.');
  const target=new URL(process.env.TEST_ADMIN_DATABASE_URL);
  assert.equal(target.hostname,'database-test');
  assert.equal(target.pathname,'/demo_synapse_transition_test');
  const admin=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL,max:1});
  await admin.query(fs.readFileSync(path.join(__dirname,'../../transition/supabase/migrations/20261107135438_catalog_compatibility_reader.sql'),'utf8'));
  await admin.query("CREATE ROLE synapse_catalog_reader_api LOGIN PASSWORD 'local_test_only' NOBYPASSRLS; GRANT synapse_catalog_reader TO synapse_catalog_reader_api");
  const url=new URL(process.env.TEST_ADMIN_DATABASE_URL);url.username='synapse_catalog_reader_api';url.password='local_test_only';
  const pool=new Pool({connectionString:url.href,max:2});
  try {
    const reader=createCatalogReader(pool);
    const [card]=await reader.readCards({cids:['4007']});
    assert.equal(card.cid,'4007');assert.equal(card.data.info.ko.name,'푸른 눈의 백룡');
    assert.deepEqual(card.data.info.ko.ciid,[2,3,4,9,14]);
    assert.equal(card.data.info.atk,3000);assert.ok(card.data.numbers.includes('QCAC-KR021'));
    assert.equal(card.data.info.ko.packs['QCAC-KR021'][0],'쿼터 센추리 아트 컬렉션');
    assert.deepEqual(card.data.info.ko.packs['QCAC-KR021'].slice(1),['울트라 레어','시크릿 레어','쿼터 센추리 시크릿 레어']);
    assert.deepEqual((await reader.readCards({cids:['4538','4007','999999']})).map(c=>c.cid),['4538','4007']);
    assert.equal((await reader.readCards({field:'names',value:'푸른 눈의 백룡'}))[0].cid,'4007');
    assert.equal((await reader.readCards({field:'numbers',value:'qcac-kr021'}))[0].cid,'4007');
    assert.deepEqual(await reader.readCards({cids:['9999999999']}),[]);
    const manifest=await reader.manifest();assert.equal(manifest.totalCards,4);assert.ok(manifest.names.includes('푸른 눈의 백룡'));
    assert.ok(manifest.numbers.includes('QCAC-KR021'));assert.deepEqual(manifest.cids['4007'].names,['푸른 눈의 백룡','青眼の白龍']);
    const hidePrinting='update catalog.printing_variants set is_active=$1 where printing_id in (select id from catalog.card_printings where number=$2)';
    try {
      await admin.query(hidePrinting,[false,'QCAC-KR021']);
      assert.deepEqual(await reader.readCards({field:'numbers',value:'QCAC-KR021'}),[]);
      assert.ok(!(await reader.manifest()).numbers.includes('QCAC-KR021'));
      const [oldCard]=await reader.readCards({cids:['4007']});
      assert.ok(!oldCard.data.numbers.includes('QCAC-KR021'));
      assert.equal(oldCard.data.info.ko.packs['QCAC-KR021'],undefined);
    } finally {
      await admin.query(hidePrinting,[true,'QCAC-KR021']);
    }
    await assert.rejects(reader.readCards({field:'users',value:'anything'}));
    await assert.rejects(reader.readCards({cids:["1);delete from app.user_subjects;--"]}));
    await assert.rejects(pool.query('SELECT * FROM app.user_profiles'),{code:'42501'});
    await assert.rejects(pool.query('DELETE FROM catalog.cards'),{code:'42501'});
    const access={authenticate:async()=>({id:'synthetic',policy:{}}),allowsPreflight:async()=>false,consume:async()=>({})};
    const handler=createCardInfoHandler({db:forbidden,access,allow:()=>true,read:async input=>{
      const cards=await reader.readCards(input.field==='cid'?{cids:[input.value]}:{field:input.field==='name'?'names':'numbers',value:input.value,limit:2});
      return cards[0]?{id:cards[0].cid,data:()=>cards[0].data}:null;
    }});
    const res=response();await handler({method:'GET',headers:{'x-api-key':'synthetic'},query:{cid:'4007',locale:'ko'}},res);
    assert.equal(res.code,200);assert.equal(res.body.cid,'4007');assert.equal(res.body.locales.ko.name,'푸른 눈의 백룡');
    const publicHandler=createPublicCardReadHandler({db:forbidden,readCards:reader.readCards,isLocal:()=>false,
      verifyAppCheck:async()=>true,setCors:()=>{}});
    const publicRes=response();await publicHandler({method:'POST',headers:{},body:{cids:['4007']}},publicRes);
    assert.equal(publicRes.code,200);assert.equal(publicRes.body.cards[0].cid,'4007');
    await admin.query(`
      insert into catalog.cards(cid,card_type) values(-998001,'Spell'),(998001,'Spell');
      insert into catalog.card_localizations(cid,locale,name) values(-998001,'ja','합성 특수 카드'),(998001,'ja','합성 구판');
      insert into catalog.artwork_sources(cid,locale,official_ciid,display_ciid)
        values(-998001,'ja',1,null),(998001,'ja',-1,null),(998001,'ja',1,2)`);
    try {
      const signed=response();
      await publicHandler({method:'POST',headers:{},body:{cids:['998001','-998001','998001']}},signed);
      assert.equal(signed.code,200);
      assert.deepEqual(signed.body.cards.map(c=>[c.cid,c.data.info.ja.ciid]),[['998001',[-1,2]],['-998001',[1]]]);
      for(const [cid,ciid] of [['-998001',[1]],['998001',[-1,2]]]){
        const responseByCid=response();
        await handler({method:'GET',headers:{'x-api-key':'synthetic'},query:{cid,locale:'ja'}},responseByCid);
        assert.equal(responseByCid.code,200);
        assert.equal(responseByCid.body.cid,cid);
        assert.deepEqual(responseByCid.body.locales.ja.ciid,ciid);
      }
    } finally {
      await admin.query(`
        delete from catalog.artwork_sources where cid in (-998001,998001);
        delete from catalog.card_localizations where cid in (-998001,998001);
        delete from catalog.cards where cid in (-998001,998001)`);
    }
  } finally {await pool.end();await admin.end();}
});

test('SQL 수집 작업은 같은 CID 중복 요청을 공유하고 실패·시간 초과를 저장 성공으로 반환하지 않는다',async()=>{
  const operation='projects/ygo-synapse/locations/asia-northeast3/operations/synthetic';
  const execution='projects/ygo-synapse/locations/asia-northeast3/jobs/ygo-supabase-crawler/executions/synthetic';
  let started=0,time=0;
  const jobs=createCatalogJobs({now:()=>time,sleep:async ms=>{time+=ms;},request:async(method,name,body)=>{
    if(method==='POST'){started++;assert.deepEqual(body.overrides.containerOverrides[0].args,['crawler/run.cjs','4007']);return {name:operation};}
    assert.equal(name,operation);return {name:operation,done:true,response:{name:execution,completionTime:'2026-11-07T00:00:00Z',succeededCount:1}};
  }});
  const values=await Promise.all([jobs.crawlCard('4007'),jobs.crawlCard('4007')]);assert.equal(started,1);assert.equal(values[0].status,'completed');
  await assert.rejects(jobs.crawlCard('4007;anything'),{code:'INVALID_CID'});
  const failed=createCatalogJobs({request:async()=>({name:operation,done:true,error:{code:13}})});
  await assert.rejects(failed.crawlCard('4007'),{code:'CATALOG_CRAWL_FAILED'});
  const pending=createCatalogJobs({now:()=>time,sleep:async ms=>{time+=ms;},request:async()=>({name:operation})});
  await assert.rejects(pending.crawlCard('4007'),{code:'CATALOG_CRAWL_PENDING'});
});

test('Supabase 관리자 화면과 호환 공지는 RTDB 런타임 없이 실행 대상을 선택한다',async()=>{
  const file=path.join(__dirname,'../services/adminPageRuntime.js');const loaded=new Module(file,module);loaded.filename=file;
  loaded.require=name=>{
    if(name==='../config/userStorage')return {resolveUserStorageConfig(){throw Error('LEGACY_DB_ACCESS');}};
    if(name==='./adminSessionRepository')return {supabaseConfig:()=>({databaseUrl:'synthetic-sql'}),validateAdminSessionEnvironment(){throw Error('LEGACY_DB_ACCESS');}};
    if(name==='../config/membershipDriveSync')return {resolveSupabaseRosterConfig:()=>({databaseUrl:'synthetic-roster'})};
    if(name==='./userWriterSelection')throw Error('LEGACY_DB_ACCESS');
    return Module.createRequire(file)(name);
  };
  loaded._compile(fs.readFileSync(file,'utf8'),file);
  let rendered=0;
  const handlers=loaded.exports.createAdminRouteHandlers({env:{ADMIN_SESSION_BACKEND:'supabase',USER_PROFILE_WRITER_MODE:'production'},
    productionDependencies:async()=>({}),createPageHandler:()=>async(_req,res)=>{rendered++;res.json({success:true});}});
  const res=response();await handlers.adminPages({method:'GET',url:'/admin'},res);
  assert.equal(res.code,200);assert.equal(rendered,1);
  const {forwardAdminRequest}=require('../services/adminActionTransport');
  for(const operation of ['manageNotice','checkAdminAccess','manageAdminRole','uploadMembershipCsv']) {
    assert.equal(await forwardAdminRequest({},response(),operation,{env:{MEMBERSHIP_DRIVE_ROSTER_BACKEND:'supabase',USER_PROFILE_WRITER_MODE:'production'},fetchImpl:()=>assert.fail('원격 우회 금지')}),false);
  }
});

test('카드 SQL 연결은 관리형 운영·전용 계정·인증서 검증 조건을 강제한다',()=>{
  const ref='a'.repeat(20),env={K_SERVICE:'synthetic',K_REVISION:'synthetic-1',SUPABASE_PROJECT_REF:ref,CARD_CATALOG_BACKEND:'supabase',
    CARD_CATALOG_SUPABASE_URL:`postgresql://synapse_catalog_reader_api:synthetic@db.${ref}.supabase.co/postgres?sslmode=verify-full`};
  assert.ok(configuration(env).databaseUrl);
  for(const change of [{K_SERVICE:''},{GOOGLE_APPLICATION_CREDENTIALS:'unexpected'},{FIRESTORE_EMULATOR_HOST:'fake:1234'},
    {CARD_CATALOG_SUPABASE_URL:env.CARD_CATALOG_SUPABASE_URL.replace('verify-full','require')},
    {CARD_CATALOG_SUPABASE_URL:env.CARD_CATALOG_SUPABASE_URL.replace('synapse_catalog_reader_api','postgres')}])assert.throws(()=>configuration({...env,...change}));
});

test('SQL 보정 작업은 한국어 번호만 고치고 충돌 시 보존하며 누락된 일러스트 정보만 수집한다',async()=>{
  const {repairNumbers,repairIllustrations}=require('../../transition/api/crawler/maintenance.cjs');
  const pool=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL,max:2});
  try{
    await pool.query("insert into catalog.packs(pid,locale,name) values ('78809000','ko','시험 팩'),('78809000','ja','시험 팩')");
    await pool.query("insert into catalog.pack_cards(pid,locale,cid) values ('78809000','ko',4007),('78809000','ja',4007)");
    await pool.query("insert into catalog.card_printings(cid,pid,locale,number,number_status) values (4007,'78809000','ko','DP15-JP000','known'),(4007,'78809000','ja','DP15-JP000','known')");
    assert.equal((await repairNumbers(pool)).updated,1);
    const rows=(await pool.query("select locale,number from catalog.card_printings where pid='78809000' order by locale")).rows;
    assert.deepEqual(rows,[{locale:'ja',number:'DP15-JP000'},{locale:'ko',number:'DP15-KR000'}]);
    assert.equal((await repairNumbers(pool)).updated,0);
    await pool.query("insert into catalog.card_printings(cid,pid,locale,number,number_status) values (4007,'78809000','ko','DP15-JP001','known'),(4007,'78809000','ko','DP15-KR001','known')");
    const before=(await pool.query("select id::text,number from catalog.card_printings order by id")).rows;
    await assert.rejects(repairNumbers(pool),{code:'23505'});
    assert.deepEqual((await pool.query("select id::text,number from catalog.card_printings order by id")).rows,before);
    const collected=[];
    const result=await repairIllustrations(pool,{collect:async(cid,{languages})=>{collected.push({cid,languages});return {cid,languages};},
      writeSnapshot:async(db,snapshot)=>{for(const locale of snapshot.languages)await db.query('insert into catalog.artwork_sources(cid,locale,official_ciid) values($1,$2,1)',[snapshot.cid,locale]);}});
    assert.equal(result.remaining,0);assert.ok(result.repaired>0);assert.ok(collected.every(row=>row.cid!==4007));
    assert.equal((await pool.query('select count(*)::int n from catalog.card_localizations l where not exists(select 1 from catalog.artwork_sources a where a.cid=l.cid and a.locale=l.locale)')).rows[0].n,0);
  }finally{await pool.end();}
});
