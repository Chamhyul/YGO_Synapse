'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {randomBytes} = require('node:crypto');
const {Pool} = require('pg');
const {FieldValue,Timestamp} = require('firebase-admin/firestore');
const {open} = require('../../integration/user-migration/connection.cjs');
const {createServer} = require('../../transition/api/server.cjs');
const {configuration} = require('../../transition/api/config.cjs');
const {createUserInventoryWriterBinding} = require('../services/userInventoryWriterRepository');
const {emptyInventory} = require('../services/userInventoryWriterAdapters');
const {processAddCards} = require('../utils/inventoryStorage');
const {inheritUserInventory} = require('../services/supabaseUserInventoryCutover');

test('기존 원본의 회원과 인벤토리를 같은 Firebase UID로 승계한다',async t=>{
  const url = new URL(process.env.TEST_ADMIN_DATABASE_URL);
  assert.equal(url.hostname,'database-test');
  assert.equal(url.pathname,'/demo_synapse_transition_test');
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'emulators:9099');
  assert.equal(process.env.GCLOUD_PROJECT,'demo-user-migration');
  const forRole = user => {const copy=new URL(url);copy.username=user;return copy.href;};
  const admin = new Pool({connectionString:url.href});
  const pool = new Pool({connectionString:forRole('synapse_user_inventory_import_api')});
  try {
    await admin.query("create role synapse_user_inventory_import_api login password 'local_test_only' in role synapse_user_inventory_importer");
    for (const backend of ['legacy','rtdb']) await t.test(backend,async()=>{
      const runId=randomBytes(16).toString('hex'), connection=open(runId);
      const uid=name=>backend+'-'+name;
      const profile=uid('profile'), empty=uid('empty'), deleted=uid('deleted'), erased=uid('profileless-deleted'),
        full=uid('full'), authOnly=uid('auth-only');
      let app;
      try {
        const binding=createUserInventoryWriterBinding({db:connection.db,database:connection.targetDatabase,bucket:connection.bucket,
          FieldValue,runId,config:connection.config,migration:{prepareInventoryV2:async()=>{},
            inventoryMigrationStatus:()=>({status:'complete',pendingCount:0,unresolvedCount:0,retryAt:0})}});
        await binding.initialize();
        // 사용 중인 RTDB 원본에도 기존 Storage 파일을 실제 전환해 네이티브 형식과 같은 결과를 확인한다.
        await connection.bucket.file('users/'+empty+'/inventory.json').save(JSON.stringify(emptyInventory()),{resumable:false});
        await connection.db.collection('users').doc(deleted).set({Nickname:'기존 회원',createdAt:Timestamp.fromMillis(1600000000000),
          registration:{completed:true,consent:{terms:'old-terms',acceptedAt:Timestamp.fromMillis(1600000000000)}},
          settings:{theme:'dark',isDetailMode:true,hideMembershipVerify:false,readNotices:['notice-1'],onboarding:{home:true}}});
        await connection.db.collection('users').doc(profile).set({});
        if (backend==='rtdb') {
          const route=await binding.transition.route();
          await binding.transition.copy(route);
          await binding.transition.drain(route);
          await binding.transition.activate(route);
        }
        const repository=binding.inventoryRepository;
        const write=async (user,groups)=>repository.updateInventoryWithRetry(user,value=>{processAddCards(value,groups);});
        const cards={'QCAC-KR021':{name:'푸른 눈의 백룡',cid:4007,items:[{rarity:'UR',loc:'바인더',qty:4,illustration:'3'}]},
          'UNKNOWN-1':{name:'미확정 합성 카드',cid:9999,items:[{rarity:'N',loc:'',qty:2,illustration:'1'}]}};
        await write(full,cards);
        await write(deleted,cards);
        await write(erased,cards);
        await repository.deleteInventory(deleted);
        await repository.deleteInventory(erased);
        for(const user of [profile,empty,deleted,erased,full,authOnly]) {
          await connection.auth.createUser({uid:user,email:user+'@example.invalid',password:'synthetic-only'});
          assert.equal(await binding.repository.isRegistered(user),[profile,empty,deleted,full].includes(user));
        }
        const route=await binding.transition.route();
        const options={binding,backend,epoch:route.epoch,pool};
        const preview=await inheritUserInventory(options);
        assert.deepEqual(preview,{status:'preview',subjects:5,profiles:2,profilelessMembers:2,active:2,empty:1,deleted:2,locations:2,items:2,quantity:'6'});
        assert.equal((await admin.query('select * from app.user_subjects')).rowCount,0);
        const apply=()=>inheritUserInventory({...options,apply:true,writersDrained:true});
        await assert.rejects(apply(),{code:'WRITER_ACCOUNT_SOURCE_NOT_DRAINED'});
        await binding.transition.drain(route);
        await admin.query("insert into app.user_subjects values('synthetic-existing')");
        await assert.rejects(apply(),{code:'USER_INVENTORY_CUTOVER_TARGET_NOT_EMPTY'});
        await admin.query("delete from app.user_subjects where user_id='synthetic-existing'");
        // 입력 오류로 이미 삽입된 회원도 롤백하고 이후 정상 적용을 허용한다.
        const source=binding.accountSources[backend], originalPage=source.page;
        source.page=async cursor=>{
          const page=await originalPage(cursor);
          async function* invalidInventory(){
            for await (const entry of page.entries) yield entry.key==='inventory/'+full
              ? {...entry,inventory:{...entry.inventory,amount:-1}} : entry;
          }
          return {...page,entries:invalidInventory()};
        };
        try {await assert.rejects(apply(),{code:'USER_INVENTORY_CUTOVER_INVALID_SOURCE'});}
        finally {source.page=originalPage;}
        assert.equal((await admin.query('select * from app.user_subjects')).rowCount,0);
        const runs=await Promise.all([apply(),apply()]);
        assert.deepEqual(runs.map(result=>result.status).sort(),['already_applied','applied']);
        assert.equal(runs[0].unresolved,1);
        await assert.rejects(pool.query("insert into app.user_subjects values('synthetic-after-seal')"),{code:'42501'});
        assert.deepEqual((await admin.query('select user_id,document_type,document_version from app.user_consents')).rows,
          [{user_id:deleted,document_type:'terms',document_version:'old-terms'}]);
        const state=(await admin.query('select state,revision::text,generation::text,next_location_number::text from app.inventory_heads where user_id=$1',[deleted])).rows[0];
        const original=await binding.inventories[backend].cutoverRead('inventory/'+deleted);
        assert.deepEqual(state,{state:'deleted',revision:String(original.revision),generation:String(original.generation),next_location_number:String(original.locationState.nextLocationId)});
        assert.equal((await admin.query('select user_id from app.user_profiles where user_id=$1',[empty])).rowCount,0);
        const config=configuration({TRANSITION_AUTH_MODE:'firebase',TRANSITION_ENV:'test',FIREBASE_PROJECT_ID:'demo-user-migration',
          DATABASE_URL:forRole('synapse_transition_api')});
        app=createServer({config,authentication:{verify:async header=>(await connection.auth.verifyIdToken(header.slice(7),true)).uid,
          verifyAppCheck:async token=>assert.equal(token,'synthetic-check')}});
        await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
        async function get(user,path) {
          const login=await fetch('http://emulators:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic',{
            method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:user+'@example.invalid',password:'synthetic-only',returnSecureToken:true})});
          assert.equal(login.status,200);
          const {idToken}=await login.json();
          const reply=await fetch('http://127.0.0.1:'+app.server.address().port+'/api/v2/'+path,
            {headers:{Authorization:'Bearer '+idToken,'X-Firebase-AppCheck':'synthetic-check'}});
          return {status:reply.status,body:await reply.json()};
        }
        for (const user of [profile,empty,deleted,full,erased,authOnly]) {
          assert.equal((await get(user,'registration')).body.registered,[profile,empty,deleted,full].includes(user));
        }
        const before=await get(profile,'bootstrap'), blank=await get(empty,'bootstrap'), removed=await get(deleted,'bootstrap');
        assert.deepEqual([before.body.inventoryState,blank.body.inventoryState,removed.body.inventoryState],['missing','active','deleted']);
        assert.deepEqual([before.body.hasProfile,blank.body.hasProfile,removed.body.hasProfile],[true,false,true]);
        assert.deepEqual([before.body.profile.userId,blank.body.profile.userId,removed.body.profile.userId],[profile,empty,deleted]);
        assert.deepEqual([blank.body.items,removed.body.items],[[],[]]);
        assert.equal(blank.body.profile.nickname,null);
        assert.equal(removed.body.generation,state.generation);
        assert.equal(removed.body.preferences.theme,'dark');
        assert.equal((await get(erased,'bootstrap')).status,403);
        const stock=(await get(full,'bootstrap')).body;
        assert.equal(stock.summary.quantity,'6');
        assert.deepEqual(stock.items.map(row=>[row.importDetails.number,row.quantity,row.variantId!==null,row.importDetails.cid]).sort(),
          [['QCAC-KR021','4',true,'4007'],['UNKNOWN-1','2',false,'9999']]);
        const stored=(await admin.query('select name,location_number::text from app.storage_locations where user_id=$1 order by location_number',[full])).rows;
        const originalFull=await binding.inventories[backend].cutoverRead('inventory/'+full);
        assert.deepEqual(stored,Object.entries(originalFull.locationState.locationNames).map(([key,name])=>({name,location_number:key.slice(1)})));
      } finally {
        await app?.close();
        await admin.query('truncate app.user_inventory_cutover,app.user_subjects cascade');
        await connection.close();
      }
    });
  } finally {await Promise.all([pool.end(),admin.end()]);}
});
