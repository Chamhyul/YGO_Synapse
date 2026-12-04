'use strict';

const assert=require('node:assert/strict');
const { mkdtemp, writeFile, rm }=require('node:fs/promises');
const { readFileSync }=require('node:fs');
const Module=require('node:module');
const { tmpdir }=require('node:os');
const { join }=require('node:path');
const { setTimeout:delay }=require('node:timers/promises');
const { test }=require('node:test');
const { Pool }=require('pg');
const { initializeApp,deleteApp }=require('firebase-admin/app');
const { getAuth }=require('firebase-admin/auth');
const { createDatabase }=require('../../transition/api/db.cjs');
const { createMembershipVerification }=require('../services/supabaseMembershipVerification');
const { createSupabaseMembershipHttp }=require('../services/supabaseMembershipHttp');
const { createSupabaseYoutubeRoster }=require('../services/supabaseYoutubeRoster');
const { lockClaims }=require('../services/supabaseMembershipLocks');
const { createMembershipClaimsTaskHandler }=require('../tasks/supabaseMembershipClaims');
const { createAdminSupabaseMembershipCsv,createSupabaseLegacyCsvHandler }=require('../services/adminMembershipCsv');
const { updateAccountClaims,syncMembershipClaimsForProfileEvent }=require('../services/membershipClaims');
const { createMembershipDriveSyncHandler }=require('../services/membershipDriveSync');
const cli=require('../../scripts/upload_membership_csv');

function response() {
  return {code:200,set(){return this;},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
}
function loadRoute(name,env,dependencies) {
  const filename=require.resolve(name), loaded=new Module(filename,module);
  loaded.filename=filename;
  loaded.environment=env;
  loaded.require=key=>{
    assert.ok(Object.hasOwn(dependencies,key),'격리된 route 의존성만 허용');
    return dependencies[key];
  };
  loaded._compile('const process={env:module.environment};\n'+readFileSync(filename,'utf8'),filename);
  return loaded.exports;
}

test('기존·신규 멤버십 인증, CSV API와 CLI 및 관리자 권한이 같은 DB와 UID 잠금을 사용한다',async()=>{
  const url=new URL(process.env.TEST_ADMIN_DATABASE_URL);
  assert.equal(url.hostname,'database-test');
  assert.equal(url.pathname,'/demo_synapse_transition_test');
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'emulators:9099');
  const projectId='demo-user-migration', app=initializeApp({projectId},'claims-coordination');
  const auth=getAuth(app), admin=new Pool({connectionString:url.href});
  const roleUrl=name=>{const target=new URL(url);target.username=name;return target.href;};
  const workerPool=new Pool({connectionString:roleUrl('synapse_coordinated_roster')});
  const adminPool=new Pool({connectionString:roleUrl('synapse_coordinated_roster')});
  const database=createDatabase(roleUrl('synapse_coordinated_verifier'));
  const dir=await mkdtemp(join(tmpdir(),'membership-csv-test-'));
  let release;
  try {
    await admin.query("CREATE ROLE synapse_coordinated_roster LOGIN PASSWORD 'local_test_only' IN ROLE synapse_roster_publisher");
    await admin.query("CREATE ROLE synapse_coordinated_verifier LOGIN PASSWORD 'local_test_only' IN ROLE synapse_membership_writer");
    const uid='coordinated-member', owner='coordinated-owner', other='coordinated-other', password='synthetic-password';
    const channel='UC'+'A'.repeat(22), kept='UC'+'B'.repeat(22);
    for(const id of [uid,owner,other])await auth.createUser({uid:id,email:id+'@example.invalid',password});
    await auth.setCustomUserClaims(owner,{role:'owner',admin:true});
    await auth.setCustomUserClaims(uid,{role:'admin',admin:true,unrelated:{keep:1}});
    await admin.query('insert into app.user_subjects(user_id) values($1),($2)',[uid,other]);
    await admin.query("insert into app.inventory_heads(user_id,state) values($1,'active')",[uid]);
    await assert.rejects(database.withUser(uid,client=>client.query('select * from app.inventory_heads')), {code:'42501'});
    await assert.rejects(database.withUser(uid,client=>client.query('insert into app.membership_claims_pending(user_id) values($1)',[other])), {code:'42501'});
    async function token(id) {
      const reply=await fetch('http://emulators:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic',{
        method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({email:id+'@example.invalid',password,returnSecureToken:true}),
      });
      assert.equal(reply.status,200);
      return (await reply.json()).idToken;
    }
    const [memberToken,ownerToken,otherToken]=await Promise.all([token(uid),token(owner),token(other)]);
    const ref='a'.repeat(20), env={K_SERVICE:'synthetic',K_REVISION:'synthetic',SUPABASE_PROJECT_REF:ref,
      MEMBERSHIP_DRIVE_ROSTER_BACKEND:'supabase',MEMBERSHIP_DRIVE_SUPABASE_URL:`postgresql://synapse_roster_api@db.${ref}.supabase.co/postgres?sslmode=verify-full`};
    const createPublisher=(_config,account)=>({...createSupabaseYoutubeRoster({pool:adminPool,auth:account}),close:async()=>{}});
    const createCsv=options=>createAdminSupabaseMembershipCsv({...options,createPublisher});
    const audit=(_event,work)=>work();
    const verifyAdmin=async(req,res)=>{
      const decoded=await auth.verifyIdToken(req.headers.authorization.slice(7),true);
      const user=await auth.getUser(decoded.uid);
      if(user.customClaims?.role!=='owner'){res.status(403).json({success:false});return;}
      return {uid:decoded.uid,role:'owner'};
    };
    const cloud={
      'firebase-functions/v2/https':{onRequest:(options,handler)=>handler},
      'firebase-functions/params':{defineSecret:name=>name},
    };
    const access={verifyAdmin,setCors(){}};
    const csvApi=loadRoute('../routes/integration',env,{
      ...cloud,'../config/firebase':{admin:{auth:()=>auth}},'../utils/auth':access,
      '../services/adminActionTransport':{forwardAdminRequest:()=>assert.fail('legacy CSV writer must not run')},
      '../utils/safeError':{},'../integrations/googleSheets':{},
      '../config/membershipDriveSync':{resolveSupabaseRosterConfig:()=>({})},
      '../services/adminMembershipCsv':{createSupabaseLegacyCsvHandler:options=>createSupabaseLegacyCsvHandler({...options,createCsv})},
      '../services/adminActionLog':{auditAdminAction:audit},
    }).uploadMembershipCsv;
    let roleAuth=auth;
    const roleApi=loadRoute('../routes/admin/notices',env,{
      ...cloud,'../../config/firebase':{admin:{auth:()=>roleAuth}},'../../utils/auth':access,
      '../../services/noticeService':{},'../../utils/safeError':{safeErrorSummary:()=>({})},
      '../../services/adminActionTransport':{forwardAdminRequest:async()=>false},
      '../../services/adminActionLog':{auditAdminAction:audit},
      '../../services/membershipClaims':{updateAccountClaims:(id,patch,options)=>updateAccountClaims(id,patch,{...options,createSupabase:createPublisher})},
    }).manageAdminRole;
    const csv=(...channels)=>'회원,프로필에 연결,현재 등급\n'+channels.map(id=>`합성 회원,https://youtube.com/channel/${id},합성 등급`).join('\n');
    const req=(body,access=memberToken,appCheck='synthetic')=>({method:'POST',body,headers:{authorization:'Bearer '+access,'x-firebase-appcheck':appCheck}});
    const call=async(handler,body,access,appCheck)=>{
      const res=response();
      await handler(req(body,access,appCheck),res);
      return res;
    };
    assert.equal((await call(csvApi,{csvText:csv(channel,kept)},otherToken)).code,403);
    const initial=await call(csvApi,{csvText:csv(channel,kept)},ownerToken);
    assert.equal(initial.body.count,2);
    const worker=createSupabaseYoutubeRoster({pool:workerPool,auth});
    assert.equal((await worker.store.read()).revision,initial.body.revision);
    const redirect='https://ygo-synapse.web.app/';
    const providers={
      discord:{authorizationUrl:(nonce,uri)=>`https://discord.com/?state=${nonce}&redirect_uri=${uri}`,
        async verify(_proof,uri){assert.equal(uri,redirect);return {accountId:'123456789012345678',status:'active',levelName:'합성 Discord'};}},
      youtube:{async verify(){
        const roster=await worker.store.read(), row=roster.members.find(member=>member.channelId===channel);
        return {accountId:channel,status:row?'active':'none',levelName:row?.levelName};
      }},
    };
    const queued=[];
    let submitTask;
    const enqueueClaims=async target=>{
      const {rows:[row]}=await admin.query(`select phase from app.membership_verifications
        join app.membership_claims_pending using(user_id) where user_id=$1`,[target]);
      assert.equal(row?.phase,'completed');
      queued.push(target);
      await submitTask?.(target);
    };
    const legacy=createSupabaseMembershipHttp({database,providers,auth,enqueueClaims,setCors(){},verifyAppCheck:async(req,res)=>{
      if(req.headers['x-firebase-appcheck']==='synthetic')return true;
      res.status(401).json({success:false});return false;
    }});
    const modern=createMembershipVerification({database,providers,enqueueClaims,now:()=>Date.now()+5000});
    assert.equal((await call(legacy('discord','start'),{redirectUri:redirect},otherToken)).code,403);
    assert.equal((await call(legacy('discord','start'),{redirectUri:redirect},memberToken,'bad')).code,401);
    const discord=await call(legacy('discord','start'),{redirectUri:redirect});
    assert.deepEqual(queued,[]);
    const discordProof={verificationId:discord.body.verificationId,code:'synthetic'};

    // 작업이 Firebase 쓰기에서 대기 중이어도 검증 응답을 받고, 같은 UID의 관리자 요청은 잠금을 기다린다.
    let started;
    const writing=new Promise(resolve=>{started=resolve;});
    const gated=new Promise(resolve=>{release=resolve;});
    const blockedWorker=createSupabaseYoutubeRoster({pool:workerPool,auth:{
      getUser:id=>auth.getUser(id),
      async setCustomUserClaims(id,claims){started();await gated;return auth.setCustomUserClaims(id,claims);},
    }});
    const createTask=roster=>createMembershipClaimsTaskHandler({env,createRoster:()=>({...roster,close:async()=>{}})});
    await admin.query('insert into app.membership_claims_pending(user_id) values($1)',[other]);
    let sync;
    submitTask=target=>{
      sync=createTask(blockedWorker)({data:{uid:target}});
      return Promise.race([writing,sync.then(()=>assert.fail('claims write did not start'))]);
    };
    const saved=await modern.verify(uid,'discord',discordProof,async()=>()=>auth.getUser(uid));
    assert.equal(saved.claimsPending,true);
    assert.ok(sync);
    await Promise.race([writing, sync.then(()=>assert.fail('claims write did not start'))]);
    submitTask=undefined;
    assert.equal((await call(legacy('discord','verify'),discordProof)).code,403);
    assert.deepEqual(queued,[uid]);
    assert.deepEqual(await syncMembershipClaimsForProfileEvent(uid,{env,auth,permissionChanged:true}),{status:'pending'});
    async function waitForLock() {
      let waiting=false;
      for(let i=0;i<60 && !waiting;i++){
        waiting=(await admin.query("select exists(select 1 from pg_locks where locktype='advisory' and not granted) as waiting")).rows[0].waiting;
        if(!waiting)await delay(20);
      }
      assert.ok(waiting);
    }
    const revoke=call(roleApi,{action:'setAdmin',targetUid:uid,isAdmin:false},ownerToken);
    try { await waitForLock(); }
    finally { release(); await Promise.all([sync,revoke]); }
    assert.equal((await revoke).body.role,'none');
    let claims=(await auth.getUser(uid)).customClaims;
    assert.equal(claims.role,'none');
    assert.equal(claims.admin,false);
    assert.deepEqual(claims.unrelated,{keep:1});
    assert.equal(claims.ygoMembership.provider,'discord');
    assert.equal(claims.ygoMembership.active,true);
    assert.deepEqual((await admin.query('select user_id from app.membership_claims_pending')).rows,[{user_id:other}]);
    assert.equal((await auth.getUser(other)).customClaims?.ygoMembership,undefined);

    const youtube=await modern.start(uid,'youtube',{});
    const roleConnection=await admin.connect();
    let verification;
    try {
      await roleConnection.query('begin');
      await lockClaims(roleConnection,uid);
      verification=call(legacy('youtube','verify'),{verificationId:youtube.verificationId,accessToken:'synthetic'});
      await waitForLock();
      await auth.setCustomUserClaims(uid,{...claims,role:'admin',admin:true});
      await roleConnection.query('commit');
    } catch (error) {
      await roleConnection.query('rollback');
      throw error;
    } finally {
      roleConnection.release();
    }
    const verified=await verification;
    assert.equal(verified.body.sourceMembership.userChannelId,channel);
    assert.equal(verified.body.membership.accountRole,'admin');
    await worker.updateRole(uid,{role:'none',admin:false});
    assert.deepEqual(queued,[uid,uid]);
    const failingWorker=createSupabaseYoutubeRoster({pool:workerPool,auth:{
      getUser:id=>auth.getUser(id),
      setCustomUserClaims:async()=>{throw Error('synthetic Firebase failure');},
    }});
    await assert.rejects(createTask(failingWorker)({data:{uid}}),{code:'unavailable',message:'MEMBERSHIP_CLAIMS_TASK_DEFERRED'});
    assert.equal((await admin.query('select 1 from app.membership_claims_pending where user_id=$1',[uid])).rowCount,1);
    const scheduled=createMembershipDriveSyncHandler({env,createSupabase:()=>({...worker,close:async()=>{}}),
      createDrive:()=>assert.fail('claims-only run must not read Drive'),report:(_context,work)=>work(),log(){}});
    assert.deepEqual(await scheduled(),{status:'claims_drained'});
    assert.equal((await auth.getUser(uid)).customClaims.ygoMembership.provider,'youtube');
    await createTask(failingWorker)({data:{uid}});
    const file=join(dir,'fixture.csv');
    await writeFile(file,csv(kept));
    let roleStarted;
    const roleWriting=new Promise(resolve=>{roleStarted=resolve;});
    const roleGate=new Promise(resolve=>{release=resolve;});
    roleAuth={getUser:id=>auth.getUser(id),async setCustomUserClaims(id,claims){
      roleStarted();await roleGate;return auth.setCustomUserClaims(id,claims);
    }};
    const grant=call(roleApi,{action:'setAdmin',targetUid:uid,isAdmin:true},ownerToken);
    await Promise.race([roleWriting,grant.then(()=>assert.fail('role write did not start'))]);
    const replace=cli.main(['--supabase',file],{auth,createCsv,env:{...env,GCLOUD_PROJECT:'ygo-synapse',
      CLOUD_RUN_JOB:'synthetic',CLOUD_RUN_EXECUTION:'synthetic'}});
    try { await waitForLock(); }
    finally { release(); await Promise.all([replace,grant]); }
    assert.equal((await grant).body.role,'admin');
    const published=await worker.store.read();
    assert.deepEqual(published.members.map(row=>row.channelId),[kept]);
    claims=(await auth.getUser(uid)).customClaims;
    assert.equal(claims.ygoMembership.active,false);
    assert.equal(claims.role,'admin');
    assert.equal(claims.admin,true);
    assert.deepEqual(claims.unrelated,{keep:1});
  }finally{
    release?.();
    await Promise.all([database.close(),admin.end(),adminPool.end(),workerPool.end(),deleteApp(app),rm(dir,{recursive:true,force:true})]);
  }
});
