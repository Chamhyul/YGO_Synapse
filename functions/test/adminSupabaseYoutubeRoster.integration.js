'use strict';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const {Pool}=require('pg');
const {initializeApp,deleteApp}=require('firebase-admin/app');
const {getAuth}=require('firebase-admin/auth');
const {createMemoryStore}=require('../services/adminPageSession');
const {createConfiguredAdminPageHandler}=require('../services/adminSessionRepository');
const {createSupabaseYoutubeRoster}=require('../services/supabaseYoutubeRoster');
const {createMembershipDriveSync}=require('../services/membershipDriveSync');

test('관리자 CSV 발행은 현재 권한과 출처를 확인하고 Drive와 같은 명단에서 탈퇴 claims를 회수한다',async()=>{
  const dbUrl=new URL(process.env.TEST_ADMIN_DATABASE_URL);
  assert.equal(dbUrl.hostname,'database-test');
  assert.equal(dbUrl.pathname,'/demo_synapse_transition_test');
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'auth-test:9099');
  const app=initializeApp({projectId:'demo-synapse-transition'},'admin-roster-integration');
  const auth=getAuth(app);
  const db=new Pool({connectionString:dbUrl.href});
  dbUrl.username='synapse_roster_api';
  const pool=new Pool({connectionString:dbUrl.href});
  try {
    assert.equal((await db.query('select current_database() db')).rows[0].db,'demo_synapse_transition_test');
    await db.query("create role synapse_roster_api login password 'local_test_only' in role synapse_roster_publisher");
    const admin='synthetic-csv-admin', otherAdmin='synthetic-csv-owner', member='synthetic-csv-member';
    const removed='UC'+'C'.repeat(22), kept='UC'+'D'.repeat(22);
    const password='synthetic-test-password';
    for(const uid of [admin,otherAdmin,member])await auth.createUser({uid,email:uid+'@example.invalid',password});
    await auth.setCustomUserClaims(admin,{role:'admin'});
    await auth.setCustomUserClaims(otherAdmin,{role:'owner'});
    await auth.setCustomUserClaims(member,{other:'keep',ygoMembership:{v:1,active:true,provider:'youtube',version:'prior'}});
    await db.query('insert into app.user_subjects(user_id) values($1)',[member]);
    await db.query(`insert into app.user_memberships(user_id,provider,provider_account_id,status,level_name)
      values($1,'youtube',$2,'active','기존 등급')`,[member,removed]);
    async function token(uid){
      const response=await fetch('http://auth-test:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic',{
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:uid+'@example.invalid',password,returnSecureToken:true}),
      });
      assert.equal(response.status,200);
      return (await response.json()).idToken;
    }
    const csv=(...channels)=>'회원,프로필에 연결,현재 등급\n'+channels.map(channel=>`합성 회원,https://youtube.com/channel/${channel},기존 등급`).join('\n');
    let writes=0, failClaims=false, revokeBeforeCommit=false;
    const publisher=createSupabaseYoutubeRoster({pool,auth:{
      getUser:uid=>auth.getUser(uid),
      async setCustomUserClaims(uid,claims){
        if(failClaims)throw Error('synthetic unavailable');
        writes++;
        return auth.setCustomUserClaims(uid,claims);
      },
    }});
    const initialDrive=createMembershipDriveSync({store:publisher.store,folderId:'synthetic-folder',drive:{
      latest:async()=>({signature:'a'.repeat(64),modifiedAt:100}),download:async()=>csv(removed,kept),
    },now:()=>101});
    assert.equal((await initialDrive()).status,'applied');
    const initial=await publisher.store.read();
    const ref='a'.repeat(20), env={K_SERVICE:'synthetic',K_REVISION:'synthetic',
      MEMBERSHIP_DRIVE_ROSTER_BACKEND:'supabase',SUPABASE_PROJECT_REF:ref,
      MEMBERSHIP_DRIVE_SUPABASE_URL:`postgresql://synapse_roster_api@db.${ref}.supabase.co/postgres?sslmode=verify-full`,
    };
    const auditEvents=[];
    const handler=createConfiguredAdminPageHandler({
      auth,
      membershipCsv:{apply:()=>assert.fail('legacy publisher must not be called')},
      createRosterPublisher:()=>({...publisher,close:async()=>{},store:{...publisher.store,
        commit:(id,revision,result,confirm)=>publisher.store.commit(id,revision,result,async()=>{
          if(revokeBeforeCommit)await auth.setCustomUserClaims(admin,{role:'none'});
          return confirm();
        }),
      }}),
      audit:async(event,work)=>{auditEvents.push(event);return work();},
    },{env,sessionStore:createMemoryStore});
    const url='/admin/api/membership-csv';
    async function request(path,{body,cookie,authorization,origin='http://localhost:5005'}={}){
      const res={code:200,headers:{},set(key,value){this.headers[key.toLowerCase()]=value;return this;},
        status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
      await handler({url:path,method:body===undefined?'GET':'POST',body,headers:{
        host:'localhost:5005',origin,'content-type':'application/json',cookie,authorization,
      }},res);
      return res;
    }
    const signIn=async uid=>request('/admin/session',{body:{},authorization:'Bearer '+await token(uid)});
    const login=await signIn(admin);
    assert.equal(login.code,200);
    let cookie=login.headers['set-cookie'].split(';')[0];
    assert.equal((await signIn(member)).code,403);
    assert.equal((await request(url,{body:{csvText:csv(kept)}})).code,401);
    assert.equal((await request(url,{cookie,origin:'https://foreign.invalid',body:{csvText:csv(kept)}})).code,403);
    const preview=await request(url+'/preview',{cookie,body:{csvText:csv(kept)}});
    assert.equal(preview.code,200);
    assert.equal(preview.body.removed,1);
    assert.equal(preview.body.revision,initial.revision);
    assert.equal((await publisher.store.read()).revision,initial.revision);
    const publication={csvText:csv(kept),revision:preview.body.revision,fingerprint:preview.body.fingerprint};
    revokeBeforeCommit=true;
    assert.equal((await request(url,{cookie,body:{...publication,operationId:'1'.repeat(32)}})).code,401);
    assert.equal((await publisher.store.read()).revision,initial.revision);
    assert.equal((await request(url,{cookie,body:{...publication,operationId:'2'.repeat(32)}})).code,401);
    revokeBeforeCommit=false;
    await auth.setCustomUserClaims(admin,{role:'admin'});
    const restored=await signIn(admin);
    assert.equal(restored.code,200);
    cookie=restored.headers['set-cookie'].split(';')[0];
    failClaims=true;
    const operationId='3'.repeat(32);
    const applied=await request(url,{cookie,body:{...publication,operationId}});
    assert.equal(applied.code,200);
    assert.equal(applied.body.claimsPending,true);
    assert.equal((await publisher.store.read()).revision,operationId);
    assert.equal((await db.query('select status from app.user_memberships where user_id=$1',[member])).rows[0].status,'none');
    const ownerLogin=await signIn(otherAdmin);
    assert.equal(ownerLogin.code,200);
    const ownerCookie=ownerLogin.headers['set-cookie'].split(';')[0];
    assert.equal((await request(url+'/status',{cookie:ownerCookie,body:{operationId}})).code,403);
    failClaims=false;
    const completed=await request(url+'/status',{cookie,body:{operationId}});
    assert.equal(completed.code,200);
    assert.equal(completed.body.result.claimsPending,false);
    const claims=await auth.verifyIdToken(await token(member),true);
    assert.equal(claims.uid,member);
    assert.equal(claims.ygoMembership.active,false);
    assert.equal(claims.other,'keep');
    assert.equal((await publisher.store.read()).revision,operationId);
    assert.equal(writes,1);
    assert.equal(auditEvents.at(-1).uid,admin);
  }finally {
    await pool.end();
    await db.end();
    await deleteApp(app);
  }
});
