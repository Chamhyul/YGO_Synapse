'use strict';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const {randomBytes,createHash}=require('node:crypto');
const {Pool}=require('pg');
const {FieldValue}=require('firebase-admin/firestore');
const {open}=require('../../integration/user-migration/connection.cjs');
const {createServer}=require('../../transition/api/server.cjs');
const {configuration}=require('../../transition/api/config.cjs');
const {createUserInventoryWriterBinding}=require('../services/userInventoryWriterRepository');
const {digestImport}=require('../services/inventoryImportRequests');
const {processAddCards}=require('../utils/inventoryStorage');
const {encodeKey}=require('../services/user-storage/codec');
const {inheritImportReceipts}=require('../services/supabaseImportReceiptCutover');

const id=()=>randomBytes(16).toString('hex');

test('보관된 파일 영수증과 현재 시트 영수증을 대조한 뒤에만 새 가져오기를 연다',async()=>{
  const url=new URL(process.env.TEST_ADMIN_DATABASE_URL);
  assert.equal(url.hostname,'database-test');
  assert.equal(url.pathname,'/demo_synapse_transition_test');
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'emulators:9099');
  assert.equal(process.env.GCLOUD_PROJECT,'demo-user-migration');
  const forRole=user=>{const copy=new URL(url);copy.username=user;return copy.href;};
  const admin=new Pool({connectionString:url.href});
  const pool=new Pool({connectionString:forRole('synapse_import_receipt_api')});
  const runId=id(), connection=open(runId), uid='synthetic-import-cutover', other='synthetic-import-other';
  let app;
  try {
    await admin.query("create role synapse_import_receipt_api login password 'local_test_only' in role synapse_import_receipt_importer");
    const binding=createUserInventoryWriterBinding({db:connection.db,database:connection.targetDatabase,bucket:connection.bucket,
      FieldValue,runId,config:connection.config,migration:{prepareInventoryV2:async()=>{},
        inventoryMigrationStatus:()=>({status:'complete',pendingCount:0,unresolvedCount:0,retryAt:0})}});
    await binding.initialize();
    const password='synthetic-test-password';
    for(const user of [uid,other])await connection.auth.createUser({uid:user,email:user+'@example.invalid',password});
    async function token(user){
      const reply=await fetch('http://emulators:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic',{
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:user+'@example.invalid',password,returnSecureToken:true}),
      });
      assert.equal(reply.status,200);
      return (await reply.json()).idToken;
    }
    const originalToken=await token(uid), otherToken=await token(other);
    const file={importRequestId:id(),data:[{name:'합성 카드',no:'SYN-001',qty:4,loc:'합성 위치',rare:'N',illust:'1'}]};
    const sheet={importRequestId:id(),spreadsheetId:'S'.repeat(30),fingerprint:'c'.repeat(64)};
    const repo=binding.inventoryRepository;
    async function legacyImport(source,body,qty){
      return repo.withImportAttempt(uid,body.importRequestId,digestImport(source,body),async()=>{
        let updatedItems;
        const result=()=>({success:true,importedCount:1,importedQty:qty,updatedItems});
        await repo.updateInventoryWithRetry(uid,value=>{
          updatedItems=processAddCards(value,{'SYN-001':{name:'합성 카드',items:[{rarity:'N',loc:'합성 위치',qty,illustration:'1'}]}});
        },3,{importResult:result});
        return result();
      });
    }
    const fileResult=await legacyImport('file',file,4);
    await binding.transition.compact({limit:32});
    const previous=await binding.transition.route();
    await binding.transition.copy(previous);
    await binding.transition.drain(previous);
    await binding.transition.activate(previous);
    const sheetResult=await legacyImport('sheet',sheet,3);
    const route=await binding.transition.route();
    assert.equal(route.backend,'rtdb');
    assert.equal((await repo.downloadInventory(uid)).data.amount,7);
    const options={transition:binding.transition,backend:route.backend,epoch:route.epoch,pool};
    const preview=await inheritImportReceipts(options);
    assert.equal(preview.completed,2);
    assert.ok(preview.archivedOperations>=1);
    assert.ok(preview.retainedOperations>=1);
    const apply=()=>inheritImportReceipts({...options,apply:true,writersDrained:true});
    await assert.rejects(apply(),{code:'WRITER_IMPORT_SOURCE_NOT_DRAINED'});
    await binding.transition.drain(route);

    const operationId=createHash('sha256').update(JSON.stringify(['inventory-import-v1',uid,file.importRequestId])).digest('hex').slice(0,32);
    const archived=connection.targetDatabase.ref(`profileWriterHistory/${encodeKey(runId)}/operations/${encodeKey(operationId)}`);
    const raw=(await archived.get()).val();
    assert.ok(raw);
    await archived.remove();
    try { await assert.rejects(apply(),{code:'WRITER_HISTORY_CONFLICT'}); }
    finally { await archived.set(raw); }
    await assert.rejects(apply(),{code:'IMPORT_CUTOVER_SUBJECT_MISSING'});
    assert.equal((await admin.query('select * from app.inventory_import_receipts')).rowCount,0);
    assert.equal((await admin.query('select verified from app.import_receipt_coverage')).rows[0].verified,false);

    for(const user of [uid,other]){
      await admin.query('insert into app.user_subjects(user_id) values($1)',[user]);
      await admin.query("insert into app.inventory_heads(user_id,state,revision,generation,next_location_number) values($1,'active',5,2,2)",[user]);
    }
    for (const table of ['user_inventory_cutover','membership_cutover']) {
      await admin.query(`insert into app.${table}(run_id,backend,epoch,report) values($1,$2,$3,'{}')`,[runId,route.backend,route.epoch]);
    }
    const {rows:[location]}=await admin.query("insert into app.storage_locations(user_id,name,position,location_number) values($1,'합성 위치',1,1) returning id",[uid]);
    await admin.query(`insert into app.inventory_items(user_id,location_id,quantity,unresolved_details) values($1,$2,7,$3)`,
      [uid,location.id,{name:'합성 카드',number:'SYN-001',rarity:'N',illustration:'1'}]);
    const quantity=async()=>Number((await admin.query('select sum(quantity) as qty from app.inventory_items where user_id=$1',[uid])).rows[0].qty);
    let sheetReads=0;
    const config=configuration({TRANSITION_AUTH_MODE:'firebase',TRANSITION_ENV:'test',FIREBASE_PROJECT_ID:'demo-user-migration',
      DATABASE_URL:forRole('synapse_transition_api')});
    app=createServer({config,authentication:{verify:async header=>(await connection.auth.verifyIdToken(header.slice(7),true)).uid},
      readSheet:async()=>{sheetReads++;throw Error('기존 시트 재전송은 읽지 않아야 한다.');}});
    await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
    async function call(source,body,{get=false,fingerprint=digestImport(source,body),authorization=originalToken}={}){
      const path=source==='file'?'migrateFromData':'migrateFromSheet';
      const query=new URLSearchParams({importRequestId:body.importRequestId,importFingerprint:fingerprint,importGeneration:'2'});
      const reply=await fetch('http://127.0.0.1:'+app.server.address().port+'/api/v2/'+path+'?'+query,{
        method:get?'GET':'POST',headers:{Authorization:'Bearer '+authorization,'Content-Type':'application/json'},
        body:get?undefined:JSON.stringify(body),
      });
      return {status:reply.status,body:await reply.json()};
    }
    const freshFile={...file,importRequestId:id()},freshSheet={...sheet,importRequestId:id()};
    for(const [source,body] of [['file',freshFile],['sheet',freshSheet]]){
      assert.deepEqual(await call(source,body),{status:503,body:{success:false,code:'CUTOVER_WRITE_UNAVAILABLE'}});
      assert.equal((await call(source,body,{get:true})).status,503);
    }
    await assert.rejects(app.database.withUser(uid,client=>client.query(`insert into app.inventory_import_receipts
      (user_id,operation_id,fingerprint,status,bound_generation) values($1,$2,$3,'reserved',2)`,[uid,id(),'a'.repeat(64)])),{code:'42501'});
    assert.equal(sheetReads,0);
    const [a,b]=await Promise.all([apply(),apply()]);
    assert.deepEqual([a.status,b.status].sort(),['already_applied','applied']);
    await admin.query('insert into app.admin_session_cutover(source_run_id,source,source_epoch,imported) values($1,$2,$3,0)',[runId,route.backend,route.epoch]);
    await admin.query('insert into app.card_api_cutover(run_id,backend,epoch,imported) values($1,$2,$3,0)',[runId,route.backend,route.epoch]);
    await admin.query('insert into app.transition_release(run_id,backend,epoch,review_digest) values($1,$2,$3,$4)',[runId,route.backend,route.epoch,'a'.repeat(64)]);
    await admin.query('update app.membership_cutover set epoch=epoch+1');
    assert.deepEqual(await call('file',freshFile),{status:503,body:{success:false,code:'CUTOVER_WRITE_UNAVAILABLE'}});
    await admin.query('update app.membership_cutover set epoch=epoch-1');
    await assert.rejects(app.database.pool.query('select report from app.membership_cutover'),{code:'42501'});
    const results=await Promise.all([call('file',file),call('sheet',sheet),call('sheet',sheet)]);
    assert.deepEqual(results,[{status:200,body:fileResult},{status:200,body:sheetResult},{status:200,body:sheetResult}]);
    assert.equal(sheetReads,0);
    assert.equal(await quantity(),7);
    assert.equal((await call('file',file,{get:true})).body.importRequest.status,'completed');
    assert.equal((await call('file',file,{fingerprint:'b'.repeat(64)})).status,409);
    assert.equal((await call('file',file,{get:true,authorization:otherToken})).body.importRequest.status,'missing');
    assert.equal((await call('file',freshFile)).status,200);
    assert.equal(await quantity(),11);
    assert.deepEqual(await call('file',file),{status:200,body:fileResult});
    assert.equal(await quantity(),11);
  } finally {
    await app?.close();
    await Promise.all([admin.end(),pool.end(),connection.close()]);
  }
});
