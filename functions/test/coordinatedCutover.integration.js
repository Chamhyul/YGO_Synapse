'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {randomBytes} = require('node:crypto');
const {Pool} = require('pg');
const {createServer} = require('../../transition/api/server.cjs');
const {configuration} = require('../../transition/api/config.cjs');
const {createAuthentication} = require('../../transition/api/auth.cjs');
const {open} = require('../../integration/user-migration/connection.cjs');
const {finalizeCutover} = require('../services/cutoverRelease');
const {registerCutoverGuards} = require('../services/cutoverWriteGate');
const {moveAdminSessions} = require('../services/adminSessionCutover');
const {createSupabaseCardApiAccess} = require('../services/supabaseCardApiAccess');

test('다섯 승계와 최종 대조가 끝날 때까지 전환 API·Firebase 진입점·예약 쓰기를 막는다', async()=>{
  const url=new URL(process.env.TEST_ADMIN_DATABASE_URL);
  assert.equal(url.hostname,'database-test');
  assert.equal(url.pathname,'/demo_synapse_transition_test');
  assert.equal(process.env.GCLOUD_PROJECT,'demo-user-migration');
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'emulators:9099');
  const as = role => {const copy=new URL(url);copy.username=role;return copy.href;};
  const admin = new Pool({connectionString:url.href});
  const release = new Pool({connectionString:as('synapse_cutover_release_api')});
  const reader = new Pool({connectionString:as('synapse_cutover_gate_api')});
  const session = new Pool({connectionString:as('synapse_admin_session_import_api')});
  const keys = new Pool({connectionString:as('synapse_card_api_manage')});
  const runId=randomBytes(16).toString('hex'), backend='rtdb', epoch=2;
  const connection=open(runId);
  let app;
  try {
    await admin.query(`
      create role synapse_cutover_release_api login password 'local_test_only' in role synapse_cutover_releaser;
      create role synapse_cutover_gate_api login password 'local_test_only' in role synapse_cutover_gate_reader;
      create role synapse_admin_session_import_api login password 'local_test_only' in role synapse_admin_session_importer;
      create role synapse_card_api_manage login password 'local_test_only' in role synapse_card_api_manager;`);
    const gateRead = async () => (await reader.query('select ready from app.transition_release_readiness')).rows[0].ready;
    let executions = 0, requests = 0;
    const handlers = {};
    for (const name of ['updateUserSettings','adminBackend','getCardInfo','uploadMembershipCsv','syncYoutubeMembershipCsvFromDrive',
      'compactUserWriterHistory','autoCrawlQuick','syncMembershipClaimsAfterProfile']) {
      handlers[name]=Object.assign((_req,res)=>{requests++;return res.status(200).json({success:true});},
        {run:()=>++executions,__endpoint:{secretEnvironmentVariables:[{key:'EXISTING_SECRET'}]}});
    }
    const env = {USER_CUTOVER_WRITE_GATE:'required',MEMBERSHIP_DRIVE_ROSTER_BACKEND:'supabase',
      ADMIN_SESSION_BACKEND:'supabase',CARD_API_ACCESS_BACKEND:'supabase'};
    registerCutoverGuards(handlers,{env,readReady:gateRead});
    assert.deepEqual(handlers.adminBackend.__endpoint.secretEnvironmentVariables.map(item=>item.key),
      ['EXISTING_SECRET','USER_CUTOVER_GATE_SUPABASE_URL']);
    const direct = async (name,method='POST')=>{
      const response={status(code){this.code=code;return this;},set(){return this;},json(body){return {status:this.code,body};}};
      return handlers[name]({method},response);
    };
    const uid='synthetic-coordinated', email=uid+'@example.invalid', password='synthetic-only-password';
    await connection.auth.createUser({uid,email,password});
    const login=await fetch('http://emulators:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true})});
    assert.equal(login.status,200);
    const {idToken}=await login.json();
    const config=configuration({TRANSITION_ENV:'test',TRANSITION_AUTH_MODE:'firebase',
      FIREBASE_PROJECT_ID:'demo-user-migration',DATABASE_URL:as('synapse_transition_api')});
    app=createServer({config,authentication:createAuthentication(config)});
    await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
    async function preference() {
      const response=await fetch('http://127.0.0.1:'+app.server.address().port+'/api/v2/preferences',
        {method:'POST',headers:{Authorization:'Bearer '+idToken,'Content-Type':'application/json'},body:'{"theme":"dark"}'});
      return {status:response.status,body:await response.json()};
    }
    const blocked={status:503,body:{success:false,code:'CUTOVER_WRITE_UNAVAILABLE'}};
    const closed=async()=>{
      assert.equal(await gateRead(),false);
      assert.deepEqual(await preference(),blocked);
      for(const name of ['updateUserSettings','adminBackend','getCardInfo','uploadMembershipCsv']) {
        assert.deepEqual(await direct(name,['getCardInfo','adminBackend'].includes(name)?'GET':'POST'),blocked);
      }
      for(const name of ['syncYoutubeMembershipCsvFromDrive','compactUserWriterHistory','autoCrawlQuick','syncMembershipClaimsAfterProfile']) {
        await assert.rejects(handlers[name].run({}),{code:'CUTOVER_WRITE_UNAVAILABLE'});
      }
      assert.deepEqual(await direct('syncYoutubeMembershipCsvFromDrive','OPTIONS'),blocked);
      assert.equal(executions,0);
      assert.equal(requests,0);
    };
    let draining=true;
    const binding={auth:connection.auth,transition:{runId,inspect:async()=>({backend,epoch,phase:'draining',unresolved:0,externalUnresolved:0}),
      cutoverCheckpoint:async()=>{
        if(!draining)throw Object.assign(Error(),{code:'WRITER_RELEASE_SOURCE_NOT_DRAINED'});
        return {check:async()=>{}};
      }},adminRequests:{auditLegacyLocks:async()=>{}},
      sessionAdapters:{rtdb:{snapshot:async()=>[]}},apiAdapters:{rtdb:{snapshot:async()=>[]}}};
    const opts={binding,pool:release,backend,epoch};
    const keyAccess=createSupabaseCardApiAccess({pool:keys,management:true});
    await admin.query('insert into app.user_subjects(user_id) values($1)',[uid]);
    await admin.query('insert into app.user_profiles(user_id) values($1)',[uid]);
    const reports=[
      ['user_inventory_cutover',{subjects:1,profiles:1,active:0,empty:0,profilelessMembers:0,deleted:0,locations:0,items:0,quantity:'0'}],
      ['membership_cutover',{memberships:0,rosterMembers:0,rosterConflicts:0}],
      ['import_receipt_cutover',{completed:0,cancelled:0,pending:0}],
    ];
    for(const [table,report] of reports){
      await admin.query(`insert into app.${table}(run_id,backend,epoch,report) values($1,$2,$3,$4)`,[runId,backend,epoch,report]);
    }
    await admin.query('update app.import_receipt_coverage set verified=true');
    await assert.rejects(finalizeCutover(opts),{code:'CUTOVER_RELEASE_INCOMPLETE'});
    await closed();

    const sessionPlan={binding,backend,epoch,pool:session,apply:true,writersDrained:true};
    await admin.query(`create function app.fail_session_seal() returns trigger language plpgsql as
      $$begin raise exception using errcode='23514',message='SYNTHETIC_SESSION_SEAL_FAILURE'; end;$$;
      create trigger fail_session_seal before insert on app.admin_session_cutover for each row execute function app.fail_session_seal()`);
    try { await assert.rejects(moveAdminSessions(sessionPlan),{code:'23514'}); }
    finally { await admin.query('drop trigger fail_session_seal on app.admin_session_cutover; drop function app.fail_session_seal()'); }
    await closed();
    await moveAdminSessions(sessionPlan);
    await assert.rejects(finalizeCutover(opts),{code:'CUTOVER_RELEASE_INCOMPLETE'});
    await closed();
    await keyAccess.inherit(binding,backend,epoch,{apply:true,writersDrained:true});
    await closed();
    draining=false;
    await assert.rejects(finalizeCutover(opts),{code:'WRITER_RELEASE_SOURCE_NOT_DRAINED'});
    draining=true;
    await admin.query("insert into app.user_subjects(user_id) values('synthetic-unexpected')");
    await assert.rejects(finalizeCutover(opts),{code:'CUTOVER_RELEASE_REVIEW_MISMATCH'});
    await closed();
    await admin.query("delete from app.user_subjects where user_id='synthetic-unexpected'");
    const preview=await finalizeCutover(opts);
    assert.equal(preview.status,'preview');
    assert.equal(preview.counts.subjects,1);
    await assert.rejects(finalizeCutover({...opts,reviewDigest:'0'.repeat(64)}),{code:'CUTOVER_RELEASE_DIGEST_MISMATCH'});
    await closed();
    await assert.rejects(reader.query('select report from app.membership_cutover'),{code:'42501'});
    await assert.rejects(reader.query('insert into app.transition_release(run_id,backend,epoch,review_digest) values($1,$2,$3,$4)',
      [runId,backend,epoch,preview.reviewDigest]),{code:'42501'});
    assert.equal((await finalizeCutover({...opts,reviewDigest:preview.reviewDigest})).status,'released');
    assert.equal(await gateRead(),true);
    assert.equal((await preference()).body.preferences.theme,'dark');
    for(const name of ['uploadMembershipCsv','adminBackend','getCardInfo']) assert.equal((await direct(name)).status,200);
    assert.equal(await handlers.syncYoutubeMembershipCsvFromDrive.run({}),1);
    assert.equal(await handlers.autoCrawlQuick.run({}),2);
    assert.deepEqual(await direct('updateUserSettings'),blocked);
    await assert.rejects(handlers.compactUserWriterHistory.run({}),{code:'CUTOVER_WRITE_UNAVAILABLE'});
    await assert.rejects(handlers.syncMembershipClaimsAfterProfile.run({}),{code:'CUTOVER_WRITE_UNAVAILABLE'});
    assert.equal((await finalizeCutover({...opts,reviewDigest:preview.reviewDigest})).status,'already_released');
    await admin.query('update app.card_api_cutover set epoch=epoch+1');
    assert.equal(await gateRead(),false);
    assert.deepEqual(await direct('uploadMembershipCsv'),blocked);
    assert.deepEqual(await preference(),blocked);
    env.MEMBERSHIP_DRIVE_ROSTER_BACKEND='legacy';
    await admin.query('update app.card_api_cutover set epoch=epoch-1');
    assert.deepEqual(await direct('uploadMembershipCsv'),blocked);
  } finally {
    await app?.close();
    await Promise.all([connection.close(),admin.end(),release.end(),reader.end(),session.end(),keys.end()]);
  }
});
