'use strict';
const{test,before,after}=require('node:test'),assert=require('node:assert/strict'),{randomUUID,createHash}=require('node:crypto'),{Pool}=require('pg'),http=require('node:http'),{gunzipSync}=require('node:zlib'),{performance}=require('node:perf_hooks');
const{createDatabase}=require('../db.cjs'),{createRepository}=require('../repository.cjs'),{createServer}=require('../server.cjs'),model=require('../../../public/backend/inventory-state.js');
let admin,db,repo,app,member;let businessQueries=0;const users=new Map(),locales=model.locales;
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
 admin=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});db=createDatabase(process.env.DATABASE_URL);repo=createRepository({pool:{query:(...args)=>{businessQueries++;return db.pool.query(...args);}},withUser:(uid,action,options)=>db.withUser(uid,client=>action({query:(...args)=>{businessQueries++;return client.query(...args);}}),options),withUserRead:(uid,queries,action,options)=>{businessQueries+=queries.length;return db.withUserRead(uid,queries,(client,results)=>action({query:(...args)=>{businessQueries++;return client.query(...args);}},results),options);}});await db.ready();
 await admin.query(`create index if not exists card_printings_cid_lookup on catalog.card_printings(cid);
 insert into catalog.cards(cid,card_type,properties,lv,attribute,race,atk,def) select cid,'Monster',array['Normal'],4,'LIGHT','Dragon',1000,1000 from generate_series(910001,911000) cid;
 insert into catalog.card_localizations(cid,locale,name,card_text) select cid,l,'읽기 합성 '||cid||' '||l,repeat('상세 본문 ',20) from generate_series(910001,911000) cid cross join unnest(array['ko','ja','ae','cn','en','de','fr','it','es','pt']) l;
 insert into catalog.packs(pid,locale,name,reported_card_count) select 'login-view-'||n,'ko','합성 표시 팩 '||n,1000 from generate_series(1,8) n;
 insert into catalog.pack_cards(pid,locale,cid,position) select 'login-view-'||n,'ko',cid,cid-910000 from generate_series(910001,911000) cid cross join generate_series(1,8) n;
 insert into catalog.card_printings(cid,pid,locale,number,number_status) select cid,'login-view-'||n,'ko',case when n in(1,2) then 'DUP-'||cid when n=3 then 'SHARED' when n in(4,5) then null else 'VIEW-'||cid||'-'||n end,case when n=4 then 'not_assigned' when n=5 then 'unverified' else 'known' end from generate_series(910001,911000) cid cross join generate_series(1,8) n;
 insert into catalog.rarities(display_code,sort_order) values('LOGIN-VIEW-A',201),('LOGIN-VIEW-B',202),('LOGIN-VIEW-C',203);
 insert into catalog.rarity_labels(rarity_id,locale,label,display_code,is_preferred) select id,l,display_code||'-'||l,display_code,true from catalog.rarities cross join unnest(array['ko','ja','ae','cn','en','de','fr','it','es','pt']) l where display_code like 'LOGIN-VIEW-%';
 insert into catalog.artworks(cid) select cid from generate_series(910001,911000) cid cross join generate_series(1,2) n;
 insert into catalog.artwork_sources(cid,locale,official_ciid,artwork_id,image_ciid,image_variant) select c.cid,s.locale,s.ciid,case when s.g=1 then a.first when s.g=2 then a.last else null end,s.ciid,'base' from generate_series(910001,911000)c(cid) cross join (values('ko',1,1),('ja',9,1),('ko',9,2),('ko',3,3),('ja',3,3))s(locale,ciid,g) cross join lateral(select min(id)first,max(id)last from catalog.artworks where cid=c.cid)a;
 insert into catalog.printing_variants(printing_id,rarity_id,artwork_source_id,is_active) select p.id,r.id,s.id,true from catalog.card_printings p join catalog.artwork_sources s on s.cid=p.cid and s.locale=p.locale join catalog.rarities r on r.display_code=case s.official_ciid when 1 then 'LOGIN-VIEW-A' when 9 then 'LOGIN-VIEW-B' else 'LOGIN-VIEW-C' end where p.cid between 910001 and 911000;
 `);
 for(const count of [0,1,64,100,1000]){
  const uid='demo-'+randomUUID().replaceAll('-','');users.set(count,uid);
  await admin.query("insert into app.user_subjects(user_id)values($1);",[uid]);
  await admin.query("insert into app.user_profiles(user_id,nickname,registration_completed)values($1,'합성 회원',true)",[uid]);
  if(count)await admin.query("insert into app.user_preferences(user_id,theme,is_detail_mode,hide_membership_verify)values($1,'dark',true,false)",[uid]);
  await admin.query("insert into app.inventory_heads(user_id,state,revision,generation,next_location_number)values($1,'active',7,4,2)",[uid]);
  await admin.query("insert into app.storage_locations(user_id,name,position,location_number)values($1,'빈 위치',2,2),($1,'합성 위치',1,1)",[uid]);
  await admin.query(`insert into app.inventory_items(user_id,variant_id,location_id,quantity) select $1,v.id,s.id,((p.cid%3)+1) from catalog.card_printings p join catalog.printing_variants v on v.printing_id=p.id join catalog.artwork_sources a on a.id=v.artwork_source_id join app.storage_locations s on s.user_id=$1 and s.name='합성 위치' where p.cid between 910001 and $2 and p.pid='login-view-'||(case when p.cid%9=0 then 3 when p.cid%11=0 then 4 when p.cid%13=0 then 5 else 1 end) and a.official_ciid=case when p.cid%7=0 then 3 else 9 end`,[uid,910000+count]);
 }
 await admin.query("update catalog.printing_variants v set is_active=false from catalog.artwork_sources s where s.id=v.artwork_source_id and s.cid between 910001 and 911000 and s.official_ciid=3");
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
 await admin.query(`delete from catalog.printing_variants where printing_id in(select id from catalog.card_printings where cid between 910001 and 911000);delete from catalog.card_printings where cid between 910001 and 911000;delete from catalog.artwork_sources where cid between 910001 and 911000;delete from catalog.artworks where cid between 910001 and 911000;delete from catalog.card_localizations where cid between 910001 and 911000;delete from catalog.pack_cards where cid between 910001 and 911000;delete from catalog.cards where cid between 910001 and 911000;delete from catalog.packs where pid like 'login-view-%';delete from catalog.rarity_labels where rarity_id in(select id from catalog.rarities where display_code like 'LOGIN-VIEW-%');delete from catalog.rarities where display_code like 'LOGIN-VIEW-%';drop role if exists login_view_member_test;`);await admin.end();}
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
 assert.equal((await db.withUser(uid,c=>c.query('select id from app.inventory_items where user_id=$1',[users.get(1000)]),{readOnly:true})).rows.length,0);
});
test('같은 합성 DB와 실제 압축 HTTP에서 기존 전체 결과를 보존하고 요청·크기·시간을 교차 비교한다',async t=>{
 const records=[];
 async function load(count,mode){const uid=users.get(count),queriesBefore=businessQueries,start=performance.now(),r=await request(uid,'registration?includeUserData=true&inventoryLocale=ko&'+(mode==='after'?'initialView=inventory-v1':'includeInventoryCatalog=true&inventoryCatalogEncoding=rows-v1'));assert.equal(r.status,200);let requests=1,wireBytes=r.wireBytes,decodedBytes=r.decodedBytes,rows;
 if(mode==='after'){const view=r.body.initialView;rows=displayRows(view,model.projectedCards(model.validate(view,uid)),'ko');}
 else{const data=r.body.initialData,seed=data.inventoryCatalog,encoded=seed.rows;const decode=row=>!Array.isArray(row)?row:row[0]===-1?row.slice(1).map(decode):Object.fromEntries(encoded.schemas[row[0]].map((key,i)=>[key,decode(row[i+1])]));const groups=encoded?decode(encoded.data):seed.groups,cards=groups.flatMap(g=>g.cards.map(c=>({...c,rarities:g.rarities}))),ids=[...new Set(data.items.map(i=>i.cid).filter(Boolean))].slice(100),pending=[];
 for(let off=0;off<ids.length;off+=100){const group=[];for(let i=0;i<4&&off+i*25<ids.length;i++)group.push({index:i,cids:ids.slice(off+i*25,off+(i+1)*25)});pending.push(group);}
 let next=0;await Promise.all(Array.from({length:Math.min(2,pending.length)},async()=>{while(next<pending.length){const groups=pending[next++],value=await request(uid,'catalog/inventory-batches',{body:{groups,wireFormat:'shared-rarities-v1'}});assert.equal(value.status,200);requests++;wireBytes+=value.wireBytes;decodedBytes+=value.decodedBytes;cards.push(...value.body.groups.flatMap(g=>g.cards.map(c=>({...c,rarities:g.rarities}))));}}));rows=displayRows(data,cards,'ko');}
 return{mode,count,businessQueries:businessQueries-queriesBefore,ms:performance.now()-start,requests,wireBytes,decodedBytes,hash:hash(rows)};}
 for(const count of [0,1,64,100,1000]){await load(count,'before');await load(count,'after');for(let round=0;round<5;round++){const pair=[];for(const mode of round%2?['after','before']:['before','after']){const row=await load(count,mode);records.push({...row,round});pair.push(row);}assert.equal(pair[0].hash,pair[1].hash);assert.equal(pair.find(r=>r.mode==='after').requests,1);}}
 const summary=[];for(const count of [0,1,64,100,1000])for(const mode of ['before','after']){const rows=records.filter(r=>r.count===count&&r.mode===mode),times=rows.map(r=>r.ms).sort((a,b)=>a-b);summary.push({count,mode,medianMs:times[2],requests:rows[0].requests,businessQueries:rows[0].businessQueries,wireBytes:rows[0].wireBytes,decodedBytes:rows[0].decodedBytes});}
 t.diagnostic(JSON.stringify({method:'isolated Docker synthetic1000 cards,8printings/3variants,10names; actual gzip HTTP; 1warmup+5interleaved pairs; fake Firebase identity/AppCheck verification, no production speed claim',summary,equal:true}));
});
