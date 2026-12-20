'use strict';
const { test, before, after }=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const { createHash, randomUUID }=require('node:crypto');
const { Pool }=require('pg');
const { createServer }=require('../server.cjs');
const { configuration }=require('../config.cjs');
const { createAuthentication }=require('../auth.cjs');
const { createDatabase }=require('../db.cjs');
const { createRepository }=require('../repository.cjs');
const { rankSuggestions }=require('../../../public/card-name-autocomplete.js');
const Hangul=require('../../../public/vendor/ui/1c892e8a26f8b37e51cd118e4cc61d864de6e4fc1f1df5d3386bdfe5277a0b7f.js');
const { accountView }=require('../account.cjs');
const { parseMyCardRows } = require('../../../functions/services/migrationService.js');
const { digestImport } = require('../inventory-import.cjs');
const { createDeckSource } = require('../registration-sources.cjs');
let app,base,admin,a,b,authentication,loadSheet,onReservation,onImportStart,writer;
async function request(route,{method='GET',body,token,headers={}}={}){
  if(token)headers.Authorization=`Bearer ${token}`;
  if(body!==undefined)headers['Content-Type']='application/json';
  const response=await fetch(base+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
  return {status:response.status,body:await response.json()};
}
const command=(session,body)=>request('/api/v2/inventory/commands',{method:'POST',token:session.token,body:{requestId:randomUUID(),...body}});
before(async()=>{
  const url=new URL(process.env.TEST_ADMIN_DATABASE_URL);
  assert.equal(url.hostname,'database-test');assert.equal(url.pathname,'/demo_synapse_transition_test');
  admin=new Pool({connectionString:url.href});
  // 같은 임시 DB에서 재실행해도 앞 회차의 비활성화 검사가 다음 회차에 남지 않도록 한다.
  await admin.query('update catalog.printing_variants set is_active=true');
  const config=configuration();
  authentication=createAuthentication(config);
  // 격리 DB의 운영 역할로 실제 HTTP 요청까지 검증한다.
  const inventoryUrl=new URL(url);
  inventoryUrl.username='synapse_transition_prod';
  const database=createDatabase(inventoryUrl.href,config.poolMax,inventoryUrl.username);
  const repository=createRepository(database);
  const reserve=repository.reserveImport;
  repository.reserveImport=async (...args)=>{
    const result=await reserve(...args);
    onReservation?.(args[0]);
    return result;
  };
  const importInventory=repository.importInventory;
  repository.importInventory=(...args)=>{
    const work=importInventory(...args);
    onImportStart?.(args[0]);
    return work;
  };
  const deckSource=createDeckSource(async(url,options)=>{
    assert.equal(options.redirect,'error');
    const path=new URL(url).pathname;
    const html=path.endsWith('/deck_search.action')
      ? '<div class="t_row deck_type_l" href="/yugiohdb/member_deck.action?dno=1"><div class="dack_set flex_1"><div class="text_set"><span class="name">합성 덱</span></div><div class="date icon"><span>2026</span></div></div></div>'
      : '<div id="deck_image"><a target="_blank"><img title="푸른 눈의 백룡"></a><a target="_blank"><img title="푸른 눈의 백룡"></a></div>';
    return new Response(html);
  });
  const classifyPhoto=async (body,headers)=>{
    assert.equal(headers['x-firebase-appcheck'],'synthetic-only');
    return {success:true,regions:body.images.map((_,regionIndex)=>({regionIndex,matches:[{cid:'4007',ciid:3,cardName:'푸른 눈의 백룡'}]}))};
  };
  await admin.query("do $$ begin if not exists(select from pg_roles where rolname='synapse_account_integration') then create role synapse_account_integration login password 'local_test_only' in role synapse_membership_writer; end if; end $$");
  const writerUrl=new URL(url);writerUrl.username='synapse_account_integration';writer=createDatabase(writerUrl.href);
  app=createServer({config,authentication,database,repository,deckSource,classifyPhoto,readSheet:id=>loadSheet(id),membershipWriter:{database:writer,providers:{}}});await app.database.ready();
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${app.server.address().port}`;
  a=(await request('/api/v2/demo/session',{method:'POST',body:{}})).body;
  b=(await request('/api/v2/demo/session',{method:'POST',body:{}})).body;
  assert.ok(a.token);assert.ok(b.token);
});
after(async()=>{if(app)await app.close();if(writer)await writer.close();if(admin)await admin.end();});
test('위치 변경 권한은 운영 역할의 이름·유형·위치 ID와 기존 수량 열로 제한된다',async()=>{
  const {rows}=await admin.query(`
    select r.rolname, array_agg(c.relname || '.' || a.attname order by c.relname,a.attname) as columns
    from pg_roles r cross join pg_class c join pg_attribute a on a.attrelid=c.oid
    where r.rolname in ('synapse_transition_api','synapse_transition_prod')
      and c.oid in ('app.storage_locations'::regclass,'app.inventory_items'::regclass)
      and a.attnum>0 and not a.attisdropped
      and has_column_privilege(r.oid,c.oid,a.attnum,'UPDATE')
    group by r.rolname`);
  assert.deepEqual(Object.fromEntries(rows.map(row=>[row.rolname,row.columns])),{
    synapse_transition_api:['inventory_items.quantity'],
    synapse_transition_prod:['inventory_items.location_id','inventory_items.quantity',
      'storage_locations.is_deck','storage_locations.name']
  });
});
test('멤버십 조회는 로그인 UID의 상태만 읽고 회수 이후 새 상태를 반환한다',async()=>{
  const route='/api/v2/membership';
  assert.equal((await request(route)).status,401);
  const status=async(session,url=route)=>{
    const result=await request(url,{token:session.token});
    assert.equal(result.status,200);
    return result.body.membership;
  };
  const expected=row=>accountView({customClaims:{}},row,{demo:true}).membership;
  const unknown=expected();
  assert.deepEqual(await status(a),unknown);
  await admin.query("insert into app.user_memberships(user_id,provider,status,level_name,provider_account_id) values($1,'youtube','active','합성 유튜브 멤버십','UC' || repeat('A',22))",[a.profile.userId]);
  try{
    const active=expected({provider:'youtube',status:'active',level_name:'합성 유튜브 멤버십',provider_account_id:'UC'+'A'.repeat(22)});
    assert.deepEqual(await status(a),active);
    assert.deepEqual(await status(b,route+'?uid='+a.profile.userId),unknown);
    await app.database.withUser(b.profile.userId,async client=>{
      const result=await client.query('select user_id from app.user_memberships where user_id=$1',[a.profile.userId]);
      assert.equal(result.rowCount,0);
    },{readOnly:true});
    await assert.rejects(app.database.withUser(a.profile.userId,client=>
      client.query("update app.user_memberships set status='none' where user_id=$1",[a.profile.userId])),{code:'42501'});
    await admin.query("update app.user_memberships set status='none',level_name=null where user_id=$1",[a.profile.userId]);
    assert.deepEqual(await status(a),expected({provider:'youtube',status:'none',level_name:null,provider_account_id:'UC'+'A'.repeat(22)}));
  }finally{
    await admin.query('delete from app.user_memberships where user_id=$1',[a.profile.userId]);
  }
});
test('등록 카탈로그는 유일한 이름을 묶어 해석하고 사진 후보의 이름만 반환한다',async()=>{
  const lookup=body=>request('/api/v2/catalog/registration',{method:'POST',body});
  const exact='푸른 눈의 백룡';
  const deck=await lookup({locale:'ko',names:[exact,exact,'푸른 눈의']});
  assert.equal(deck.status,200);
  assert.deepEqual(deck.body.matches,[[exact,'4007']]);
  assert.deepEqual(deck.body.cards,[(await request('/api/v2/cards/4007?locale=ko')).body.card]);
  const photo=await lookup({locale:'ko',cids:['4007','4007','2147483647']});
  assert.equal(photo.status,200);
  assert.deepEqual(photo.body.cards.map(card=>card.cid),['4007']);
  assert.equal(photo.body.cards[0].name,exact);
  assert.ok(photo.body.cards[0].localizations.some(row=>row.locale==='ja'));
  assert.deepEqual(Object.keys(photo.body.cards[0]).sort(),['cid','localizations','name']);
  const full=await lookup({locale:'ko',cids:['4007','4007'],includeDetails:true});
  assert.equal(full.status,200);
  assert.deepEqual(full.body.cards,[(await request('/api/v2/cards/4007?locale=ko')).body.card]);
  for(const body of [{cids:Array(26).fill('4007'),includeDetails:true},{cids:['4007'],includeDetails:false},{names:[exact],includeDetails:true},{cids:['4007'],includeDetails:true,unexpected:true}]) {
    assert.equal((await lookup(body)).status,400);
  }
  for (const body of [{names:[exact],cids:['4007']},{cids:['2147483648']},{names:Array(26).fill(exact)},{cids:['4007'],locale:'invalid'}]) {
    assert.equal((await lookup(body)).status,400);
  }
  await admin.query("insert into catalog.cards(cid,card_type) values(2147483647,'Monster')");
  try {
    await admin.query("insert into catalog.card_localizations(cid,locale,name) values(2147483647,'ko',$1)",[exact]);
    assert.deepEqual((await lookup({names:[exact]})).body,{success:true,cards:[],matches:[]});
  } finally {
    await admin.query('delete from catalog.card_localizations where cid=2147483647; delete from catalog.cards where cid=2147483647');
  }
});
test('full preload is account-scoped and returns a consistent revision',async()=>{
  const r=await request('/api/v2/bootstrap',{token:a.token});assert.equal(r.status,200);
  assert.equal(r.body.summary.quantity,'2');assert.equal(r.body.items.length,1);assert.equal(r.body.profile.revision,'0');
  assert.notEqual(a.items[0].id,b.items[0].id);assert.notEqual(a.locations[0].id,b.locations[0].id);
  assert.equal((await request('/api/v2/bootstrap')).status,401);
});

test('통합 가입 확인은 같은 UID의 bootstrap 응답과 프로필 없음·빈/삭제 인벤토리·미가입을 보존한다',async()=>{
 const path='/api/v2/registration?includeUserData=true';
 const combined=await request(path+'&uid='+b.profile.userId,{token:a.token});
 assert.equal(combined.status,200);assert.equal(combined.body.registered,true);
 assert.deepEqual(combined.body.initialData,(await request('/api/v2/bootstrap',{token:a.token})).body);
 assert.equal(combined.body.initialData.profile.userId,a.profile.userId);
 assert.equal((await request(path)).status,401);
 const session=authentication.createDemoSession();
 let result=await request(path,{token:session.token});
 assert.equal(result.body.registered,false);assert(!Object.hasOwn(result.body,'initialData'));
 assert.equal((await admin.query('select 1 from app.user_subjects where user_id=$1',[session.uid])).rowCount,0);
 await admin.query('insert into app.user_subjects(user_id) values($1)',[session.uid]);
 await admin.query("insert into app.inventory_heads(user_id,state,revision) values($1,'active',7)",[session.uid]);
 result=await request(path,{token:session.token});
 assert.equal(result.body.registered,true);assert.equal(result.body.initialData.hasProfile,false);
 assert.equal(result.body.initialData.profile.createdAt,null);assert.equal(result.body.initialData.inventoryState,'active');
 assert.deepEqual(result.body.initialData.items,[]);
 assert.deepEqual(result.body.initialData,(await request('/api/v2/bootstrap',{token:session.token})).body);
 await admin.query("update app.inventory_heads set state='deleted',revision=8,generation=1 where user_id=$1",[session.uid]);
 result=await request(path,{token:session.token});
 assert.equal(result.body.registered,false);assert(!Object.hasOwn(result.body,'initialData'));
 await admin.query("insert into app.user_profiles(user_id,nickname,registration_completed) values($1,'합성 프로필',true)",[session.uid]);
 result=await request(path,{token:session.token});
 assert.equal(result.body.registered,true);assert.equal(result.body.initialData.hasProfile,true);
 assert.equal(result.body.initialData.inventoryState,'deleted');assert.deepEqual(result.body.initialData.items,[]);
 assert.deepEqual(result.body.initialData,(await request('/api/v2/bootstrap',{token:session.token})).body);
 assert.equal((await admin.query('select 1 from app.user_consents where user_id=$1',[session.uid])).rowCount,0);
});

test('가입과 빈 인벤토리, 삭제된 인벤토리의 상태를 구분한다', async () => {
  const session = authentication.createDemoSession();
  const path = '/api/v2/registration';
  const initial = await request(path, { token: session.token });
  assert.equal(initial.body.registered, false);
  assert.equal((await request(path)).status, 401);
  assert.equal((await admin.query('select 1 from app.user_subjects where user_id=$1', [session.uid])).rowCount, 0);
  await admin.query('insert into app.user_subjects(user_id) values($1)', [session.uid]);
  await admin.query("insert into app.inventory_heads(user_id,state,revision) values($1,'active',4)", [session.uid]);
  assert.equal((await request(path, { token: session.token })).body.registered, true);
  const bootstrap = await request('/api/v2/bootstrap', { token: session.token });
  assert.equal(bootstrap.status, 200);
  assert.deepEqual(bootstrap.body.profile, { userId: session.uid, nickname: null, createdAt: null, revision: '4' });
  assert.deepEqual(bootstrap.body.items, []);
  const body = { agreements: { terms: true, privacy: true }, consentVersions: initial.body.consentVersions };
  assert.equal((await request(path, { method: 'POST', token: session.token, body })).body.registered, true);
  assert.equal((await admin.query('select 1 from app.user_profiles where user_id=$1', [session.uid])).rowCount, 0);
  assert.equal((await admin.query('select 1 from app.user_consents where user_id=$1', [session.uid])).rowCount, 0);
  await admin.query("update app.inventory_heads set state='deleted',revision=5,generation=1,next_location_number=8 where user_id=$1", [session.uid]);
  assert.equal((await request(path, { token: session.token })).body.registered, false);
  assert.equal((await request('/api/v2/bootstrap', { token: session.token })).status, 403);
  const stale = await request(path, { method: 'POST', token: session.token, body: { ...body, consentVersions: { terms: 'old' } } });
  assert.equal(stale.body.code, 'CONSENT_VERSION_CHANGED');
  const both = await Promise.all([1, 2].map(() => request(path, { method: 'POST', token: session.token, body })));
  assert.ok(both.every(value => value.body.registered === true));
  const { rows } = await admin.query('select document_type,accepted_at from app.user_consents where user_id=$1 order by document_type', [session.uid]);
  assert.deepEqual(rows.map(row => row.document_type), ['privacy', 'terms']);
  assert.ok(rows.every(row => row.accepted_at));
  const location = await request('/api/v2/locations', { method: 'POST', token: session.token, body: { name: '다시 만든 위치' } });
  assert.equal(location.status, 201);
  const { rows: [recreated] } = await admin.query(`
    select h.state,h.generation,h.revision,s.location_number
    from app.inventory_heads h join app.storage_locations s using (user_id) where h.user_id=$1`, [session.uid]);
  assert.deepEqual(recreated, { state: 'active', generation: '1', revision: '6', location_number: '8' });
});

test('운영 가져오기 영수증은 기존 키로 조회하고 보관 이력 확인 전에는 부재를 확정하지 않는다', async () => {
  const requestId = '1'.repeat(32);
  const fingerprint = 'a'.repeat(64);
  const uid = a.profile.userId;
  const operationId = createHash('sha256').update(JSON.stringify(['inventory-import-v1', uid, requestId])).digest('hex').slice(0, 32);
  const result = { success: true, importedCount: 1, importedQty: 10, importedItems: [] };
  const query = '/api/v2/migrateFromData?' + new URLSearchParams({ importRequestId: requestId, importFingerprint: fingerprint });
  const saved = await request('/api/v2/bootstrap', { token: a.token });
  await admin.query('update app.import_receipt_coverage set verified=false where singleton');
  try {
    assert.equal((await request(query, { token: a.token })).body.code, 'IMPORT_RETRY_UNAVAILABLE');
    assert.equal((await request('/api/v2/migrateFromData?importRequestId=bad', { token: a.token })).body.code, 'IMPORT_REQUEST_INVALID');
    await admin.query(`
      insert into app.inventory_import_receipts(user_id,operation_id,fingerprint,status,result)
      values($1,$2,$3,'completed',$4)`, [uid,operationId,fingerprint,result]);
    assert.equal((await request(query)).status, 401);
    assert.deepEqual((await request(query, { token: a.token })).body, { success: true, importRequest: { status: 'completed' }, result });
    assert.equal((await request(query.replace(fingerprint, 'b'.repeat(64)), { token: a.token })).body.code, 'IMPORT_REQUEST_CONFLICT');
    assert.equal((await request(query, { token: b.token })).body.code, 'IMPORT_RETRY_UNAVAILABLE');
    for (const source of ['file','sheet']) {
      const action=source==='file'?'migrateFromData':'migrateFromSheet';
      const payload=source==='file'?{data:[{name:'합성 카드',no:'TEST-001',qty:2}]}:{spreadsheetId:sheetId,fingerprint};
      const missing=await post(a,action,payload);
      assert.equal(missing.status,400);
      assert.equal(missing.body.code,'IMPORT_REQUEST_INVALID');
      const tracked=await postImport(a,source,{...payload,importRequestId:'a'.repeat(32)});
      assert.equal(tracked.status,503);
      assert.equal(tracked.body.code,'IMPORT_RETRY_UNAVAILABLE');
    }
    await assert.rejects(app.database.withUser(uid, client =>
      client.query('update app.import_receipt_coverage set verified=true')), { code: '42501' });
    await assert.rejects(app.database.withUser(uid, client =>
      client.query("delete from app.inventory_import_receipts where status='completed'")), { code: '42501' });
    for (const status of ['pending', 'cancelled']) {
      await admin.query('update app.inventory_import_receipts set status=$3,result=null where user_id=$1 and operation_id=$2',
        [uid,operationId,status]);
      assert.deepEqual((await request(query.replace('migrateFromData', 'migrateFromSheet'), { token: a.token })).body,
        { success: true, importRequest: { status } });
    }
    await admin.query('update app.import_receipt_coverage set verified=true where singleton');
    assert.deepEqual((await request(query, { token: b.token })).body, { success: true, importRequest: { status: 'missing', generation:'0' } });
    assert.deepEqual(await request('/api/v2/bootstrap', { token: a.token }), saved);
  } finally {
    await admin.query('delete from app.inventory_import_receipts where user_id=$1 and operation_id=$2', [uid,operationId]);
    await admin.query('update app.import_receipt_coverage set verified=false where singleton');
  }
});
const demo = async () => (await request('/api/v2/demo/session', {method:'POST',body:{}})).body;
const post = (session, action, body) => request('/api/v2/'+action, {method:'POST',token:session.token,body});
const clear = (session,requestId=randomUUID()) => post(session,'clearUserData',{requestId});
const bootstrap = async session => (await request('/api/v2/bootstrap', {token:session.token})).body;

test('위치 삭제는 같은 변형의 가져오기 행과 일반 행을 함께 지우고 재시도를 중복 적용하지 않는다', async () => {
  const session = await demo();
  const initial = await bootstrap(session);
  const original = initial.items[0];
  const location = initial.locations.find(entry => entry.id === original.locationId);
  const other = initial.locations.find(entry => entry.id !== location.id);
  await admin.query(`
    insert into app.inventory_items(user_id,variant_id,location_id,quantity,import_key,import_details)
    values($1,$2,$3,3,$4,$5)`,
  [initial.profile.userId,original.variantId,location.id,'a'.repeat(64),{name:original.name,number:original.number}]);
  const remove = {requestId:randomUUID(),locationId:location.id,generation:initial.generation,revision:initial.profile.revision};
  assert.equal((await request('/api/v2/locations/delete',{method:'POST',body:remove})).status,401);
  const foreign = await post(session,'locations/delete',{...remove, locationId:b.locations[0].id});
  assert.equal(foreign.status,404);
  assert.equal(foreign.body.code,'LOCATION_NOT_FOUND');
  assert.equal((await command(session,{action:'add',variantId:original.variantId,locationId:other.id,quantity:1})).status,200);
  const stale = await post(session,'locations/delete',remove);
  assert.equal(stale.status,409);
  assert.equal(stale.body.code,'INVENTORY_REVISION_CHANGED');
  const beforeDelete = await bootstrap(session);
  assert.equal(beforeDelete.items.filter(item => item.locationId === location.id).length,2);
  const confirmed = {...remove,revision:beforeDelete.profile.revision};
  const results = await Promise.all([post(session,'locations/delete',confirmed),post(session,'locations/delete',confirmed)]);
  assert.ok(results.every(result => result.status === 200));
  assert.equal(results.filter(result => result.body.replayed === true).length,1);
  assert.equal(results[0].body.revision,String(BigInt(confirmed.revision)+1n));
  const afterDelete = await bootstrap(session);
  assert.deepEqual(afterDelete.locations,[other]);
  assert.deepEqual(afterDelete.items,beforeDelete.items.filter(item => item.locationId !== location.id));
  assert.equal(afterDelete.generation,initial.generation);
  const recreated = await post(session,'locations',{name:location.name});
  assert.equal(recreated.status,201);
  assert.notEqual(recreated.body.location.id,location.id);
  assert.equal((await post(session,'locations/delete',confirmed)).body.replayed,true);
  assert.ok((await bootstrap(session)).locations.some(entry => entry.id === recreated.body.location.id));
});

test('보관 위치 이름 변경과 일괄 이동은 위치 ID, 버전, 행별 병합과 재시도 계약을 유지한다', async () => {
  const session = await demo();
  const initial = await bootstrap(session);
  const normal = initial.items[0];
  const source = initial.locations.find(location => location.id === normal.locationId);
  const destination = initial.locations.find(location => location.id !== source.id);
  const rename = {
    requestId: randomUUID(), locationId: source.id, name: '  합성 카드함  ',
    revision: initial.profile.revision, generation: initial.generation,
  };
  assert.equal((await request('/api/v2/locations/rename', { method: 'POST', body: rename })).status, 401);
  assert.equal((await post(session, 'locations/rename', { ...rename, name: destination.name })).body.code, 'LOCATION_NAME_EXISTS');
  assert.equal((await post(session, 'locations/rename', { ...rename, locationId: b.locations[0].id })).body.code, 'LOCATION_NOT_FOUND');
  const renamed = await post(session, 'locations/rename', rename);
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.locationId, source.id);
  assert.equal((await post(session, 'locations/rename', rename)).body.replayed, true);
  const move = { ...rename, requestId: randomUUID(), destinationId: destination.id };
  delete move.name;
  assert.equal((await post(session, 'locations/move', move)).body.code, 'INVENTORY_REVISION_CHANGED');
  move.revision = renamed.body.revision;
  assert.equal((await post(session, 'locations/move', { ...move, destinationId: b.locations[0].id })).body.code, 'LOCATION_NOT_FOUND');
  assert.equal((await post(session, 'locations/move', { ...move, destinationId: source.id })).body.code, 'SAME_LOCATION');

  const { userId } = initial.profile;
  const unmatchedKey = 'b'.repeat(64);
  const sharedKey = 'c'.repeat(64);
  const rawCard = { name: normal.name, number: normal.number };
  await admin.query(`
    insert into app.inventory_items(user_id,variant_id,location_id,quantity,import_key,import_details)
    values($1,$2,$3,1,null,null),($1,$2,$4,3,$5,$7),($1,$2,$3,4,$5,$7),($1,$2,$4,5,$6,$7)`,
    [userId, normal.variantId, destination.id, source.id, sharedKey, unmatchedKey, rawCard]);
  const rows = async () => (await admin.query(`
    select id,location_id,quantity::text,import_key,import_details from app.inventory_items
    where user_id=$1 order by id`, [userId])).rows;
  await admin.query('update app.inventory_items set quantity=$1 where user_id=$2 and location_id=$3 and import_key is null',
    [Number.MAX_SAFE_INTEGER, userId, destination.id]);
  const beforeOverflow = await rows();
  const overflow = await post(session, 'locations/move', move);
  assert.equal(overflow.body.code, 'QUANTITY_LIMIT');
  assert.deepEqual(await rows(), beforeOverflow);
  assert.equal((await bootstrap(session)).profile.revision, move.revision);
  await admin.query('update app.inventory_items set quantity=1 where user_id=$1 and location_id=$2 and import_key is null',
    [userId, destination.id]);

  const beforeMove = await rows();
  const expected = beforeMove.filter(row => row.location_id === destination.id || row.import_key === unmatchedKey).map(row => ({
    ...row,
    location_id: destination.id,
    quantity: row.import_key === sharedKey ? '7' : row.import_key === null ? String(BigInt(normal.quantity) + 1n) : row.quantity,
  }));
  const moved = await Promise.all([post(session, 'locations/move', move), post(session, 'locations/move', move)]);
  assert.ok(moved.every(result => result.status === 200));
  assert.equal(moved.filter(result => result.body.replayed).length, 1);
  assert.deepEqual(await rows(), expected);
  const final = await bootstrap(session);
  assert.deepEqual(final.locations, initial.locations.map(location =>
    location === source ? { ...source, name: '합성 카드함' } : location));
  assert.equal(final.profile.revision, String(BigInt(move.revision) + 1n));
  assert.equal(final.generation, initial.generation);
});

test('위치 유형 저장과 통합은 목적지 유형, 수량과 재시도 계약을 보존한다', async () => {
  const session = await demo();
  const added = await post(session,'locations',{name:'덱 A',isDeck:true});
  assert.equal(added.body.location.isDeck,true);
  const before = await bootstrap(session);
  const source = before.items[0].locationId, destinationId = added.body.location.id;
  const version = {locationId:source, generation:before.generation,revision:before.profile.revision};
  const renamed = await post(session,'locations/rename',{...version,name:'덱 B',isDeck:true,requestId:randomUUID()});
  assert.equal((await bootstrap(session)).locations.find(l=>l.id===source).isDeck,true);
  const command = {...version,revision:renamed.body.revision,requestId:randomUUID(),destinationId};
  assert.equal((await post(session,'locations/merge',{...command,revision:version.revision})).body.code,'INVENTORY_REVISION_CHANGED');
  assert.equal((await post(session,'locations/merge',command)).status,200);
  assert.equal((await post(session,'locations/merge',command)).body.replayed,true);
  const after = await bootstrap(session);
  assert.ok(!after.locations.some(l=>l.id===source));
  assert.equal(after.locations.find(l=>l.id===destinationId).isDeck,true);
  assert.deepEqual(after.items.filter(i=>i.locationId===destinationId).map(i=>i.quantity).sort(),
    before.items.filter(i=>i.locationId===source).map(i=>i.quantity).sort());
});

test('팩과 덱 목록 및 사진 후보를 등록용 식별자로 확인한다',async()=>{
  const suggest = q => request('/api/v2/packs/suggestions?'+new URLSearchParams({q}));
  const suggestions=await suggest('센추');
  assert.equal(suggestions.status,200,JSON.stringify(suggestions.body));
  assert.ok(suggestions.body.names.includes('쿼터 센추리 아트 컬렉션'));
  assert.deepEqual((await suggest('없는팩표본')).body.names,[]);
  assert.ok((await suggest('')).body.names.length<=5);
  const packs=await request('/api/v2/packs?'+new URLSearchParams({name:'쿼터 센추리 아트 컬렉션'}));
  assert.equal(packs.status,200,JSON.stringify(packs.body));
  assert.deepEqual(packs.body.packs.map(pack=>[pack.pid,pack.locale,pack.totalCards]),[['1010001467000','ko',1]]);
  const prefix='/api/v2/packs/1010001467000/';
  assert.deepEqual((await request(prefix+'cids?locale=ko')).body.cids,['4007']);
  const pack=await request(prefix+'cards?locale=ko');
  assert.equal(pack.status,200,JSON.stringify(pack.body));
  const [card]=pack.body.cards;
  const printing=card.printings.find(value=>card.packPrintings.some(member=>member.id===value.id));
  assert.equal(printing.number,'QCAC-KR021');
  assert.ok(card.variants.some(value=>value.printingId===printing.id));
  assert.equal((await request(prefix+'cards?locale=ja')).status,404);
  const deck=await request('/api/v2/searchDeck?deckCode=TEST01&locale=ko',{token:a.token});
  assert.equal(deck.body.deckName,'합성 덱');
  const deckCards=await request('/api/v2/getDeckCards?'+new URLSearchParams({url:deck.body.detailUrl}),{token:a.token});
  assert.deepEqual(deckCards.body.cards.map(row=>row.name),['푸른 눈의 백룡','푸른 눈의 백룡']);
  const blocked=await request('/api/v2/getDeckCards?'+new URLSearchParams({url:'https://example.invalid/yugiohdb/member_deck.action'}),{token:a.token});
  assert.equal(blocked.status,400);
  const photo=await request('/api/v2/searchCardByImage',{method:'POST',headers:{'x-firebase-appcheck':'synthetic-only'},body:{images:['data:image/jpeg;base64,AA==']}});
  assert.equal(photo.status,200,JSON.stringify(photo.body));
  assert.equal(photo.body.regions[0].matches[0].cid,card.cid);
  assert.equal((await request('/api/v2/searchCardByImage',{method:'POST',body:{images:['invalid']}})).status,400);
});

test('팩 추천은 미확정 팩을 제외하고 여러 언어에서 같은 이름을 한 번만 표시한다', async () => {
  const connection = await admin.connect();
  try {
    await connection.query('begin');
    await connection.query(`update catalog.packs
      set name=case pid when '1010001467000' then '추천표본' when '3301004' then '추천표본'
        when '1010001503000' then '추천표본 확장' else '기타 추천표본' end
      where pid in ('1010001467000','3301004','1010001503000','141402000')`);
    await connection.query("insert into catalog.packs(pid,locale,name) values('suggestion-unconfirmed','ko','추천표본 미확정')");
    const repository = createRepository({ pool: connection });
    assert.deepEqual(await repository.findPackSuggestions('추천표본'), [
      '추천표본', '추천표본 확장', '기타 추천표본',
    ]);
  } finally {
    await connection.query('rollback');
    connection.release();
  }
});

test('팩 검색 SQL 키는 기존 한글 분해와 입력 정규화를 보존한다', async () => {
  const probes = ['값ㅘ쀍', '꿩ᄀ ᅡᆨ', '앞ᄀ날뒤', 'İ 팩 É か\u3099', 'Α\u00a0Σ팩', 'ＡＢＣ　팩', '𐐀🦖İ 가\uFEFF'];
  const {rows} = await admin.query(`with sample as (
    select chr(codepoint) as name from generate_series(44032,55203) codepoint
    union all select name from unnest($1::text[]) name
  ), normalized as materialized (
    select name,catalog.pack_search_normalize(name) as search_name from sample
  ) select name,search_name,catalog.pack_search_jamo(search_name) as jamo from normalized`, [probes]);
  for (const row of rows) {
    const expected = row.name.normalize('NFC').replace(/\s+/gu,'').toLowerCase();
    assert.equal(row.search_name,expected,row.name);
    assert.equal(row.jamo,Hangul.disassembleToString(expected),row.name);
  }
});

test('팩 상세 페이지 밖의 수록 조건도 검증한다',async()=>{
  const pid='1010001467000';
  const prefix='/api/v2/packs/'+pid+'/';
  const page=()=>request(prefix+'cards?locale=ko&offset=20');
  assert.deepEqual((await page()).body,{success:true,cards:[],total:1});
  const assertUnavailable=async()=>{
    for(const result of [await request(prefix+'cids?locale=ko'),await page()]){
      assert.equal(result.status,404);
      assert.equal(result.body.code,'PACK_UNAVAILABLE');
    }
  };
  const membership="where pid=$1 and locale='ko'";
  const variants=`where printing_id in (select id from catalog.card_printings ${membership})`;
  try {
    await admin.query(`update catalog.pack_cards set position=null ${membership}`,[pid]);
    await assertUnavailable();
    await admin.query(`update catalog.pack_cards set position=1 ${membership}`,[pid]);
    await admin.query(`update catalog.packs set reported_card_count=2 ${membership}`,[pid]);
    await assertUnavailable();
    await admin.query(`update catalog.packs set reported_card_count=1 ${membership}`,[pid]);
    await admin.query("update catalog.card_localizations set name='' where cid=4007 and locale='ko'");
    await assertUnavailable();
    await admin.query("update catalog.card_localizations set name='푸른 눈의 백룡' where cid=4007 and locale='ko'");
    await admin.query(`update catalog.printing_variants set is_active=false ${variants}`,[pid]);
    await assertUnavailable();
  } finally {
    await admin.query(`update catalog.pack_cards set position=1 ${membership}`,[pid]);
    await admin.query(`update catalog.packs set reported_card_count=1 ${membership}`,[pid]);
    await admin.query("update catalog.card_localizations set name='푸른 눈의 백룡' where cid=4007 and locale='ko'");
    await admin.query(`update catalog.printing_variants set is_active=true ${variants}`,[pid]);
  }
});

test('일괄 등록은 성공 행과 실패 이유를 한 번 기록하고 초기화 전 요청의 새 저장을 차단한다',async()=>{
  const session=await demo();
  const variantId=session.items[0].variantId;
  const data={requestId:randomUUID(),generation:session.generation,rows:[
    {variantId,location:'새 위치',quantity:2},{variantId:'999999',location:'실패 위치',quantity:1},
    {variantId,location:'새 위치',quantity:3},
  ]};
  const results=await Promise.all([post(session,'inventory/add-batch',data),post(session,'inventory/add-batch',data)]);
  assert.ok(results.every(result=>result.status===200),JSON.stringify(results));
  const first=results.find(result=>!result.body.replayed).body;
  assert.deepEqual(first.operationResults,[
    {requestIndex:0,status:'success',qty:2},{requestIndex:1,status:'fail',failReason:'invalid_no',qty:0},{requestIndex:2,status:'success',qty:3},
  ]);
  assert.equal(first.changed[0].quantity,'5');
  assert.equal((await bootstrap(session)).summary.quantity,'7');
  assert.equal((await post(session,'inventory/add-batch',{...data,rows:data.rows.slice(0,1)})).body.code,'IDEMPOTENCY_CONFLICT');
  assert.equal((await clear(session)).status,200);
  assert.equal((await post(session,'inventory/add-batch',data)).body.replayed,true);
  assert.equal((await post(session,'inventory/add-batch',{...data,requestId:randomUUID()})).body.code,'INVENTORY_GENERATION_CHANGED');
  assert.equal((await bootstrap(session)).summary.quantity,'0');
});
const importRoute = (source,body,generation,fingerprint=digestImport(source,body)) => 'migrateFrom'+(source==='file'?'Data':'Sheet')+'?'+new URLSearchParams({
  importRequestId:body.importRequestId, importFingerprint:fingerprint,
  ...(generation===undefined?{}:{importGeneration:generation}),
});
const importStatus = (session,source,body) => request('/api/v2/'+importRoute(source,body),{token:session.token});
const postImport = (session,source,body,generation='0',fingerprint) => post(session,importRoute(source,body,generation,fingerprint),body);
async function withImportCoverage(action) {
  await admin.query('update app.import_receipt_coverage set verified=true where singleton');
  try { await action(); }
  finally { await admin.query('update app.import_receipt_coverage set verified=false where singleton'); }
}
const sheetId = 'synthetic_stage3_fixture_sheet_123456';
function sheetFixture(qty) {
  const values = [
    ['카드 이름','카드 번호','레어도','수량','보관 위치','일러스트'],
    ['합성 카드','TEST-001','기본',qty,'시트 보관함','1'],
  ];
  return { ...parseMyCardRows(values), fingerprint:createHash('sha256').update(JSON.stringify(values)).digest('hex') };
}
test('위치 유형, 빈 위치, 구형 파일을 보존하고 기존 위치의 유형은 바꾸지 않는다', async () => withImportCoverage(async () => {
  const session = await demo();
  const send = data => postImport(session,'file',{importRequestId:randomUUID().replaceAll('-',''),data});
  const card = {name:'합성 카드',no:'TEST-001',qty:2,loc:'내 덱'};
  const empty = {loc:'빈 덱',locationOnly:true,isDeck:true};
  assert.equal((await send([empty])).body.importedQty,0);
  const saved = await send([{...card,isDeck:true},{...card,loc:'예전 파일'},{...empty,loc:'빈 보관함',isDeck:false}]);
  assert.equal(saved.body.importedQty,4);
  assert.equal(saved.body.importedCount,2);
  assert.equal((await send([card])).status,200);
  const view = await bootstrap(session);
  const kinds = new Map(view.locations.map(location=>[location.name,location.isDeck]));
  assert.deepEqual(['내 덱','빈 덱','예전 파일','빈 보관함'].map(name=>kinds.get(name)),[true,true,false,false]);
  assert.equal((await send([empty,{...empty,isDeck:false}])).status,400);
  assert.equal((await send([{...empty,qty:5}])).status,400);
  assert.deepEqual(await bootstrap(session),view);
}));

test('파일 저장 중복 요청은 수량을 한 번 반영하고 초기화 후에도 완료 영수증만 반환한다', async () => withImportCoverage(async () => {
  const session = await demo();
  const body = { importRequestId:'2'.repeat(32), data:[
    {name:'합성 카드',no:'test-001',qty:2,loc:'파일 보관함',illust:'1st'},
    {name:'합성 카드',no:'TEST-001',qty:3,loc:'파일 보관함',illust:'1'},
    {name:'합성 카드',no:'TEST-002',qty:0},
  ] };
  const results = await Promise.all([postImport(session,'file',body),postImport(session,'file',body)]);
  assert.equal(results[0].status,200,JSON.stringify(results[0]));
  assert.deepEqual(results[0],results[1]);
  assert.equal(results[0].body.importedQty,5);
  assert.equal(results[0].body.skippedZeroCount,1);
  assert.deepEqual((await importStatus(session,'file',body)).body.result,results[0].body);
  const saved = await bootstrap(session);
  assert.equal(saved.summary.quantity,'7');
  assert.deepEqual(saved.items.find(item=>item.locationName==='파일 보관함').importDetails,
    {name:'합성 카드',number:'TEST-001',rarity:'기본',illustration:'1'});
  const changed={...body,data:[{...body.data[0],qty:6}]};
  assert.equal((await postImport(session,'file',changed)).body.code,'IMPORT_REQUEST_CONFLICT');
  assert.equal((await postImport(session,'file',changed,'0',digestImport('file',body))).body.code,'IMPORT_REQUEST_CONFLICT');
  assert.equal((await postImport(session,'file',{importRequestId:'e'.repeat(32),data:[...body.data,{...body.data[0],qty:-1}]})).status,400);
  assert.deepEqual(await bootstrap(session),saved);
  assert.equal((await clear(session)).status,200);
  assert.deepEqual(await postImport(session,'file',body),results[0]);
  const cleared = await bootstrap(session);
  assert.equal(cleared.summary.quantity,'0');
  assert.deepEqual(cleared.locations,[]);
  assert.deepEqual(cleared.items,[]);
}));

test('시트 미리보기와 내용 대조 후 같은 요청의 완료 영수증을 재사용한다', async () => withImportCoverage(async () => {
  const session = await demo();
  let reads=0, fixture=sheetFixture(3);
  loadSheet = async id => { assert.equal(id,sheetId); reads++; return fixture; };
  const preview = await request('/api/v2/checkSheet?targetId='+sheetId,{token:session.token});
  assert.equal(preview.body.status,'OK');
  assert.equal(preview.body.totalQty,3);
  const body = { importRequestId:'3'.repeat(32),spreadsheetId:sheetId,fingerprint:preview.body.fingerprint };
  fixture=sheetFixture(4);
  assert.equal((await postImport(session,'sheet',body)).body.code,'SHEET_CHANGED');
  assert.equal((await bootstrap(session)).summary.quantity,'2');
  const current={...body,importRequestId:'4'.repeat(32),fingerprint:fixture.fingerprint};
  const result=await postImport(session,'sheet',current);
  assert.equal(result.status,200,JSON.stringify(result));
  assert.equal(result.body.importedQty,4);
  fixture=sheetFixture(12);
  assert.deepEqual(await postImport(session,'sheet',current),result);
  assert.deepEqual((await importStatus(session,'sheet',current)).body.result,result.body);
  assert.equal(reads,3);
  assert.equal((await bootstrap(session)).summary.quantity,'6');
}));

test('같은 시트 저장 두 건이 겹치면 한 번 읽고 같은 결과로 완료한다', async () => withImportCoverage(async () => {
  const session=await demo(), fixture=sheetFixture(4), entered=Promise.withResolvers(), both=Promise.withResolvers(), release=Promise.withResolvers();
  let reads=0, starts=0;
  loadSheet=async()=>{reads++;entered.resolve();await release.promise;return fixture;};
  onImportStart=uid=>{if(uid===session.profile.userId && ++starts===2)both.resolve();};
  const body={importRequestId:'b'.repeat(32),spreadsheetId:sheetId,fingerprint:fixture.fingerprint};
  const first=postImport(session,'sheet',body);
  let second;
  try {
    await Promise.race([entered.promise,first.then(result=>assert.fail(JSON.stringify(result)))]);
    second=postImport(session,'sheet',body);
    await Promise.race([both.promise,second.then(result=>assert.fail(JSON.stringify(result)))]);
    assert.equal(reads,1);
  } finally {onImportStart=undefined;release.resolve();}
  const results=await Promise.all([first,second]);
  assert.equal(results[0].status,200);
  assert.deepEqual(results[0],results[1]);
  assert.equal(reads,1);
  assert.equal((await bootstrap(session)).summary.quantity,'6');
}));

test('변경분은 다른 카드명 원문을 분리하고 과거 영수증은 변경분을 반환하지 않는다', async () => withImportCoverage(async () => {
  const session=await demo();
  const data={name:'첫 이름',no:'SYN-001',qty:2,loc:'새 위치'};
  const body={importRequestId:'c'.repeat(32),data:[data]};
  const save=(body,view='delta-v2')=>post(session,importRoute('file',body,'0')+'&inventoryView='+view,body);
  const first=await save(body);
  assert.equal(first.status,200,JSON.stringify(first));
  assert.equal(first.body.updatedItems,undefined);
  const change=first.body.inventoryDelta, firstList=await bootstrap(session);
  const location=firstList.locations.find(item=>item.name===data.loc);
  const row=firstList.items.find(item=>item.locationId===location.id);
  assert.deepEqual(change,{version:2,fromRevision:'0',revision:'1',locations:[location],items:[
    {...row,catalogNumber:null,sourceLocale:null,sourceImageCiid:null,sourceImageVariant:null},
  ]});
  const next=await save({importRequestId:'d'.repeat(32),data:[{...data,name:'다른 이름',qty:3}]});
  assert.equal(next.status,200);
  const second=next.body.inventoryDelta;
  assert.deepEqual([second.version,second.fromRevision,second.revision,second.locations],[2,'1','2',[]]);
  assert.notEqual(second.items[0].id,row.id);
  assert.equal(second.items[0].quantity,'3');
  assert.equal(second.items[0].importDetails.name,'다른 이름');
  assert.deepEqual((await bootstrap(session)).items.filter(item=>item.locationId===location.id)
    .map(item=>[item.importDetails.name,item.quantity]).sort(),[['다른 이름','3'],['첫 이름','2']]);
  const legacy=await save({importRequestId:randomUUID().replaceAll('-',''),data:[data]},'delta');
  assert.deepEqual(legacy.body.inventoryDelta,{fromRevision:'2',revision:'3',locations:[],items:[
    {id:row.id,locationId:location.id,quantity:'4',printingId:null,variantId:null},
  ]});
  assert.equal(next.body.importedItems[0].qty,3);
  assert.equal((await save(body)).body.inventoryDelta,undefined);
  const receipt=await importStatus(session,'file',body);
  assert.equal(receipt.body.result.updatedItems[0].qty,2);
  assert.equal(receipt.body.result.inventoryDelta,undefined);
}));

test('구형 v1은 같은 판본에 명시한 교체 전 소스와 당시 공식 CIID가 모두 맞아야 복원한다', async () => withImportCoverage(async () => {
  // 파일 가져오기 검사가 데모 로그인 API의 분당 한도를 소모하지 않도록 합성 계정을 준비한다.
  const session=authentication.createDemoSession();
  await createRepository(app.database).createDemo(session.uid);
  const {rows:[v]}=await admin.query(`select v.id,v.printing_id,v.rarity_id,v.artwork_source_id,p.cid
    from catalog.printing_variants v join catalog.card_printings p on p.id=v.printing_id where p.pid='3301004'`);
  const {rows:[other,current]}=await admin.query(`select id from catalog.artwork_sources
    where cid=$1 and locale='ko' and official_ciid in (1,2) order by official_ciid`,[v.cid]);
  const ref=({id,cid,printing_id,artwork_source_id,rarity_id}=v)=>
    ['v1',id,cid,printing_id,artwork_source_id,rarity_id].join(':');
  const old={name:'쌍둥이 자매 엘프',no:'번호 없음',rare:'N',illust:'1',qty:2,catalogRef:ref()};
  const change=fields=>({catalogRef:ref({...v,...fields})});
  try {
    await admin.query('update catalog.artwork_sources set display_ciid=4 where id=$1',[v.artwork_source_id]);
    await admin.query(`update catalog.printing_variants set is_manual=true,
      replaced_source_id=artwork_source_id,artwork_source_id=$2 where id=$1`,[v.id,current.id]);
    const rejected=[
      {illust:'2'},{illust:'4'},{illust:''},{illust:'0'},{illust:'기본'},{illust:'1st'},
      {no:'PC1-001'},change({id:'9999999'}),change({cid:4007}),change({printing_id:'9999999'}),
      change({rarity_id:2}),change({artwork_source_id:other.id}),change({artwork_source_id:current.id}),
      {catalogRef:undefined},
    ];
    const data=[{...old,loc:'제외',qty:0},{...old,loc:'교체 전'},
      {...old,...change({artwork_source_id:current.id}),illust:'2',loc:'교체 후'},
      ...rejected.map((fields,n)=>({...old,...fields,loc:'미확정 '+n}))];
    const body={importRequestId:randomUUID().replaceAll('-',''),data};
    const saved=await post(session,importRoute('file',body,'0')+'&inventoryView=delta-v2',body);
    assert.equal(saved.status,200,JSON.stringify(saved.body));
    const items=saved.body.inventoryDelta.items;
    assert.equal(items.length,data.length-1);
    for(const loc of ['교체 전','교체 후']){
      const item=items.find(row=>row.locationName===loc);
      assert.deepEqual([item.variantId,item.artworkSourceId,item.sourceCiid,item.quantity],[v.id,current.id,2,'2']);
      assert.equal(item.importDetails.illustration,loc==='교체 전'?'1':'2');
    }
    for(const [n,fields] of rejected.entries()){
      const item=items.find(row=>row.locationName==='미확정 '+n);
      assert.equal(item.variantId,null,JSON.stringify(fields));
      assert.equal(item.importDetails.name,old.name);
    }
  } finally {
    await admin.query(`update catalog.printing_variants set is_manual=false,replaced_source_id=null,
      artwork_source_id=$2 where id=$1`,[v.id,v.artwork_source_id]);
    await admin.query('update catalog.artwork_sources set display_ciid=null where id=$1',[v.artwork_source_id]);
  }
}));

test('카탈로그 참조는 무번호 수록과 겹친 번호를 복원하며 어긋난 ID와 미매칭 원문은 분리한다', async () => withImportCoverage(async () => {
  const session=await demo();
  const {rows:variants}=await admin.query(`select v.id::text as variant,p.cid::text,p.id::text as printing,
    v.artwork_source_id::text as source,v.rarity_id::text as rarity,r.display_code as code,
    a.official_ciid::text as illustration,coalesce(p.number,'번호 없음') as number,l.name
    from catalog.printing_variants v join catalog.card_printings p on p.id=v.printing_id
    join catalog.rarities r on r.id=v.rarity_id join catalog.artwork_sources a on a.id=v.artwork_source_id
    join catalog.card_localizations l on l.cid=p.cid and l.locale='ko'
    where p.pid in ('demo-early-a','demo-early-b','141402000','141402001') order by p.id,v.id`);
  assert.equal(variants.length,4);
  const toRow=({variant,cid,printing,source,rarity,code,illustration,number,name})=>({
    name,no:number,rare:code,illust:illustration,qty:2,loc:'복원 위치',catalogRef:`v1:${variant}:${cid}:${printing}:${source}:${rarity}`,
  });
  const exact=variants.map(toRow);
  const missing={...exact[0],name:'원문 보존',catalogRef:'v1:unmatched'};
  const stale={...exact[1],name:'오래된 참조',catalogRef:exact[1].catalogRef.replace(/:\d+$/,':999')};
  const repeated={...exact[0],name:'같은 변형의 다른 표기',qty:3};
  const body={importRequestId:randomUUID().replaceAll('-',''),data:[...exact,missing,stale,repeated]};
  const first=await post(session,importRoute('file',body,'0')+'&inventoryView=delta-v2',body);
  assert.equal(first.status,200,JSON.stringify(first));
  assert.equal(first.body.importedCount,7);
  assert.equal(first.body.importedQty,15);
  const expected=variants.map((variant,index)=>({
    variantId:variant.variant, printingId:variant.printing, artworkSourceId:variant.source, rarityId:variant.rarity,
    sourceCiid:Number(variant.illustration), quantity:String(exact[index].qty+(index===0?repeated.qty:0)), name:variant.name,
  }));
  for(const row of [missing,stale])expected.push({
    variantId:null, printingId:null, artworkSourceId:null, rarityId:null, sourceCiid:null, quantity:String(row.qty), name:row.name,
  });
  const summarize=({variantId,printingId,artworkSourceId,rarityId,sourceCiid,quantity,importDetails})=>({
    variantId, printingId, artworkSourceId, rarityId, sourceCiid, quantity, name:importDetails.name,
  });
  const byVariant=new Map(expected.map(item=>[item.variantId??item.name,item]));
  const deltaItems=first.body.inventoryDelta.items;
  assert.equal(deltaItems.length,expected.length);
  assert.deepEqual(new Map(deltaItems.map(summarize).map(item=>[item.variantId??item.name,item])),byVariant);
  const stored=(await bootstrap(session)).items.filter(item=>item.locationName==='복원 위치');
  assert.equal(stored.length,expected.length);
  assert.deepEqual(new Map(stored.map(summarize).map(item=>[item.variantId??item.name,item])),byVariant);
}));

test('가져오기는 반복 위치를 재사용하고 새 위치 번호를 처음 나타난 순서로 부여한다', async () => withImportCoverage(async () => {
  const session = await demo();
  const names = ['바인더','후순위, "인용"', '미보관','앞순위 {보관}','후순위, "인용"'];
  const data = names.map((loc,index)=>({name:'합성 카드',no:'LOC-'+index,qty:1,loc}));
  const saved = await postImport(session,'file',{importRequestId:randomUUID().replaceAll('-',''),data});
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  const current = await bootstrap(session);
  assert.deepEqual(current.locations.map(location=>location.name),['미보관','바인더',names[1],names[3]]);
  assert.deepEqual(current.locations.slice(0,2),session.locations);
  assert.equal(current.summary.quantity,'7');
  assert.equal(current.items.filter(item=>item.locationName===names[1]).length,2);
  const { rows } = await admin.query(
    'select location_number from app.storage_locations where user_id=$1 order by position', [session.profile.userId]);
  assert.deepEqual(rows.map(row=>row.location_number),['1','2','3','4']);
  const { rows:[head] } = await admin.query(
    'select next_location_number from app.inventory_heads where user_id=$1', [session.profile.userId]);
  assert.equal(head.next_location_number,'5');
}));

test('가져오기에서 유일한 카드 변형은 위치마다 재사용하고 모호한 변형은 미확정으로 보존한다', async () => withImportCoverage(async () => {
  const session = await demo();
  const { rows:[duplicate] } = await admin.query(`
    insert into catalog.printing_variants(printing_id,rarity_id,artwork_source_id)
    select p.id,r.id,s.id from catalog.card_printings p
    join catalog.artwork_sources s using(cid,locale)
    cross join catalog.rarities r
    where p.pid='141402001' and p.number='PC1-001' and s.official_ciid=1 and r.display_code='N'
    returning id`);
  try {
    const matched = {name:'푸른 눈의 백룡',no:'QCAC-KR021',rare:'UR',illust:'3',qty:2,loc:'바인더'};
    const ambiguous = {name:'마하 바일로',no:'PC1-001',rare:'N',illust:'1',qty:3,loc:'바인더'};
    const body = {importRequestId:randomUUID().replaceAll('-',''),
      data:[matched,{...matched,loc:'새 위치'},ambiguous]};
    const saved = await postImport(session,'file',body);
    assert.equal(saved.status,200,JSON.stringify(saved.body));
    assert.equal(saved.body.importedQty,7);
    assert.deepEqual(saved.body.importedItems.map(item=>item.cid),['4007','4007',null]);
    const inventory = await bootstrap(session);
    const resolved = inventory.items.filter(item=>item.importDetails?.number===matched.no);
    assert.equal(resolved.length,2);
    assert.ok(resolved[0].variantId);
    assert.equal(resolved[0].variantId,resolved[1].variantId);
    const unresolved = inventory.items.find(item=>item.importDetails?.number===ambiguous.no);
    assert.equal(unresolved.variantId,null);
    assert.equal(unresolved.quantity,'3');
    assert.deepEqual(await postImport(session,'file',body),saved);
    assert.deepEqual(await bootstrap(session),inventory);
  } finally {
    await admin.query('delete from catalog.printing_variants where id=$1',[duplicate.id]);
  }
}));

test('시트 읽기 중 초기화하면 이전 요청과 재전송이 취소되고 새 세대만 저장한다', async () => withImportCoverage(async () => {
  const session = await demo(), fixture = sheetFixture(5);
  const entered=Promise.withResolvers(), resume=Promise.withResolvers();
  loadSheet=async () => { entered.resolve(); await resume.promise; return fixture; };
  const body={importRequestId:'5'.repeat(32),spreadsheetId:sheetId,fingerprint:fixture.fingerprint};
  const otherBefore=await bootstrap(b);
  const previous=postImport(session,'sheet',body);
  try {
    await Promise.race([entered.promise,previous.then(result=>assert.fail(JSON.stringify(result)))]);
    assert.equal((await clear(session)).status,200);
    const retry=await postImport(session,'sheet',body);
    assert.equal(retry.status,409);
    assert.equal(retry.body.code,'IMPORT_REQUEST_CANCELLED');
    assert.equal((await importStatus(session,'sheet',body)).body.importRequest.status,'cancelled');
  } finally {
    resume.resolve();
  }
  const rejected=await previous;
  assert.equal(rejected.status,409);
  assert.equal(rejected.body.code,'IMPORT_REQUEST_CANCELLED');
  const cleared=await bootstrap(session);
  assert.equal(cleared.summary.quantity,'0');
  assert.deepEqual(cleared.locations,[]);
  assert.deepEqual(await bootstrap(b),otherBefore);
  assert.equal((await postImport(session,'sheet',{...body,importRequestId:'6'.repeat(32)},'1')).status,200);
  assert.equal((await bootstrap(session)).summary.quantity,'5');
  const { rows:[head] }=await admin.query(`
    select h.state,h.generation,h.revision,s.location_number
    from app.inventory_heads h join app.storage_locations s using(user_id) where h.user_id=$1`,[session.profile.userId]);
  assert.deepEqual(head,{state:'active',generation:'1',revision:'2',location_number:'3'});
}));

test('파일 본문 수신 중 초기화하면 이전 본문의 수량을 저장하지 않는다', async () => withImportCoverage(async () => {
  const session=await demo(), admitted=Promise.withResolvers();
  onReservation=uid=>{if(uid===session.profile.userId)admitted.resolve();};
  const oldBody={ importRequestId:'7'.repeat(32),data:[
    {name:'푸른 눈의 백룡',no:'QCAC-KR021',rare:'UR',qty:3,loc:'파일 보관함',illust:'3'},
  ] };
  const input=Buffer.from(JSON.stringify(oldBody));
  const response=Promise.withResolvers();
  const upload=http.request(base+'/api/v2/'+importRoute('file',oldBody,'0'),{method:'POST',headers:{
    Authorization:'Bearer '+session.token,'Content-Type':'application/json','Content-Length':input.length,
  }},async result=>{
    try { const chunks=[];for await(const chunk of result)chunks.push(chunk);
      response.resolve({status:result.statusCode,body:JSON.parse(Buffer.concat(chunks))}); }
    catch(error){response.reject(error);}
  });
  upload.on('error',response.reject);
  upload.write(input.subarray(0,1));
  try {
    await Promise.race([admitted.promise,response.promise.then(result=>assert.fail(JSON.stringify(result)))]);
    assert.equal((await clear(session)).status,200);
    const retry=await postImport(session,'file',oldBody,'1');
    assert.equal(retry.status,409);
    assert.equal(retry.body.code,'IMPORT_REQUEST_CANCELLED');
    assert.equal((await bootstrap(session)).summary.quantity,'0');
  } finally {
    onReservation=undefined;
    upload.end(input.subarray(1));
  }
  const rejected=await response.promise;
  assert.equal(rejected.status,409);
  assert.equal(rejected.body.code,'IMPORT_REQUEST_CANCELLED');
  assert.equal((await postImport(session,'file',oldBody)).body.code,'IMPORT_REQUEST_CANCELLED');
  assert.equal((await importStatus(session,'file',oldBody)).body.importRequest.status,'cancelled');
  assert.equal((await bootstrap(session)).summary.quantity,'0');
  const result=await postImport(session,'file',{...oldBody,importRequestId:'8'.repeat(32)},'1');
  assert.equal(result.status,200,JSON.stringify(result));
  const saved=await bootstrap(session);
  assert.equal(saved.summary.quantity,'3');
  assert.equal(saved.items[0].cid,'4007');
  assert.ok(saved.items[0].variantId);
  assert.equal(saved.items[0].importDetails.rarity,'UR');
}));

test('조회 뒤 첫 파일 전송 전에 초기화되면 이전 세대의 새 예약도 취소된다', async () => withImportCoverage(async () => {
  const session=await demo();
  const body={importRequestId:'9'.repeat(32),data:[{name:'합성 카드',no:'TEST-001',qty:2}]};
  const preflight=await importStatus(session,'file',body);
  assert.deepEqual(preflight.body.importRequest,{status:'missing',generation:'0'});
  assert.equal((await clear(session)).status,200);
  assert.equal((await postImport(session,'file',body,preflight.body.importRequest.generation)).body.code,'IMPORT_REQUEST_CANCELLED');
  assert.equal((await postImport(session,'file',body,'1')).body.code,'IMPORT_REQUEST_CANCELLED');
  assert.equal((await bootstrap(session)).summary.quantity,'0');
}));

test('같은 초기화 ID를 재전송해도 그 사이 새로 저장된 카드와 위치가 남는다', async () => withImportCoverage(async () => {
  const session=await demo(), requestId=randomUUID();
  assert.equal((await post(session,'clearUserData',{})).status,400);
  const [first,parallel]=await Promise.all([clear(session,requestId),clear(session,requestId)]);
  assert.equal(first.status,200);
  assert.deepEqual(first,parallel);
  assert.equal((await postImport(session,'file',{importRequestId:'f'.repeat(32),data:[
    {name:'새 카드',no:'TEST-002',qty:4,loc:'새 위치'},
  ]},'1')).status,200);
  const fresh=await bootstrap(session);
  assert.equal(fresh.summary.quantity,'4');
  assert.equal(fresh.profile.revision,'2');
  assert.deepEqual(await clear(session,requestId),first);
  assert.deepEqual(await bootstrap(session),fresh);
  assert.equal((await clear(session)).status,200);
  assert.equal((await bootstrap(session)).summary.quantity,'0');
}));
test('catalog keeps separate unnumbered printings and duplicate printed numbers',async()=>{
  const blue=(await request('/api/v2/cards/4007')).body.card;
  const none=blue.printings.filter(p=>p.numberStatus==='not_assigned');
  assert.equal(none.length,2);assert.ok(none.every(p=>p.number===null));assert.notEqual(none[0].id,none[1].id);
  const maha=(await request('/api/v2/cards/4499')).body.card;
  assert.equal(maha.printings.length,2);assert.equal(maha.printings[0].number,maha.printings[1].number);assert.notEqual(maha.printings[0].pid,maha.printings[1].pid);
});
test('server search returns bounded summaries, normalizes spaces and follows a stable cursor',async()=>{
 const first=await request('/api/v2/search?limit=2');assert.equal(first.status,200);assert.equal(first.body.cards.length,2);assert.ok(first.body.next);
 assert.equal(first.body.cards[0].printings,undefined);assert.equal(first.body.cards[0].variants,undefined);
 const second=await request('/api/v2/search?limit=2&after='+first.body.next);assert.equal(second.status,200);
 assert.ok(second.body.cards.every(c=>Number(c.cid)>Number(first.body.next)));
 assert.equal((await request('/api/v2/search?q='+encodeURIComponent('푸른눈의백룡'))).body.cards[0].cid,'4007');
  assert.equal((await request('/api/v2/search?q='+encodeURIComponent('ㅍㄹㄴㅇㅂㄹ'))).body.cards[0].cid,'4007');
  assert.equal((await request('/api/v2/search?q='+encodeURIComponent('푸른누'))).body.cards[0].cid,'4007');
  assert.deepEqual((await request('/api/v2/search?q='+encodeURIComponent('.*'))).body.cards,[]);
 assert.equal((await request('/api/v2/search?q=PC1-001')).body.cards[0].cid,'4499');
 assert.equal((await request('/api/v2/search?limit=1000')).status,400);
});
test('server search can discover every match beyond the old 50-card ceiling',async()=>{
  const cids=Array.from({length:55},(_,i)=>900001+i);
  try{
    await admin.query("insert into catalog.cards(cid,card_type) select unnest($1::integer[]),'Monster'",[cids]);
    await admin.query("insert into catalog.card_localizations(cid,locale,name) select n,'ko','SQL페이지표본 '||n from unnest($1::integer[]) n",[cids]);
    const found=[];let after='0';do{const value=(await request('/api/v2/search?'+new URLSearchParams({q:'SQL페이지표본',limit:20,after}))).body;assert.equal(value.success,true);found.push(...value.cards.map(c=>Number(c.cid)));after=value.next;}while(after);
    assert.deepEqual(found,cids);
  }finally{await admin.query('delete from catalog.card_localizations where cid=any($1::integer[])',[cids]);await admin.query('delete from catalog.cards where cid=any($1::integer[])',[cids]);}
});
test('indexed autocomplete preserves search summaries and tracks name changes', async () => {
  async function compare(q) {
    const route = '/api/v2/search?' + new URLSearchParams({ q, limit: 100, locale: 'ko' });
    const expected = await request(route);
    assert.equal(expected.status, 200);
    const actual = await request(route + '&mode=autocomplete');
    assert.equal(actual.status, 200);
    const normalize = cards => cards.map(card => ({...card, matchedNames: card.matchedNames.toSorted(),
      matchedNumbers: card.matchedNumbers.toSorted()})).sort((a,b) => Number(a.cid)-Number(b.cid));
    assert.deepEqual(normalize(actual.body.cards), normalize(expected.body.cards), q);
    return actual.body;
  }
  for (const q of ['', 'Q', 'K', '0', '☃', '푸', '푸른', '푸른누', 'ㄴㄴ', 'ㅍㄹㄴㅇㅂㄹ', 'ㅍ른누', '눈 의 백룡', '4007',
    '04007', 'qcac', '1-00', '.*', '없는표본', '竜', 'blue-eyes']) {
    await compare(q);
  }
  const cid = 900100;
  try {
    await admin.query("insert into catalog.cards(cid,card_type) values($1,'Monster')", [cid]);
    await admin.query("insert into catalog.card_localizations(cid,locale,name) values($1,'ko','자동완성 블랙표본')", [cid]);
    assert.equal((await compare('블랙표본')).cards[0].cid, String(cid));
    assert.equal((await compare('ㅂ래')).cards[0].cid, String(cid));
    await admin.query("update catalog.card_localizations set name='바뀐표본' where cid=$1", [cid]);
    assert.deepEqual((await compare('블랙표본')).cards, []);
    assert.equal((await compare('바뀐표본')).cards[0].cid, String(cid));
  } finally {
    await admin.query('delete from catalog.card_localizations where cid=$1', [cid]);
    await admin.query('delete from catalog.cards where cid=$1', [cid]);
  }
  assert.deepEqual((await compare('바뀐표본')).cards, []);
});
test('이름 자동완성은 기존 인덱스 키로 마지막 겹모음의 완성 후보를 조회한다', async () => {
  const route = '/api/v2/search?' + new URLSearchParams({q:'푸른 눈으', mode:'autocomplete'});
  assert.deepEqual((await request(route)).body.cards, []);
  for (const suffix of ['', '&field=name&view=suggestions']) {
    const result = await request(route + '&continuation=1' + suffix);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.cards.map(({cid, matchedNames}) => [cid, matchedNames]), [['4007', ['푸른 눈의 백룡']]]);
  }
  const submitted = await request('/api/v2/search?' + new URLSearchParams({q:'푸른 눈으', continuation:'1'}));
  assert.deepEqual(submitted.body.cards, []);
});
test('자동완성은 관련도순으로 후보를 줄인 뒤 같은 등급에서 CID로 이어 간다',async()=>{
  const cids=Array.from({length:30},(_,i)=>902100+i);
  const names=cids.map((_,i)=>i===29?'가나':i===28?'가나다라':`앞가나표본${i}`);
  try {
    await admin.query("insert into catalog.cards(cid,card_type) select cid,'Monster' from unnest($1::integer[]) as cid",[cids]);
    await admin.query("insert into catalog.card_localizations(cid,locale,name) select cid,'ko',name from unnest($1::integer[],$2::text[]) as rows(cid,name)",[cids,names]);
    for(const q of ['가나','ㄱㄴ']){
      for(const limit of [5,25]){
        const params=new URLSearchParams({q,limit,mode:'autocomplete',field:'name'});
        const route='/api/v2/search?'+params;
        const first=await request(route);
        assert.equal(first.status,200);
        assert.deepEqual(first.body.cards.slice(0,2).map(card=>card.cid),[String(cids[29]),String(cids[28])]);
        assert.equal(first.body.cards.length,limit);
        assert.equal(first.body.cards[2].cid,String(cids[0]));
        const next=await request(route+'&after='+first.body.next);
        assert.equal(next.status,200);
        assert.equal(next.body.cards[0].cid,String(cids[limit-2]));
      }
    }
    await admin.query("update catalog.card_localizations set name='가난' where cid=$1 and locale='ko'",[cids[0]]);
    const literal=await request('/api/v2/search?q='+encodeURIComponent('가나')+'&limit=2&mode=autocomplete&field=name');
    assert.equal(literal.status,200);
    assert.deepEqual(literal.body.cards.map(card=>card.cid),[String(cids[29]),String(cids[0])]);
  } finally {
    await admin.query('delete from catalog.card_localizations where cid=any($1::integer[])',[cids]);
    await admin.query('delete from catalog.cards where cid=any($1::integer[])',[cids]);
  }
});
// 인쇄 번호 검색은 활성 판본이 있는 수록만 대상으로 한다.
async function addSearchVariants(pid) {
  await admin.query(`insert into catalog.artwork_sources(cid,locale,official_ciid)
    select distinct cid,locale,1 from catalog.card_printings where pid=$1 on conflict do nothing`,[pid]);
  await admin.query(`insert into catalog.printing_variants(printing_id,rarity_id,artwork_source_id)
    select p.id,(select min(id) from catalog.rarities),s.id
    from catalog.card_printings p join catalog.artwork_sources s using(cid,locale)
    where p.pid=$1 and not exists(select from catalog.printing_variants v where v.printing_id=p.id)`,[pid]);
}
async function removeSearchVariants(pid) {
  await admin.query(`delete from catalog.printing_variants v using catalog.card_printings p
    where p.pid=$1 and p.id=v.printing_id`,[pid]);
  await admin.query(`delete from catalog.artwork_sources s using catalog.card_printings p
    where p.pid=$1 and p.cid=s.cid and p.locale=s.locale`,[pid]);
}
test('한 글자 자동완성은 높은 CID의 상위 일치와 낮은 CID 범위 밖의 후보를 모두 보존한다',async()=>{
  const first=905000, last=905650, pid='rank-stages-fixture';
  try {
    await admin.query("insert into catalog.cards(cid,card_type) select cid,'Monster' from generate_series($1::integer,$2::integer) as cid",[first,last]);
    await admin.query("insert into catalog.packs(pid,locale,name) values($1,'ko','정확도 단계 시험')",[pid]);
    const cids=[first,last-2,last-1,last];
    await admin.query("insert into catalog.pack_cards(pid,locale,cid) select $1,'ko',cid from unnest($2::integer[]) as cid",[pid,cids]);
    await admin.query(`insert into catalog.card_printings(cid,pid,locale,number,number_status)
      select cid,$1,'ko',number,'known' from unnest($2::integer[],$3::text[]) as rows(cid,number)`,
      [pid,[...cids,last],['LOW!','HIGH!','!PREFIX','!','DUP!']]);
    await addSearchVariants(pid);
    const route='/api/v2/search?'+new URLSearchParams({q:'!',limit:3,mode:'autocomplete',field:'number'});
    const result=await request(route);
    assert.equal(result.status,200);
    assert.deepEqual(result.body.cards.map(card=>card.cid),[last,last-1,first].map(String));
    assert.equal(result.body.next,String(first));
    const next=await request(route+'&after='+result.body.next);
    assert.equal(next.status,200);
    assert.deepEqual(next.body.cards.map(card=>card.cid),[String(last-2)]);
    assert.equal(next.body.next,null);
    await admin.query(`insert into catalog.card_printings(cid,pid,locale,number,number_status)
      values($1,$3,'ko','9','known'),($2,$3,'ko','9PREFIX','known'),($4,$3,'ko','９PREFIX','known')`,
      [last,last-1,pid,first]);
    await addSearchVariants(pid);
    const digit=await request('/api/v2/search?'+new URLSearchParams({q:'9',limit:2,mode:'autocomplete',field:'number'}));
    assert.equal(digit.status,200);
    assert.deepEqual(digit.body.cards.map(card=>card.cid),[last,last-1].map(String));
    assert.deepEqual(digit.body.cards.map(card=>card.matchedNumbers),[['9'],['9PREFIX']]);
  } finally {
    await removeSearchVariants(pid);
    await admin.query('delete from catalog.card_printings where pid=$1',[pid]);
    await admin.query('delete from catalog.pack_cards where pid=$1',[pid]);
    await admin.query('delete from catalog.packs where pid=$1',[pid]);
    await admin.query('delete from catalog.cards where cid between $1 and $2',[first,last]);
  }
});
test('한 글자 초성 앞부분 인덱스와 등록 경량 응답은 후보 순서와 커서를 유지한다',async()=>{
  const cids=[906010,906011,906012];
  try {
    await admin.query("insert into catalog.cards(cid,card_type) select cid,'Monster' from unnest($1::integer[]) as cid",[cids]);
    await admin.query("insert into catalog.card_localizations(cid,locale,name) select cid,'ko',name from unnest($1::integer[],$2::text[]) as rows(cid,name)",
      [cids,['앞 가',' 가 나','가']]);
    const read=async(q,field,limit,after='0')=>{
      const route='/api/v2/search?'+new URLSearchParams({q,mode:'autocomplete',field,limit,after});
      const full=await request(route),light=await request(route+'&view=suggestions');
      const key=field==='name'?'matchedNames':'matchedNumbers';
      assert.equal(light.status,200);
      assert.deepEqual(light.body,{success:true,cards:full.body.cards.map(card=>({cid:card.cid,name:card.name,[key]:card[key]})),next:full.body.next});
      return light.body;
    };
    const first=await read('ㄱ','name',2);
    assert.deepEqual(first.cards.map(card=>card.cid),[String(cids[2]),String(cids[1])]);
    assert.ok(first.next);
    const next=await read('ㄱ','name',25,first.next);
    assert.ok(next.cards.some(card=>card.cid===String(cids[0])));
    assert.deepEqual((await read('QCAC-KR021','number',5)).cards.map(card=>card.cid),['4007']);
    assert.equal((await request('/api/v2/search?q=0&mode=autocomplete&view=suggestions')).status,400);
  } finally {
    await admin.query('delete from catalog.card_localizations where cid=any($1::integer[])',[cids]);
    await admin.query('delete from catalog.cards where cid=any($1::integer[])',[cids]);
  }
});
test('추천은 이름·번호 후보를 공통 정렬한 뒤 제한하고 정확 번호의 모든 연결을 조회한다', async () => {
  const cids = [906100, 906101, 906102, 906103, 906104, 906105];
  const pid = 'sorted-suggestions-fixture';
  const nameRows = [
    [cids[0], 'ko', '앞 정렬견본(가나)'],
    [cids[1], 'ko', '정렬견본(가나) 뒤'],
    [cids[2], 'ko', '정렬견본(가나)'],
    [cids[3], 'ko', '정렬견본(가나)'],
    [cids[3], 'ja', '検索見本(甲乙)'],
    [cids[4], 'en', 'zq-aCue [A]'],
    [cids[5], 'fr', 'ZQ-ACUE [a]'],
  ];
  const numberRows = [
    [cids[0], 'AS-ZQ-X01'], [cids[1], 'ZQ-X 01'], [cids[2], 'ZQ-X01'],
    [cids[3], 'ZQ-X01'], [cids[4], 'ZQ-X'], [cids[5], 'ZQ-ACUE00'],
  ];
  const names = nameRows.map(([cid,, value]) => ({ type: 'name', value, cid: String(cid) }));
  const combined = names.filter(({cid, value}) => cid !== String(cids[3]) || value !== '정렬견본(가나)')
    .map(item => item.value === '정렬견본(가나)' ? {type:'name',value:item.value} : item);
  const numbers = numberRows.filter(([cid]) => cid !== cids[3])
    .map(([cid,value]) => value === 'ZQ-X01' ? {type:'number',value} : {type:'number',value,cid:String(cid)});
  const search = params => request('/api/v2/search?' + new URLSearchParams({ mode: 'autocomplete', view: 'candidates', ...params }));
  try {
    await admin.query("insert into catalog.cards(cid,card_type) select cid,'Monster' from unnest($1::integer[]) as cid", [cids]);
    await admin.query(`insert into catalog.card_localizations(cid,locale,name)
      select * from unnest($1::integer[],$2::text[],$3::text[])`, [0,1,2].map(index => nameRows.map(row => row[index])));
    await admin.query("insert into catalog.packs(pid,locale,name) values($1,'ko','정렬 시험')", [pid]);
    await admin.query("insert into catalog.pack_cards(pid,locale,cid) select $1,'ko',cid from unnest($2::integer[]) as cid", [pid,cids]);
    await admin.query(`insert into catalog.card_printings(cid,pid,locale,number,number_status)
      select cid,$1,'ko',number,'known' from unnest($2::integer[],$3::text[]) as rows(cid,number)`,
      [pid,...[0,1].map(index => numberRows.map(row => row[index]))]);
    await addSearchVariants(pid);

    for (const [q, field, candidates] of [
      ['정 렬견본(가나)'.normalize('NFD'), 'name', names],
      ['ㅈㄹㄱㅂ', 'name', names],
      ['ㅈ', 'name', [...names, {type:'name',value:'쌍둥이 자매 엘프',cid:'4538'}]],
      ['ㄱ', undefined, [...combined, {type:'name',value:'명왕결계파',cid:'14742'}]],
      ['検索見本(甲', 'name', names],
      ['zQ-Acue [A]', 'name', names],
      ['ZQ-X', 'number', numbers],
      ['ZQ-X 01', 'number', numbers],
      ['정렬견본(가나)', undefined, combined],
      ['zq-acue', undefined, [...combined, ...numbers]],
    ]) {
      for (const limit of [2, 8]) {
        const expected = rankSuggestions(q, candidates, limit);
        assert.ok(expected.length, q);
        const result = await search({q, limit, ...(field ? {field} : {})});
        assert.equal(result.status, 200, q);
        assert.deepEqual(result.body, {success:true,suggestions:expected}, q);
      }
    }
    const cardRoute = '/api/v2/search?' + new URLSearchParams({
      mode:'autocomplete',view:'number-cards',field:'number',q:'zq-x 01',locale:'ja',limit:1,
    });
    let after = '0';
    const links = [];
    do {
      const result = await request(cardRoute + '&after=' + after);
      assert.equal(result.status, 200);
      links.push(...result.body.cards);
      after = result.body.next;
    } while (after);
    assert.deepEqual(links, [
      {cid:String(cids[1]),name:'정렬견본(가나) 뒤'},
      {cid:String(cids[2]),name:'정렬견본(가나)'},
      {cid:String(cids[3]),name:'検索見本(甲乙)'},
    ]);
    assert.equal((await request('/api/v2/environment')).body.cardSuggestionVersion, 1);
    assert.equal((await search({q:'ZQ-X',after:906100})).status, 400);
    assert.equal((await search({q:'ZQ-X',limit:26})).status, 400);
    assert.equal((await search({q:'ZQ-X',view:'number-cards'})).status, 400);
  } finally {
    await removeSearchVariants(pid);
    await admin.query('delete from catalog.card_printings where pid=$1', [pid]);
    await admin.query('delete from catalog.pack_cards where pid=$1', [pid]);
    await admin.query('delete from catalog.packs where pid=$1', [pid]);
    await admin.query('delete from catalog.card_localizations where cid=any($1::integer[])', [cids]);
    await admin.query('delete from catalog.cards where cid=any($1::integer[])', [cids]);
  }
});
test('rarity-artwork pairs and language-scoped artwork IDs stay distinct',async()=>{
  const elf=(await request('/api/v2/cards/4538')).body.card;
  const shared=elf.artworks.find(a=>a.sources.some(s=>s.locale==='ja'&&s.ciid===1));
  assert.ok(shared.sources.some(s=>s.locale==='ko'&&s.ciid===3));assert.ok(!shared.sources.some(s=>s.locale==='ko'&&s.ciid===1));
  assert.deepEqual([...shared.locales].sort(),['ja','ko']);
  const blue=(await request('/api/v2/cards/4007')).body.card;
  const ur=blue.variants.filter(v=>v.rarityId==='3'&&v.printingId===blue.printings.find(p=>p.number==='QCAC-KR021').id);
  assert.equal(ur.length,1);assert.equal(ur[0].sourceCiid,3);
  const list=await request('/api/v2/catalog?q=PC1-001');assert.equal(list.body.cards[0].cid,'4499');assert.ok(Array.isArray(list.body.cards[0].variants));
});
test('idempotent add returns only the changed item; conflicting replay is rejected',async()=>{
  const body={requestId:randomUUID(),action:'add',variantId:a.items[0].variantId,locationId:a.locations[0].id,quantity:3};
  const first=await request('/api/v2/inventory/commands',{method:'POST',token:a.token,body});
  assert.equal(first.status,200);assert.equal(first.body.changed.length,1);assert.equal(first.body.changed[0].quantity,'5');assert.equal(first.body.revision,'1');
  const again=await request('/api/v2/inventory/commands',{method:'POST',token:a.token,body});assert.equal(again.body.replayed,true);assert.equal(again.body.revision,'1');
  const conflict=await request('/api/v2/inventory/commands',{method:'POST',token:a.token,body:{...body,quantity:4}});assert.equal(conflict.status,409);
  const current=(await request('/api/v2/bootstrap',{token:a.token})).body;assert.equal(current.summary.quantity,'5');
});
test('cross-account item and location references are rejected by API and RLS',async()=>{
  const badLocation=await command(a,{action:'add',variantId:a.items[0].variantId,locationId:b.locations[0].id,quantity:1});assert.equal(badLocation.status,404);
  const badItem=await command(a,{action:'discard',itemId:b.items[0].id,quantity:1});assert.equal(badItem.status,404);
  await app.database.withUser(a.profile.userId,async client=>{
    assert.equal((await client.query('select id from app.inventory_items where id=$1',[b.items[0].id])).rowCount,0);
  });
  await assert.rejects(app.database.withUser(a.profile.userId,client=>client.query('insert into app.storage_locations(user_id,name,position,location_number) values($1,$2,99,99)',[b.profile.userId,'접근 거부'])),{code:'42501'});
});
test('concurrent discard cannot overdraw inventory and each success is atomic',async()=>{
  const results=await Promise.all([1,2].map(()=>command(b,{action:'discard',itemId:b.items[0].id,quantity:2})));
  assert.equal(results.filter(r=>r.status===200).length,1);assert.equal(results.filter(r=>r.status===404||r.status===409).length,1);
  const current=(await request('/api/v2/bootstrap',{token:b.token})).body;assert.equal(current.summary.quantity,'0');assert.equal(current.items.length,0);
});
test('move conserves totals; failed requests roll back both item mutations',async()=>{
  const current=(await request('/api/v2/bootstrap',{token:a.token})).body;const item=current.items[0];
  const r=await command(a,{action:'move',itemId:item.id,locationId:a.locations[1].id,quantity:2});assert.equal(r.status,200);assert.equal(r.body.summary.quantity,'5');assert.equal(r.body.changed.length,2);
  const fail=await command(a,{action:'move',itemId:item.id,locationId:a.locations[1].id,quantity:99});assert.equal(fail.status,409);
  const check=(await request('/api/v2/bootstrap',{token:a.token})).body;assert.equal(check.summary.quantity,'5');
});
test('unnumbered cards can be owned independently and old inactive variants remain movable',async()=>{
  const blue=(await request('/api/v2/cards/4007')).body.card;
  const variants=blue.variants.filter(v=>blue.printings.some(p=>p.id===v.printingId&&p.number===null));assert.equal(variants.length,2);
  for(const variant of variants)assert.equal((await command(a,{action:'add',variantId:variant.id,locationId:a.locations[0].id,quantity:1})).status,200);
  await admin.query('update catalog.printing_variants set is_active=false where id=$1',[variants[0].id]);
  try {
    assert.equal((await command(a,{action:'add',variantId:variants[0].id,locationId:a.locations[0].id,quantity:1})).status,409);
    const current=(await request('/api/v2/bootstrap',{token:a.token})).body;
    const old=current.items.find(i=>i.variantId===variants[0].id);assert.equal(old.isActive,false);
    const moved=await command(a,{action:'move',itemId:old.id,locationId:a.locations[1].id,quantity:1});
    assert.equal(moved.status,200);
    const target=moved.body.changed.find(i=>i.variantId===old.variantId && i.locationId===a.locations[1].id);
    assert.equal((await command(a,{action:'discard',itemId:target.id,quantity:1})).status,200);
  } finally {
    await admin.query('update catalog.printing_variants set is_active=true where id=$1',[variants[0].id]);
  }
});
test('unresolved legacy item can move and discard without guessing its printing',async()=>{
  const row=(await admin.query(`insert into app.inventory_items(user_id,location_id,quantity,unresolved_details) values($1,$2,2,$3) returning id`,
    [a.profile.userId,a.locations[0].id,{name:'미매칭 보유 카드',number:'과거 입력',rarity:'원문 레어도',illustration:'원문 그림'}])).rows[0];
  const moved=await command(a,{action:'move',itemId:row.id,locationId:a.locations[1].id,quantity:1});assert.equal(moved.status,200);
  assert.equal(moved.body.changed.filter(i=>i.variantId===null).length,2);
  const kept=(await admin.query('select unresolved_details from app.inventory_items where id=$1',[row.id])).rows[0];assert.equal(kept.unresolved_details.illustration,'원문 그림');
  assert.equal((await command(a,{action:'discard',itemId:row.id,quantity:1})).status,200);
});
test('foreign-card artwork is rejected at SQL level',async()=>{
  await assert.rejects(admin.query("insert into catalog.printing_variants(printing_id,rarity_id,artwork_source_id) select 1,1,id from catalog.artwork_sources where cid=4538 and locale='ja' and official_ciid=1"),{code:'23514'});
});
test('input, origin and API role boundaries fail closed',async()=>{
  assert.equal((await command(a,{action:'add',variantId:a.items[0].variantId,locationId:a.locations[0].id,quantity:-1})).status,400);
  assert.equal((await request('/api/v2/demo/session',{method:'POST',body:null})).status,400);
  assert.equal((await request('/api/v2/demo/session',{method:'POST',body:{},headers:{Origin:'https://untrusted.invalid'}})).status,403);
  assert.equal((await request('/api/v2/cards/2147483648')).status,400);
  assert.equal((await request('/api/v2/demo/session',{method:'POST',body:{data:'x'.repeat(17000)}})).status,413);
  await assert.rejects(app.database.pool.query("update catalog.cards set atk=0 where cid=4007"),{code:'42501'});
  assert.throws(()=>configuration({DATABASE_URL:'postgres://postgres:example@database/demo',TRANSITION_AUTH_MODE:'firebase',FIREBASE_PROJECT_ID:'example'}));
  assert.throws(()=>configuration({DATABASE_URL:process.env.DATABASE_URL,TRANSITION_AUTH_MODE:'demo',TRANSITION_ENV:'production'}));
  const preview={TRANSITION_SESSION_SECRET:'local_test_only_signing_secret_32_characters',TRANSITION_AUTH_MODE:'demo',TRANSITION_ENV:'preview',SUPABASE_PROJECT_REF:'xeipznzgzvmybnsxavin',DATABASE_URL:'postgres://synapse_transition_api.xeipznzgzvmybnsxavin:example@aws-0-ap-northeast-2.pooler.supabase.com:6543/postgres?sslmode=require'};
  assert.equal(configuration(preview).mode,'demo');
  assert.throws(()=>configuration({...preview,SUPABASE_PROJECT_REF:'aaaaaaaaaaaaaaaaaaaa'}));
  assert.throws(()=>configuration({...preview,DATABASE_URL:preview.DATABASE_URL.replace('?sslmode=require','')}));
});

test('공지 읽음은 인증 계정에만 병합·복원되고 기존 설정과 타 계정은 보존한다',async()=>{
 const first='2026.11.04T12:00',second='2026.11.04T12:01';
 const post=body=>request('/api/v2/preferences',{method:'POST',token:a.token,body});
 assert.equal((await request('/api/v2/preferences',{method:'POST',body:{readNotices:[first]}})).status,401);
 const original=(await request('/api/v2/bootstrap',{token:a.token})).body.preferences;
 assert.deepEqual(original.readNotices,[]);
 const responses=await Promise.all([post({readNotices:[first]}),post({readNotices:[second]})]);
 assert.ok(responses.every(r=>r.status===200));
 const restored=(await request('/api/v2/bootstrap',{token:a.token})).body.preferences;
 assert.deepEqual([...restored.readNotices].sort(),[first,second]);assert.equal(restored.theme,original.theme);assert.equal(restored.isDetailMode,original.isDetailMode);
 assert.deepEqual((await request('/api/v2/bootstrap',{token:b.token})).body.preferences.readNotices,[]);
 for(const readNotices of [null,'invalid',[null],['2026.11.04-제목'],Array(9).fill(first)]) assert.equal((await post({readNotices})).status,400);
 assert.equal((await post({user_id:b.profile.userId,readNotices:[first]})).status,400);
 assert.equal((await post({theme:'dark'})).status,200);
 assert.deepEqual([...(await request('/api/v2/bootstrap',{token:a.token})).body.preferences.readNotices].sort(),[first,second]);
 const window=['2026.04.01T09:00',...Array.from({length:7},(_,i)=>`2026.09.0${i+1}T00:00`)];
 assert.equal((await post({readNotices:window})).status,200);
 assert.deepEqual([...(await request('/api/v2/bootstrap',{token:a.token})).body.preferences.readNotices].sort(),[...window].sort());
});

test('온보딩 진행은 본인 설정에만 병합·복원되고 다른 설정과 타 계정을 보존한다',async()=>{
 const post=body=>request('/api/v2/preferences',{method:'POST',token:a.token,body});
 const initial=(await request('/api/v2/bootstrap',{token:a.token})).body;assert.equal(initial.practiceOnboarding,true);
 const original=initial.preferences;assert.deepEqual(original.onboarding,{});
 const updates=await Promise.all([post({onboarding:{home:true}}),post({onboarding:{add:true,location:true,search:true,settings:true}})]);assert.ok(updates.every(r=>r.status===200));
 const restored=(await request('/api/v2/bootstrap',{token:a.token})).body.preferences;
 assert.deepEqual(restored.onboarding,{home:true,add:true,location:true,search:true,settings:true});assert.deepEqual(restored.readNotices,original.readNotices);assert.equal(restored.theme,original.theme);
 assert.deepEqual((await request('/api/v2/bootstrap',{token:b.token})).body.preferences.onboarding,{});
 for(const onboarding of [null,[],{unknown:true},{add:'yes'},{constructor:true}])assert.equal((await post({onboarding})).status,400);
 assert.equal((await request('/api/v2/preferences',{method:'POST',body:{onboarding:{home:true}}})).status,401);
 assert.equal((await post({onboarding:{home:false}})).status,200);
 assert.deepEqual((await request('/api/v2/bootstrap',{token:a.token})).body.preferences.onboarding,{home:false,add:true,location:true,search:true,settings:true});
});

test('문의 접수, 운영진 전용 조회와 공유 확인, 권한 회수',async t=>{
  const path='/api/v2/inquiries';
  const user=await demo(), staff=await demo();
  t.after(()=>admin.query("delete from app.support_inquiries where user_id=$1",[user.profile.userId]));
  const post=(session,body,suffix='')=>request(path+suffix,{method:'POST',token:session.token,body});
  const read=(session,suffix='')=>request(path+suffix,{token:session.token});
  const message='<img src=x>\n문의 내용';
  assert.equal((await request(path)).status,401);
  for(const body of [{message:'  '},{message:'가'.repeat(2001)},{message,user_id:staff.profile.userId}])
    assert.equal((await post(user,body)).status,400);
  assert.equal((await post(user,{message})).status,201);
  assert.equal((await post(user,{message})).status,429);
  assert.equal((await read(user)).status,403);
  assert.equal((await read(user,'/status')).status,403);
  const original=authentication.currentAccount;
  t.after(()=>{authentication.currentAccount=original;});
  let role='admin';
  authentication.currentAccount=async uid=>({uid,customClaims:{role:uid===staff.profile.userId?role:'none'}});
  assert.deepEqual((await read(staff,'/status')).body,{success:true,pending:true});
  const item=(await read(staff)).body.items[0];
  assert.equal(item.message,message);
  assert.equal(item.nickname,'체험 계정');
  const confirm=session=>post(session,{id:item.id},'/confirm');
  assert.equal((await confirm(user)).status,403);
  role='owner';
  assert.equal((await confirm(staff)).status,200);
  assert.equal((await read(staff,'/status')).body.pending,false);
  assert.deepEqual((await read(staff)).body.items,[]);
  assert.ok((await read(staff,'?filter=all')).body.items[0].confirmedAt);
  role='none';
  assert.equal((await read(staff)).status,403);
});
