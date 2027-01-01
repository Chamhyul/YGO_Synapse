'use strict';
const{test,before,after}=require('node:test'),assert=require('node:assert/strict'),{randomUUID,createHash}=require('node:crypto'),{Pool}=require('pg'),http=require('node:http'),{gunzipSync}=require('node:zlib');
const{createDatabase}=require('../db.cjs'),{createRepository}=require('../repository.cjs'),{createServer}=require('../server.cjs'),model=require('../../../public/backend/inventory-state.js');
let admin,db,repo,app,member;let businessQueries=0;const users=new Map(),locales=model.locales;
const comparedAccountSizes=[0,64,125];
const firstCardCid=910001,lastCardCid=firstCardCid+comparedAccountSizes.at(-1)-1;
const plain=x=>JSON.parse(JSON.stringify(x)),hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function displayRows(data,cards,locale){
 const counts=new Map(),byCid=new Map(cards.map(c=>[c.cid,c]));
 for(const card of cards)for(const p of card.projectionOnly?card.numberUsage:card.printings)if(p.number)counts.set(p.number,(counts.get(p.number)||0)+(card.projectionOnly?Number(p.count):1));
 const slots=card=>{const result=new Map(),used=new Set();for(const art of card.artworks){const p=art.sources.find(s=>s.locale===locale);if(p&&!used.has(p.ciid)){result.set(art.id,p.ciid);used.add(p.ciid);}}for(const art of card.artworks)if(!result.has(art.id)){const preferred=art.sources.find(s=>s.locale==='ja')?.ciid||art.sources[0]?.ciid;let n=preferred&&!used.has(preferred)?preferred:1;while(used.has(n))n++;result.set(art.id,n);used.add(n);}return result;};
 const artSlots=new Map(cards.map(card=>[card.cid,slots(card)]));
 return data.items.map(item=>{const card=byCid.get(item.cid),p=card?.printings.find(p=>p.id===item.printingId),raw=item.importDetails;
  const number=p?(p.number&&counts.get(p.number)===1?p.number:`${p.number||'번호 없음'} (${p.packName} · ${p.locale})`):item.number||'미확인 수록';
  return[raw?.name||item.name,raw?.number||number,raw?.rarity||item.rarityId||item.rarity,Number(item.quantity),item.locationName,raw?.illustration||(item.artworkId?String(artSlots.get(item.cid)?.get(item.artworkId)||1):'미확정'),item.cid||'',item.id,item.printingId,item.variantId,item.locationId];});
}
async function legacyCards(data,locale){const ids=[...new Set(data.items.map(i=>i.cid).filter(Boolean))],cards=[];for(let off=0;off<ids.length;off+=25)cards.push(...(await repo.registrationCards({locale,cids:ids.slice(off,off+25),includeDetails:true,inventoryOnly:true})).cards);return cards;}
before(async()=>{
 for(const key of ['DATABASE_URL','TEST_ADMIN_DATABASE_URL']){const u=new URL(process.env[key]);assert.equal(u.hostname,'database-test');assert.equal(u.pathname,'/demo_synapse_transition_test');}
 admin=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});db=createDatabase(process.env.DATABASE_URL);repo=createRepository({hasLoginVariants:db.hasLoginVariants,pool:{query:(...args)=>{businessQueries++;return db.pool.query(...args);}},withUser:(uid,action,options)=>db.withUser(uid,client=>action({query:(...args)=>{businessQueries++;return client.query(...args);}}),options),withUserRead:(uid,queries,action,options)=>{businessQueries+=queries.length;return db.withUserRead(uid,queries,(client,results)=>action({query:(...args)=>{businessQueries++;return client.query(...args);}},results),options);}});await db.ready();
 await admin.query(`create index if not exists card_printings_cid_lookup on catalog.card_printings(cid);
 insert into catalog.cards(cid,card_type,properties,lv,attribute,race,atk,def) select cid,'Monster',array['Normal'],4,'LIGHT','Dragon',1000,1000 from generate_series(${firstCardCid},${lastCardCid}) cid;
 insert into catalog.card_localizations(cid,locale,name,card_text) select cid,l,'읽기 합성 '||cid||' '||l,repeat('상세 본문 ',20) from generate_series(${firstCardCid},${lastCardCid}) cid cross join unnest(array['ko','ja','ae','cn','en','de','fr','it','es','pt']) l;
 insert into catalog.packs(pid,locale,name,reported_card_count) select 'login-view-'||n,'ko','합성 표시 팩 '||n,${comparedAccountSizes.at(-1)} from generate_series(1,8) n;
 insert into catalog.pack_cards(pid,locale,cid,position) select 'login-view-'||n,'ko',cid,cid-${firstCardCid}+1 from generate_series(${firstCardCid},${lastCardCid}) cid cross join generate_series(1,8) n;
 insert into catalog.card_printings(cid,pid,locale,number,number_status) select cid,'login-view-'||n,'ko',case when n in(1,2) then 'DUP-'||cid when n=3 then 'SHARED' when n in(4,5) then null else 'VIEW-'||cid||'-'||n end,case when n=4 then 'not_assigned' when n=5 then 'unverified' else 'known' end from generate_series(${firstCardCid},${lastCardCid}) cid cross join generate_series(1,8) n;
 insert into catalog.rarities(display_code,sort_order) values('LOGIN-VIEW-A',201),('LOGIN-VIEW-B',202),('LOGIN-VIEW-C',203);
 insert into catalog.rarity_labels(rarity_id,locale,label,display_code,is_preferred) select id,l,display_code||'-'||l,display_code,true from catalog.rarities cross join unnest(array['ko','ja','ae','cn','en','de','fr','it','es','pt']) l where display_code like 'LOGIN-VIEW-%';
 insert into catalog.artworks(cid) select cid from generate_series(${firstCardCid},${lastCardCid}) cid cross join generate_series(1,2) n;
 insert into catalog.artwork_sources(cid,locale,official_ciid,artwork_id,image_ciid,image_variant) select c.cid,s.locale,s.ciid,case when s.g=1 then a.first when s.g=2 then a.last else null end,s.ciid,'base' from generate_series(${firstCardCid},${lastCardCid})c(cid) cross join (values('ko',1,1),('ja',9,1),('ko',9,2),('ko',3,3),('ja',3,3))s(locale,ciid,g) cross join lateral(select min(id)first,max(id)last from catalog.artworks where cid=c.cid)a;
 insert into catalog.printing_variants(printing_id,rarity_id,artwork_source_id,is_active) select p.id,r.id,s.id,true from catalog.card_printings p join catalog.artwork_sources s on s.cid=p.cid and s.locale=p.locale join catalog.rarities r on r.display_code=case s.official_ciid when 1 then 'LOGIN-VIEW-A' when 9 then 'LOGIN-VIEW-B' else 'LOGIN-VIEW-C' end where p.cid between ${firstCardCid} and ${lastCardCid};
 `);
 for(const count of [1,...comparedAccountSizes]){
  const uid='demo-'+randomUUID().replaceAll('-','');users.set(count,uid);
  await admin.query("insert into app.user_subjects(user_id)values($1);",[uid]);
  await admin.query("insert into app.user_profiles(user_id,nickname,registration_completed)values($1,'합성 회원',true)",[uid]);
  if(count)await admin.query("insert into app.user_preferences(user_id,theme,is_detail_mode,hide_membership_verify)values($1,'dark',true,false)",[uid]);
  await admin.query("insert into app.inventory_heads(user_id,state,revision,generation,next_location_number)values($1,'active',7,4,2)",[uid]);
  await admin.query("insert into app.storage_locations(user_id,name,position,location_number)values($1,'빈 위치',2,2),($1,'합성 위치',1,1)",[uid]);
  await admin.query(`insert into app.inventory_items(user_id,variant_id,location_id,quantity) select $1,v.id,s.id,((p.cid%3)+1) from catalog.card_printings p join catalog.printing_variants v on v.printing_id=p.id join catalog.artwork_sources a on a.id=v.artwork_source_id join app.storage_locations s on s.user_id=$1 and s.name='합성 위치' where p.cid between $2 and $3 and p.pid='login-view-'||(case when p.cid%9=0 then 3 when p.cid%11=0 then 4 when p.cid%13=0 then 5 else 1 end) and a.official_ciid=case when p.cid%7=0 then 3 else 9 end`,[uid,firstCardCid,firstCardCid+count-1]);
 }
 await admin.query("update catalog.printing_variants v set is_active=false from catalog.artwork_sources s where s.id=v.artwork_source_id and s.cid between $1 and $2 and s.official_ciid=3",[firstCardCid,lastCardCid]);
 await admin.query("insert into app.inventory_items(user_id,location_id,quantity,import_key,unresolved_details) select $1,id,2,repeat('b',64),'{\"name\":\"미확정 원문\",\"number\":\"원문 번호\",\"rarity\":\"원문 레어도\",\"illustration\":\"다른 그림\"}'::jsonb from app.storage_locations where user_id=$1 and name='합성 위치'",[users.get(64)]);
 await admin.query("update app.inventory_items set import_key=repeat('a',64),import_details='{\"name\":\"가져온 이름\",\"number\":\"보존 번호\",\"rarity\":\"보존 레어도\",\"illustration\":\"보존 그림\"}'::jsonb where id=(select id from app.inventory_items where user_id=$1 and variant_id is not null order by id limit 1)",[users.get(64)]);
 await admin.query('analyze catalog.cards;analyze catalog.card_localizations;analyze catalog.card_printings;analyze catalog.printing_variants;analyze catalog.artwork_sources;analyze app.inventory_items;analyze app.inventory_heads;analyze app.storage_locations;analyze app.user_subjects;analyze app.user_profiles');
 await admin.query("create role login_view_member_test login password 'local_test_only' in role synapse_membership_writer");const memberUrl=new URL(process.env.DATABASE_URL);memberUrl.username='login_view_member_test';member=createDatabase(memberUrl.href,2);
 app=createServer({config:{mode:'firebase',webRoot:require('node:path').join(__dirname,'../../../public')},database:{...db,close:async()=>{}},repository:repo,
 authentication:{verify:async h=>{const token=h?.slice(7);if(![...users.values()].includes(token))throw Object.assign(Error('UNAUTHORIZED'),{status:401});return token;},verifyAppCheck:async token=>{if(token!=='proof')throw Object.assign(Error('APPCHECK_REQUIRED'),{status:401});},currentAccount:async uid=>({uid,customClaims:{}})},membershipWriter:{database:member}});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
});
after(async()=>{
 await app?.close();await Promise.all([db?.close(),member?.close()]);if(admin){
 for(const uid of users.values()){for(const table of ['inventory_items','storage_locations','user_preferences','inventory_heads','user_profiles','user_subjects'])await admin.query('delete from app.'+table+' where user_id=$1',[uid]);}
 await admin.query(`delete from catalog.printing_variants where printing_id in(select id from catalog.card_printings where cid between ${firstCardCid} and ${lastCardCid});delete from catalog.card_printings where cid between ${firstCardCid} and ${lastCardCid};delete from catalog.artwork_sources where cid between ${firstCardCid} and ${lastCardCid};delete from catalog.artworks where cid between ${firstCardCid} and ${lastCardCid};delete from catalog.card_localizations where cid between ${firstCardCid} and ${lastCardCid};delete from catalog.pack_cards where cid between ${firstCardCid} and ${lastCardCid};delete from catalog.cards where cid between ${firstCardCid} and ${lastCardCid};delete from catalog.packs where pid like 'login-view-%';delete from catalog.rarity_labels where rarity_id in(select id from catalog.rarities where display_code like 'LOGIN-VIEW-%');delete from catalog.rarities where display_code like 'LOGIN-VIEW-%';drop role if exists login_view_member_test;`);await admin.end();}
});
const {refreshLoginCards}=require('../crawler/automatic-run.cjs');
const {projectLogin}=require('../login-view.cjs');
async function refreshAsCrawler(){
 const client=await admin.connect();
 try{
  await client.query('set role synapse_transition_crawler');
  return await refreshLoginCards(client);
 }finally{await client.query('reset role');client.release();}
}
test('자동 갱신은 보유 여부와 무관하게 변경된 공개 카드만 처리하고 로그인은 보유분만 반환한다',async()=>{
 const uid=users.get(64);
 const live=async locale=>{
  const data=await repo.bootstrap(uid);
  return db.withUser(uid,c=>projectLogin(c,data,locale),{readOnly:true});
 };
 assert.ok(await refreshAsCrawler()>=125);
 assert.equal(await refreshAsCrawler(),0);
 for(const locale of locales){
  const expected=await live(locale),before=businessQueries,view=await repo.loginView(uid,locale);
  assert.equal(businessQueries-before,3);
  assert.equal(view.catalog.cards.length,64);
  assert.equal(hash(view),hash(expected));
 }
 await assert.rejects(db.pool.query('select catalog.refresh_login_cards_v1()'),{code:'42501'});
 await assert.rejects(db.pool.query('update catalog.login_cards_v1 set payload=null'),{code:'42501'});
 const original=await live('ko');
 try{
  await admin.query("update catalog.card_localizations set name='수정된 이름' where cid=$1 and locale='ko'",[firstCardCid]);
  const start=businessQueries,view=await repo.loginView(uid,'ko');
  assert.equal(businessQueries-start,4);
  assert.notEqual(hash(view),hash(original));
  assert.equal(hash(view),hash(await live('ko')));
  assert.equal(await refreshAsCrawler(),1);
  assert.equal(hash(await repo.loginView(uid,'ko')),hash(view));
 }finally{
  await admin.query("update catalog.card_localizations set name='읽기 합성 '||cid||' ko' where cid=$1 and locale='ko'",[firstCardCid]);
  await refreshAsCrawler();
 }
});
test('크롤러 쓰기 중에는 갱신을 건너뛰고 커밋 뒤 다시 준비한다',async()=>{
 const c=await admin.connect();
 try{
  await c.query('begin');
  await c.query('set local role synapse_transition_crawler');
  await c.query("update catalog.card_localizations set name='동시 수정' where cid=$1 and locale='ko'",[firstCardCid]);
  assert.equal(await refreshAsCrawler(),0);
  assert.notEqual((await repo.loginView(users.get(64),'ko')).catalog.cards[0][1],'동시 수정');
  await c.query('commit');
  assert.equal(await refreshAsCrawler(),1);
  assert.equal((await repo.loginView(users.get(64),'ko')).catalog.cards[0][1],'동시 수정');
 }finally{
  await c.query('rollback');
  c.release();
  await admin.query("update catalog.card_localizations set name='읽기 합성 '||cid||' ko' where cid=$1 and locale='ko'",[firstCardCid]);
  await refreshAsCrawler();
 }
});
test('새 카드와 번호·이미지·발매 상태 변경 및 실패 후 재시도',async()=>{
 const c=await admin.connect();
 try{
  await c.query('begin');
  const count=async()=> (await c.query('select catalog.refresh_login_cards_v1() n')).rows[0].n;
  await c.query("insert into catalog.cards(cid,card_type) values(-94991,'Trap'),(1000771,'Spell')");
  await c.query("insert into catalog.card_localizations(cid,locale,name) values(-94991,'ko','새 카드'),(1000771,'en','New')");
  await c.query('savepoint failed_build');
  assert.equal(await count(),2);
  await c.query('rollback to failed_build');
  assert.equal(await count(),2);
  const check=async(fallback=false)=>{
   const data={items:[{cid:'-94991'},{cid:'1000771'}, {cid:String(firstCardCid)}]};
   const phases=[],timing=(name,work)=>{phases.push(name);return work();};
   const direct=await projectLogin(c,data,'ko',{timing});
   assert.deepEqual(phases,['db_catalog_sql','db_catalog_live']);
   phases.length=0;
   const cache=await projectLogin(c,data,'ko',{loginCache:true,timing});
   assert.deepEqual(phases,['db_catalog_sql','db_catalog_cache',...(fallback?['db_catalog_fallback']:[])]);
   assert.deepEqual(cache,direct);
  };
  await check();
  for(const sql of [
   "update catalog.cards set atk=2000 where cid=$1",
   "update catalog.card_printings set number='REVISED' where cid=$1 and pid='login-view-1'",
   "update catalog.artwork_sources set display_ciid=91 where cid=$1 and official_ciid=1",
   "update catalog.printing_variants set is_active=false where artwork_source_id in (select id from catalog.artwork_sources where cid=$1)",
   "delete from catalog.card_localizations where cid=$1"
  ]){
   await c.query(sql,[firstCardCid]);
   await check(true);
   assert.equal(await count(),1);
   await check();
  }
  await c.query('delete from catalog.card_localizations where cid=-94991');
  await c.query('delete from catalog.cards where cid=-94991');
  assert.equal((await c.query('select from catalog.login_cards_v1 where cid=-94991')).rowCount,0);
 }finally{await c.query('rollback');c.release();}
});
test('10언어·중복/미확정/번호없는 수록·비활성 보유의 표시와 ID·수량·순서는 기존 전체 카드 조회와 같다',async()=>{
 const uid=users.get(64),data=await repo.bootstrap(uid);
 for(const locale of locales){const before=await legacyCards(data,locale),view=plain(await repo.loginView(uid,locale)),after=model.projectedCards(model.validate(view,uid));
 for(const key of ['profile','hasProfile','generation','inventoryState','locations','items','summary'])assert.deepEqual(view[key],plain(data[key]),key);assert.deepEqual(displayRows(view,after,locale),displayRows(data,before,locale));assert.deepEqual(view.preferences,data.preferences||{});assert.deepEqual(view.locations,plain(data.locations));assert.equal(view.profile.userId,uid);assert.equal(view.items.length,65);assert(after.every(c=>c.projectionOnly));assert(after.flatMap(c=>c.printings).length<before.flatMap(c=>c.printings).length);}
});
test('대표 이름은 요청 언어·기존 언어 정렬 대체·빈 문자열·이름 없음 규칙을 보존한다',async()=>{
 const uid=users.get(1),data=await repo.bootstrap(uid),cid=data.items.find(item=>item.cid).cid;
 const saved=(await admin.query('select locale,name,card_text,pendulum_text from catalog.card_localizations where cid=$1 order by locale',[cid])).rows;
 try{
  await admin.query("delete from catalog.card_localizations where cid=$1 and locale='ja'",[cid]);
  await admin.query("update catalog.card_localizations set name='' where cid=$1 and locale='en'",[cid]);
  for(const locale of locales){
   const view=plain(await repo.loginView(uid,locale)),column=model.columns.cards.indexOf('name');
   const expected=(await admin.query(`select coalesce(l.name,(select name from catalog.card_localizations where cid=$1 order by locale limit 1)) as name
    from catalog.cards c left join catalog.card_localizations l on l.cid=c.cid and l.locale=$2 where c.cid=$1`,[cid,locale])).rows[0].name;
   assert.equal(view.catalog.cards.find(row=>row[0]===cid)[column],expected,locale);model.validate(view,uid);
  }
  await admin.query('delete from catalog.card_localizations where cid=$1',[cid]);
  const view=plain(await repo.loginView(uid,'ko'));assert.equal(view.catalog.cards.find(row=>row[0]===cid)[model.columns.cards.indexOf('name')],null);model.validate(view,uid);
 }finally{
  await admin.query('delete from catalog.card_localizations where cid=$1',[cid]);
  for(const row of saved)await admin.query('insert into catalog.card_localizations(cid,locale,name,card_text,pendulum_text)values($1,$2,$3,$4,$5)',[cid,row.locale,row.name,row.card_text,row.pendulum_text]);
 }
});
test('프로필 부재·빈 목록·삭제·미생성·미가입을 조회로 바꾸거나 새로 만들지 않는다',async()=>{
 const uid=users.get(0);await admin.query('delete from app.user_profiles where user_id=$1',[uid]);let value=await repo.loginView(uid);assert.equal(value.hasProfile,false);assert.equal(value.profile.createdAt,null);assert.equal(value.inventoryState,'active');model.validate(plain(value),uid);
 await admin.query("insert into app.user_profiles(user_id,nickname,registration_completed)values($1,'합성 회원',true)",[uid]);await admin.query("update app.inventory_heads set state='deleted',generation=5 where user_id=$1",[uid]);value=await repo.loginView(uid);assert.equal(value.inventoryState,'deleted');assert.equal(value.generation,'5');assert.equal(value.itemCount,0);model.validate(plain(value),uid);
 await admin.query('delete from app.storage_locations where user_id=$1',[uid]);await admin.query('delete from app.inventory_heads where user_id=$1',[uid]);value=await repo.loginView(uid);assert.equal(value.inventoryState,'missing');assert.equal(value.generation,'0');model.validate(plain(value),uid);
 await admin.query('delete from app.user_profiles where user_id=$1',[uid]);await assert.rejects(repo.loginView(uid),{message:'REGISTRATION_REQUIRED'});
 await admin.query("insert into app.user_profiles(user_id,nickname,registration_completed)values($1,'합성 회원',true)",[uid]);await admin.query("insert into app.inventory_heads(user_id,state,revision,generation)values($1,'active',7,4)",[uid]);
});
function request(uid,path,{body,proof='proof'}={}){return new Promise((resolve,reject)=>{const blob=body===undefined?null:Buffer.from(JSON.stringify(body)),req=http.request({host:'127.0.0.1',port:app.server.address().port,path:'/api/v2/'+path,method:blob?'POST':'GET',headers:{Authorization:'Bearer '+uid,'X-Firebase-AppCheck':proof,'Accept-Encoding':'gzip',...(blob?{'Content-Type':'application/json','Content-Length':blob.length}:{})}},res=>{const chunks=[];res.on('data',x=>chunks.push(x));res.on('end',()=>{const wire=Buffer.concat(chunks),raw=res.headers['content-encoding']==='gzip'?gunzipSync(wire):wire;resolve({status:res.statusCode,body:JSON.parse(raw),wireBytes:wire.length,decodedBytes:raw.length});});});req.on('error',reject);req.end(blob);});}
test('새 HTTP 경로도 App Check·인증·입력을 검증하고 서버 UID만 사용한다',async()=>{
 const uid=users.get(1);assert.equal((await request(uid,'registration?includeUserData=true&initialView=inventory-v1',{proof:'bad'})).status,401);
 assert.equal((await request('foreign','registration?includeUserData=true&initialView=inventory-v1')).status,401);
 assert.equal((await request(uid,'registration?initialView=inventory-v1')).status,400);
 assert.equal((await request(uid,'registration?includeUserData=true&initialView=unknown')).status,400);
 const value=await request(uid,'registration?includeUserData=true&initialView=inventory-v1&uid=foreign');assert.equal(value.status,200);assert.equal(value.body.initialView.profile.userId,uid);assert(!Object.hasOwn(value.body,'initialData'));assert(!JSON.stringify(value.body).includes('provider_account_id'));
 assert.equal((await db.withUser(uid,c=>c.query('select id from app.inventory_items where user_id=$1',[users.get(64)]),{readOnly:true})).rows.length,0);
});
test('보유 수량별 압축 HTTP의 표시 결과가 같고 초기 뷰는 HTTP 요청 한 번으로 반환한다',async t=>{
 const records=[];
 async function load(count,mode){const uid=users.get(count),queriesBefore=businessQueries,r=await request(uid,'registration?includeUserData=true&inventoryLocale=ko&'+(mode==='after'?'initialView=inventory-v1':'includeInventoryCatalog=true&inventoryCatalogEncoding=rows-v1'));assert.equal(r.status,200);let requests=1,wireBytes=r.wireBytes,decodedBytes=r.decodedBytes,rows;
 if(mode==='after'){const view=r.body.initialView;rows=displayRows(view,model.projectedCards(model.validate(view,uid)),'ko');}
 else{const data=r.body.initialData,seed=data.inventoryCatalog,encoded=seed.rows;const decode=row=>!Array.isArray(row)?row:row[0]===-1?row.slice(1).map(decode):Object.fromEntries(encoded.schemas[row[0]].map((key,i)=>[key,decode(row[i+1])]));const groups=encoded?decode(encoded.data):seed.groups,cards=groups.flatMap(g=>g.cards.map(c=>({...c,rarities:g.rarities}))),ids=[...new Set(data.items.map(i=>i.cid).filter(Boolean))].slice(100),pending=[];
 for(let off=0;off<ids.length;off+=100){const group=[];for(let i=0;i<4&&off+i*25<ids.length;i++)group.push({index:i,cids:ids.slice(off+i*25,off+(i+1)*25)});pending.push(group);}
 let next=0;await Promise.all(Array.from({length:Math.min(2,pending.length)},async()=>{while(next<pending.length){const groups=pending[next++],value=await request(uid,'catalog/inventory-batches',{body:{groups,wireFormat:'shared-rarities-v1'}});assert.equal(value.status,200);requests++;wireBytes+=value.wireBytes;decodedBytes+=value.decodedBytes;cards.push(...value.body.groups.flatMap(g=>g.cards.map(c=>({...c,rarities:g.rarities}))));}}));rows=displayRows(data,cards,'ko');}
 return{mode,count,businessQueries:businessQueries-queriesBefore,requests,wireBytes,decodedBytes,hash:hash(rows)};}
 for(const count of comparedAccountSizes){
   const before=await load(count,'before');
   const after=await load(count,'after');
   assert.equal(after.hash,before.hash);
   assert.equal(before.requests,count>100?2:1);
   assert.equal(after.requests,1);
   if(count)assert(after.wireBytes<after.decodedBytes);
   records.push(before,after);
 }
 t.diagnostic(JSON.stringify(records.map(({hash,...response})=>response)));
});
test('수록 팩은 즉시 원본을 반영하고 카드·레어도 갱신 중에만 전체 원본을 읽는다',async()=>{
 const data=await repo.bootstrap(users.get(64)),c=await admin.connect();
 const sample=data.items.find(i=>i.printingId);
 for(const table of ['login_rarities_v1','login_pending_v1']){
  await assert.rejects(db.pool.query('delete from catalog.'+table+' where false'),{code:'42501'});
 }
 await assert.rejects(db.pool.query('select catalog.refresh_login_details_v1()'),{code:'42501'});
 const check=async fallback=>{
  const phases=[],timing=(key,work)=>{phases.push(key);return work();};
  const direct=await projectLogin(c,data,'ko');
  const cached=await projectLogin(c,data,'ko',{loginCache:true,detailCache:true,timing});
  assert.equal(hash(cached),hash(direct));
  assert.equal(phases.includes('db_catalog_fallback'),fallback);
 };
 try{
  await refreshAsCrawler();
  await c.query('begin');
  await check(false);
  for(const [sql,id,kind='rarity'] of [
   ['update catalog.packs set name=name||1, reported_card_count=91 where (pid,locale) in (select pid,locale from catalog.card_printings where id=$1)',sample.printingId,'pack'],
   ["update catalog.rarity_labels set label=label||' 변경',display_code=null where rarity_id=$1 and locale='ko'",sample.rarityId],
   ['update catalog.rarities set sort_order=sort_order+3 where id=$1',sample.rarityId],
   ["delete from catalog.rarity_labels where rarity_id=$1 and locale='ja'",sample.rarityId],
   ["update catalog.card_printings set number='UPDATED',number_status='known' where id=$1",sample.printingId,'number']
  ]){
   assert.equal((await c.query(sql,[id])).rowCount,1);
   assert.equal((await c.query("select count(*)::int n from catalog.login_pending_v1 where kind='pack'")).rows[0].n,0);
   await check(kind!=='pack');
   await c.query('select catalog.refresh_login_cards_v1()');
   await c.query('savepoint pending');
   await c.query('select catalog.refresh_login_details_v1()');
   await check(false);
   await c.query('rollback to pending');
   await check(kind==='rarity');
   await c.query('select catalog.refresh_login_details_v1()');
   await check(false);
  }
  assert.equal((await c.query("select to_regclass('catalog.login_printings_v1') as cache")).rows[0].cache,null);
 }finally{await c.query('rollback');c.release();}
});
test('팩 변경은 대기 키 없이 커밋 직후 원본에서 보이고 미커밋 값은 노출되지 않는다',async()=>{
 const c=await admin.connect(),uid=users.get(64);
 await refreshAsCrawler();
 const {printingId}= (await repo.bootstrap(uid)).items.find(i=>i.printingId);
 const packName=async()=> (await repo.loginView(uid)).catalog.printings.find(row=>row[1]===printingId)[6];
 const before=await packName();
 const change="update catalog.packs set name=$1 where (pid,locale) in (select pid,locale from catalog.card_printings where id=$2)";
 try{
  await admin.query(change,['처음 변경',printingId]);
  await c.query('begin');
  await c.query(change,['연속 변경',printingId]);
  await refreshAsCrawler();
  assert.equal(await packName(),'처음 변경');
  await c.query('commit');
  assert.equal(await packName(),'연속 변경');
  await refreshAsCrawler();
  const queries=businessQueries;
  assert.equal(await packName(),'연속 변경');
  assert.equal(businessQueries-queries,3);
 }finally{
  await c.query('rollback');c.release();
  await admin.query(change,[before,printingId]);await refreshAsCrawler();
 }
});
for(const table of ['login_rarities_v1','login_pending_v1'])
test('캐시 읽기 권한이 없어도 수록 정보는 원본으로 반환한다: '+table,async()=>{
 const uid=users.get(64),expected=await repo.loginView(uid),c=await admin.connect();
 try{
  await c.query('begin');
  await c.query('revoke select on catalog.'+table+' from synapse_transition_api');
  await c.query('set local role synapse_transition_api');
  await c.query("select set_config('synapse.uid',$1,true)",[uid]);
  const legacy=createRepository({withUserRead:async(id,queries,action)=>{
   const results=[];
   for(const query of queries)results.push(await c.query(query,[id]));
   assert.equal(results[0].rows[0].detailCache,false);
   return action(c,results);
  }});
  assert.equal(hash(await legacy.loginView(uid)),hash(expected));
 }finally{await c.query('rollback');c.release();}
});
test('수록 캐시 복구·재생성 및 재삭제는 레어도 대기 키와 로그인 응답을 보존한다',async()=>{
 const {readFileSync}=require('node:fs');
 const restore=readFileSync('/app/login-cache/restore.sql','utf8');
 const remove=readFileSync('/app/login-cache/remove.sql','utf8');
 const uid=users.get(64),sample=(await repo.bootstrap(uid)).items.find(i=>i.printingId);
 const client=await admin.connect(),blocker=await admin.connect();
 const migrate=async sql=>{
  try{await client.query(sql);}catch(error){await client.query('rollback');throw error;}
 };
 const pending=async()=> (await client.query('select distinct kind from catalog.login_pending_v1 order by kind')).rows.map(r=>r.kind);
 const restored=async()=> (await client.query("select to_regclass('catalog.login_printings_v1') is not null as present")).rows[0].present;
 try{
  await refreshAsCrawler();
  const expected=hash(await repo.loginView(uid));
  assert.equal(await restored(),false);
  await migrate(restore);
  assert.deepEqual(await pending(),['pack']);
  await refreshAsCrawler();
  assert.deepEqual(await pending(),[]);
  const diff=await db.pool.query(`with live as (
   select p.id,json_build_array(p.cid::text,p.id::text,p.pid,p.locale,p.number,p.number_status,pk.name,pk.reported_card_count) payload
   from catalog.card_printings p join catalog.packs pk using(pid,locale))
   select 1 from live full join catalog.login_printings_v1 c using(id)
   where live.payload::text is distinct from c.payload::text limit 1`);
  assert.equal(diff.rowCount,0);
  await assert.rejects(db.pool.query('delete from catalog.login_printings_v1 where false'),{code:'42501'});
  assert.equal(hash(await repo.loginView(uid)),expected);
  await client.query('update catalog.card_printings set number_status=number_status where id=$1',[sample.printingId]);
  await client.query('update catalog.rarities set sort_order=sort_order where id=$1',[sample.rarityId]);
  assert.deepEqual(await pending(),['pack','rarity']);

  // 원본 조회가 진행 중인 경우와 삭제 직전 의존성이 발견된 경우를 각각 재현한다.
  await blocker.query('begin; select id from catalog.card_printings limit 1');
  await assert.rejects(migrate(remove),{code:'55P03'});
  await blocker.query('rollback');
  await client.query('create temp view login_dependency as select id from catalog.login_printings_v1');
  await assert.rejects(migrate(remove),{code:'2BP01'});
  await client.query('drop view pg_temp.login_dependency');
  assert.equal(await restored(),true);
  assert.deepEqual(await pending(),['pack','rarity']);
  await migrate(remove);
  assert.equal(await restored(),false);
  assert.deepEqual(await pending(),['rarity']);
  assert.equal(hash(await repo.loginView(uid)),expected);
  await blocker.query("begin; select key from catalog.login_pending_v1 where kind='rarity' for update");
  await refreshAsCrawler();
  assert.deepEqual(await pending(),['rarity']);
  await blocker.query('commit');
  await refreshAsCrawler();
  assert.deepEqual(await pending(),[]);
  const start=businessQueries;
  assert.equal(hash(await repo.loginView(uid)),expected);
  assert.equal(businessQueries-start,3);
 }finally{
  await blocker.query('rollback');blocker.release();
  try{if(await restored())await migrate(remove);}finally{client.release();}
 }
});
