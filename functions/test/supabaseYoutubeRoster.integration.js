'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Pool } = require('pg');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { createSupabaseYoutubeRoster } = require('../services/supabaseYoutubeRoster');
const { createMembershipDriveSyncHandler } = require('../services/membershipDriveSync');

test('Drive 발행은 명단과 기존 UID의 YouTube 권한을 갱신하고 실패한 claims만 재시도한다',async()=>{
  const adminUrl=new URL(process.env.TEST_ADMIN_DATABASE_URL);
  assert.equal(adminUrl.hostname,'database-test');
  assert.equal(adminUrl.pathname,'/demo_synapse_transition_test');
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'auth-test:9099');
  const app=initializeApp({projectId:'demo-synapse-transition'},'roster-integration');
  const auth=getAuth(app), admin=new Pool({connectionString:adminUrl.href});
  const rosterUrl=new URL(adminUrl.href);
  rosterUrl.username='synapse_roster_api';
  const pool=new Pool({connectionString:rosterUrl.href});
  try{
    assert.equal((await admin.query('select current_database() db')).rows[0].db,'demo_synapse_transition_test');
    await admin.query("create role synapse_roster_api login password 'local_test_only' in role synapse_roster_publisher");
    const uid='roster-removed', discord='roster-discord';
    const removed='UC'+'A'.repeat(22), kept='UC'+'B'.repeat(22);
    const password='synthetic-test-password', email='removed@example.invalid';
    await auth.createUser({uid,email,password});
    await auth.createUser({uid:discord});
    for(const user of [uid,discord])await admin.query('insert into app.user_subjects(user_id) values($1)',[user]);
    await admin.query(`insert into app.user_memberships (user_id,provider,status,level_name,provider_account_id)
      values($1,'youtube','active','기존 등급',$2),($3,'discord','active','Discord 등급','123456789012345678')`,[uid,removed,discord]);
    const otherClaims={role:'admin',admin:true,unrelated:{keep:1}};
    const active={v:1,active:true,provider:'youtube',version:'old'};
    const discordClaim={v:1,active:true,provider:'discord',version:'discord'};
    await auth.setCustomUserClaims(uid,{...otherClaims,ygoMembership:active});
    await auth.setCustomUserClaims(discord,{ygoMembership:discordClaim});
    async function refreshedClaim(){
      const response=await fetch('http://auth-test:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic',{
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true}),
      });
      assert.equal(response.status,200);
      const token=await auth.verifyIdToken((await response.json()).idToken,true);
      assert.equal(token.uid,uid);
      return token.ygoMembership;
    }
    assert.deepEqual(await refreshedClaim(),active);
    let failWrite=false, writes=0;
    const adapter=createSupabaseYoutubeRoster({pool,auth:{
      getUser:id=>auth.getUser(id),
      async setCustomUserClaims(id,claims){
        if(failWrite)throw Error('synthetic transient failure');
        writes++;
        return auth.setCustomUserClaims(id,claims);
      },
    }});
    const ref='a'.repeat(20), folderId='synthetic-folder';
    const env={MEMBERSHIP_DRIVE_SYNC_ENABLED:'true',MEMBERSHIP_DRIVE_ROSTER_BACKEND:'supabase',
      MEMBERSHIP_DRIVE_SUPABASE_URL:`postgresql://synapse_roster_api@db.${ref}.supabase.co/postgres?sslmode=verify-full`,
      SUPABASE_PROJECT_REF:ref, K_SERVICE:'synthetic', K_REVISION:'synthetic', GCLOUD_PROJECT:'demo-synapse-transition',
      MEMBERSHIP_DRIVE_FOLDER_ID:folderId,MEMBERSHIP_DRIVE_READER_SERVICE_ACCOUNT:'roster-reader@demo-synapse-transition.iam.gserviceaccount.com'};
    let file={signature:'a'.repeat(64),modifiedAt:100};
    const csv=(...channels)=>'회원,프로필에 연결,현재 등급\n'+channels.map(channel=>`합성 회원,https://youtube.com/channel/${channel},기존 등급`).join('\n');
    let content=csv(removed,kept);
    const run=createMembershipDriveSyncHandler({env,
      createRuntime:()=>assert.fail('기존 writer를 열지 않는다'),
      createDrive:()=>({latest:async()=>file,download:async()=>content}),
      createSupabase:()=>({...adapter,async close(){}}),
      report:(_context,work)=>work(),log(){},now:()=>file.modifiedAt+1,
    });
    assert.equal((await run()).status,'applied');
    file={signature:'b'.repeat(64),modifiedAt:200};
    content=csv(kept);
    failWrite=true;
    await assert.rejects(run(),{code:'MEMBERSHIP_DRIVE_CLAIMS_PENDING'});
    const published=await adapter.store.read();
    assert.deepEqual(published.members.map(member=>member.channelId),[kept]);
    assert.equal((await admin.query('select status from app.user_memberships where user_id=$1',[uid])).rows[0].status,'none');
    assert.equal((await refreshedClaim()).active,true);
    assert.equal((await admin.query('select count(*)::int as count from app.membership_claims_pending')).rows[0].count,1);
    failWrite=false;
    assert.equal((await run()).status,'unchanged');
    assert.equal((await adapter.store.read()).revision,published.revision);
    const claims=(await auth.getUser(uid)).customClaims;
    assert.deepEqual(claims,{...otherClaims,ygoMembership:{...claims.ygoMembership,active:false,provider:'youtube'}});
    assert.equal((await refreshedClaim()).active,false);
    assert.equal((await admin.query('select count(*)::int as count from app.membership_claims_pending')).rows[0].count,0);
    assert.deepEqual((await auth.getUser(discord)).customClaims,{ygoMembership:discordClaim});
    assert.equal((await admin.query('select status from app.user_memberships where user_id=$1',[discord])).rows[0].status,'active');
    assert.equal(writes,1);
    assert.equal((await run()).status,'unchanged');
    assert.equal(writes,1);
  }finally{
    await pool.end();
    await admin.end();
    await deleteApp(app);
  }
});
