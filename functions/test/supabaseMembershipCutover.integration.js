'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomBytes } = require('node:crypto');
const { Pool } = require('pg');
const { FieldValue } = require('firebase-admin/firestore');
const { open } = require('../../integration/user-migration/connection.cjs');
const { createServer } = require('../../transition/api/server.cjs');
const { configuration } = require('../../transition/api/config.cjs');
const { createUserInventoryWriterBinding } = require('../services/userInventoryWriterRepository');
const { createMembershipCsvService } = require('../services/membershipCsvService');
const { createMembershipDriveSync } = require('../services/membershipDriveSync');
const { createSupabaseYoutubeRoster } = require('../services/supabaseYoutubeRoster');
const { inheritMembership } = require('../services/supabaseMembershipCutover');

const id = () => randomBytes(16).toString('hex');

test('Firestore와 RTDB의 기존 멤버십과 활성 명단을 같은 Firebase UID로 승계한다', async t => {
  const url = new URL(process.env.TEST_ADMIN_DATABASE_URL);
  assert.equal(url.hostname,'database-test');
  assert.equal(url.pathname,'/demo_synapse_transition_test');
  assert.equal(process.env.GCLOUD_PROJECT,'demo-user-migration');
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'emulators:9099');
  const roleUrl = user => { const copy=new URL(url); copy.username=user; return copy.href; };
  const db=new Pool({connectionString:url.href});
  const importer=new Pool({connectionString:roleUrl('synapse_membership_import_api')});
  const publisher=new Pool({connectionString:roleUrl('synapse_cutover_roster')});
  try {
    await db.query("create role synapse_membership_import_api login password 'local_test_only' in role synapse_membership_importer");
    await db.query("create role synapse_cutover_roster login password 'local_test_only' in role synapse_roster_publisher");
    for (const backend of ['legacy','rtdb']) await t.test(backend,async()=>{
      await db.query('truncate app.membership_cutover, app.user_memberships, app.youtube_roster_members, app.youtube_roster_operations, app.youtube_roster_state');
      const runId=id(), connection=open(runId), {auth}=connection;
      let app;
      try {
        const binding=createUserInventoryWriterBinding({
          db:connection.db,database:connection.targetDatabase,bucket:connection.bucket,FieldValue,runId,config:connection.config,
          migration:{prepareInventoryV2:async()=>{},inventoryMigrationStatus:()=>({status:'complete'})},
        });
        await binding.initialize();
        const channel='UC'+'A'.repeat(22), former='UC'+'B'.repeat(22);
        const member={channelId:channel,memberName:'합성 회원',levelName:'합성 등급'};
        const sourceCsv=createMembershipCsvService({store:binding.membershipCsv});
        const actor='drivecsv1:'+'a'.repeat(16)+':'+'b'.repeat(32)+':100';
        if (backend==='legacy') {
          const body={members:[member]};
          await sourceCsv.apply({...body,...await sourceCsv.preview(body),operationId:id()},actor);
        } else {
          await connection.db.collection('membership_csv_users').doc(channel).set({...member,updatedAt:100});
          const initial=await binding.transition.route();
          await binding.transition.copy(initial);
          await binding.transition.drain(initial);
          await binding.transition.activate(initial);
        }
        const route=await binding.transition.route();
        assert.equal(route.backend,backend);
        const active=await binding.membershipCsv.read();
        const uid=Object.fromEntries(['discord','youtube','former','unknown','none','unverified','account','inventory'].map(k=>[k,backend+'-'+k]));
        const password='synthetic-test-password';
        for (const value of Object.values(uid)) await auth.createUser({uid:value,email:value+'@example.invalid',password});
        await auth.setCustomUserClaims(uid.account,{role:'admin',other:'keep'});
        const checked=(provider,key,value,status='active',levelName='합성 등급')=>({status,type:provider==='youtube'?'csv':provider,
          verificationVersion:2,verificationProvider:provider,[key]:value,lastChecked:100,levelName});
        const old={
          discord:checked('discord','discordId','123456789012345678'),
          youtube:checked('youtube','userChannelId',channel),
          former:checked('youtube','userChannelId',former,'none','일반'),
          unknown:undefined,none:{status:'none',type:'none'},unverified:{status:'active',type:'discord',discordId:'987654321098765432'},
          account:{status:'active',type:'account',levelName:'관리자'},
        };
        async function save(name,membership) {
          const adapter=binding.profileAdapters[backend], key='fs/users/'+uid[name];
          const entry=await adapter.read(key);
          await adapter.apply(id(),{key,exists:true,token:entry.token,value:{settings:membership===undefined?{}:{membership}}},entry);
        }
        for(const [name,membership] of Object.entries(old))await save(name,membership);
        const plan={binding,backend,epoch:route.epoch,pool:importer};
        const apply=()=>inheritMembership({...plan,apply:true,writersDrained:true});
        await save('youtube',{...old.youtube,levelName:'다른 합성 등급'});
        assert.equal((await inheritMembership(plan)).rosterConflicts,1);
        await save('youtube',old.youtube);
        const preview=await inheritMembership(plan);
        assert.deepEqual(preview,{status:'preview',scanned:7,memberships:6,discord:1,youtube:2,none:4,unknown:1,
          requiresVerification:1,rosterMembers:1,rosterConflicts:0});
        await assert.rejects(apply(),{code:'MEMBERSHIP_CUTOVER_SOURCE_NOT_DRAINED'});
        await binding.transition.drain(route);
        await assert.rejects(apply(),{code:'MEMBERSHIP_CUTOVER_SUBJECT_MISSING'});
        const count=async()=>Number((await db.query('select count(*) from app.user_memberships')).rows[0].count);
        assert.equal(await count(),0);
        assert.equal((await db.query('select * from app.youtube_roster_state')).rowCount,0);
        for(const value of Object.values(uid)){
          await db.query('insert into app.user_subjects(user_id) values($1)',[value]);
          await db.query("insert into app.inventory_heads(user_id,state) values($1,'active')",[value]);
        }
        const results=await Promise.all([apply(),apply()]);
        assert.deepEqual(results.map(item=>item.status).sort(),['already_applied','applied']);
        assert.equal(await count(),6);
        await assert.rejects(importer.query('insert into app.user_memberships(user_id,status) values($1,$2)',[uid.inventory,'none']),{code:'42501'});
        assert.deepEqual((await auth.getUser(uid.account)).customClaims,{role:'admin',other:'keep'});
        assert.equal((await db.query('select * from app.membership_claims_pending')).rowCount,0);
        assert.deepEqual((await binding.profileAdapters[backend].read('fs/users/'+uid.discord)).value.settings.membership,old.discord);

        const roster=createSupabaseYoutubeRoster({pool:publisher,auth});
        const target=await roster.store.read();
        assert.equal(target.revision,active.revision);
        assert.equal(target.updatedAt,active.updatedAt);
        assert.deepEqual(target.members,[member]);
        if(backend==='legacy')assert.equal((await roster.store.status(target.revision)).actor,actor);
        const drive=createMembershipDriveSync({store:roster.store,folderId:'synthetic-folder',drive:{
          latest:async()=>({signature:'c'.repeat(64),modifiedAt:99}),download:()=>assert.fail('older roster must be skipped'),
        }});
        assert.equal((await drive()).status,'older');

        const config=configuration({TRANSITION_AUTH_MODE:'firebase',TRANSITION_ENV:'test',
          FIREBASE_PROJECT_ID:'demo-user-migration',DATABASE_URL:roleUrl('synapse_transition_api')});
        app=createServer({config,authentication:{
          async verify(header){return (await auth.verifyIdToken(header.slice(7),true)).uid;},
        }});
        await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
        for(const [name,value] of Object.entries(uid)){
          const signIn=await fetch('http://emulators:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic',{
            method:'POST',headers:{'content-type':'application/json'},
            body:JSON.stringify({email:value+'@example.invalid',password,returnSecureToken:true}),
          });
          assert.equal(signIn.status,200);
          const {idToken}=await signIn.json();
          const reply=await fetch('http://127.0.0.1:'+app.server.address().port+'/api/v2/membership',{headers:{Authorization:'Bearer '+idToken}});
          assert.equal(reply.status,200);
          const provider=name==='discord'?'discord':['youtube','former'].includes(name)?'youtube':null;
          const status=['discord','youtube'].includes(name)?'active':['unknown','inventory'].includes(name)?'unknown':'none';
          assert.deepEqual((await reply.json()).membership,{provider,status,levelName:status==='active'?'합성 등급':null});
        }
        const {rows:links}=await db.query('select user_id,provider_account_id from app.user_memberships where provider is not null order by user_id');
        assert.deepEqual(links.map(row=>row.provider_account_id),['123456789012345678',former,channel]);
      } finally { await app?.close(); await connection.close(); }
    });
  } finally { await Promise.all([db.end(),importer.end(),publisher.end()]); }
});
